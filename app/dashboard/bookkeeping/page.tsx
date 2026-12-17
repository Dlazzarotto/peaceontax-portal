'use client'
// /dashboard/bookkeeping — Central de Bookkeeping
// Visão de todos os clientes: 🔴 Sem começar · 🟠 Em aberto · ✅ Pronto

import { useState, useEffect } from 'react'
import Link from 'next/link'
import { fmtUS } from '@/lib/format'

/** Quantos alertas aparecem antes do "Ver todos". */
const ALERTAS_VISIVEIS = 5

const WORK_LABEL: Record<string, string> = {
  sem_comecar: '🔴 Sem começar', em_aberto: '🟠 Em aberto', pronto: '✅ Pronto',
}
const WORK_COLOR: Record<string, string> = {
  sem_comecar: '#b02020', em_aberto: '#c06010', pronto: '#1a6b4a',
}
const CONTRACT_LABEL: Record<string, string> = {
  active: 'Ativo', paused: '⏸️ Pausado', payment_failed: '⚠️ Débito falhou',
}

export default function BookkeepingCentral() {
  const [data, setData] = useState<any>(null)
  const [filter, setFilter] = useState<string>('all')
  const [todosAlertas, setTodosAlertas] = useState(false)
  const [resolvendo, setResolvendo] = useState<string | number | null>(null)
  const [msgAlerta, setMsgAlerta] = useState<string | null>(null)

  // Marca UM alerta como resolvido. O botão só existe para quem o servidor
  // disse que pode (podeResolverAlertas) — a rota confere de novo.
  async function resolverAlerta(a: any) {
    if (!window.confirm('Marcar este alerta como resolvido? Ele sai da lista para toda a equipe.')) return
    setResolvendo(a.id); setMsgAlerta(null)
    try {
      const r = await fetch('/api/bookkeeping/alerts', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: a.id }),
      })
      // Texto antes de JSON: a Vercel devolve uma PÁGINA quando a função cai.
      const texto = await r.text()
      let j: any = null
      try { j = JSON.parse(texto) } catch { /* fica null */ }
      if (!r.ok || !j?.ok) { setMsgAlerta(j?.error || `Não deu para marcar o alerta (erro ${r.status}).`); return }
      setData((d: any) => ({ ...d, alerts: (d?.alerts || []).filter((x: any) => x.id !== a.id) }))
    } catch (e: any) {
      setMsgAlerta(`Não deu para marcar o alerta: ${e?.message || e}`)
    } finally {
      setResolvendo(null)
    }
  }

  useEffect(() => {
    // Texto antes de JSON, e o erro vira mensagem: antes, a resposta de erro
    // ({ error }) derrubava a tela em `data.counts` e a falha de rede deixava
    // "Carregando…" para sempre.
    fetch('/api/bookkeeping/overview')
      .then(async r => { const x = await r.text(); try { return JSON.parse(x) } catch { return { error: `erro ${r.status}` } } })
      .then(setData)
      .catch((e: any) => setData({ error: e?.message || 'falha de rede' }))
  }, [])

  if (!data) return <p style={{ color:'#6a7a9a', fontSize:14 }}>Carregando…</p>
  if (data.error || !data.counts) {
    return <p style={{ color:'#b02020', fontSize:14 }}>Não foi possível carregar a central: {data.error || 'resposta incompleta'}.</p>
  }

  const rows = (data.clients || []).filter((c: any) => filter === 'all' || c.workStatus === filter)

  const statCard = (key: string, label: string, value: number, color: string) => (
    <div key={key} onClick={() => setFilter(f => f === key ? 'all' : key)}
      style={{ cursor:'pointer', background: filter === key ? color : '#fff',
        color: filter === key ? '#fff' : '#0f2340',
        borderRadius:14, padding:'16px 20px', border:`2px solid ${color}`, minWidth:150, flex:1 }}>
      <div style={{ fontSize:30, fontWeight:800 }}>{value}</div>
      <div style={{ fontSize:13, fontWeight:700, marginTop:2, opacity:0.9 }}>{label}</div>
    </div>
  )

  return (
    <div>
      <h1 style={{ fontFamily:'Georgia,serif', fontSize:24, color:'#0f2340', margin:'0 0 4px' }}>
        📊 Central de Bookkeeping
      </h1>
      <p style={{ color:'#6a7a9a', fontSize:13.5, margin:'0 0 20px' }}>
        Todos os clientes de bookkeeping — clique num card para filtrar, e no cliente para trabalhar.
      </p>

      {/* Alertas de cobrança — só os que ainda valem: o que foi pago, cancelado
          ou repetido sai sozinho (lib/alertas-de-cobranca.ts). */}
      {((data.alerts || []).length > 0 || data.alertasAviso) && (
        <div style={{ background:'#fee2e2', border:'1.5px solid #b02020', borderRadius:12, padding:'12px 16px', marginBottom:18 }}>
          <div style={{ fontSize:13, fontWeight:800, color:'#b02020', marginBottom:6 }}>
            ⚠️ Alertas de cobrança{(data.alerts || []).length > 0 ? ` (${data.alerts.length})` : ''}
          </div>
          {(todosAlertas ? (data.alerts || []) : (data.alerts || []).slice(0, ALERTAS_VISIVEIS)).map((a: any) => (
            <div key={a.id} style={{ display:'flex', gap:10, alignItems:'flex-start', flexWrap:'wrap',
              fontSize:12.5, color:'#7a1a1a', padding:'6px 0', borderTop:'1px solid #f7c4c4' }}>
              <div style={{ flex:'1 1 220px', minWidth:0 }}>
                {a.dia && <span style={{ fontWeight:700, color:'#9a3a3a' }}>{fmtUS(a.dia)} · </span>}
                {a.message}
                {a.client_id && (
                  <> <Link href={`/clients/${a.client_id}`} style={{ color:'#b02020', fontWeight:700, whiteSpace:'nowrap' }}>abrir cliente →</Link></>
                )}
              </div>
              {data.podeResolverAlertas && (
                <button onClick={() => resolverAlerta(a)} disabled={resolvendo !== null}
                  style={{ flex:'0 0 auto', background:'#fff', color:'#1a6b4a', border:'1.5px solid #1a6b4a', borderRadius:8,
                    padding:'4px 10px', fontSize:12, fontWeight:700, cursor: resolvendo !== null ? 'wait' : 'pointer' }}>
                  {resolvendo === a.id ? 'Marcando…' : '✓ Resolvido'}
                </button>
              )}
            </div>
          ))}
          {(data.alerts || []).length > ALERTAS_VISIVEIS && (
            <button onClick={() => setTodosAlertas(t => !t)}
              style={{ marginTop:6, background:'none', border:'none', color:'#b02020', fontWeight:700, fontSize:12.5, cursor:'pointer', padding:0 }}>
              {todosAlertas ? 'Mostrar menos' : `Ver todos (${data.alerts.length})`}
            </button>
          )}
          {msgAlerta && <div style={{ fontSize:12, color:'#7a1a1a', fontWeight:700, marginTop:6 }}>{msgAlerta}</div>}
          {data.alertasAviso && <div style={{ fontSize:11.5, color:'#7a5a00', marginTop:6 }}>{data.alertasAviso}</div>}
        </div>
      )}

      {/* Cards de status */}
      <div style={{ display:'flex', gap:12, marginBottom:22, flexWrap:'wrap' }}>
        {statCard('em_aberto', '🟠 Em aberto (para revisar)', data.counts.em_aberto, '#c06010')}
        {statCard('sem_comecar', '🔴 Sem começar', data.counts.sem_comecar, '#b02020')}
        {statCard('pronto', '✅ Pronto', data.counts.pronto, '#1a6b4a')}
      </div>

      {/* Tabela */}
      <div style={{ background:'#fff', borderRadius:14, border:'1px solid #e2e8f4', overflow:'auto' }}>
        <table style={{ width:'100%', borderCollapse:'collapse', minWidth:820 }}>
          <thead><tr style={{ background:'#f8faff' }}>
            {['Cliente','Status','Contrato','Para revisar','No registro',`Transações ${data.year}`,''].map(h =>
              <th key={h} style={{ padding:'11px 16px', textAlign:'left', fontSize:11, fontWeight:700, color:'#6a7a9a', textTransform:'uppercase' as const, borderBottom:'1px solid #e2e8f4' }}>{h}</th>)}
          </tr></thead>
          <tbody>
            {rows.length === 0 ? (
              <tr><td colSpan={7} style={{ padding:30, textAlign:'center', color:'#9aaab0', fontSize:13 }}>
                Nenhum cliente {filter !== 'all' ? 'neste status' : 'de bookkeeping ainda'}.
              </td></tr>
            ) : rows.map((c: any) => (
              <tr key={c.clientId} style={{ borderBottom:'1px solid #f0f4fa' }}>
                <td style={{ padding:'12px 16px', fontSize:14, fontWeight:700, color:'#0f2340' }}>{c.name}</td>
                <td style={{ padding:'12px 16px' }}>
                  <span style={{ fontSize:12, padding:'3px 12px', borderRadius:20, fontWeight:800,
                    background:`${WORK_COLOR[c.workStatus]}15`, color:WORK_COLOR[c.workStatus] }}>
                    {WORK_LABEL[c.workStatus]}
                  </span>
                </td>
                <td style={{ padding:'12px 16px', fontSize:12.5, color:'#3a4a5a' }}>
                  {c.contract
                    ? <>${Number(c.contract.monthly).toFixed(0)}/mês · {CONTRACT_LABEL[c.contract.status] || c.contract.status}</>
                    : <span style={{ color:'#9aaab0' }}>sem contrato</span>}
                </td>
                <td style={{ padding:'12px 16px', fontSize:15, fontWeight:800, color: c.forReview > 0 ? '#c06010' : '#c9d2e0' }}>
                  {c.forReview}
                </td>
                <td style={{ padding:'12px 16px', fontSize:15, fontWeight:800, color:'#1a6b4a' }}>{c.inRegister}</td>
                <td style={{ padding:'12px 16px', fontSize:13, fontWeight:700,
                  color: c.yearExcess > 0 ? '#b02020' : '#2D3278' }}
                  title={c.yearLimit != null
                    ? `Franquia do período: ${c.yearLimit}${c.yearPartial ? ' (ano em curso, até este mês)' : ''}${c.yearExcess > 0 ? ` — ${c.yearExcess} acima` : ''}`
                    : undefined}>
                  {c.yearCount}{c.yearLimit != null ? ` / ${c.yearLimit}` : ''}
                  {c.yearExcess > 0 && ' ⚠️'}
                </td>
                <td style={{ padding:'12px 16px' }}>
                  <Link href={`/clients/${c.clientId}`}
                    style={{ background:'#2D3278', color:'#fff', padding:'8px 16px', borderRadius:8, fontSize:12.5, fontWeight:700, textDecoration:'none', whiteSpace:'nowrap' as const }}>
                    Trabalhar →
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}
