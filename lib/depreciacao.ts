// lib/depreciacao.ts — o cadastro de bens e a depreciação, em CENTAVOS.
// Módulo puro: a rota, a tela e os testes chamam as MESMAS funções.
//
// O QUE É (decisão do sócio, 12/2026: "escrever o módulo de depreciação como
// um general ledger"). O bem (móvel, equipamento, veículo, máquina…) fica
// no livro pelo custo, na conta de ativo em que a compra foi classificada; a
// depreciação passa o custo para o resultado ao longo da vida útil, por
// LANÇAMENTO DE DIÁRIO (lib/razao.ts): débito na despesa de depreciação,
// crédito na depreciação acumulada. Nada aqui grava: o servidor monta as
// linhas por estas funções e o banco as grava numa transação só.
//
// O CÁLCULO É LINHA RETA, MÊS A MÊS, e é de propósito o único:
//   · o mês em que o bem entrou em uso conta inteiro; o mês da baixa, não;
//   · cada ano leva o que falta depreciar × os meses de uso no ano ÷ os
//     meses de vida que faltam — sem valor declarado, é exatamente o custo
//     ÷ a vida por mês; no último ano, meses do ano = vida que falta, e ele
//     leva exatamente o que sobrou (o centavo do arredondamento não fica);
//   · dentro do ano, o acumulado até o mês k é o valor do ano × k ÷ meses do
//     ano, arredondado — o acumulado nunca anda para trás e fecha no ano.
// O MACRS, a Section 179 e a depreciação bônus NÃO são calculados aqui: o
// software da declaração já calcula, com as escolhas (eleições) e os limites
// que só a declaração conhece, e refazer seria ter duas fontes para o mesmo
// número. Para o livro igual ao fiscal, o "valor da declaração" de cada ano
// (`valoresDeclarados`) substitui o da linha reta naquele ano; os anos
// seguintes seguem em linha reta sobre o que falta, pela vida que falta.
//
// O BEM QUE JÁ EXISTIA (cliente que chega com o bem no meio da vida): a
// depreciação acumulada até um mês (`acumuladaAnterior` até `anteriorAte`,
// do cronograma do contador anterior) entra como saldo de abertura e o
// cálculo começa no mês seguinte, sobre o que falta.
//
// LANÇAR É "ALVO MENOS LANÇADO". A depreciação até o fim de um mês é o alvo;
// o que o livro já tem do bem (linhas de papel 'acumulada', estornos
// inclusive) é o lançado; lança-se a diferença. Lançar duas vezes o mesmo mês
// dá zero; estornar e lançar de novo repõe; mudar o valor declarado ou o
// custo entra como ajuste no lançamento seguinte. Nunca se lança para uma
// data ANTERIOR ao último lançamento vivo do bem: o acumulado dos meses de
// depois ficaria contado duas vezes.

import { dataDaFirma } from './dia-da-firma.ts'

/** As categorias do cadastro e a vida útil sugerida, em meses: os prazos de recuperação do IRS (Pub. 946), usados como vida em linha reta. A vida se muda bem a bem. */
export const CATEGORIAS_DE_BEM = {
  moveis:             { rotulo: 'Móveis e utensílios',                          vidaMeses: 84 },
  equipamentos:       { rotulo: 'Equipamentos de escritório',                   vidaMeses: 84 },
  computadores:       { rotulo: 'Computadores e informática',                   vidaMeses: 60 },
  veiculos:           { rotulo: 'Veículos',                                     vidaMeses: 60 },
  maquinas:           { rotulo: 'Máquinas e ferramentas',                       vidaMeses: 84 },
  software:           { rotulo: 'Software',                                     vidaMeses: 36 },
  benfeitorias:       { rotulo: 'Benfeitorias em imóvel alugado',               vidaMeses: 180 },
  imovel_residencial: { rotulo: 'Imóvel residencial de aluguel (sem o terreno)', vidaMeses: 330 },
  imovel_comercial:   { rotulo: 'Imóvel comercial (sem o terreno)',             vidaMeses: 468 },
  outros:             { rotulo: 'Outros',                                       vidaMeses: 84 },
} as const
export type CategoriaDeBem = keyof typeof CATEGORIAS_DE_BEM
export const ehCategoriaDeBem = (c: unknown): c is CategoriaDeBem =>
  typeof c === 'string' && Object.prototype.hasOwnProperty.call(CATEGORIAS_DE_BEM, c)

