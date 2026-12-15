// lib/avisos.ts — avisos ao cliente por e-mail (Resend) e no portal.
//
// Um lugar só para os dois canais que não passam pela lib de SMS:
//   enviarEmail   → Resend, remetente "Peace on Tax" (princípio 4: a firma fala)
//   avisarNoPortal → linha em chat_messages, o que o cliente vê ao entrar
// Documento que sai leva a marca (princípio 5): o rodapé é o da firma.

import { FIRM } from '@/lib/contract-html'
import { porqueNaoTenta, remetenteDoEmail } from '@/lib/email-motivo'
import { botaoDeEmail } from '@/lib/email-botao'

export const APP_URL = process.env.NEXT_PUBLIC_APP_URL || 'https://peaceontax-portal.vercel.app'

export interface ResultadoEmail {
  ok: boolean
  /** Por que NÃO saiu, em uma linha que serve para agir. */
  motivo?: string
}

// A regra de "por que nem tenta" e o remetente moram num modulo PURO, que os
// testes conseguem importar e que o diagnostico (/api/avisos/diag) reusa --
// diagnostico que calcula por conta propria mente na hora que muda o envio.
export { porqueNaoTenta, remetenteDoEmail } from '@/lib/email-motivo'

/** Quanto o envio espera o Resend responder. */
export const PRAZO_DO_EMAIL_MS = 10_000

export async function enviarEmail(to: string, subject: string, html: string): Promise<ResultadoEmail> {
  const key = process.env.RESEND_API_KEY
  const impede = porqueNaoTenta(!!key, to)
  if (impede) return { ok: false, motivo: impede }

  const from = remetenteDoEmail()
  try {
    // Com prazo: o envio da fatura roda dentro do webhook do Stripe e das
    // rotinas diárias. Um Resend que não responde segurava a função até o
    // tempo dela acabar — e a trilha do e-mail, gravada depois, se perdia.
    const r = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
      body: JSON.stringify({ from: `Peace on Tax <${from}>`, to, subject, html }),
      signal: AbortSignal.timeout(PRAZO_DO_EMAIL_MS),
    })
    if (r.ok) return { ok: true }
    // A recusa do Resend é a informação que resolve o caso (dominio nao
    // verificado, remetente nao autorizado, chave revogada). Engolir isso
    // deixava "o cliente nao recebeu" sem nenhuma pista.
    const corpo = await r.text().catch(() => '')
    console.error('[avisos] Resend recusou:', r.status, corpo)
    return { ok: false, motivo: `o Resend recusou (${r.status}) usando ${from}: ${corpo.slice(0, 300)}` }
  } catch (e) {
    const nome = (e as Error)?.name
    if (nome === 'TimeoutError' || nome === 'AbortError') {
      console.error('[avisos] Resend sem resposta em', PRAZO_DO_EMAIL_MS, 'ms')
      return { ok: false, motivo: `o Resend não respondeu em ${PRAZO_DO_EMAIL_MS / 1000} s` }
    }
    console.error('[avisos] Resend:', (e as Error).message)
    return { ok: false, motivo: `falha de rede ao falar com o Resend: ${(e as Error).message}` }
  }
}

/**
 * Mensagem que aparece no portal do cliente (mesma tabela do chat).
 *
 * O erro NÃO se descarta. Quando o e-mail não sai — e sai errado com
 * frequência: domínio não verificado, cadastro sem e-mail — o portal é o
 * único canal que resta. Engolir a falha aqui deixava o cliente sem nenhum
 * aviso e ninguém sabendo.
 */
export async function avisarNoPortal(
  db: any, clientId: string | null | undefined, texto: string,
): Promise<ResultadoEmail> {
  if (!clientId) return { ok: false, motivo: 'cadastro sem id' }
  const { error } = await db.from('chat_messages').insert({
    client_id: clientId, role: 'assistant', channel: 'portal', content: texto,
  })
  if (error) {
    console.error('[avisos] aviso no portal:', error.message)
    return { ok: false, motivo: `o aviso no portal não foi gravado: ${error.message}` }
  }
  return { ok: true }
}

/** Saudação e rodapé com a marca; o miolo vem pronto em HTML. */
export function emailComMarca(opts: { lang?: string | null; nome?: string | null; corpoHtml: string; botao?: { texto: string; url: string } }): string {
  const lang = (opts.lang || 'en').toLowerCase()
  const ola = opts.nome
    ? (lang === 'pt' ? `Olá, ${opts.nome}.` : lang === 'es' ? `Hola, ${opts.nome}.` : `Hello, ${opts.nome}.`)
    : ''
  // O botão leva o link que o cliente precisa (cadastrar o cartão, assinar,
  // pagar): cor SÓLIDA na célula da tabela, por lib/email-botao.ts. A cor no
  // próprio <a> some no Outlook do Windows — texto branco sobre branco.
  const botao = opts.botao
    ? botaoDeEmail({ url: opts.botao.url, texto: opts.botao.texto, lang, alinhar: 'left' })
    : ''
  return `<div style="font-family:Georgia,'Times New Roman',serif;font-size:15px;color:#0f2340;line-height:1.6;max-width:600px">
    ${ola ? `<p>${ola}</p>` : ''}
    ${opts.corpoHtml}
    ${botao}
    <hr style="border:none;border-top:1px solid #e2e8f4;margin:24px 0">
    <p style="font-size:12px;color:#6a7a9a">${FIRM.name} · ${FIRM.address} · ${FIRM.phone} · ${FIRM.email}</p>
  </div>`
}

/** Locale do Stripe Checkout a partir do idioma do cadastro. */
export function localeStripe(lang: string | null | undefined): string {
  const l = (lang || 'en').toLowerCase()
  return l === 'pt' ? 'pt-BR' : l === 'es' ? 'es' : l === 'zh' ? 'zh' : l === 'fr' ? 'fr' : 'en'
}
