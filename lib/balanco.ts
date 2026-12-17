// lib/balanco.ts — o Balanço Patrimonial (cash basis), por partidas dobradas.
//
// O Balanço anterior era "simplificado" e não fechava, porque não era um
// balanço: o caixa era o saldo corrido do último extrato (conta do Plaid,
// que não traz saldo corrido, nem aparecia), o ativo somava só as compras do
// ANO e em valor absoluto (vender o equipamento AUMENTAVA o ativo), o
// empréstimo ficava fora do passivo e não havia patrimônio — no lugar dele,
// "Assets − Liabilities". Não dava para pôr no formato do QuickBooks, que
// termina em TOTAL LIABILITIES AND EQUITY = TOTAL ASSETS.
//
// Aqui cada lançamento tem as duas pernas: a conta bancária (ou o cartão)
// em que o dinheiro passou e a conta do plano em que ele foi classificado.
//   · Caixa de cada conta = saldo de abertura + todos os lançamentos até a
//     data (qualquer situação, menos o excluído): é o que o BANCO mostra.
//   · Cartão = a mesma conta, com o sinal trocado (dívida positiva).
//   · Conta de ativo do plano: o que saiu do banco para ela (-valor),
//     acumulado desde o começo — não só no ano.
//   · Conta de passivo do plano: o que entrou dela (+valor), acumulado. Pagar
//     o empréstimo DIMINUI a dívida; sem o saldo inicial do empréstimo
//     lançado, ela fica negativa — exatamente como o QuickBooks mostra.
//   · Patrimônio: as contas "fora do resultado" do plano (retirada, aporte do
//     sócio), o Retained Earnings e o resultado do ano até a data (Net
//     Income) — a MESMA conta do P&L (grupoNoResultado, só o livro aprovado),
//     senão o Net Income do Balanço diverge do P&L do mesmo ano.
//
// RETAINED EARNINGS JUNTA QUATRO COISAS (decisão do sócio, 11/2026: o
// Balanço não mostra Opening Balance Equity nem Transfers in Transit):
//   · o resultado dos anos anteriores (o P&L aprovado antes de 1º de janeiro);
//   · a conta "Retained Earnings" do plano, se houver lançamento nela;
//   · o SALDO DE ABERTURA das contas (o deduzido da referência, abaixo, e a
//     conta "Opening Balance Equity" do plano, que a importação do QuickBooks
//     traz) — é o que o contador faz no QuickBooks ao zerar o OBE;
//   · as TRANSFERÊNCIAS SEM PAR até a data: transferência ou pagamento de
//     cartão com uma ponta só (a outra caiu depois da data, ou está numa conta
//     ou num período que não está no sistema). Aqui o caixa vem do banco, e no
//     QuickBooks a transferência é UM lançamento com as duas pontas: lá isso
//     não existe.
// Apagar as duas linhas sem levar o valor a lugar nenhum deixaria o ativo
// diferente do passivo + patrimônio. A composição vai em `composicaoDosLucros`
// e aparece nas notas da equipe — saldo de abertura alto ou transferência sem
// par grande é sinal de histórico faltando ou de conta cadastrada em dobro.
// A linha que FICA é "Transactions Awaiting Review": o líquido do que está na
// fila (pending/auto) até a data — o dinheiro passou pelo banco, a
// classificação ainda não. Some quando a fila é revisada.
// Com tudo isso o Balanço fecha por construção, ao centavo.
//
// SALDO DE ABERTURA. O sistema não tem um "saldo inicial" digitado por conta;
// ele é deduzido de uma REFERÊNCIA: um saldo conhecido numa data. A
// referência tem de ser DA DATA DO BALANÇO OU DE ANTES — vale a mais recente
// até ela. A primeira versão aceitava a mais próxima mesmo DEPOIS da data e,
// para conta do Plaid, a única referência é o saldo de HOJE: o Balanço de
// 31/12/2025 partia do saldo de 11/2026 e desfazia os lançamentos de 2026.
// Isso só fecha se todos os lançamentos de 2026 estiverem no sistema — no CD
// da Activation Church não estavam (o Plaid quase não manda movimento de CD),
// e o MESMO Balanço de 31/12/2025 deu $701,984.92 num dia e $603,975.47 dois
// dias depois. Período fechado não muda com o que acontece depois dele. A
// conta sem referência até a data fica só com os lançamentos do sistema, e a
// estimativa pelo saldo posterior vai para as notas da equipe, para conferir
// com o extrato — nunca para o demonstrativo. São três referências:
//   1. a conciliação concluída (o saldo final do extrato que a equipe digitou);
//   2. o saldo corrido do extrato importado (CSV, PDF, QuickBooks), no FIM do
//      dia — a ordem das linhas dentro do dia não é conhecida, então o fim do
//      dia é o saldo que não é o "anterior" de nenhuma outra linha;
//   3. o saldo que o banco informou na última sincronização (Plaid).
// Abertura = referência − lançamentos do banco até a data dela. Lançamento
// MANUAL (cheque ainda não compensado, ajuste) e a conta de passagem do caixa
// da firma não passam pelo saldo do banco: ficam fora dessa conta e entram no
// caixa por cima, como no QuickBooks. Conta sem referência abre em zero e a
// tela da equipe avisa.
// EXCETO o que foi CONCILIADO: o lançamento marcado numa conciliação concluída
// de data até a da referência estava no extrato — é a linha que a importação
// não trouxe e alguém digitou à mão para a conciliação fechar —, e portanto já
// está DENTRO do saldo conciliado. Somá-lo por cima contava duas vezes: a
// Braintree da Activation Church, conciliada em 12/31/2025 com $34,251.62,
// saía no Balanço com $5,437.03 (os manuais conciliados, −$28,814.59, por cima).
// O manual conciliado DEPOIS da data da referência (o cheque que compensou no
// mês seguinte) segue por cima: naquela data ele ainda não tinha passado.
//
// O LANÇAMENTO DE DIÁRIO (lib/razao.ts) entra como os outros, pelo lado do
// plano (valor = crédito − débito), mas NÃO TEM PERNA DE BANCO: não pertence
// a conta bancária nenhuma e não é "Transactions Without a Bank Account"
// (`temPernaDeBanco`). As linhas de um lançamento somam zero, então o
// Balanço continua fechando por construção — a depreciação tira do ativo
// (acumulada) o mesmo que tira do patrimônio (o Net Income, pela despesa).

