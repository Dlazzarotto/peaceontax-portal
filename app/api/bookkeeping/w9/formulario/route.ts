// /api/bookkeeping/w9/formulario — o FORMULÁRIO W-9 que se acabou de preencher, para imprimir
//
// POST (formulário) clientId, prestador, dados (JSON do formulário)
//        → a folha no modelo do IRS com o que foi digitado e a linha da
//          assinatura EM BRANCO: é o papel que o prestador confere e assina.
//          NÃO grava nada — salvar é o POST de /api/bookkeeping/w9.
//
// Por que POST, numa aba nova: o número digitado vai no CORPO (nunca na URL:
// log, Referer, histórico), e a impressão segue o caminho de todo impresso do
// sistema — a barra com Voltar e Imprimir, que já funciona no celular. Não
// precisa da chave nem das migrações: não grava nem lê o W-9.
//
// QUEM: a mesma regra da tela (lib/w9-acesso.ts). E o pedido tem de vir de
// uma página do próprio sistema (Origin): a folha leva texto do corpo, e um
// site de fora não pode fabricar um "W-9" no endereço do sistema.

import { NextRequest, NextResponse } from 'next/server'
import { getAuth, serviceDb } from '@/lib/api-auth'
import { getUser } from '@/lib/supabase-server'
import { barraDoRelatorio, META_RELATORIO, escaparHtml } from '@/lib/relatorio-barra'
import { TELA_W9 } from '@/lib/w9'
import { camposDoFormulario, linhasDoSolicitante, htmlDoFormularioPreenchido, CSS_DO_W9 } from '@/lib/w9-impresso'
import { acessoAoW9, recusouW9 } from '@/lib/w9-acesso'

export const dynamic = 'force-dynamic'

const html = (corpo: string, status = 200) =>
  new NextResponse(corpo, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store, max-age=0', 'referrer-policy': 'no-referrer' } })
const erro = (msg: string, status: number) =>
  html(`<!doctype html><html><head><meta charset="utf-8">${META_RELATORIO}<title>Form W-9</title></head>
  <body style="font-family:Arial,sans-serif;max-width:700px;margin:40px auto;padding:0 20px">
  <h2 style="color:#b02020">W-9</h2><p style="font-size:14px">${escaparHtml(msg)}</p></body></html>`, status)

/** O pedido veio de uma página do próprio sistema? Sem Origin (navegador antigo), vale o Referer. */
function daCasa(req: NextRequest): boolean {
  const host = req.headers.get('host') || ''
  const de = req.headers.get('origin') || req.headers.get('referer') || ''
  try { return !!host && new URL(de).host === host } catch { return false }
}

export async function POST(req: NextRequest) {
  if (!daCasa(req)) return erro('Abra o formulário pela tela do W-9.', 403)
  const form = await req.formData().catch(() => null)
  const clientId = String(form?.get('clientId') || '')
  const quem = await acessoAoW9(clientId, await getAuth(), getUser)
  if (recusouW9(quem)) return erro(quem.erro, quem.status)
  let dados: any
  try { dados = JSON.parse(String(form?.get('dados') || '{}')) } catch { return erro('Formulário ilegível: volte e imprima de novo.', 400) }
  const prestador = String(form?.get('prestador') || '').replace(/\s+/g, ' ').trim().slice(0, 200)

  const { data: cliente, error } = await serviceDb().from('clients')
    .select('name, business_name, address_line1, address_line2, city, state, zip').eq('id', clientId).maybeSingle()
  if (error) return erro(`Cliente não lido: ${error.message}`, 500)

  const tela = quem.tipo === 'equipe' ? '/dashboard/w9' : '/portal/w9'
  const voltar = `${tela}?${new URLSearchParams({ cliente: clientId, prestador })}`
  // A barra devolve { css, html } — interpolada inteira, sairia "[object Object]".
  const barra = barraDoRelatorio({ voltarPara: voltar, painelPara: quem.tipo === 'equipe' ? '/dashboard' : '/portal' })
  const campos = camposDoFormulario(dados)
  return html(`<!doctype html><html><head><meta charset="utf-8">${META_RELATORIO}<meta name="referrer" content="no-referrer">
  <title>Form W-9 — ${escaparHtml(campos.nome || prestador)}</title><style>${CSS_DO_W9}${barra.css}</style></head><body>
  ${barra.html}
  <div class="folha">
  ${htmlDoFormularioPreenchido({ folha: { campos, solicitante: linhasDoSolicitante(cliente as any), assinatura: { tipo: 'em_branco' } }, nota: TELA_W9[quem.idioma].notaDoImpresso })}
  </div></body></html>`)
}
