// /api/billing/cobranca-salva — cobrar o cartão GUARDADO numa fatura (botão do Receber)
//
// POST { invoiceId, valor? }   → cobra no Stripe, sem o cliente (off-session)
//   Quem: equipe com a chave `receber` (a mesma do Receber), e o cliente da
//   fatura passa pelo escopo por tipo (`canAccessClient`).
//
// Decisão do sócio (12/2026): o cliente autoriza uma vez e a equipe cobra,
// ao clicar em Receber, os serviços que ele pedir. Só no CARTÃO — o débito em
// conta avulso pede a aprovação do cliente a cada vez.
//
// A regra é `decidirCobrancaSalva` (lib/cartao-salvo.ts), a mesma que a tela
// usa para mostrar o botão: cartão autorizado e na validade, fatura enviada
// POR E-MAIL (a autorização promete), em aberto, fora do débito automático e
// do parcelamento, sem ACH a caminho, valor pela regra do "Cobrar no cartão".
//
// A tela NUNCA registra o pagamento. A rota pede a cobrança ao Stripe; quem
// dá a baixa é o webhook (`payment_intent.succeeded` com o invoice_id, o
// mesmo caminho do QR do balcão) — senão haveria dois caminhos para o mesmo
// dinheiro. A trilha (`saved_card_charge_requested`) é gravada ANTES da
// cobrança: se ela falhar, não se cobra. A chave de idempotência não leva
// nada da tela: dois cliques, ou duas pessoas, viram a MESMA cobrança.

import { NextRequest, NextResponse } from 'next/server'
import { getAuth, serviceDb, canAccessClient } from '@/lib/api-auth'
import { permissoesFinanceiro, RECUSA } from '@/lib/billing-perms'
import { stripeClient } from '@/lib/plan-checkout'
import { chaveDaCobrancaSalva, mensagemDaRecusaDoCartao, rotuloDaForma } from '@/lib/cartao-salvo'
import { cartaoNaFatura, ACAO_PEDIDO, ACAO_FALHA } from '@/lib/cartao-salvo-servidor'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function POST(req: NextRequest) {
  const auth = await getAuth()
  if (!auth?.isStaff) return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 })
  const perms = await permissoesFinanceiro(auth.userId)
  if (!perms.receber) return NextResponse.json({ error: RECUSA.receber }, { status: 403 })
  if (!process.env.STRIPE_SECRET_KEY) return NextResponse.json({ error: 'Stripe não configurado.' }, { status: 503 })

  const b = await req.json().catch(() => ({} as any))
  const invoiceId = String(b.invoiceId || '')
  if (!invoiceId) return NextResponse.json({ error: 'invoiceId obrigatório' }, { status: 400 })

  const db = serviceDb()
  let c
  try {
    c = await cartaoNaFatura(db, invoiceId, b.valor)
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
  if (!c.inv) return NextResponse.json({ error: 'Fatura não encontrada.' }, { status: 404 })
  if (!(await canAccessClient(auth, c.inv.client_id))) return NextResponse.json({ error: 'Sem acesso a este cliente' }, { status: 403 })
  if (!c.disponivel) return NextResponse.json({ error: c.aviso }, { status: 409 })
  if (c.decisao.ok === false) {
    return NextResponse.json({ error: c.decisao.motivo, acao: c.decisao.acao }, { status: 409 })
  }
  const forma = c.forma!
  const valor = c.decisao.valor
  const chave = chaveDaCobrancaSalva({
    invoiceId, pagoAntes: c.inv.paid_total, valor, pm: String(forma.stripe_payment_method), falhasAntes: c.falhasAntes,
  })

  // A trilha ANTES: sem ela, não se cobra (princípio 2).
  const { error: errTrilha } = await db.from('invoice_audit').insert({
    invoice_id: invoiceId, action: ACAO_PEDIDO, performed_by: auth.userId,
    next: { valor, forma: rotuloDaForma(forma), formaId: forma.id, aceiteId: forma.aceite_id, chave },
  })
  if (errTrilha) return NextResponse.json({ error: `A cobrança NÃO foi feita: não deu para gravar a trilha (${errTrilha.message}).` }, { status: 500 })

  const stripe = stripeClient()
  try {
    const pi = await stripe.paymentIntents.create({
      amount: Math.round(valor * 100),
      currency: 'usd',
      customer: String(forma.stripe_customer),
      payment_method: String(forma.stripe_payment_method),
      payment_method_types: ['card'],
      off_session: true,
      confirm: true,
      description: `Fatura ${c.inv.number}`,
      metadata: { invoice_id: invoiceId, client_id: c.inv.client_id, origem: 'cartao_salvo', aceite_id: String(forma.aceite_id || '') },
    }, { idempotencyKey: chave })

    if (pi.status === 'succeeded') {
      return NextResponse.json({
        ok: true, situacao: 'pago',
        message: `Cobrado: $${valor.toFixed(2)} no ${rotuloDaForma(forma)}. A baixa entra sozinha em alguns segundos.`,
      })
    }
    if (pi.status === 'processing') {
      return NextResponse.json({ ok: true, situacao: 'processando', message: `Cobrança de $${valor.toFixed(2)} em processamento no Stripe — a baixa entra quando o banco confirmar.` })
    }
    // requires_action / requires_payment_method: o banco quer o cliente.
    await db.from('invoice_audit').insert({
      invoice_id: invoiceId, action: ACAO_FALHA, performed_by: auth.userId,
      next: { valor, intent: pi.id, status: pi.status },
    }).then(() => null, () => null)
    return NextResponse.json({
      error: mensagemDaRecusaDoCartao({ code: pi.status === 'requires_action' ? 'authentication_required' : 'card_declined' }),
    }, { status: 402 })
  } catch (e: any) {
    await db.from('invoice_audit').insert({
      invoice_id: invoiceId, action: ACAO_FALHA, performed_by: auth.userId,
      next: {
        valor, codigo: e?.code || e?.raw?.code || null, declinio: e?.decline_code || e?.raw?.decline_code || null,
        mensagem: String(e?.raw?.message || e?.message || '').slice(0, 300),
        intent: e?.raw?.payment_intent?.id || null,
      },
    }).then(() => null, () => null)
    return NextResponse.json({ error: mensagemDaRecusaDoCartao(e) }, { status: 402 })
  }
}
