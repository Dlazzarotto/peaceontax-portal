// testes/stripe-repasse.mts — qual repasse do Stripe é ESTE depósito
//
// Conciliar o repasse errado embaralha a receita de dois dias. Por isso a
// regra é estreita: valor IGUAL ao centavo e data próxima, e ambiguidade
// devolve null em vez de chutar.

import {
  repasseDoDeposito, janelaDeChegada, repassesParaODeposito, paraRepasse, detalheDosLancamentos, ehDoRepasse,
  naJanelaDoDisponivel, detalharRepasse, detalharRepasseManual, explicarRepasse, ehRecusaDeRepasseManual,
  TETO_DE_PAGINAS_DO_MANUAL, ANTECEDENCIA_DIAS,
} from '../lib/stripe-repasse.ts'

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

// ════════════════════════════════════════════════════════════════════════
// O REPASSE MANUAL — o Stripe não guarda a lista do que vai nele.
//
// O caso que chegou da produção: "Perguntar ao Stripe" respondia
// "Stripe: Balance transaction history can only be filtered on automatic
// transfers, not manual." A conta do Stripe de mentira abaixo é um LIVRO:
// cobranças (com taxa e data de liberação), reembolsos, repasses que levam o
// saldo disponível, repasse que falha e devolve o dinheiro. E ela recusa o
// filtro por repasse no manual, com a mensagem do Stripe de verdade.
// ════════════════════════════════════════════════════════════════════════

const DIA0 = SEG('2026-11-02')
const D = (n: number) => DIA0 + n * 86400
const RECUSA_MANUAL = {
  type: 'StripeInvalidRequestError', param: 'payout',
  message: 'Balance transaction history can only be filtered on automatic transfers, not manual.',
}

function contaSimulada() {
  const bts: any[] = []
  const payouts: any[] = []
  const cobrancas: { n: number; bruto: number; disponivelEm: number; payout?: string }[] = []
  let seq = 0
  const conta = {
    bts, payouts, cobrancas,
    cobrar(dia: number, horas: number, centavos: number, disponivelEm?: number) {
      const n = ++seq
      const created = D(dia) + Math.round(horas * 3600)
      const fee = Math.round(centavos * 0.029) + 30
      const avail = disponivelEm ?? D(dia + 2)
      bts.push({
        id: `txn_ch_${n}`, type: 'charge', amount: centavos, fee, net: centavos - fee, created,
        available_on: avail, description: `Cobrança ${n}`,
        source: { id: `ch_${n}`, object: 'charge', payment_intent: `pi_${n}` },
      })
      cobrancas.push({ n, bruto: centavos, disponivelEm: avail })
      return n
    },
    reembolsar(dia: number, horas: number, centavos: number, deQual: number) {
      const k = ++seq
      const created = D(dia) + Math.round(horas * 3600)
      bts.push({
        id: `txn_re_${k}`, type: 'refund', amount: -centavos, fee: 0, net: -centavos, created, available_on: created,
        description: `Reembolso ${k}`, source: { id: `re_${k}`, object: 'refund', charge: `ch_${deQual}`, payment_intent: `pi_${deQual}` },
      })
    },
    disponivel(t: number) {
      return bts.filter(bt => bt.available_on <= t).reduce((s, bt) => s + bt.net, 0)
    },
    repassar(dia: number, horas: number, o: { valor?: number; metodo?: string; automatico?: boolean; semCampo?: boolean } = {}) {
      const t = D(dia) + Math.round(horas * 3600)
      const anteriorT = Math.max(-Infinity, ...payouts.filter(p => p.status !== 'failed').map(p => p.created))
      const A = o.valor ?? conta.disponivel(t)
      const id = `po_${++seq}`
      const btId = `txn_${id}`
      bts.push({ id: btId, type: 'payout', amount: -A, fee: 0, net: -A, created: t, available_on: t,
                 description: 'STRIPE PAYOUT', source: { id, object: 'payout' }, __payout: o.automatico ? id : undefined })
      const po: any = {
        id, amount: A, created: t, arrival_date: D(dia + 2), method: o.metodo || 'standard', status: 'paid',
        balance_transaction: btId, reconciliation_status: o.automatico ? 'completed' : 'not_applicable',
        description: 'STRIPE PAYOUT',
      }
      if (!o.semCampo) po.automatic = !!o.automatico
      else po.__manualDeVerdade = true
      if (o.automatico) {
        for (const bt of bts) if (!bt.__payout && bt.type !== 'payout' && bt.available_on > anteriorT && bt.available_on <= t) bt.__payout = id
      }
      payouts.push(po)
      return po
    },
    falhar(po: any, dia: number, horas: number) {
      const t = D(dia) + Math.round(horas * 3600)
      po.status = 'failed'
      bts.push({ id: `txn_pf_${po.id}`, type: 'payout_failure', amount: po.amount, fee: 0, net: po.amount, created: t,
                 available_on: t, description: 'Payout failure', source: { id: po.id, object: 'payout' } })
    },
  }
  return conta
}

