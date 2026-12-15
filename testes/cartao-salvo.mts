// testes/cartao-salvo.mts — cobrar o cartão guardado ao clicar em Receber
//
// Decisão do sócio (12/2026): o cliente autoriza uma vez e a equipe cobra os
// serviços avulsos no cartão guardado, com um clique. Só no CARTÃO (o débito
// em conta pede a aprovação do cliente a cada vez), só fatura enviada por
// e-mail, pelo valor da fatura — o que a autorização promete. Aqui: a regra
// (lib/cartao-salvo.ts), na ORDEM em que ela recusa, a chave que impede a
// cobrança em dobro e a recusa do banco dita em português.

import {
  formaAtiva, rotuloDaForma, cartaoVencido, decidirCobrancaSalva, chaveDaCobrancaSalva,
  mensagemDaRecusaDoCartao, type FormaSalva,
} from '../lib/cartao-salvo.ts'

let passou = 0, falhou = 0
const eq = (n: string, a: any, b: any) => {
  JSON.stringify(a) === JSON.stringify(b) ? passou++
    : (falhou++, console.log('FALHOU:', n, '\n  obtido:', JSON.stringify(a), '\n  esperado:', JSON.stringify(b)))
}
const ok = (n: string, c: any) => c ? passou++ : (falhou++, console.log('FALHOU:', n))
const contem = (n: string, txt: any, pedaco: string) =>
  String(txt || '').includes(pedaco) ? passou++
    : (falhou++, console.log('FALHOU:', n, '\n  obtido:', JSON.stringify(txt), '\n  devia conter:', pedaco))

const HOJE = '2026-12-15'
const cartao = (x: Partial<FormaSalva> = {}): FormaSalva => ({
  id: 'f1', criado_em: '2026-12-01T10:00:00+00:00', tipo: 'card', marca: 'visa', final: '4242',
  validade_mes: 12, validade_ano: 2027, stripe_customer: 'cus_1', stripe_payment_method: 'pm_1', aceite_id: 'a1', ...x,
})

// ── A forma que vale ────────────────────────────────────────────────────
eq('forma: nenhuma', formaAtiva([]), null)
eq('forma: nulo', formaAtiva(null), null)
eq('forma: a mais recente não removida', formaAtiva([
  cartao({ id: 'velho', criado_em: '2026-11-01T10:00:00+00:00' }),
  cartao({ id: 'novo', criado_em: '2026-12-01T10:00:00+00:00' }),
  cartao({ id: 'removido', criado_em: '2026-12-10T10:00:00+00:00', removido_em: '2026-12-11T10:00:00+00:00' }),
])?.id, 'novo')
eq('forma: todas removidas', formaAtiva([cartao({ removido_em: '2026-12-02' })]), null)
// O segundo inteiro ("10:00:00+00:00", microssegundo zero no Postgres) vem
// ANTES da fração do mesmo segundo — pelo texto, ele passava por mais recente.
eq('forma: o segundo inteiro vem antes da fração do mesmo segundo', formaAtiva([
  cartao({ id: 'antes', criado_em: '2026-12-05T10:00:00+00:00' }),
  cartao({ id: 'depois', criado_em: '2026-12-05T10:00:00.5+00:00' }),
])?.id, 'depois')
eq('forma: deslocamentos de fuso diferentes — vale o instante', formaAtiva([
  cartao({ id: 'antes', criado_em: '2026-12-05T10:30:00+00:00' }),
  cartao({ id: 'depois', criado_em: '2026-12-05T07:00:00-04:00' }),
])?.id, 'depois')
eq('forma: data que não se lê nunca é a ativa', formaAtiva([
  cartao({ id: 'ruim', criado_em: 'xx' }),
  cartao({ id: 'bom', criado_em: '2026-11-01T10:00:00+00:00' }),
])?.id, 'bom')

eq('rótulo: Visa com validade', rotuloDaForma(cartao()), 'Visa •••• 4242 (vence 12/2027)')
eq('rótulo: mês com zero à esquerda', rotuloDaForma(cartao({ marca: 'amex', final: '0005', validade_mes: 3 })), 'American Express •••• 0005 (vence 03/2027)')
eq('rótulo: bandeira desconhecida fica como veio', rotuloDaForma(cartao({ marca: 'elo', validade_mes: null })), 'elo •••• 4242')
eq('rótulo: sem bandeira', rotuloDaForma(cartao({ marca: null, final: null, validade_mes: null })), 'Cartão')
eq('rótulo: conta bancária', rotuloDaForma({ id: 'b', criado_em: '', tipo: 'us_bank_account', marca: 'Chase', final: '6789' }), 'Conta bancária Chase •••• 6789')
eq('rótulo: nenhum', rotuloDaForma(null), '')