/** O bem no cadastro: `situacao` ativo (deprecia), baixado (vendido, descartado) ou excluido (cadastro desfeito antes de qualquer depreciação). */
export const SITUACOES_DO_BEM = ['ativo', 'baixado', 'excluido'] as const
export type SituacaoDoBem = (typeof SITUACOES_DO_BEM)[number]

/** Maior vida aceita: 50 anos. Maior valor: US$ 100 milhões (erro de digitação vira recusa, não lançamento). */
export const VIDA_MAXIMA_MESES = 600
export const VALOR_MAXIMO = 10_000_000_000

const DATA = /^\d{4}-\d{2}-\d{2}$/
const MES = /^\d{4}-\d{2}$/

/** "YYYY-MM-DD" que existe no calendário. */
export function dataValida(d: unknown): d is string {
  if (typeof d !== 'string' || !DATA.test(d)) return false
  const [a, m, dd] = d.split('-').map(Number)
  if (a < 1900 || a > 2200 || m < 1 || m > 12 || dd < 1) return false
  return dd <= new Date(Date.UTC(a, m, 0)).getUTCDate()
}

/** Mês como número: ano × 12 + (mês − 1). */
export const mesDe = (data: string): number => Number(data.slice(0, 4)) * 12 + Number(data.slice(5, 7)) - 1
export const anoDoMes = (m: number): number => Math.floor(m / 12)
export const textoDoMes = (m: number): string => `${anoDoMes(m)}-${String((m % 12) + 1).padStart(2, '0')}`
/** "YYYY-MM" → número do mês, ou null. */
export function mesDoTexto(t: unknown): number | null {
  if (typeof t !== 'string' || !MES.test(t)) return null
  const m = Number(t.slice(5, 7))
  return m >= 1 && m <= 12 ? mesDe(`${t}-01`) : null
}
/** O último dia do mês, "YYYY-MM-DD". */
export function fimDoMes(m: number): string {
  const a = anoDoMes(m), mm = (m % 12) + 1
  return `${a}-${String(mm).padStart(2, '0')}-${String(new Date(Date.UTC(a, mm, 0)).getUTCDate()).padStart(2, '0')}`
}
export const ehFimDoMes = (d: string): boolean => dataValida(d) && fimDoMes(mesDe(d)) === d
/** MM/YYYY, como a tela mostra o mês. */
export const mesPorExtenso = (m: number): string => `${String((m % 12) + 1).padStart(2, '0')}/${anoDoMes(m)}`
const mmddyyyy = (d: string) => `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}`

/** O que o cálculo precisa do bem. Todo valor em centavos. */
export interface BemParaCalculo {
  custo: number
  residual: number
  vidaMeses: number
  /** YYYY-MM-DD: o mês dele conta inteiro. */
  emUsoDesde: string
  /** Depreciação de antes do sistema (cronograma do contador anterior), até `anteriorAte`. */
  acumuladaAnterior: number
  /** Último dia do mês até onde vale `acumuladaAnterior`; null quando ela é zero. */
  anteriorAte: string | null
  /** ano → centavos: o valor da declaração daquele ano, no lugar da linha reta. */
  valoresDeclarados: Readonly<Record<string, number>>
  /** Data da baixa: o mês dela já não deprecia. */
  baixadoEm: string | null
}

export interface AnoDoCronograma {
  ano: number
  /** Meses de uso no ano (dentro do cálculo). */
  meses: number
  valor: number
  /** O valor veio da declaração, não da linha reta. */
  declarado: boolean
  primeiroMes: number
  ultimoMes: number
}

export interface Cronograma {
  /** Custo menos residual. */
  base: number
  /** Primeiro mês calculado (depois da acumulada anterior, se houver). */
  inicio: number
  fimDaVida: number
  /** Último mês que deprecia: o fim da vida ou o mês antes da baixa. */
  ultimoMes: number
  anos: AnoDoCronograma[]
  /** O que o cálculo deprecia ao todo (sem a acumulada anterior). */
  total: number
}

