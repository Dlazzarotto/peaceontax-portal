// Os recebimentos de fatura entrando no livro da firma.
//
// REGRA (seção 4.2 da especificação): a contabilidade fiscal da firma é por
// REGIME DE CAIXA; a DESPESA vem direto do extrato e a RECEITA vem do
// RECEBIMENTO da fatura, que fica numa conta de passagem — "Recebimentos a
// depositar", o Undeposited Funds do QuickBooks — até o depósito esvaziá-la.
//
// POR QUE NÃO HÁ GANCHO NO CAMINHO DO DINHEIRO
// `invoice_payments` é gravado em três lugares (baixa manual, webhook do
// Stripe, parcelamento) e apagado no estorno. Pendurar a criação do
// lançamento em cada um seria quatro pontos para manter em pé — e o que
// falhasse deixaria receita fora do livro sem ninguém saber. Aqui a
// sincronização é uma ROTINA IDEMPOTENTE que roda ao abrir a tela: cria o
// que falta, remove o que foi estornado. O índice único em `payment_id`
// (sql/caixa-conciliacao-v1.sql) é o que garante que rodar duas vezes não
// dobra a receita do ano.
//
// ESTORNO DEPOIS DO DEPÓSITO NÃO SE APAGA EM SILÊNCIO. O dinheiro já entrou
// no banco: apagar a linha desfaria a conciliação e deixaria o depósito sem
// explicação. Vira AVISO para o sócio decidir.

import { dataDaFirma } from '@/lib/dia-da-firma'
import { CONTA_DO_RECEBIMENTO, CONTA_DE_PASSAGEM } from '@/lib/deposito-match'
import { todasAsLinhas } from '@/lib/paginar'
import { emLotes } from '@/lib/conciliacao-bancaria'

export interface ResultadoDaSincronizacao {
  criados: number
  removidos: number
  avisos: string[]
  erro: string | null
  contaDePassagem: string | null
}

/**
 * A conta de passagem da firma no plano de contas bancárias. Criada na
 * primeira vez; `type` fica como `checking` porque é o que as telas já
 * sabem desenhar — o que a distingue é o NOME, e nenhuma delas é conta de
 * banco de verdade para efeito de conciliação bancária (ninguém escolhe
 * esta conta lá: ela não tem extrato).
 */
export async function contaDePassagem(db: any, firmaId: string): Promise<{ id: string | null; erro: string | null }> {
  const { data: existe, error: errBusca } = await db.from('bank_accounts')
    .select('id').eq('client_id', firmaId).eq('name', CONTA_DE_PASSAGEM).limit(1)
  if (errBusca) return { id: null, erro: `Conta de passagem: ${errBusca.message}` }
  if (existe?.[0]?.id) return { id: existe[0].id, erro: null }

  const { data, error } = await db.from('bank_accounts')
    .insert({ client_id: firmaId, name: CONTA_DE_PASSAGEM, account_hint: CONTA_DE_PASSAGEM, type: 'checking' })
    .select('id').single()
  if (error) return { id: null, erro: `Nao foi possivel criar a conta de passagem: ${error.message}` }
  return { id: data.id, erro: null }
}

/** 23505 é a violação de unicidade — aqui significa "já está lançado". */
function ehDuplicata(e: any): boolean {
  return e?.code === '23505' || /duplicate key value/i.test(String(e?.message || ''))
}

/** O texto que o sócio lê no registro. Nome do cliente + número da fatura. */
export function descricaoDoRecebimento(
  cliente: string | null | undefined,
  fatura: string | null | undefined,
  forma: string | null | undefined
): string {
  const quem = String(cliente || 'Cliente').trim()
  const doc  = fatura ? ` — ${fatura}` : ''
  const como = forma ? ` (${forma})` : ''
  return `${quem}${doc}${como}`.slice(0, 500)
}

/**
 * Cria no livro da firma a linha de cada recebimento que ainda não tem uma,
 * e remove as de recebimento estornado.
 *
 * Idempotente: rodar de novo não muda nada.
 */