import { grupoNoResultado, MOVIMENTOS_DE_BALANCO, CONTA_SEM_NOME } from './grupo-do-resultado.ts'
import { ORIGENS_DE_PASSAGEM } from './fluxo-de-caixa.ts'
import { dataDaFirma } from './dia-da-firma.ts'
import { ehCartao } from './tipo-de-conta.ts'
import { ORIGEM_DO_DIARIO } from './razao.ts'

/** O livro: o que o P&L soma. */
export const STATUS_DO_LIVRO: readonly string[] = ['approved', 'reviewed']
/** Fora de tudo: a linha excluída não é movimento (duplicata, linha de resumo do extrato). */
export const STATUS_FORA: readonly string[] = ['excluded']
/** Não passam pelo saldo do banco: o lançamento manual e a conta de passagem. */
export const ORIGENS_FORA_DO_BANCO: readonly string[] = ['manual', ...ORIGENS_DE_PASSAGEM]

/** A conta do plano com este nome (a importação do QuickBooks a traz) entra no saldo de abertura — que compõe o Retained Earnings. */
export const CONTA_DE_ABERTURA = 'Opening Balance Equity'
export const CONTA_DE_LUCROS_ACUMULADOS = 'Retained Earnings'

/** Cartão de crédito: a definição é UMA, em lib/tipo-de-conta.ts (a conciliação usa a mesma). */
export { ehCartao }

export interface ContaDoBalanco {
  id: string
  name?: string | null
  type?: string | null
  current_balance?: unknown
  balance_as_of?: unknown
  /** Desativada (juntada a outra): sai das listas do Banking, mas o Balanço a lê. */
  active?: unknown
}

export interface LancamentoDoBalanco {
  account_id?: string | null
  tx_date: unknown
  amount: unknown
  balance?: unknown
  category?: string | null
  status?: string | null
  source?: string | null
  /** A conciliação em que o lançamento foi marcado (bank_reconciliations.id). */
  reconciliation_id?: string | null
}

export interface ConciliacaoDoBalanco {
  id?: unknown
  account_id?: unknown
  statement_date: unknown
  ending_balance: unknown
  status?: unknown
}

export type FonteDoSaldo = 'conciliacao' | 'extrato' | 'banco'

/** Um saldo conhecido numa data, em centavos e com o sinal do livro (cartão: dívida negativa). */
export interface Referencia { data: string; saldo: number; fonte: FonteDoSaldo }

const DATA = /^\d{4}-\d{2}-\d{2}$/
const dia = (v: unknown) => String(v ?? '').slice(0, 10)

function centavos(v: unknown): number | null {
  if (v === null || v === undefined || v === '') return null
  const n = Math.round(Number(v) * 100)
  return Number.isFinite(n) ? n : null
}
const c0 = (v: unknown) => centavos(v) ?? 0

const doBanco = (l: LancamentoDoBalanco) => !ORIGENS_FORA_DO_BANCO.includes(String(l.source ?? ''))

/**
 * A linha do diário (depreciação, abertura e baixa de bem, lançamento manual
 * de diário) não passou por conta bancária nenhuma: só o lado do plano conta.
 */
export const temPernaDeBanco = (l: Pick<LancamentoDoBalanco, 'source'>): boolean => String(l.source ?? '') !== ORIGEM_DO_DIARIO

/**
 * Em que sentido o saldo corrido do extrato anda: +1 quando sobe com a
 * entrada (conta corrente), -1 quando desce (fatura de cartão, em que o saldo
 * é a dívida). Decide pelos próprios dados — cada par de linhas seguidas vota
 * — e, sem votos suficientes, fica com o padrão do tipo da conta.
 */
export function sentidoDoSaldoCorrido(
  linhas: readonly { tx_date: unknown; amount: unknown; balance?: unknown }[],
  padrao: 1 | -1,
): 1 | -1 {
  const ls = linhas
    .map((l, i) => ({ d: dia(l.tx_date), a: c0(l.amount), b: centavos(l.balance), i }))
    .filter(l => l.b !== null)
    .sort((x, y) => (x.d < y.d ? -1 : x.d > y.d ? 1 : x.i - y.i))
  let mesmo = 0, inverso = 0
  for (let k = 1; k < ls.length; k++) {
    const delta = (ls[k].b as number) - (ls[k - 1].b as number), a = ls[k].a
    if (a === 0) continue
    if (delta === a) mesmo++
    else if (delta === -a) inverso++
  }
  if (mesmo >= 2 && mesmo > inverso) return 1
  if (inverso >= 2 && inverso > mesmo) return -1
  return padrao
}

