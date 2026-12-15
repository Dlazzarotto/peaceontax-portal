// GET /api/bookkeeping/alerts — resumo para o dashboard da equipe:
// clientes com transações em aberto + alertas de planos não resolvidos

import { NextResponse } from 'next/server'
import { getAuth, serviceDb, clientesOcultos } from '@/lib/api-auth'

export async function GET() {
  const auth = await getAuth()
  if (!auth?.isStaff) return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 })

  const db = serviceDb()

  // Transações pendentes agrupadas por cliente
  const { data: pending } = await db
    .from('bank_transactions')
    .select('client_id, clients(name)')
    .eq('status', 'pending')
    .limit(5000)

  // Escopo por TIPO: nome e volume de empresa nao entram no painel de quem
  // nao pode abrir empresa -- e a carteira inteira que se le por ai.
  const { ocultos, erro: errEscopo } = await clientesOcultos(auth)
  if (errEscopo) return NextResponse.json({ error: errEscopo }, { status: 500 })

  const byClient: Record<string, { name: string; count: number }> = {}
  for (const t of (pending || []) as any[]) {
    const id = t.client_id
    if (ocultos.has(id)) continue
    if (!byClient[id]) byClient[id] = { name: t.clients?.name || 'Cliente', count: 0 }
    byClient[id].count++
  }
  const openTransactions = Object.entries(byClient)
    .map(([clientId, v]) => ({ clientId, ...v }))
    .sort((a, b) => b.count - a.count)

  // Alertas de planos não resolvidos (falha de débito etc.)
  const { data: alerts } = await db
    .from('plan_alerts')
    .select('id, client_id, type, message, created_at')
    .eq('resolved', false)
    .order('created_at', { ascending: false })
    .limit(20)

  // O alerta leva o NOME do cliente na mensagem ("Débito de $350 de <cliente>
  // falhou", "a fatura INV-… de <cliente> não chegou por e-mail"): o alerta de
  // quem a pessoa não pode abrir fica fora, pelo mesmo escopo das transações.
  const visiveis = (alerts || []).filter((a: any) => !a.client_id || !ocultos.has(a.client_id))

  return NextResponse.json({
    openTransactions,
    totalOpen: openTransactions.reduce((s, c) => s + c.count, 0),
    planAlerts: visiveis,
  })
}
