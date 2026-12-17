// testes/alertas-de-cobranca.mts — quando um alerta de cobrança deixa de valer
//
// O caso real (12/2026): quatro avisos "Débito de $374.68 … FALHOU (parcela
// 2/3)", um por tentativa do Stripe, continuavam na central depois de o
// cliente pagar — nada no sistema marcava alerta como resolvido.

import {
  decidirAlertas, porqueNaoVale, assuntoDoAlerta, podeResolverAlertas, diaDoAlerta,
  estadoVazio, TIPOS_QUE_SE_SUBSTITUEM, TIPOS_INFORMATIVOS, MOTIVO_SUBSTITUIDO,
  DIAS_DO_INFORMATIVO, type AlertaLido, type EstadoDasCobrancas,
} from '../lib/alertas-de-cobranca.ts'

let passou = 0, falhou = 0
const eq = (n: string, a: any, b: any) => {
  JSON.stringify(a) === JSON.stringify(b) ? passou++
    : (falhou++, console.log('FALHOU:', n, '\n  obtido:', JSON.stringify(a), '\n  esperado:', JSON.stringify(b)))
}

const AGORA = new Date('2026-12-16T15:00:00Z')
let seq = 0
const alerta = (p: Partial<AlertaLido>): AlertaLido => ({
  id: `a${++seq}`, plan_id: 'p1', client_id: 'c1', type: 'payment_failed',
  message: 'm', created_at: '2026-12-10T12:00:00Z', stripe_invoice: null, ...p,
})
const estado = (f: (e: EstadoDasCobrancas) => void): EstadoDasCobrancas => { const e = estadoVazio(); f(e); return e }
const parcelado = (status: string, invoice_id: string | null = 'f1') => ({ kind: 'installment', status, invoice_id })
const mensal = (status: string) => ({ kind: 'bookkeeping', status, invoice_id: null })

// ── O caso real ─────────────────────────────────────────────────────────
{
  // Avisos antigos (sem a cobrança), tentativas 5 a 8 da parcela 2/3.
  const quatro = [8, 7, 6, 5].map((t, i) => alerta({
    id: `t${t}`, created_at: `2026-12-${String(10 - i).padStart(2, '0')}T14:00:00Z`,
    message: `Débito de $374.68 FALHOU (parcela 2/3). Tentativas feitas: ${t}.`,
  }))
  // O cliente pagou: nenhuma parcela da fatura está com falha.
  const pago = estado(e => { e.planos.set('p1', parcelado('active')) })
  const d1 = decidirAlertas(quatro, pago, AGORA)
  eq('caso real pago: nenhum fica', d1.abertos.length, 0)
  eq('caso real pago: os quatro saem pelo estado', d1.resolver.map(r => r.motivo),
    Array(4).fill('nenhuma parcela está com falha'))

  // Ainda sem pagar: um aviso só, o da tentativa 8.
  const devendo = estado(e => { e.planos.set('p1', parcelado('payment_failed')); e.faturasComFalha.add('f1') })
  const d2 = decidirAlertas(quatro, devendo, AGORA)
  eq('caso real devendo: fica o mais novo', d2.abertos.map(a => a.id), ['t8'])
  eq('caso real devendo: os outros três são substituídos', d2.resolver.map(r => [r.id, r.motivo]),
    [['t7', MOTIVO_SUBSTITUIDO], ['t6', MOTIVO_SUBSTITUIDO], ['t5', MOTIVO_SUBSTITUIDO]])

  // A ordem em que vêm do banco não decide qual fica: o instante decide.
  const d3 = decidirAlertas([...quatro].reverse(), devendo, AGORA)
  eq('ordem de leitura não muda quem fica', d3.abertos.map(a => a.id), ['t8'])
}