/**
 * O saldo no FIM do dia, pelas linhas do extrato daquele dia. A ordem delas
 * dentro do dia não é conhecida (o id é aleatório, a importação grava tudo no
 * mesmo instante); mas cada linha diz o saldo depois dela, e o saldo ANTES
 * dela é esse menos o valor. O último saldo do dia é o único que não é o
 * "antes" de nenhuma outra linha. Mais de um candidato (ou nenhum) é
 * ambíguo: aquele dia não serve de referência.
 */
export function saldoNoFimDoDia(linhas: readonly { amount: unknown; balance?: unknown }[], sentido: 1 | -1): number | null {
  const ls = linhas
    .map(l => ({ a: c0(l.amount), b: centavos(l.balance) }))
    .filter((l): l is { a: number; b: number } => l.b !== null)
  if (!ls.length) return null
  const antes = ls.map(l => l.b - sentido * l.a)
  const candidatos = new Set<number>()
  ls.forEach((l, i) => {
    if (!antes.some((p, j) => j !== i && p === l.b)) candidatos.add(l.b)
  })
  return candidatos.size === 1 ? Array.from(candidatos)[0] : null
}

/** As referências de saldo de UMA conta: conciliações, extrato e banco. */
export function referenciasDaConta(o: {
  cartao: boolean
  /** Os lançamentos da conta, já sem os excluídos. */
  lancamentos: readonly LancamentoDoBalanco[]
  conciliacoes?: readonly ConciliacaoDoBalanco[]
  saldoDoBanco?: unknown
  /** Data (do escritório) em que o banco informou o saldo. */
  saldoDoBancoEm?: string | null
}): Referencia[] {
  const refs: Referencia[] = []
  for (const c of o.conciliacoes || []) {
    // Só a concluída: a em andamento ainda não fechou com o extrato.
    if (String(c.status ?? '') !== 'completed') continue
    const d = dia(c.statement_date), s = centavos(c.ending_balance)
    if (DATA.test(d) && s !== null) refs.push({ data: d, saldo: s, fonte: 'conciliacao' })
  }
  const comSaldo = o.lancamentos.filter(l => doBanco(l) && centavos(l.balance) !== null && DATA.test(dia(l.tx_date)))
  if (comSaldo.length) {
    const sentido = sentidoDoSaldoCorrido(comSaldo, o.cartao ? -1 : 1)
    const porDia = new Map<string, LancamentoDoBalanco[]>()
    for (const l of comSaldo) {
      const d = dia(l.tx_date)
      const lista = porDia.get(d)
      if (lista) lista.push(l)
      else porDia.set(d, [l])
    }
    porDia.forEach((ls, d) => {
      const fim = saldoNoFimDoDia(ls, sentido)
      if (fim !== null) refs.push({ data: d, saldo: sentido * fim, fonte: 'extrato' })
    })
  }
  const sb = centavos(o.saldoDoBanco), db = dia(o.saldoDoBancoEm)
  // O banco informa a dívida do cartão como número positivo.
  if (sb !== null && DATA.test(db)) refs.push({ data: db, saldo: o.cartao ? -sb : sb, fonte: 'banco' })
  return refs
}

const PRIORIDADE: Record<FonteDoSaldo, number> = { conciliacao: 0, extrato: 1, banco: 2 }

/**
 * A referência que vale para a data do Balanço: a mais RECENTE entre as da
 * data ou de antes — nunca uma posterior (ver o cabeçalho). No empate de
 * data, conciliação, extrato e banco, nessa ordem. Nenhuma até a data: null,
 * e a conta fica só com os lançamentos do sistema.
 */
export function escolherReferencia(refs: readonly Referencia[], corte: string): Referencia | null {
  let melhor: Referencia | null = null
  for (const r of refs) {
    if (r.data > corte) continue
    if (!melhor || r.data > melhor.data || (r.data === melhor.data && PRIORIDADE[r.fonte] < PRIORIDADE[melhor.fonte])) melhor = r
  }
  return melhor
}

/**
 * A referência mais próxima DEPOIS da data — só para a estimativa das notas
 * da equipe ("pelo saldo que o banco informou em…, seriam $X"), quando não há
 * nenhuma até a data. Nunca entra no demonstrativo.
 */
export function referenciaPosterior(refs: readonly Referencia[], corte: string): Referencia | null {
  let melhor: Referencia | null = null
  for (const r of refs) {
    if (r.data <= corte) continue
    if (!melhor || r.data < melhor.data || (r.data === melhor.data && PRIORIDADE[r.fonte] < PRIORIDADE[melhor.fonte])) melhor = r
  }
  return melhor
}

/** Onde a conta do plano entra no Balanço. */
export type LadoNoBalanco = 'resultado' | 'ativo' | 'passivo' | 'patrimonio' | 'movimento'

const tem = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k)

/**
 * 'resultado' é EXATAMENTE o que o P&L soma (grupoNoResultado: conta fora do
 * plano é despesa); 'movimento' são as contas que o motor grava pelo nome
 * (transferência, pagamento de cartão, depósito da passagem); o resto segue o
 * grupo do plano, e o que não é ativo nem passivo é patrimônio.
 */
export function ladoNoBalanco(conta: string, plano: Readonly<Record<string, string | null | undefined>>): LadoNoBalanco {
  const nome = String(conta ?? '').trim()
  const i = nome.indexOf(':')
  const mae = i > 0 ? nome.slice(0, i).trim() : null
  if (MOVIMENTOS_DE_BALANCO.includes(nome) || (mae !== null && MOVIMENTOS_DE_BALANCO.includes(mae))) return 'movimento'
  if (grupoNoResultado(String(conta ?? ''), plano) !== null) return 'resultado'
  const grupo = tem(plano, String(conta)) ? plano[String(conta)] : mae !== null && tem(plano, mae) ? plano[mae] : undefined
  if (grupo === 'asset') return 'ativo'
  if (grupo === 'liability') return 'passivo'
  return 'patrimonio'
}

