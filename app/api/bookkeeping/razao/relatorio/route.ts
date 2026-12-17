// GET /api/bookkeeping/razao/relatorio?clientId=…&from=YYYY-MM-DD&to=YYYY-MM-DD
//   O diário (Journal) de um período, para imprimir: cada lançamento sem
//   banco com as linhas de débito e crédito, os estornos marcados nos dois
//   sentidos e os totais. Equipe com acesso ao cliente. O motivo e quem lançou
//   aparecem só na tela (`.so-tela`).
//
// Lê pela MESMA leitura da tela do diário (lib/razao-servidor.ts,
// listarLancamentos).

import { NextRequest, NextResponse } from 'next/server'
import { getAuth, canAccessClient, serviceDb } from '@/lib/api-auth'
import { barraDoRelatorio, META_RELATORIO, voltarParaAbaDoLivro, escaparHtml } from '@/lib/relatorio-barra'
import { idDaFirma } from '@/lib/caixa-firma'
import { carimboDoRodape } from '@/lib/demonstrativo'
import { periodoDosParametros } from '@/lib/periodo-relatorio'
import { listarLancamentos, MIGRACAO_RAZAO } from '@/lib/razao-servidor'
import { htmlDoDiario, CSS_DOS_IMPRESSOS, TIMBRE_DA_FIRMA, rodapeDoImpresso } from '@/lib/razao-impresso'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
const html = (corpo: string, status = 200) =>
  new NextResponse(corpo, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store, max-age=0' } })
const erro = (msg: string, status: number) =>
  html(`<!doctype html><html><head><meta charset="utf-8">${META_RELATORIO}<title>Journal</title></head>
  <body style="font-family:Georgia,serif;max-width:700px;margin:40px auto;padding:0 20px">
  <h2 style="color:#b02020">Diário não gerado</h2><p style="font-size:14px">${escaparHtml(msg)}</p></body></html>`, status)

export async function GET(req: NextRequest) {
  const auth = await getAuth()
  if (!auth?.isStaff) return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 })
  const sp = req.nextUrl.searchParams
  const clientId = sp.get('clientId') || ''
  if (!UUID.test(clientId)) return NextResponse.json({ error: 'clientId inválido' }, { status: 400 })
  if (!(await canAccessClient(auth, clientId))) return NextResponse.json({ error: 'Sem acesso' }, { status: 403 })
  const periodo = periodoDosParametros(k => sp.get(k))
  if (!periodo) return NextResponse.json({ error: 'Período inválido (from/to).' }, { status: 400 })

  const db = serviceDb()
  const [{ data: cliente, error: errCliente }, lista] = await Promise.all([
    db.from('clients').select('name, business_name').eq('id', clientId).maybeSingle(),
    listarLancamentos(db, clientId, { de: periodo.de, ate: periodo.ate }),
  ])
  if (errCliente) return erro(`falhou ao ler o cliente: ${errCliente.message}`, 500)
  if ('erro' in lista) return erro(lista.erro, 500)
  if (!lista.disponivel) return erro(MIGRACAO_RAZAO, 409)

  // Quem lançou (cosmético, só na tela): a falha não derruba o impresso
  const ids = Array.from(new Set(lista.lancamentos.map(l => String(l.criado_por || '')).filter(i => UUID.test(i))))
  const nomes: Record<string, string> = {}
  if (ids.length) {
    const { data, error: _semNome } = await db.from('team_members').select('user_id, name').in('user_id', ids)
    for (const m of (data || []) as any[]) if (m.user_id) nomes[String(m.user_id)] = String(m.name || '')
  }

  const firmaId = await idDaFirma(db)
  const barra = barraDoRelatorio({ voltarPara: voltarParaAbaDoLivro({ clientId, ehFirma: firmaId === clientId, vista: 'diario' }) })
  const nome = (cliente as any)?.business_name || (cliente as any)?.name || 'Client'
  const miolo = htmlDoDiario({
    cliente: nome, de: periodo.de, ate: periodo.ate,
    lancamentos: lista.lancamentos.map(l => ({ ...l, quem: l.criado_por ? nomes[l.criado_por] || null : null })),
  })
  return html(`<!doctype html><html><head><meta charset="utf-8">${META_RELATORIO}
  <title>Journal — ${escaparHtml(nome)}</title>
  <style>${CSS_DOS_IMPRESSOS}${barra.css}</style></head><body>
  ${barra.html}
  ${TIMBRE_DA_FIRMA}
  ${miolo}
  ${rodapeDoImpresso(carimboDoRodape(new Date()))}
  </body></html>`)
}