// ── Débito que falhou, com a cobrança do Stripe ─────────────────────────
{
  const comRef = (status: string) => estado(e => { e.planos.set('p1', parcelado('payment_failed')); e.parcelaDaCobranca.set('in_1', status) })
  const a = alerta({ stripe_invoice: 'in_1' })
  eq('parcela em falha: vale', porqueNaoVale(a, comRef('failed'), AGORA), null)
  eq('parcela paga: sai', porqueNaoVale(a, comRef('paid'), AGORA), 'a parcela foi paga')
  eq('parcela cancelada: sai', porqueNaoVale(a, comRef('canceled'), AGORA), 'a parcela foi cancelada')
  eq('parcela reaberta por estorno: sai', porqueNaoVale(a, comRef('scheduled'), AGORA), 'a parcela não está mais com falha')
  // A PARCELA desta cobrança decide, não o plano: outra parcela em falha não segura este aviso.
  eq('parcela paga com outra em falha: sai', porqueNaoVale(a, estado(e => {
    e.planos.set('p1', parcelado('payment_failed')); e.parcelaDaCobranca.set('in_1', 'paid'); e.faturasComFalha.add('f1')
  }), AGORA), 'a parcela foi paga')
  // E o plano já ativo não derruba a parcela que segue em falha (a 3ª passou, a 2ª não).
  eq('parcela em falha com o plano ativo: vale', porqueNaoVale(a, estado(e => {
    e.planos.set('p1', parcelado('active')); e.parcelaDaCobranca.set('in_1', 'failed')
  }), AGORA), null)

  const mesRef = (fatura: string, plano = 'payment_failed') => estado(e => { e.planos.set('p1', mensal(plano)); e.faturaDaCobranca.set('in_1', fatura) })
  eq('fatura do mês paga: sai', porqueNaoVale(a, mesRef('paid'), AGORA), 'a fatura foi paga')
  eq('fatura do mês cancelada: sai', porqueNaoVale(a, mesRef('void'), AGORA), 'a fatura foi cancelada')
  for (const s of ['sent', 'partial', 'overdue'])
    eq(`fatura do mês ${s}: vale`, porqueNaoVale(a, mesRef(s), AGORA), null)
  // Mês seguinte pago e plano ativo: ESTE mês continua sem pagar.
  eq('fatura aberta com o plano já ativo: vale', porqueNaoVale(a, mesRef('overdue', 'active'), AGORA), null)
  eq('fatura aberta com o contrato encerrado: sai', porqueNaoVale(a, mesRef('overdue', 'cancelled'), AGORA), 'o contrato foi encerrado')

  // Cobrança que não se acha: cai na regra do plano.
  eq('cobrança não achada, parcela em falha: vale', porqueNaoVale(a, estado(e => {
    e.planos.set('p1', parcelado('active')); e.faturasComFalha.add('f1')
  }), AGORA), null)
  eq('cobrança não achada, nada em falha: sai', porqueNaoVale(a, estado(e => { e.planos.set('p1', parcelado('active')) }), AGORA),
    'nenhuma parcela está com falha')
  eq('cobrança e plano não achados: vale', porqueNaoVale(a, estadoVazio(), AGORA), null)
}

// ── Débito que falhou, aviso antigo (sem a cobrança): pelo plano ────────
{
  const a = alerta({})
  eq('plano não achado: vale', porqueNaoVale(a, estadoVazio(), AGORA), null)
  eq('sem plano: vale', porqueNaoVale(alerta({ plan_id: null }), estadoVazio(), AGORA), null)
  for (const s of ['cancelled', 'completed'])
    eq(`plano ${s}: sai`, porqueNaoVale(a, estado(e => { e.planos.set('p1', parcelado(s)) }), AGORA), 'o plano foi encerrado')
  eq('parcelamento com parcela em falha: vale', porqueNaoVale(a, estado(e => {
    e.planos.set('p1', parcelado('active')); e.faturasComFalha.add('f1')
  }), AGORA), null)
  eq('falha em OUTRA fatura não segura', porqueNaoVale(a, estado(e => {
    e.planos.set('p1', parcelado('payment_failed')); e.faturasComFalha.add('f2')
  }), AGORA), 'nenhuma parcela está com falha')
  // Parcelamento antigo, sem fatura: não há parcela a olhar — vale o status do plano.
  eq('parcelamento sem fatura em falha: vale', porqueNaoVale(a, estado(e => { e.planos.set('p1', parcelado('payment_failed', null)) }), AGORA), null)
  eq('parcelamento sem fatura ativo: sai', porqueNaoVale(a, estado(e => { e.planos.set('p1', parcelado('active', null)) }), AGORA), 'o débito voltou a passar')
  eq('mensalidade em falha: vale', porqueNaoVale(a, estado(e => { e.planos.set('p1', mensal('payment_failed')) }), AGORA), null)
  // O Stripe parou de cobrar: o débito NÃO voltou a passar — o aviso fica.
  eq('mensalidade parada: vale', porqueNaoVale(a, estado(e => { e.planos.set('p1', mensal('paused')) }), AGORA), null)
  eq('mensalidade ativa: sai', porqueNaoVale(a, estado(e => { e.planos.set('p1', mensal('active')) }), AGORA), 'o débito voltou a passar')
}