/**
 * Onde a perna do PLANO de um lançamento cai no Balanço (a outra perna é a
 * conta bancária em que o dinheiro passou). É UMA função porque duas leem:
 * `montarBalanco` soma por ela e `detalharLinha` lista por ela — se cada uma
 * decidisse à sua maneira, o detalhe de uma linha somaria outro número.
 */
export type DestinoNoBalanco =
  /** Transferência e pagamento de cartão: compõem o Retained Earnings (a ponta sem par). */
  | { tipo: 'movimento' }
  /** Na fila (não aprovado): "Transactions Awaiting Review". */
  | { tipo: 'aguardando' }
  /** Resultado: Net Income (ano da data) ou, antes de 1º de janeiro, o Retained Earnings. */
  | { tipo: 'resultado'; anterior: boolean }
  | { tipo: 'ativo' | 'passivo' | 'patrimonio'; conta: string }

export function destinoNoBalanco(
  l: LancamentoDoBalanco,
  plano: Readonly<Record<string, string | null | undefined>>,
  inicioDoExercicio: string,
): DestinoNoBalanco {
  const conta = l.category || CONTA_SEM_NOME
  const lado = ladoNoBalanco(conta, plano)
  // Transferência e pagamento de cartão: regra do motor, qualquer situação
  // (as duas pontas se anulam; o que sobra é a ponta sem par até a data).
  if (lado === 'movimento') return { tipo: 'movimento' }
  if (!STATUS_DO_LIVRO.includes(String(l.status ?? ''))) return { tipo: 'aguardando' }
  if (lado === 'resultado') return { tipo: 'resultado', anterior: dia(l.tx_date) < inicioDoExercicio }
  return { tipo: lado, conta }
}

/** As contas do plano que entram no Retained Earnings, e não numa linha própria do patrimônio. */
const mesmaConta = (k: string, alvo: string) => k.trim().toLowerCase() === alvo.toLowerCase()
export const ehContaDoRetainedEarnings = (conta: string) =>
  mesmaConta(conta, CONTA_DE_ABERTURA) || mesmaConta(conta, CONTA_DE_LUCROS_ACUMULADOS)

export interface SaldoDeConta {
  id: string
  nome: string
  cartao: boolean
  /** Na data, em centavos e com o sinal do livro (cartão: dívida negativa). */
  saldo: number
  abertura: number
  /** A referência usada: da data do Balanço ou de antes. Null: só os lançamentos do sistema. */
  referencia: Referencia | null
  /**
   * Só quando não há referência até a data: o saldo na data que a referência
   * POSTERIOR daria, desfazendo os lançamentos de depois. É para conferir com
   * o extrato nas notas da equipe — o demonstrativo não usa.
   */
  estimativa: { saldo: number; referencia: Referencia } | null
}

/** `id`: só nas contas bancárias e nos cartões — é por ele que a linha abre o detalhe. */
export interface LinhaDeValor { conta: string; valor: number; id?: string }

export interface Balanco {
  corte: string
  inicioDoExercicio: string
  /** Todas as contas bancárias e cartões, com ou sem saldo (para as notas da equipe). */
  contas: SaldoDeConta[]
  /** Ativo: contas bancárias com saldo ≠ 0, em ordem alfabética. */
  bancos: LinhaDeValor[]
  /** Ativo: lançamentos sem conta bancária (o caixa deles não tem onde ficar). */
  semConta: { quantidade: number; valor: number }
  /** Ativo: contas de ativo do plano. */
  outrosAtivos: LinhaDeValor[]
  /** Passivo: cartões, dívida positiva. */
  cartoes: LinhaDeValor[]
  /** Passivo: contas de passivo do plano. */
  outrosPassivos: LinhaDeValor[]
  /** Patrimônio: as contas do plano (retirada, aporte), em ordem alfabética — sem a de abertura nem a de lucros acumulados. */
  patrimonio: LinhaDeValor[]
  /** Retained Earnings como sai no Balanço: a soma das quatro partes de `composicaoDosLucros`. */
  lucrosAcumulados: number
  /** De onde vem o Retained Earnings — para as notas da equipe. */
  composicaoDosLucros: {
    /** P&L aprovado antes de 1º de janeiro do ano da data. */
    resultadoAnterior: number
    /** Lançamentos na conta "Retained Earnings" do plano. */
    contaDoPlano: number
    /** Saldo de abertura das contas (deduzido da referência) + a conta "Opening Balance Equity" do plano. */
    saldoDeAbertura: number
    /** Transferências e pagamentos de cartão com uma ponta só até a data (líquido). */
    transferenciasSemPar: number
  }
  aguardandoRevisao: { quantidade: number; valor: number }
  resultadoDoExercicio: number
  totais: { ativo: number; passivo: number; patrimonio: number; passivoEPatrimonio: number }
  /** Ativo = passivo + patrimônio, ao centavo. Por construção é sempre verdade; a rota confere. */
  fecha: boolean
}

const ordem = (a: string, b: string) => a.localeCompare(b, 'en', { sensitivity: 'base' })
const soma = (ls: readonly LinhaDeValor[]) => ls.reduce((s, l) => s + l.valor, 0)
const naoZeradas = (m: Map<string, number>) =>
  Array.from(m.entries()).filter(([, v]) => v !== 0).map(([conta, valor]) => ({ conta, valor })).sort((a, b) => ordem(a.conta, b.conta))

