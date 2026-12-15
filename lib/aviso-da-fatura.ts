// lib/aviso-da-fatura.ts — o aviso ao cliente quando a fatura (ou o
// orçamento) chega a ele: no portal e por e-mail, com a marca.
//
// Saiu de /api/billing/invoices porque a rotina diária dos contratos
// (/api/cron/contratos) emite fatura e precisa do MESMO aviso — duas cópias
// do texto divergiriam no primeiro ajuste. Não derruba quem chama se o
// e-mail falhar: devolve o motivo, que vai para a trilha e para a tela.

import { enviarEmail, avisarNoPortal, emailComMarca, APP_URL } from '@/lib/avisos'
import { fmtUS, money } from '@/lib/format'
import { dataDaFirma } from '@/lib/dia-da-firma'
import type { TomDoEmail } from '@/lib/email-da-fatura'

/**
 * O que o texto do débito automático precisa e a fatura não tem: a data em
 * que o Stripe debita (YYYY-MM-DD; o texto formata) e o período da cobrança.
 * Vão para a trilha junto com a tentativa: a nova tentativa da rotina diária
 * manda o MESMO texto.
 */
export interface ExtrasDoAviso { debitoEm?: string | null; referencia?: string | null }

/** Texto, assunto e botão do aviso, no idioma do cliente. */
function textoDoAviso(inv: any, lang: string, tom: TomDoEmail, extras: ExtrasDoAviso = {}) {
  const valor = money(Math.round((Number(inv.total) - Number(inv.paid_total || 0)) * 100) / 100)
  const venc = fmtUS(inv.due_date)
  const parcelada = inv.payment_plan === 'installments'
  // Vencida? Comparação por data civil do ESCRITÓRIO: em UTC, às 20h de
  // Malden a fatura que vence hoje já saía "venceu" no lembrete.
  const hoje = dataDaFirma()
  const vencida = !!inv.due_date && String(inv.due_date).slice(0, 10) < hoje

  // Envio e cobrança não dizem a mesma coisa. Quem pede o documento de novo
  // não é quem está atrasado, e o cliente percebe a diferença.
  const T: Record<string, { texto: string; assunto: string; botao: string }> = {
    pt: {
      texto: tom === 'lembrete'
        ? (parcelada
            ? `⏰ Lembrete: a fatura ${inv.number} está parcelada e o débito automático não foi concluído. Em Pagamentos você regulariza ou refaz o cadastro do débito.`
            : `⏰ Lembrete: a fatura ${inv.number} de ${valor}${venc ? (vencida ? ` venceu em ${venc}` : ` vence em ${venc}`) : ''}. Em Pagamentos você paga com cartão, débito em conta ou Klarna.`)
        : (parcelada
            ? `🧾 Fatura ${inv.number} (${valor}) enviada. Ela é parcelada: em Pagamentos, cadastre o débito automático.`
            : `🧾 Fatura ${inv.number} de ${valor}${venc ? `, vencimento ${venc}` : ''}. Em Pagamentos você paga com cartão, débito em conta ou Klarna.`),
      assunto: tom === 'lembrete' ? `Lembrete: fatura ${inv.number} — Peace on Tax` : `Fatura ${inv.number} — Peace on Tax`,
      botao: tom === 'lembrete' ? 'Pagar agora' : (parcelada ? 'Cadastrar débito automático' : 'Ver e pagar a fatura'),
    },
    es: {
      texto: tom === 'lembrete'
        ? (parcelada
            ? `⏰ Recordatorio: la factura ${inv.number} está en cuotas y el débito automático no se completó. En Pagos puede regularizar o registrar el débito de nuevo.`
            : `⏰ Recordatorio: la factura ${inv.number} de ${valor}${venc ? (vencida ? ` venció el ${venc}` : ` vence el ${venc}`) : ''}. En Pagos puede pagar con tarjeta, débito en cuenta o Klarna.`)
        : (parcelada
            ? `🧾 Factura ${inv.number} (${valor}) enviada. Es en cuotas: en Pagos, registre el débito automático.`
            : `🧾 Factura ${inv.number} de ${valor}${venc ? `, vence el ${venc}` : ''}. En Pagos puede pagar con tarjeta, débito en cuenta o Klarna.`),
      assunto: tom === 'lembrete' ? `Recordatorio: factura ${inv.number} — Peace on Tax` : `Factura ${inv.number} — Peace on Tax`,
      botao: tom === 'lembrete' ? 'Pagar ahora' : (parcelada ? 'Registrar débito automático' : 'Ver y pagar la factura'),
    },
    en: {
      texto: tom === 'lembrete'
        ? (parcelada
            ? `⏰ Reminder: invoice ${inv.number} is on an installment plan and the automatic debit did not go through. Under Payments you can settle it or set up the debit again.`
            : `⏰ Reminder: invoice ${inv.number} for ${valor}${venc ? (vencida ? ` was due on ${venc}` : ` is due on ${venc}`) : ''}. Under Payments you can pay by card, bank debit (ACH) or Klarna.`)
        : (parcelada
            ? `🧾 Invoice ${inv.number} (${valor}) sent. It is an installment plan: under Payments, set up automatic debit.`
            : `🧾 Invoice ${inv.number} for ${valor}${venc ? `, due ${venc}` : ''}. Under Payments you can pay by card, bank debit (ACH) or Klarna.`),
      assunto: tom === 'lembrete' ? `Reminder: invoice ${inv.number} — Peace on Tax` : `Invoice ${inv.number} — Peace on Tax`,
      botao: tom === 'lembrete' ? 'Pay now' : (parcelada ? 'Set up automatic debit' : 'View and pay invoice'),
    },
  }
  // A fatura do contrato por DÉBITO: o Stripe debita sozinho. "Em Pagamentos
  // você paga" mandaria o cliente pagar uma segunda vez o que já vai sair da
  // conta dele — o texto diz quando sai e que não é preciso fazer nada.
  const quando = extras.debitoEm ? fmtUS(extras.debitoEm) : ''
  const ref = extras.referencia ? ` (${extras.referencia})` : ''
  const D: Record<string, { texto: string; assunto: string; botao: string }> = {
    pt: {
      texto: `🧾 Fatura ${inv.number} de ${valor}${ref}. O valor será debitado automaticamente${quando ? ` em ${quando}` : ''} na forma de pagamento cadastrada — não é preciso fazer nada. A fatura fica em Pagamentos.`,
      assunto: `Fatura ${inv.number} — Peace on Tax`,
      botao: 'Ver a fatura',
    },
    es: {
      texto: `🧾 Factura ${inv.number} de ${valor}${ref}. El monto se debitará automáticamente${quando ? ` el ${quando}` : ''} de la forma de pago registrada — no necesita hacer nada. La factura está en Pagos.`,
      assunto: `Factura ${inv.number} — Peace on Tax`,
      botao: 'Ver la factura',
    },
    en: {
      texto: `🧾 Invoice ${inv.number} for ${valor}${ref}. It will be charged automatically${quando ? ` on ${quando}` : ''} to the payment method on file — no action needed. The invoice is under Payments.`,
      assunto: `Invoice ${inv.number} — Peace on Tax`,
      botao: 'View invoice',
    },
  }
  // ORÇAMENTO não é cobrança. O texto da fatura ("Fatura EST-… — Ver e
  // pagar") ia para o orçamento também, e o botão levava a Pagamentos, que
  // só listava faturas: o cliente era chamado a pagar e não achava nada.
  // Agora o orçamento aparece em Pagamentos → Orçamentos, e o aviso diz isso.
  const TO: Record<string, { texto: string; assunto: string; botao: string }> = {
    pt: {
      texto: `📄 Orçamento ${inv.number} de ${valor}. Os itens estão em Pagamentos → Orçamentos. Para aprovar, responda este e-mail ou fale com a nossa equipe em Mensagens.`,
      assunto: `Orçamento ${inv.number} — Peace on Tax`,
      botao: 'Ver o orçamento',
    },
    es: {
      texto: `📄 Presupuesto ${inv.number} de ${valor}. Los detalles están en Pagos → Presupuestos. Para aprobarlo, responda este correo o escríbanos en Mensajes.`,
      assunto: `Presupuesto ${inv.number} — Peace on Tax`,
      botao: 'Ver el presupuesto',
    },
    en: {
      texto: `📄 Estimate ${inv.number} for ${valor}. The details are under Payments → Estimates. To approve it, reply to this e-mail or message us under Messages.`,
      assunto: `Estimate ${inv.number} — Peace on Tax`,
      botao: 'View estimate',
    },
  }
  if (inv.doc_type === 'estimate') return TO[lang] || TO.en
  if (tom === 'debito') return (D[lang] || D.en)
  return T[lang] || T.en
}