export function cronograma(b: BemParaCalculo): Cronograma {
  const base = Math.max(0, b.custo - b.residual)
  const S = mesDe(b.emUsoDesde)
  const fimDaVida = S + Math.max(1, Math.trunc(b.vidaMeses)) - 1
  const inicio = b.anteriorAte && b.acumuladaAnterior > 0 ? Math.max(S, mesDe(b.anteriorAte) + 1) : S
  const ultimoMes = b.baixadoEm ? Math.min(fimDaVida, mesDe(b.baixadoEm) - 1) : fimDaVida
  let restante = Math.max(0, base - Math.max(0, b.acumuladaAnterior))
  const anos: AnoDoCronograma[] = []
  if (inicio <= ultimoMes) {
    for (let ano = anoDoMes(inicio); ano <= anoDoMes(ultimoMes); ano++) {
      const p = Math.max(inicio, ano * 12), u = Math.min(ultimoMes, ano * 12 + 11)
      if (p > u) continue
      const meses = u - p + 1
      const vidaQueFalta = fimDaVida - p + 1
      const chave = String(ano)
      const declarado = Object.prototype.hasOwnProperty.call(b.valoresDeclarados || {}, chave)
      let valor: number
      // No último ano da vida, os meses do ano SÃO a vida que falta: a conta dá
      // exatamente o que falta, e o centavo do arredondamento não fica para trás.
      if (declarado) valor = Math.round(Number(b.valoresDeclarados[chave]))
      else valor = Math.round(restante * meses / vidaQueFalta)
      valor = Math.max(0, Math.min(Number.isFinite(valor) ? valor : 0, restante))
      restante -= valor
      anos.push({ ano, meses, valor, declarado, primeiroMes: p, ultimoMes: u })
    }
  }
  return { base, inicio, fimDaVida, ultimoMes, anos, total: anos.reduce((s, a) => s + a.valor, 0) }
}

/** A depreciação CALCULADA até o fim do mês `m` (sem a acumulada anterior, que é abertura). */
export function depreciacaoAte(b: BemParaCalculo, m: number, c: Cronograma = cronograma(b)): number {
  let s = 0
  for (const a of c.anos) {
    if (m >= a.ultimoMes) s += a.valor
    else if (m >= a.primeiroMes) s += Math.round(a.valor * (m - a.primeiroMes + 1) / a.meses)
  }
  return s
}

// ── O que o livro já tem de cada bem ──────────────────────────────────────

/** Os papéis das linhas que o módulo grava (journal_entry_lines.papel). Lista FECHADA: o CHECK do banco tem a mesma. */
export const PAPEIS_DA_LINHA = [
  'despesa', 'acumulada',
  'abertura_custo', 'abertura_acumulada', 'abertura_pl',
  'baixa_acumulada', 'baixa_custo', 'baixa_resultado',
] as const
export type PapelDaLinha = (typeof PAPEIS_DA_LINHA)[number]

/** Uma linha do diário já gravada com o bem. Valores em centavos. */
export interface LinhaLancadaDoBem {
  data: string
  debito: number
  credito: number
  papel: string | null
  /** O tipo do lançamento (journal_entries.tipo). */
  tipo: string
  /** Lançamento que vale: não foi estornado e não é um estorno. */
  vivo: boolean
}

/** A depreciação já lançada do bem até a data (papel 'acumulada', estornos inclusive: o par se anula). */
export function lancadoAte(linhas: readonly LinhaLancadaDoBem[], data: string): number {
  return linhas.filter(l => l.papel === 'acumulada' && l.data <= data).reduce((s, l) => s + l.credito - l.debito, 0)
}

/** A depreciação acumulada do bem NO LIVRO na data: a lançada, a de abertura e a que a baixa zerou. */
export function acumuladaNoLivro(linhas: readonly LinhaLancadaDoBem[], data: string): number {
  return linhas.filter(l => (l.papel === 'acumulada' || l.papel === 'abertura_acumulada' || l.papel === 'baixa_acumulada') && l.data <= data)
    .reduce((s, l) => s + l.credito - l.debito, 0)
}

/** A data do último lançamento VIVO com o bem (depreciação, abertura ou baixa). */
export function ultimoLancamentoVivo(linhas: readonly LinhaLancadaDoBem[]): string | null {
  let u: string | null = null
  for (const l of linhas) if (l.vivo && (l.tipo === 'depreciacao' || l.tipo === 'abertura' || l.tipo === 'baixa') && (!u || l.data > u)) u = l.data
  return u
}

/**
 * O que o livro já amarrou no cadastro (o banco recusa igual, em editar_bem e
 * excluir_bem): o saldo de abertura VIVO levou o custo, a data de uso e a
 * depreciação anterior; depreciação viva (ou a abertura) amarrou a conta do
 * bem e a da acumulada — mudar a acumulada depois de lançar deixaria o saldo
 * numa conta e o resto noutra. Excluir só sem depreciação nem baixa vivas.
 */