function diaDoBanco(instante: unknown): string | null {
  if (instante === null || instante === undefined || instante === '') return null
  const d = new Date(String(instante))
  return Number.isNaN(d.getTime()) ? null : dataDaFirma(d)
}

/**
 * As contas sem saldo conhecido até a data, em dois grupos, para o alerta da
 * tela e as notas da equipe:
 *  · `foraDoBalanco`: nenhum lançamento até a data e nenhum saldo — a linha
 *    NÃO aparece no demonstrativo, mas a conta existe (a estimativa pelo saldo
 *    de depois não é zero). Foi assim que o cartão da Capital One "sumiu" do
 *    Balanço de 2025: ela só entrega 90 dias de histórico ao Plaid;
 *  · `soLancamentos`: aparecem, mas só com a soma dos lançamentos do sistema.
 */
export function contasSemSaldoNaData(b: Pick<Balanco, 'contas'>): { foraDoBalanco: SaldoDeConta[]; soLancamentos: SaldoDeConta[] } {
  const sem = b.contas.filter(c => !c.referencia)
  return {
    foraDoBalanco: sem.filter(c => c.saldo === 0 && !!c.estimativa && c.estimativa.saldo !== 0),
    soLancamentos: sem.filter(c => c.saldo !== 0),
  }
}

/** O que o Balanço recebe: as contas, TODOS os lançamentos, as conciliações e o plano. */
export interface EntradaDoBalanco<T extends LancamentoDoBalanco = LancamentoDoBalanco> {
  contas: readonly ContaDoBalanco[]
  /** TODOS os lançamentos do cliente, de qualquer data: a referência pode ser posterior à data do Balanço. */
  lancamentos: readonly T[]
  conciliacoes?: readonly ConciliacaoDoBalanco[]
  /** nome da conta → grupo (bookkeeping_categories.kind) */
  plano: Readonly<Record<string, string | null | undefined>>
  /** YYYY-MM-DD */
  corte: string
}

/**
 * A preparação que `montarBalanco` e `detalharLinha` fazem igual: os
 * lançamentos vivos, o saldo de cada conta (referência, abertura) e o que
 * conta como "do banco" até uma data. Uma só, para o detalhe de uma linha
 * nunca somar outro número que o Balanço.
 */
function prepararLivro<T extends LancamentoDoBalanco>(e: EntradaDoBalanco<T>) {
  const corte = e.corte
  const inicio = `${corte.slice(0, 4)}-01-01`
  const vivos = e.lancamentos.filter(l => !STATUS_FORA.includes(String(l.status ?? '')) && DATA.test(dia(l.tx_date)))

  // ── As contas bancárias e os cartões ───────────────────────────────────
  const porConta = new Map<string, T[]>()
  for (const l of vivos) {
    if (!temPernaDeBanco(l)) continue
    const k = String(l.account_id ?? '')
    const lista = porConta.get(k)
    if (lista) lista.push(l)
    else porConta.set(k, [l])
  }
  const concPorConta = new Map<string, ConciliacaoDoBalanco[]>()
  for (const c of e.conciliacoes || []) {
    const k = String(c.account_id ?? '')
    const lista = concPorConta.get(k)
    if (lista) lista.push(c)
    else concPorConta.set(k, [c])
  }
  // Onde cada conciliação CONCLUÍDA fechou: o lançamento marcado nela estava no
  // extrato daquela data, seja qual for a origem (ver o cabeçalho).
  const conciliadaEm = new Map<string, string>()
  for (const c of e.conciliacoes || []) {
    const d = dia(c.statement_date)
    if (String(c.status ?? '') === 'completed' && c.id != null && DATA.test(d)) conciliadaEm.set(String(c.id), d)
  }
  const noBancoAte = (l: LancamentoDoBalanco, data: string): boolean => {
    if (doBanco(l)) return true
    const em = l.reconciliation_id ? conciliadaEm.get(String(l.reconciliation_id)) : undefined
    return em !== undefined && em <= data
  }
  const ids = new Set<string>()
  const contas: SaldoDeConta[] = e.contas.map(c => {
    const id = String(c.id)
    ids.add(id)
    const cartao = ehCartao(c.type)
    const ls = porConta.get(id) || []
    const refs = referenciasDaConta({
      cartao, lancamentos: ls, conciliacoes: concPorConta.get(id) || [],
      saldoDoBanco: c.current_balance, saldoDoBancoEm: diaDoBanco(c.balance_as_of),
    })
    // Abertura = referência − lançamentos do banco até a data dela.
    const aberturaPela = (r: Referencia) => r.saldo - ls.filter(l => dia(l.tx_date) <= r.data && noBancoAte(l, r.data)).reduce((s, l) => s + c0(l.amount), 0)
    const mov = ls.filter(l => dia(l.tx_date) <= corte).reduce((s, l) => s + c0(l.amount), 0)
    const ref = escolherReferencia(refs, corte)
    const abertura = ref ? aberturaPela(ref) : 0
    const posterior = ref ? null : referenciaPosterior(refs, corte)
    const estimativa = posterior ? { saldo: aberturaPela(posterior) + mov, referencia: posterior } : null
    return { id, nome: String(c.name || 'Account'), cartao, saldo: abertura + mov, abertura, referencia: ref, estimativa }
  })
  return { corte, inicio, vivos, porConta, ids, contas, noBancoAte }
}

