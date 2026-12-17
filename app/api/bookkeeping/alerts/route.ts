// GET   /api/bookkeeping/alerts — resumo para o dashboard da equipe:
//       clientes com transações em aberto + alertas de cobrança que ainda valem
// PATCH /api/bookkeeping/alerts { id } — marca UM alerta como resolvido, à mão.
//       Quem tem a chave `receber` (podeResolverAlertas) e pode abrir o cliente
//       do alerta. Grava quem e quando; nada se apaga.
//
// Os alertas saem de `alertasDaEquipe` (lib/alertas-servidor.ts), a MESMA
// leitura da central de bookkeeping: o que já não vale sai sozinho (débito
// pago, plano encerrado…), o aviso repetido do mesmo assunto vira um só.

import { NextResponse } from 'next/server'
import { getAuth, serviceDb, clientesOcultos, canAccessClient } from '@/lib/api-auth'
import { permissoesFinanceiro } from '@/lib/billing-perms'
import { podeResolverAlertas } from '@/lib/alertas-de-cobranca'
import { alertasDaEquipe, idDeAlertaValido, MIGRACAO_DOS_ALERTAS } from '@/lib/alertas-servidor'
import { colunaAusente } from '@/lib/caixa-firma'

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

  // Alertas de cobrança que ainda valem. O alerta leva o NOME do cliente na
  // mensagem ("Débito de $350 de <cliente> falhou"): o de quem a pessoa não
  // pode abrir fica fora, pelo mesmo escopo das transações.
  const al = await alertasDaEquipe(db, { ocultos, perms: await permissoesFinanceiro(auth.userId) })
  if (al.erro) return NextResponse.json({ error: `Nao foi possivel ler os alertas: ${al.erro}` }, { status: 500 })

  return NextResponse.json({
    openTransactions,
    totalOpen: openTransactions.reduce((s, c) => s + c.count, 0),
    planAlerts: al.alertas,
    podeResolverAlertas: al.podeResolver,
    alertasAviso: al.aviso,
  })
}

/**
 * Marca UM alerta como resolvido. A chave é a mesma que a central usa para
 * mostrar o botão (podeResolverAlertas) — a tela recebe a decisão pronta.
 * Alerta de cliente que a pessoa não pode abrir responde "não encontrado":
 * ela nem o vê na lista, e a resposta não confirma que ele existe.
 */
export async function PATCH(req: Request) {
  const auth = await getAuth()
  if (!auth?.isStaff) return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 })
  const perms = await permissoesFinanceiro(auth.userId)
  if (!podeResolverAlertas(perms)) {
    return NextResponse.json({ error: 'Marcar alerta como resolvido é de quem recebe pagamentos (gerente ou sócio, ou quem o sócio autorizou).' }, { status: 403 })
  }
  const corpo = await req.json().catch(() => null)
  const id = corpo?.id
  if (!idDeAlertaValido(id)) return NextResponse.json({ error: 'Alerta inválido.' }, { status: 400 })

  const db = serviceDb()
  const { data: alerta, error: errLer } = await db.from('plan_alerts')
    .select('id, client_id, resolved').eq('id', id).maybeSingle()
  if (errLer) return NextResponse.json({ error: `Nao foi possivel ler o alerta: ${errLer.message}` }, { status: 500 })
  if (!alerta || (alerta.client_id && !(await canAccessClient(auth, alerta.client_id)))) {
    return NextResponse.json({ error: 'Alerta não encontrado.' }, { status: 404 })
  }
  if (alerta.resolved) return NextResponse.json({ ok: true, jaEstava: true })

  // Só a linha ainda aberta: se a conferência automática resolveu entre a
  // leitura e o clique, o motivo dela fica (e a resposta diz que já estava).
  const { data: feitas, error: errGravar } = await db.from('plan_alerts')
    .update({ resolved: true, resolved_at: new Date().toISOString(), resolved_by: auth.userId, resolution: 'manual' })
    .eq('id', id).eq('resolved', false).select('id')
  if (errGravar) {
    // Sem as colunas da migração, resolver seria apagar sem dizer quem nem quando.
    if (colunaAusente(errGravar)) {
      return NextResponse.json({ error: `Falta rodar ${MIGRACAO_DOS_ALERTAS}: sem ela não há onde guardar quem resolveu e quando.` }, { status: 409 })
    }
    return NextResponse.json({ error: `Nao foi possivel marcar o alerta: ${errGravar.message}` }, { status: 500 })
  }
  return NextResponse.json({ ok: true, jaEstava: !(feitas || []).length })
}