export function travasDoBem(linhas: readonly LinhaLancadaDoBem[]): { custoEDatas: boolean; contas: boolean; podeExcluir: boolean } {
  const aberturaViva = linhas.some(l => l.tipo === 'abertura' && l.vivo)
  const depreciacaoViva = linhas.some(l => l.tipo === 'depreciacao' && l.vivo)
  const baixaViva = linhas.some(l => l.tipo === 'baixa' && l.vivo)
  return { custoEDatas: aberturaViva, contas: aberturaViva || depreciacaoViva, podeExcluir: !depreciacaoViva && !baixaViva }
}

// ── As linhas que se lançam ───────────────────────────────────────────────

/** Uma linha do diário a gravar, em centavos (lib/razao.ts tem a mesma forma). */
export interface LinhaNova {
  conta: string
  debito: number
  credito: number
  memo?: string | null
  bemId?: string | null
  papel?: PapelDaLinha | null
}

/** O bem como o cadastro o guarda: o cálculo mais as contas. */
export interface BemDoCadastro extends BemParaCalculo {
  id: string
  descricao: string
  categoria: string
  situacao: string
  contaDoBem: string
  contaAcumulada: string
  contaDespesa: string
}

/** Débito numa conta e crédito na outra pelo mesmo valor; valor negativo inverte os lados (o ajuste para baixo). */
function par(v: number, debitar: string, creditar: string, papelDebito: PapelDaLinha, papelCredito: PapelDaLinha, bemId: string, memo: string): LinhaNova[] {
  if (v === 0) return []
  const a = Math.abs(v)
  return v > 0
    ? [{ conta: debitar, debito: a, credito: 0, papel: papelDebito, bemId, memo }, { conta: creditar, debito: 0, credito: a, papel: papelCredito, bemId, memo }]
    : [{ conta: creditar, debito: a, credito: 0, papel: papelCredito, bemId, memo }, { conta: debitar, debito: 0, credito: a, papel: papelDebito, bemId, memo }]
}

export interface DepreciacaoDoBem { id: string; descricao: string; alvo: number; lancado: number; diferenca: number }
export interface PreviaDaDepreciacao {
  /** O fim do mês: a data do lançamento. */
  ate: string
  linhas: LinhaNova[]
  porBem: DepreciacaoDoBem[]
  /** Bens que ficam de fora, e por quê (lançamento depois da data). */
  pulados: { id: string; descricao: string; motivo: string }[]
  total: number
}

/**
 * A depreciação de todos os bens ATIVOS até o fim do mês `m`: o que o
 * cálculo manda (alvo) menos o que o livro já tem (lançado). Bem com
 * lançamento vivo DEPOIS da data fica de fora — estornar antes.
 */
export function linhasDaDepreciacao(p: {
  bens: readonly BemDoCadastro[]
  linhasPorBem: ReadonlyMap<string, readonly LinhaLancadaDoBem[]>
  mes: number
}): PreviaDaDepreciacao {
  const ate = fimDoMes(p.mes)
  const linhas: LinhaNova[] = [], porBem: DepreciacaoDoBem[] = [], pulados: PreviaDaDepreciacao['pulados'] = []
  for (const b of p.bens) {
    if (b.situacao !== 'ativo') continue
    const ls = p.linhasPorBem.get(b.id) || []
    const alvo = depreciacaoAte(b, p.mes)
    const lancado = lancadoAte(ls, ate)
    const diferenca = alvo - lancado
    // Nada a lançar não é "pulado": o mês já lançado, o mês antes de o bem
    // entrar em uso, o mês coberto pelo saldo de abertura. Só o bem que TEM o
    // que lançar e já tem lançamento depois da data fica de fora.
    if (diferenca === 0) continue
    const ultimo = ultimoLancamentoVivo(ls)
    if (ultimo && ultimo > ate) {
      pulados.push({ id: b.id, descricao: b.descricao, motivo: `já tem lançamento em ${mmddyyyy(ultimo)}, depois de ${mesPorExtenso(p.mes)} — estorne-o antes de lançar uma data anterior` })
      continue
    }
    porBem.push({ id: b.id, descricao: b.descricao, alvo, lancado, diferenca })
    linhas.push(...par(diferenca, b.contaDespesa, b.contaAcumulada, 'despesa', 'acumulada', b.id, `Depreciation: ${b.descricao}`))
  }
  return { ate, linhas, porBem, pulados, total: porBem.reduce((s, x) => s + x.diferenca, 0) }
}