async function clienteDaFatura(db: any, inv: any) {
  const { data: c } = await db.from('clients').select('id, name, email, language').eq('id', inv.client_id).maybeSingle()
  return c as { id: string; name: string | null; email: string | null; language: string | null } | null
}

/** O e-mail com a marca, e o motivo específico quando não sai. */
async function mandarEmail(c: any, t: { texto: string; assunto: string; botao: string }, lang: string) {
  // O motivo vem de enviarEmail e e ESPECIFICO: falta de chave no servidor,
  // cadastro sem e-mail, ou a recusa do Resend com o texto dele. "Falha no
  // envio" nao dizia se o sócio tinha de mexer no Vercel ou a equipe na ficha.
  return enviarEmail(c.email, t.assunto,
    emailComMarca({ lang, nome: c.name, corpoHtml: `<p>${t.texto.replace(/^[🧾⏰📄] /u, '')}</p>`,
      botao: { texto: t.botao, url: `${APP_URL}/portal/payments` } }))
}

/** E-mail e aviso no portal quando a fatura é enviada. Não derruba a operação se o e-mail falhar. */
export async function avisarClienteDaFatura(
  db: any, inv: any, tom: TomDoEmail = 'envio', extras: ExtrasDoAviso = {},
): Promise<{ email: boolean; motivo?: string }> {
  const c = await clienteDaFatura(db, inv)
  if (!c) return { email: false, motivo: 'cliente não encontrado' }
  const lang = (c.language || 'en').toLowerCase()
  const t = textoDoAviso(inv, lang, tom, extras)
  // O portal e o canal que SEMPRE deveria funcionar: se ele falhar tambem, o
  // cliente nao fica sabendo por nenhum caminho, e quem enviou precisa saber.
  const noPortal = await avisarNoPortal(db, c.id, t.texto)
  const r = await mandarEmail(c, t, lang)
  return {
    email: r.ok,
    motivo: noPortal.ok ? r.motivo
      : `${r.motivo ? r.motivo + ' · ' : ''}e o aviso no portal também falhou: ${noPortal.motivo}`,
  }
}

