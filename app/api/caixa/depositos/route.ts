// /api/caixa/depositos — conciliar o que entrou no banco com os recebimentos
//
// GET                      → sincroniza os recebimentos, lista o que está em
//                            trânsito e os depósitos ainda não explicados, com
//                            a SUGESTÃO de Zelle, cheque e espécie
//                            (sugerirParaTodos: valor ao centavo, forma, data
//                            e o nome do cliente no texto do banco). Sugestão
//                            não grava nada: a tela abre marcada, o sócio concilia.
// POST { sugerir: <txId> } → pergunta ao Stripe o que veio dentro daquele
//                            repasse e propõe os recebimentos que o formam
//                            (é POST porque chama o Stripe e demora; não grava nada).
//                            Repasse MANUAL não tem lista no Stripe: o sistema a
//                            reconstrói pelo saldo que ficou disponível desde o
//                            repasse anterior e só propõe se fechar ao centavo
//                            (explicarRepasse, lib/stripe-repasse.ts); não
//                            fechou, diz por quê (422) em vez do erro cru.
// POST { depositoId, recebimentos[], contaDaTaxa? } → concilia (RPC atômica)
// DELETE ?id=<txId>        → desfaz a conciliação
//
// SÓ O SÓCIO. É o livro fiscal da própria firma.
//
// A conta é feita NO BANCO (`conciliar_deposito`): a tela manda ids, o banco
// soma e decide quanto sobra de taxa. Número vindo do navegador não lança
// despesa.

import { NextRequest, NextResponse } from 'next/server'
import { getAuth, serviceDb } from '@/lib/api-auth'
import { getStaffLevel } from '@/lib/staff-perms'
import { idDaFirma } from '@/lib/caixa-firma'
import { sincronizarRecebimentos, detalhesDoTransito } from '@/lib/caixa-recebimentos'
import {
  itemDoTransito, sugerirParaTodos, pareceStripe, round2,
  CONTA_DA_TAXA, CONTA_DO_DEPOSITO,
  type RespostaDosDepositos, type RecebimentoParaCasar, type DepositoPorExplicar, type DepositoConciliado,
} from '@/lib/deposito-match'
import {
  stripeDaFirma, repassesParaODeposito, repasseDoDeposito, explicarRepasse, type MotivoSemExplicacao,
} from '@/lib/stripe-repasse'
import { todasAsLinhas } from '@/lib/paginar'
import { emLotes } from '@/lib/conciliacao-bancaria'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

const SO_O_SOCIO = 'O caixa da firma é do sócio. Fale com ele.'
const SEM_CAIXA = 'O caixa da firma ainda não existe. Crie em Caixa da firma.'

async function socioEFirma() {
  const auth = await getAuth()
  if (!auth?.isStaff) return { erro: SO_O_SOCIO, status: 403 as const }
  if ((await getStaffLevel(auth.userId)) !== 'owner') return { erro: SO_O_SOCIO, status: 403 as const }
  const db = serviceDb()
  const firma = await idDaFirma(db)
  if (!firma) return { erro: SEM_CAIXA, status: 400 as const }
  return { auth, db, firma }
}

