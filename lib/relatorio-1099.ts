// lib/relatorio-1099.ts — quem entra na lista do 1099, e por quanto.
//
// A lista fixa no código (Contract Labor e Subcontractors) virou uma MARCA em
// cada conta de despesa do plano de contas (`bookkeeping_categories.form_1099`,
// migração sql/plano-de-contas-1099-v1.sql). Quem decide quais contas vão para
// o 1099 é o sócio, num botão da tela Plano de contas, e TODA despesa paga
// numa conta marcada entra na apuração. O plano de contas é um só para a
// carteira inteira, então a marca vale para todos os clientes.
//
// Três regras que a lista antiga não tinha. São de lei, não de gosto:
//
//  1. O LIMITE MUDA COM O ANO. Até o ano-calendário de 2025, US$ 600 por
//     prestador e por formulário. Para pagamentos a partir de 1º de janeiro
//     de 2026, US$ 2.000 (One Big Beautiful Bill Act, julho de 2025), com
//     correção pela inflação a partir de 2027. Quando o IRS publicar o valor
//     corrigido, ele entra em LIMITES; até lá vale o último da tabela.
//
//  2. O QUE SAIU DA CONTA BANCÁRIA ENTRA; O CARTÃO DE CRÉDITO NÃO. Cheque,
//     Zelle, ACH, wire — e também PayPal, Venmo e Cash App pagos a partir da
//     conta bancária (decisão do sócio). A lei tira do 1099-NEC/MISC o
//     pagamento por cartão e a "third party network transaction": quem
//     informa é a processadora, no 1099-K. A transferência PESSOAL do Venmo
//     ou do PayPal (friends & family) não é transação de rede — a plataforma
//     não emite 1099-K para ela, e o 1099 continua sendo do pagador. É o
//     jeito comum de pagar prestador, e a regra anterior, que tirava todo
//     Venmo do total, deixava de fora formulário obrigatório: multa para o
//     cliente. A exceção que a lei mantém é o pagamento a perfil de NEGÓCIO
//     ou marcado "goods & services", que a plataforma informa no 1099-K e
//     não vai no NEC. O extrato do banco não diz qual dos dois foi, então a
//     linha diz quanto veio por plataforma (`porPlataforma`) e se o
//     prestador só chega ao limite com isso (`dependeDaPlataforma`): quem
//     prepara confere no app e tira o que foi de negócio. Errar para dentro
//     se corrige tirando o valor antes de enviar; errar para fora é multa.
//     O cartão de crédito continua fora: na conta de cartão o pagamento é de
//     cartão, e cartão é 1099-K.
//
//  3. O MESMO PRESTADOR COM GRAFIA DIFERENTE É UM SÓ. "JOHN SMITH" e
//     "John Smith." somados em separado deixam cada metade abaixo do limite, e
//     o 1099 não sai. A chave é a mesma do cadastro de clientes
//     (`chaveDoNome`), e o relatório mostra a grafia mais usada.
//
// E um cuidado de leitura: payee que É a plataforma ("Venmo", "PAYPAL INST
// XFER") não é prestador. O extrato do banco costuma não dizer quem recebeu a
// transferência; somar tudo sob "Venmo" daria um 1099 em nome do Venmo e
// esconderia o prestador de verdade. Vai para "sem prestador", que pede para
// identificar quem recebeu.
//
// Puro, sem banco: a rota lê, este módulo decide. Testado em
// testes/relatorio-1099.mts. Trabalha em CENTAVOS para não acumular erro de
// ponto flutuante numa soma de centenas de pagamentos.

import { chaveDoNome } from './import-clientes.ts'

export const FORMULARIOS_1099 = ['NEC', 'MISC'] as const
export type Formulario1099 = (typeof FORMULARIOS_1099)[number]

/** Grupos do plano de contas em que o botão do 1099 aparece. */
export const GRUPOS_DE_DESPESA = ['expense', 'cogs', 'other_expense'] as const

export function ehContaDeDespesa(kind: unknown): boolean {
  return (GRUPOS_DE_DESPESA as readonly string[]).includes(String(kind ?? ''))
}

/**
 * O formulário pedido para uma conta: 'NEC', 'MISC' ou null (fora do 1099).
 * Devolve undefined quando o valor não é nenhum dos três, para a rota recusar
 * em vez de gravar lixo.
 */
