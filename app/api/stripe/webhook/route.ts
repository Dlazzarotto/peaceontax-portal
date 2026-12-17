// POST /api/stripe/webhook — PÚBLICO (assinatura verificada)
// Trata:
//   checkout.session.completed → cotações + entrada de parcelamento + bookkeeping
//                              → FATURAS do módulo financeiro (metadata.invoice_id)
//   checkout.session.async_payment_succeeded / _failed → fatura ou entrada de
//                              parcelamento paga por ACH (o débito em conta leva
//                              dias; o 'completed' chega antes do dinheiro)
//   invoice.finalized          → PRIMEIRO EMITE, DEPOIS COBRA: mensalidade vira
//                                fatura em aberto antes do débito; parcela
//                                recebe a invoice do Stripe no cronograma
//   invoice.paid               → parcela: baixa na fatura de origem
//                                mensalidade: baixa na fatura do mês (cria se
//                                o finalized não tiver chegado)
//   invoice.payment_failed     → fatura fica em aberto com o motivo (NSF etc.);
//                                parcela marcada 'failed'; alerta à equipe e aviso
//                                ao cliente com a próxima tentativa que o STRIPE
//                                marcou — ou dizendo que não haverá nenhuma
//                                (lib/aviso-de-falha; a assinatura é lida nos dois
//                                formatos da API — lib/stripe-invoice)
//   checkout.session.expired   → débito em conta começado e não concluído: a
//                                fatura sai de "dinheiro a caminho"
//   invoice.voided             → cobrança anulada no painel: cancela a fatura
//                                aqui (ou alerta, se já houver recebimento) e
//                                devolve a parcela ao cronograma
//   payment_intent.succeeded   → pagamento por PaymentIntent solto (leitor de
//                                cartão no balcão): dá baixa na fatura do
//                                metadata.invoice_id
//   payment_intent.payment_failed → recusa de cobrança; desfaz o recebimento
//                                se o dinheiro já tinha sido dado como recebido
//   charge.refunded / charge.failed / charge.dispute.created / .closed
//                              → DINHEIRO QUE VOLTA: desfaz o recebimento com
//                                rastro em payment_reversals e alerta a equipe
//   customer.subscription.updated → mudou de situação no Stripe: 'unpaid' (as
//                                tentativas acabaram e ele PAROU de cobrar),
//                                'past_due' ou volta a 'active'
//   customer.subscription.paused  → Stripe pausou a cobrança: plano pausado + alerta
//   customer.subscription.deleted → encerra plano (+ alerta se não foi combinado)

import { NextRequest, NextResponse } from 'next/server'
import Stripe from 'stripe'
import { createClient } from '@supabase/supabase-js'
import { getQueueDate } from '@/lib/pricing'
import { firstInstallmentDate, round2, type Frequency } from '@/lib/plans'
import {
  agendarParcelas, fasesDoParcelamento, fasesDosValores, pagamentoDaSessao, metodoDoTipo,
  decidirEntradaDoWebhook, ESPERANDO_O_CLIENTE,
} from '@/lib/agendamento-parcelas'
import { abatimentoDaCobranca, abaterDoFim, debitoNaParcela, emAberto, emitida } from '@/lib/recebimento-parcelado'
import { parcelamentoVivo, encerrarParcelamento } from '@/lib/parcelamento'
import { recebimentoDoObjeto, desfazerRecebimento, avisoDeEstorno } from '@/lib/estorno-stripe'
import { amarrarCobrancaAParcela, parcelaDaInvoice, recontarParcelas } from '@/lib/parcela-stripe'
import { marcarAchEmTransito, limparAchEmTransito, faturaDaSessaoAch } from '@/lib/ach-transito'
import { filtroDeRecebimento, lancarRecebimentoStripe } from '@/lib/recebimento-stripe'
import { assinaturaDaInvoice, planoDaInvoice, intentDaInvoice, dataDaCompetencia, emissaoDaInvoice, vencimentoDaInvoice, pagaForaDoStripe, motivoDaFalha } from '@/lib/stripe-invoice'
import { mensagensDaFalha, novaTentativa } from '@/lib/aviso-de-falha'
import { gravarAlertaDeCobranca } from '@/lib/alertas-servidor'
import { linhasDaMensalidade, rotuloDoPeriodo, competenciaDoPeriodo } from '@/lib/contrato-unico'
import { enviarAoCliente } from '@/lib/aviso-da-fatura'
import { gravarFormaSalva, aceitesDoCliente } from '@/lib/aceite-servidor'
import { autorizacaoVigente } from '@/lib/aceite-por-clique'
import { rotuloDaForma } from '@/lib/cartao-salvo'

export const runtime = 'nodejs'

function adminDb() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY ?? process.env.SUPABASE_SERVICE_KEY
  if (!key) throw new Error('Service key não configurada')
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, key)
}

