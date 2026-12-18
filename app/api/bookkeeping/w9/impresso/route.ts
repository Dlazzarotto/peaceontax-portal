// /api/bookkeeping/w9/impresso — a cópia impressa de UM W-9 guardado
//
// GET  ?id         → a cópia com o número MASCARADO: a equipe que abre o
//                    cliente e o próprio cliente empresa, pelo portal
// POST (formulário) id, senha, motivo
//                  → a cópia com o número INTEIRO: sócio e gerente, com a
//                    PRÓPRIA senha e o motivo; a trilha (payee_w9_views,
//                    'imprimir') é gravada ANTES de o número sair
//
// A folha é a mesma do formulário que se preenche (lib/w9-impresso.ts): a
// cópia guardada e o papel que o prestador assinou saem iguais. O POST vem de
// um formulário da tela que abre o impresso numa aba nova — senha no corpo,
// nunca na URL. QUEM abre o cliente: lib/w9-acesso.ts, a regra da tela.

import { NextRequest, NextResponse } from 'next/server'
import { getAuth, serviceDb } from '@/lib/api-auth'
import { getUser } from '@/lib/supabase-server'
import { conferirSenhaDaPessoa } from '@/lib/senha-da-pessoa'
import { barraDoRelatorio, META_RELATORIO, escaparHtml } from '@/lib/relatorio-barra'
import { podeRevelarW9 } from '@/lib/w9'
import { htmlDoW9, linhasDoSolicitante, CSS_DO_W9 } from '@/lib/w9-impresso'
import { acessoAoW9, recusouW9, type QuemAbreOW9 } from '@/lib/w9-acesso'
import { clienteDoW9, w9ParaImprimir, revelarTin, FaltaMigracaoDoW9, MIGRACAO_W9 } from '@/lib/w9-servidor'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
const html = (corpo: string, status = 200) =>
  new NextResponse(corpo, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store, max-age=0', 'referrer-policy': 'no-referrer' } })
const erro = (msg: string, status: number) =>
  html(`<!doctype html><html><head><meta charset="utf-8">${META_RELATORIO}<title>Form W-9</title></head>
  <body style="font-family:Arial,sans-serif;max-width:700px;margin:40px auto;padding:0 20px">
  <h2 style="color:#b02020">W-9 não impresso</h2><p style="font-size:14px">${escaparHtml(msg)}</p></body></html>`, status)

/** Quem chama, e se abre o cliente DESTE W-9 (o id chega de fora: o cliente dele decide). */
async function acesso(id: string): Promise<{ quem: QuemAbreOW9; clientId: string } | NextResponse> {
  if (!UUID.test(id)) return erro('id inválido.', 400)
  let clientId: string | null
  try { clientId = await clienteDoW9(serviceDb(), id) } catch (e) {
    return e instanceof FaltaMigracaoDoW9 ? erro(MIGRACAO_W9, 409) : erro(String((e as Error).message), 500)
  }
  if (!clientId) return erro('W-9 não encontrado.', 404)
  const quem = await acessoAoW9(clientId, await getAuth(), getUser)
  if (recusouW9(quem)) return erro(quem.erro, quem.status)
  return { quem, clientId }
}

async function pagina(id: string, a: { quem: QuemAbreOW9; clientId: string }, tinInteiro: string | null, revelado: { por: string; motivo: string; em: string } | null, linha?: any) {
  const db = serviceDb()
  let l = linha
  if (!l) {
    try { l = await w9ParaImprimir(db, id) } catch (e) { return erro(String((e as Error).message), 500) }
    if (!l) return erro('W-9 não encontrado.', 404)
  }
  const { data: cliente, error: eCli } = await db.from('clients')
    .select('name, business_name, address_line1, address_line2, city, state, zip').eq('id', a.clientId).maybeSingle()
  if (eCli) return erro(`Cliente não lido: ${eCli.message}`, 500)
  const equipe = a.quem.tipo === 'equipe'
  const voltar = `${equipe ? '/dashboard/w9' : '/portal/w9'}?${new URLSearchParams({ cliente: a.clientId, prestador: String(l.prestador || '') })}`
  // A barra devolve { css, html } — interpolada inteira, saía "[object Object]" no lugar dela.
  const barra = barraDoRelatorio({ voltarPara: voltar, painelPara: equipe ? '/dashboard' : '/portal' })
  return html(`<!doctype html><html><head><meta charset="utf-8">${META_RELATORIO}<meta name="referrer" content="no-referrer">
  <title>Form W-9 — ${escaparHtml(l.nome || '')}</title><style>${CSS_DO_W9}${barra.css}</style></head><body>
  ${barra.html}
  <div class="folha">
  ${htmlDoW9({ linha: l, solicitante: linhasDoSolicitante(cliente as any), tinInteiro, revelado })}
  </div></body></html>`)
}

export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get('id') || ''
  const a = await acesso(id)
  if (a instanceof NextResponse) return a
  return pagina(id, a, null, null)
}

export async function POST(req: NextRequest) {
  const form = await req.formData().catch(() => null)
  const id = String(form?.get('id') || '')
  const a = await acesso(id)
  if (a instanceof NextResponse) return a
  if (a.quem.tipo !== 'equipe' || !podeRevelarW9(a.quem.nivel)) return erro('Só o sócio e o gerente imprimem o número inteiro.', 403)
  const motivo = String(form?.get('motivo') || '').trim()
  if (motivo.length < 3) return erro('Diga o motivo de imprimir o número inteiro.', 400)
  const senha = await conferirSenhaDaPessoa(a.quem.userId, form?.get('senha'), 'imprimir o número fiscal inteiro.')
  if (senha.ok === false) return erro(senha.erro, senha.status)
  try {
    const r = await revelarTin(serviceDb(), { id, staffId: a.quem.userId, motivo, acao: 'imprimir' })
    const em = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', dateStyle: 'short', timeStyle: 'short' }).format(new Date())
    return pagina(id, a, r.tin, { por: senha.email, motivo, em }, r.linha)
  } catch (e) {
    return e instanceof FaltaMigracaoDoW9 ? erro(MIGRACAO_W9, 409) : erro(String((e as Error).message), 500)
  }
}
