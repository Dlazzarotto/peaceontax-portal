// testes/stripe-repasse.mts — qual repasse do Stripe é ESTE depósito
//
// Conciliar o repasse errado embaralha a receita de dois dias. Por isso a
// regra é estreita: valor IGUAL ao centavo e data próxima, e ambiguidade
// devolve null em vez de chutar.

import { repasseDoDeposito, janelaDeChegada, repassesParaODeposito } from '../lib/stripe-repasse.ts'

let passou = 0, falhou = 0
const eq = (n: string, a: any, b: any) => {
  JSON.stringify(a) === JSON.stringify(b) ? passou++
    : (falhou++, console.log('FALHOU:', n, '\n  obtido:', JSON.stringify(a), '\n  esperado:', JSON.stringify(b)))
}
const r = (id: string, valor: number, chegadaEm: string) =>
  ({ id, valor, chegadaEm, status: 'paid', descricao: null })

const lista = [r('po_1', 970, '2026-09-04'), r('po_2', 1500.25, '2026-09-10')]

eq('casa por valor e data', repasseDoDeposito(lista, 970, '2026-09-04').repasse?.id, 'po_1')
eq('o banco credita um ou dois dias depois', repasseDoDeposito(lista, 970, '2026-09-06').repasse?.id, 'po_1')
eq('quatro dias ainda casa', repasseDoDeposito(lista, 970, '2026-09-08').repasse?.id, 'po_1')
eq('cinco dias nao casa mais', repasseDoDeposito(lista, 970, '2026-09-09').repasse, null)
eq('o banco nao credita dois dias ANTES do repasse', repasseDoDeposito(lista, 970, '2026-09-02').repasse, null)
eq('um dia antes passa (fuso do Stripe)', repasseDoDeposito(lista, 970, '2026-09-03').repasse?.id, 'po_1')

eq('um centavo de diferenca NAO e o mesmo repasse', repasseDoDeposito(lista, 970.01, '2026-09-04').repasse, null)
eq('valor com centavos casa', repasseDoDeposito(lista, 1500.25, '2026-09-11').repasse?.id, 'po_2')
eq('valor que nao existe', repasseDoDeposito(lista, 42, '2026-09-04').repasse, null)
eq('sem repasse nenhum', repasseDoDeposito([], 970, '2026-09-04').repasse, null)

// Dois repasses do mesmo valor na mesma semana: nao chuta.
{
  const dois = [r('po_a', 970, '2026-09-04'), r('po_b', 970, '2026-09-05')]
  const x = repasseDoDeposito(dois, 970, '2026-09-06')
  eq('ambiguidade nao escolhe', x.repasse, null)
  eq('e diz por que', x.motivo !== null, true)
}
// Mesmo valor, mas um deles fora da janela: escolhe o que sobra.
{
  const dois = [r('po_a', 970, '2026-09-04'), r('po_b', 970, '2026-07-01')]
  eq('fora da janela nao concorre', repasseDoDeposito(dois, 970, '2026-09-05').repasse?.id, 'po_a')
}

// ── A busca do repasse pela DATA de chegada ──────────────────────────────
// A lista dos 50 mais recentes deixava de fora o repasse de um depósito
// antigo (na temporada, 50 repasses são poucas semanas) e a tela dizia
// "nenhum repasse do Stripe de X" — falso. Agora a busca é pela janela de
// chegada; o Stripe de mentira registra o que foi pedido.
const SEG = (d: string) => Date.parse(`${d}T00:00:00Z`) / 1000
const payout = (id: string, centavos: number, chegada: string) =>
  ({ id, amount: centavos, arrival_date: SEG(chegada), created: SEG(chegada) - 86400, status: 'paid', description: 'STRIPE PAYOUT' })
function stripeFalso(paginas: any[][], erro?: any) {
  const pedidos: any[] = []
  let i = 0
  return {
    pedidos,
    payouts: {
      list: async (params: any) => {
        pedidos.push(params)
        if (erro && pedidos.length === 1) throw erro
        const data = paginas[Math.min(i, paginas.length - 1)] || []
        i++
        return { data, has_more: i < paginas.length }
      },
    },
  }
}