/** O Stripe de mentira em cima do livro: lista em ordem decrescente de criação, pagina, recusa o manual. */
function stripeDaConta(conta: ReturnType<typeof contaSimulada>, o: { tetoSemFim?: boolean; lista?: (bt: any) => boolean } = {}) {
  const pedidos = { payouts: [] as any[], bts: [] as any[] }
  const casa = (v: number, r: any) => r == null || typeof r !== 'object' ||
    ((r.gte == null || v >= r.gte) && (r.gt == null || v > r.gt) && (r.lte == null || v <= r.lte) && (r.lt == null || v < r.lt))
  const pagina = (xs: any[], p: any) => {
    let l = [...xs].sort((a, b) => b.created - a.created || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0))
    if (p.starting_after) { const i = l.findIndex(x => x.id === p.starting_after); l = i >= 0 ? l.slice(i + 1) : [] }
    const lim = Math.min(p.limit || 10, 100)
    return { data: l.slice(0, lim), has_more: l.length > lim }
  }
  let volta = 0
  return {
    pedidos,
    payouts: {
      list: async (p: any) => {
        pedidos.payouts.push(p)
        return pagina(conta.payouts.filter(x => casa(x.created, p.created) && casa(x.arrival_date, p.arrival_date)), p)
      },
    },
    balanceTransactions: {
      list: async (p: any) => {
        pedidos.bts.push(p)
        if (o.tetoSemFim) {
          volta++
          return { data: Array.from({ length: 100 }, (_, k) => ({ id: `txn_x_${volta}_${k}`, type: 'charge', amount: 100, fee: 0, created: D(0), available_on: D(1) })), has_more: true }
        }
        if (p.payout) {
          const po = conta.payouts.find(x => x.id === p.payout)
          if (!po) throw { type: 'StripeInvalidRequestError', message: `No such payout: ${p.payout}` }
          if (po.automatic === false || po.__manualDeVerdade) throw RECUSA_MANUAL
          return pagina(conta.bts.filter(bt => bt.__payout === p.payout && (!o.lista || o.lista(bt))), p)
        }
        return pagina(conta.bts.filter(bt => casa(bt.created, p.created)), p)
      },
    },
  }
}

/** O trânsito e as chaves dos recebimentos, como a rota os lê do banco. */
function recebimentosDa(conta: ReturnType<typeof contaSimulada>, o: { semRecebimento?: number[]; soPeloIntent?: number[] } = {}) {
  const transito: any[] = [], recebimentos: any[] = []
  for (const c of conta.cobrancas) {
    if (o.semRecebimento?.includes(c.n)) continue
    transito.push({ id: `tx_${c.n}`, amount: c.bruto / 100, payment_id: `pay_${c.n}` })
    recebimentos.push(o.soPeloIntent?.includes(c.n)
      ? { id: `pay_${c.n}`, stripe_object: `pi_${c.n}`, reference: `pi_${c.n}` }
      : { id: `pay_${c.n}`, stripe_object: `cs_${c.n}`, reference: `pi_${c.n}` })
  }
  // Um Zelle em trânsito, sem chave do Stripe: nunca entra num repasse.
  transito.push({ id: 'tx_zelle', amount: 100, payment_id: 'pay_zelle' })
  recebimentos.push({ id: 'pay_zelle', stripe_object: null, reference: null })
  return { transito, recebimentos }
}
const esperado = (conta: ReturnType<typeof contaSimulada>, desde: number | null, ate: number) =>
  conta.cobrancas.filter(c => (desde === null || c.disponivelEm > desde) && c.disponivelEm <= ate).map(c => `tx_${c.n}`).sort()
const ordenado = (xs: string[]) => [...xs].sort()