/**
 * O saldo de abertura do bem que já existia: o custo (quando a compra não
 * está no livro) e a depreciação de antes do sistema, contra a conta de
 * abertura. Null quando não há o que abrir.
 */
export function linhasDaAbertura(b: BemDoCadastro, o: { lancarCusto: boolean; contaDeAbertura: string }): { data: string; linhas: LinhaNova[] } | null {
  const linhas: LinhaNova[] = []
  const memo = `Opening balance: ${b.descricao}`
  if (o.lancarCusto) linhas.push(...par(b.custo, b.contaDoBem, o.contaDeAbertura, 'abertura_custo', 'abertura_pl', b.id, memo))
  if (b.acumuladaAnterior > 0) linhas.push(...par(b.acumuladaAnterior, o.contaDeAbertura, b.contaAcumulada, 'abertura_pl', 'abertura_acumulada', b.id, memo))
  if (!linhas.length) return null
  return { data: b.anteriorAte && b.acumuladaAnterior > 0 ? b.anteriorAte : b.emUsoDesde, linhas }
}

export type BaixaDoBem =
  | { ok: true; linhas: LinhaNova[]; ajuste: number; acumulada: number; valorContabil: number }
  | { ok: false; erro: string }

/**
 * A baixa (venda, descarte, perda): a depreciação que faltava até o mês
 * ANTERIOR à baixa, e depois o bem sai do livro — o custo sai da conta do
 * bem, a acumulada sai da acumulada, e o que sobra (o valor contábil) vai
 * para a conta de ganho ou perda. O dinheiro da venda entra pelo extrato:
 * classificado na MESMA conta de ganho ou perda, o resultado dela é o ganho
 * (ou a perda) da venda.
 */
export function linhasDaBaixa(p: {
  bem: BemDoCadastro
  linhas: readonly LinhaLancadaDoBem[]
  data: string
  contaResultado: string
  hoje?: string
}): BaixaDoBem {
  const b = p.bem
  const hoje = p.hoje || dataDaFirma()
  if (b.situacao !== 'ativo') return { ok: false, erro: 'Só se dá baixa num bem ativo.' }
  if (!dataValida(p.data)) return { ok: false, erro: 'Data da baixa inválida.' }
  if (p.data < b.emUsoDesde) return { ok: false, erro: `A baixa não pode ser antes de o bem entrar em uso (${mmddyyyy(b.emUsoDesde)}).` }
  if (p.data > hoje) return { ok: false, erro: 'A baixa não pode ser numa data futura.' }
  if (!String(p.contaResultado || '').trim()) return { ok: false, erro: 'Escolha a conta de ganho ou perda na baixa.' }
  const mesAnterior = mesDe(p.data) - 1
  const fimAnterior = fimDoMes(mesAnterior)
  // A mesma regra do banco (lancar_no_razao, tipo 'baixa'): depreciação viva
  // no mês da baixa ou depois bloqueia; o saldo de abertura só bloqueia se for
  // DEPOIS da data — o bem que entrou e saiu no mesmo mês tem a abertura no
  // mês da baixa, e ela não se estorna sozinha.
  let depreciacaoDepois: string | null = null
  for (const l of p.linhas) {
    if (l.vivo && (l.tipo === 'depreciacao' || l.tipo === 'baixa') && l.data > fimAnterior && (!depreciacaoDepois || l.data > depreciacaoDepois)) depreciacaoDepois = l.data
  }
  if (depreciacaoDepois) {
    return { ok: false, erro: `O bem tem lançamento em ${mmddyyyy(depreciacaoDepois)}, no mês da baixa ou depois. Estorne os lançamentos de depreciação a partir de ${mesPorExtenso(mesDe(p.data))} antes de dar baixa.` }
  }
  const aberturaDepois = p.linhas.find(l => l.vivo && l.tipo === 'abertura' && l.data > p.data)
  if (aberturaDepois) {
    return { ok: false, erro: `O saldo de abertura do bem está em ${mmddyyyy(aberturaDepois.data)}, depois da data da baixa: a baixa tem de ser nessa data ou depois.` }
  }
  const alvo = depreciacaoAte({ ...b, baixadoEm: p.data }, mesAnterior)
  const ajuste = alvo - lancadoAte(p.linhas, fimAnterior)
  const acumulada = acumuladaNoLivro(p.linhas, p.data) + ajuste
  const valorContabil = b.custo - acumulada
  const linhas: LinhaNova[] = [
    ...par(ajuste, b.contaDespesa, b.contaAcumulada, 'despesa', 'acumulada', b.id, `Depreciation to disposal: ${b.descricao}`),
  ]
  const memo = `Disposal: ${b.descricao}`
  // A acumulada sai da acumulada (débito); o custo sai da conta do bem (crédito).
  if (acumulada > 0) linhas.push({ conta: b.contaAcumulada, debito: acumulada, credito: 0, papel: 'baixa_acumulada', bemId: b.id, memo })
  else if (acumulada < 0) linhas.push({ conta: b.contaAcumulada, debito: 0, credito: -acumulada, papel: 'baixa_acumulada', bemId: b.id, memo })
  linhas.push({ conta: b.contaDoBem, debito: 0, credito: b.custo, papel: 'baixa_custo', bemId: b.id, memo })
  if (valorContabil > 0) linhas.push({ conta: p.contaResultado, debito: valorContabil, credito: 0, papel: 'baixa_resultado', bemId: b.id, memo })
  else if (valorContabil < 0) linhas.push({ conta: p.contaResultado, debito: 0, credito: -valorContabil, papel: 'baixa_resultado', bemId: b.id, memo })
  return { ok: true, linhas, ajuste, acumulada, valorContabil }
}