ok('vencido: no próprio mês da validade ainda vale', !cartaoVencido(cartao({ validade_mes: 12, validade_ano: 2026 }), HOJE))
ok('vencido: mês anterior', cartaoVencido(cartao({ validade_mes: 11, validade_ano: 2026 }), HOJE))
ok('vencido: ano anterior', cartaoVencido(cartao({ validade_mes: 12, validade_ano: 2025 }), HOJE))
ok('vencido: ano seguinte vale', !cartaoVencido(cartao({ validade_mes: 1, validade_ano: 2027 }), HOJE))
ok('vencido: conta bancária não vence', !cartaoVencido({ id: 'b', criado_em: '', tipo: 'us_bank_account', validade_mes: 1, validade_ano: 2020 }, HOJE))
ok('vencido: sem validade não se presume vencido', !cartaoVencido(cartao({ validade_mes: null }), HOJE))

// ── Pode cobrar, e por quanto ───────────────────────────────────────────
const fatura = (x: any = {}) => ({ status: 'sent', doc_type: 'invoice', total: 300, paid_total: 0, stripe_invoice: null, ...x })
const tudoCerto = { fatura: fatura(), forma: cartao(), emailSaiu: true, achEmTransito: false, parcelamentoVivo: false, pedido: '', hoje: HOJE }
const D = (x: any = {}) => decidirCobrancaSalva({ ...tudoCerto, ...x })
eq('cobrar: tudo certo, o saldo', D(), { ok: true, valor: 300, parcial: false })
eq('cobrar: o saldo, nunca o total', D({ fatura: fatura({ paid_total: 120 }) }), { ok: true, valor: 180, parcial: false })
eq('cobrar: parte digitada', D({ pedido: '100' }), { ok: true, valor: 100, parcial: true })
eq('cobrar: centavos arredondados', D({ pedido: '100.004' }), { ok: true, valor: 100, parcial: true })
eq('cobrar: acima do saldo recusa', D({ pedido: '301' }).ok, false)
eq('cobrar: abaixo do piso do Stripe recusa', D({ pedido: '0.49' }).ok, false)
eq('cobrar: valor que não é número recusa', D({ pedido: 'abc' }).ok, false)

const acao = (x: any) => { const d = D(x); return d.ok ? 'ok' : d.acao }
eq('recusa: sem cartão → cadastrar', acao({ forma: null }), 'cadastrar')
eq('recusa: conta bancária → pedir a aprovação do cliente', acao({ forma: cartao({ tipo: 'us_bank_account' }) }), 'pedir_aprovacao')
eq('recusa: cartão vencido → cadastrar', acao({ forma: cartao({ validade_mes: 1, validade_ano: 2026 }) }), 'cadastrar')
eq('recusa: orçamento não se cobra', acao({ fatura: fatura({ doc_type: 'quote' }) }), 'nenhuma')
eq('recusa: rascunho não se cobra', acao({ fatura: fatura({ status: 'draft' }) }), 'nenhuma')
contem('recusa: rascunho diz para enviar antes', (D({ fatura: fatura({ status: 'draft' }) }) as any).motivo, 'Rascunho')
eq('recusa: paga', acao({ fatura: fatura({ status: 'paid', paid_total: 300 }) }), 'nenhuma')
eq('recusa: cancelada', acao({ fatura: fatura({ status: 'canceled' }) }), 'nenhuma')
eq('recusa: fatura do débito automático o Stripe já cobra', acao({ fatura: fatura({ stripe_invoice: 'in_1' }) }), 'nenhuma')
eq('recusa: fatura parcelada é do parcelamento', acao({ parcelamentoVivo: true }), 'nenhuma')
eq('recusa: ACH a caminho espera o banco', acao({ achEmTransito: true }), 'nenhuma')
eq('recusa: e-mail da fatura que não saiu → reenviar', acao({ emailSaiu: false }), 'reenviar')
eq('recusa: sem registro do e-mail → reenviar', acao({ emailSaiu: null }), 'reenviar')
contem('recusa: sem registro diz que não se sabe', (D({ emailSaiu: null }) as any).motivo, 'Não há registro')
contem('recusa: e-mail que falhou diz que não saiu', (D({ emailSaiu: false }) as any).motivo, 'não saiu')

// A ORDEM é a das respostas úteis: o que falta do cliente vem antes do que é da fatura.
eq('ordem: sem cartão e rascunho → o cartão primeiro', acao({ forma: null, fatura: fatura({ status: 'draft' }) }), 'cadastrar')
eq('ordem: conta bancária e e-mail que não saiu → a aprovação primeiro', acao({ forma: cartao({ tipo: 'us_bank_account' }), emailSaiu: false }), 'pedir_aprovacao')
eq('ordem: rascunho e e-mail sem registro → o rascunho primeiro (reenviar não resolve)', acao({ fatura: fatura({ status: 'draft' }), emailSaiu: null }), 'nenhuma')
eq('ordem: parcelada e e-mail que não saiu → a parcelada primeiro', acao({ parcelamentoVivo: true, emailSaiu: false }), 'nenhuma')