export async function POST(req: NextRequest) {
  const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, {
    apiVersion: '2026-06-24.dahlia' as Stripe.LatestApiVersion,
  })

  const body = await req.text()
  const sig = req.headers.get('stripe-signature')
  const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET
  if (!webhookSecret) return NextResponse.json({ error: 'Webhook não configurado' }, { status: 500 })

  let event: Stripe.Event
  try {
    event = stripe.webhooks.constructEvent(body, sig!, webhookSecret)
  } catch (err) {
    console.error('Webhook signature failed:', err)
    return NextResponse.json({ error: 'Assinatura inválida' }, { status: 400 })
  }

  const db = adminDb()

  try {
    // ============ CHECKOUT COMPLETO ============
    if (event.type === 'checkout.session.completed') {
      const session = event.data.object as Stripe.Checkout.Session
      const meta = session.metadata ?? {}

      // ---- Módulo financeiro: fatura paga (cartão, Klarna ou ACH) ----
      if (meta.invoice_id) {
        await handleFaturaPaga(db, stripe, session)
        return NextResponse.json({ received: true })
      }

      // ---- Fase 2: cotação à vista (LEGADO) ----
      // O módulo Quotes saiu: o orçamento mora no Financeiro e quem se paga é
      // a fatura. Fica o tratamento para um link antigo que ainda seja pago
      // (a sessão vale 24h; um cliente pode ter guardado a aba aberta) — sem
      // ele o pagamento cairia nos ramos abaixo e não seria anotado em lugar
      // nenhum. O que chega aqui fica fora do livro, e a tela do Financeiro
      // lista ("pagos pelo link antigo").
      if (meta.quoteId) {
        await handleQuotePaid(db, session)
        return NextResponse.json({ received: true })
      }

      // ---- Fase 4a: entrada do parcelamento ----
      if (meta.planKind === 'installment_entry' && meta.planId) {
        await handleInstallmentEntry(db, stripe, session, meta.planId)
        return NextResponse.json({ received: true })
      }

      // ---- Parcelamento de fatura SEM entrada: mandato cadastrado, nada cobrado ----
      if (meta.planKind === 'installment_setup' && meta.planId) {
        await handleInstallmentSetup(db, stripe, session, meta.planId)
        return NextResponse.json({ received: true })
      }

      // ---- Cartão autorizado para serviços avulsos (aceite por clique) ----
      if (meta.kind === 'cartao_avulso' && meta.aceiteId && meta.clientId) {
        await guardarCartaoAvulso(db, stripe, session)
        return NextResponse.json({ received: true })
      }

      // ---- Fase 4a: bookkeeping assinado ----
      if (meta.planKind === 'bookkeeping' && meta.planId) {
        const nova = session.subscription as string
        const { data: plano } = await db.from('payment_plans')
          .select('id, client_id, description, stripe_subscription_id').eq('id', meta.planId).maybeSingle()

        // UM PLANO, UMA ASSINATURA. O cliente que abria o cadastro duas vezes
        // (dois cliques, ou voltou e clicou de novo) e concluía as duas criava
        // DUAS assinaturas no Stripe. O plano guardava só a última e a
        // primeira seguia cobrando todo mês, para sempre, sem registro aqui.
        if (plano?.stripe_subscription_id && nova && plano.stripe_subscription_id !== nova) {
          await cancelarAssinaturaDuplicada(db, stripe, plano, nova)
          return NextResponse.json({ received: true, ignorado: 'assinatura duplicada cancelada' })
        }

        // O cliente autorizou os avulsos JUNTO com o aceite: a forma que ele
        // acabou de cadastrar no débito é a autorizada. ANTES de ativar: se
        // gravar falhar, o erro volta ao Stripe e o reenvio refaz tudo (a
        // gravação é idempotente pelo id da forma).
        if (meta.aceiteAvulsoId && nova) await guardarFormaDoContrato(db, stripe, meta, nova)

        await db.from('payment_plans').update({
          stripe_subscription_id: nova,
          status: 'active',
          updated_at: new Date().toISOString(),
        }).eq('id', meta.planId)
        await notifyClient(db, meta.clientId, '✅ Contrato ativado! A cobrança mensal ocorre na data combinada. Obrigado pela confiança! 🙏')
        return NextResponse.json({ received: true })
      }

      return NextResponse.json({ received: true })
    }

    // ============ ACH DA FATURA: o dinheiro chegou (ou não) dias depois ============
    if (event.type === 'checkout.session.async_payment_succeeded') {
      const session = event.data.object as Stripe.Checkout.Session
      const meta = session.metadata ?? {}
      // O dinheiro entrou: agora sim vale o mesmo tratamento do pagamento à vista
      if (meta.invoice_id) await handleFaturaPaga(db, stripe, session)
      else if (meta.planKind === 'installment_entry' && meta.planId) await handleInstallmentEntry(db, stripe, session, meta.planId)
      return NextResponse.json({ received: true })
    }
    if (event.type === 'checkout.session.async_payment_failed') {
      const session = event.data.object as Stripe.Checkout.Session
      const meta = session.metadata ?? {}
      const valor = Number(session.amount_total || 0) / 100
      if (meta.invoice_id) {
        // O dinheiro não vem: a fatura volta a ser uma fatura em aberto comum
        await limparAchEmTransito(db, meta.invoice_id)
        await db.from('invoice_audit').insert({
          invoice_id: meta.invoice_id, action: 'stripe_declined',
          reason: 'débito em conta (ACH) devolvido pelo banco',
          next: { session: session.id, valor },
        }).then(() => null, () => null)
        await notifyClient(db, meta.client_id,
          '⚠️ O débito em conta da sua fatura foi devolvido pelo banco. Você pode pagar de novo em Pagamentos ou falar conosco: (833) 732-2327.')
      } else if (meta.planId) {
        // O plano não foi ativado (só ativa com o dinheiro confirmado): nada a reverter
        await db.from('plan_audit').insert({
          plan_id: meta.planId, action: 'entry_ach_failed',
          reason: 'débito em conta (ACH) devolvido pelo banco',
          snapshot: { session: session.id, valor },
        }).then(() => null, () => null)
        await notifyClient(db, meta.clientId,
          '⚠️ O débito em conta da entrada foi devolvido pelo banco. O parcelamento ainda não começou; refaça o pagamento em Pagamentos ou fale conosco: (833) 732-2327.')
      }
      return NextResponse.json({ received: true })
    }

    // ============ DINHEIRO QUE VOLTA AO CLIENTE ============
    // Reembolso no painel, contestação perdida e ACH devolvido tiram o
    // dinheiro do caixa da firma sem passar pela equipe. Antes, a receita
    // continuava registrada aqui: fatura 'paga' de dinheiro que não existe.
    if (event.type === 'charge.refunded') {
      const charge = event.data.object as Stripe.Charge
      const pi = typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.payment_intent?.id
      const pago = await recebimentoDoObjeto(db, pi, charge.id)
      if (pago) {
        const total = (charge.amount_refunded ?? 0) / 100
        // Reembolso parcial não desfaz o lançamento: o valor não bate e
        // desfazer tudo criaria erro maior. Fica para a equipe decidir.
        if (Math.abs(total - Number(pago.amount)) < 0.005) {
          await desfazerRecebimento(db, pago, {
            motivo: 'reembolso feito no painel do Stripe', origem: 'refund',
            detalhe: { charge: charge.id },
          })
          await avisarEquipe(db, pago.invoice_id, 'refund', total, 'reembolso no painel')
        } else {
          await db.from('invoice_audit').insert({
            invoice_id: pago.invoice_id, action: 'stripe_refund_parcial',
            reason: `Reembolso parcial de $${total.toFixed(2)} sobre recebimento de $${Number(pago.amount).toFixed(2)} — ajuste à mão.`,
            next: { charge: charge.id, reembolsado: total, recebido: Number(pago.amount) },
          }).then(() => null, () => null)
          await avisarEquipe(db, pago.invoice_id, 'refund', total, 'reembolso PARCIAL — ajuste à mão')
        }
      }
      return NextResponse.json({ received: true })
    }

    if (event.type === 'charge.dispute.created') {
      const d = event.data.object as Stripe.Dispute
      const pi = typeof d.payment_intent === 'string' ? d.payment_intent : d.payment_intent?.id
      const pago = await recebimentoDoObjeto(db, pi, typeof d.charge === 'string' ? d.charge : d.charge?.id)
      // Contestação ABERTA não mexe no dinheiro: ele fica retido e pode voltar.
      // O que não pode é a firma não ficar sabendo — há prazo para responder.
      if (pago) {
        await db.from('invoice_audit').insert({
          invoice_id: pago.invoice_id, action: 'stripe_dispute_opened',
          reason: `Contestação aberta: ${d.reason || 'sem motivo informado'}`,
          next: { dispute: d.id, valor: (d.amount ?? 0) / 100, prazo: (d.evidence_details as any)?.due_by || null },
        }).then(() => null, () => null)
        await avisarEquipe(db, pago.invoice_id, 'dispute_opened', (d.amount ?? 0) / 100, String(d.reason || ''))
      }
      return NextResponse.json({ received: true })
    }

    if (event.type === 'charge.dispute.closed') {
      const d = event.data.object as Stripe.Dispute
      const pi = typeof d.payment_intent === 'string' ? d.payment_intent : d.payment_intent?.id
      const pago = await recebimentoDoObjeto(db, pi, typeof d.charge === 'string' ? d.charge : d.charge?.id)
      if (pago) {
        if (d.status === 'lost') {
          // Perdida: o dinheiro saiu de vez. Não é decisão da equipe — é fato
          // consumado, então o registro tem de acompanhar.
          await desfazerRecebimento(db, pago, {
            motivo: `contestação perdida (${d.reason || 'sem motivo'})`, origem: 'dispute',
            detalhe: { dispute: d.id },
          })
          await avisarEquipe(db, pago.invoice_id, 'dispute', (d.amount ?? 0) / 100, String(d.reason || ''))
        } else {
          await db.from('invoice_audit').insert({
            invoice_id: pago.invoice_id, action: 'stripe_dispute_closed',
            reason: `Contestação encerrada: ${d.status}`, next: { dispute: d.id, status: d.status },
          }).then(() => null, () => null)
        }
      }
      return NextResponse.json({ received: true })
    }

    if (event.type === 'charge.failed') {
      // ACH devolvido DEPOIS de confirmado (NSF descoberto na compensação,
      // conta encerrada). O dinheiro já tinha sido dado como recebido.
      const charge = event.data.object as Stripe.Charge
      const pi = typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.payment_intent?.id
      const pago = await recebimentoDoObjeto(db, pi, charge.id)
      if (pago) {
        const motivo = charge.failure_message || charge.failure_code || 'devolvido pelo banco'
        await desfazerRecebimento(db, pago, {
          motivo: `débito devolvido: ${motivo}`, origem: 'ach_returned', detalhe: { charge: charge.id },
        })
        await avisarEquipe(db, pago.invoice_id, 'ach_returned', Number(pago.amount), String(motivo))
      }
      return NextResponse.json({ received: true })
    }

    // ============ SESSÃO DE PAGAMENTO EXPIRADA ============
    // Rede de segurança, NÃO a proteção principal: o Stripe expira sessão que
    // ficou ABERTA, e a sessão de ACH normalmente é concluída pelo cliente (o
    // dinheiro é que demora). Quem tira a fatura do limbo é o alerta de sete
    // dias em lib/ach-transito.ts. Este trecho cobre o caso em que o Stripe
    // expira uma sessão que chegou a marcar trânsito aqui — custa nada e
    // evita a fatura ficar esperando um ACH que nunca vem.
    if (event.type === 'checkout.session.expired') {
      const session = event.data.object as Stripe.Checkout.Session
      const inv = await faturaDaSessaoAch(db, session.id)
      if (inv) {
        await limparAchEmTransito(db, inv.id)
        await db.from('invoice_audit').insert({
          invoice_id: inv.id, action: 'ach_expirado',
          reason: 'o cliente não concluiu o débito em conta — a sessão do Stripe expirou',
          next: { session: session.id, valor: Number(inv.ach_valor || 0) },
        }).then(() => null, () => null)
        await db.from('plan_alerts').insert({
          plan_id: null, client_id: inv.client_id, type: 'ach_expirado',
          message: `🏦 O débito em conta da fatura ${inv.number} não foi concluído pelo cliente e a sessão expirou.`
            + ' A fatura voltou para a cobrança normal.',
        }).then(() => null, () => null)
      }
      return NextResponse.json({ received: true })
    }

    // ============ PAGAMENTO POR PAYMENTINTENT SOLTO ============
    // Sem sessão de Checkout e sem invoice do Stripe: é o caso do leitor de
    // cartão no balcão. Até aqui TODO recebimento chegava por
    // checkout.session.completed ou invoice.paid, então uma cobrança fora
    // desses dois caminhos seria aprovada no Stripe e a fatura nunca daria
    // baixa. Só age com metadata.invoice_id nosso.
    if (event.type === 'payment_intent.succeeded') {
      await handleIntentPago(db, stripe, event.data.object as Stripe.PaymentIntent)
      return NextResponse.json({ received: true })
    }

    // ============ COBRANÇA DE FATURA RECUSADA ============
    if (event.type === 'payment_intent.payment_failed') {
      const pi = event.data.object as Stripe.PaymentIntent
      const invoiceId = pi.metadata?.invoice_id
      if (invoiceId) {
        const motivo = (pi as any).last_payment_error?.message
          || (pi as any).last_payment_error?.decline_code
          || 'recusado pelo emissor'
        await db.from('invoice_audit').insert({
          invoice_id: invoiceId, action: 'stripe_declined',
          reason: String(motivo).slice(0, 400),
          next: { intent: pi.id, valor: Number(pi.amount || 0) / 100 },
        }).then(() => null, () => null)

        // Se JÁ havia recebimento deste intent, o dinheiro está voltando
        // (ACH devolvido depois de confirmado): desfaz o lançamento.
        const pago = await recebimentoDoObjeto(db, pi.id)
        if (pago) {
          await desfazerRecebimento(db, pago, {
            motivo: `cobrança desfeita: ${motivo}`, origem: 'ach_returned', detalhe: { intent: pi.id },
          })
          await avisarEquipe(db, pago.invoice_id, 'ach_returned', Number(pago.amount), String(motivo))
        }
      }
      return NextResponse.json({ received: true })
    }

    // ============ COBRANÇA CRIADA (rascunho, antes do débito) ============
    // A renovação do agendamento nasce em RASCUNHO e o Stripe a finaliza cerca
    // de uma hora depois: é a hora de cobrar só o que FALTA da parcela do
    // período (lib/recebimento-parcelado.ts). Parcela paga por fora → a
    // cobrança vai a zero, sem débito; parcela abatida → cai para o que falta.
    // Depende do evento `invoice.created` assinado no endpoint do Stripe. A
    // PRIMEIRA cobrança de um agendamento não passa por rascunho — por isso a
    // tela não deixa abater dela, e o finalized é a rede de segurança.
    if (event.type === 'invoice.created') {
      const invoice = event.data.object as Stripe.Invoice
      const subId = assinaturaDaInvoice(invoice)
      if (!subId) return NextResponse.json({ received: true, ignorado: 'invoice sem assinatura' })
      const plan = await planoDaCobranca(db, invoice, subId)
      if (!plan || plan.kind !== 'installment' || !plan.invoice_id) return NextResponse.json({ received: true })
      // Amarra em QUALQUER situação — inclusive a primeira cobrança, que já
      // nasce finalizada, e a de $0 (período de parcela paga antes do
      // agendamento): cobrança que fica sem amarrar faz a do período seguinte
      // pegar a parcela dela, e o cronograma inteiro escorrega uma posição.
      const destino = await amarrarCobrancaAParcela(db, plan.invoice_id, invoice.id as string)
      // Sem parcela: a cobrança sobrou — quem anula é o finalized. O abatimento
      // confere no Stripe se ela ainda é rascunho (o evento é uma foto).
      if (destino.acao !== 'sem_parcela') await abaterCobrancaDaParcela(db, stripe, plan, invoice, destino.seq)
      return NextResponse.json({ received: true })
    }

    // ============ PARCELA / MENSALIDADE PAGA ============
    // ============ FATURA EMITIDA (antes do débito) ============
    if (event.type === 'invoice.finalized') {
      const invoice = event.data.object as Stripe.Invoice
      const subId = assinaturaDaInvoice(invoice)
      if (!subId) return NextResponse.json({ received: true, ignorado: 'invoice sem assinatura' })
      const plan = await planoDaCobranca(db, invoice, subId)
      if (!plan) return NextResponse.json({ received: true, ignorado: 'plano não encontrado' })

      if (plan.kind === 'installment') {
        if (plan.invoice_id) {
          // A primeira parcela em aberto que ainda não tem invoice do Stripe
          // (antes o número vinha de paid_installments + 1, que erra assim que
          // uma parcela falha ou é quitada por fora). A amarração é
          // IDEMPOTENTE e leitura que falha LANÇA (500, o Stripe reenvia): o
          // evento repetido, ou o invoice.paid chegando antes, encontram a
          // parcela já amarrada — nunca viram "sem parcela" (lib/parcela-stripe.ts).
          const destino = await amarrarCobrancaAParcela(db, plan.invoice_id, invoice.id as string)
          // Cobrança de $0: período de parcela já paga (agendada como zero, ou
          // abatida a zero no rascunho). AMARRAR é o que importa — antes ela
          // saía daqui sem amarrar, e a do período seguinte pegava a parcela
          // dela. Não há nada a anular nem a conferir.
          if ((invoice.amount_due ?? 0) <= 0) return NextResponse.json({ received: true })
          if (destino.acao === 'sem_parcela') {
            // TODAS as parcelas já têm cobrança: esta sobrou (agendamento
            // antigo, de antes da amarração por período). Não representa
            // parcela nenhuma — anula ANTES do débito.
            await anularCobrancaSemParcela(db, stripe, plan, invoice)
          } else {
            // Rede de segurança do abatimento do rascunho: se a cobrança saiu
            // maior que o que falta da parcela do período, o invoice.created
            // não chegou (ou é a primeira cobrança, que não tem rascunho).
            await conferirCobrancaFinalizada(db, stripe, plan, invoice, destino.seq)
          }
        }
      } else {
        if ((invoice.amount_due ?? 0) <= 0) return NextResponse.json({ received: true })   // trial de $0
        const inv = await garantirFaturaDaMensalidade(db, plan, invoice)
        if (inv?.recemCriada) {
          // A fatura do mês vai ao cliente por E-MAIL e no portal, no idioma
          // dele, dizendo quando o débito sai e que não é preciso fazer nada.
          // Antes era só uma linha no portal, em português: quem não abre o
          // portal nunca via a fatura do contrato (decisão do sócio, 12/2026:
          // "enviado por e-mail sempre"). O resultado vai para a trilha
          // (`emailed`) e a rotina diária tenta de novo o que falhou.
          // `enviarAoCliente` não lança: o webhook não pode falhar por causa do e-mail.
          await enviarAoCliente(db, { ...inv, client_id: plan.client_id }, {
            acao: 'emailed', tom: 'debito', origem: 'mensalidade',
            extras: { debitoEm: vencimentoDaInvoice(invoice), referencia: inv.mesRef },
          })
        }
      }
      return NextResponse.json({ received: true })
    }

    // ============ FATURA CANCELADA NO PAINEL DO STRIPE ============
    // Anular a invoice lá não mexia em nada aqui: a fatura continuava em
    // aberto no financeiro, entrava no contas a receber e o cliente recebia
    // lembrete de uma cobrança que não existe mais.
    if (event.type === 'invoice.voided') {
      const invoice = event.data.object as Stripe.Invoice
      const { data: nossa } = await db.from('invoices')
        .select('id, number, status, total, paid_total, plan_id')
        .eq('stripe_invoice', invoice.id as string).maybeSingle()

      // Parcela: solta a amarra para que a cobrança possa ser refeita
      const { data: parcelas } = await db.from('invoice_installments')
        .select('invoice_id, seq, status').eq('stripe_invoice', invoice.id as string)
      for (const p of parcelas || []) {
        if (p.status === 'paid') continue          // já recebida: não se mexe
        await db.from('invoice_installments').update({
          status: 'scheduled', stripe_invoice: null,
          last_error: 'cobrança anulada no painel do Stripe',
        }).eq('invoice_id', p.invoice_id).eq('seq', p.seq)
        await db.from('invoice_audit').insert({
          invoice_id: p.invoice_id, action: 'stripe_invoice_voided',
          reason: `Parcela ${p.seq}: cobrança anulada no Stripe, voltou para o cronograma.`,
          next: { parcela: p.seq, stripeInvoice: invoice.id },
        }).then(() => null, () => null)
      }

      if (nossa) {
        if (Number(nossa.paid_total || 0) > 0) {
          // Dinheiro registrado e cobrança anulada: ninguém decide isso sozinho.
          await db.from('invoice_audit').insert({
            invoice_id: nossa.id, action: 'stripe_invoice_voided',
            reason: `Cobrança anulada no Stripe, mas há $${Number(nossa.paid_total).toFixed(2)} recebido nesta fatura — conferir à mão.`,
            next: { stripeInvoice: invoice.id, recebido: Number(nossa.paid_total) },
          }).then(() => null, () => null)
          await avisarEquipe(db, nossa.id, 'voided_com_pagamento', Number(nossa.paid_total), 'cobrança anulada no Stripe')
        } else if (nossa.status !== 'void') {
          await db.from('invoices').update({
            status: 'void', updated_at: new Date().toISOString(),
          }).eq('id', nossa.id)
          await db.from('invoice_audit').insert({
            invoice_id: nossa.id, action: 'stripe_invoice_voided',
            reason: 'Cobrança anulada no painel do Stripe: a fatura foi cancelada aqui também.',
            previous: { status: nossa.status }, next: { stripeInvoice: invoice.id },
          }).then(() => null, () => null)
          await avisarEquipe(db, nossa.id, 'voided', Number(nossa.total || 0), 'anulada no painel do Stripe')
        }
      }
      return NextResponse.json({ received: true })
    }

    if (event.type === 'invoice.paid') {
      const invoice = event.data.object as Stripe.Invoice
      const subId = assinaturaDaInvoice(invoice)
      if (!subId) return NextResponse.json({ received: true, ignorado: 'invoice sem assinatura' })

      const plan = await planoDaCobranca(db, invoice, subId)
      if (!plan) return NextResponse.json({ received: true, ignorado: 'plano não encontrado' })

      // Ignora invoices de $0 (trial do bookkeeping). No parcelamento, a de $0
      // é o período de uma parcela já paga: só AMARRA (idempotente), para a
      // cobrança seguinte não pegar a parcela dela — nada se lança.
      if ((invoice.amount_paid ?? 0) <= 0) {
        if (plan.kind === 'installment' && plan.invoice_id) {
          await amarrarCobrancaAParcela(db, plan.invoice_id, invoice.id as string)
        }
        return NextResponse.json({ received: true })
      }

      // Idempotência pelo ESTADO, não pelo evento: esta cobrança já entrou?
      // O Stripe reenvia eventos, e a equipe reenvia à mão para recuperar
      // cobrança perdida. Sem esta trava, cada reenvio somava +1 em
      // paid_installments — no parcelamento isso dá baixa numa parcela que
      // ninguém pagou e pode concluir o plano antes da hora.
      // Vale também para a baixa manual (Zelle/dinheiro): a fatura já quitada
      // barra o evento mesmo que o sinal paid_out_of_band não venha.
      if (await cobrancaJaRegistrada(db, plan, invoice)) {
        return NextResponse.json({ received: true, ignorado: 'cobrança já registrada' })
      }

      // Baixa manual nossa (Zelle, dinheiro): o dinheiro já está registrado.
      // O sinal não vem no payload — só na invoice buscada com expand.
      const foraDoStripe = pagaForaDoStripe(await comPagamentos(stripe, invoice))

      const isInstallment = plan.kind === 'installment'

      // Parcelamento: dá baixa PRIMEIRO na parcela certa (identificada pela
      // invoice do Stripe, não por contador) e só então reconta o total. Antes
      // o número era incrementado antes de saber em qual parcela se mexia.
      let paid = Number(plan.paid_installments || 0)
      if (isInstallment && plan.invoice_id && !foraDoStripe) {
        const parcela = await parcelaDaInvoice(db, plan, invoice)
        const pagoC = Math.round(Number(invoice.amount_paid ?? 0))
        // ESTE débito já mexeu na parcela? sincronizarParcela e
        // debitoAbaixoDaParcela gravam a invoice e o pagamento juntos; a
        // amarração e a falha de débito não gravam pagamento. Então é a entrega
        // repetida de um débito cujo lançamento não chegou a ser gravado (a
        // função caiu entre as duas escritas): lança agora e para. Refazer a
        // conta leria a parcela JÁ mexida — a abaixo do devido viraria excesso,
        // a quitada viraria cobrança a mais e a equipe reembolsaria parcela
        // legítima.
        const jaAplicado = !!parcela && parcela.stripeInvoice === invoice.id && !!parcela.stripeIntent
          && parcela.stripeIntent === intentDaInvoice(await comPagamentos(stripe, invoice))
        if (jaAplicado) {
          await relancarDebitoDaParcela(db, stripe, plan, invoice, pagoC)
        } else if (parcela && parcela.status !== 'paid') {
          // O débito contra o que FALTA da parcela (lib/recebimento-parcelado.ts):
          // maior — o abatimento do rascunho não aconteceu — e o excedente abate
          // do fim, como o pagamento a mais por fora; menor — um estorno devolveu
          // à parcela o que esta cobrança já tinha abatido — e a parcela fica em
          // aberto com o resto, que se recebe por fora.
          const debito = debitoNaParcela({ faltaCentavos: Math.round(Number(parcela.amount) * 100), pagoCentavos: pagoC })
          if (debito.tipo === 'falta') {
            await debitoAbaixoDaParcela(db, stripe, plan, invoice, parcela.seq, debito.resto)
          } else {
            const naoCabe = debito.tipo === 'excesso' ? await excedenteDoDebito(db, plan, invoice, parcela.seq, debito.excesso) : 0
            await sincronizarParcela(db, stripe, plan, invoice, parcela.seq, (pagoC - naoCabe) / 100)
            if (naoCabe > 0) await cobradoAMais(db, plan, invoice, naoCabe / 100)
          }
        } else {
          // Dinheiro DEBITADO para uma parcela que já estava paga (por fora) —
          // ou sem parcela nenhuma. O abatimento do rascunho e a anulação do
          // finalized não chegaram a tempo. Não se lança recebimento (seria
          // acima do saldo): isto é DEVOLUÇÃO, no painel do Stripe.
          if (parcela) await db.from('invoice_installments').update({ stripe_invoice: invoice.id })
            .eq('invoice_id', plan.invoice_id).eq('seq', parcela.seq).is('stripe_invoice', null)
          await cobradoAMais(db, plan, invoice)
        }
        paid = await recontarParcelas(db, plan)
      } else if (!foraDoStripe && !isInstallment) {
        paid = paid + 1
      }
      const finished = isInstallment && paid >= plan.installments

      if (!foraDoStripe) {
        await db.from('payment_plans').update({
          paid_installments: paid,
          status: finished ? 'completed' : 'active',
          updated_at: new Date().toISOString(),
        }).eq('id', plan.id)
      }

      // Regra do sócio (especificação): parcelamento é SEMPRE de uma fatura —
      // a parcela dá baixa na fatura de origem. Mensalidade (bookkeeping,
      // payroll, sales tax) é outra coisa: a fatura do mês já nasceu no
      // finalized (ou nasce agora) e aqui recebe a baixa.
      if (isInstallment) {
        if (!plan.invoice_id) await db.from('plan_alerts').insert({
          plan_id: plan.id, client_id: plan.client_id, type: 'sem_fatura',
          message: `Parcela ${paid}/${plan.installments} recebida de um parcelamento antigo, sem fatura de origem — registre o recebimento à mão no financeiro.`,
        }).then(() => null, () => null)
      } else if (!foraDoStripe) {
        await baixarMensalidade(db, stripe, plan, invoice)
      }

      if (finished) {
        await db.from('plan_alerts').insert({
          plan_id: plan.id, client_id: plan.client_id, type: 'completed',
          message: `Parcelamento concluído: ${paid}/${plan.installments} parcelas pagas.`,
        })
        if (plan.quote_id) {
          await db.from('quotes').update({
            status: 'paid',
            paid_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          }).eq('id', plan.quote_id)
        }
        await notifyClient(db, plan.client_id, '🎉 Todas as parcelas do seu plano foram quitadas. Obrigado!')
      }
      return NextResponse.json({ received: true })
    }

    // ============ FALHA DE DÉBITO ============
    if (event.type === 'invoice.payment_failed') {
      const invoice = event.data.object as Stripe.Invoice
      const subId = assinaturaDaInvoice(invoice)
      if (!subId) return NextResponse.json({ received: true })

      const plan = await planoDaCobranca(db, invoice, subId, '*, clients(name)')
      if (!plan) return NextResponse.json({ received: true, ignorado: 'plano não encontrado' })

      const clientName = (plan.clients as any)?.name || plan.client_id
      const amount = ((invoice.amount_due ?? 0) / 100).toFixed(2)
      const motivo = motivoDaFalha(await comPagamentos(stripe, invoice))
      // Se o Stripe vai tentar de novo, e quando, quem diz é a invoice do
      // evento — nunca esta mensagem. No débito em conta ele NÃO tenta por
      // padrão (lib/aviso-de-falha.ts).
      const proxima = novaTentativa((invoice as any).next_payment_attempt)

      await db.from('payment_plans').update({
        status: 'payment_failed', updated_at: new Date().toISOString(),
      }).eq('id', plan.id)

      let parcelaQueFalhou: number | null = null

      // A fatura fica EM ABERTO, com o motivo na trilha: dá para cobrar de
      // novo (billing/recharge) ou receber por fora e tirar da linha do Stripe.
      if (plan.kind === 'installment') {
        if (plan.invoice_id) {
          // Qual parcela falhou vem da invoice do Stripe, não de um contador:
          // se a 2ª falhou e a 3ª passou, o contador marcaria a errada.
          const alvo = await parcelaDaInvoice(db, plan, invoice)
          if (alvo && alvo.status === 'paid') {
            // A parcela do período já está paga por fora: a cobrança não devia
            // existir (o abatimento e a anulação não chegaram). Não se marca
            // falha numa parcela paga — anula-se a cobrança, que o Stripe ainda
            // tentaria de novo.
            await anularCobrancaSemParcela(db, stripe, plan, invoice,
              `a parcela ${alvo.seq} já está paga por fora e esta cobrança falhou`)
          } else if (alvo) {
            const { data: parcela } = await db.from('invoice_installments')
              .select('attempts').eq('invoice_id', plan.invoice_id).eq('seq', alvo.seq).maybeSingle()
            await db.from('invoice_installments').update({
              status: 'failed', attempts: Number(parcela?.attempts || 0) + 1,
              last_error: motivo.slice(0, 300), stripe_invoice: invoice.id,
            }).eq('invoice_id', plan.invoice_id).eq('seq', alvo.seq)
            await db.from('invoice_audit').insert({
              invoice_id: plan.invoice_id, action: 'charge_failed',
              next: { parcela: alvo.seq, valor: Number(amount), motivo, stripeInvoice: invoice.id, novaTentativa: proxima.data },
            }).then(() => null, () => null)
            parcelaQueFalhou = alvo.seq
          }
        }
      } else {
        const inv = await garantirFaturaDaMensalidade(db, plan, invoice)
        if (inv) await db.from('invoice_audit').insert({
          invoice_id: inv.id, action: 'charge_failed',
          next: { valor: Number(amount), motivo, stripeInvoice: invoice.id, novaTentativa: proxima.data },
        }).then(() => null, () => null)
      }

      const aviso = mensagensDaFalha({
        valor: Number(amount), cliente: clientName, motivo,
        oQue: plan.kind === 'installment' ? `parcela ${parcelaQueFalhou ?? '?'}/${plan.installments}` : `mensalidade: ${plan.description || 'bookkeeping'}`,
        proximaTentativa: (invoice as any).next_payment_attempt,
        tentativasFeitas: (invoice as any).attempt_count,
      })
      // Com a COBRANÇA do Stripe: cada tentativa grava um aviso, e a central
      // mostra só o mais novo de cada cobrança — e nenhum depois que ela é paga
      // (lib/alertas-de-cobranca.ts). Sem a cobrança, quatro tentativas viravam
      // quatro avisos que ficavam lá depois de o cliente pagar.
      const errAlerta = await gravarAlertaDeCobranca(db, {
        plan_id: plan.id, client_id: plan.client_id, type: 'payment_failed',
        message: aviso.equipe, stripe_invoice: (invoice.id as string) || null,
      })
      if (errAlerta) console.error('[webhook] alerta de débito que falhou:', errAlerta)

      await notifyClient(db, plan.client_id, aviso.cliente)
      return NextResponse.json({ received: true })
    }

    // ============ ASSINATURA ENCERRADA NO STRIPE ============
    // ============ SITUAÇÃO DA ASSINATURA MUDOU NO STRIPE ============
    // Com "Manage failed payments → mark the subscription as unpaid", é por
    // AQUI que o Stripe avisa que desistiu de cobrar — não por
    // subscription.paused nem por invoice.payment_failed. Sem tratar, o plano
    // ficava 'active' no nosso banco com a cobrança parada lá.
    //
    // O evento é emitido a cada alteração (metadata, item, preço), então só
    // agimos quando o STATUS mudou — previous_attributes diz isso.
    if (event.type === 'customer.subscription.updated') {
      const sub = event.data.object as Stripe.Subscription
      const antes = (event.data.previous_attributes as any)?.status
      if (!antes || antes === sub.status) return NextResponse.json({ received: true, ignorado: 'status não mudou' })

      const { data: plan } = await db.from('payment_plans')
        .select('id, status, kind, description, client_id, clients(name)')
        .eq('stripe_subscription_id', sub.id).maybeSingle()
      if (!plan) return NextResponse.json({ received: true })
      if (['completed', 'cancelled'].includes(plan.status)) return NextResponse.json({ received: true })

      const nome = (plan.clients as any)?.name || plan.client_id
      const servico = plan.description || plan.kind

      // 'unpaid': as tentativas acabaram e o Stripe NÃO vai cobrar de novo.
      // Diferente de 'past_due', em que ele ainda tenta.
      if (sub.status === 'unpaid') {
        await db.from('payment_plans').update({
          status: 'paused', updated_at: new Date().toISOString(),
        }).eq('id', plan.id)
        await db.from('plan_alerts').insert({
          plan_id: plan.id, client_id: plan.client_id, type: 'unpaid_by_stripe',
          message: `🛑 O Stripe esgotou as tentativas de cobrança de ${nome} (${servico}) e PAROU de cobrar. A fatura fica em aberto: cobre por fora (Zelle, cheque) ou peça ao cliente outro cartão/conta. Nada será debitado até resolver.`,
        }).then(() => null, () => null)
      } else if (sub.status === 'past_due') {
        await db.from('payment_plans').update({
          status: 'payment_failed', updated_at: new Date().toISOString(),
        }).eq('id', plan.id)
      } else if (sub.status === 'active' && ['paused', 'payment_failed'].includes(plan.status)) {
        // Voltou a ser cobrada: o cliente regularizou ou trocou o método
        await db.from('payment_plans').update({
          status: 'active', updated_at: new Date().toISOString(),
        }).eq('id', plan.id)
        await db.from('plan_alerts').insert({
          plan_id: plan.id, client_id: plan.client_id, type: 'resumed_by_stripe',
          message: `✅ A cobrança de ${nome} (${servico}) voltou a funcionar no Stripe.`,
        }).then(() => null, () => null)
      }

      await db.from('plan_audit').insert({
        plan_id: plan.id, action: 'stripe_status_changed',
        snapshot: { de: antes, para: sub.status, plano_antes: plan.status },
      }).then(() => null, () => null)
      return NextResponse.json({ received: true })
    }

    // ============ ASSINATURA PAUSADA PELO STRIPE ============
    // O Stripe pausa sozinho quando as tentativas de cobrança se esgotam
    // (Manage failed payments). Sem tratar, o plano continuava 'active' aqui
    // enquanto o débito tinha parado lá — ninguém percebia até o cliente
    // reclamar. A volta é automática: o próximo invoice.paid põe em 'active'.
    if (event.type === 'customer.subscription.paused') {
      const sub = event.data.object as Stripe.Subscription
      const { data: plan } = await db.from('payment_plans')
        .select('id, status, kind, description, client_id, clients(name)')
        .eq('stripe_subscription_id', sub.id).maybeSingle()
      if (plan && !['completed', 'cancelled', 'paused'].includes(plan.status)) {
        await db.from('payment_plans').update({
          status: 'paused', updated_at: new Date().toISOString(),
        }).eq('id', plan.id)
        const nome = (plan.clients as any)?.name || plan.client_id
        await db.from('plan_alerts').insert({
          plan_id: plan.id, client_id: plan.client_id, type: 'paused_by_stripe',
          message: `⏸️ O Stripe pausou a cobrança de ${nome} (${plan.description || plan.kind}) — as tentativas de débito se esgotaram. Nada será cobrado até resolver: fale com o cliente e cobre pela fatura em aberto.`,
        }).then(() => null, () => null)
      }
      return NextResponse.json({ received: true })
    }

    if (event.type === 'customer.subscription.deleted') {
      const sub = event.data.object as Stripe.Subscription
      const { data: plan } = await db.from('payment_plans')
        .select('id, status, kind, description, installments, paid_installments, client_id, clients(name)')
        .eq('stripe_subscription_id', sub.id).maybeSingle()
      if (plan && !['completed','cancelled'].includes(plan.status)) {
        const done = plan.kind === 'installment' && plan.paid_installments >= plan.installments
        await db.from('payment_plans').update({
          status: done ? 'completed' : 'cancelled',
          updated_at: new Date().toISOString(),
        }).eq('id', plan.id)
        // Cancelamento vindo do Stripe (fim das tentativas, ação manual no
        // painel) não passou pela equipe: sem aviso, um contrato de cliente
        // sumia em silêncio.
        if (!done) {
          const nome = (plan.clients as any)?.name || plan.client_id
          await db.from('plan_alerts').insert({
            plan_id: plan.id, client_id: plan.client_id, type: 'cancelled_by_stripe',
            message: `⚠️ A assinatura de ${nome} (${plan.description || plan.kind}) foi ENCERRADA no Stripe e o contrato ficou cancelado aqui. Se não foi combinado, refaça o contrato com o cliente.`,
          }).then(() => null, () => null)
        }
      }
      return NextResponse.json({ received: true })
    }

    return NextResponse.json({ received: true })
  } catch (err) {
    console.error('Webhook processing error:', err)
    return NextResponse.json({ error: (err as Error).message }, { status: 500 })
  }
}