// ── A situação do bem numa data (o relatório) ─────────────────────────────

export interface SituacaoNaData {
  /** O custo no livro na data: zero antes de entrar em uso e depois da baixa. */
  custo: number
  /** A acumulada que o livro tem do bem na data. */
  acumulada: number
  valorContabil: number
  /** A acumulada que o cálculo manda ter na data (abertura + calculada). */
  esperada: number
  /** Esperada − livro: o que o próximo lançamento até o mês da data poria. */
  pendente: number
  /** Depreciação lançada no ano da data, até ela. */
  noAno: number
  baixado: boolean
}

export function situacaoNaData(b: BemDoCadastro, linhas: readonly LinhaLancadaDoBem[], data: string): SituacaoNaData {
  const baixado = !!b.baixadoEm && b.baixadoEm <= data
  const emUso = b.emUsoDesde <= data
  const acumulada = acumuladaNoLivro(linhas, data)
  const custo = emUso && !baixado ? b.custo : 0
  const abertura = b.anteriorAte && b.acumuladaAnterior > 0 && b.anteriorAte <= data ? b.acumuladaAnterior : 0
  // O último mês COMPLETO até a data: a depreciação de um mês se lança no fim
  // dele, então a do mês da data (no meio dele) ainda não é "pendente".
  const mesCompleto = ehFimDoMes(data) ? mesDe(data) : mesDe(data) - 1
  const esperada = baixado || !emUso ? 0 : abertura + depreciacaoAte(b, mesCompleto)
  const inicioDoAno = `${data.slice(0, 4)}-01-01`
  const noAno = linhas.filter(l => l.papel === 'acumulada' && l.data >= inicioDoAno && l.data <= data).reduce((s, l) => s + l.credito - l.debito, 0)
  return { custo, acumulada, valorContabil: custo - acumulada, esperada, pendente: esperada - acumulada, noAno, baixado }
}

// ── A conferência do cadastro com o livro ─────────────────────────────────

export interface ConferenciaDaConta {
  conta: string
  /** O que a conta é para os bens: a do custo, a da acumulada, ou as duas (cadastro torto). */
  papeis: ('bem' | 'acumulada')[]
  /** O saldo da conta NO BALANÇO na data, em centavos, débito positivo (a acumulada sai negativa). */
  livro: number
  /** O que os bens cadastrados explicam: + custo dos que estão em uso, − a acumulada de cada um no livro. */
  cadastro: number
  diferenca: number
  bens: number
}

/**
 * As contas de ativo dos bens, o saldo do Balanço contra o que o cadastro
 * explica. A da ACUMULADA tem de bater ao centavo (só os lançamentos dos bens
 * deveriam mexer nela); diferença é lançamento manual ou do extrato na conta.
 * A do BEM pode diferir com razão (a compra classificada na conta antes de o
 * bem entrar em uso), mas quase sempre é compra que ninguém cadastrou como
 * bem — sem cadastro ela nunca deprecia — ou bem cadastrado com o custo como
 * abertura E com a compra no extrato (o custo em dobro).
 * `saldoNoLivro` vem do Balanço montado (lib/balanco.ts): a mesma conta que o
 * demonstrativo mostra, nunca uma soma paralela.
 */
