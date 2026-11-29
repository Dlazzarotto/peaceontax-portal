// POST /api/bookkeeping/extract — extrai transações de um extrato (PDF)
// Body: { documentId, accountId } ou { documentId, novaConta: { name, type } },
//       e opcionalmente { from, to } (YYYY-MM-DD) para importar só um período.
//       Conta nova com o MESMO FINAL de uma existente é recusada (é a mesma
//       conta cadastrada duas vezes — lib/final-da-conta.ts), a não ser com
//       { outraContaComMesmoFinal: true }, que a tela só manda pela caixa marcada.
// Baixa o PDF do storage → a IA lê e extrai → insere em bank_transactions (com
// dedupe) na conta ESCOLHIDA na tela. Equipe apenas. ~1 chamada de IA por extrato.
//
// Duas decisões saíram da IA (princípio 7):
//   · A CONTA. Era escolhida pelo nome que a IA lia no PDF ("Discover ...2493",
//     "Bank of America ...8301") — nome diferente do cadastrado criava OUTRA
//     conta (a 8301 em dobro da Activation Church) e o tipo saía de um regex no
//     nome: "Discover ...2493" virava conta corrente, com a dívida somando como
//     dinheiro no Balanço. Agora a equipe escolhe a conta (ou cria, dizendo o
//     tipo), e o nome lido no PDF vira só informação.
//   · O SINAL do cartão. A regra do prompt era de conta bancária ("payments:
//     NEGATIVE") e o pagamento da fatura entrava como SAÍDA. No cartão a IA
//     agora só COPIA o valor como impresso, e quem põe no sinal do livro é
//     `sinaisDoCartao` (lib/sinal-de-cartao.ts), pela definição de pagamento do
//     motor — determinístico, com teste sobre as faturas reais da Discover.

import { NextRequest, NextResponse } from 'next/server'
import { decidirContaNova } from '@/lib/final-da-conta'
import { applyRulesToClient } from '@/lib/apply-rules'
import { getAuth, canAccessClient, serviceDb } from '@/lib/api-auth'
import { ehCartao } from '@/lib/tipo-de-conta'
import { sinaisDoCartao } from '@/lib/sinal-de-cartao'

export const maxDuration = 300  // Vercel Pro: até 300s — extratos longos (centenas de lançamentos)

const DATA = /^\d{4}-\d{2}-\d{2}$/
const TIPOS_DE_CONTA = ['checking', 'savings', 'credit_card']
// O endereço vem do ambiente só para o teste apontar um servidor de mentira
// (o mesmo nome de variável que o SDK oficial usa); em produção é o padrão.
const API_DA_IA = process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com'

const FORMATO = `Respond with ONLY a JSON object, no markdown fences, no explanations:

{
  "account_hint": "Bank name and last 4 digits if visible (e.g. 'Bank of America ...1234')",
  "period": "statement period if visible (e.g. '2020-09-01 to 2020-09-30')",
  "transactions": [
    {
      "date": "YYYY-MM-DD",
      "description": "transaction description exactly as shown",
      "amount": -123.45,
      "balance": 4567.89
    }
  ]
}`

const COMUNS = `- balance: running balance after the transaction if the statement shows it, otherwise omit
- Do NOT include: beginning/ending balance summary lines, subtotals, headers
- If the year is ambiguous on a date, infer from the statement period
- Dates must be YYYY-MM-DD format
- Do not skip any transaction, even small fees`

/**
 * A instrução depende do TIPO da conta escolhida. No banco, a IA assina pelo
 * movimento do dinheiro. No cartão, ela só copia o valor como impresso — o
 * sinal do livro é posto depois, em código (sinaisDoCartao): o emissor imprime
 * compra positiva e pagamento negativo, o livro guarda o contrário, e a regra
 * de banco ("payments: NEGATIVE") fazia o pagamento da fatura entrar como saída.
 */
function instrucoesDoExtrato(cartao: boolean): string {
  if (cartao) {
    return `You are a CREDIT CARD statement transaction extractor for an accounting firm.

Extract EVERY transaction from this credit card statement PDF. ${FORMATO}

RULES:
- amount: copy each value with its sign EXACTLY as the statement prints it ("$ -2,209.86" is -2209.86; "$ 19.14" is 19.14). Do not change any sign.
- If the statement lists charges and payments in separate sections without a sign, use POSITIVE for purchases, fees, interest and cash advances, and NEGATIVE for payments, refunds and credits.
- Include ALL transactions: purchases, payments, refunds, credits, fees, interest
${COMUNS}`
  }
  return `You are a bank statement transaction extractor for an accounting firm.

Extract EVERY transaction from this bank statement PDF. ${FORMATO}

RULES:
- amount: NEGATIVE for debits/withdrawals/payments/fees, POSITIVE for credits/deposits
- Include ALL transactions: deposits, withdrawals, checks, fees, transfers, card purchases
${COMUNS}`
}

