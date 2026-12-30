// Conciliação de DEPÓSITO: o que entrou no banco × os recebimentos que o
// compõem. Módulo puro — a conta é dinheiro com arredondamento.
//
// O DESENHO (decidido com o sócio)
// A contabilidade fiscal da firma é por REGIME DE CAIXA e a despesa vem
// direto do extrato. A receita não vem: ela nasce no RECEBIMENTO da fatura
// (cheque, Zelle, espécie, cartão/ACH pelo Stripe) e fica numa conta de
// passagem — "Recebimentos a depositar", o Undeposited Funds do QuickBooks.
// O depósito no banco apenas ESVAZIA essa conta.
//
// POR QUE NÃO LER A RECEITA DO EXTRATO
// Porque na mesma conta caem duas coisas diferentes: o depósito de cheque e
// Zelle (um a um) e o REPASSE do Stripe, que junta vários pagamentos e chega
// LÍQUIDO da taxa. Lendo só o extrato, a receita bruta nunca fecha — e é a
// bruta que o Stripe informa ao IRS no 1099-K. Aqui o repasse de $970 vira
// $1.000 de receita (que já entrou no recebimento) e $30 de taxa, despesa
// dedutível.
//
// A CONTA DE PASSAGEM FECHA EM ZERO, e é isso que prova a conciliação:
//   + recebimentos (bruto)   − taxa   − transferência para o banco  =  0
//
// O que NÃO se faz aqui: absorver diferença em silêncio. Depósito MAIOR que
// os recebimentos escolhidos é dinheiro que entrou sem recebimento lançado —
// não é taxa negativa, é fatura recebida e não registrada.

/** Um centavo é a menor unidade; abaixo disso é ruído de ponto flutuante. */
export const TOLERANCIA = 0.005

/** Acima disto a "taxa" provavelmente é seleção errada, não taxa. */
export const TAXA_SUSPEITA = 0.10   // 10% do bruto

export const round2 = (n: number) => Math.round(n * 100) / 100

export interface Recebimento {
  id: string
  amount: number
}

export type SituacaoDoDeposito = 'exato' | 'taxa' | 'falta_recebimento' | 'sem_selecao'

export interface ConferenciaDoDeposito {
  soma: number
  diferenca: number          // bruto − depósito. Positivo = taxa retida.
  situacao: SituacaoDoDeposito
  alerta: string | null
  mensagem: string
  podeConciliar: boolean
}

/**
 * Confere um depósito contra os recebimentos escolhidos.
 *
 * O sinal importa: `diferenca > 0` é taxa (o banco recebeu MENOS que o bruto);
 * `diferenca < 0` é recebimento faltando (entrou mais do que se sabe explicar).
 */
export function conferirDeposito(
  deposito: number,
  recebimentos: Recebimento[]
): ConferenciaDoDeposito {
  const soma = round2((recebimentos || []).reduce((s, r) => s + Number(r.amount || 0), 0))
  const dep = round2(Number(deposito) || 0)
  const diferenca = round2(soma - dep)

  if (!recebimentos || recebimentos.length === 0) {
    return {
      soma: 0, diferenca: round2(-dep), situacao: 'sem_selecao', alerta: null,
      mensagem: 'Escolha os recebimentos que compõem este depósito.',
      podeConciliar: false,
    }
  }

  if (Math.abs(diferenca) < TOLERANCIA) {
    return {
      soma, diferenca: 0, situacao: 'exato', alerta: null,
      mensagem: 'Fecha exato.', podeConciliar: true,
    }
  }

  if (diferenca < 0) {
    return {
      soma, diferenca, situacao: 'falta_recebimento', alerta: null,
      mensagem: `Entraram ${dinheiro(dep)} e os recebimentos escolhidos somam ${dinheiro(soma)}. ` +
        `Faltam ${dinheiro(-diferenca)} — há pagamento neste depósito que não está lançado em nenhuma fatura. ` +
        'Lance o recebimento antes de conciliar; depósito não vira receita sozinho.',
      podeConciliar: false,
    }
  }

  const alerta = diferenca > soma * TAXA_SUSPEITA
    ? `A retenção de ${dinheiro(diferenca)} é ${(diferenca / soma * 100).toFixed(1)}% do bruto — ` +
      'taxa de cartão fica perto de 3%. Confira se não falta recebimento nesta seleção.'
    : null

  return {
    soma, diferenca, situacao: 'taxa', alerta,
    mensagem: `Bruto ${dinheiro(soma)} − taxa ${dinheiro(diferenca)} = ${dinheiro(dep)} no banco.`,
    podeConciliar: true,
  }
}