// ── A regra pura ─────────────────────────────────────────────────────────
{
  const lanc = [
    { id: 't1', type: 'charge', amount: 10000, fee: 320, source: { id: 'ch_1', payment_intent: 'pi_1' } },
    { id: 't2', type: 'payment', amount: 5050, fee: 176, source: { id: 'py_2', payment_intent: 'pi_2' } },
    { id: 't3', type: 'refund', amount: -2000, fee: 0, source: { id: 're_3', charge: 'ch_1', payment_intent: 'pi_1' } },
    { id: 't4', type: 'stripe_fee', amount: -199, fee: 0, source: null },
    { id: 't5', type: 'adjustment', amount: -1500, fee: 1500, source: 'du_5' },
  ]
  const d = detalheDosLancamentos(lanc)
  eq('bruto: só cobranças', d.bruto, 150.5)
  eq('reembolso à parte (negativo)', d.reembolsos, -20)
  eq('outros: o que não é cobrança nem reembolso', d.outros, -16.99)
  eq('taxa: a de todos os lançamentos', d.taxa, 19.96)
  eq('líquido = soma de amount − fee, ao centavo', d.liquido, (10000 + 5050 - 2000 - 199 - 1500 - (320 + 176 + 1500)) / 100)
  eq('as chaves são agrupadas POR COBRANÇA', d.cobrancas, [['ch_1', 'pi_1'], ['py_2', 'pi_2']])
  eq('o reembolso não vira cobrança', d.cobrancas.length, 2)
  eq('a lista plana segue existindo', d.chaves, ['ch_1', 'pi_1', 'py_2', 'pi_2'])
  eq('completo por padrão', d.completo, true)
  eq('lista vazia: tudo zero', detalheDosLancamentos([]).liquido, 0)
  // Centavo: 0,1 + 0,2 em ponto flutuante não é 0,3; em centavos é.
  const quebrado = detalheDosLancamentos([{ type: 'charge', amount: 10, fee: 0 }, { type: 'charge', amount: 20, fee: 0 }])
  eq('soma em centavos (0,10 + 0,20 = 0,30 exato)', quebrado.liquido, 0.3)
}
{
  const repasse = { id: 'po_9', lancamento: 'txn_po_9' }
  eq('o lançamento do repasse, pelo id', ehDoRepasse({ id: 'txn_po_9', type: 'payout' }, repasse), true)
  eq('ou pela origem expandida', ehDoRepasse({ id: 'txn_x', type: 'payout', source: { id: 'po_9' } }, { id: 'po_9', lancamento: null }), true)
  eq('ou pela origem em texto', ehDoRepasse({ id: 'txn_x', type: 'payout', source: 'po_9' }, { id: 'po_9', lancamento: null }), true)
  eq('outro repasse não é este', ehDoRepasse({ id: 'txn_y', type: 'payout', source: { id: 'po_8' } }, repasse), false)
  eq('a volta de um repasse que falhou não é o repasse', ehDoRepasse({ id: 'txn_pf', type: 'payout_failure', source: { id: 'po_9' } }, { id: 'po_9', lancamento: null }), false)
}
{
  const l = [
    { id: 'a', available_on: 100 }, { id: 'b', available_on: 101 }, { id: 'c', available_on: 200 },
    { id: 'd', available_on: 201 }, { id: 'e' }, { id: 'f', available_on: 150, __fora: true },
  ]
  const ids = (xs: any[]) => xs.map(x => x.id)
  eq('janela: depois do anterior, até este (inclusive)', ids(naJanelaDoDisponivel(l, 100, 200, x => !!x.__fora)), ['b', 'c'])
  eq('sem anterior: tudo até este', ids(naJanelaDoDisponivel(l, null, 200, () => false)), ['a', 'b', 'c', 'f'])
  eq('lançamento sem data de liberação não entra', ids(naJanelaDoDisponivel(l, null, 999, () => false)).includes('e'), false)
}
{
  eq('a recusa do Stripe é reconhecida', ehRecusaDeRepasseManual(RECUSA_MANUAL), true)
  eq('outra recusa não', ehRecusaDeRepasseManual({ type: 'StripeInvalidRequestError', message: 'No such payout: po_1' }), false)
  eq('outro tipo de erro não', ehRecusaDeRepasseManual({ type: 'StripeAuthenticationError', message: 'automatic manual' }), false)
}
{
  const r = paraRepasse({ id: 'po_1', amount: 286966, created: D(10), arrival_date: D(12), status: 'paid', automatic: false,
                          method: 'standard', balance_transaction: 'txn_po_1', reconciliation_status: 'not_applicable' })
  eq('o repasse traz se é automático', r.automatico, false)
  eq('o método', r.metodo, 'standard')
  eq('quando saiu do saldo', r.criadoEm, D(10))
  eq('o lançamento dele', r.lancamento, 'txn_po_1')
  eq('a apuração', r.apuracao, 'not_applicable')
  eq('valor em dólar', r.valor, 2869.66)
  eq('sem o campo automatic: segue como automático (e a recusa cai no manual)', paraRepasse({ id: 'po_2', amount: 1, created: 1 }).automatico, true)
  eq('lançamento expandido vira o id', paraRepasse({ id: 'po_3', amount: 1, created: 1, balance_transaction: { id: 'txn_3' } }).lancamento, 'txn_3')
}