export async function POST(req: NextRequest) {
  const auth = await getAuth()
  if (!auth?.isStaff) return NextResponse.json({ error: 'Acesso restrito à equipe' }, { status: 403 })

  const corpo = await req.json().catch(() => ({}))
  const documentId = String(corpo?.documentId || '')
  const accountId = String(corpo?.accountId || '') || null
  const novaConta = corpo?.novaConta && typeof corpo.novaConta === 'object'
    ? { name: String(corpo.novaConta.name || '').trim(), type: String(corpo.novaConta.type || '') } : null
  const from = String(corpo?.from || '')
  const to = String(corpo?.to || '')
  if (!documentId) return NextResponse.json({ error: 'documentId obrigatório' }, { status: 400 })
  if (!accountId && !novaConta) {
    return NextResponse.json({ error: 'Escolha em qual conta importar este extrato — o nome lido no PDF não decide a conta.' }, { status: 400 })
  }
  if (novaConta && (!novaConta.name || !TIPOS_DE_CONTA.includes(novaConta.type))) {
    return NextResponse.json({ error: 'Conta nova: informe o nome e o tipo (conta corrente, poupança ou cartão de crédito).' }, { status: 400 })
  }
  if ((from && !DATA.test(from)) || (to && !DATA.test(to)) || (from && to && from > to)) {
    return NextResponse.json({ error: 'Período inválido: use datas YYYY-MM-DD, com o início antes do fim.' }, { status: 400 })
  }

  const db = serviceDb()

  // Busca o documento
  const { data: doc } = await db
    .from('documents')
    .select('id, client_id, file_name, storage_path, file_type, tax_year')
    .eq('id', documentId)
    .single()

  if (!doc) return NextResponse.json({ error: 'Documento não encontrado' }, { status: 404 })
  if (!(await canAccessClient(auth, doc.client_id))) {
    return NextResponse.json({ error: 'Sem acesso' }, { status: 403 })
  }
  if (!doc.file_type?.includes('pdf')) {
    return NextResponse.json({ error: 'Apenas PDFs de extrato bancário' }, { status: 400 })
  }

  // A conta: escolhida na tela e do MESMO cliente do documento. A conta nova só
  // nasce depois de a leitura dar certo (falha da IA não deixa conta vazia).
  let conta: { id: string; name: string; type: string } | null = null
  if (accountId) {
    const { data: acc, error: errConta } = await db.from('bank_accounts')
      .select('id, client_id, name, type').eq('id', accountId).maybeSingle()
    if (errConta) return NextResponse.json({ error: `Falhou ao ler a conta escolhida: ${errConta.message}` }, { status: 500 })
    if (!acc || acc.client_id !== doc.client_id) {
      return NextResponse.json({ error: 'A conta escolhida não é deste cliente.' }, { status: 400 })
    }
    conta = { id: acc.id, name: acc.name, type: acc.type }
  } else {
    // Conta nova: nem o nome de uma existente nem o FINAL de uma ativa — o
    // nome igual era a única trava, e "Discover ...2493" passava ao lado de
    // "Capital One Discover it ...2493" (três cartões 2493 na Activation Church).
    const { data: contas, error: errContas } = await db.from('bank_accounts')
      .select('id, name, type, active').eq('client_id', doc.client_id)
    if (errContas) return NextResponse.json({ error: `Falhou ao conferir as contas do cliente: ${errContas.message}` }, { status: 500 })
    const decisao = decidirContaNova(novaConta!.name, contas || [], corpo?.outraContaComMesmoFinal === true)
    if (decisao.ok === false) {
      return NextResponse.json({ error: decisao.mensagem, motivo: decisao.motivo, contas: decisao.contas }, { status: 409 })
    }
  }
  const cartao = ehCartao(conta ? conta.type : novaConta!.type)

  // Já extraído? Contagem que falha não é "nunca importado": seria o extrato em dobro.
  const { count: existing, error: errExistente } = await db
    .from('bank_transactions')
    .select('id', { count: 'exact', head: true })
    .eq('statement_document_id', documentId)
  if (errExistente) return NextResponse.json({ error: `Falhou ao conferir se este extrato já foi importado: ${errExistente.message}` }, { status: 500 })
  if ((existing ?? 0) > 0) {
    return NextResponse.json({ error: `Este extrato já foi processado (${existing} transações). Exclua-as antes de reprocessar.`, alreadyExtracted: true }, { status: 409 })
  }

  // Baixa o PDF do storage
  const { data: file, error: dlErr } = await db.storage
    .from('client-documents')
    .download(doc.storage_path)
  if (dlErr || !file) return NextResponse.json({ error: `Falha ao baixar o PDF: ${dlErr?.message}` }, { status: 500 })

  const pdfBase64 = Buffer.from(await file.arrayBuffer()).toString('base64')
  if (pdfBase64.length > 40_000_000) {
    return NextResponse.json({ error: 'PDF muito grande (limite ~30MB)' }, { status: 400 })
  }

  // IA extrai
  try {
    const response = await fetch(`${API_DA_IA}/v1/messages`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': process.env.ANTHROPIC_API_KEY!,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: 'claude-sonnet-4-6',
        max_tokens: 32000,
        messages: [{
          role: 'user',
          content: [
            { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: pdfBase64 } },
            { type: 'text', text: instrucoesDoExtrato(cartao) },
          ],
        }],
      }),
    })

    if (!response.ok) {
      const err = await response.text()
      console.error('Anthropic error:', err)
      return NextResponse.json({ error: 'IA temporariamente indisponível' }, { status: 503 })
    }

    const data = await response.json()
    const text = (data.content?.find((b: any) => b.type === 'text')?.text || '')
      .replace(/```json|```/g, '').trim()

    // Extrato muito longo: a resposta vem cortada no meio e nunca fecha o JSON
    if (data.stop_reason === 'max_tokens') {
      return NextResponse.json({
        error: 'Este extrato é longo demais para uma leitura só. Divida o PDF em duas partes (ex.: metade das páginas em cada) e importe uma de cada vez.',
      }, { status: 413 })
    }

    let parsed: { account_hint?: string; transactions: any[] }
    try {
      parsed = JSON.parse(text)
    } catch {
      console.error('Parse fail:', text.slice(0, 500))
      return NextResponse.json({
        error: text.length > 3000
          ? 'A leitura ficou incompleta (extrato muito longo). Divida o PDF em duas partes e importe cada uma.'
          : 'A IA não retornou JSON válido — tente novamente',
      }, { status: 502 })
    }

    const txs = (parsed.transactions || []).filter(t =>
      t.date && /^\d{4}-\d{2}-\d{2}$/.test(t.date) &&
      t.description && typeof t.amount === 'number' && Math.abs(t.amount) < 10_000_000
    )
    if (txs.length === 0) {
      return NextResponse.json({ error: 'Nenhuma transação identificada no PDF' }, { status: 422 })
    }

    // Recorte de período: o que o banco conectado já trouxe não entra de novo
    // (a descrição do PDF e a do Plaid diferem, e a trava de duplicidade não pega).
    const naJanela = txs.filter(t => (!from || t.date >= from) && (!to || t.date <= to))
    if (naJanela.length === 0) {
      const datas = txs.map(t => t.date).sort()
      return NextResponse.json({
        error: `O período escolhido (${from || 'início'} a ${to || 'fim'}) não inclui nenhum lançamento deste extrato, que vai de ${datas[0]} a ${datas[datas.length - 1]}.`,
      }, { status: 422 })
    }

    // Cartão: o sinal do LIVRO (compra sai, pagamento entra) é posto aqui, em
    // código, sobre o valor como impresso — nunca pela IA.
    const acerto = cartao ? sinaisDoCartao(naJanela.map(t => ({ ...t, amount: Number(t.amount) }))) : null
    const lancamentos = acerto ? acerto.linhas : naJanela

    if (!conta) {
      const { data: criada, error: errCriar } = await db.from('bank_accounts')
        .insert({ client_id: doc.client_id, name: novaConta!.name, account_hint: novaConta!.name, type: novaConta!.type })
        .select('id, name, type').single()
      if (errCriar || !criada) return NextResponse.json({ error: `Falhou ao criar a conta: ${errCriar?.message || 'sem resposta'}` }, { status: 500 })
      conta = criada
    }

    // Insere com dedupe (upsert ignora duplicadas)
    const rows = lancamentos.map(t => ({
      account_id: conta!.id,
      client_id: doc.client_id,
      source: 'pdf',
      statement_document_id: documentId,
      account_hint: parsed.account_hint || null,
      tx_date: t.date,
      description: String(t.description).slice(0, 500),
      amount: Math.round(t.amount * 100) / 100,
      balance: typeof t.balance === 'number' ? Math.round(t.balance * 100) / 100 : null,
      fiscal_year: parseInt(String(t.date).slice(0, 4)),   // sem isso o lançamento fica fora do ano
      status: 'pending',
    }))

    const { data: inserted, error: insErr } = await db
      .from('bank_transactions')
      .upsert(rows, { onConflict: 'client_id,tx_date,description,amount', ignoreDuplicates: true })
      .select('id')

    if (insErr) return NextResponse.json({ error: insErr.message }, { status: 500 })

    const insertedCount = inserted?.length ?? 0
    const duplicates = rows.length - insertedCount

    // Regras aplicam AUTOMATICAMENTE às transações importadas (estilo QuickBooks)
    const ruled = insertedCount > 0 ? await applyRulesToClient(db, doc.client_id).catch(() => 0) : 0

    return NextResponse.json({
      ok: true,
      ruled,
      extracted: rows.length,
      inserted: insertedCount,
      duplicates,
      foraDoPeriodo: txs.length - naJanela.length,
      conta: conta!.name,
      accountHint: parsed.account_hint || null,
      sinais: acerto ? { invertidas: acerto.invertidas, conferir: acerto.conferir, resumo: acerto.resumo } : null,
    })
  } catch (e) {
    console.error('Extract error:', e)
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