export function formularioDoPedido(v: unknown): Formulario1099 | null | undefined {
  if (v === null || v === '' || v === false) return null
  if (v === undefined) return undefined
  const s = String(v).trim().toUpperCase()
  return (FORMULARIOS_1099 as readonly string[]).includes(s) ? (s as Formulario1099) : undefined
}

/** Limite por prestador e por formulário, do ano mais novo para o mais antigo. */
export const LIMITES: { desde: number; valor: number }[] = [
  { desde: 2026, valor: 2000 },
  { desde: 0, valor: 600 },
]

export function limiteDo1099(ano: number): number {
  for (const l of LIMITES) if (ano >= l.desde) return l.valor
  return LIMITES[LIMITES.length - 1].valor
}

/**
 * PayPal, Venmo e Cash App. Pagos pela conta bancária ENTRAM no 1099 (regra 2);
 * a marca serve para a linha dizer quanto veio por eles. Zelle não é
 * plataforma: é transferência entre bancos, sem 1099-K em nenhum caso.
 */
export const PLATAFORMA = /\b(paypal|venmo|cash\s?app)\b/i

export interface Lancamento1099 {
  payee: string | null
  category: string | null
  amount: number | string
  account_id?: string | null
  description?: string | null
}

export interface Linha1099 {
  /** A grafia mais usada do prestador. */
  prestador: string
  formulario: Formulario1099
  /** Saídas pela conta bancária, em dólar — inclusive por PayPal, Venmo e Cash App. */
  pago: number
  /** Entradas do mesmo prestador nas contas do 1099 (reembolso). */
  devolvido: number
  /** pago − devolvido, nunca negativo. É o que se compara com o limite. */
  total: number
  /** Pago no cartão de crédito: FORA do total, vai no 1099-K. */
  porCartao: number
  /**
   * Quanto do total veio por PayPal, Venmo ou Cash App pela conta bancária.
   * JÁ ESTÁ no total; aparece à parte porque o pagamento a perfil de negócio
   * ("goods & services") vai no 1099-K e sai do NEC — e o extrato não diz qual
   * foi. Nunca passa do total.
   */
  porPlataforma: number
  /** É candidato só por causa do que veio por plataforma: conferir no app antes de enviar. */
  dependeDaPlataforma: boolean
  /** Quantas saídas pela conta bancária. */
  pagamentos: number
  /** As contas do 1099 em que o prestador apareceu. */
  contas: string[]
  candidato: boolean
}

export interface Apuracao1099 {
  ano: number
  limite: number
  candidatos: Linha1099[]
  abaixoDoLimite: Linha1099[]
  /**
   * Saídas pela conta bancária em conta do 1099 sem prestador identificado.
   * `viaPlataforma` conta quantas delas foram por PayPal, Venmo ou Cash App —
   * o extrato dessas costuma não dizer quem recebeu.
   */
  semPrestador: { total: number; lancamentos: number; viaPlataforma: number }
  /** O que ficou fora do formulário, somado na carteira daquele cliente: só o cartão. */
  foraDoFormulario: { cartao: number }
  /** Soma de `porPlataforma` das linhas listadas: o que veio por plataforma DENTRO dos totais. */
  plataformaNoTotal: number
}

const centavos = (v: unknown) => Math.round(Number(v) * 100)
const dolares = (c: number) => Math.round(c) / 100

/**
 * Onde um lançamento cai no 1099 — UMA definição, que a apuração usa para
 * somar e o detalhe de cada linha usa para listar (decisão do sócio, 12/2026:
 * "todos os relatórios clicáveis"). null quando não entra: conta do plano sem
 * a marca, ou valor zero. `valor` em centavos, com o sinal do livro.
 */
export type Classe1099 =
  | { tipo: 'prestador'; chave: string; formulario: Formulario1099; nome: string; valor: number; viaCartao: boolean; viaPlataforma: boolean }
  | { tipo: 'sem-prestador'; formulario: Formulario1099; valor: number; viaCartao: boolean; viaPlataforma: boolean }

