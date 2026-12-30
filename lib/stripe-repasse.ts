// O REPASSE do Stripe (payout) — o que exatamente veio dentro daquele
// depósito no banco.
//
// O PROBLEMA QUE ISTO RESOLVE
// Na mesma conta caem o depósito de cheque (um a um, valor redondo) e o
// repasse do Stripe, que junta N cobranças e chega LÍQUIDO da taxa. Olhando
// o extrato, "TRANSFER 970.00" não diz de quem é. Escolher à mão quais
// recebimentos formam esse valor é adivinhação — e adivinhar errado lança a
// receita no cliente errado.
//
// O Stripe sabe — quando o repasse é AUTOMÁTICO: cada repasse do cronograma
// tem a lista de lançamentos do saldo (balance transactions) que o compõem,
// com a cobrança de origem, o bruto e a taxa de cada um. É essa lista que
// vira a sugestão de conciliação.
//
// REPASSE MANUAL NÃO TEM LISTA. O repasse pedido à mão no painel (ou o
// instantâneo) tira um valor do saldo; o Stripe não registra QUAIS cobranças
// foram nele, e recusa o filtro por repasse com "Balance transaction history
// can only be filtered on automatic transfers, not manual" — era essa a
// mensagem crua que a tela mostrava, e o "Perguntar ao Stripe" nunca
// respondia. O caminho do repasse manual padrão é reconstruir: quem pede
// "Pay out" no painel leva, em geral, TODO o saldo disponível; então o
// repasse é o que ficou disponível (`available_on`) desde o repasse anterior.
// Isso é dedução, não registro — e por isso só vale se FECHAR AO CENTAVO com
// o valor do repasse. Não fechou (levou só parte do saldo, ou saldo de
// antes), o sistema diz isso e não marca nada. O instantâneo nem se tenta: ele
// pode levar dinheiro ainda não liberado, e a janela do disponível não o
// explica.
//
// Nos dois caminhos a lista tem de FECHAR com o repasse: a do automático
// ainda em apuração (`reconciliation_status: in_progress`) pode vir
// incompleta, e marcar uma lista incompleta faria a diferença virar "taxa".
//
// REEMBOLSO DENTRO DO REPASSE é tratado à parte, de propósito: ele também
// faz o depósito ficar menor que o bruto, e sem separá-lo a devolução ao
// cliente entraria no livro como "taxa de processamento" — despesa que não
// existiu, e uma receita que continua lançada.

import Stripe from 'stripe'
import { casarRepasse, conferirDeposito, type ConferenciaDoDeposito } from './deposito-match.ts'
import { dataDaFirma } from './dia-da-firma.ts'
import { fmtUS, money } from './format.ts'

export const STRIPE_API_VERSION = '2026-06-24.dahlia' as Stripe.LatestApiVersion

const cents = (n: number | null | undefined) => Math.round(Number(n || 0)) / 100
const idDe = (x: any): string | null =>
  x && typeof x === 'object' ? (x.id ? String(x.id) : null) : (x ? String(x) : null)

export interface Repasse {
  id: string
  valor: number             // o que cai no banco
  chegadaEm: string         // YYYY-MM-DD (arrival_date)
  status: string
  descricao: string | null
  automatico: boolean       // false = pedido à mão no painel, ou instantâneo
  metodo: string            // 'standard' | 'instant'
  criadoEm: number          // segundos Unix: quando o dinheiro saiu do saldo
  lancamento: string | null // o balance transaction do próprio repasse
  apuracao: string | null   // reconciliation_status: completed · in_progress · not_applicable
}

export interface ItemDoRepasse {
  tipo: string
  descricao: string
  bruto: number
  taxa: number
  chaves: string[]
}

export interface DetalheDoRepasse {
  bruto: number              // soma das cobranças, sem descontar nada
  taxa: number               // soma das taxas do Stripe
  reembolsos: number         // devoluções a cliente dentro deste repasse
  outros: number             // ajustes, disputas, o que não é cobrança nem reembolso
  liquido: number            // o que essa lista deixa no banco
  chaves: string[]           // ch_… e pi_… de cada cobrança, para casar com os recebimentos
  // As MESMAS chaves, agrupadas por cobrança. Cada cobrança tem duas (ch_ e
  // pi_) e o recebimento guarda uma: contar a "cobrança sem recebimento" por
  // CHAVE acusava toda cobrança casada pelo intent (o ch_ sobrava).
  cobrancas: string[][]
  itens: ItemDoRepasse[]
  completo: boolean          // false = o teto de páginas cortou a lista
}