// ── O Stripe parou de cobrar ────────────────────────────────────────────
for (const tipo of ['unpaid_by_stripe', 'paused_by_stripe']) {
  const a = alerta({ type: tipo })
  eq(`${tipo}: plano não achado vale`, porqueNaoVale(a, estadoVazio(), AGORA), null)
  for (const s of ['paused', 'payment_failed'])
    eq(`${tipo}: plano ${s} vale`, porqueNaoVale(a, estado(e => { e.planos.set('p1', mensal(s)) }), AGORA), null)
  eq(`${tipo}: plano ativo sai`, porqueNaoVale(a, estado(e => { e.planos.set('p1', mensal('active')) }), AGORA), 'o Stripe voltou a cobrar')
  eq(`${tipo}: plano cancelado sai`, porqueNaoVale(a, estado(e => { e.planos.set('p1', mensal('cancelled')) }), AGORA), 'o plano foi encerrado')
}

// ── Plano parado e contrato não emitido ─────────────────────────────────
{
  const a = alerta({ type: 'plano_parado' })
  for (const s of ['awaiting_entry', 'awaiting_setup'])
    eq(`parado ${s}: vale`, porqueNaoVale(a, estado(e => { e.planos.set('p1', mensal(s)) }), AGORA), null)
  eq('parado que ativou: sai', porqueNaoVale(a, estado(e => { e.planos.set('p1', mensal('active')) }), AGORA), 'o plano saiu da espera do cliente')
  eq('parado cancelado: sai', porqueNaoVale(a, estado(e => { e.planos.set('p1', mensal('cancelled')) }), AGORA), 'o plano foi encerrado')
  eq('parado sem plano: vale', porqueNaoVale(a, estadoVazio(), AGORA), null)
  const c = alerta({ type: 'contrato_nao_emitido' })
  eq('não emitido ativo: vale', porqueNaoVale(c, estado(e => { e.planos.set('p1', mensal('active')) }), AGORA), null)
  eq('não emitido encerrado: sai', porqueNaoVale(c, estado(e => { e.planos.set('p1', mensal('cancelled')) }), AGORA), 'o contrato foi encerrado')
}

// ── Cadastro do débito que falhou no clique do cliente ──────────────────
{
  const a = alerta({ type: 'checkout_falhou' })
  for (const s of ['awaiting_entry', 'awaiting_setup'])
    eq(`checkout falhou, ${s}: vale`, porqueNaoVale(a, estado(e => { e.planos.set('p1', parcelado(s)) }), AGORA), null)
  eq('checkout falhou e o cliente concluiu depois: sai', porqueNaoVale(a, estado(e => { e.planos.set('p1', parcelado('active')) }), AGORA), 'o plano saiu da espera do cliente')
  eq('checkout falhou, plano cancelado: sai', porqueNaoVale(a, estado(e => { e.planos.set('p1', parcelado('cancelled')) }), AGORA), 'o plano foi encerrado')
  eq('checkout falhou sem plano: vale', porqueNaoVale(a, estadoVazio(), AGORA), null)
  // A forma que a conta do Stripe recusou é configuração da FIRMA: o cliente
  // concluir com outra forma não a conserta. Só se substitui.
  const f = alerta({ type: 'stripe_forma_inativa' })
  for (const s of ['awaiting_setup', 'active', 'cancelled'])
    eq(`forma inativa, plano ${s}: vale`, porqueNaoVale(f, estado(e => { e.planos.set('p1', parcelado(s)) }), AGORA), null)
  const cliques = [
    alerta({ id: 'k1', type: 'checkout_falhou', created_at: '2026-12-10T10:00:00Z' }),
    alerta({ id: 'k2', type: 'checkout_falhou', created_at: '2026-12-10T10:05:00Z' }),
    alerta({ id: 'k3', type: 'checkout_falhou', plan_id: 'p2', created_at: '2026-12-10T10:01:00Z' }),
    alerta({ id: 'k4', type: 'stripe_forma_inativa', created_at: '2026-12-10T10:00:00Z' }),
    alerta({ id: 'k5', type: 'stripe_forma_inativa', created_at: '2026-12-10T10:05:00Z' }),
  ]
  const esperando = estado(e => { e.planos.set('p1', parcelado('awaiting_setup')); e.planos.set('p2', parcelado('awaiting_setup')) })
  const d = decidirAlertas(cliques, esperando, AGORA)
  eq('cliques repetidos: fica o mais novo de cada plano e de cada tipo', d.abertos.map(x => x.id).sort(), ['k2', 'k3', 'k5'])
  eq('cliques repetidos: os outros, substituídos', d.resolver.map(x => [x.id, x.motivo]).sort(), [['k1', MOTIVO_SUBSTITUIDO], ['k4', MOTIVO_SUBSTITUIDO]])
}

