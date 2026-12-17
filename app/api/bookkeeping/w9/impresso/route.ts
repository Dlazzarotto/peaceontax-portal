// /api/bookkeeping/w9/impresso — a cópia impressa de UM W-9 guardado
//
// GET  ?id         → a cópia com o número MASCARADO (a equipe que abre o cliente)
// POST (formulário) id, senha, motivo
//                  → a cópia com o número INTEIRO: sócio e gerente, com a
//                    PRÓPRIA senha e o motivo; a trilha (payee_w9_views,
//                    'imprimir') é gravada ANTES de o número sair
//
// O IRS pode pedir a cópia em papel do W-9 eletrônico; quem prepara o 1099
// precisa do número. O POST vem de um formulário da tela que abre o impresso
// numa aba nova — senha no corpo, nunca na URL.

import { NextRequest, NextResponse } from 'next/server'
import { getAuth, canAccessClient, serviceDb } from '@/lib/api-auth'
import { getStaffLevel } from '@/lib/staff-perms'
import { conferirSenhaDaPessoa } from '@/lib/senha-da-pessoa'
import { barraDoRelatorio, META_RELATORIO, escaparHtml } from '@/lib/relatorio-barra'
import { FIRM } from '@/lib/firma'
import { podeRevelarW9 } from '@/lib/w9'
import { htmlDoW9, CSS_DO_W9 } from '@/lib/w9-impresso'
import { clienteDoW9, w9ParaImprimir, revelarTin, FaltaMigracaoDoW9, MIGRACAO_W9 } from '@/lib/w9-servidor'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
const html = (corpo: string, status = 200) =>
  new NextResponse(corpo, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store, max-age=0', 'referrer-policy': 'no-referrer' } })
const erro = (msg: string, status: number) =>
  html(`<!doctype html><html><head><meta charset="utf-8">${META_RELATORIO}<title>Form W-9</title></head>
  <body style="font-family:Georgia,serif;max-width:700px;margin:40px auto;padding:0 20px">
  <h2 style="color:#b02020">W-9 não impresso</h2><p style="font-size:14px">${escaparHtml(msg)}</p></body></html>`, status)

/** Quem chama, e se abre o cliente DESTE W-9. */
async function acesso(id: string): Promise<{ userId: string; clientId: string } | NextResponse> {
  const auth = await getAuth()
  if (!auth?.isStaff) return erro('Acesso restrito à equipe.', 403)
  if (!UUID.test(id)) return erro('id inválido.', 400)
  let clientId: string | null
  try { clientId = await clienteDoW9(serviceDb(), id) } catch (e) {
    return e instanceof FaltaMigracaoDoW9 ? erro(MIGRACAO_W9, 409) : erro(String((e as Error).message), 500)
  }
  if (!clientId) return erro('W-9 não encontrado.', 404)
  if (!(await canAccessClient(auth, clientId))) return erro('Sem acesso a este cliente.', 403)
  return { userId: auth.userId, clientId }
}

async function pagina(id: string, clientId: string, tinInteiro: string | null, revelado: { por: string; motivo: string; em: string } | null, linha?: any) {
  const db = serviceDb()
  let l = linha
  if (!l) {
    try { l = await w9ParaImprimir(db, id) } catch (e) { return erro(String((e as Error).message), 500) }
    if (!l) return erro('W-9 não encontrado.', 404)
  }
  const { data: cliente, error: eCli } = await db.from('clients').select('name, business_name').eq('id', clientId).maybeSingle()
  if (eCli) return erro(`Cliente não lido: ${eCli.message}`, 500)
  const solicitante = (cliente as any)?.business_name || (cliente as any)?.name || ''
  const voltar = `/dashboard/w9?cliente=${encodeURIComponent(clientId)}&prestador=${encodeURIComponent(String(l.prestador || ''))}`
  // A barra devolve { css, html } — interpolada inteira, saía "[object Object]" no lugar dela.
  const barra = barraDoRelatorio({ voltarPara: voltar })
  return html(`<!doctype html><html><head><meta charset="utf-8">${META_RELATORIO}<meta name="referrer" content="no-referrer">
  <title>Form W-9 — ${escaparHtml(l.nome || '')}</title><style>${CSS_DO_W9}${barra.css}</style></head><body>
  ${barra.html}
  <div class="folha">
  ${htmlDoW9({ linha: l, solicitante, tinInteiro, revelado })}
  <div class="pe">${escaparHtml(FIRM.name)} · ${escaparHtml(FIRM.address)} · ${escaparHtml(FIRM.phone)} — record kept for ${escaparHtml(solicitante)}</div>
  </div></body></html>`)
}

export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get('id') || ''
  const a = await acesso(id)
  if (a instanceof NextResponse) return a
  return pagina(id, a.clientId, null, null)
}

export async function POST(req: NextRequest) {
  const form = await req.formData().catch(() => null)
  const id = String(form?.get('id') || '')
  const a = await acesso(id)
  if (a instanceof NextResponse) return a
  if (!podeRevelarW9(await getStaffLevel(a.userId))) return erro('Só o sócio e o gerente imprimem o número inteiro.', 403)
  const motivo = String(form?.get('motivo') || '').trim()
  if (motivo.length < 3) return erro('Diga o motivo de imprimir o número inteiro.', 400)
  const senha = await conferirSenhaDaPessoa(a.userId, form?.get('senha'), 'imprimir o número fiscal inteiro.')
  if (senha.ok === false) return erro(senha.erro, senha.status)
  try {
    const r = await revelarTin(serviceDb(), { id, staffId: a.userId, motivo, acao: 'imprimir' })
    const em = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', dateStyle: 'short', timeStyle: 'short' }).format(new Date())
    return pagina(id, a.clientId, r.tin, { por: senha.email, motivo, em }, r.linha)
  } catch (e) {
    return e instanceof FaltaMigracaoDoW9 ? erro(MIGRACAO_W9, 409) : erro(String((e as Error).message), 500)
  }
}