export function conferirComOLivro(p: {
  bens: readonly BemDoCadastro[]
  linhasPorBem: ReadonlyMap<string, readonly LinhaLancadaDoBem[]>
  data: string
  saldoNoLivro: (conta: string) => number
}): ConferenciaDaConta[] {
  const porConta = new Map<string, ConferenciaDaConta>()
  const da = (conta: string) => {
    let c = porConta.get(conta)
    if (!c) { c = { conta, papeis: [], livro: 0, cadastro: 0, diferenca: 0, bens: 0 }; porConta.set(conta, c) }
    return c
  }
  for (const b of p.bens) {
    if (b.situacao === 'excluido') continue
    const ls = p.linhasPorBem.get(b.id) || []
    const s = situacaoNaData(b, ls, p.data)
    const doBem = da(b.contaDoBem.trim())
    if (!doBem.papeis.includes('bem')) doBem.papeis.push('bem')
    doBem.cadastro += s.custo
    doBem.bens += 1
    const daAcumulada = da(b.contaAcumulada.trim())
    if (!daAcumulada.papeis.includes('acumulada')) daAcumulada.papeis.push('acumulada')
    daAcumulada.cadastro -= s.acumulada
    if (daAcumulada !== doBem) daAcumulada.bens += 1
  }
  const lista = Array.from(porConta.values())
  for (const c of lista) {
    c.livro = p.saldoNoLivro(c.conta)
    c.diferenca = c.livro - c.cadastro
  }
  return lista.sort((a, b) => a.conta.localeCompare(b.conta, 'en', { sensitivity: 'base' }))
}

// ── A validação do cadastro ───────────────────────────────────────────────

/** Grupos do plano que cada conta do bem aceita. */
export const GRUPOS_DA_CONTA_DO_BEM = ['asset'] as const
export const GRUPOS_DA_DESPESA = ['expense', 'cogs', 'other_expense'] as const
export const GRUPOS_DO_RESULTADO_DA_BAIXA = ['other_income', 'other_expense', 'income', 'expense'] as const

export interface ContaParaOBem { kind: string; active: boolean }

export interface PedidoDoBem {
  descricao: string
  categoria: string
  emUsoDesde: string
  custo: number
  residual: number
  vidaMeses: number
  contaDoBem: string
  contaAcumulada: string
  contaDespesa: string
  acumuladaAnterior: number
  anteriorAte: string | null
  valoresDeclarados: Record<string, number>
}

const inteiro = (v: unknown) => typeof v === 'number' && Number.isInteger(v)

/**
 * O cadastro como a rota o aceita. `contasDoSistema`: as contas que o código
 * grava pelo nome (lib/plano-de-contas.ts) — nenhuma delas é conta de bem.
 */