// ── Débito em conta parado (ACH): pelo CLIENTE ──────────────────────────
// A rotina grava um por fatura por dia, sem plano e sem a fatura no aviso.
{
  const SAIU = 'nenhum débito em conta do cliente está mais a caminho'
  const a = alerta({ type: 'ach_parado', plan_id: null, client_id: 'c1' })
  eq('ACH ainda a caminho: vale', porqueNaoVale(a, estado(e => { e.clientesComAchNoCaminho.add('c1') }), AGORA), null)
  eq('ACH que saiu do caminho: sai', porqueNaoVale(a, estadoVazio(), AGORA), SAIU)
  eq('ACH de outro cliente a caminho não segura este', porqueNaoVale(a, estado(e => { e.clientesComAchNoCaminho.add('c2') }), AGORA), SAIU)
  eq('ACH sem cliente: vale (não se sabe de quem é)', porqueNaoVale(alerta({ type: 'ach_parado', plan_id: null, client_id: null }), estadoVazio(), AGORA), null)
  eq('ACH: o plano não decide (a caminho, plano encerrado: vale)', porqueNaoVale(alerta({ type: 'ach_parado', client_id: 'c1' }),
    estado(e => { e.clientesComAchNoCaminho.add('c1'); e.planos.set('p1', parcelado('cancelled')) }), AGORA), null)
  eq('assunto do ACH: o cliente', assuntoDoAlerta(a), 'cliente:c1')
  eq('ACH sem cliente: sem assunto', assuntoDoAlerta(alerta({ type: 'ach_parado', plan_id: null, client_id: null })), null)
  const dias = [
    alerta({ id: 'h1', type: 'ach_parado', plan_id: null, client_id: 'c1', created_at: '2026-12-14T11:00:00Z' }),
    alerta({ id: 'h2', type: 'ach_parado', plan_id: null, client_id: 'c1', created_at: '2026-12-15T11:00:00Z' }),
    alerta({ id: 'h3', type: 'ach_parado', plan_id: null, client_id: 'c1', created_at: '2026-12-16T11:00:00Z' }),
    alerta({ id: 'h4', type: 'ach_parado', plan_id: null, client_id: 'c2', created_at: '2026-12-14T11:00:00Z' }),
  ]
  let d = decidirAlertas(dias, estado(e => { e.clientesComAchNoCaminho.add('c1'); e.clientesComAchNoCaminho.add('c2') }), AGORA)
  eq('ACH, rotina diária: fica o de hoje de cada cliente', d.abertos.map(x => x.id), ['h3', 'h4'])
  eq('ACH, rotina diária: os dos dias anteriores, substituídos', d.resolver.map(x => [x.id, x.motivo]).sort(), [['h1', MOTIVO_SUBSTITUIDO], ['h2', MOTIVO_SUBSTITUIDO]])
  d = decidirAlertas(dias, estado(e => { e.clientesComAchNoCaminho.add('c2') }), AGORA)
  eq('ACH do c1 confirmado: os três saem pelo estado, o do c2 fica', [d.abertos.map(x => x.id), d.resolver.map(x => x.motivo)], [['h4'], [SAIU, SAIU, SAIU]])
}

