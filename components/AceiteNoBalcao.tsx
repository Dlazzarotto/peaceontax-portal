'use client'
// O aceite do contrato no balcão (decisão do sócio, 12/2026): o cliente está
// na mesa, lê o contrato na tela da equipe, marca, digita o nome — e o
// aceite fica gravado com quem da equipe estava junto. No débito, aparece o
// QR do cadastro no Stripe (o cliente paga pelo próprio telefone); no
// contrato por fatura, o contrato ativa e, se ele autorizou os serviços
// avulsos, aparece o QR do cadastro do cartão.
//
// O texto é o MESMO do portal (GET /api/billing/contratos?aceite=), e a tela
// manda de volta o sha256 do que mostrou: contrato editado no meio é recusado.

import { useEffect, useState } from 'react'

async function pedirJson(url: string, init?: RequestInit) {
  const r = await fetch(url, init)
  const bruto = await r.text()
  try { return JSON.parse(bruto) } catch { return { error: `O servidor respondeu ${r.status} sem dados.` } }
}

export default function AceiteNoBalcao({ pl, onFechar, onFeito }: {
  pl: any
  onFechar: () => void
  /** a mensagem do servidor e, quando houver, o QR do Stripe */
  onFeito: (mensagem: string, qr: { url: string; qr: string } | null) => void
}) {
  const [dados, setDados] = useState<any>(null)
  const [erro, setErro] = useState('')
  const [aceito, setAceito] = useState(false)
  const [avulso, setAvulso] = useState(false)
  const [nome, setNome] = useState('')
  const [busy, setBusy] = useState(false)

  const carregar = async () => {
    setErro(''); setDados(null); setAceito(false)
    const d = await pedirJson(`/api/billing/contratos?aceite=${pl.id}`)
    if (d?.error) setErro(d.error); else setDados(d)
  }
  useEffect(() => { carregar() }, [pl.id]) // eslint-disable-line react-hooks/exhaustive-deps

  const registrar = async () => {
    setBusy(true); setErro('')
    const d = await pedirJson('/api/billing/contratos', {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: pl.id, action: 'aceite_balcao', aceito, sha: dados?.sha, nome,
        avulso, shaAvulso: avulso ? dados?.autorizacao?.sha : undefined,
      }),
    })
    setBusy(false)
    if (!d?.ok) {
      setErro(d?.error || 'O aceite não foi registrado.')
      // O contrato mudou desde que a tela abriu: carrega o texto novo.
      if (/mudou/.test(String(d?.error || ''))) carregar()
      return
    }
    onFeito(d.message, d.url && d.qr ? { url: d.url, qr: d.qr } : null)
  }

  const R = dados?.rotulos || {}
  const pode = !!dados && aceito && nome.trim().length >= 3 && !busy
  return (
    <div onClick={onFechar} style={{ position: 'fixed', inset: 0, background: 'rgba(15,35,64,0.55)', zIndex: 300, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: 14, padding: 20, width: 'min(860px, 100%)', maxHeight: '94vh', overflow: 'auto' }}>
        <h3 style={{ fontFamily: 'Georgia,serif', fontSize: 18, color: '#0F2340', margin: '0 0 4px', fontWeight: 400 }}>
          Aceite no balcão — {dados?.cliente || pl.cliente}
        </h3>
        <p style={{ fontSize: 13, color: '#6A7A9A', margin: '0 0 12px' }}>
          Mostre a tela ao cliente: ele lê o contrato, marca e digita o nome. O aceite fica registrado com você como testemunha.
        </p>
        {erro && <div style={{ background: '#FDECEC', color: '#B02020', borderRadius: 8, padding: '10px 12px', fontSize: 13, fontWeight: 700, marginBottom: 10 }}>⚠️ {erro}</div>}
        {!dados && !erro && <p style={{ fontSize: 13, color: '#6A7A9A' }}>Carregando o contrato…</p>}
        {dados && (
          <>
            {dados.jaAceito && (
              <div style={{ background: '#E8F5EE', color: '#1A6B4A', borderRadius: 8, padding: '8px 12px', fontSize: 12.5, marginBottom: 10 }}>
                Este contrato já foi aceito ({dados.jaAceito.origem === 'portal' ? 'pelo portal' : 'no balcão'}). Registrar segue para o próximo passo sem gravar outro aceite.
              </div>
            )}
            <iframe title="Contrato" srcDoc={dados.html} sandbox="" style={{ width: '100%', height: '48vh', border: '1px solid #D8E0EE', borderRadius: 10 }} />
            <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', fontSize: 14, margin: '12px 0 6px', cursor: 'pointer' }}>
              <input type="checkbox" checked={aceito} onChange={e => setAceito(e.target.checked)} style={{ marginTop: 3, width: 18, height: 18 }} />
              <span>{R.aceitoContrato}</span>
            </label>
            <label style={{ display: 'flex', gap: 10, alignItems: 'flex-start', fontSize: 14, margin: '6px 0', cursor: 'pointer' }}>
              <input type="checkbox" checked={avulso} onChange={e => setAvulso(e.target.checked)} style={{ marginTop: 3, width: 18, height: 18 }} />
              <span>{R.autorizoAvulsos}</span>
            </label>
            <details style={{ margin: '0 0 10px 28px' }}>
              <summary style={{ fontSize: 12.5, color: '#2D3278', cursor: 'pointer' }}>Ler a autorização</summary>
              <div style={{ whiteSpace: 'pre-wrap', fontSize: 12.5, color: '#3A4A5A', border: '1px solid #D8E0EE', borderRadius: 8, padding: 10, marginTop: 6, maxHeight: 200, overflow: 'auto' }}>
                {dados.autorizacao?.texto}
              </div>
            </details>
            <input value={nome} onChange={e => setNome(e.target.value)} placeholder={R.nomeNoBalcao}
              style={{ width: '100%', boxSizing: 'border-box', padding: '10px 12px', border: '1px solid #C9D3E3', borderRadius: 8, fontSize: 14, margin: '4px 0 12px' }} />
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' }}>
              <button onClick={onFechar} style={{ background: '#fff', border: '1px solid #C9D3E3', borderRadius: 8, padding: '10px 16px', fontSize: 13.5, cursor: 'pointer' }}>Cancelar</button>
              <button onClick={registrar} disabled={!pode}
                style={{ background: pode ? '#5A1A8A' : '#C9CED8', color: '#fff', border: 'none', borderRadius: 8, padding: '10px 18px', fontSize: 13.5, fontWeight: 700, cursor: pode ? 'pointer' : 'not-allowed' }}>
                {busy ? 'Registrando…' : (dados.forma === 'fatura' ? 'Registrar o aceite e ativar' : 'Registrar o aceite e mostrar o QR')}
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