// ---------- handlers ----------

/** Fatura do módulo financeiro quitada pelo Stripe (cartão, Klarna ou ACH) */
/**
 * Forma realmente usada, lida do PaymentIntent. A sessão pode oferecer
 * cartão, ACH e Klarna juntos; a lista oferecida não diz o que o cliente
 * escolheu — só o método do pagamento diz.
 */
async function formaDoPagamento(stripe: Stripe, session: Stripe.Checkout.Session): Promise<'card' | 'ach' | 'klarna'> {
  try {
    const piId = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id
    if (piId) {
      const pi = await stripe.paymentIntents.retrieve(piId, { expand: ['payment_method'] })
      const tipo = (pi.payment_method as Stripe.PaymentMethod | null)?.type
      if (tipo === 'klarna') return 'klarna'
      if (tipo === 'us_bank_account') return 'ach'
      if (tipo) return 'card'
    }
  } catch (e) {
    console.error('formaDoPagamento:', (e as Error).message)
  }
  // Sem PaymentIntent legível: só confia na lista quando ela tem uma forma só
  const tipos = (session as any).payment_method_types as string[] | undefined
  if (tipos?.length === 1) return tipos[0] === 'klarna' ? 'klarna' : tipos[0] === 'us_bank_account' ? 'ach' : 'card'
  return 'card'
}