/**
 * As linhas que a conciliação grava na conta de passagem.
 *
 * Duas, no máximo: a transferência para o banco (não é despesa — `non_pnl`) e
 * a taxa (despesa dedutível). Somadas aos recebimentos, a conta zera; é essa
 * soma que `conferencia` devolve, e o teste a exige em ZERO.
 */
export function linhasDoDeposito(
  deposito: number,
  recebimentos: Recebimento[],
  contaDaTaxa = 'Taxas de processamento'
): {
  transferencia: { amount: number; category: string }
  taxa: { amount: number; category: string } | null
  conferencia: number
} {
  const soma = round2((recebimentos || []).reduce((s, r) => s + Number(r.amount || 0), 0))
  const dep = round2(Number(deposito) || 0)
  const diferenca = round2(soma - dep)
  const taxa = diferenca > TOLERANCIA ? { amount: round2(-diferenca), category: contaDaTaxa } : null
  return {
    transferencia: { amount: round2(-dep), category: CONTA_DO_DEPOSITO },
    taxa,
    conferencia: round2(soma + round2(-dep) + (taxa ? taxa.amount : 0)),
  }
}

// ── O QUE A ROTA MANDA E A TELA LÊ ─────────────────────────────────────────
//
// A tela somava `amount` e a rota mandava `valor`: o "Bruto escolhido" saía
// $0.00 com qualquer seleção, a conferência dizia "faltam $X — há pagamento
// neste depósito que não está lançado em nenhuma fatura" e o botão Conciliar
// nunca liberava — nem para o Zelle já baixado na mesa, nem para o repasse
// que a própria tela acabara de pedir ao Stripe. Nenhum depósito foi
// conciliado pela tela desde que ela existe. O `any` da resposta deixava
// passar, e a auditoria conferia que a tela IMPORTAVA a conta, não que a
// chamava com o que tinha na mão.
//
// Agora a resposta tem TIPO (`RespostaDosDepositos`), a rota monta cada item
// por `itemDoTransito` e a tela confere por `conferirSelecao`, que lê o item
// como a rota o monta — o teste compõe as duas.

export interface ItemEmTransito {
  /** A linha da conta de passagem (bank_transactions.id) — é o que a RPC recebe. */
  id: string
  /** O dia do escritório em que o recebimento entrou (YYYY-MM-DD). */
  data: string
  descricao: string
  valor: number
  /** invoice_payments.method (zelle, check, cash, card, ach…); null se não se leu. */
  forma: string | null
}

/** A linha da conta de passagem como a tela a recebe. */
export function itemDoTransito(
  linha: { id: unknown; tx_date: unknown; description?: unknown; amount: unknown },
  forma: string | null | undefined,
): ItemEmTransito {
  return {
    id: String(linha.id),
    data: String(linha.tx_date ?? '').slice(0, 10),
    descricao: String(linha.description ?? ''),
    valor: round2(Number(linha.amount) || 0),
    forma: forma ? String(forma) : null,
  }
}

/**
 * A conta que a TELA faz: os marcados, somados pelo valor do item. Devolve os
 * ids na mesma passada — o que se manda à rota é o que se somou.
 */
export function conferirSelecao(
  valorDoDeposito: number,
  transito: Pick<ItemEmTransito, 'id' | 'valor'>[],
  marcados: Record<string, boolean>,
): ConferenciaDoDeposito & { ids: string[] } {
  const escolhidos = (transito || []).filter(t => marcados[t.id])
  const conferencia = conferirDeposito(valorDoDeposito, escolhidos.map(t => ({ id: t.id, amount: t.valor })))
  return { ...conferencia, ids: escolhidos.map(t => t.id) }
}

// ── A SUGESTÃO PARA ZELLE, CHEQUE E ESPÉCIE ─────────────────────────────────
//
// Só o repasse do Stripe tinha sugestão ("Perguntar ao Stripe"). O Zelle
// baixado na mesa, com o nome do cliente no extrato, valor e dia iguais,
// ficava no meio de dezenas de recebimentos para alguém achar à mão.
//
// É REGRA, não palpite (princípio 7): valor igual ao CENTAVO, forma que a
// firma leva ao banco, data numa janela em volta do depósito e, de reforço,
// o nome do cliente no texto do banco. A tela abre com o recebimento
// marcado; quem concilia é o sócio, com um clique — e desfazer existe.
// Dúvida não se resolve chutando: dois candidatos sem o nome para separar,
// ou o banco dizendo que o dinheiro veio de OUTRA pessoa, viram "conferir" —
// os candidatos aparecem primeiro e ninguém vem marcado.