// ── Repasse manual que leva TODO o saldo: a lista se reconstrói ───────────
{
  const c = contaSimulada()
  c.cobrar(0, 14, 50000); c.cobrar(1, 9, 25075); c.cobrar(1, 16, 120000)
  const p1 = c.repassar(4, 15)                       // leva as três
  c.cobrar(4, 18, 30000); c.cobrar(5, 10, 240000); c.cobrar(6, 11, 50875)
  const p2 = c.repassar(9, 13)                       // leva as três seguintes
  c.cobrar(9, 20, 9999)                              // fica para o próximo
  const st = stripeDaConta(c)
  const { transito, recebimentos } = recebimentosDa(c, { soPeloIntent: [2, 5] })

  const r1 = await explicarRepasse(st as any, paraRepasse(p1), { deposito: p1.amount / 100, transito, recebimentos })
  eq('o primeiro repasse (sem anterior) fecha', r1.ok, true)
  if (r1.ok) {
    eq('e marca as cobranças dele', ordenado(r1.resposta.selecionar), esperado(c, null, p1.created))
    eq('é manual', r1.resposta.repasse.manual, true)
    eq('sem anterior a nota não cita data', /repasse anterior/.test(r1.resposta.nota || ''), false)
  }

  const r2 = await explicarRepasse(st as any, paraRepasse(p2), { deposito: p2.amount / 100, transito, recebimentos })
  eq('o segundo repasse fecha', r2.ok, true)
  if (r2.ok) {
    eq('marca SÓ as cobranças liberadas depois do primeiro', ordenado(r2.resposta.selecionar), esperado(c, p1.created, p2.created))
    eq('três cobranças', r2.resposta.detalhe.cobrancas, 3)
    eq('o Zelle em trânsito nunca entra', r2.resposta.selecionar.includes('tx_zelle'), false)
    eq('nenhuma cobrança "sem recebimento" (casadas pela sessão e pelo intent)', r2.resposta.semRecebimento, 0)
    eq('a conferência é a taxa', r2.resposta.conferencia.situacao, 'taxa')
    eq('e a taxa é a do Stripe, ao centavo', Math.round(r2.resposta.conferencia.diferenca * 100), 870 + 30 + 6960 + 30 + 1475 + 30)
    eq('pode conciliar', r2.resposta.conferencia.podeConciliar, true)
    eq('a nota diz que a lista foi montada (e de quando)', /Repasse manual[\s\S]*repasse anterior \(11\/06\/2026\)[\s\S]*fecha ao centavo/.test(r2.resposta.nota || ''), true)
    eq('sem reembolso, sem aviso', r2.resposta.aviso, null)
  }
  eq('o manual NUNCA pede a lista por repasse (é o que o Stripe recusa)', st.pedidos.bts.every(p => p.payout === undefined), true)
  const pedido = st.pedidos.bts[st.pedidos.bts.length - 1]
  eq(`a busca volta ${ANTECEDENCIA_DIAS} dias antes do repasse anterior`, pedido.created.gte, p1.created - ANTECEDENCIA_DIAS * 86400)
  eq('e vai até a saída do repasse', pedido.created.lte, p2.created)
  eq('pede a origem expandida (para as chaves)', pedido.expand, ['data.source'])
  eq('o repasse anterior se procura antes deste', st.pedidos.payouts[st.pedidos.payouts.length - 1].created, { lt: p2.created })
}