async function handleFaturaPaga(db: ReturnType<typeof adminDb>, stripe: Stripe, session: Stripe.Checkout.Session) {
  const meta = session.metadata ?? {}
  const invoiceId = meta.invoice_id
  if (!invoiceId) return

  const { data: inv } = await db.from('invoices')
    .select('id, client_id, number, total, paid_total, stripe_invoice').eq('id', invoiceId).maybeSingle()
  if (!inv) return

  // ACH: o 'completed' chega com o débito ainda em processamento. O dinheiro
  // é confirmado depois por async_payment_succeeded — aí sim entra como pago.
  if (session.payment_status !== 'paid') {
    const valor = Number(session.amount_total || 0) / 100
    // A fatura passa a SABER que há dinheiro a caminho. Sem isso ela era
    // indistinguível de uma não paga: cobrava lembrete e aceitava baixa
    // manual, que viraria recebimento em dobro quando o ACH caísse.
    await marcarAchEmTransito(db, inv.id, session.id, valor)
    await db.from('invoice_audit').insert({
      invoice_id: inv.id, action: 'stripe_processing',
      next: { session: session.id, valor, status: session.payment_status },
    }).then(() => null, () => null)
    await notifyClient(db, inv.client_id,
      `🏦 Recebemos o pedido de débito em conta da fatura ${inv.number}. O banco leva alguns dias para confirmar; avisamos aqui quando entrar.`)
    return
  }

  // Chegou pago: se havia trânsito marcado nesta fatura, ele terminou aqui
  await limparAchEmTransito(db, inv.id)

  // Idempotência. Duas coisas de uma vez:
  //  - o Stripe reenvia o evento se não confirmarmos;
  //  - o MESMO pagamento chega por dois eventos, checkout.session.completed e
  //    payment_intent.succeeded, SEM ORDEM GARANTIDA. Olhar só a sessão fazia
  //    o recebimento entrar duas vezes quando o intent chegava primeiro.
  // Por isso a busca cobre a sessão E o intent, nas duas colunas.
  const piId = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id
  const filtro = filtroDeRecebimento(session.id, piId)
  if (!filtro) return
  const { data: jaTem } = await db.from('invoice_payments').select('id').or(filtro).limit(1)
  if (jaTem?.length) return

  const forma = await formaDoPagamento(stripe, session)
  const viaKlarna = forma === 'klarna'

  await db.from('invoice_payments').insert({
    invoice_id: inv.id,
    client_id: inv.client_id,
    amount: Math.round(Number(session.amount_total || 0)) / 100,
    // Klarna paga integralmente à firma: registra como financiada
    method: viaKlarna ? 'external' : forma === 'ach' ? 'ach' : 'card',
    financier: viaKlarna ? 'Klarna' : null,
    reference: (typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id) || session.id,
    stripe_object: session.id,
    received_at: new Date().toISOString(),
  })

  if (viaKlarna) {
    await db.from('invoices').update({ payment_plan: 'financed', financier: 'Klarna', updated_at: new Date().toISOString() })
      .eq('id', inv.id).then(() => null, () => null)
  }

  await db.from('invoice_audit').insert({
    invoice_id: inv.id, action: 'stripe_paid',
    next: { valor: Number(session.amount_total || 0) / 100, session: session.id, forma, klarna: viaKlarna },
  }).then(() => null, () => null)

  await depoisDoRecebimento(db, stripe, inv)
}

/**
 * O que acontece DEPOIS de todo recebimento vindo do Stripe, seja ele de uma
 * sessão de Checkout (portal, link da equipe) ou de um PaymentIntent solto
 * (leitor de cartão no balcão). Estava escrito só dentro do caminho do
 * Checkout; o dia em que outro caminho registrasse pagamento, nada disto
 * aconteceria.
 */
async function depoisDoRecebimento(
  db: ReturnType<typeof adminDb>, stripe: Stripe, inv: any,
) {
  // Fatura de mensalidade paga pelo portal: a invoice da assinatura no Stripe
  // ainda está em aberto e voltaria a cobrar — sai da linha de cobrança.
  if (inv.stripe_invoice) await tirarDaLinhaDeCobranca(stripe, inv.stripe_invoice)

  // Fatura PARCELADA quitada de uma vez (cartão, Klarna ou ACH): é quitação
  // antecipada. Sem encerrar o parcelamento, a fatura fechava e o débito
  // continuava correndo no Stripe — cobrança em dobro, e sem saída pela tela,
  // porque quitar de novo seria recusado por "valor acima do saldo".
  const { data: depois } = await db.from('invoices')
    .select('total, paid_total').eq('id', inv.id).maybeSingle()
  const quitou = depois && Number(depois.paid_total || 0) >= Number(depois.total || 0)
  if (quitou) {
    const plano = await parcelamentoVivo(db, inv.id)
    if (plano) {
      const r = await encerrarParcelamento(db, stripe, plano, inv.id, { motivo: 'quitacao' })
      await db.from('invoice_audit').insert({
        invoice_id: inv.id, action: 'installment_closed_by_payment',
        next: { planId: plano.id, stripe_ok: r.stripeOk, parcelas_fechadas: r.parcelasFechadas },
      }).then(() => null, () => null)
    }
  }

  await notifyClient(db, inv.client_id,
    `✅ Pagamento da fatura ${inv.number} confirmado. Obrigado! 🙏`)
}

/** Forma real de um PaymentIntent solto (sem sessão de Checkout). */
async function formaDoIntent(stripe: Stripe, pi: Stripe.PaymentIntent): Promise<'card' | 'ach' | 'klarna'> {
  try {
    const tipo = typeof pi.payment_method === 'string'
      ? (await stripe.paymentIntents.retrieve(pi.id, { expand: ['payment_method'] })
          .then(x => (x.payment_method as Stripe.PaymentMethod | null)?.type))
      : (pi.payment_method as Stripe.PaymentMethod | null)?.type
    if (tipo === 'klarna') return 'klarna'
    if (tipo === 'us_bank_account') return 'ach'
    // 'card_present' (leitor de balcão) também é cartão
    if (tipo) return 'card'
  } catch (e) {
    console.error('formaDoIntent:', pi.id, (e as Error).message)
  }
  return 'card'
}

/**
 * Pagamento que entrou por um PaymentIntent SOLTO — sem sessão de Checkout e
 * sem invoice do Stripe. É o caso do leitor de cartão no balcão.
 *
 * Só age quando o intent carrega `metadata.invoice_id` NOSSO: assinatura,
 * mensalidade e parcelamento têm caminho próprio (`invoice.paid`), e mexer
 * neles aqui daria baixa em dobro.
 */