/**
 * As formas que a FIRMA leva ao banco: o cliente paga a ela, e o dinheiro cai
 * na conta como um depósito próprio. Lista FECHADA, de propósito: forma nova
 * nasce sem sugestão — marcar à mão funciona. Fora dela: cartão, ACH e Klarna
 * chegam no REPASSE do Stripe, líquidos e juntos com outros (é o "Perguntar ao
 * Stripe"); `external` é também a financiadora lançada à mão, ambígua;
 * `other` não diz como o dinheiro chegou.
 */
export const FORMAS_DEPOSITADAS = ['zelle', 'wire', 'check', 'cash', 'venmo'] as const

const ROTULO_DA_FORMA: Record<string, string> = {
  zelle: 'Zelle', wire: 'wire', check: 'cheque', cash: 'espécie', venmo: 'Venmo',
}

/**
 * Quantos dias o depósito pode vir ANTES do recebimento (a mesa lançou depois
 * de ver no banco) e DEPOIS dele. Fora da lista: sem janela, sem sugestão.
 */
export function janelaDaForma(forma: string | null | undefined): { antes: number; depois: number } | null {
  switch (String(forma || '').toLowerCase()) {
    // Instantâneos: o banco credita no dia; fim de semana e feriado empurram
    // poucos dias para um lado ou para o outro.
    case 'zelle': case 'wire': return { antes: 3, depois: 5 }
    // A firma leva ao banco quando junta: o depósito vem depois, até um mês.
    case 'check': case 'cash': case 'venmo': return { antes: 3, depois: 30 }
    default: return null
  }
}

/** O depósito tem cara de repasse do Stripe — esse se pergunta ao Stripe. */
export const pareceStripe = (descricao: string | null | undefined) => /stripe/i.test(String(descricao || ''))

/**
 * O texto do banco diz de quem veio ("Zelle payment from X", wire com
 * remetente). Aí o recebimento sem esse nome não vem marcado: pode ser o
 * pagamento de outra pessoa, ainda não lançado.
 */
export const textoTrazPagador = (descricao: string | null | undefined) =>
  /\b(zelle|venmo|wire|orig|from)\b/i.test(String(descricao || ''))

const SUFIXOS_JURIDICOS = new Set([
  'inc', 'incorporated', 'llc', 'pllc', 'corp', 'corporation', 'co', 'company', 'ltd', 'limited', 'lp', 'llp', 'pc',
])
/** Fim de nome que não identifica ninguém sozinho. */
const PARTICULAS_DO_NOME = new Set(['neto', 'netto', 'junior', 'jr', 'filho', 'sobrinho', 'segundo', 'sr', 'ii', 'iii', 'iv'])

const semAcento = (s: string) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
/** As palavras, sem acento: "GUSTAVO DELIMA Conf# 0KA" → gustavo · delima · conf · 0ka. */
const palavrasDe = (s: string) => semAcento(s).split(/[^a-z0-9]+/).filter(Boolean)

/**
 * O alvo é uma ou mais palavras SEGUIDAS do texto, coladas? "delima" é
 * "de"+"lima" e "gustavodelima" é "gustavo"+"delima" — o espaço não importa,
 * mas a palavra inteira importa: comparar o texto todo colado como um trecho
 * achava "analima" dentro de "juli-ANA LIMA", e o recebimento da Ana vinha
 * marcado para o Zelle da Juliana, com a tela dizendo que o nome batia.
 */
function emPalavrasInteiras(palavras: string[], alvo: string): boolean {
  for (let i = 0; i < palavras.length; i++) {
    let junto = ''
    for (let j = i; j < palavras.length && junto.length < alvo.length; j++) {
      junto += palavras[j]
      if (junto === alvo) return true
    }
  }
  return false
}