// ── Boa notícia sai sozinha ──────────────────────────────────────────────
for (const tipo of TIPOS_INFORMATIVOS) {
  const dias = (d: number) => new Date(AGORA.getTime() - d * 86_400_000).toISOString()
  eq(`${tipo} de 3 dias: vale`, porqueNaoVale(alerta({ type: tipo, created_at: dias(3) }), estadoVazio(), AGORA), null)
  eq(`${tipo} de 7 dias exatos: vale`, porqueNaoVale(alerta({ type: tipo, created_at: dias(DIAS_DO_INFORMATIVO) }), estadoVazio(), AGORA), null)
  eq(`${tipo} de 8 dias: sai`, porqueNaoVale(alerta({ type: tipo, created_at: dias(8) }), estadoVazio(), AGORA),
    `aviso informativo de mais de ${DIAS_DO_INFORMATIVO} dias`)
}

// ── Tipo sem regra fica até alguém resolver ─────────────────────────────
for (const tipo of ['cobranca_a_mais', 'parcela_incompleta', 'email_nao_saiu', 'entrada_em_dobro', 'tipo_que_ainda_nao_existe']) {
  // Nem o plano encerrado tira: a devolução da cobrança a mais continua devida.
  eq(`${tipo}: com o plano encerrado, vale`, porqueNaoVale(alerta({ type: tipo }), estado(e => { e.planos.set('p1', parcelado('cancelled')) }), AGORA), null)
}