async function handleIntentPago(
  db: ReturnType<typeof adminDb>, stripe: Stripe, pi: Stripe.PaymentIntent,
) {
  const invoiceId = pi.metadata?.invoice_id
  if (!invoiceId) return

  const { data: inv } = await db.from('invoices')
    .select('id, client_id, number, total, paid_total, status, stripe_invoice')
    .eq('id', invoiceId).maybeSingle()
  if (!inv) {
    console.error('handleIntentPago: fatura do metadata não existe', invoiceId, pi.id)
    return
  }

  // Idempotência por ESTADO: o mesmo intent já virou recebimento? O Checkout
  // grava o intent em `reference`, então as duas colunas precisam ser olhadas.
  const filtro = filtroDeRecebimento(pi.id)
  if (!filtro) return
  const { data: jaTem } = await db.from('invoice_payments').select('id').or(filtro).limit(1)
  if (jaTem?.length) return

  const forma = await formaDoIntent(stripe, pi)
  const viaKlarna = forma === 'klarna'
  const valor = Math.round(Number(pi.amount_received || pi.amount || 0)) / 100
  if (valor <= 0) return

  const { error } = await db.from('invoice_payments').insert({
    invoice_id: inv.id,
    client_id: inv.client_id,
    amount: valor,
    method: viaKlarna ? 'external' : forma === 'ach' ? 'ach' : 'card',
    financier: viaKlarna ? 'Klarna' : null,
    reference: pi.id,
    stripe_object: pi.id,
    received_at: new Date().toISOString(),
  })
  if (error) { console.error('handleIntentPago:', pi.id, error.message); return }

  // Débito em conta que estava a caminho nesta fatura terminou aqui
  await limparAchEmTransito(db, inv.id)

  await db.from('invoice_audit').insert({
    invoice_id: inv.id, action: 'stripe_paid',
    next: { valor, intent: pi.id, forma, origem: pi.metadata?.origem || 'payment_intent' },
  }).then(() => null, () => null)

  await depoisDoRecebimento(db, stripe, inv)
}

/** Marca a invoice do Stripe como paga fora dele: para de tentar cobrar. */
async function tirarDaLinhaDeCobranca(stripe: Stripe, stripeInvoice: string) {
  try {
    await stripe.invoices.pay(stripeInvoice, { paid_out_of_band: true })
  } catch (e) {
    console.error('paid_out_of_band:', (e as Error).message)
  }
}

async function handleQuotePaid(db: ReturnType<typeof adminDb>, session: Stripe.Checkout.Session) {
  const { quoteId, clientId } = session.metadata ?? {}
  if (!quoteId || !clientId) return

  const paidAt = new Date(session.created * 1000)
  const queueDate = getQueueDate(paidAt)

  await db.from('quotes').update({
    status: 'paid',
    stripe_payment_intent: session.payment_intent as string,
    paid_at: paidAt.toISOString(),
    payment_queued_for: queueDate,
    updated_at: new Date().toISOString(),
  }).eq('id', quoteId)

  await db.from('clients').update({ stage: 'In Preparation', updated_at: new Date().toISOString() })
    .eq('id', clientId).in('stage', ['Onboarding','Gathering Docs'])

  const queueDateFmt = new Date(`${queueDate}T12:00:00Z`).toLocaleDateString('en-US', { weekday:'long', month:'long', day:'numeric' })
  await notifyClient(db, clientId, `✅ Pagamento confirmado! Sua declaração entrou na fila de trabalho para **${queueDateFmt}**. Obrigado pela confiança! 🙏`)
}

async function handleInstallmentEntry(
  db: ReturnType<typeof adminDb>, stripe: Stripe,
  session: Stripe.Checkout.Session, planId: string,
) {
  const { data: plan } = await db.from('payment_plans').select('*').eq('id', planId).single()
  if (!plan) return

  const pag = await pagamentoDaSessao(stripe, session)
  const entryPaidAt = pag.quando || new Date(session.created * 1000)
  const pago = session.payment_status === 'paid'

  // Esta sessão já está no livro? Só se pergunta com fatura, e só pela
  // entrada que está com a firma (a devolvida decide antes).
  let noLivro = false
  if (plan.invoice_id && pago && !(pag.devolvido > 0) && !pag.contestado) {
    const filtro = filtroDeRecebimento(session.id, pag.intent)
    const { data: ja, error: errJa } = filtro
      ? await db.from('invoice_payments').select('id').or(filtro).limit(1)
      : { data: [] as any[], error: null }
    if (errJa) throw new Error(`não deu para conferir a entrada: ${errJa.message}`)
    noLivro = !!ja?.length
  }

  // A decisão é pura e tem a tabela inteira em teste
  // (decidirEntradaDoWebhook, lib/agendamento-parcelas.ts). O evento volta:
  // o Stripe reenvia, e o painel deixa reenviar à mão. Antes a única guarda
  // era "já está ativo" — e um evento antigo reativava o plano CANCELADO e
  // agendava as parcelas de um acordo desfeito.
  const decisao = decidirEntradaDoWebhook({
    status: String(plan.status), pago, devolvido: pag.devolvido, contestado: pag.contestado,
    comFatura: !!plan.invoice_id, noLivro, entradaRegistrada: !!plan.entry_paid_at,
  })
  if (decisao.acao === 'nada') return

  // Débito em conta (ACH): o 'completed' chega com o dinheiro ainda em trânsito.
  // Ativar aqui criaria o agendamento e lançaria uma entrada que pode ser
  // devolvida dias depois. Esperamos o async_payment_succeeded.
  if (decisao.acao === 'aguardar_banco') {
    await db.from('plan_audit').insert({
      plan_id: planId, action: 'entry_processing',
      snapshot: { session: session.id, status: session.payment_status, valor: Number(session.amount_total || 0) / 100 },
    }).then(() => null, () => null)
    await notifyClient(db, plan.client_id,
      '🏦 Recebemos o pedido de débito em conta da entrada. O banco leva alguns dias para confirmar; assim que entrar, o parcelamento começa e avisamos aqui.')
    return
  }

  if (decisao.acao === 'alertar') {
    const valor = `$${pag.valor.toFixed(2)}`
    const motivo = decisao.tipo === 'entrada_devolvida'
      ? `a entrada (${valor}, sessão ${session.id}) foi paga e depois ${pag.contestado ? 'CONTESTADA' : `DEVOLVIDA ($${pag.devolvido.toFixed(2)})`} no Stripe — as parcelas NÃO foram agendadas: não há entrada com a firma`
      : decisao.tipo === 'entrada_em_plano_encerrado'
      ? `o cliente pagou ${valor} (sessão ${session.id}) num parcelamento já ${plan.status === 'completed' ? 'CONCLUÍDO' : 'CANCELADO'} — nada foi lançado nem agendado`
      // Enquanto o agendamento travava, o portal seguia oferecendo "pagar a
      // entrada", e o cliente podia pagar de novo. Esse dinheiro não é da
      // fatura — é estorno.
      : `o cliente pagou a entrada DE NOVO (${valor}, sessão ${session.id}) e o parcelamento já tinha entrada`
    await falhaNoParcelamento(db, plan, decisao.tipo, motivo)
    return
  }

  // 1. A ENTRADA PRIMEIRO. O dinheiro já entrou: lançá-lo não pode depender
  //    do agendamento dar certo. Era o que acontecia — o agendamento falhava
  //    e a entrada paga nunca chegava à fatura (que seguia com o valor
  //    inteiro em aberto, e o portal oferecia pagar a entrada de novo).
  if (plan.invoice_id && Number(plan.entry_amount) > 0) {
    const r = await lancarRecebimentoStripe(db, {
      invoiceId: plan.invoice_id, clientId: plan.client_id, valor: round2(Number(plan.entry_amount)),
      metodo: metodoDoTipo(pag.tipo), referencia: pag.intent, objetoStripe: session.id, recebidoEm: entryPaidAt,
    })
    // Não entrou no livro: NÃO agenda. Se o banco recusou (fatura já quitada
    // por outro caminho, por exemplo), agendar cobraria parcelas que ninguém
    // deve; se foi passageiro, o Stripe reenvia e a próxima tentativa lança.
    // E entry_paid_at fica vazio: é ele que diz "esta entrada já entrou", e
    // marcá-lo aqui faria o reenvio desta MESMA sessão parecer entrada em dobro.
    if (r.ok === false) {
      await falhaNoParcelamento(db, plan, 'entrada_nao_lancada',
        `a entrada foi paga e NÃO entrou na fatura (${r.motivo}) — as parcelas não foram agendadas`)
      throw new Error(`entrada não lançada: ${r.motivo}`)
    }
  }
  if (!plan.entry_paid_at) {
    await db.from('payment_plans').update({
      entry_paid_at: entryPaidAt.toISOString(), updated_at: new Date().toISOString(),
    }).eq('id', planId)
  }

  // 2. As parcelas. Data da 1ª: a acordada no plano tem prioridade sobre a
  //    derivada da data em que a entrada foi paga.
  const freq = plan.frequency as Frequency
  const startDate = plan.next_charge_date
    ? new Date(`${plan.next_charge_date}T12:00:00Z`)
    : firstInstallmentDate(entryPaidAt, freq)
  const ag = await agendarOuAvisar(db, stripe, plan, pag.paymentMethod, startDate)

  await db.from('payment_plans').update({
    status: 'active',
    entry_paid_at: entryPaidAt.toISOString(),
    stripe_schedule_id: ag.schedule.id,
    stripe_subscription_id: (ag.schedule.subscription as string) || null,
    next_charge_date: ag.inicio.toISOString().slice(0, 10),
    updated_at: new Date().toISOString(),
  }).eq('id', planId)

  const firstFmt = ag.inicio.toLocaleDateString('pt-BR', { day:'2-digit', month:'long', year:'numeric', timeZone:'America/New_York' })
  await notifyClient(db, plan.client_id,
    `✅ Entrada confirmada! Seu parcelamento está ativo: ${plan.installments} parcela(s) de $${Number(plan.installment_amount).toFixed(2)}, primeira cobrança em ${firstFmt}, débito automático. Obrigado! 🙏`)
}

/**
 * Agenda as parcelas (lib/agendamento-parcelas.ts) e, se não der, AVISA:
 * trilha e alerta à equipe, e o erro volta ao Stripe para ele tentar de novo
 * (falha passageira se resolve sozinha no reenvio). A que não se resolve tem
 * "Conferir pagamento e agendar" em Financeiro → Parcelamentos. Antes era um
 * console.error e mais nada — e o parcelamento ficava parado sem ninguém saber.
 */
async function agendarOuAvisar(
  db: ReturnType<typeof adminDb>, stripe: Stripe, plan: any, paymentMethod: string | null, desejada: Date,
) {
  try {
    // Com fatura, as fases saem do CRONOGRAMA, parcela por parcela: a paga
    // por fora vira um período de zero e a abatida, o que falta. Cada período
    // continua sendo o da sua parcela (lib/parcela-stripe.ts).
    let conta: ReturnType<typeof fasesDosValores>
    if (plan.invoice_id) {
      const { data: linhas, error: errLinhas } = await db.from('invoice_installments')
        .select('seq, amount, status').eq('invoice_id', plan.invoice_id).order('seq')
      if (errLinhas) throw new Error(`cronograma: ${errLinhas.message}`)
      conta = fasesDosValores({ frequencia: plan.frequency, valores: (linhas || []).map((l: any) => emAberto(l) ? l.amount : 0) })
    } else {
      conta = fasesDoParcelamento({
        frequencia: plan.frequency, parcelas: plan.installments, valorParcela: plan.installment_amount,
        restante: Number(plan.total) - Number(plan.entry_amount || 0),
      })
    }
    if ('erro' in conta) throw new Error(conta.erro)
    return await agendarParcelas(stripe, plan, conta, paymentMethod || '', desejada)
  } catch (e) {
    await falhaNoParcelamento(db, plan, 'agendamento_falhou', `as parcelas NÃO foram agendadas no Stripe: ${(e as Error).message}`)
    throw e
  }
}

/** O que a equipe faz em cada caso. O agendar não serve a todos: na entrada devolvida ele recusa. */
const O_QUE_FAZER: Record<string, string> = {
  entrada_em_dobro: 'Estorne o pagamento a mais no painel do Stripe (Refund).',
  entrada_devolvida: 'Não há entrada com a firma: cancele o parcelamento em Financeiro → Parcelamentos e, se for o caso, faça outro acordo.',
  entrada_em_plano_encerrado: 'Confira no painel do Stripe: estorne, ou lance o recebimento à mão se o valor é devido.',
}
const AGENDAR = 'Abra Financeiro → Parcelamentos → "Conferir pagamento e agendar".'