export function stripeDaFirma(): Stripe {
  return new Stripe(process.env.STRIPE_SECRET_KEY!, { apiVersion: STRIPE_API_VERSION })
}

export const paraRepasse = (p: any): Repasse => ({
  id: String(p.id),
  valor: cents(p.amount),
  chegadaEm: new Date((p.arrival_date || p.created) * 1000).toISOString().slice(0, 10),
  status: String(p.status || ''),
  descricao: p.description || p.statement_descriptor || null,
  // Sem o campo, segue como antes (tenta a lista do Stripe); a recusa do
  // Stripe ainda cai no caminho do manual (`ehRecusaDeRepasseManual`).
  automatico: p.automatic !== false,
  metodo: String(p.method || 'standard'),
  criadoEm: Number(p.created || 0),
  lancamento: idDe(p.balance_transaction),
  apuracao: p.reconciliation_status ? String(p.reconciliation_status) : null,
})

/** Os repasses recentes, do mais novo para o mais antigo. */
export async function repassesRecentes(stripe: Stripe, limite = 25): Promise<Repasse[]> {
  const lista = await stripe.payouts.list({ limit: Math.min(limite, 100) })
  return (lista.data || []).map(paraRepasse)
}

/**
 * A janela de chegada (arrival_date) que pode ser ESTE depósito: de 6 dias
 * antes a 2 dias depois da data do banco — `repasseDoDeposito` decide dentro
 * dela (o banco credita até 4 dias depois da chegada, e nunca mais de 1 antes).
 * Em segundos Unix, como o Stripe filtra.
 */
export function janelaDeChegada(dataDoBanco: string): { gte: number; lte: number } | null {
  const dia = Date.parse(`${String(dataDoBanco).slice(0, 10)}T00:00:00Z`)
  if (!Number.isFinite(dia)) return null
  return { gte: dia / 1000 - 6 * 86400, lte: dia / 1000 + 3 * 86400 - 1 }
}

/**
 * Os repasses que podem ser o depósito desta data — pela DATA de chegada,
 * não pelos mais recentes. A lista dos 50 últimos deixava de fora o repasse
 * de um depósito antigo (na temporada, 50 repasses são poucas semanas), e a
 * resposta era "nenhum repasse do Stripe de X", falsa.
 *
 * Se a conta do Stripe recusar o filtro de data (parâmetro que a versão da
 * API não aceite), volta aos 100 mais recentes — o caminho de antes, maior —
 * em vez de deixar o sócio sem sugestão nenhuma.
 */
export async function repassesParaODeposito(stripe: Stripe, dataDoBanco: string): Promise<Repasse[]> {
  const janela = janelaDeChegada(dataDoBanco)
  if (!janela) return []
  try {
    const todos: Repasse[] = []
    let cursor: string | undefined
    for (let pagina = 0; pagina < 10; pagina++) {
      const lista: any = await stripe.payouts.list({
        arrival_date: janela, limit: 100, ...(cursor ? { starting_after: cursor } : {}),
      })
      for (const p of lista.data || []) { todos.push(paraRepasse(p)); cursor = p.id }
      if (!lista.has_more || !cursor) break
    }
    return todos
  } catch (e: any) {
    const doFiltro = e?.type === 'StripeInvalidRequestError' && /arrival_date/i.test(`${e?.param || ''} ${e?.message || ''}`)
    if (!doFiltro) throw e
    return repassesRecentes(stripe, 100)
  }
}

/**
 * Qual repasse é ESTE depósito do extrato. Casa por VALOR (exato, em
 * centavos) e por data próxima — o banco credita um ou dois dias depois do
 * `arrival_date`, e nunca antes.
 *
 * Valor repetido em dois repasses perto um do outro devolve null em vez de
 * chutar: conciliar o repasse errado embaralha a receita de dois dias.
 */
