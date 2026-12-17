'use client'
// ConfirmarComSenha — o quadro do princípio 3: ação sensível pede o MOTIVO e
// a senha da própria pessoa. Usado pelo diário e pelos bens (lançar,
// estornar, cadastrar, baixar, excluir). Quem confere é a ROTA; o quadro só
// junta os dois campos, trava o botão enquanto grava (dois cliques gravariam
// duas vezes) e mostra a recusa sem fechar — senha errada não perde o motivo.

import { useState } from 'react'

export async function pedirJson(url: string, init?: RequestInit): Promise<any> {
  let r: Response, bruto: string
  try { r = await fetch(url, init); bruto = await r.text() }
  catch (e) { return { ok: false, error: `Sem resposta do servidor (${(e as Error).message}). Confira a conexão e tente de novo.` } }
  try {
    const j = JSON.parse(bruto)
    return r.ok ? j : { ...j, ok: false, error: j?.error || `O servidor recusou (HTTP ${r.status}).` }
  } catch {
    if (r.status === 504) return { ok: false, error: 'O servidor demorou demais para responder (HTTP 504). Confira na lista se foi gravado antes de tentar de novo.' }
    return { ok: false, error: `O servidor respondeu HTTP ${r.status} sem dados legíveis. Tente de novo em instantes.` }
  }
}

export default function ConfirmarComSenha({ titulo, descricao, botao, motivoMinimo = 5, cor = '#2D3278', bloqueado, onConfirmar, onFechar, children }: {
  titulo: string
  descricao?: string
  botao: string
  motivoMinimo?: number
  cor?: string
  /** O que ainda impede gravar (o formulário de cima com erro): o botão espera e o texto aparece. */
  bloqueado?: string | null
  /** Devolve null quando deu certo, ou o texto da recusa. */
  onConfirmar: (motivo: string, senha: string) => Promise<string | null>
  onFechar: () => void
  children?: React.ReactNode
}) {
  const [motivo, setMotivo] = useState('')
  const [senha, setSenha] = useState('')
  const [erro, setErro] = useState('')
  const [gravando, setGravando] = useState(false)
  const pronto = motivo.trim().length >= motivoMinimo && senha.trim().length > 0 && !gravando && !bloqueado

  const confirmar = async () => {
    if (!pronto) return
    setGravando(true); setErro('')
    try {
      const r = await onConfirmar(motivo.trim(), senha)
      if (r) { setErro(r); setSenha('') }
    } finally { setGravando(false) }
  }

  return (
    <div onClick={() => !gravando && onFechar()}
      style={{ position: 'fixed', inset: 0, background: 'rgba(15,35,64,0.55)', zIndex: 340, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
      <div onClick={e => e.stopPropagation()}
        style={{ background: '#fff', borderRadius: 16, padding: '20px 22px', maxWidth: 520, width: '100%', maxHeight: '90vh', overflowY: 'auto' }}>
        <h3 style={{ fontFamily: 'Georgia,serif', fontSize: 17, color: '#0f2340', margin: '0 0 6px' }}>{titulo}</h3>
        {descricao && <p style={{ fontSize: 13, color: '#4a5a70', margin: '0 0 12px', lineHeight: 1.5 }}>{descricao}</p>}
        {children}
        <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#4a5a70', margin: '10px 0 4px' }}>
          Motivo (fica na trilha — mínimo {motivoMinimo} caracteres)
        </label>
        <textarea value={motivo} onChange={e => setMotivo(e.target.value)} rows={2} maxLength={500}
          style={{ width: '100%', boxSizing: 'border-box', padding: '8px 10px', border: '1.5px solid #e2e8f4', borderRadius: 8, fontSize: 13.5, fontFamily: 'inherit' }} />
        <label style={{ display: 'block', fontSize: 12, fontWeight: 700, color: '#4a5a70', margin: '10px 0 4px' }}>A sua senha</label>
        <input type="password" autoComplete="current-password" value={senha} onChange={e => setSenha(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') confirmar() }}
          style={{ width: '100%', boxSizing: 'border-box', padding: '8px 10px', border: '1.5px solid #e2e8f4', borderRadius: 8, fontSize: 13.5 }} />
        {bloqueado && <div style={{ marginTop: 10, padding: '8px 12px', borderRadius: 8, background: '#fff8e6', color: '#7a5a10', fontSize: 13, fontWeight: 600 }}>⚠ {bloqueado}</div>}
        {erro && <div style={{ marginTop: 10, padding: '8px 12px', borderRadius: 8, background: '#fee2e2', color: '#b02020', fontSize: 13, fontWeight: 700 }}>⚠ {erro}</div>}
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 14, flexWrap: 'wrap' }}>
          <button onClick={onFechar} disabled={gravando}
            style={{ padding: '9px 16px', background: '#fff', color: '#4a5a70', border: '1.5px solid #e2e8f4', borderRadius: 9, fontSize: 13.5, fontWeight: 700, cursor: gravando ? 'default' : 'pointer' }}>
            Cancelar
          </button>
          <button onClick={confirmar} disabled={!pronto}
            style={{ padding: '9px 16px', background: pronto ? cor : '#c8d0dc', color: '#fff', border: 'none', borderRadius: 9, fontSize: 13.5, fontWeight: 700, cursor: pronto ? 'pointer' : 'default' }}>
            {gravando ? 'Gravando…' : botao}
          </button>
        </div>
      </div>
    </div>
  )
}