/**
 * O parcelamento travou: trilha e alerta à equipe, UM por plano por dia — o
 * Stripe reenvia o evento várias vezes, e cada reenvio não pode virar alerta.
 */
async function falhaNoParcelamento(db: ReturnType<typeof adminDb>, plan: any, tipo: string, motivo: string) {
  console.error('[parcelamento]', plan.id, motivo)
  const dia = new Date().toISOString().slice(0, 10)
  const { count } = await db.from('plan_audit')
    .select('id', { count: 'exact', head: true })
    .eq('plan_id', plan.id).eq('action', tipo).gte('created_at', `${dia}T00:00:00Z`)
  if ((count ?? 0) > 0) return
  await db.from('plan_audit').insert({ plan_id: plan.id, action: tipo, snapshot: { motivo } })
    .then(() => null, () => null)
  await db.from('plan_alerts').insert({
    plan_id: plan.id, client_id: plan.client_id, type: tipo,
    message: `🛑 ${plan.description || 'Parcelamento'}: ${motivo}. ${O_QUE_FAZER[tipo] || AGENDAR}`,
  }).then(() => null, () => null)
}

/** Parcelamento de fatura SEM entrada: nada foi cobrado, só o mandato colhido. */
async function handleInstallmentSetup(
  db: ReturnType<typeof adminDb>, stripe: Stripe,
  session: Stripe.Checkout.Session, planId: string,
) {
  const { data: plan } = await db.from('payment_plans').select('*').eq('id', planId).single()
  // Só o plano que ESPERA o cliente se põe a cobrar. Ativo é reenvio; o que
  // já andou (parcela recusada, pausado) ou acabou (cancelado, concluído)
  // não volta a agendar por um evento antigo — era o que acontecia com a
  // guarda "só o ativo": o plano cancelado era reativado.
  if (!plan || !ESPERANDO_O_CLIENTE.includes(String(plan.status))) return

  const pag = await pagamentoDaSessao(stripe, session)
  if (!pag.paymentMethod) return

  const desejada = plan.next_charge_date
    ? new Date(`${plan.next_charge_date}T12:00:00Z`)
    : new Date()

  const ag = await agendarOuAvisar(db, stripe, plan, pag.paymentMethod, desejada)

  await db.from('payment_plans').update({
    status: 'active',
    stripe_schedule_id: ag.schedule.id,
    stripe_subscription_id: (ag.schedule.subscription as string) || null,
    next_charge_date: ag.inicio.toISOString().slice(0, 10),
    updated_at: new Date().toISOString(),
  }).eq('id', planId)

  const fmt = ag.inicio.toLocaleDateString('pt-BR', { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'America/New_York' })
  await notifyClient(db, plan.client_id,
    `✅ Débito automático autorizado! ${plan.installments} parcela(s) de $${Number(plan.installment_amount).toFixed(2)}, primeira em ${fmt}. Nada foi cobrado agora. Obrigado! 🙏`)
}

/**
 * Lança um recebimento na fatura, sem duplicar se o evento for reenviado. A
 * regra mora em lib/recebimento-stripe.ts (procura por TODAS as chaves do
 * pagamento), a mesma que a equipe usa ao agendar um parcelamento travado.
 */
async function lancarRecebimento(
  db: ReturnType<typeof adminDb>, invoiceId: string, clientId: string,
  valor: number, metodo: string, referencia: string | null, objetoStripe: string,
) {
  const r = await lancarRecebimentoStripe(db, { invoiceId, clientId, valor, metodo, referencia, objetoStripe })
  if (r.ok === false) console.error('[recebimento]', invoiceId, objetoStripe, r.motivo)
}

/** Descobre o método do pagamento no Stripe. Cai em 'card' se não conseguir. */
async function metodoDoPagamento(stripe: Stripe, invoice: Stripe.Invoice): Promise<string> {
  try {
    const cheia = await comPagamentos(stripe, invoice)
    // Método REAL, do PaymentIntent expandido. A lista payment_method_types da
    // invoice só diz o que foi OFERECIDO (aqui vem sempre card + us_bank_account).
    for (const p of (cheia?.payments?.data || [])) {
      const pi = p?.payment?.payment_intent
      // O intent expandido traz payment_method como id (string) na maioria
      // dos casos; só serve aqui quando veio como objeto.
      const t = (pi && typeof pi === 'object' && typeof pi.payment_method === 'object' && pi.payment_method?.type) || null
      if (t) return t === 'us_bank_account' ? 'ach' : 'card'
    }
    const piId = intentDaInvoice(cheia)
    if (!piId) return 'card'
    const pi = await stripe.paymentIntents.retrieve(piId, { expand: ['payment_method'] })
    const t = (pi.payment_method as Stripe.PaymentMethod | null)?.type || (pi.payment_method_types || [])[0]
    return t === 'us_bank_account' ? 'ach' : 'card'
  } catch {
    return 'card'
  }
}

/** Parcela paga: baixa a linha do cronograma e lança o recebimento na fatura. */
/**
 * Duas assinaturas para o mesmo plano: cancela a que acabou de nascer e mantém
 * a que já estava registrada. Não é escolha de estilo — as duas cobram, e
 * deixar a antiga sem registro significa cobrança mensal invisível no caixa do
 * cliente. Se o cancelamento falhar, o alerta diz para fazer à mão: nunca
 * ficamos em silêncio sobre assinatura duplicada.
 */
async function cancelarAssinaturaDuplicada(
  db: ReturnType<typeof adminDb>, stripe: Stripe, plano: any, duplicada: string,
) {
  let cancelou = false
  try {
    await stripe.subscriptions.cancel(duplicada)
    cancelou = true
  } catch (e) {
    console.error('cancelar assinatura duplicada:', duplicada, (e as Error).message)
  }
  await db.from('plan_audit').insert({
    plan_id: plano.id, action: 'duplicate_subscription',
    snapshot: { mantida: plano.stripe_subscription_id, duplicada, cancelada: cancelou },
  }).then(() => null, () => null)
  await db.from('plan_alerts').insert({
    plan_id: plano.id, client_id: plano.client_id, type: 'assinatura_duplicada',
    message: cancelou
      ? `O cliente concluiu o cadastro do débito duas vezes em ${plano.description || 'um serviço recorrente'}: a segunda assinatura (${duplicada}) foi CANCELADA no Stripe e vale a primeira (${plano.stripe_subscription_id}). Confira se não houve cobrança em dobro.`
      : `🛑 Duas assinaturas ativas para ${plano.description || 'um serviço recorrente'}: ${plano.stripe_subscription_id} e ${duplicada}. NÃO consegui cancelar a segunda — cancele no painel do Stripe, senão o cliente é cobrado em dobro.`,
  }).then(() => null, () => null)
}

async function sincronizarParcela(
  db: ReturnType<typeof adminDb>, stripe: Stripe,
  plan: any, invoice: Stripe.Invoice, seq: number, valorLancado?: number,
) {
  const valor = round2(valorLancado ?? (invoice.amount_paid ?? 0) / 100)
  const metodo = await metodoDoPagamento(stripe, invoice)

  const intent = intentDaInvoice(await comPagamentos(stripe, invoice))
  const { data: atual } = await db.from('invoice_installments')
    .select('status').eq('invoice_id', plan.invoice_id).eq('seq', seq).maybeSingle()
  if (atual?.status === 'paid') return   // baixa manual já feita (Zelle/dinheiro)
  await db.from('invoice_installments').update({
    status: 'paid',
    paid_at: new Date().toISOString(),
    stripe_intent: intent,
    stripe_invoice: invoice.id,
  }).eq('invoice_id', plan.invoice_id).eq('seq', seq)

  await lancarRecebimento(db, plan.invoice_id, plan.client_id, valor, metodo, intent, invoice.id as string)
}

/**
 * Invoice do Stripe que não representa parcela nenhuma do cronograma: a régua
 * gerou uma cobrança a mais porque alguma parcela foi liquidada por fora.
 * Anula ANTES do débito. É o fecho de "paga em cash, o Stripe cobra uma a
 * menos" (lib/parcelamento.ts). Se não der para anular, a equipe é avisada
 * para fazê-lo no painel antes do débito.
 */
async function anularCobrancaSemParcela(db: any, stripe: Stripe, plan: any, invoice: Stripe.Invoice,
  porque = 'o cronograma não tem parcela para esta cobrança') {
  const valor = round2((invoice.amount_due ?? 0) / 100)
  let anulada = false
  try { await stripe.invoices.voidInvoice(invoice.id as string); anulada = true }
  catch (e) {
    console.error('anularCobrancaSemParcela:', (e as Error).message)
    // Antes de alarmar, pergunta ao Stripe em que pé ela está. A entrega
    // repetida do evento encontra a invoice JÁ anulada pela primeira — não é
    // falha, e o alerta "não consegui anular" mandaria anular o que já está
    // anulado. A que já foi debitada não se anula mais: quem trata é o
    // invoice.paid (cobrado a mais, com o reembolso).
    let situacao: string | null = null
    try { situacao = (await stripe.invoices.retrieve(invoice.id as string)).status ?? null } catch { /* fica o alerta */ }
    if (situacao === 'void' || situacao === 'paid') return
  }
  await db.from('invoice_audit').insert({
    invoice_id: plan.invoice_id, action: 'stripe_invoice_voided',
    reason: anulada
      ? `Cobrança ${invoice.id} ($${valor.toFixed(2)}) anulada antes do débito: ${porque}.`
      : `Cobrança ${invoice.id} ($${valor.toFixed(2)}): ${porque}, e NÃO consegui anular — anule no painel do Stripe antes do débito.`,
    next: { stripeInvoice: invoice.id, anulada, valor },
  }).then(() => null, () => null)
  if (!anulada) await db.from('plan_alerts').insert({
    plan_id: plan.id, client_id: plan.client_id, type: 'cobranca_a_mais',
    message: `🛑 O Stripe gerou a cobrança ${invoice.id} de $${valor.toFixed(2)}: ${porque}, e NÃO consegui anular. Anule no painel do Stripe antes do débito, senão o cliente paga duas vezes.`,
  }).then(() => null, () => null)
}

/**
 * Débito que ACONTECEU sem parcela em aberto: o cliente pagou duas vezes.
 * Nada se lança (seria recebimento acima do saldo); a equipe reembolsa no
 * painel do Stripe, e a trilha da fatura guarda o porquê.
 */
async function cobradoAMais(db: any, plan: any, invoice: Stripe.Invoice, aDevolver?: number) {
  const valor = round2(aDevolver ?? (invoice.amount_paid ?? 0) / 100)
  await db.from('invoice_audit').insert({
    invoice_id: plan.invoice_id, action: 'stripe_paid',
    reason: `COBRADO A MAIS: $${valor.toFixed(2)} de ${invoice.id} sem parcela a receber no cronograma — a parcela já estava paga por fora. Reembolse no painel do Stripe.`,
    next: { stripeInvoice: invoice.id, valor, cobradoAMais: true },
  }).then(() => null, () => null)
  await db.from('plan_alerts').insert({
    plan_id: plan.id, client_id: plan.client_id, type: 'cobranca_a_mais',
    message: `🛑 O Stripe DEBITOU $${valor.toFixed(2)} a mais (${invoice.id}): não havia parcela a receber — já estava paga por fora. O cliente pagou duas vezes — reembolse esse valor no painel do Stripe (Refund).`,
  }).then(() => null, () => null)
}

/**
 * Abate, no RASCUNHO da cobrança do período, o que já foi pago por fora da
 * parcela dela: a cobrança cai para o que falta (zero, se a parcela está
 * paga). Um item negativo na própria invoice — o cliente vê no recibo do
 * Stripe a parcela e o abatimento. Idempotente: o mesmo evento reenviado usa a
 * mesma chave e o Stripe não cria o item duas vezes.
 */
async function abaterCobrancaDaParcela(db: any, stripe: Stripe, plan: any, invoice: Stripe.Invoice, seq: number) {
  const { data: parcela, error } = await db.from('invoice_installments').select('seq, amount, status')
    .eq('invoice_id', plan.invoice_id).eq('seq', seq).maybeSingle()
  if (error) throw new Error(`parcela ${seq}: ${error.message}`)
  if (!parcela) return
  // O evento é uma FOTO do momento em que a cobrança nasceu. Reenviado depois
  // (o Stripe reenvia por dias), traria o total de ANTES do primeiro abatimento
  // — e um segundo item sairia com o valor errado — ou um rascunho que já foi
  // finalizado. Quem diz o total e se ainda dá para mexer é a cobrança de agora.
  const atual = await stripe.invoices.retrieve(invoice.id as string)
  if (atual.status !== 'draft') return   // finalizada: a rede de segurança é o invoice.finalized
  const cobranca = Number(atual.total ?? atual.amount_due ?? 0)
  const abatimento = abatimentoDaCobranca({ cobrancaCentavos: cobranca, parcela })
  if (abatimento <= 0) return
  const cliente = typeof atual.customer === 'string' ? atual.customer : (atual.customer?.id ?? String(invoice.customer))
  await stripe.invoiceItems.create({
    customer: cliente, invoice: invoice.id as string, currency: atual.currency || invoice.currency || 'usd',
    amount: -abatimento,
    description: parcela.status === 'paid'
      ? `Parcela ${seq} paga por fora`
      : `Parcela ${seq}: abatimento do que foi pago por fora`,
    metadata: { planId: String(plan.id), parcela: String(seq) },
  }, { idempotencyKey: `abatimento-${invoice.id}-${cobranca}-${abatimento}` })
  await db.from('invoice_audit').insert({
    invoice_id: plan.invoice_id, action: 'stripe_charge_reduced',
    reason: `Cobrança ${invoice.id} da parcela ${seq}: abatidos $${(abatimento / 100).toFixed(2)} — cobra $${((cobranca - abatimento) / 100).toFixed(2)}.`,
    next: { stripeInvoice: invoice.id, parcela: seq, cobranca: cobranca / 100, abatido: abatimento / 100 },
  }).then(() => null, () => null)
}