export function repasseDoDeposito<T extends Pick<Repasse, 'id' | 'valor' | 'chegadaEm'>>(
  repasses: T[], valor: number, dataDoBanco: string, janelaDias = 4
): { repasse: T | null; motivo: string | null } {
  const alvo = Math.round(Number(valor) * 100)
  const dia = (s: string) => Date.parse(`${s}T12:00:00Z`)
  const candidatos = (repasses || []).filter(r => {
    if (Math.round(r.valor * 100) !== alvo) return false
    const dif = (dia(dataDoBanco) - dia(r.chegadaEm)) / 86400000
    return dif >= -1 && dif <= janelaDias
  })
  if (candidatos.length === 0) return { repasse: null, motivo: null }
  if (candidatos.length > 1) {
    return { repasse: null, motivo: 'Há mais de um repasse do Stripe com este valor e esta data — escolha qual é.' }
  }
  return { repasse: candidatos[0], motivo: null }
}

// ── O que um conjunto de lançamentos do saldo soma ──────────────────────────

/** As chaves de uma origem: a cobrança (ch_…/py_…) e o intent (pi_…). */
function chavesDaOrigem(src: any): string[] {
  if (src && typeof src === 'object') {
    return [idDe(src), idDe(src.payment_intent), idDe(src.charge)].filter((x): x is string => !!x)
  }
  return typeof src === 'string' && src ? [src] : []
}

/**
 * O detalhe de uma lista de lançamentos do saldo — a MESMA conta para o
 * repasse automático (a lista que o Stripe dá) e para o manual (a lista
 * reconstruída). Em centavos: somar dólar quebrado em ponto flutuante e
 * arredondar no fim já deu centavo de diferença em repasse de temporada.
 *
 * Quem chama tira o lançamento do PRÓPRIO repasse (`ehDoRepasse`): ele é a
 * saída para o banco, não um item.
 */
export function detalheDosLancamentos(lancamentos: any[], completo = true): DetalheDoRepasse {
  let bruto = 0, taxa = 0, reembolsos = 0, outros = 0
  const cobrancas: string[][] = []
  const itens: ItemDoRepasse[] = []
  for (const bt of lancamentos || []) {
    const b = Math.round(Number(bt.amount || 0))
    const t = Math.round(Number(bt.fee || 0))
    const chaves = chavesDaOrigem(bt.source)
    if (bt.type === 'charge' || bt.type === 'payment') {
      bruto += b
      if (chaves.length) cobrancas.push(chaves)
    } else if (bt.type === 'refund' || bt.type === 'payment_refund') {
      reembolsos += b            // já vem negativo
    } else {
      outros += b
    }
    taxa += t
    itens.push({ tipo: String(bt.type), descricao: String(bt.description || bt.type), bruto: b / 100, taxa: t / 100, chaves })
  }
  return {
    bruto: bruto / 100, taxa: taxa / 100, reembolsos: reembolsos / 100, outros: outros / 100,
    liquido: (bruto + reembolsos + outros - taxa) / 100,
    chaves: Array.from(new Set(cobrancas.flat())),
    cobrancas, itens, completo,
  }
}

/** O lançamento do saldo que É o repasse (a saída para o banco). */
export function ehDoRepasse(bt: any, repasse: Pick<Repasse, 'id' | 'lancamento'>): boolean {
  if (repasse.lancamento && String(bt?.id) === repasse.lancamento) return true
  return bt?.type === 'payout' && idDe(bt?.source) === repasse.id
}

/** A lista do repasse fecha com o valor dele, ao centavo? */
export const fechaComORepasse = (detalhe: Pick<DetalheDoRepasse, 'liquido'>, repasse: Pick<Repasse, 'valor'>) =>
  Math.round(detalhe.liquido * 100) === Math.round(repasse.valor * 100)

/** Lê uma lista do Stripe até o fim, ou até o teto — e diz se chegou ao fim. */
async function paginar(listar: (cursor?: string) => Promise<any>, teto: number): Promise<{ itens: any[]; completo: boolean }> {
  const itens: any[] = []
  let cursor: string | undefined
  for (let pagina = 0; pagina < teto; pagina++) {
    const lote = await listar(cursor)
    const data: any[] = lote?.data || []
    itens.push(...data)
    // Página vazia não tem cursor para seguir: só é o fim se o Stripe disse.
    if (data.length === 0) return { itens, completo: !lote?.has_more }
    if (!lote?.has_more) return { itens, completo: true }
    // O cursor é o ÚLTIMO da página, seja qual for o tipo: pular o do próprio
    // repasse (como a versão antiga fazia) fazia a página seguinte repetir.
    cursor = String(data[data.length - 1].id)
  }
  return { itens, completo: false }
}