// Cobrança no repasse sem recebimento lançado: conta UMA vez (não duas).
{
  const c = contaSimulada()
  c.cobrar(0, 10, 10000); c.cobrar(0, 11, 20000); c.cobrar(0, 12, 30000)
  const p = c.repassar(3, 12)
  const st = stripeDaConta(c)
  const { transito, recebimentos } = recebimentosDa(c, { semRecebimento: [2] })
  const r = await explicarRepasse(st as any, paraRepasse(p), { deposito: p.amount / 100, transito, recebimentos })
  eq('fecha mesmo com a cobrança sem recebimento', r.ok, true)
  if (r.ok) {
    eq('a cobrança sem recebimento conta UMA vez', r.resposta.semRecebimento, 1)
    eq('as outras duas vêm marcadas', ordenado(r.resposta.selecionar), ['tx_1', 'tx_3'])
    eq('e a conferência acusa o que falta (não vira taxa)', r.resposta.conferencia.situacao, 'falta_recebimento')
  }
}

// O mesmo recebimento duas vezes na entrada (não acontece com o id único do
// banco — aconteceu no teste de ponta a ponta, com o semeador rodado duas
// vezes): a seleção sai UMA vez, e a soma não dobra.
{
  const c = contaSimulada()
  c.cobrar(0, 10, 10000); c.cobrar(0, 11, 20000)
  const p = c.repassar(3, 12)
  const st = stripeDaConta(c)
  const { transito, recebimentos } = recebimentosDa(c)
  const r = await explicarRepasse(st as any, paraRepasse(p), { deposito: p.amount / 100, transito, recebimentos: [...recebimentos, ...recebimentos] })
  eq('recebimento repetido: marcado uma vez', r.ok && ordenado(r.resposta.selecionar), ['tx_1', 'tx_2'])
  eq('e a soma não dobra', r.ok && r.resposta.conferencia.soma, 300)
}

// Reembolso dentro do repasse: entra na conta e AVISA.
{
  const c = contaSimulada()
  c.cobrar(0, 10, 80000); const n = c.cobrar(0, 11, 40000)
  c.repassar(3, 12)
  const n3 = c.cobrar(3, 15, 60000); c.reembolsar(4, 9, 15000, n)
  const p2 = c.repassar(6, 12)
  const st = stripeDaConta(c)
  const { transito, recebimentos } = recebimentosDa(c)
  const r = await explicarRepasse(st as any, paraRepasse(p2), { deposito: p2.amount / 100, transito, recebimentos })
  eq('com reembolso, fecha', r.ok, true)
  if (r.ok) {
    eq('reembolso no detalhe', r.resposta.detalhe.reembolsos, -150)
    eq('e o aviso de que devolução não é taxa', /reembolso a cliente/.test(r.resposta.aviso || ''), true)
    eq('o reembolso não marca a cobrança reembolsada', r.resposta.selecionar, [`tx_${n3}`])
  }
}

// O repasse anterior que FALHOU não é fronteira: o dinheiro voltou ao saldo.
{
  const c = contaSimulada()
  c.cobrar(0, 10, 50000)
  const p1 = c.repassar(3, 12)
  c.cobrar(3, 14, 70000)
  const pf = c.repassar(6, 12)
  c.falhar(pf, 8, 9)
  c.cobrar(7, 10, 20000)
  const p3 = c.repassar(10, 12)
  const st = stripeDaConta(c)
  const { transito, recebimentos } = recebimentosDa(c)
  const r = await explicarRepasse(st as any, paraRepasse(p3), { deposito: p3.amount / 100, transito, recebimentos })
  eq('depois de um repasse que falhou, o seguinte fecha', r.ok, true)
  if (r.ok) eq('e leva o que o falhado devolveu', ordenado(r.resposta.selecionar), esperado(c, p1.created, p3.created))
}

// Repasse manual de PARTE do saldo: não fecha, diz por quê, não marca nada.
{
  const c = contaSimulada()
  c.cobrar(0, 10, 100000); c.cobrar(1, 10, 50000)
  const p1 = c.repassar(4, 12, { valor: 90000 })     // deixa saldo
  c.cobrar(4, 15, 30000)
  const p2 = c.repassar(8, 12)                       // leva o resto de antes + o novo
  const st = stripeDaConta(c)
  const { transito, recebimentos } = recebimentosDa(c)
  const r1 = await explicarRepasse(st as any, paraRepasse(p1), { deposito: p1.amount / 100, transito, recebimentos })
  eq('repasse de parte do saldo não fecha', r1.ok, false)
  if (r1.ok === false) {
    eq('motivo: não fecha', r1.motivo, 'nao_fecha')
    eq('a mensagem diz que é manual', /repasse manual/.test(r1.mensagem), true)
    eq('diz quanto ficou disponível e quanto foi o repasse', /soma \$1,455\.90; o repasse foi de \$900\.00/.test(r1.mensagem), true)
    eq('e aponta o repasse automático', /automático/.test(r1.mensagem), true)
    // Num repasse de PARTE do saldo, "marque o que ele cobre; a diferença vira
    // taxa" lançaria como taxa o dinheiro que ficou no Stripe.
    eq('só se marca a cobrança que veio INTEIRA', /só as cobranças que você sabe que vieram INTEIRAS/.test(r1.mensagem), true)
    eq('a diferença tem de ser só a taxa', /tem de ser só a taxa do Stripe/.test(r1.mensagem), true)
    eq('e a frase antiga não volta', /que ele cobre; a diferença para o banco vira taxa/.test(r1.mensagem), false)
  }
  const r2 = await explicarRepasse(st as any, paraRepasse(p2), { deposito: p2.amount / 100, transito, recebimentos })
  eq('o seguinte (com o saldo de antes) também não fecha', r2.ok, false)
  if (r2.ok === false) eq('e cita a data do anterior', /repasse anterior \(11\/06\/2026\)/.test(r2.mensagem), true)
}