/**
 * O nome do cliente aparece no texto do banco? Sem acento, sem maiúscula, sem
 * espaço ("de Lima" e "DELIMA" são o mesmo), sem o sufixo jurídico — e por
 * PALAVRAS INTEIRAS ("Ana Lima" não está em "JULIANA LIMA"; "Leo" não está em
 * "CLEO"). Vale o nome inteiro ou o primeiro E o último nome que identificam
 * (Neto, Júnior e Filho não contam), cada um com três letras ou mais —
 * "Marcio J Campos Neto" casa com "MARCIO CAMPOS". Nome curto demais nunca
 * casa sozinho. Nome cortado pelo banco ("GUSTAVO DE LI") não casa: a
 * sugestão cai para "único" ou "conferir", que é o lado seguro.
 */
export function nomeNoTexto(nome: string | null | undefined, texto: string | null | undefined): boolean {
  const t = palavrasDe(String(texto || ''))
  const partes = palavrasDe(String(nome || '')).filter(p => !SUFIXOS_JURIDICOS.has(p))
  if (t.length === 0 || partes.length === 0) return false
  const inteiro = partes.join('')
  if (inteiro.length >= 5 && emPalavrasInteiras(t, inteiro)) return true
  const fortes = partes.filter(p => p.length >= 3 && !PARTICULAS_DO_NOME.has(p))
  return fortes.length >= 2 && emPalavrasInteiras(t, fortes[0]) && emPalavrasInteiras(t, fortes[fortes.length - 1])
}

/** O que a sugestão precisa saber de cada recebimento em trânsito. */
export interface RecebimentoParaCasar {
  id: string
  data: string
  valor: number
  forma: string | null
  /** Nome e razão social do cliente da fatura. */
  nomes: string[]
}

export type ForcaDaSugestao = 'nome' | 'unico' | 'conferir'

export interface SugestaoDoDeposito {
  /** O que a tela já abre marcado. Vazio em 'conferir'. */
  marcar: string[]
  /** Mesmo valor, forma depositada e dentro da janela — a tela os mostra primeiro, nesta ordem. */
  candidatos: string[]
  /** 'nome': o nome do cliente está no texto do banco · 'unico': único candidato, e o banco não diz de quem veio · 'conferir': ninguém vem marcado. */
  forca: ForcaDaSugestao
  motivo: string
}

const centavos = (v: number) => Math.round(Number(v || 0) * 100)
const diaUtc = (s: string) => Date.parse(`${String(s).slice(0, 10)}T12:00:00Z`)
/** Dias do recebimento até o depósito: positivo é depósito depois do recebimento. */
const diasAteODeposito = (recebimento: string, deposito: string) => Math.round((diaUtc(deposito) - diaUtc(recebimento)) / 86400000)

interface Candidato { r: RecebimentoParaCasar; dias: number; comNome: boolean }

function candidatosDoDeposito(
  deposito: { data: string; descricao: string; valor: number },
  transito: RecebimentoParaCasar[],
): Candidato[] {
  const alvo = centavos(deposito.valor)
  if (alvo <= 0 || pareceStripe(deposito.descricao)) return []
  return (transito || [])
    .map(r => ({ r, dias: diasAteODeposito(r.data, deposito.data), janela: janelaDaForma(r.forma) }))
    .filter(x => x.janela !== null && Number.isFinite(x.dias) && centavos(x.r.valor) === alvo
              && x.dias >= -x.janela.antes && x.dias <= x.janela.depois)
    .map(x => ({ r: x.r, dias: x.dias, comNome: (x.r.nomes || []).some(n => nomeNoTexto(n, deposito.descricao)) }))
    // O nome primeiro, depois o mais perto da data; o resto só estabiliza.
    .sort((a, b) => Number(b.comNome) - Number(a.comNome) || Math.abs(a.dias) - Math.abs(b.dias)
                 || (a.r.data < b.r.data ? -1 : a.r.data > b.r.data ? 1 : 0) || (a.r.id < b.r.id ? -1 : a.r.id > b.r.id ? 1 : 0))
}

