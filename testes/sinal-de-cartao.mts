// testes/sinal-de-cartao.mts — a fatura de cartão entra com o sinal do LIVRO
//
// Os dados são os das faturas REAIS da Discover ...2493 (Activation Church),
// como o emissor imprime: compra positiva, "Payments and Credits" negativo.
// Importadas pelo PDF, os pagamentos entravam como SAÍDA (a IA aplicava a regra
// de conta bancária) — a dívida crescia a cada pagamento.

import { sinaisDoCartao, PAGAMENTO_NO_CARTAO } from '../lib/sinal-de-cartao.ts'

let passou = 0, falhou = 0
const eq = (n: string, a: any, b: any) => {
  JSON.stringify(a) === JSON.stringify(b) ? passou++
    : (falhou++, console.log('FALHOU:', n, '\n  obtido:', JSON.stringify(a), '\n  esperado:', JSON.stringify(b)))
}
const c = (v: number) => Math.round(v * 100)
const soma = (ls: { amount: number }[]) => ls.reduce((s, l) => s + c(l.amount), 0)

// Activity Period: Dec 27, 2024 - Jan 26, 2025 — a fatura inteira, como impressa
const JANEIRO: [string, string, number][] = [
  ['2025-01-25', 'MINEIRAO MARKET II MALDEN MA', 19.14], ['2025-01-24', 'BRASIL ON FERRY MALDEN MA', 50.07],
  ['2025-01-24', 'THE HOME DEPOT #2653 SAUGUS MA', 286.73], ['2025-01-17', 'CHILDRENS PARKING GARAGE BOSTON MA', 11.00],
  ['2025-01-16', 'UNIVERSAL ADM TKT 14088 ORLANDO FL APPLE PAY ENDING IN 0400', 317.38],
  ['2025-01-15', 'MINEIRAO MARKET II MALDEN MA', 407.65], ['2025-01-14', 'MARKET BASK00000745433 REVERE MA', 46.40],
  ['2025-01-10', 'MINEIRAO MARKET II MALDEN MA APPLE PAY ENDING IN 0400', 20.02], ['2025-01-09', 'MINEIRAO MARKET II MALDEN MA', 407.96],
  ['2025-01-09', 'MINEIRAO MARKET II MALDEN MA', 518.36], ['2025-01-08', 'EXXONMOBIL BRAINTREE MA APPLE PAY ENDING IN 0400', 70.47],
  ['2025-01-08', 'STOP & SHOP 0407 SAUGUS MA APPLE PAY ENDING IN 0400 00831P', 24.13],
  ['2025-01-08', 'TST*MINEIRAO STEAKHOUS MALDEN MA APPLE PAY ENDING IN 0400', 50.39], ['2025-01-07', 'USPS PO 2400640148 MALDEN MA', 0.73],
  ['2025-01-04', 'MINEIRAO MARKET II MALDEN MA APPLE PAY ENDING IN 0400', 2.50],
  ['2025-01-02', 'CARWASHCLUB 833-363-6790 8443504359 MA APPLE PAY ENDING IN 0400', 64.99],
  ['2025-01-02', 'EXXONMOBIL LYNNFIELD MA', 20.01], ['2025-01-02', 'INTERNET PAYMENT - THANK YOU', -2209.86],
  ['2025-01-02', 'TST*OLIVEIRAS RESTAURA PEABODY MA APPLE PAY ENDING IN 0400', 61.09],
  ['2024-12-31', 'BJS WHOLESALE #0175 REVERE MA', 29.74], ['2024-12-31', 'CVS/PHARMACY #08906 MALDEN MA', 29.62],
  ['2024-12-30', "DOMINO'S 3082 BURLINGTON MA APPLE PAY ENDING IN 0400", 14.58],
  ['2024-12-30', "DOMINO'S 3082 BURLINGTON MA APPLE PAY ENDING IN 0400", 116.49],
  ['2024-12-30', "LOWE'S OF SAUGUS, MA SAUGUS MA APPLE PAY ENDING IN 0400", 125.08],
  ['2024-12-30', 'RESTAURANT DEPOT EVERETT MA', 1030.64], ['2024-12-30', 'SPEEDWAY 02481 SAUGUS MA APPLE PAY ENDING IN 0400', 54.01],
  ['2024-12-29', 'BEST GAS AT J&H TRUCK ST PEABODY MA', 23.48], ['2024-12-28', 'SPEEDWAY 02429 HYANNIS MA APPLE PAY ENDING IN 0400', 61.56],
  ['2024-12-26', 'MINEIRAO MARKET II MALDEN MA', 1212.98],
]
const linha = ([date, description, amount]: [string, string, number]) => ({ date, description, amount })
const impresso = JANEIRO.map(linha)
const ehPag = (d: string) => PAGAMENTO_NO_CARTAO.test(d)