// Instantâneo: não tenta (pode levar dinheiro ainda não liberado).
{
  const c = contaSimulada()
  c.cobrar(0, 10, 100000)
  const p = c.repassar(1, 12, { metodo: 'instant', valor: 50000 })
  const st = stripeDaConta(c)
  const { transito, recebimentos } = recebimentosDa(c)
  const r = await explicarRepasse(st as any, paraRepasse(p), { deposito: 500, transito, recebimentos })
  eq('instantâneo não se reconstrói', r.ok === false && r.motivo, 'instantaneo')
  eq('e diz por quê', r.ok === false && /instantâneo/.test(r.mensagem), true)
  eq('e também só manda marcar o que veio inteiro', r.ok === false && /vieram INTEIRAS/.test(r.mensagem), true)
  eq('sem pedir lançamentos ao Stripe', st.pedidos.bts.length, 0)
}

// Repasse automático: a lista do Stripe, conferida contra o valor.
{
  const c = contaSimulada()
  c.cobrar(0, 10, 45000); c.cobrar(0, 15, 12500)
  c.repassar(3, 6, { automatico: true })
  c.cobrar(3, 9, 99900); c.cobrar(3, 20, 15000)
  const p2 = c.repassar(6, 6, { automatico: true })
  const st = stripeDaConta(c)
  const { transito, recebimentos } = recebimentosDa(c)
  const r = await explicarRepasse(st as any, paraRepasse(p2), { deposito: p2.amount / 100, transito, recebimentos })
  eq('automático: fecha pela lista do Stripe', r.ok, true)
  if (r.ok) {
    eq('marca as do repasse', ordenado(r.resposta.selecionar), ['tx_4', 'tx_5'])
    eq('não é manual (sem nota)', [r.resposta.repasse.manual, r.resposta.nota], [false, null])
  }
  eq('pediu a lista por repasse', st.pedidos.bts[0].payout, p2.id)
  eq('uma página só', st.pedidos.bts.length, 1)
}
// Automático ainda em apuração, com a lista pela metade: não marca.
{
  const c = contaSimulada()
  c.cobrar(0, 10, 45000); c.cobrar(0, 15, 12500)
  const p = c.repassar(3, 6, { automatico: true })
  p.reconciliation_status = 'in_progress'
  const st = stripeDaConta(c, { lista: bt => bt.id !== 'txn_ch_2' })
  const { transito, recebimentos } = recebimentosDa(c)
  const r = await explicarRepasse(st as any, paraRepasse(p), { deposito: p.amount / 100, transito, recebimentos })
  eq('lista que não fecha não é proposta', r.ok === false && r.motivo, 'nao_fecha')
  eq('e diz que o Stripe ainda está apurando', r.ok === false && /ainda está apurando/.test(r.mensagem), true)
}
// O campo automatic AUSENTE e o Stripe recusando: cai no manual.
{
  const c = contaSimulada()
  c.cobrar(0, 10, 45000); c.cobrar(0, 15, 12500)
  const p = c.repassar(3, 6, { semCampo: true })
  const st = stripeDaConta(c)
  const { transito, recebimentos } = recebimentosDa(c)
  const r = await explicarRepasse(st as any, paraRepasse(p), { deposito: p.amount / 100, transito, recebimentos })
  eq('a recusa do Stripe vira a reconstrução, não o erro cru', r.ok, true)
  if (r.ok) eq('e marca as duas', ordenado(r.resposta.selecionar), ['tx_1', 'tx_2'])
  eq('tentou a lista, levou a recusa, refez pela janela', [st.pedidos.bts[0].payout, st.pedidos.bts[1].payout], [p.id, undefined])
}
// Outro erro do Stripe NÃO vira "não fecha": sobe (a rota responde 502).
{
  const c = contaSimulada()
  c.cobrar(0, 10, 45000)
  const p = c.repassar(3, 6, { automatico: true })
  const st: any = stripeDaConta(c)
  st.balanceTransactions.list = async () => { throw { type: 'StripeAuthenticationError', message: 'Invalid API Key provided' } }
  let lancou = false
  try { await explicarRepasse(st, paraRepasse(p), { deposito: 1, transito: [], recebimentos: [] }) } catch { lancou = true }
  eq('chave errada: lança', lancou, true)
}