export function classificar1099(
  l: Lancamento1099, formularioDaConta: Record<string, Formulario1099>, cartoes: Set<string>,
): Classe1099 | null {
  const formulario = l.category ? formularioDaConta[l.category] : undefined
  if (!formulario) return null
  const valor = centavos(l.amount)
  if (!Number.isFinite(valor) || valor === 0) return null
  const viaCartao = !!l.account_id && cartoes.has(l.account_id)
  const nome = String(l.payee || '').trim()
  const viaPlataforma = !viaCartao &&
    (PLATAFORMA.test(String(l.description || '')) || PLATAFORMA.test(nome))
  // Payee vazio, ou que é a própria plataforma: ninguém identificado.
  if (!nome || PLATAFORMA.test(nome)) return { tipo: 'sem-prestador', formulario, valor, viaCartao, viaPlataforma }
  return { tipo: 'prestador', chave: chaveDoPrestador(formulario, nome), formulario, nome, valor, viaCartao, viaPlataforma }
}

/** A chave do agrupamento: o formulário e o nome sem maiúscula, acento nem pontuação. */
export const chaveDoPrestador = (formulario: Formulario1099, nome: string) => `${formulario}|${chaveDoNome(nome)}`

export function apurar1099(p: {
  lancamentos: Lancamento1099[]
  /** Nome da conta do plano → formulário. Conta ausente não entra. */
  formularioDaConta: Record<string, Formulario1099>
  /** Contas bancárias do cliente que são cartão de crédito. */
  contasDeCartao: Iterable<string>
  ano: number
}): Apuracao1099 {
  const cartoes = new Set(p.contasDeCartao)
  // Tudo em centavos. `platPago`/`platDevolvido` são a parte de `pago`/
  // `devolvido` que veio por plataforma — subconjunto, nunca soma à parte.
  type Grupo = {
    formulario: Formulario1099; pago: number; devolvido: number; porCartao: number
    platPago: number; platDevolvido: number; pagamentos: number
    contas: Set<string>; grafias: Map<string, number>
  }
  const grupos = new Map<string, Grupo>()
  let semTotal = 0, semLancamentos = 0, semPlataforma = 0, foraCartao = 0

  for (const l of p.lancamentos || []) {
    const k = classificar1099(l, p.formularioDaConta, cartoes)
    if (!k) continue

    if (k.tipo === 'sem-prestador') {
      if (k.viaCartao) foraCartao -= k.valor
      else if (k.valor < 0) {
        semTotal -= k.valor; semLancamentos++
        if (k.viaPlataforma) semPlataforma++
      }
      continue
    }

    let g = grupos.get(k.chave)
    if (!g) {
      g = { formulario: k.formulario, pago: 0, devolvido: 0, porCartao: 0, platPago: 0, platDevolvido: 0,
            pagamentos: 0, contas: new Set(), grafias: new Map() }
      grupos.set(k.chave, g)
    }
    g.grafias.set(k.nome, (g.grafias.get(k.nome) || 0) + 1)
    g.contas.add(l.category as string)

    if (k.viaCartao) { g.porCartao -= k.valor; foraCartao -= k.valor; continue }
    // Saiu (ou voltou) pela conta bancária: entra, seja cheque, Zelle ou plataforma.
    if (k.valor < 0) {
      g.pagamentos++
      g.pago -= k.valor
      if (k.viaPlataforma) g.platPago -= k.valor
    } else {
      g.devolvido += k.valor
      if (k.viaPlataforma) g.platDevolvido += k.valor
    }
  }

  const limite = limiteDo1099(p.ano)
  const limiteC = limite * 100
  const linhas: Linha1099[] = []
  for (const g of Array.from(grupos.values())) {
    let prestador = '', maior = -1
    for (const [grafia, n] of Array.from(g.grafias.entries())) if (n > maior) { prestador = grafia; maior = n }
    const total = Math.max(0, g.pago - g.devolvido)
    const semPlataforma = Math.max(0, (g.pago - g.platPago) - (g.devolvido - g.platDevolvido))
    const porPlataforma = Math.min(total, Math.max(0, g.platPago - g.platDevolvido))
    const candidato = total >= limiteC
    linhas.push({
      prestador, formulario: g.formulario,
      pago: dolares(g.pago), devolvido: dolares(g.devolvido), total: dolares(total),
      porCartao: dolares(Math.max(0, g.porCartao)), porPlataforma: dolares(porPlataforma),
      dependeDaPlataforma: candidato && semPlataforma < limiteC,
      pagamentos: g.pagamentos, contas: Array.from(g.contas).sort(),
      candidato,
    })
  }
  const ordem = (a: Linha1099, b: Linha1099) =>
    b.total - a.total || a.prestador.localeCompare(b.prestador, undefined, { sensitivity: 'base' })
  const listadas = linhas.filter(l => l.total > 0)

  return {
    ano: p.ano, limite,
    candidatos: listadas.filter(l => l.candidato).sort(ordem),
    abaixoDoLimite: listadas.filter(l => !l.candidato).sort(ordem),
    semPrestador: { total: dolares(semTotal), lancamentos: semLancamentos, viaPlataforma: semPlataforma },
    foraDoFormulario: { cartao: dolares(Math.max(0, foraCartao)) },
    plataformaNoTotal: dolares(listadas.reduce((s, l) => s + Math.round(l.porPlataforma * 100), 0)),
  }
}