export async function GET() {
  const ctx = await socioEFirma()
  if ('erro' in ctx) return NextResponse.json({ error: ctx.erro }, { status: ctx.status })
  const { db, firma } = ctx

  const sincronia = await sincronizarRecebimentos(db, firma)
  if (sincronia.erro) return NextResponse.json({ error: sincronia.erro }, { status: 500 })
  const passagem = sincronia.contaDePassagem

  // Tudo em páginas: `.limit(2000)` volta com MIL (o teto do PostgREST), e
  // nada avisa. O trânsito cortado esconderia recebimento; o extrato cortado,
  // depósito; e a marca de conciliado cortada faria depósito já conciliado
  // voltar à lista "por explicar".
  const [emTransito, movimento, marcas] = await Promise.all([
    todasAsLinhas(() => db.from('bank_transactions')
      .select('id, tx_date, description, amount, payment_id')
      .eq('client_id', firma).not('payment_id', 'is', null).is('deposit_tx_id', null)),
    // Tudo o que entrou nas contas (a de passagem sai logo abaixo).
    todasAsLinhas(() => db.from('bank_transactions')
      .select('id, tx_date, description, amount, account_id')
      .eq('client_id', firma).gt('amount', 0)),
    // Depósito conciliado é o que alguma linha aponta em deposit_tx_id.
    todasAsLinhas(() => db.from('bank_transactions')
      .select('id, deposit_tx_id')
      .eq('client_id', firma).not('deposit_tx_id', 'is', null)),
  ])
  if (emTransito.error) return NextResponse.json({ error: `Em trânsito: ${emTransito.error.message}` }, { status: 500 })
  if (movimento.error)  return NextResponse.json({ error: `Extrato: ${movimento.error.message}` }, { status: 500 })
  if (marcas.error)     return NextResponse.json({ error: `Conciliados: ${marcas.error.message}` }, { status: 500 })

  const porData = (desc: boolean) => (a: any, b: any) => {
    const d = String(a.tx_date) < String(b.tx_date) ? -1 : String(a.tx_date) > String(b.tx_date) ? 1 : 0
    return (desc ? -d : d) || (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0)
  }
  const conciliados = new Set((marcas.data || []).map((t: any) => String(t.deposit_tx_id)))
  const doBanco = (movimento.data || []).filter((t: any) => t.account_id !== passagem).sort(porData(true))

  // A forma e o nome de cada recebimento — é o que a sugestão precisa.
  const linhasDoTransito = [...(emTransito.data || [])].sort(porData(false))
  const detalhes = await detalhesDoTransito(db, linhasDoTransito.map((t: any) => String(t.payment_id)))
  const avisos: string[] = []
  if (detalhes.erro) {
    avisos.push(`Não foi possível montar a sugestão dos depósitos (${detalhes.erro}). Marque os recebimentos à mão.`)
  }
  const transito = linhasDoTransito.map((t: any) =>
    itemDoTransito(t, detalhes.porPagamento.get(String(t.payment_id))?.forma))
  const paraCasar: RecebimentoParaCasar[] = detalhes.erro ? [] : linhasDoTransito.map((t: any, i: number) => ({
    id: transito[i].id, data: transito[i].data, valor: transito[i].valor, forma: transito[i].forma,
    nomes: detalhes.porPagamento.get(String(t.payment_id))?.nomes || [],
  }))

  const porExplicar = doBanco.filter((t: any) => !conciliados.has(String(t.id))).map((t: any) => ({
    id: String(t.id), data: String(t.tx_date).slice(0, 10), descricao: String(t.description || ''), valor: Number(t.amount),
  }))
  const sugestoes = sugerirParaTodos(porExplicar, paraCasar)
  const depositos: DepositoPorExplicar[] = porExplicar.map(dep => ({
    ...dep, pareceStripe: pareceStripe(dep.descricao), sugestao: sugestoes.get(dep.id) || null,
  }))

  // Os já conciliados ficam à mão para DESFAZER: o sócio vai errar a
  // seleção, e sem isto a única saída seria SQL na mão.
  const conciliados_: DepositoConciliado[] = doBanco
    .filter((t: any) => conciliados.has(String(t.id)))
    .slice(0, 20)
    .map((t: any) => ({ id: String(t.id), data: String(t.tx_date).slice(0, 10), descricao: String(t.description || ''), valor: Number(t.amount) }))

  const resposta: RespostaDosDepositos = {
    sincronia: { criados: sincronia.criados, removidos: sincronia.removidos, avisos: sincronia.avisos },
    avisos,
    transito,
    saldoEmTransito: round2(transito.reduce((s, t) => s + t.valor, 0)),
    depositos,
    conciliados: conciliados_,
    contaDaTaxa: CONTA_DA_TAXA,
    contaDoDeposito: CONTA_DO_DEPOSITO,
    stripeConfigurado: Boolean(process.env.STRIPE_SECRET_KEY),
  }
  return NextResponse.json(resposta)
}

// ── A sugestão: o que o Stripe diz que veio dentro do repasse ────────────
export async function POST(req: NextRequest) {
  const ctx = await socioEFirma()
  if ('erro' in ctx) return NextResponse.json({ error: ctx.erro }, { status: ctx.status })
  const { db, firma } = ctx
  const body = await req.json().catch(() => ({} as any))

  // POST { sugerir: txId } → proposta, sem gravar nada
  if (body?.sugerir) return sugerir(db, firma, String(body.sugerir))

  const depositoId = String(body?.depositoId || '')
  const recebimentos: string[] = Array.isArray(body?.recebimentos) ? body.recebimentos.map(String) : []
  if (!depositoId) return NextResponse.json({ error: 'depositoId obrigatório' }, { status: 400 })
  if (recebimentos.length === 0) {
    return NextResponse.json({ error: 'Escolha os recebimentos que compõem este depósito.' }, { status: 400 })
  }

  const { data, error } = await db.rpc('conciliar_deposito', {
    p_deposito: depositoId,
    p_recebimentos: recebimentos,
    p_conta_taxa: String(body?.contaDaTaxa || CONTA_DA_TAXA),
  })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  const r = Array.isArray(data) ? data[0] : data
  if (!r?.ok) return NextResponse.json({ error: explicar(r?.motivo), motivo: r?.motivo }, { status: 409 })

  return NextResponse.json({
    ok: true, bruto: Number(r.bruto), taxa: Number(r.taxa), transferencia: r.transferencia,
  })
}