export function montarBalanco(e: EntradaDoBalanco): Balanco {
  const { corte, inicio, vivos, ids, contas } = prepararLivro(e)

  // ── As duas pernas de cada lançamento até a data ───────────────────────
  let semContaValor = 0, semContaQtd = 0
  let movimento = 0, aguardando = 0, aguardandoQtd = 0, lucros = 0, resultado = 0
  const ativos = new Map<string, number>(), passivos = new Map<string, number>(), patrimonio = new Map<string, number>()
  const somar = (m: Map<string, number>, k: string, v: number) => m.set(k, (m.get(k) || 0) + v)
  for (const l of vivos) {
    const d = dia(l.tx_date)
    if (d > corte) continue
    const a = c0(l.amount)
    if (temPernaDeBanco(l) && !ids.has(String(l.account_id ?? ''))) { semContaValor += a; semContaQtd++ }
    const destino = destinoNoBalanco(l, e.plano, inicio)
    if (destino.tipo === 'movimento') movimento += a
    else if (destino.tipo === 'aguardando') { aguardando += a; aguardandoQtd++ }
    else if (destino.tipo === 'resultado') { if (destino.anterior) lucros += a; else resultado += a }
    else if (destino.tipo === 'ativo') somar(ativos, destino.conta, -a)
    else if (destino.tipo === 'passivo') somar(passivos, destino.conta, a)
    else somar(patrimonio, destino.conta, a)
  }

  // ── Patrimônio ──────────────────────────────────────────────────────────
  // O saldo de abertura e as transferências sem par compõem o Retained
  // Earnings (decisão do sócio — ver o cabeçalho). A conta "Opening Balance
  // Equity" e a "Retained Earnings" do plano saem da lista e entram nele.
  const aberturaDeContas = contas.reduce((s, c) => s + c.abertura, 0)
  let aberturaDoPlano = 0, lucrosDoPlano = 0
  patrimonio.forEach((v, k) => {
    if (mesmaConta(k, CONTA_DE_ABERTURA)) { aberturaDoPlano += v; patrimonio.delete(k) }
    else if (mesmaConta(k, CONTA_DE_LUCROS_ACUMULADOS)) { lucrosDoPlano += v; patrimonio.delete(k) }
  })
  const composicaoDosLucros = {
    resultadoAnterior: lucros,
    contaDoPlano: lucrosDoPlano,
    saldoDeAbertura: aberturaDeContas + aberturaDoPlano,
    transferenciasSemPar: movimento,
  }
  const lucrosAcumulados = composicaoDosLucros.resultadoAnterior + composicaoDosLucros.contaDoPlano
    + composicaoDosLucros.saldoDeAbertura + composicaoDosLucros.transferenciasSemPar
  const contasDePatrimonio = naoZeradas(patrimonio)

  const bancos = contas.filter(c => !c.cartao && c.saldo !== 0).map(c => ({ conta: c.nome, valor: c.saldo, id: c.id })).sort((a, b) => ordem(a.conta, b.conta))
  const cartoes = contas.filter(c => c.cartao && c.saldo !== 0).map(c => ({ conta: c.nome, valor: -c.saldo, id: c.id })).sort((a, b) => ordem(a.conta, b.conta))
  const outrosAtivos = naoZeradas(ativos), outrosPassivos = naoZeradas(passivos)

  const ativo = soma(bancos) + semContaValor + soma(outrosAtivos)
  const passivo = soma(cartoes) + soma(outrosPassivos)
  const pl = soma(contasDePatrimonio) + lucrosAcumulados + aguardando + resultado
  return {
    corte, inicioDoExercicio: inicio, contas,
    bancos, semConta: { quantidade: semContaQtd, valor: semContaValor }, outrosAtivos,
    cartoes, outrosPassivos,
    patrimonio: contasDePatrimonio, lucrosAcumulados, composicaoDosLucros,
    aguardandoRevisao: { quantidade: aguardandoQtd, valor: aguardando }, resultadoDoExercicio: resultado,
    totais: { ativo, passivo, patrimonio: pl, passivoEPatrimonio: passivo + pl },
    fecha: ativo === passivo + pl,
  }
}

// ── O DETALHE DE UMA LINHA ─────────────────────────────────────────────────
// Decisão do sócio (11/2026): cada linha do Balanço abre os lançamentos que a
// compõem (só sócio e gerente — lib/balanco-detalhe.ts). O pedido veio de um
// caso real: "Transactions Awaiting Review −2,698.18" com o Banking dizendo
// "Para revisar: 0" em todas as contas, e nenhum jeito de ver QUAIS eram.
// O detalhe sai da MESMA preparação e da MESMA `destinoNoBalanco` do
// Balanço, e a soma das partes é o número da linha ao centavo
// (`detalheFecha`); a rota ainda confere contra `montarBalanco` antes de
// mostrar (`valorDaLinhaNoBalanco`).

/** Uma linha do Balanço que se abre. */
export type LinhaDoBalanco =
  /** Conta bancária ou cartão. */
  | { tipo: 'banco'; id: string }
  /** "Transactions Without a Bank Account". */
  | { tipo: 'sem-conta' }
  /** Conta do plano: Other Assets, Other Current Liabilities, Equity. */
  | { tipo: 'ativo' | 'passivo' | 'patrimonio'; conta: string }
  /** Retained Earnings. */
  | { tipo: 'lucros' }
  /** Transactions Awaiting Review. */
  | { tipo: 'aguardando' }

/** Um lançamento no detalhe: `valor` em centavos, no SINAL DA LINHA do Balanço (cartão: a dívida positiva). */
export interface ItemDoDetalhe<T> { lancamento: T; valor: number }
export interface SubtotalDoDetalhe { chave: string; valor: number; ano?: number; contaId?: string; nome?: string }