// ── 1. Como o emissor imprime: os dois grupos viram ─────────────────────────
{
  const r = sinaisDoCartao(impresso)
  eq('jan/impresso: os pagamentos viram', r.inverteuPagamentos, true)
  eq('jan/impresso: as compras viram', r.inverteuResto, true)
  eq('jan/impresso: todas as 29 linhas mudam de sinal', r.invertidas, 29)
  eq('jan/impresso: o pagamento de $2,209.86 ENTRA (diminui a dívida)', r.linhas.find(l => ehPag(l.description))!.amount, 2209.86)
  eq('jan/impresso: toda compra SAI', r.linhas.filter(l => !ehPag(l.description)).every(l => l.amount < 0), true)
  eq('jan/impresso: a maior compra', r.linhas.find(l => l.description === 'MINEIRAO MARKET II MALDEN MA' && l.date === '2024-12-26')!.amount, -1212.98)
  eq('jan/impresso: a soma no livro é a impressa com o sinal trocado', soma(r.linhas), -soma(impresso))
  eq('jan/impresso: os outros campos passam intactos', r.linhas.map(l => l.date), impresso.map(l => l.date))
  eq('jan/impresso: a frase diz o que foi feito', /padrão do emissor[\s\S]*29 lançamentos[\s\S]*compra sai, pagamento entra/.test(r.resumo || ''), true)
  eq('jan/impresso: não pede conferência', r.conferir, false)
}

// ── 2. A mistura que a regra de BANCO produzia: só os pagamentos viram ─────
{
  // compra "debit" → negativa (certo), pagamento "payments: NEGATIVE" (errado)
  const misturado = impresso.map(l => ({ ...l, amount: -Math.abs(l.amount) }))
  const r = sinaisDoCartao(misturado)
  eq('mistura: só os pagamentos viram', [r.inverteuPagamentos, r.inverteuResto, r.invertidas], [true, false, 1])
  eq('mistura: o pagamento entra', r.linhas.find(l => ehPag(l.description))!.amount, 2209.86)
  eq('mistura: as compras ficam como estavam', r.linhas.filter(l => !ehPag(l.description)).map(l => l.amount),
    misturado.filter(l => !ehPag(l.description)).map(l => l.amount))
  eq('mistura: a frase fala do pagamento', r.resumo, '💳 1 pagamento da fatura vinha como saída e entrou como entrada — no cartão, pagamento diminui a dívida.')
}

// ── 3. Já no sinal do livro: nada muda ──────────────────────────────────────
{
  const livro = impresso.map(l => ({ ...l, amount: -l.amount }))
  const r = sinaisDoCartao(livro)
  eq('livro: nada vira', [r.inverteuPagamentos, r.inverteuResto, r.invertidas, r.resumo], [false, false, 0, null])
  eq('livro: as linhas são as mesmas', r.linhas, livro)
}

