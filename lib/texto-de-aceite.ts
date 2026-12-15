// lib/texto-de-aceite.ts — o que o cliente aceita por clique, versionado.
//
// Decisão do sócio (12/2026): o contrato recorrente deixa de passar pelo
// DocuSign — o cliente lê, marca que aceita e vai direto ao Stripe. E pode
// autorizar que o cartão fique guardado para a equipe cobrar, ao clicar em
// Receber, os serviços que ele pedir depois.
//
// O texto mora AQUI, num lugar só, como o do consentimento de SMS
// (lib/sms-consent-text.ts): o aceite grava o texto exato e o sha256 dele,
// e a versão diz qual redação estava valendo. Mudou a redação → muda a
// VERSÃO, para o histórico continuar dizendo o que cada um aceitou.
//
// Os textos precisam de revisão jurídica do sócio antes de valer — eles
// seguem o que a lei pede (E-SIGN Act, 15 U.S.C. §7001; Massachusetts UETA,
// M.G.L. c. 110G; regras de credencial guardada das bandeiras de cartão:
// o que se cobra, quando, como se chega ao valor, como cancelar), mas a
// redação final é decisão dele.
//
// Puro e sem import de alias: o teste importa por caminho relativo.

import { FIRM } from './firma.ts'

export const VERSAO_CONTRATO = 'contrato-clique-v1'
export const VERSAO_AVULSO = 'avulso-v1'
export const VERSAO_REVOGACAO = 'revogacao-v1'

export type Idioma = 'pt' | 'en' | 'es'

/** O idioma do cliente, com inglês na falta — o mesmo critério do portal. */
export function idiomaDoAceite(lang: unknown): Idioma {
  const l = String(lang || '').toLowerCase()
  return l === 'pt' ? 'pt' : l === 'es' ? 'es' : 'en'
}

/**
 * A cláusula do aceite eletrônico, que substitui as linhas de assinatura do
 * contrato no modo "clique". O contrato só existe em português e inglês
 * (lib/contract-html.ts); o espanhol lê o inglês, como sempre leu.
 */
export function clausulaDoAceite(lang: 'pt' | 'en'): { titulo: string; paragrafos: string[] } {
  return lang === 'pt'
    ? {
        titulo: 'ACEITE ELETRÔNICO',
        paragrafos: [
          'O CONTRATANTE aceita este contrato eletronicamente, ao marcar a caixa de concordância e clicar em "Aceitar". '
            + 'O aceite eletrônico tem o mesmo valor de uma assinatura (E-SIGN Act, 15 U.S.C. §7001; Massachusetts '
            + 'Uniform Electronic Transactions Act, M.G.L. c. 110G).',
          `A ${FIRM.name} registra o nome, a data, a hora, o endereço IP e o navegador do aceite, junto com este `
            + 'texto, e envia uma cópia por e-mail ao CONTRATANTE. Quem aceita em nome de uma empresa declara ter '
            + 'poderes para representá-la.',
          `A ${FIRM.name} se obriga a este contrato ao enviá-lo para aceite.`,
        ],
      }
    : {
        titulo: 'ELECTRONIC ACCEPTANCE',
        paragrafos: [
          'CLIENT accepts this agreement electronically by checking the consent box and clicking "Accept". '
            + 'Electronic acceptance has the same effect as a signature (E-SIGN Act, 15 U.S.C. §7001; Massachusetts '
            + 'Uniform Electronic Transactions Act, M.G.L. c. 110G).',
          `${FIRM.name} records the name, date, time, IP address and browser of the acceptance together with this `
            + 'text, and e-mails a copy to CLIENT. Whoever accepts on behalf of a company represents that they are '
            + 'authorized to bind it.',
          `${FIRM.name} is bound by this agreement upon sending it for acceptance.`,
        ],
      }
}

/**
 * A autorização para cobrar serviços avulsos no cartão guardado.
 *
 * Texto CORRIDO, sem HTML: é o que se grava, se mostra e se manda por
 * e-mail, e o sha256 é dele. `nome` é quem autoriza (o cadastro, ou o nome
 * digitado no balcão) — entra no texto para a prova dizer QUEM.
 */