// ── Substituição ─────────────────────────────────────────────────────────
{
  const vivo = estado(e => {
    e.planos.set('p1', parcelado('payment_failed')); e.faturasComFalha.add('f1')
    e.parcelaDaCobranca.set('in_2', 'failed'); e.parcelaDaCobranca.set('in_3', 'failed')
  })
  // Duas cobranças em falha no mesmo plano: um aviso por COBRANÇA, não por plano.
  const lista = [
    alerta({ id: 'x2a', stripe_invoice: 'in_2', created_at: '2026-12-01T10:00:00Z' }),
    alerta({ id: 'x2b', stripe_invoice: 'in_2', created_at: '2026-12-03T10:00:00Z' }),
    alerta({ id: 'x3a', stripe_invoice: 'in_3', created_at: '2026-12-02T10:00:00Z' }),
    alerta({ id: 'x3b', stripe_invoice: 'in_3', created_at: '2026-12-04T10:00:00Z' }),
    alerta({ id: 'velho', created_at: '2026-11-20T10:00:00Z' }),
  ]
  const d = decidirAlertas(lista, vivo, AGORA)
  eq('uma por cobrança, e o antigo à parte', d.abertos.map(a => a.id), ['x3b', 'x2b', 'velho'])
  eq('substituídos', d.resolver.map(r => r.id).sort(), ['x2a', 'x3a'])
  eq('assunto com a cobrança', assuntoDoAlerta(lista[0]), 'cobranca:in_2')
  eq('assunto do aviso antigo', assuntoDoAlerta(lista[4]), 'plano:p1')

  // Tipo fora da lista nunca se junta: duas devoluções são duas devoluções.
  const dev = [alerta({ id: 'd1', type: 'cobranca_a_mais' }), alerta({ id: 'd2', type: 'cobranca_a_mais', created_at: '2026-12-11T12:00:00Z' })]
  eq('cobrança a mais: as duas ficam', decidirAlertas(dev, vivo, AGORA).abertos.map(a => a.id), ['d2', 'd1'])
  eq('cobrança a mais: sem assunto', assuntoDoAlerta(dev[0]), null)

  // Tipos diferentes do mesmo plano não se substituem entre si.
  const mix = [alerta({ id: 'm1', type: 'unpaid_by_stripe' }), alerta({ id: 'm2' })]
  eq('tipos diferentes ficam', decidirAlertas(mix, estado(e => { e.planos.set('p1', mensal('paused')) }), AGORA).abertos.length, 2)

  // E-mail fora do ar: um aviso por dia, sem plano — fica um.
  const ar = [1, 2, 3].map(d => alerta({ id: `e${d}`, type: 'email_fora_do_ar', plan_id: null, client_id: null, created_at: `2026-12-1${d}T11:00:00Z` }))
  const de = decidirAlertas(ar, estadoVazio(), AGORA)
  eq('e-mail fora do ar: fica o mais novo', de.abertos.map(a => a.id), ['e3'])

  // Débito sem plano e sem cobrança: não há assunto — não se junta.
  const soltos = [alerta({ id: 's1', plan_id: null }), alerta({ id: 's2', plan_id: null })]
  eq('sem plano nem cobrança: ficam os dois', decidirAlertas(soltos, estadoVazio(), AGORA).abertos.length, 2)

  // Empate no instante: fica o que veio primeiro.
  const emp = [alerta({ id: 'p', created_at: '2026-12-10T10:00:00Z' }), alerta({ id: 'q', created_at: '2026-12-10T10:00:00Z' })]
  eq('empate: fica o primeiro', decidirAlertas(emp, estado(e => { e.planos.set('p1', mensal('payment_failed')) }), AGORA).abertos.map(a => a.id), ['p'])

  // "Mais novo" pelo INSTANTE: o texto "10:00:00+00:00" ordenaria DEPOIS de
  // "10:00:00.5+00:00", e o deslocamento do fuso muda o texto do mesmo instante.
  const emFalha = estado(e => { e.planos.set('p1', mensal('payment_failed')) })
  const inst = [
    alerta({ id: 'meio', created_at: '2026-12-10T10:00:00.5+00:00' }),
    alerta({ id: 'cheio', created_at: '2026-12-10T10:00:00+00:00' }),
  ]
  eq('meio segundo depois é mais novo', decidirAlertas(inst, emFalha, AGORA).abertos.map(a => a.id), ['meio'])
  eq('meio segundo, na outra ordem', decidirAlertas([...inst].reverse(), emFalha, AGORA).abertos.map(a => a.id), ['meio'])
  // 05:30 em Nova York é 10:30 UTC: mais novo que as 10:00 UTC, e o TEXTO diria o contrário.
  const fuso = [...inst, alerta({ id: 'fuso', created_at: '2026-12-10T05:30:00-05:00' })]
  eq('mais novo pelo instante, não pelo texto', decidirAlertas(fuso, emFalha, AGORA).abertos.map(a => a.id), ['fuso'])
  eq('a lista final também pelo instante', decidirAlertas([
    alerta({ id: 'utc', type: 'cobranca_a_mais', created_at: '2026-12-10T10:00:00+00:00' }),
    alerta({ id: 'ny', type: 'cobranca_a_mais', created_at: '2026-12-10T05:30:00-05:00' }),
  ], emFalha, AGORA).abertos.map(a => a.id), ['ny', 'utc'])

  // O estado vem ANTES da substituição: o que não vale sai pelo motivo dele, não por "substituído".
  const pago = estado(e => { e.planos.set('p1', parcelado('active')); e.parcelaDaCobranca.set('in_2', 'paid') })
  const dp = decidirAlertas(lista.slice(0, 2), pago, AGORA)
  eq('pago sai pelo estado', dp.resolver.map(r => r.motivo), ['a parcela foi paga', 'a parcela foi paga'])
}

// ── Quem pode resolver ───────────────────────────────────────────────────
eq('com receber', podeResolverAlertas({ receber: true }), true)
eq('sem receber', podeResolverAlertas({ receber: false }), false)
eq('sem permissões', podeResolverAlertas(null), false)
eq('permissões vazias', podeResolverAlertas({}), false)

// ── O dia do aviso é o do escritório ─────────────────────────────────────
eq('22h30 de Malden ainda é o dia 10', diaDoAlerta('2026-12-11T03:30:00Z'), '2026-12-10')
eq('meio-dia', diaDoAlerta('2026-12-11T17:00:00Z'), '2026-12-11')
eq('data que não se lê', diaDoAlerta('ontem'), '')
eq('sem data', diaDoAlerta(null), '')