export function validarBem(p: PedidoDoBem, plano: ReadonlyMap<string, ContaParaOBem>, o: { hoje?: string; contasDoSistema?: readonly string[] } = {}): string | null {
  const hoje = o.hoje || dataDaFirma()
  const sistema = new Set(o.contasDoSistema || [])
  const descricao = String(p.descricao ?? '').trim()
  if (!descricao) return 'Descreva o bem (ex.: "Dell Latitude 5440 — recepção").'
  if (descricao.length > 200) return 'A descrição passa de 200 caracteres.'
  if (!ehCategoriaDeBem(p.categoria)) return 'Escolha a categoria do bem.'
  if (!dataValida(p.emUsoDesde)) return 'Informe a data em que o bem entrou em uso.'
  if (p.emUsoDesde > hoje) return 'O bem não pode entrar em uso numa data futura.'
  if (!inteiro(p.custo) || p.custo <= 0) return 'Informe o custo do bem.'
  if (p.custo > VALOR_MAXIMO) return 'O custo passa de US$ 100 milhões — confira o valor.'
  if (!inteiro(p.residual) || p.residual < 0) return 'O valor residual não pode ser negativo.'
  if (p.residual >= p.custo) return 'O valor residual tem de ser menor que o custo (senão o bem não deprecia).'
  if (!inteiro(p.vidaMeses) || p.vidaMeses < 1 || p.vidaMeses > VIDA_MAXIMA_MESES) return `A vida útil vai de 1 a ${VIDA_MAXIMA_MESES} meses.`

  const conta = (nome: string, grupos: readonly string[], papel: string): string | null => {
    const n = String(nome ?? '').trim()
    if (!n) return `Escolha a ${papel}.`
    // A do sistema e as sub-contas dela ("Transfer: X"): o banco recusa as duas
    if (sistema.has(n) || sistema.has(n.split(':')[0].trim())) return `"${n}" é conta do sistema e não serve de ${papel}.`
    const c = plano.get(n)
    if (!c) return `A ${papel} "${n}" não está no plano de contas.`
    if (!c.active) return `A ${papel} "${n}" está desativada no plano de contas.`
    if (!grupos.includes(c.kind)) return `A ${papel} "${n}" tem de ser do grupo ${grupos.join(' / ')} (é ${c.kind}).`
    return null
  }
  const erroConta = conta(p.contaDoBem, GRUPOS_DA_CONTA_DO_BEM, 'conta do bem (ativo)')
    || conta(p.contaAcumulada, GRUPOS_DA_CONTA_DO_BEM, 'conta da depreciação acumulada (ativo)')
    || conta(p.contaDespesa, GRUPOS_DA_DESPESA, 'conta da despesa de depreciação')
  if (erroConta) return erroConta
  if (p.contaDoBem.trim() === p.contaAcumulada.trim()) return 'A depreciação acumulada tem de ser outra conta, não a do próprio bem.'

  const base = p.custo - p.residual
  if (!inteiro(p.acumuladaAnterior) || p.acumuladaAnterior < 0) return 'A depreciação acumulada anterior não pode ser negativa.'
  if (p.acumuladaAnterior > base) return 'A depreciação acumulada anterior passa do custo menos o residual.'
  if (p.acumuladaAnterior > 0) {
    if (!p.anteriorAte || !ehFimDoMes(p.anteriorAte)) return 'Informe até que mês vale a depreciação acumulada anterior.'
    if (mesDe(p.anteriorAte) < mesDe(p.emUsoDesde)) return 'A depreciação anterior não pode terminar antes de o bem entrar em uso.'
    if (p.anteriorAte > fimDoMes(mesDe(hoje))) return 'A depreciação anterior não pode ir além do mês de hoje.'
    // A vida acabou antes do fim da depreciação anterior e ainda falta o que
    // depreciar: o cálculo não teria mês nenhum para lançar o resto, e o bem
    // ficaria no livro com valor para sempre. Vida ou acumulada estão erradas.
    const fimDaVida = mesDe(p.emUsoDesde) + p.vidaMeses - 1
    if (p.acumuladaAnterior < base && mesDe(p.anteriorAte) >= fimDaVida) {
      return `Pela vida útil, o bem terminaria de depreciar em ${mesPorExtenso(fimDaVida)}, até onde já vai a depreciação anterior — e ainda faltariam ${dolar(base - p.acumuladaAnterior)}. Aumente a vida útil ou confira a depreciação anterior.`
    }
  } else if (p.anteriorAte) {
    return 'Sem depreciação acumulada anterior, não há mês até onde ela vale.'
  }
  return validarValoresDeclarados({ ...p, baixadoEm: null })
}

/** Cada valor da declaração: um ano em que o bem deprecia, em centavos, sem passar do que falta. */
export function validarValoresDeclarados(b: BemParaCalculo): string | null {
  const vals = b.valoresDeclarados || {}
  const anos = Object.keys(vals)
  if (anos.length > 60) return 'Valores da declaração demais.'
  for (const k of anos) {
    if (!/^\d{4}$/.test(k)) return `Ano inválido no valor da declaração: "${k}".`
    if (!inteiro(vals[k]) || vals[k] < 0) return `O valor da declaração de ${k} tem de ser um valor em dólar, sem negativo.`
  }
  const semDeclarado = cronograma({ ...b, valoresDeclarados: {} })
  const doCalculo = new Set(semDeclarado.anos.map(a => String(a.ano)))
  for (const k of anos.sort()) {
    if (!doCalculo.has(k)) return `O bem não deprecia em ${k} (fora do período de uso ou depois da depreciação anterior) — não cabe valor da declaração nesse ano.`
  }
  // Ano a ano, na ordem: o declarado não passa do que falta naquele ano.
  let restante = Math.max(0, b.custo - b.residual - b.acumuladaAnterior)
  const c = cronograma(b)
  for (const a of c.anos) {
    const k = String(a.ano)
    if (Object.prototype.hasOwnProperty.call(vals, k) && vals[k] > restante) {
      return `O valor da declaração de ${k} (${dolar(vals[k])}) passa do que falta depreciar naquele ano (${dolar(restante)}).`
    }
    restante -= a.valor
  }
  return null
}

const dolar = (c: number) => `$${(c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