export function textoDaAutorizacao(lang: Idioma, nome: string): string {
  const quem = String(nome || '').trim() || '—'
  if (lang === 'pt') {
    return [
      'AUTORIZAÇÃO DE COBRANÇA DE SERVIÇOS AVULSOS NO CARTÃO',
      '',
      `Eu, ${quem}, autorizo a ${FIRM.name} (${FIRM.address}) a cobrar, no cartão que eu cadastrar no Stripe, `
        + 'as faturas dos serviços que eu solicitar à firma, além dos que estiverem previstos em contrato.',
      '',
      '1. O que pode ser cobrado: somente faturas emitidas em meu nome por serviços que eu tenha solicitado, '
        + 'no valor da fatura — o preço da tabela da firma ou o orçamento que eu aprovar.',
      '2. Quando: depois que a fatura me for enviada por e-mail. Cada cobrança gera um recibo, também por e-mail.',
      '3. Se eu discordar de uma fatura, aviso a firma antes da cobrança ou em até 30 dias depois dela; '
        + 'a cobrança que não for devida é estornada.',
      `4. Posso cancelar esta autorização a qualquer momento, pelo portal (Pagamentos) ou pelo e-mail ${FIRM.email}. `
        + 'O cancelamento vale para as cobranças ainda não feitas.',
      '5. Esta autorização vale só para cartão. Cobrança avulsa em conta bancária pede a minha aprovação a cada vez.',
      `6. O número do cartão fica com o Stripe; a ${FIRM.name} guarda apenas a referência, a bandeira, `
        + 'os quatro últimos dígitos e a validade.',
    ].join('\n')
  }
  if (lang === 'es') {
    return [
      'AUTORIZACIÓN DE COBRO DE SERVICIOS ADICIONALES CON TARJETA',
      '',
      `Yo, ${quem}, autorizo a ${FIRM.name} (${FIRM.address}) a cobrar, en la tarjeta que yo registre en Stripe, `
        + 'las facturas de los servicios que yo solicite a la firma, además de los previstos en contrato.',
      '',
      '1. Qué se puede cobrar: solamente facturas emitidas a mi nombre por servicios que yo haya solicitado, '
        + 'por el valor de la factura — el precio de la lista de la firma o el presupuesto que yo apruebe.',
      '2. Cuándo: después de que la factura me sea enviada por correo electrónico. Cada cobro genera un recibo, '
        + 'también por correo.',
      '3. Si no estoy de acuerdo con una factura, aviso a la firma antes del cobro o hasta 30 días después; '
        + 'el cobro que no corresponda se reembolsa.',
      `4. Puedo cancelar esta autorización en cualquier momento, por el portal (Pagos) o por el correo ${FIRM.email}. `
        + 'La cancelación vale para los cobros aún no realizados.',
      '5. Esta autorización vale solo para tarjeta. Un cobro adicional en cuenta bancaria pide mi aprobación cada vez.',
      `6. El número de la tarjeta queda con Stripe; ${FIRM.name} guarda solo la referencia, la marca, `
        + 'los cuatro últimos dígitos y el vencimiento.',
    ].join('\n')
  }
  return [
    'AUTHORIZATION TO CHARGE ADDITIONAL SERVICES TO A CARD ON FILE',
    '',
    `I, ${quem}, authorize ${FIRM.name} (${FIRM.address}) to charge the card I save with Stripe for the invoices `
      + 'of services I request from the firm, in addition to those covered by contract.',
    '',
    '1. What may be charged: only invoices issued in my name for services I requested, for the invoice amount — '
      + "the firm's list price or the quote I approve.",
    '2. When: after the invoice has been e-mailed to me. Each charge produces a receipt, also by e-mail.',
    '3. If I disagree with an invoice, I will notify the firm before the charge or within 30 days after it; '
      + 'a charge that is not owed will be refunded.',
    `4. I may cancel this authorization at any time through the portal (Payments) or by e-mail to ${FIRM.email}. `
      + 'Cancellation applies to charges not yet made.',
    '5. This authorization covers cards only. An additional charge to a bank account requires my approval each time.',
    `6. The card number stays with Stripe; ${FIRM.name} keeps only the reference, the brand, the last four digits `
      + 'and the expiration date.',
  ].join('\n')
}

/** A revogação feita pelo próprio cliente no portal: também é prova, também tem texto. */
export function textoDaRevogacao(lang: Idioma, nome: string): string {
  const quem = String(nome || '').trim() || '—'
  return lang === 'pt'
    ? `Eu, ${quem}, cancelo a autorização de cobrança de serviços avulsos no cartão dada à ${FIRM.name}. O cartão deixa de ser cobrado a partir de agora.`
    : lang === 'es'
      ? `Yo, ${quem}, cancelo la autorización de cobro de servicios adicionales con tarjeta otorgada a ${FIRM.name}. La tarjeta deja de ser cobrada a partir de ahora.`
      : `I, ${quem}, cancel the authorization to charge additional services to my card on file given to ${FIRM.name}. The card will no longer be charged from now on.`
}

/** O que está ao lado de cada caixa e de cada botão: o cliente marca exatamente isto. */
export const ROTULOS: Record<Idioma, {
  aceitoContrato: string
  autorizoAvulsos: string
  autorizoCartao: string
  botaoDebito: string
  botaoFatura: string
  botaoCartao: string
  nomeNoBalcao: string
}> = {
  pt: {
    aceitoContrato: 'Li o contrato acima e aceito os termos.',
    autorizoAvulsos: 'Autorizo também a cobrança de serviços avulsos no meu cartão, nos termos da autorização abaixo.',
    autorizoCartao: 'Li a autorização acima e autorizo a cobrança de serviços avulsos no meu cartão.',
    botaoDebito: 'Aceitar e cadastrar o pagamento',
    botaoFatura: 'Aceitar contrato',
    botaoCartao: 'Autorizar e cadastrar o cartão',
    nomeNoBalcao: 'Nome completo de quem aceita',
  },
  es: {
    aceitoContrato: 'Leí el contrato de arriba y acepto los términos.',
    autorizoAvulsos: 'Autorizo también el cobro de servicios adicionales en mi tarjeta, según la autorización de abajo.',
    autorizoCartao: 'Leí la autorización de arriba y autorizo el cobro de servicios adicionales en mi tarjeta.',
    botaoDebito: 'Aceptar y registrar el pago',
    botaoFatura: 'Aceptar contrato',
    botaoCartao: 'Autorizar y registrar la tarjeta',
    nomeNoBalcao: 'Nombre completo de quien acepta',
  },
  en: {
    aceitoContrato: 'I have read the agreement above and accept its terms.',
    autorizoAvulsos: 'I also authorize additional services to be charged to my card, under the authorization below.',
    autorizoCartao: 'I have read the authorization above and authorize additional services to be charged to my card.',
    botaoDebito: 'Accept and set up payment',
    botaoFatura: 'Accept agreement',
    botaoCartao: 'Authorize and save card',
    nomeNoBalcao: 'Full name of the person accepting',
  },
}