/**
 * SÓ o e-mail — a nova tentativa da rotina diária. O aviso no portal já foi
 * gravado no primeiro envio; repeti-lo a cada tentativa encheria a conversa
 * do cliente com a mesma fatura.
 */
export async function emailDaFatura(
  db: any, inv: any, tom: TomDoEmail = 'envio', extras: ExtrasDoAviso = {},
): Promise<{ email: boolean; motivo?: string }> {
  const c = await clienteDaFatura(db, inv)
  if (!c) return { email: false, motivo: 'cliente não encontrado' }
  const lang = (c.language || 'en').toLowerCase()
  const r = await mandarEmail(c, textoDoAviso(inv, lang, tom, extras), lang)
  return { email: r.ok, motivo: r.motivo }
}

/**
 * A fatura vai ao cliente E a tentativa de e-mail fica na trilha — todo
 * caminho que manda fatura ao cliente passa por aqui (lib/email-da-fatura.ts
 * lê a trilha para dizer se saiu e para tentar de novo).
 *
 * Antes, Enviar e "Criar e enviar" gravavam `sent` SEM o resultado: a recusa
 * do Resend aparecia só na mensagem rápida de quem clicou, e uma semana
 * depois ninguém sabia quem tinha recebido. Gravar a trilha que falha não
 * desfaz o e-mail que saiu: o erro vai para o log e para o retorno.
 */
export async function enviarAoCliente(db: any, inv: any, o: {
  /** A ação na trilha: sent · resent · reminded · emailed · email_retry */
  acao: string
  tom?: TomDoEmail
  extras?: ExtrasDoAviso
  /** De onde saiu: tela, rotina, mensalidade, nova_tentativa. */
  origem: string
  ator?: string | null
  nivel?: string | null
  /** Campos a mais em `next` (o número do aviso, a tentativa). */
  next?: Record<string, unknown>
  /** Só o e-mail, sem repetir o aviso do portal. */
  soEmail?: boolean
}): Promise<{ email: boolean; motivo?: string; trilha: boolean }> {
  const tom = o.tom || 'envio'
  const extras = o.extras || {}
  const r = await (o.soEmail ? emailDaFatura : avisarClienteDaFatura)(db, inv, tom, extras)
    .catch((e: any) => ({ email: false, motivo: `o aviso falhou: ${e?.message || e}` }))
  const { error } = await db.from('invoice_audit').insert({
    invoice_id: inv.id, action: o.acao,
    performed_by: o.ator ?? null, staff_level: o.nivel ?? null,
    next: {
      ...(o.next || {}), email: r.email, motivo: r.motivo || null, tom, origem: o.origem,
      ...(extras.debitoEm ? { debitoEm: extras.debitoEm } : {}),
      ...(extras.referencia ? { referencia: extras.referencia } : {}),
    },
  })
  if (error) console.error('[aviso-da-fatura] trilha do e-mail:', inv.number, error.message)
  return { ...r, trilha: !error }
}