/**
 * O que veio dentro de um repasse AUTOMÁTICO — a lista que o Stripe guarda.
 * Pagina até o fim (repasse de temporada tem centenas) e diz se o teto cortou.
 */
export async function detalharRepasse(stripe: Stripe, repasse: Pick<Repasse, 'id' | 'lancamento'>): Promise<DetalheDoRepasse> {
  const { itens, completo } = await paginar(c => stripe.balanceTransactions.list({
    payout: repasse.id, limit: 100, expand: ['data.source'], ...(c ? { starting_after: c } : {}),
  }), 20)
  return detalheDosLancamentos(itens.filter(bt => !ehDoRepasse(bt, repasse)), completo)
}

/** O Stripe recusando a lista por repasse porque o repasse é manual. */
export function ehRecusaDeRepasseManual(e: any): boolean {
  return e?.type === 'StripeInvalidRequestError'
    && /automatic/i.test(String(e?.message || ''))
    && /manual/i.test(String(e?.message || ''))
}

// ── O repasse MANUAL: reconstruído pelo que ficou disponível ────────────────

/**
 * Quanto antes do repasse anterior um lançamento pode ter nascido e só ficar
 * disponível depois dele. Cartão leva 2 dias úteis, débito em conta uns 4,
 * conta nova até 14; 60 dias cobre com folga. O que escapar disso faz a
 * conta não fechar — e não fechar não marca nada.
 */
export const ANTECEDENCIA_DIAS = 60
export const TETO_DE_PAGINAS_DO_MANUAL = 50

/**
 * O repasse anterior que de fato tirou dinheiro do saldo: o falhado e o
 * cancelado devolvem o dinheiro (`payout_failure`/`payout_cancel`), então não
 * são fronteira. `certo: false` quando não deu para achar (todos os 20 mais
 * recentes falharam e há mais) — aí não se reconstrói nada.
 */
export async function repasseAnterior(stripe: Stripe, repasse: Pick<Repasse, 'criadoEm'>): Promise<{ anterior: Repasse | null; certo: boolean }> {
  const lista: any = await stripe.payouts.list({ created: { lt: repasse.criadoEm }, limit: 20 })
  const valido = (lista.data || []).find((p: any) => !['failed', 'canceled'].includes(String(p.status)))
  if (valido) return { anterior: paraRepasse(valido), certo: true }
  return { anterior: null, certo: !lista.has_more }
}

/**
 * Os lançamentos que ficaram disponíveis no saldo DEPOIS do repasse anterior
 * e até este (`desde < available_on ≤ ate`), sem o lançamento dos dois
 * repasses. Um repasse que falhou no meio entra com a ida e a volta, que se
 * anulam.
 */
export function naJanelaDoDisponivel(
  lancamentos: any[], desde: number | null, ate: number, excluir: (bt: any) => boolean,
): any[] {
  return (lancamentos || []).filter(bt => {
    if (excluir(bt)) return false
    const d = Number(bt?.available_on)
    if (!Number.isFinite(d)) return false
    return (desde === null || d > desde) && d <= ate
  })
}

export type MotivoDoManual = 'instantaneo' | 'incompleto' | 'nao_fecha'

export interface ReconstrucaoDoManual {
  detalhe: DetalheDoRepasse | null
  fecha: boolean
  desde: string | null        // o dia (do escritório) do repasse anterior; null = não houve
  disponivel: number | null   // o líquido que ficou disponível na janela
  motivo: MotivoDoManual | null
}