export async function DELETE(req: NextRequest) {
  const ctx = await socioEFirma()
  if ('erro' in ctx) return NextResponse.json({ error: ctx.erro }, { status: ctx.status })
  const id = req.nextUrl.searchParams.get('id')
  if (!id) return NextResponse.json({ error: 'id obrigatório' }, { status: 400 })

  const { data, error } = await ctx.db.rpc('desconciliar_deposito', { p_deposito: id })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  const r = Array.isArray(data) ? data[0] : data
  if (!r?.ok) return NextResponse.json({ error: explicar(r?.motivo), motivo: r?.motivo }, { status: 409 })
  return NextResponse.json({ ok: true, soltos: Number(r.soltos) })
}

// O Stripe não soube dizer o que veio no repasse: não é erro do servidor nem
// do Stripe — é o repasse que não traz a lista (manual, instantâneo) ou uma
// lista que não fecha. A tela mostra a explicação e o sócio marca à mão.
const STATUS_SEM_EXPLICACAO: Record<MotivoSemExplicacao, number> = {
  instantaneo: 422, incompleto: 422, nao_fecha: 422,
}

async function sugerir(db: any, firma: string, txId: string) {
  const { data: dep, error } = await db.from('bank_transactions')
    .select('id, tx_date, description, amount, client_id').eq('id', txId).maybeSingle()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (!dep || dep.client_id !== firma) return NextResponse.json({ error: 'Depósito não encontrado' }, { status: 404 })

  const { data: transito, error: errT } = await todasAsLinhas(() => db.from('bank_transactions')
    .select('id, amount, payment_id')
    .eq('client_id', firma).not('payment_id', 'is', null).is('deposit_tx_id', null))
  if (errT) return NextResponse.json({ error: `Em trânsito: ${errT.message}` }, { status: 500 })

  if (!process.env.STRIPE_SECRET_KEY) {
    return NextResponse.json({ error: 'Stripe não está configurado no servidor (falta STRIPE_SECRET_KEY).' }, { status: 400 })
  }

  // As chaves do Stripe dos recebimentos em trânsito — em lotes de 100: a
  // lista do `.in()` vai na URL, e o `slice(0, 1000)` de antes, além de passar
  // do limite do gateway, deixava o resto de fora.
  const recebimentos: any[] = []
  for (const lote of emLotes((transito || []).map((t: any) => String(t.payment_id)))) {
    const { data, error: errC } = await db.from('invoice_payments').select('id, stripe_object, reference').in('id', lote)
    if (errC) return NextResponse.json({ error: `Recebimentos: ${errC.message}` }, { status: 500 })
    recebimentos.push(...(data || []))
  }

  try {
    const stripe = stripeDaFirma()
    const achado = repasseDoDeposito(await repassesParaODeposito(stripe, String(dep.tx_date)), Number(dep.amount), String(dep.tx_date))
    if (achado.motivo) return NextResponse.json({ error: achado.motivo }, { status: 409 })
    if (!achado.repasse) {
      return NextResponse.json({
        error: `Nenhum repasse do Stripe de ${dep.amount} por volta de ${dep.tx_date}. ` +
               'Se este depósito é de cheque ou Zelle, escolha os recebimentos à mão.',
      }, { status: 404 })
    }
    const r = await explicarRepasse(stripe, achado.repasse, {
      deposito: Number(dep.amount), transito: transito || [], recebimentos,
    })
    if (r.ok === false) return NextResponse.json({ error: r.mensagem, motivo: r.motivo }, { status: STATUS_SEM_EXPLICACAO[r.motivo] })
    return NextResponse.json(r.resposta)
  } catch (e) {
    return NextResponse.json({ error: `Stripe: ${(e as Error).message}` }, { status: 502 })
  }
}

function explicar(motivo: string | undefined): string {
  switch (motivo) {
    case 'ja_conciliado':        return 'Este depósito já foi conciliado. Desfaça antes de refazer.'
    case 'nao_e_deposito':       return 'Este lançamento é uma saída, não um depósito.'
    case 'falta_recebimento':    return 'O depósito é maior que os recebimentos escolhidos — há pagamento neste depósito que não está lançado em fatura nenhuma. Lance o recebimento antes de conciliar.'
    case 'recebimento_invalido': return 'Algum recebimento escolhido já foi depositado ou não é do caixa da firma. Recarregue a tela.'
    case 'sem_recebimentos':     return 'Escolha os recebimentos que compõem este depósito.'
    case 'deposito_nao_encontrado': return 'Depósito não encontrado.'
    case 'nao_estava_conciliado': return 'Este depósito não estava conciliado.'
    default: return `Não foi possível conciliar (${motivo || 'motivo desconhecido'}).`
  }
}