{
  const j = janelaDeChegada('2026-10-14')!
  eq('a janela começa 6 dias antes, à meia-noite UTC', j.gte, SEG('2026-10-08'))
  eq('e termina no fim do 2º dia depois', j.lte, SEG('2026-10-17') - 1)
  eq('data torta: sem janela', janelaDeChegada('14/10/2026'), null)
  eq('data com hora: usa o dia', janelaDeChegada('2026-10-14T23:59:00Z'), j)
}
// A janela tem de cobrir TUDO o que repasseDoDeposito aceita: senão a busca
// não traz o repasse que a regra casaria. Um ano de datas, cada chegada aceita.
{
  let fora = 0, aceitos = 0
  for (let d = 0; d < 366; d++) {
    const banco = new Date(Date.UTC(2026, 0, 1) + d * 86400000).toISOString().slice(0, 10)
    const j = janelaDeChegada(banco)!
    for (let dif = -3; dif <= 7; dif++) {
      const chegada = new Date(Date.UTC(2026, 0, 1) + (d - dif) * 86400000).toISOString().slice(0, 10)
      const casa = repasseDoDeposito([r('po', 100, chegada)], 100, banco).repasse !== null
      if (!casa) continue
      aceitos++
      const t = SEG(chegada)
      if (t < j.gte || t > j.lte) fora++
    }
  }
  eq('toda chegada que a regra aceita está dentro da janela da busca', fora, 0)
  eq('e a varredura passou por elas (366 dias × 6 chegadas)', aceitos, 366 * 6)
}
// Paginação: 100 + 30, o segundo pedido continua do último id.
{
  const p1 = Array.from({ length: 100 }, (_, k) => payout(`po_${k}`, 1000 + k, '2026-10-12'))
  const p2 = Array.from({ length: 30 }, (_, k) => payout(`po_b${k}`, 5000 + k, '2026-10-13'))
  const st = stripeFalso([p1, p2])
  const lista = await repassesParaODeposito(st as any, '2026-10-14')
  eq('lê as duas páginas', lista.length, 130)
  eq('dois pedidos ao Stripe', st.pedidos.length, 2)
  eq('o pedido leva a janela de chegada', st.pedidos[0].arrival_date, janelaDeChegada('2026-10-14'))
  eq('100 por página (o máximo do Stripe)', st.pedidos[0].limit, 100)
  eq('o primeiro não tem cursor', st.pedidos[0].starting_after, undefined)
  eq('o segundo continua do último id', st.pedidos[1].starting_after, 'po_99')
  eq('valor em dólar, do centavo', lista[0].valor, 10)
  eq('a chegada vira a data YYYY-MM-DD', lista[129].chegadaEm, '2026-10-13')
}
// Teto de 10 páginas: um Stripe que nunca diz "acabou" não prende a rota.
{
  const cheia = Array.from({ length: 100 }, (_, k) => payout(`po_${k}`, 100, '2026-10-12'))
  const st = stripeFalso(Array.from({ length: 50 }, () => cheia))
  const lista = await repassesParaODeposito(st as any, '2026-10-14')
  eq('para em 10 páginas', st.pedidos.length, 10)
  eq('com mil repasses', lista.length, 1000)
}
// Data torta: não pergunta ao Stripe.
{
  const st = stripeFalso([[payout('po_1', 100, '2026-10-12')]])
  eq('data torta: lista vazia', await repassesParaODeposito(st as any, 'ontem'), [])
  eq('sem pedido ao Stripe', st.pedidos.length, 0)
}
// A conta que recusa o filtro de data cai nos 100 mais recentes, em vez de
// deixar o sócio sem sugestão nenhuma.
{
  const recusa = { type: 'StripeInvalidRequestError', param: 'arrival_date', message: 'Received unknown parameter: arrival_date' }
  const st = stripeFalso([[payout('po_r', 9710, '2026-10-12')]], recusa)
  const lista = await repassesParaODeposito(st as any, '2026-10-14')
  eq('recusou o filtro: tenta de novo', st.pedidos.length, 2)
  eq('o segundo pedido não tem a janela', st.pedidos[1].arrival_date, undefined)
  eq('e pede os 100 mais recentes', st.pedidos[1].limit, 100)
  eq('e devolve o que veio', lista.map(x => x.id), ['po_r'])
}
// Outro erro NÃO vira lista vazia: chave errada, rede, outro parâmetro.
for (const [nome, erro] of [
  ['chave errada', { type: 'StripeAuthenticationError', message: 'Invalid API Key provided' }],
  ['outro parâmetro recusado', { type: 'StripeInvalidRequestError', param: 'limit', message: 'Invalid integer: 500' }],
  ['rede', { type: 'StripeConnectionError', message: 'socket hang up' }],
] as const) {
  const st = stripeFalso([[]], erro)
  let lancou = false
  try { await repassesParaODeposito(st as any, '2026-10-14') } catch { lancou = true }
  eq(`${nome}: lança (não finge que não há repasse)`, lancou, true)
  eq(`${nome}: um pedido só`, st.pedidos.length, 1)
}

console.log(`stripe-repasse: ${passou} passaram, ${falhou} falharam`)
if (falhou) process.exit(1)