/** Reconstrói o repasse manual padrão. Só vale quando `fecha`. */
export async function detalharRepasseManual(stripe: Stripe, repasse: Repasse): Promise<ReconstrucaoDoManual> {
  const vazio = { detalhe: null, fecha: false, desde: null, disponivel: null }
  if (repasse.metodo === 'instant') return { ...vazio, motivo: 'instantaneo' }

  const { anterior, certo } = await repasseAnterior(stripe, repasse)
  if (!certo) return { ...vazio, motivo: 'incompleto' }
  const desde = anterior ? anterior.criadoEm : null
  const inicio = desde !== null ? desde - ANTECEDENCIA_DIAS * 86400 : null

  const { itens, completo } = await paginar(c => stripe.balanceTransactions.list({
    created: { ...(inicio !== null ? { gte: inicio } : {}), lte: repasse.criadoEm },
    limit: 100, expand: ['data.source'], ...(c ? { starting_after: c } : {}),
  }), TETO_DE_PAGINAS_DO_MANUAL)
  const desdeDia = anterior ? dataDaFirma(new Date(anterior.criadoEm * 1000)) : null
  if (!completo) return { ...vazio, desde: desdeDia, motivo: 'incompleto' }

  const naJanela = naJanelaDoDisponivel(itens, desde, repasse.criadoEm,
    bt => ehDoRepasse(bt, repasse) || (anterior !== null && ehDoRepasse(bt, anterior)))
  const detalhe = detalheDosLancamentos(naJanela, true)
  const fecha = fechaComORepasse(detalhe, repasse)
  return { detalhe, fecha, desde: desdeDia, disponivel: detalhe.liquido, motivo: fecha ? null : 'nao_fecha' }
}

// ── A resposta do "Perguntar ao Stripe" ─────────────────────────────────────

export interface RespostaDoStripe {
  repasse: { id: string; chegadaEm: string; valor: number; manual: boolean }
  detalhe: { bruto: number; taxa: number; reembolsos: number; outros: number; liquido: number; cobrancas: number }
  semRecebimento: number      // cobranças do repasse sem recebimento lançado
  selecionar: string[]        // as linhas do trânsito que a tela marca
  conferencia: ConferenciaDoDeposito
  aviso: string | null        // o que pede atenção antes de conciliar
  nota: string | null         // de onde veio a lista (o repasse manual)
}

export type MotivoSemExplicacao = MotivoDoManual

export type ExplicacaoDoRepasse =
  | { ok: true; resposta: RespostaDoStripe }
  | { ok: false; motivo: MotivoSemExplicacao; mensagem: string }

const PARA_O_AUTOMATICO =
  'Para os próximos repasses virem com a lista, mude no painel do Stripe o cronograma de repasse ' +
  'para automático (Settings → Payouts).'

function mensagemDoManual(r: ReconstrucaoDoManual, repasse: Repasse): string {
  // "Marque os recebimentos; a diferença vira taxa" era a frase de antes, e
  // ela induzia ao erro justamente no caso que mais aparece aqui: num repasse
  // de PARTE do saldo, marcar a cobrança lança como taxa o dinheiro que
  // continua no Stripe. Só a cobrança que veio INTEIRA se marca.
  const marque = 'Marque abaixo só as cobranças que você sabe que vieram INTEIRAS neste repasse: a diferença ' +
    'para o banco vira taxa, então ela tem de ser só a taxa do Stripe (no cartão, perto de 3%). Cobrança que ' +
    'veio só em parte não se concilia por aqui.'
  if (r.motivo === 'instantaneo') {
    return 'Este repasse foi instantâneo (Instant Payout). Repasse instantâneo não traz a lista do que veio ' +
      'nele e pode levar dinheiro que o Stripe ainda não tinha liberado — não há como montar a lista com ' +
      `segurança. ${marque}`
  }
  const desde = r.desde ? ` desde o repasse anterior (${fmtUS(r.desde)})` : ' desde o início da conta'
  if (r.motivo === 'incompleto') {
    return `Este repasse foi feito à mão no Stripe (repasse manual), que não traz a lista do que veio nele, e há ` +
      `lançamentos demais no saldo${desde} para o sistema conferir de uma vez. ${marque} ${PARA_O_AUTOMATICO}`
  }
  return `Este repasse foi feito à mão no Stripe (repasse manual), e repasse manual não traz a lista do que veio ` +
    `nele. O que ficou disponível no saldo do Stripe${desde} soma ${money(r.disponivel)}; o repasse foi de ` +
    `${money(repasse.valor)}. Como não bate, ele levou só parte do saldo, ou levou também saldo de antes — e ` +
    `não dá para dizer quais cobranças vieram nele. ${marque} ${PARA_O_AUTOMATICO}`
}