export async function sincronizarRecebimentos(
  db: any, firmaId: string
): Promise<ResultadoDaSincronizacao> {
  const vazio: ResultadoDaSincronizacao = { criados: 0, removidos: 0, avisos: [], erro: null, contaDePassagem: null }

  const conta = await contaDePassagem(db, firmaId)
  if (conta.erro || !conta.id) return { ...vazio, erro: conta.erro || 'conta de passagem não criada' }
  vazio.contaDePassagem = conta.id

  // O que já está no livro e os recebimentos de verdade (a fonte) — TODOS,
  // em páginas, e nesta ORDEM.
  //
  // Todos: a versão anterior pedia `.limit(20000)`, que o PostgREST corta em
  // MIL sem avisar, e em ordem crescente de data. Acima de mil recebimentos
  // (a temporada passa disso em semanas), os mais RECENTES ficavam fora da
  // lista, pareciam estornados logo abaixo, e a linha deles saía do livro: a
  // receita sumia do caixa e o depósito deles deixava de ter explicação.
  //
  // Nesta ordem: o livro primeiro. Toda linha dele nasceu de um recebimento
  // que já existia quando a fonte é lida depois — então "está no livro e não
  // na fonte" só pode ser estorno, nunca um recebimento gravado entre as
  // duas leituras.
  const jaNoLivro = await todasAsLinhas(() => db.from('bank_transactions')
    .select('id, payment_id, deposit_tx_id')
    .eq('client_id', firmaId).not('payment_id', 'is', null))
  // Cada consulta responde pelo próprio erro: lista vazia aqui seria "não há
  // recebimento nenhum" — e a tela mandaria o sócio conciliar o nada.
  if (jaNoLivro.error)  return { ...vazio, erro: `Livro da firma: ${jaNoLivro.error.message}` }
  const pagamentos = await todasAsLinhas(() => db.from('invoice_payments')
    .select('id, invoice_id, client_id, amount, method, received_at, reference, stripe_object'))
  if (pagamentos.error) return { ...vazio, erro: `Recebimentos: ${pagamentos.error.message}` }

  const pagos = pagamentos.data || []
  const doLivro = new Map<string, any>((jaNoLivro.data || []).map((l: any) => [l.payment_id, l]))
  const idsDosPagos = new Set(pagos.map((p: any) => p.id))

  // Nomes: uma consulta por conjunto, não uma por linha.
  const faltando = pagos.filter((p: any) => !doLivro.has(p.id))
  let criados = 0
  if (faltando.length) {
    const idsFatura = Array.from(new Set(faltando.map((p: any) => p.invoice_id).filter(Boolean))) as string[]
    const idsCliente = Array.from(new Set(faltando.map((p: any) => p.client_id).filter(Boolean))) as string[]
    // Em lotes: a lista do `.in()` vai na URL, e mil ids passariam de 36 KB —
    // o gateway recusa. O `slice(0, 1000)` de antes ainda deixava o 1001º
    // recebimento sem nome nem número.
    const [faturas, clientes] = await Promise.all([
      porIds(db, 'invoices', 'id, number', idsFatura),
      porIds(db, 'clients', 'id, name, business_name', idsCliente),
    ])
    if (faturas.error)  return { ...vazio, erro: `Faturas: ${faturas.error.message}` }
    if (clientes.error) return { ...vazio, erro: `Clientes: ${clientes.error.message}` }
    const numero = new Map<string, string>((faturas.data || []).map((f: any) => [f.id, f.number]))
    const nome = new Map<string, string>((clientes.data || []).map((c: any) => [c.id, c.business_name || c.name]))

    const linhas = faltando.map((p: any) => {
      // O dia é o do ESCRITÓRIO: recebido às 20h de Malden é hoje, não amanhã
      // em UTC — e é por dia que o ano fiscal corta.
      const dia = dataDaFirma(new Date(p.received_at))
      return {
        client_id: firmaId,
        account_id: conta.id,
        source: 'recebimento',
        payment_id: p.id,
        tx_date: dia,
        fiscal_year: Number(dia.slice(0, 4)),
        description: descricaoDoRecebimento(nome.get(p.client_id), numero.get(p.invoice_id), p.method),
        amount: Math.round(Number(p.amount) * 100) / 100,
        category: CONTA_DO_RECEBIMENTO,
        // Aprovado: a decisão foi de uma pessoa quando o recebimento entrou
        // (com senha e aprovação, onde a regra exige). Repetir a aprovação
        // aqui seria pedir duas vezes a mesma coisa.
        status: 'approved',
      }
    })
    // INSERT puro, sem `on conflict`.
    //
    // A versão anterior usava `upsert(..., { onConflict: 'payment_id' })` e
    // morria em produção com
    //   there is no unique or exclusion constraint matching the ON CONFLICT
    //   specification
    // porque o índice tinha sido criado PARCIAL (`where payment_id is not
    // null`) e o Postgres não infere índice parcial sem o predicado — que o
    // PostgREST não tem como mandar. Nenhum recebimento entrava.
    //
    // Depender da FORMA do índice para a rotina funcionar é frágil: já falhou
    // uma vez e o conserto exigia migração. Aqui a lista de faltantes já foi
    // calculada acima, então o conflito é a exceção (duas abas sincronizando
    // ao mesmo tempo) — e a exceção se resolve linha a linha, pulando o que
    // já existe. Funciona com índice parcial, simples, ou enquanto a
    // migração não roda; e o índice, qualquer que seja, continua sendo quem
    // garante que a receita não dobre.
    for (let i = 0; i < linhas.length; i += 500) {
      const bloco = linhas.slice(i, i + 500)
      const { error } = await db.from('bank_transactions').insert(bloco)
      if (!error) { criados += bloco.length; continue }
      if (!ehDuplicata(error)) {
        return { ...vazio, criados, erro: `Nao foi possivel lancar os recebimentos: ${error.message}` }
      }
      // Alguém lançou parte deste bloco no meio do caminho: uma a uma, e o
      // que já existe se ignora.
      for (const linha of bloco) {
        const r = await db.from('bank_transactions').insert(linha)
        if (!r.error) criados++
        else if (!ehDuplicata(r.error)) {
          return { ...vazio, criados, erro: `Nao foi possivel lancar os recebimentos: ${r.error.message}` }
        }
      }
    }
  }

  // Estorno: o recebimento sumiu da fonte (estornar_recebimento apaga a linha
  // e grava payment_reversals). A linha do livro tem de sumir junto — MENOS
  // quando já foi depositada: aí o dinheiro entrou no banco e apagar deixaria
  // o depósito sem explicação.
  const sobrando = (jaNoLivro.data || []).filter((l: any) => !idsDosPagos.has(l.payment_id))
  const podeApagar = sobrando.filter((l: any) => !l.deposit_tx_id).map((l: any) => l.id)
  const avisos: string[] = []
  const depositados = sobrando.filter((l: any) => l.deposit_tx_id)
  if (depositados.length) {
    avisos.push(
      `${depositados.length} recebimento(s) estornado(s) DEPOIS de já terem sido depositados. ` +
      'A linha continua no livro porque o dinheiro entrou no banco — desfaça a conciliação do ' +
      'depósito e refaça, ou registre a devolução.'
    )
  }
  let removidos = 0
  for (const lote of emLotes(podeApagar)) {
    // Só a linha ainda não depositada: o depósito pode ter sido conciliado
    // entre a leitura e aqui, e aí ela fica (é o aviso acima, na próxima vez).
    const { data, error } = await db.from('bank_transactions').delete()
      .in('id', lote).is('deposit_tx_id', null).select('id')
    if (error) return { criados, removidos, avisos, erro: `Estornos: ${error.message}`, contaDePassagem: conta.id }
    removidos += (data || []).length
  }

  return { criados, removidos, avisos, erro: null, contaDePassagem: conta.id }
}

