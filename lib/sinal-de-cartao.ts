// lib/sinal-de-cartao.ts — a fatura de cartão entra no livro com o sinal do LIVRO.
//
// No cartão, o livro grava a compra NEGATIVA (saída) e o pagamento POSITIVO
// (a dívida diminui) — é o sinal que o Balanço, a conciliação e o motor de
// classificação esperam. A fatura do emissor costuma imprimir o contrário:
// compra positiva e "Payments and Credits" negativo (Discover, Amex). Dois
// defeitos vinham daí:
//   · PDF: o sinal era decidido pela IA com uma regra escrita para CONTA
//     BANCÁRIA ("payments: NEGATIVE"). O pagamento da fatura entrava como
//     SAÍDA: a dívida do cartão crescia a cada pagamento, o motor não o
//     reconhecia (pagamento no cartão é positivo) e ele não casava com a
//     saída da conta corrente (mesmo sinal dos dois lados);
//   · CSV com coluna única "Amount": entrava como estava — nos emissores que
//     imprimem compra positiva, a fatura INTEIRA invertida (compra virando
//     entrada de dinheiro).
//
// A regra é determinística (princípio 7: pagamento de cartão é regra, não
// IA). As linhas se dividem em PAGAMENTOS — a mesma definição do motor
// (`ehPagamentoNoCartao`, em lib/apply-rules.ts e na rota categorize; a
// auditoria confere que é o MESMO texto nos três lugares) — e o RESTO
// (compras, taxas, juros, estornos, créditos). Cada
// grupo tem o sinal que deve SOMAR no livro: pagamentos positivo, o resto
// negativo. O grupo cuja soma vem ao contrário é invertido INTEIRO — inverter
// o grupo preserva o sinal relativo dentro dele: o estorno continua do lado
// oposto da compra, o pagamento devolvido do lado oposto do pagamento. Serve
// para qualquer entrada: a impressa pelo emissor (os dois grupos viram), a do
// livro (nada muda) e a mistura que a regra de banco produzia (compra
// negativa e pagamento negativo: só os pagamentos viram). Grupo vazio ou de
// soma zero fica como veio.

/** Pagamento NO cartão — o MESMO texto de `ehPagamentoNoCartao` do motor. */
export const PAGAMENTO_NO_CARTAO = /(^|[^a-z])(payment|pmt|autopay|crcardpmt)([^a-z]|$)|thank you/i

export interface AcertoDoCartao<T> {
  linhas: T[]
  /** os pagamentos vinham negativos e foram virados */
  inverteuPagamentos: boolean
  /** compras e o resto vinham positivos e foram virados */
  inverteuResto: boolean
  /** quantas linhas mudaram de sinal */
  invertidas: number
  /**
   * Só o resto virou e os pagamentos já vinham positivos: o arquivo pode
   * trazer valor sem sinal (aí o estorno também saiu como compra). A tela
   * pede conferência em vez de afirmar.
   */
  conferir: boolean
  /** a frase para a tela; null quando nada mudou */
  resumo: string | null
}

const centavos = (v: unknown): number => {
  const n = Math.round(Number(v) * 100)
  return Number.isFinite(n) ? n : 0
}

const ehPagamento = (descricao: unknown) => PAGAMENTO_NO_CARTAO.test(String(descricao ?? ''))

export function sinaisDoCartao<T extends { description: unknown; amount: number }>(linhas: readonly T[]): AcertoDoCartao<T> {
  let somaPag = 0, somaResto = 0, qtdPag = 0, qtdResto = 0
  for (const l of linhas) {
    if (ehPagamento(l.description)) { somaPag += centavos(l.amount); qtdPag++ }
    else { somaResto += centavos(l.amount); qtdResto++ }
  }
  const inverteuPagamentos = somaPag < 0
  const inverteuResto = somaResto > 0
  const vira = (l: T): T => ({ ...l, amount: centavos(l.amount) === 0 ? 0 : -l.amount })
  const resultado = linhas.map(l => ((ehPagamento(l.description) ? inverteuPagamentos : inverteuResto) ? vira(l) : l))
  const invertidas = (inverteuPagamentos ? qtdPag : 0) + (inverteuResto ? qtdResto : 0)
  const conferir = inverteuResto && !inverteuPagamentos && somaPag > 0

  let resumo: string | null = null
  if (inverteuPagamentos && inverteuResto) {
    resumo = `💳 Fatura no padrão do emissor (compra positiva, pagamento negativo): o sinal dos ${invertidas} lançamentos `
      + 'foi acertado para o livro — compra sai, pagamento entra.'
  } else if (inverteuPagamentos) {
    resumo = `💳 ${qtdPag === 1 ? '1 pagamento da fatura vinha' : `${qtdPag} pagamentos da fatura vinham`} como saída e `
      + `${qtdPag === 1 ? 'entrou' : 'entraram'} como entrada — no cartão, pagamento diminui a dívida.`
  } else if (inverteuResto) {
    resumo = `💳 As compras vinham positivas e ${qtdResto === 1 ? 'foi acertada' : `foram acertadas (${qtdResto})`} para saída.`
      + (conferir ? ' Os pagamentos já vinham positivos: confira estornos e créditos — se o arquivo traz o valor sem sinal, eles saíram como compra.' : '')
  }
  return { linhas: resultado, inverteuPagamentos, inverteuResto, invertidas, conferir, resumo }
}