// Varredura: nenhuma combinação com um impedimento passa, e o que passa
// nunca cobra fora do saldo nem abaixo do piso.
{
  let erros = 0, casos = 0, liberados = 0
  const formas = [null, cartao(), cartao({ tipo: 'us_bank_account' }), cartao({ validade_mes: 1, validade_ano: 2026 })]
  const status = ['draft', 'sent', 'partial', 'overdue', 'paid', 'canceled', 'void']
  const docs = ['invoice', 'quote']
  const pedidos = ['', '0.3', '50', '299.99', '300', '300.01', '-5', 'x']
  for (const forma of formas) for (const st of status) for (const doc of docs) for (const si of [null, 'in_1'])
  for (const ach of [false, true]) for (const parc of [false, true]) for (const em of [true, false, null]) for (const ped of pedidos) {
    casos++
    const f = fatura({ status: st, doc_type: doc, stripe_invoice: si, paid_total: st === 'partial' ? 100 : 0 })
    const d = decidirCobrancaSalva({ fatura: f, forma, emailSaiu: em, achEmTransito: ach, parcelamentoVivo: parc, pedido: ped, hoje: HOJE })
    const impedido = !forma || forma.tipo !== 'card' || cartaoVencido(forma, HOJE) || doc !== 'invoice'
      || !['sent', 'partial', 'overdue'].includes(st) || !!si || ach || parc || em !== true
    const saldo = 300 - (st === 'partial' ? 100 : 0)
    if (d.ok) {
      liberados++
      if (impedido || d.valor > saldo || d.valor < 0.5) erros++
    } else if (!impedido && (ped === '' || ped === '50' || (ped === '299.99' && saldo >= 299.99) || (ped === '300' && saldo >= 300))) {
      erros++
    }
  }
  eq(`varredura: ${casos} combinações, nenhuma cobrança indevida`, erros, 0)
  ok('varredura: houve casos liberados (a varredura não é vazia)', liberados > 0)
}

// ── A chave que impede cobrar duas vezes ────────────────────────────────
const k = (x: any = {}) => chaveDaCobrancaSalva({ invoiceId: 'inv1', pagoAntes: 0, valor: 300, pm: 'pm_1', falhasAntes: 0, ...x })
eq('chave: o mesmo pedido dá a mesma chave (dois cliques, duas pessoas)', k(), k())
eq('chave: formato', k(), 'cartao-salvo:v1:inv1:0:30000:pm_1:0')
ok('chave: depois de a baixa entrar, é outra cobrança', k({ pagoAntes: 100 }) !== k())
ok('chave: outro valor é outra cobrança', k({ valor: 100 }) !== k())
ok('chave: outro cartão é outra cobrança', k({ pm: 'pm_2' }) !== k())
ok('chave: depois de uma recusa registrada, é outra tentativa', k({ falhasAntes: 1 }) !== k())
eq('chave: 300 e 300.001 são o mesmo valor', k({ valor: 300.001 }), k())
eq('chave: falhas negativas viram zero', k({ falhasAntes: -3 }), k())

// ── A recusa do banco em português ──────────────────────────────────────
contem('recusa do banco: 3D Secure pede o cliente', mensagemDaRecusaDoCartao({ code: 'authentication_required' }), '3D Secure')
contem('recusa do banco: 3D Secure pelo decline_code', mensagemDaRecusaDoCartao({ code: 'card_declined', decline_code: 'authentication_required' }), '3D Secure')
contem('recusa do banco: vencido', mensagemDaRecusaDoCartao({ code: 'expired_card' }), 'venceu')
contem('recusa do banco: sem saldo', mensagemDaRecusaDoCartao({ code: 'card_declined', decline_code: 'insufficient_funds' }), 'saldo insuficiente')
contem('recusa do banco: roubado não tenta de novo', mensagemDaRecusaDoCartao({ code: 'card_declined', decline_code: 'stolen_card' }), 'Não tente de novo')
contem('recusa do banco: chave reaproveitada', mensagemDaRecusaDoCartao({ code: 'idempotency_error' }), 'confira os recebimentos')
contem('recusa do banco: outra recusa do cartão diz o código', mensagemDaRecusaDoCartao({ code: 'card_declined', decline_code: 'do_not_honor', message: 'Your card was declined.' }), '(do_not_honor)')
contem('recusa do banco: erro sem código', mensagemDaRecusaDoCartao({ message: 'rede' }), 'O Stripe recusou a cobrança: rede')
contem('recusa do banco: formato do SDK (raw)', mensagemDaRecusaDoCartao({ raw: { code: 'expired_card' } }), 'venceu')
ok('recusa do banco: texto longo é cortado', mensagemDaRecusaDoCartao({ message: 'x'.repeat(2000) }).length < 400)

console.log(`\n${passou} passaram, ${falhou} falharam`)
process.exit(falhou ? 1 : 0)