/**
 * A cobrança finalizada saiu MAIOR que o que falta da parcela do período —
 * o abatimento do rascunho não aconteceu (evento invoice.created desligado,
 * ou a primeira cobrança do agendamento, que não tem rascunho).
 *   · parcela PAGA por fora → anula antes do débito: ela não é debitada;
 *   · parcela ABATIDA → não dá para reduzir uma cobrança finalizada: ela sai
 *     inteira, o excedente abate do fim no invoice.paid, e a equipe é avisada.
 */
async function conferirCobrancaFinalizada(db: any, stripe: Stripe, plan: any, invoice: Stripe.Invoice, seq: number) {
  const { data: parcela, error } = await db.from('invoice_installments').select('seq, amount, status')
    .eq('invoice_id', plan.invoice_id).eq('seq', seq).maybeSingle()
  if (error) throw new Error(`parcela ${seq}: ${error.message}`)
  if (!parcela) return
  const cobranca = Number(invoice.amount_due ?? 0)
  const abatimento = abatimentoDaCobranca({ cobrancaCentavos: cobranca, parcela })
  if (abatimento <= 0) return
  if (parcela.status === 'paid') {
    await anularCobrancaSemParcela(db, stripe, plan, invoice, `a parcela ${seq} já está paga por fora`)
    return
  }
  const deve = Number(parcela.amount)
  await db.from('plan_alerts').insert({
    plan_id: plan.id, client_id: plan.client_id, type: 'abatimento_nao_aplicado',
    message: `⚠️ A cobrança ${invoice.id} da parcela ${seq} saiu por $${(cobranca / 100).toFixed(2)}, mas a parcela deve $${deve.toFixed(2)}: o abatimento não foi feito antes do débito (confira se o evento invoice.created está ativo no webhook do Stripe). Quando o débito cair, os $${(abatimento / 100).toFixed(2)} a mais abatem do fim do parcelamento.`,
  }).then(() => null, () => null)
}

/**
 * Débito maior que o que faltava da parcela: o excedente abate do FIM do
 * cronograma, a mesma regra do pagamento a mais por fora. Devolve, em
 * centavos, o que não coube — esse é cobrado a mais, e vai para reembolso.
 */
async function excedenteDoDebito(db: any, plan: any, invoice: Stripe.Invoice, seq: number, excesso: number): Promise<number> {
  const { data: linhas, error } = await db.from('invoice_installments').select('id, seq, amount, status, stripe_invoice')
    .eq('invoice_id', plan.invoice_id).order('seq')
  if (error) throw new Error(`cronograma: ${error.message}`)
  // Parcela com cobrança JÁ emitida no Stripe fica de fora: quitá-la aqui
  // pediria tirar a cobrança dela da linha (paga fora do Stripe), e um webhook
  // não deve somar efeitos no Stripe para cobrir outro defeito. O que não
  // couber nas demais vai para reembolso.
  const abertas = (linhas || []).filter((l: any) => emAberto(l) && !emitida(l))
  const falta = new Map<number, number>(abertas.map((l: any) => [Number(l.seq), Math.round(Number(l.amount) * 100)]))
  const antes = new Map(falta)
  const naoCabe = abaterDoFim(abertas, falta, excesso, seq)
  const mudou: any[] = []
  for (const l of abertas) {
    const de = antes.get(Number(l.seq)) || 0
    const para = falta.get(Number(l.seq)) || 0
    if (de === para) continue
    // Quitada guarda o valor que tinha (a impressão e o portal mostram a
    // parcela paga pelo que valia); abatida passa a valer o que falta.
    const { error: e } = await db.from('invoice_installments')
      .update(para === 0 ? { status: 'paid', paid_at: new Date().toISOString() } : { amount: para / 100 })
      .eq('id', l.id)
    if (e) throw new Error(`parcela ${l.seq}: ${e.message}`)
    mudou.push({ seq: l.seq, de: de / 100, para: para / 100 })
  }
  await db.from('invoice_audit').insert({
    invoice_id: plan.invoice_id, action: 'installment_overcharge_applied',
    reason: `Débito ${invoice.id} da parcela ${seq} veio $${(excesso / 100).toFixed(2)} acima do que ela devia: abatido do fim do parcelamento.`,
    next: { stripeInvoice: invoice.id, parcela: seq, excesso: excesso / 100, mudancas: mudou, naoCoube: naoCabe / 100 },
  }).then(() => null, () => null)
  return naoCabe
}

/**
 * Débito MENOR que o que falta da parcela do período. Acontece quando um
 * estorno devolveu à parcela um valor que esta cobrança já tinha abatido no
 * rascunho (o Stripe só diminui cobrança), ou quando o saldo de crédito do
 * cliente no Stripe pagou parte. Marcar a parcela paga sumiria com o resto: a
 * fatura ficaria com saldo e nenhuma parcela para recebê-lo. Então o débito
 * entra, a parcela fica EM ABERTO com o resto — amarrada a esta cobrança, que
 * já foi paga, então o Stripe não debita mais nada por ela — e a equipe é
 * avisada de que o resto se recebe por fora.
 */
async function debitoAbaixoDaParcela(db: any, stripe: Stripe, plan: any, invoice: Stripe.Invoice, seq: number, resto: number) {
  const pago = round2((invoice.amount_paid ?? 0) / 100)
  const metodo = await metodoDoPagamento(stripe, invoice)
  const intent = intentDaInvoice(await comPagamentos(stripe, invoice))
  const { error } = await db.from('invoice_installments').update({
    amount: resto / 100, status: 'scheduled', stripe_invoice: invoice.id, stripe_intent: intent,
  }).eq('invoice_id', plan.invoice_id).eq('seq', seq).neq('status', 'paid')
  if (error) throw new Error(`parcela ${seq}: ${error.message}`)
  await lancarRecebimento(db, plan.invoice_id, plan.client_id, pago, metodo, intent, invoice.id as string)
  const msg = `A cobrança ${invoice.id} da parcela ${seq} debitou $${pago.toFixed(2)}, e faltam $${(resto / 100).toFixed(2)} dela — o Stripe não debita mais nada por esta parcela. Receba o resto por fora. (Acontece quando um recebimento foi estornado depois que a cobrança já tinha sido abatida, ou quando o cliente tinha crédito no Stripe.)`
  await db.from('invoice_audit').insert({
    invoice_id: plan.invoice_id, action: 'installment_underpaid',
    reason: msg, next: { stripeInvoice: invoice.id, parcela: seq, pago, resto: resto / 100 },
  }).then(() => null, () => null)
  await db.from('plan_alerts').insert({
    plan_id: plan.id, client_id: plan.client_id, type: 'parcela_incompleta', message: `⚠️ ${msg}`,
  }).then(() => null, () => null)
}

/**
 * Entrega repetida de um débito que JÁ quitou a parcela, mas cujo lançamento
 * não chegou a ser gravado (a função caiu entre as duas escritas). Lança agora
 * — a regra de chaves (lib/recebimento-stripe.ts) não duplica — pelo mesmo
 * valor da primeira entrega: o débito menos o que foi apontado como cobrado a
 * mais, que a trilha do excedente guardou.
 */
async function relancarDebitoDaParcela(db: any, stripe: Stripe, plan: any, invoice: Stripe.Invoice, pagoC: number) {
  const { data: trilha, error } = await db.from('invoice_audit').select('next')
    .eq('invoice_id', plan.invoice_id).eq('action', 'installment_overcharge_applied')
    .eq('next->>stripeInvoice', String(invoice.id)).limit(1)
  if (error) throw new Error(`trilha do excedente: ${error.message}`)
  const naoCoube = Math.round(Number(trilha?.[0]?.next?.naoCoube || 0) * 100)
  const metodo = await metodoDoPagamento(stripe, invoice)
  const intent = intentDaInvoice(await comPagamentos(stripe, invoice))
  await lancarRecebimento(db, plan.invoice_id, plan.client_id, (pagoC - naoCoube) / 100, metodo, intent, invoice.id as string)
}

/**
 * O evento traz a invoice SEM o campo `payments` (expansível). Forma de
 * pagamento, PaymentIntent e motivo de recusa só existem na invoice buscada
 * na API com expand. Uma chamada, reaproveitada por quem precisar.
 */
const cacheInvoice = new Map<string, any>()
async function comPagamentos(stripe: Stripe, invoice: Stripe.Invoice): Promise<any> {
  if ((invoice as any).payments) return invoice
  const invId = invoice.id
  if (!invId) return invoice
  if (cacheInvoice.has(invId)) return cacheInvoice.get(invId)
  // O Stripe aceita no MÁXIMO 4 níveis de expand. Pedir
  // payments.data.payment.payment_intent.payment_method (cinco) derruba a
  // chamada inteira: a invoice voltava crua, o PaymentIntent sumia e todo
  // recebimento era gravado como 'card' sem referência. Quatro níveis trazem
  // o intent; o método sai dele, numa segunda busca só quando necessário.
  for (const expand of [['payments.data.payment.payment_intent'], ['payments']]) {
    try {
      const cheia = await stripe.invoices.retrieve(invId, { expand })
      cacheInvoice.set(invId, cheia)
      return cheia
    } catch (e) {
      console.error(`expandir invoice (${expand[0]}):`, (e as Error).message)
    }
  }
  return invoice
}

/**
 * O plano desta cobrança. O metadata da assinatura viaja dentro da própria
 * invoice (parent.subscription_details.metadata.planId) e vale mais que a
 * busca por stripe_subscription_id: plano criado por SubscriptionSchedule
 * nasce sem assinatura, então esse campo pode estar vazio no nosso banco.
 */
async function planoDaCobranca(
  db: ReturnType<typeof adminDb>, invoice: Stripe.Invoice, subId: string | null, campos = '*',
): Promise<any | null> {
  const { planId } = planoDaInvoice(invoice)
  if (planId) {
    const { data } = await db.from('payment_plans').select(campos).eq('id', planId).maybeSingle()
    if (data) {
      // Assinatura conhecida agora: grava para os próximos eventos e telas
      if (subId && (data as any).stripe_subscription_id !== subId) {
        await db.from('payment_plans').update({ stripe_subscription_id: subId }).eq('id', planId)
          .then(() => null, () => null)
      }
      return data
    }
  }
  if (!subId) return null
  const { data } = await db.from('payment_plans').select(campos).eq('stripe_subscription_id', subId).maybeSingle()
  return data || null
}

/**
 * Esta invoice do Stripe já virou dinheiro no nosso registro?
 * A chave é a própria invoice, não o id do evento: o Stripe pode emitir
 * eventos diferentes para a mesma cobrança, e o que não pode repetir é o
 * lançamento. Consulta o ESTADO gravado, então funciona igual num reenvio
 * feito hoje ou daqui a um mês.
 */
async function cobrancaJaRegistrada(
  db: ReturnType<typeof adminDb>, plan: any, invoice: Stripe.Invoice,
): Promise<boolean> {
  if (!invoice.id) return false
  if (plan.kind === 'installment') {
    if (!plan.invoice_id) return false
    const { data } = await db.from('invoice_installments')
      .select('id').eq('invoice_id', plan.invoice_id)
      .eq('stripe_invoice', invoice.id).eq('status', 'paid').maybeSingle()
    return !!data
  }
  const { data } = await db.from('invoices')
    .select('total, paid_total').eq('stripe_invoice', invoice.id).maybeSingle()
  return !!data && Number(data.paid_total || 0) >= Number(data.total || 0)
}

/**
 * Fatura do mês de uma mensalidade — PRIMEIRO EMITE, DEPOIS COBRA.
 * Nasce em aberto ('sent') quando o Stripe finaliza a invoice, antes do
 * débito; a baixa vem no invoice.paid. Se o finalized não tiver chegado
 * (evento não assinado, endpoint antigo), o paid cria a fatura na hora.
 *
 * A numeração usa a MESMA função do banco que a tela usa (next_invoice_number),
 * que é atômica. Reimplementar aqui criaria corrida entre a tela e o webhook.
 * O índice único (plan_id, competencia) e o de stripe_invoice impedem fatura
 * repetida quando o Stripe reenvia o evento.
 */