/** A sugestão para UM depósito. Null quando não há candidato (ou é repasse do Stripe). */
export function sugerirRecebimentos(
  deposito: { data: string; descricao: string; valor: number },
  transito: RecebimentoParaCasar[],
): SugestaoDoDeposito | null {
  const cand = candidatosDoDeposito(deposito, transito)
  if (cand.length === 0) return null
  const ids = cand.map(c => c.r.id)
  const valor = dinheiro(deposito.valor)
  const forma = (c: Candidato) => ROTULO_DA_FORMA[String(c.r.forma || '').toLowerCase()] || String(c.r.forma || '')
  const comNome = cand.filter(c => c.comNome)
  // Do mesmo nome, vale o mais perto da data — se só um está ali.
  if (comNome.length === 1 || (comNome.length > 1 && Math.abs(comNome[0].dias) < Math.abs(comNome[1].dias))) {
    return {
      marcar: [comNome[0].r.id], candidatos: ids, forca: 'nome',
      motivo: `O nome, o valor e a data batem com um recebimento por ${forma(comNome[0])}. Confira e concilie.`,
    }
  }
  if (comNome.length > 1) {
    return {
      marcar: [], candidatos: ids, forca: 'conferir',
      motivo: `${comNome.length} recebimentos de ${valor} do mesmo nome perto desta data. Marque o deste depósito.`,
    }
  }
  const pagador = textoTrazPagador(deposito.descricao)
  if (cand.length === 1 && !pagador) {
    return {
      marcar: [ids[0]], candidatos: ids, forca: 'unico',
      motivo: `Único recebimento de ${valor} por ${forma(cand[0])} perto desta data. O banco não diz de quem veio: confira antes de conciliar.`,
    }
  }
  return {
    marcar: [], candidatos: ids, forca: 'conferir',
    motivo: pagador
      ? `O banco diz de quem veio, e não é o nome de ${cand.length === 1 ? 'quem pagou o recebimento' : `nenhum dos ${cand.length} recebimentos`} de ${valor} perto desta data. ` +
        'Confira antes de marcar: pode ser pagamento de outra pessoa, ainda não lançado.'
      : `${cand.length} recebimentos de ${valor} perto desta data. Marque o deste depósito.`,
  }
}

const FORCA_ORDEM: Record<ForcaDaSugestao, number> = { nome: 2, unico: 1, conferir: 0 }

/**
 * A sugestão de TODOS os depósitos por explicar. Um recebimento nunca vem
 * marcado em dois depósitos: fica no de sugestão mais forte (o nome vence o
 * candidato único; empatados, o mais perto da data) e os outros viram
 * "conferir". Empate de verdade, ninguém leva.
 */
export function sugerirParaTodos(
  depositos: { id: string; data: string; descricao: string; valor: number }[],
  transito: RecebimentoParaCasar[],
): Map<string, SugestaoDoDeposito | null> {
  const porDeposito = new Map<string, SugestaoDoDeposito | null>()
  const quer = new Map<string, { deposito: string; forca: ForcaDaSugestao; dias: number }[]>()
  const porId = new Map((transito || []).map(r => [r.id, r]))
  for (const d of depositos || []) {
    const s = sugerirRecebimentos(d, transito)
    porDeposito.set(d.id, s)
    for (const id of s?.marcar || []) {
      const r = porId.get(id)
      const dias = r ? Math.abs(diasAteODeposito(r.data, d.data)) : 0
      quer.set(id, [...(quer.get(id) || []), { deposito: d.id, forca: s!.forca, dias }])
    }
  }
  for (const [id, pedidos] of Array.from(quer.entries())) {
    if (pedidos.length < 2) continue
    const ordem = [...pedidos].sort((a, b) => FORCA_ORDEM[b.forca] - FORCA_ORDEM[a.forca] || a.dias - b.dias)
    const vence = FORCA_ORDEM[ordem[0].forca] > FORCA_ORDEM[ordem[1].forca] || ordem[0].dias < ordem[1].dias
      ? ordem[0].deposito : null
    for (const p of pedidos) {
      if (p.deposito === vence) continue
      const s = porDeposito.get(p.deposito)!
      porDeposito.set(p.deposito, {
        ...s, marcar: s.marcar.filter(x => x !== id), forca: 'conferir',
        motivo: `O recebimento que bate com este depósito também bate com outro de ${dinheiro(porId.get(id)?.valor || 0)}. Marque à mão o deste.`,
      })
    }
  }
  return porDeposito
}