// ── Varredura: 400 listas e estados aleatórios ──────────────────────────
{
  let s = 7
  const r = (n: number) => { s = (s * 1103515245 + 12345) % 2147483648; return s % n }
  const TIPOS = [...TIPOS_QUE_SE_SUBSTITUEM, ...TIPOS_INFORMATIVOS, 'cobranca_a_mais', 'email_nao_saiu', 'outro']
  const STATUS_PLANO = ['active', 'paused', 'payment_failed', 'cancelled', 'completed', 'awaiting_entry', 'awaiting_setup', 'draft']
  let erros = 0
  for (let volta = 0; volta < 400; volta++) {
    const e = estadoVazio()
    for (let p = 0; p < 4; p++) {
      e.planos.set(`p${p}`, { kind: r(2) ? 'installment' : 'bookkeeping', status: STATUS_PLANO[r(STATUS_PLANO.length)], invoice_id: r(4) ? `f${p}` : null })
      if (r(2)) e.faturasComFalha.add(`f${p}`)
    }
    for (let c = 0; c < 3; c++) if (r(2)) e.clientesComAchNoCaminho.add(`c${c}`)
    for (let k = 0; k < 5; k++) {
      if (r(2)) e.parcelaDaCobranca.set(`in_${k}`, ['failed', 'paid', 'canceled', 'scheduled'][r(4)])
      else if (r(2)) e.faturaDaCobranca.set(`in_${k}`, ['sent', 'partial', 'overdue', 'paid', 'void'][r(5)])
    }
    const lista: AlertaLido[] = []
    const n = r(14)
    for (let i = 0; i < n; i++) lista.push({
      id: `v${volta}-${i}`, type: TIPOS[r(TIPOS.length)],
      plan_id: r(6) ? `p${r(5)}` : null, client_id: r(6) ? `c${r(3)}` : null, message: '',
      created_at: new Date(AGORA.getTime() - r(20) * 86_400_000 - r(3) * 1000).toISOString(),
      stripe_invoice: r(2) ? `in_${r(6)}` : null,
    })
    const d = decidirAlertas(lista, e, AGORA)
    // 1. Cada aviso sai uma vez: ou fica, ou é resolvido.
    const ids = [...d.abertos.map(a => a.id), ...d.resolver.map(x => x.id)].map(String).sort()
    if (JSON.stringify(ids) !== JSON.stringify(lista.map(a => String(a.id)).sort())) erros++
    // 2. Todo aviso que fica vale pelo estado.
    if (d.abertos.some(a => porqueNaoVale(a, e, AGORA) !== null)) erros++
    // 3. Nenhum assunto fica com dois avisos do mesmo tipo.
    const chaves = d.abertos.map(a => assuntoDoAlerta(a)).map((x, i) => x ? `${d.abertos[i].type}|${x}` : null).filter(Boolean)
    if (new Set(chaves).size !== chaves.length) erros++
    // 4. Tipo sem regra e sem substituição nunca sai.
    for (const a of lista) if (['cobranca_a_mais', 'email_nao_saiu', 'outro'].includes(a.type) && !d.abertos.includes(a)) erros++
    // 5. O que fica de cada assunto é o mais novo dos que valem.
    for (const a of d.abertos) {
      const x = assuntoDoAlerta(a)
      if (!x) continue
      const rivais = lista.filter(b => b.type === a.type && assuntoDoAlerta(b) === x && porqueNaoVale(b, e, AGORA) === null)
      if (rivais.some(b => Date.parse(b.created_at) > Date.parse(a.created_at))) erros++
    }
    // 6. Do mais novo para o mais antigo.
    for (let i = 1; i < d.abertos.length; i++)
      if (Date.parse(d.abertos[i].created_at) > Date.parse(d.abertos[i - 1].created_at)) erros++
    // 7. Substituído só quem tem assunto.
    for (const x of d.resolver) if (x.motivo === MOTIVO_SUBSTITUIDO && !assuntoDoAlerta(lista.find(a => a.id === x.id)!)) erros++
  }
  eq('varredura: 400 listas sem nenhuma quebra', erros, 0)
}

console.log(`alertas-de-cobranca: ${passou} ok, ${falhou} falha(s)`)
if (falhou) process.exit(1)