// Paginação: o cursor é o ÚLTIMO da página, seja qual for o tipo.
{
  const c = contaSimulada()
  for (let k = 0; k < 150; k++) c.cobrar(0, k / 10, 1000 + k)
  const p = c.repassar(3, 6, { automatico: true })
  // O lançamento do repasse cai no FIM da primeira página (o 100º, em ordem decrescente).
  const btDoRepasse = c.bts.find(bt => bt.id === p.balance_transaction)
  const porCriacao = c.bts.filter(bt => bt.__payout === p.id && bt !== btDoRepasse).sort((a, b) => b.created - a.created)
  btDoRepasse.created = porCriacao[98].created - 1
  const st = stripeDaConta(c)
  const d = await detalharRepasse(st as any, paraRepasse(p))
  eq('o segundo pedido continua do último da página (o do repasse)', st.pedidos.bts[1].starting_after, btDoRepasse.id)
  eq('150 cobranças, nenhuma repetida', d.cobrancas.length, 150)
  eq('e fecha com o repasse', Math.round(d.liquido * 100), p.amount)
  eq('completo', d.completo, true)
}
// Teto: um Stripe que nunca diz "acabou" não prende a rota — e não finge lista.
{
  const c = contaSimulada()
  c.cobrar(0, 10, 45000)
  c.repassar(2, 6)
  const p = c.repassar(5, 6, { valor: 1 })
  const st = stripeDaConta(c, { tetoSemFim: true })
  const m = await detalharRepasseManual(st as any, paraRepasse(p))
  eq('para no teto', st.pedidos.bts.length, TETO_DE_PAGINAS_DO_MANUAL)
  eq('e diz que não leu tudo', m.motivo, 'incompleto')
  const r = await explicarRepasse(stripeDaConta(c, { tetoSemFim: true }) as any, paraRepasse(p), { deposito: 0.01, transito: [], recebimentos: [] })
  eq('a resposta é a recusa explicada', r.ok === false && r.motivo, 'incompleto')
}
// Os 20 repasses anteriores falharam e há mais: não há fronteira certa.
{
  const c = contaSimulada()
  for (let k = 0; k < 21; k++) { const x = c.repassar(1, k / 2, { valor: 100 }); c.falhar(x, 1, k / 2 + 0.1) }
  const p = c.repassar(5, 6, { valor: 100 })
  const st = stripeDaConta(c)
  const m = await detalharRepasseManual(st as any, paraRepasse(p))
  eq('sem fronteira certa: não reconstrói', m.motivo, 'incompleto')
  eq('e nem pede lançamentos', st.pedidos.bts.length, 0)
}
// Lançamento que nasceu ANTES da busca e só liberou depois: falta — e por
// isso a conta NÃO fecha (não marca a lista errada).
{
  const c = contaSimulada()
  c.cobrar(0, 10, 50000)
  const p1 = c.repassar(3, 12)
  c.cobrar(3 - ANTECEDENCIA_DIAS - 5, 10, 70000, D(5))   // retida 65 dias
  c.cobrar(4, 10, 20000)
  const p2 = c.repassar(8, 12)
  const st = stripeDaConta(c)
  const { transito, recebimentos } = recebimentosDa(c)
  const r = await explicarRepasse(st as any, paraRepasse(p2), { deposito: p2.amount / 100, transito, recebimentos })
  eq('lançamento fora da busca: não fecha (em vez de marcar errado)', r.ok === false && r.motivo, 'nao_fecha')
  eq('(o repasse anterior era o p1)', p1.status, 'paid')
}