/** Leitura por lista de ids, em lotes de 100 (a lista vai na URL). O erro viaja. */
async function porIds(db: any, tabela: string, colunas: string, ids: string[]): Promise<{ data: any[]; error: { message: string } | null }> {
  const data: any[] = []
  for (const lote of emLotes(ids)) {
    const r = await db.from(tabela).select(colunas).in('id', lote)
    if (r.error) return { data, error: r.error }
    data.push(...(r.data || []))
  }
  return { data, error: null }
}

/**
 * Forma de pagamento e nomes do cliente de cada recebimento em trânsito — o
 * que a SUGESTÃO da conciliação precisa e a linha do livro não guarda (a
 * descrição é texto para ler, não para desmontar). Chave: o `payment_id`.
 *
 * Leitura que falha devolve `erro`: a rota avisa e segue sem sugestão. Nunca
 * vira "nenhum candidato" — isso seria afirmar que o depósito não tem
 * recebimento, e é o contrário do que se sabe.
 */
export async function detalhesDoTransito(
  db: any, pagamentoIds: string[],
): Promise<{ porPagamento: Map<string, { forma: string | null; nomes: string[] }>; erro: string | null }> {
  const porPagamento = new Map<string, { forma: string | null; nomes: string[] }>()
  const ids = Array.from(new Set((pagamentoIds || []).filter(Boolean).map(String)))
  if (ids.length === 0) return { porPagamento, erro: null }
  const pagamentos = await porIds(db, 'invoice_payments', 'id, method, client_id', ids)
  if (pagamentos.error) return { porPagamento, erro: `Recebimentos: ${pagamentos.error.message}` }
  const idsCliente = Array.from(new Set(pagamentos.data.map((p: any) => p.client_id).filter(Boolean).map(String)))
  const clientes = await porIds(db, 'clients', 'id, name, business_name', idsCliente)
  if (clientes.error) return { porPagamento, erro: `Clientes: ${clientes.error.message}` }
  const nomes = new Map<string, string[]>(clientes.data.map((c: any) =>
    [String(c.id), [c.name, c.business_name].filter(Boolean).map(String)]))
  for (const p of pagamentos.data) {
    porPagamento.set(String(p.id), { forma: p.method ? String(p.method) : null, nomes: nomes.get(String(p.client_id)) || [] })
  }
  return { porPagamento, erro: null }
}