/** A lista do depósito aberto: os candidatos primeiro, na ordem da sugestão; o resto como veio. */
export function ordemNaTela<T extends { id: string }>(
  transito: T[], sugestao: SugestaoDoDeposito | null | undefined,
  doRepasse?: string[] | null,
): { item: T; candidato: boolean; doRepasse: boolean }[] {
  // O que o Stripe disse que veio no repasse sobe ANTES de tudo: a tela pede
  // "confira antes de conciliar", e com dezenas de recebimentos em trânsito
  // (ordem de data) os marcados ficavam espalhados pela rolagem — conferir
  // virava procurar. Depois, os candidatos da sugestão; depois, o resto.
  const doStripe = new Set((doRepasse || []).map(String))
  const posicao = new Map((sugestao?.candidatos || []).map((id, i) => [id, i]))
  const lista = transito || []
  const repasse = lista.filter(t => doStripe.has(t.id))
  const primeiros = lista.filter(t => !doStripe.has(t.id) && posicao.has(t.id))
    .sort((a, b) => (posicao.get(a.id) as number) - (posicao.get(b.id) as number))
  const resto = lista.filter(t => !doStripe.has(t.id) && !posicao.has(t.id))
  return [
    ...repasse.map(item => ({ item, candidato: false, doRepasse: true })),
    ...primeiros.map(item => ({ item, candidato: true, doRepasse: false })),
    ...resto.map(item => ({ item, candidato: false, doRepasse: false })),
  ]
}

export interface DepositoPorExplicar {
  id: string
  data: string
  descricao: string
  valor: number
  pareceStripe: boolean
  sugestao: SugestaoDoDeposito | null
}

export interface DepositoConciliado { id: string; data: string; descricao: string; valor: number }

/** A resposta do GET de /api/caixa/depositos — a rota monta, a tela lê, o mesmo tipo. */
export interface RespostaDosDepositos {
  sincronia: { criados: number; removidos: number; avisos: string[] }
  /** Avisos da própria leitura (a sugestão que não se pôde montar, por exemplo). */
  avisos: string[]
  transito: ItemEmTransito[]
  saldoEmTransito: number
  depositos: DepositoPorExplicar[]
  conciliados: DepositoConciliado[]
  contaDaTaxa: string
  contaDoDeposito: string
  stripeConfigurado: boolean
}

/** Contas contábeis que esta rotina usa. Nomes fixos: a migração os cria. */
export const CONTA_DO_RECEBIMENTO = 'Receita de serviços'
export const CONTA_DA_TAXA        = 'Taxas de processamento'
export const CONTA_DO_DEPOSITO    = 'Depósito de recebimentos'

/** Nome da conta de passagem no plano de contas bancárias da firma. */
export const CONTA_DE_PASSAGEM = 'Recebimentos a depositar'

function dinheiro(v: number): string {
  return `$${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
}

/**
 * Casa um repasse do Stripe com os recebimentos lançados.
 *
 * O repasse traz os ids das cobranças (`ch_…`) e das intenções (`pi_…`); o
 * recebimento guarda o que o webhook viu (`stripe_object` e `reference`, que
 * podem ser sessão `cs_…`, intenção ou cobrança). Casa por QUALQUER um dos
 * dois lados — olhar só uma coluna já deixou recebimento passar batido.
 *
 * O que sobra dos dois lados é o que interessa: cobrança do repasse sem
 * recebimento lançado (fatura paga que ninguém baixou) e recebimento sem
 * cobrança no repasse (foi cheque, ou está em outro repasse).
 *
 * A "cobrança sem recebimento" se conta POR COBRANÇA. Cada uma chega com
 * duas chaves (`ch_…` e `pi_…`) e o recebimento guarda uma: contada por
 * CHAVE, toda cobrança casada pelo intent sobrava com o `ch_` e a tela dizia
 * "N cobrança(s) sem recebimento" de um repasse inteiro casado. Por isso cada
 * item é a lista de chaves de UMA cobrança; texto solto é uma cobrança de
 * uma chave só.
 */
export function casarRepasse(
  cobrancasDoRepasse: (string | string[])[],
  recebimentos: { id: string; stripe_object?: string | null; reference?: string | null }[]
): { casados: string[]; semRecebimento: string[]; naoCasados: string[] } {
  const cobrancas = (cobrancasDoRepasse || [])
    .map(c => (Array.isArray(c) ? c : [c]).filter(Boolean).map(String))
    .filter(c => c.length > 0)
  const doRepasse = new Set(cobrancas.flat())
  const casados: string[] = []
  const naoCasados: string[] = []
  const usadas = new Set<string>()

  for (const r of recebimentos || []) {
    const chaves = [r.stripe_object, r.reference].filter(Boolean).map(String)
    const achou = chaves.filter(c => doRepasse.has(c))
    if (achou.length) { casados.push(r.id); achou.forEach(c => usadas.add(c)) }
    else naoCasados.push(r.id)
  }
  return {
    casados,
    semRecebimento: cobrancas.filter(c => !c.some(k => usadas.has(k))).map(c => c[0]),
    naoCasados,
  }
}