function mensagemQueNaoFecha(detalhe: DetalheDoRepasse, repasse: Repasse): string {
  if (!detalhe.completo) {
    return 'O Stripe tem mais lançamentos neste repasse do que o sistema lê de uma vez. Marque os recebimentos à mão.'
  }
  const emApuracao = repasse.apuracao === 'in_progress'
    ? ' O Stripe ainda está apurando este repasse — tente de novo mais tarde.'
    : ''
  return `O que o Stripe listou neste repasse soma ${money(detalhe.liquido)}, e o repasse foi de ` +
    `${money(repasse.valor)}.${emApuracao} Marcar uma lista que não fecha faria a diferença virar taxa; ` +
    'marque os recebimentos à mão.'
}

/**
 * O "Perguntar ao Stripe", de ponta a ponta, menos as leituras do banco:
 * o detalhe (pela lista do automático ou pela reconstrução do manual), a
 * conferência de que FECHA, o casamento com os recebimentos em trânsito e as
 * mensagens. A rota só lê e responde.
 */
export async function explicarRepasse(
  stripe: Stripe,
  repasse: Repasse,
  dados: {
    deposito: number
    transito: { id: string; amount: number; payment_id: string | null }[]
    recebimentos: { id: string; stripe_object?: string | null; reference?: string | null }[]
  },
): Promise<ExplicacaoDoRepasse> {
  let detalhe: DetalheDoRepasse | null = null
  let manual: ReconstrucaoDoManual | null = null

  if (repasse.automatico) {
    try {
      detalhe = await detalharRepasse(stripe, repasse)
    } catch (e) {
      if (!ehRecusaDeRepasseManual(e)) throw e
    }
  }
  if (detalhe) {
    if (!detalhe.completo || !fechaComORepasse(detalhe, repasse)) {
      return { ok: false, motivo: !detalhe.completo ? 'incompleto' : 'nao_fecha', mensagem: mensagemQueNaoFecha(detalhe, repasse) }
    }
  } else {
    manual = await detalharRepasseManual(stripe, repasse)
    if (!manual.fecha || !manual.detalhe) {
      return { ok: false, motivo: manual.motivo || 'nao_fecha', mensagem: mensagemDoManual(manual, repasse) }
    }
    detalhe = manual.detalhe
  }

  const casamento = casarRepasse(detalhe.cobrancas, dados.recebimentos || [])
  const porPagamento = new Map((dados.transito || []).map(t => [String(t.payment_id), t]))
  // Um recebimento, uma vez: repetido, a tela somaria o bruto em dobro e o
  // banco recusaria a lista (a contagem não bate). O banco garante o id único;
  // a seleção não depende disso.
  const propostos = Array.from(new Set(casamento.casados.map(String)))
    .map(pid => porPagamento.get(pid)).filter((t): t is NonNullable<typeof t> => !!t)

  const avisos: string[] = []
  if (detalhe.reembolsos < 0) {
    avisos.push(`Este repasse tem ${money(Math.abs(detalhe.reembolsos))} de reembolso a cliente. ` +
      'Devolução não é taxa — registre o estorno da fatura antes de conciliar, senão a ' +
      'devolução entra no livro como despesa de processamento.')
  }

  return {
    ok: true,
    resposta: {
      repasse: { id: repasse.id, chegadaEm: repasse.chegadaEm, valor: repasse.valor, manual: manual !== null },
      detalhe: {
        bruto: detalhe.bruto, taxa: detalhe.taxa,
        reembolsos: detalhe.reembolsos, outros: detalhe.outros, liquido: detalhe.liquido,
        cobrancas: detalhe.cobrancas.length,
      },
      // Cobrança que o Stripe repassou e que NÃO tem recebimento lançado: é
      // fatura paga que ninguém baixou. Sem isto, a diferença viraria "taxa".
      semRecebimento: casamento.semRecebimento.length,
      selecionar: propostos.map(t => t.id),
      conferencia: conferirDeposito(dados.deposito, propostos),
      aviso: avisos.length ? avisos.join(' ') : null,
      nota: manual
        ? `Repasse manual: o Stripe não diz o que vai dentro dele. O sistema montou a lista pelo que ficou ` +
          `disponível no saldo${manual.desde ? ` desde o repasse anterior (${fmtUS(manual.desde)})` : ''}, e ela ` +
          `fecha ao centavo com o repasse (${money(repasse.valor)}). Confira antes de conciliar.`
        : null,
    },
  }
}