export type ChaveDaParte =
  | 'referencia' | 'depois' | 'por-cima' | 'lancamentos'
  | 'anteriores' | 'conta-de-lucros' | 'abertura-contas' | 'abertura-plano' | 'sem-par'

export interface ParteDoDetalhe<T> {
  chave: ChaveDaParte
  /** Centavos, no sinal da linha. A soma das partes é o valor da linha. */
  valor: number
  /** Os lançamentos que somam `valor`. */
  itens?: ItemDoDetalhe<T>[]
  /** Subtotais que somam `valor` (resultado por ano, abertura por conta). */
  subtotais?: SubtotalDoDetalhe[]
  /** 'referencia': o saldo conhecido e quantos lançamentos até ele já estão dentro. */
  referencia?: Referencia
  dentroDaReferencia?: number
  /** 'sem-par': quantos lançamentos formam pares e se anulam (não são listados). */
  pareados?: number
}

export interface DetalheDaLinha<T> {
  linha: LinhaDoBalanco
  /** Centavos, como a linha aparece no Balanço. */
  valor: number
  /** -1 no cartão: o Balanço mostra a dívida positiva, e os itens vêm nesse sinal. */
  sinal: 1 | -1
  partes: ParteDoDetalhe<T>[]
  /** Só na conta bancária ou no cartão. */
  conta?: SaldoDeConta
}

/** O número que a linha mostra no Balanço montado — a conferência independente do detalhe. Null: a linha não existe. */
export function valorDaLinhaNoBalanco(b: Balanco, linha: LinhaDoBalanco): number | null {
  // Pelo nome SEM espaço nas pontas, como `linhasDasContas` agrupa a linha que se vê.
  const daLista = (ls: readonly LinhaDeValor[], conta: string) =>
    ls.filter(l => l.conta.trim() === conta.trim()).reduce((s, l) => s + l.valor, 0)
  switch (linha.tipo) {
    case 'banco': {
      const c = b.contas.find(x => x.id === linha.id)
      return c ? (c.cartao ? -c.saldo : c.saldo) : null
    }
    case 'sem-conta': return b.semConta.valor
    case 'ativo': return daLista(b.outrosAtivos, linha.conta)
    case 'passivo': return daLista(b.outrosPassivos, linha.conta)
    case 'patrimonio': return ehContaDoRetainedEarnings(linha.conta) ? null : daLista(b.patrimonio, linha.conta)
    case 'lucros': return b.lucrosAcumulados
    case 'aguardando': return b.aguardandoRevisao.valor
  }
}

/** A soma das partes é o valor da linha, e a de cada parte é o que ela lista. */
export function detalheFecha(d: DetalheDaLinha<unknown>): boolean {
  const soma = (xs: readonly { valor: number }[]) => xs.reduce((s, x) => s + x.valor, 0)
  if (soma(d.partes) !== d.valor) return false
  return d.partes.every(p => (!p.itens || soma(p.itens) === p.valor) && (!p.subtotais || soma(p.subtotais) === p.valor)
    && (p.itens || p.subtotais || p.chave === 'referencia'))
}

const DIA_MS = 86400000
const emDias = (d: string) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10))) / DIA_MS

/**
 * Transferências e pagamentos de cartão: quais formam PAR (mesmo valor com
 * sinal oposto, até `janelaDias` de distância) e quais sobram. Os pares se
 * anulam, então a soma dos que sobram é exatamente o líquido de todos — é o
 * que o Balanço põe no Retained Earnings como "ponta sem par". Os pares saem
 * do mais provável para o menos: OUTRA conta antes da mesma (a mesma conta é
 * estorno, não transferência), depois o mais PRÓXIMO na data — senão uma
 * linha de mesmo valor dias antes roubava o par da transferência do dia.
 * Linha de valor zero não muda a soma e não é listada.
 * É para MOSTRAR: o total não depende do pareamento.
 */
export function parearMovimentos(
  ls: readonly { account_id?: unknown; tx_date: unknown; amount: unknown }[],
  janelaDias = 7,
): { semPar: number[]; pareados: number } {
  const xs = ls
    .map((l, i) => ({ i, c: c0(l.amount), d: dia(l.tx_date), conta: String(l.account_id ?? ''), par: false }))
    .filter(x => x.c !== 0 && DATA.test(x.d))
  const negativos = new Map<number, typeof xs>()
  for (const x of xs) {
    if (x.c > 0) continue
    const lista = negativos.get(-x.c)
    if (lista) lista.push(x)
    else negativos.set(-x.c, [x])
  }
  const candidatos: { p: (typeof xs)[number]; n: (typeof xs)[number]; mesma: number; dist: number }[] = []
  for (const p of xs) {
    if (p.c < 0) continue
    for (const n of negativos.get(p.c) || []) {
      const dist = Math.abs(emDias(p.d) - emDias(n.d))
      if (dist <= janelaDias) candidatos.push({ p, n, mesma: p.conta === n.conta ? 1 : 0, dist })
    }
  }
  candidatos.sort((a, b) => a.mesma - b.mesma || a.dist - b.dist
    || Math.min(a.p.i, a.n.i) - Math.min(b.p.i, b.n.i) || Math.max(a.p.i, a.n.i) - Math.max(b.p.i, b.n.i))
  for (const k of candidatos) if (!k.p.par && !k.n.par) { k.p.par = true; k.n.par = true }
  return { semPar: xs.filter(x => !x.par).map(x => x.i).sort((a, b) => a - b), pareados: xs.filter(x => x.par).length }
}

/**
 * Os lançamentos (e as partes) que compõem UMA linha do Balanço, pela mesma
 * conta de `montarBalanco`. Null quando a linha não existe (conta de outro
 * cliente, conta do plano que compõe o Retained Earnings).
 */