async function garantirFaturaDaMensalidade(
  db: ReturnType<typeof adminDb>, plan: any, invoice: Stripe.Invoice,
): Promise<{ id: string; number: string; total: number; paid_total: number; due_date?: string | null; doc_type?: string; payment_plan?: string | null; mesRef: string; recemCriada: boolean } | null> {
  const d = dataDaCompetencia(invoice)
  // A chave do período, pela MESMA função da rotina diária: no semanal e no
  // quinzenal é a data do período, senão a segunda cobrança do mês acharia a
  // fatura da primeira e o dinheiro dela passaria por "já recebido".
  const competencia = competenciaDoPeriodo(d.toISOString().slice(0, 10), plan.billing_interval)
  // O período que a cobrança cobre: no trimestral, "out a dez de 2026" — só
  // o mês fazia o cliente ler o trimestre como mensalidade.
  const mesRef = rotuloDoPeriodo(competencia, plan.billing_interval)

  const { data: porStripe } = await db.from('invoices')
    .select('id, number, total, paid_total').eq('stripe_invoice', invoice.id).maybeSingle()
  if (porStripe) return { ...porStripe, mesRef, recemCriada: false }

  const { data: porMes } = await db.from('invoices')
    .select('id, number, total, paid_total, stripe_invoice').eq('plan_id', plan.id).eq('competencia', competencia).maybeSingle()
  if (porMes) {
    if (!porMes.stripe_invoice) await db.from('invoices').update({ stripe_invoice: invoice.id }).eq('id', porMes.id)
    return { ...porMes, mesRef, recemCriada: false }
  }

  const valor = round2(((invoice.amount_due || invoice.amount_paid) ?? 0) / 100)
  if (valor <= 0) return null

  // As linhas do contrato, quando a conta delas bate AO CENTAVO com o que o
  // Stripe cobrou (linhasDaMensalidade). Não bateu — mudança no meio do
  // ciclo, ajuste feito no painel do Stripe — vale o cobrado, numa linha só:
  // a fatura nunca diz um valor que não foi o debitado. Consulta que falha
  // (ou tabela que ainda não existe) também cai na linha só: a fatura do mês
  // não pode deixar de nascer por causa do detalhe.
  const { data: linhasDoPlano } = await db.from('payment_plan_items')
    .select('service_id, description, quantity, unit_price, sort_order').eq('plan_id', plan.id).order('sort_order')
  const detalhe = linhasDaMensalidade(linhasDoPlano || [], plan.discount, valor)

  const { data: num, error: numErr } = await db.rpc('next_invoice_number', { p_kind: 'invoice' })
  if (numErr || !num) { console.error('Numeração da mensalidade:', numErr); return null }

  const descricao = `${plan.description || 'Serviço recorrente'} — ${mesRef}`
  const { data: inv, error: invErr } = await db.from('invoices').insert({
    client_id: plan.client_id,
    doc_type: 'invoice',
    number: num,
    status: 'sent',
    issue_date: emissaoDaInvoice(invoice),
    due_date: vencimentoDaInvoice(invoice),
    subtotal: detalhe ? detalhe.bruto : valor, discount: detalhe ? detalhe.desconto : 0, total: valor,
    payment_plan: 'full',
    expected_method: null,
    notes: detalhe ? `Contrato recorrente — ${mesRef}. Gerada automaticamente.` : 'Gerada automaticamente pelo contrato recorrente.',
    plan_id: plan.id,
    competencia,
    stripe_invoice: invoice.id,
    created_by: plan.created_by,
  }).select('id, number, total, paid_total, due_date, doc_type, payment_plan').single()
  if (invErr || !inv) { console.error('Fatura da mensalidade:', invErr); return null }

  const { error: itErr } = await db.from('invoice_items').insert(detalhe
    ? detalhe.linhas.map((l, sort) => ({
        invoice_id: inv.id, service_id: l.service_id, description: l.description,
        qty: l.qty, unit_price: l.unit_price, amount: l.amount, sort,
      }))
    : [{ invoice_id: inv.id, service_id: null, description: descricao, qty: 1, unit_price: valor, amount: valor, sort: 0 }])
  if (itErr) {
    await db.from('invoices').delete().eq('id', inv.id)
    console.error('Item da mensalidade:', itErr)
    return null
  }

  await db.from('invoice_audit').insert({
    invoice_id: inv.id, action: 'recurring_invoiced',
    next: { planId: plan.id, competencia, valor, stripeInvoice: invoice.id },
  }).then(() => null, () => null)

  return { ...inv, mesRef, recemCriada: true }
}

/** Débito da mensalidade confirmado: baixa na fatura do mês. */
async function baixarMensalidade(
  db: ReturnType<typeof adminDb>, stripe: Stripe, plan: any, invoice: Stripe.Invoice,
) {
  const inv = await garantirFaturaDaMensalidade(db, plan, invoice)
  if (!inv) return
  const valor = round2((invoice.amount_paid ?? 0) / 100)
  if (Number(inv.paid_total || 0) >= Number(inv.total)) return   // já quitada (baixa manual)

  const metodo = await metodoDoPagamento(stripe, invoice)
  const intent = intentDaInvoice(await comPagamentos(stripe, invoice))
  await lancarRecebimento(db, inv.id, plan.client_id, valor, metodo, intent, invoice.id as string)

  // O gatilho do banco fecha paid_total e a situação. Se não houver gatilho,
  // a fatura ficaria 'sent' com saldo — conferimos e corrigimos.
  const { data: conf } = await db.from('invoices')
    .select('paid_total, status, total').eq('id', inv.id).maybeSingle()
  if (conf && (Number(conf.paid_total) < Number(conf.total) || conf.status !== 'paid')) {
    await db.from('invoices').update({ paid_total: conf.total, status: 'paid' }).eq('id', inv.id)
  }

  await notifyClient(db, plan.client_id,
    `✅ Recebemos o pagamento de ${inv.mesRef}. A fatura ${inv.number} está quitada no portal. Obrigado! 🙏`)
}

/**
 * Alerta à equipe sobre dinheiro que voltou. Vai para plan_alerts quando a
 * fatura tem plano (é onde a equipe já olha) e sempre para a trilha.
 */
async function avisarEquipe(
  db: ReturnType<typeof adminDb>, invoiceId: string,
  origem: 'refund' | 'dispute' | 'dispute_opened' | 'ach_returned' | 'voided' | 'voided_com_pagamento',
  valor: number, motivo: string,
) {
  const { data: inv } = await db.from('invoices')
    .select('number, client_id, plan_id').eq('id', invoiceId).maybeSingle()
  if (!inv) return
  const texto = origem === 'voided'
    ? `🚫 A cobrança da fatura ${inv.number} ($${valor.toFixed(2)}) foi anulada no painel do Stripe. A fatura foi cancelada aqui também e saiu do contas a receber.`
    : origem === 'voided_com_pagamento'
    ? `🛑 A cobrança da fatura ${inv.number} foi anulada no painel do Stripe, mas há $${valor.toFixed(2)} RECEBIDO nela. Não mexemos em nada — confira à mão.`
    : origem === 'dispute_opened'
    ? `⚠️ Contestação ABERTA na fatura ${inv.number}: $${valor.toFixed(2)} retidos pelo Stripe. Motivo: ${motivo}. Há prazo para enviar comprovação — responda pelo painel do Stripe.`
    : avisoDeEstorno(origem as any, inv.number, valor, motivo)
  const { error } = await db.from('plan_alerts').insert({
    plan_id: inv.plan_id || null, client_id: inv.client_id,
    type: `stripe_${origem}`, message: texto,
  })
  // O alerta é o que a equipe vê na tela; se não entrar, tem de aparecer no log
  // (a trilha em invoice_audit já foi gravada por quem chamou).
  if (error) console.error('avisarEquipe:', origem, inv.number, error.message)

  // Débito devolvido: o cliente precisa saber que a fatura reabriu, senão
  // descobre pela cobrança seguinte. Reembolso ele vê na conta; contestação
  // foi ele quem abriu.
  if (origem === 'ach_returned') {
    await notifyClient(db, inv.client_id,
      `⚠️ O pagamento da fatura ${inv.number} ($${valor.toFixed(2)}) foi devolvido pelo banco e a fatura voltou a ficar em aberto. Você pode pagar de novo pelo portal ou falar conosco: (833) 732-2327.`)
  }
}

/**
 * A autorização ainda vale? Revogada depois (o cliente cancelou no portal
 * entre autorizar e concluir o cadastro), o cartão NÃO se guarda.
 */
async function autorizacaoAindaVale(db: ReturnType<typeof adminDb>, clientId: string, aceiteId: string): Promise<boolean> {
  return !!autorizacaoVigente(await aceitesDoCliente(db, clientId), aceiteId)
}

/**
 * O cadastro do cartão para serviços avulsos terminou (Checkout em modo
 * 'setup'): guarda a REFERÊNCIA da forma — bandeira, final, validade —,
 * ligada à autorização que o cliente aceitou. Leitura que falha LANÇA: o
 * Stripe reenvia, e a gravação é idempotente.
 */
async function guardarCartaoAvulso(db: ReturnType<typeof adminDb>, stripe: Stripe, session: Stripe.Checkout.Session) {
  const meta = session.metadata ?? {}
  const siId = typeof session.setup_intent === 'string' ? session.setup_intent : session.setup_intent?.id
  if (!siId) throw new Error(`cadastro do cartão sem setup_intent (sessão ${session.id})`)
  if (!(await autorizacaoAindaVale(db, meta.clientId, meta.aceiteId))) {
    console.log('cartão avulso: autorização revogada ou inexistente — não guardado', session.id)
    return
  }
  const si = await stripe.setupIntents.retrieve(siId, { expand: ['payment_method'] })
  const pm = si.payment_method
  if (!pm || typeof pm === 'string') throw new Error(`setup_intent ${siId} sem forma de pagamento`)
  const customer = typeof session.customer === 'string' ? session.customer : session.customer?.id
  if (!customer) throw new Error(`cadastro do cartão sem customer (sessão ${session.id})`)
  const r = await gravarFormaSalva(db, {
    clientId: meta.clientId, aceiteId: meta.aceiteId, customer, pm,
    // De onde veio o cadastro: o balcão, o link do aceite por e-mail
    // (sql/aceite-por-link-v1.sql acrescenta 'email' ao CHECK), ou o portal.
    origem: meta.origem === 'balcao' ? 'balcao' : meta.origem === 'email' ? 'email' : 'portal',
  })
  if (r === 'gravada') {
    await notifyClient(db, meta.clientId, `💳 Cartão autorizado para serviços avulsos: ${rotuloDaForma({ id: '', criado_em: '', tipo: pm.type, marca: pm.card?.brand, final: pm.card?.last4, validade_mes: pm.card?.exp_month, validade_ano: pm.card?.exp_year })}. Você pode cancelar a qualquer momento em Pagamentos.`)
  }
}

/** A forma do débito do contrato, quando o cliente autorizou os avulsos no aceite. */
async function guardarFormaDoContrato(db: ReturnType<typeof adminDb>, stripe: Stripe, meta: Record<string, string>, subId: string) {
  if (!meta.clientId || !(await autorizacaoAindaVale(db, meta.clientId, meta.aceiteAvulsoId))) return
  const sub = await stripe.subscriptions.retrieve(subId, { expand: ['default_payment_method', 'pending_setup_intent.payment_method'] })
  let pm: any = sub.default_payment_method
  if (!pm || typeof pm === 'string') {
    const psi: any = sub.pending_setup_intent
    pm = psi && typeof psi !== 'string' ? psi.payment_method : null
  }
  const customer = typeof sub.customer === 'string' ? sub.customer : sub.customer?.id
  if (!pm || typeof pm === 'string' || !customer) {
    // Sem a forma no Stripe não há o que guardar — e a autorização do cliente
    // ficaria sem cartão. A equipe pede a ele que cadastre pelo portal.
    await db.from('plan_alerts').insert({
      plan_id: meta.planId, client_id: meta.clientId, type: 'cartao_nao_guardado',
      message: '⚠️ O cliente autorizou cobrar serviços avulsos no aceite do contrato, mas o Stripe não informou a forma de pagamento do débito. Peça a ele que cadastre o cartão em Pagamentos → Cartão para serviços avulsos.',
    }).then(() => null, () => null)
    return
  }
  await gravarFormaSalva(db, { clientId: meta.clientId, aceiteId: meta.aceiteAvulsoId, customer, pm, origem: 'contrato' })
}

async function notifyClient(db: ReturnType<typeof adminDb>, clientId: string | undefined, content: string) {
  if (!clientId) return
  await db.from('chat_messages').insert({
    client_id: clientId, role: 'assistant', content, channel: 'portal',
  }).then(() => null, () => null)
}