// ── O detalhe de uma linha ───────────────────────────────────

/** A linha do 1099 que se abre: um prestador num formulário, os pagamentos sem prestador, ou o cartão (fora). */
export type LinhaDo1099 =
  | { tipo: 'prestador'; formulario: Formulario1099; prestador: string }
  | { tipo: 'sem-prestador' }
  | { tipo: 'cartao' }

/**
 * Os lançamentos que compõem UMA linha do 1099, escolhidos pela MESMA
 * classificação que somou (`classificar1099`), e a apuração só deles — que
 * tem de dar o mesmo número que a linha (`valorDaLinha1099`). O prestador se
 * acha pela chave (formulário e nome normalizado), então a linha abre com
 * todas as grafias que ela soma.
 */
export function lancamentosDo1099<T extends Lancamento1099>(p: {
  lancamentos: T[]
  formularioDaConta: Record<string, Formulario1099>
  contasDeCartao: Iterable<string>
  ano: number
}, alvo: LinhaDo1099): { lancamentos: (T & { classe: Classe1099 })[]; apuracao: Apuracao1099 } {
  const cartoes = new Set(p.contasDeCartao)
  const chave = alvo.tipo === 'prestador' ? chaveDoPrestador(alvo.formulario, alvo.prestador) : ''
  const escolhidos: (T & { classe: Classe1099 })[] = []
  for (const l of p.lancamentos || []) {
    const k = classificar1099(l, p.formularioDaConta, cartoes)
    if (!k) continue
    // O que cada linha SOMA na apuração, e nada além: sem prestador conta só
    // a saída pela conta bancária; o cartão, toda linha paga no cartão.
    const entra = alvo.tipo === 'prestador' ? k.tipo === 'prestador' && k.chave === chave
      : alvo.tipo === 'cartao' ? k.viaCartao
      : k.tipo === 'sem-prestador' && !k.viaCartao && k.valor < 0
    if (entra) escolhidos.push({ ...l, classe: k })
  }
  return {
    lancamentos: escolhidos,
    apuracao: apurar1099({ lancamentos: escolhidos, formularioDaConta: p.formularioDaConta, contasDeCartao: cartoes, ano: p.ano }),
  }
}

/** O que o relatório mostra para a linha — null quando ela não aparece nele. */
export function valorDaLinha1099(a: Apuracao1099, alvo: LinhaDo1099):
  | { tipo: 'prestador'; linha: Linha1099 }
  | { tipo: 'sem-prestador'; total: number; lancamentos: number; viaPlataforma: number }
  | { tipo: 'cartao'; total: number }
  | null {
  if (alvo.tipo === 'prestador') {
    const chave = chaveDoPrestador(alvo.formulario, alvo.prestador)
    const linha = [...a.candidatos, ...a.abaixoDoLimite].find(l => chaveDoPrestador(l.formulario, l.prestador) === chave)
    return linha ? { tipo: 'prestador', linha } : null
  }
  if (alvo.tipo === 'cartao') return a.foraDoFormulario.cartao > 0 ? { tipo: 'cartao', total: a.foraDoFormulario.cartao } : null
  return a.semPrestador.lancamentos > 0 ? { tipo: 'sem-prestador', ...a.semPrestador } : null
}