// ── 4. Maio: dois pagamentos e um ESTORNO que não é pagamento ───────────────
{
  const maio = [
    ['2025-05-24', 'AMAZON MKTPL*NZ27A8S51 AMZN.COM/BILLWA 4VITR0CXWQ7', 15.93],
    ['2025-05-24', 'TGIF 64164 STOUGHTON MA APPLE PAY ENDING IN 0400', 106.18],
    ['2025-05-21', 'INTERNET PAYMENT - THANK YOU', -3000.00],
    ['2025-05-14', 'AMAZON MKTPLACE PMTS AMZN.COM/BILLWA 2HYJQL1BXF5', -10.60],
    ['2025-05-12', 'INTERSTATE FOOD EQUIPMEN 617-868-1930 MA', 632.88],
    ['2025-05-06', 'INTERNET PAYMENT - THANK YOU', -4000.00],
    ['2025-05-03', 'AMAZON MKTPL*NI6BF3LH2 AMZN.COM/BILLWA 4T39N7ZYCYR', 10.60],
    ['2025-05-03', 'FOX PEST CONTROL LOGAN UT', 80.00],
  ].map(x => linha(x as [string, string, number]))
  eq('"AMAZON MKTPLACE PMTS" é estorno, não pagamento da fatura', ehPag('AMAZON MKTPLACE PMTS AMZN.COM/BILLWA 2HYJQL1BXF5'), false)
  const r = sinaisDoCartao(maio)
  const valor = (d: string) => r.linhas.filter(l => l.description === d).map(l => l.amount)
  eq('maio: os dois pagamentos entram', valor('INTERNET PAYMENT - THANK YOU'), [3000, 4000])
  eq('maio: o estorno da Amazon ENTRA (volta para o cartão)', valor('AMAZON MKTPLACE PMTS AMZN.COM/BILLWA 2HYJQL1BXF5'), [10.6])
  eq('maio: e a compra que ele estorna SAI', valor('AMAZON MKTPL*NI6BF3LH2 AMZN.COM/BILLWA 4T39N7ZYCYR'), [-10.6])
  eq('maio: compra e estorno se anulam no livro', c(valor('AMAZON MKTPLACE PMTS AMZN.COM/BILLWA 2HYJQL1BXF5')[0]) + c(valor('AMAZON MKTPL*NI6BF3LH2 AMZN.COM/BILLWA 4T39N7ZYCYR')[0]), 0)
  eq('maio: a soma no livro é a impressa com o sinal trocado', soma(r.linhas), -soma(maio))
}

// ── 5. Pagamento devolvido continua do lado oposto do pagamento ────────────
{
  const r = sinaisDoCartao([
    { description: 'INTERNET PAYMENT - THANK YOU', amount: -3000 },
    { description: 'PAYMENT RETURNED - INSUFFICIENT FUNDS', amount: 3000 },
    { description: 'RETURNED PAYMENT FEE', amount: 40 },
    { description: 'AUTOPAY PAYMENT', amount: -500 },
  ])
  eq('devolvido: o pagamento entra, a devolução volta a dever', r.linhas.map(l => l.amount), [3000, -3000, -40, 500])
}

// ── 6. Bordas ───────────────────────────────────────────────────────────────
{
  eq('vazio: nada a fazer', [sinaisDoCartao([]).invertidas, sinaisDoCartao([]).resumo], [0, null])
  const zero = sinaisDoCartao([{ description: 'COMPRA', amount: 10 }, { description: 'ESTORNO', amount: 0 }])
  eq('zero continua zero (sem -0)', Object.is(zero.linhas[1].amount, 0), true)
  const pagSoma0 = sinaisDoCartao([{ description: 'PAYMENT', amount: -50 }, { description: 'PAYMENT REVERSAL', amount: 50 }])
  eq('grupo que soma zero fica como veio', pagSoma0.linhas.map(l => l.amount), [-50, 50])
  const semSinal = sinaisDoCartao([
    { description: 'SHELL OIL', amount: 40 }, { description: 'REFUND STORE', amount: 15 }, { description: 'ONLINE PAYMENT THANK YOU', amount: 300 },
  ])
  eq('valor sem sinal (tudo positivo): compras viram e pede conferência', [semSinal.inverteuResto, semSinal.inverteuPagamentos, semSinal.conferir], [true, false, true])
  eq('valor sem sinal: a frase manda conferir estornos', /confira estornos e créditos/.test(semSinal.resumo || ''), true)
  const texto = sinaisDoCartao([{ description: 'X', amount: Number('abc') }, { description: 'Y', amount: 5 }])
  eq('valor ilegível não quebra a conta', texto.invertidas, 2)
  eq('descrição ausente conta como compra', sinaisDoCartao([{ description: null, amount: 7 }]).linhas[0].amount, -7)
  eq('"Payments" do motor: CRCARDPMT', ehPag('BANK OF AMERICA CRCARDPMT'), true)
  eq('"E-PAYMENT" conta como pagamento (o hífen é fronteira, como no motor)', ehPag('DISCOVER E-PAYMENT 1234'), true)
  eq('"Payments" do motor: PMT no meio de palavra não conta', ehPag('SHIPMTX STORE'), false)
}

console.log(`sinal-de-cartao: ${passou} passaram, ${falhou} falharam`)
if (falhou) process.exit(1)