// ── Varredura: 300 contas de mentira, repasses que levam todo o saldo ──────
// Todo repasse tem de fechar e marcar EXATAMENTE as cobranças liberadas
// entre ele e o anterior.
function sorteio(semente: number) {
  let a = semente >>> 0
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}
{
  let repasses = 0, fecharam = 0, certos = 0
  for (let s = 1; s <= 300; s++) {
    const rnd = sorteio(s)
    const c = contaSimulada()
    const feitos: any[] = []
    let proximo = 2 + Math.floor(rnd() * 6)
    for (let dia = 0; dia < 40; dia++) {
      const qtd = Math.floor(rnd() * 4)
      for (let k = 0; k < qtd; k++) c.cobrar(dia, 8 + rnd() * 12, 500 + Math.floor(rnd() * 300000))
      if (c.cobrancas.length && rnd() < 0.05) {
        const alvo = c.cobrancas[Math.floor(rnd() * c.cobrancas.length)]
        c.reembolsar(dia, 21, Math.max(1, Math.floor(alvo.bruto * rnd() * 0.5)), alvo.n)
      }
      if (dia === proximo) {
        const t = D(dia) + 15 * 3600
        if (c.disponivel(t) > 0) feitos.push(c.repassar(dia, 15))
        proximo = dia + 3 + Math.floor(rnd() * 7)
      }
    }
    const st = stripeDaConta(c)
    const { transito, recebimentos } = recebimentosDa(c)
    let anterior: number | null = null
    for (const p of feitos) {
      repasses++
      const r = await explicarRepasse(st as any, paraRepasse(p), { deposito: p.amount / 100, transito, recebimentos })
      if (r.ok) {
        fecharam++
        if (JSON.stringify(ordenado(r.resposta.selecionar)) === JSON.stringify(esperado(c, anterior, p.created))) certos++
      }
      anterior = p.created
    }
  }
  eq('varredura: todo repasse de saldo inteiro fecha', fecharam, repasses)
  eq('e marca exatamente as cobranças dele', certos, repasses)
  eq('(a varredura passou por centenas de repasses)', repasses > 1000, true)
}
// ── Varredura: repasses de PARTE do saldo ─────────────────────────────────
// Fechar é a identidade do saldo: a sobra depois do anterior é a sobra depois
// deste. Fora dela, o sistema diz "não fecha" — nunca marca outra lista.
{
  let repasses = 0, identidade = 0, naoFecharam = 0, certos = 0, fecharam = 0
  for (let s = 1; s <= 300; s++) {
    const rnd = sorteio(1000 + s)
    const c = contaSimulada()
    const feitos: { p: any; sobraAntes: number; sobraDepois: number }[] = []
    let sobra = 0
    let proximo = 2 + Math.floor(rnd() * 6)
    for (let dia = 0; dia < 40; dia++) {
      const qtd = Math.floor(rnd() * 4)
      for (let k = 0; k < qtd; k++) c.cobrar(dia, 8 + rnd() * 12, 500 + Math.floor(rnd() * 300000))
      if (dia === proximo) {
        const t = D(dia) + 15 * 3600
        const disp = c.disponivel(t)
        if (disp > 0) {
          const valor = rnd() < 0.5 ? disp : Math.max(1, Math.floor(disp * (0.3 + rnd() * 0.7)))
          const p = c.repassar(dia, 15, { valor })
          feitos.push({ p, sobraAntes: sobra, sobraDepois: disp - valor })
          sobra = disp - valor
        }
        proximo = dia + 3 + Math.floor(rnd() * 7)
      }
    }
    const st = stripeDaConta(c)
    const { transito, recebimentos } = recebimentosDa(c)
    let anterior: number | null = null
    for (const { p, sobraAntes, sobraDepois } of feitos) {
      repasses++
      const r = await explicarRepasse(st as any, paraRepasse(p), { deposito: p.amount / 100, transito, recebimentos })
      if (r.ok === (sobraAntes === sobraDepois)) identidade++
      if (!r.ok) naoFecharam++
      else {
        fecharam++
        if (JSON.stringify(ordenado(r.resposta.selecionar)) === JSON.stringify(esperado(c, anterior, p.created))) certos++
      }
      anterior = p.created
    }
  }
  eq('varredura parcial: fecha SE E SÓ SE a sobra antes é a sobra depois', identidade, repasses)
  eq('e quando fecha, a lista é a da janela', certos, fecharam)
  eq('(houve dos dois casos)', naoFecharam > 100 && fecharam > 100, true)
}

console.log(`stripe-repasse: ${passou} passaram, ${falhou} falharam`)
if (falhou) process.exit(1)