export function detalharLinha<T extends LancamentoDoBalanco>(e: EntradaDoBalanco<T>, linha: LinhaDoBalanco): DetalheDaLinha<T> | null {
  const { corte, inicio, vivos, porConta, ids, contas, noBancoAte } = prepararLivro(e)
  const porData = (ls: readonly T[]) => ls
    .map((l, i) => ({ l, i }))
    .sort((a, b) => { const x = dia(a.l.tx_date), y = dia(b.l.tx_date); return x < y ? -1 : x > y ? 1 : a.i - b.i })
    .map(x => x.l)
  const somaDe = (xs: readonly { valor: number }[]) => xs.reduce((s, x) => s + x.valor, 0)
  const ateCorte = porData(vivos.filter(l => dia(l.tx_date) <= corte))
  const item = (sinal: number) => (l: T): ItemDoDetalhe<T> => ({ lancamento: l, valor: sinal * c0(l.amount) })
  const parte = (chave: ChaveDaParte, itens: ItemDoDetalhe<T>[]): ParteDoDetalhe<T> => ({ chave, valor: somaDe(itens), itens })
  const pelaDestino = (f: (d: DestinoNoBalanco) => boolean) => ateCorte.filter(l => f(destinoNoBalanco(l, e.plano, inicio)))

  switch (linha.tipo) {
    case 'banco': {
      const conta = contas.find(c => c.id === linha.id)
      if (!conta) return null
      const sinal = conta.cartao ? -1 : 1
      const ls = porData(porConta.get(conta.id) || [])
      const r = conta.referencia
      let partes: ParteDoDetalhe<T>[]
      if (r) {
        // saldo = referência + o que veio depois dela até a data + o que não
        // passa pelo saldo do banco até ela (manual não conciliado, passagem).
        const ateRef = ls.filter(l => dia(l.tx_date) <= r.data)
        partes = [
          { chave: 'referencia', valor: sinal * r.saldo, referencia: r, dentroDaReferencia: ateRef.filter(l => noBancoAte(l, r.data)).length },
          parte('depois', ls.filter(l => dia(l.tx_date) > r.data && dia(l.tx_date) <= corte).map(item(sinal))),
          parte('por-cima', ateRef.filter(l => !noBancoAte(l, r.data)).map(item(sinal))),
        ]
      } else {
        partes = [parte('lancamentos', ls.filter(l => dia(l.tx_date) <= corte).map(item(sinal)))]
      }
      return { linha, valor: sinal * conta.saldo, sinal, partes, conta }
    }
    case 'sem-conta': {
      const p = parte('lancamentos', ateCorte.filter(l => temPernaDeBanco(l) && !ids.has(String(l.account_id ?? ''))).map(item(1)))
      return { linha, valor: p.valor, sinal: 1, partes: [p] }
    }
    case 'ativo':
    case 'passivo':
    case 'patrimonio': {
      if (linha.tipo === 'patrimonio' && ehContaDoRetainedEarnings(linha.conta)) return null
      // Ativo: o que saiu do banco para ela (-valor); passivo e patrimônio: o que entrou.
      const sinal = linha.tipo === 'ativo' ? -1 : 1
      const p = parte('lancamentos', pelaDestino(d => d.tipo === linha.tipo && d.conta.trim() === linha.conta.trim()).map(item(sinal)))
      return { linha, valor: p.valor, sinal: 1, partes: [p] }
    }
    case 'aguardando': {
      const p = parte('lancamentos', pelaDestino(d => d.tipo === 'aguardando').map(item(1)))
      return { linha, valor: p.valor, sinal: 1, partes: [p] }
    }
    case 'lucros': {
      const porAno = new Map<number, number>()
      for (const l of pelaDestino(d => d.tipo === 'resultado' && d.anterior)) {
        const ano = Number(dia(l.tx_date).slice(0, 4))
        porAno.set(ano, (porAno.get(ano) || 0) + c0(l.amount))
      }
      const anos = Array.from(porAno.keys()).sort((a, b) => a - b)
      const anteriores: SubtotalDoDetalhe[] = anos.map(ano => ({ chave: String(ano), ano, valor: porAno.get(ano) as number }))
      const aberturas: SubtotalDoDetalhe[] = contas.filter(c => c.abertura !== 0)
        .sort((x, y) => ordem(x.nome, y.nome))
        .map(c => ({ chave: c.id, contaId: c.id, nome: c.nome, valor: c.abertura }))
      const movimentos = pelaDestino(d => d.tipo === 'movimento')
      const pares = parearMovimentos(movimentos)
      const partes: ParteDoDetalhe<T>[] = [
        { chave: 'anteriores', valor: somaDe(anteriores), subtotais: anteriores },
        parte('conta-de-lucros', pelaDestino(d => d.tipo === 'patrimonio' && mesmaConta(d.conta, CONTA_DE_LUCROS_ACUMULADOS)).map(item(1))),
        { chave: 'abertura-contas', valor: somaDe(aberturas), subtotais: aberturas },
        parte('abertura-plano', pelaDestino(d => d.tipo === 'patrimonio' && mesmaConta(d.conta, CONTA_DE_ABERTURA)).map(item(1))),
        // Os pares se anulam: a soma dos que sobram é o líquido de TODOS.
        { ...parte('sem-par', pares.semPar.map(i => movimentos[i]).map(item(1))), valor: somaDe(movimentos.map(item(1))), pareados: pares.pareados },
      ]
      return { linha, valor: somaDe(partes), sinal: 1, partes }
    }
  }
}
