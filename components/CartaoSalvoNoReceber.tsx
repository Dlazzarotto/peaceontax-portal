'use client'
// O cartão guardado do cliente, dentro do quadro de Receber (decisão do
// sócio, 12/2026): "Cobrar no cartão salvo" com um clique — e, sem cartão, o
// cadastro com o cliente na mesa (ele lê a autorização na tela, marca, digita
// o nome e cadastra o cartão no PRÓPRIO telefone, pelo QR).
//
// A tela não decide: o botão e o motivo de não poder vêm prontos do servidor
// (`cartaoSalvo` de /api/billing/payments, pela MESMA função da rota que
// cobra — lib/cartao-salvo-servidor.ts). E a tela NUNCA registra o
// pagamento: quem dá a baixa é o webhook do Stripe.

import { useEffect, useState } from 'react'
import { decidirValorDaCobranca } from '@/lib/cobranca-balcao'
import { money } from '@/lib/format'

async function pedirJson(url: string, init?: RequestInit) {
  const r = await fetch(url, init)
  const bruto = await r.text()
  try { return { ok: r.ok, d: JSON.parse(bruto) } } catch { return { ok: false, d: { error: `O servidor respondeu ${r.status} sem dados.` } } }
}

export default function CartaoSalvoNoReceber(p: {
  invoiceId: string
  saldo: number
  /** o valor digitado no Receber: a cobrança parcial segue a mesma regra do "Cobrar no cartão" */
  pedido: string
  cartaoSalvo: any
  onFeito: (mensagem: string) => void
  onMsg: (mensagem: string) => void
}) {
  const c = p.cartaoSalvo
  const [busy, setBusy] = useState(false)
  const [cadastro, setCadastro] = useState<any>(null)   // texto da autorização (GET cartao-balcao)
  const [marcou, setMarcou] = useState(false)
  const [nome, setNome] = useState('')
  const [qr, setQr] = useState<{ url: string; qr: string } | null>(null)
  const [cartaoNovo, setCartaoNovo] = useState<string | null>(null)

  // Depois do QR: pergunta de 3 em 3 segundos se o cartão chegou (o webhook
  // guarda). Para sozinha em 3 minutos.
  useEffect(() => {
    if (!qr || cartaoNovo || !c?.clientId) return
    let n = 0
    const id = setInterval(async () => {
      n++
      const { d } = await pedirJson(`/api/billing/cartao-balcao?clientId=${c.clientId}`)
      if (d?.cartao && !d.cartao.vencido) { setCartaoNovo(d.cartao.rotulo); clearInterval(id) }
      if (n >= 60) clearInterval(id)
    }, 3000)
    return () => clearInterval(id)
  }, [qr, cartaoNovo, c?.clientId])

  if (!c) return null
  const caixa = { background: '#F6F4FB', border: '1px solid #DCD3EE', borderRadius: 10, padding: '11px 13px', marginBottom: 12 }
  const botao = (cor: string, off: boolean) => ({ background: off ? '#C9CED8' : cor, color: '#fff', border: 'none', borderRadius: 8, padding: '9px 14px', fontWeight: 700, fontSize: 13.5, cursor: off ? 'not-allowed' : 'pointer', width: '100%' })

  if (c.erro) return <div style={{ ...caixa, color: '#B02020', fontSize: 12.5, fontWeight: 700 }}>⚠️ {c.erro}</div>
  if (!c.disponivel) return <div style={{ ...caixa, color: '#6A7A9A', fontSize: 12 }}>💳 Cartão guardado: {c.aviso}</div>

  const previa = decidirValorDaCobranca({ saldo: p.saldo, pedido: p.pedido, forma: 'card', parcelado: false })
  const valor = previa.ok ? previa.valor : null

  const cobrar = async () => {
    if (!valor) return
    if (!window.confirm(`Cobrar ${money(valor)} no ${c.forma.rotulo} agora?\n\nO cliente recebe o recibo por e-mail.`)) return
    setBusy(true)
    const { d } = await pedirJson('/api/billing/cobranca-salva', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ invoiceId: p.invoiceId, valor: p.pedido }),
    })
    setBusy(false)
    if (d?.ok) p.onFeito(`✓ ${d.message}`)
    else p.onMsg(`⚠️ ${d?.error || 'A cobrança não foi feita.'}`)
  }

  const remover = async () => {
    const motivo = window.prompt('Por que a autorização sai? (fica no registro)')
    if (!motivo || motivo.trim().length < 5) { if (motivo !== null) p.onMsg('⚠️ Descreva o motivo (mínimo 5 caracteres).'); return }
    setBusy(true)
    const { d } = await pedirJson('/api/billing/cartao-balcao', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ acao: 'remover', clientId: c.clientId, motivo }),
    })
    setBusy(false)
    if (d?.ok) p.onFeito(`✓ ${d.message}`)
    else p.onMsg(`⚠️ ${d?.error || 'A autorização não foi removida.'}`)
  }

  const abrirCadastro = async () => {
    setBusy(true)
    const { d } = await pedirJson(`/api/billing/cartao-balcao?clientId=${c.clientId}`)
    setBusy(false)
    if (d?.error) { p.onMsg(`⚠️ ${d.error}`); return }
    setCadastro(d); setMarcou(false); setNome(''); setQr(null); setCartaoNovo(null)
  }

  const registrar = async () => {
    setBusy(true)
    const { d } = await pedirJson('/api/billing/cartao-balcao', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ acao: 'autorizar', clientId: c.clientId, marcou, sha: cadastro?.autorizacao?.sha, nome }),
    })
    setBusy(false)
    if (!d?.ok) { p.onMsg(`⚠️ ${d?.error || 'A autorização não foi registrada.'}`); return }
    setQr({ url: d.url, qr: d.qr })
    p.onMsg(`✓ ${d.message}`)
  }

  const decisao = c.decisao || {}
  // Débito em conta guardado não se cobra daqui (pede a aprovação do cliente
  // a cada cobrança): a equipe pode cadastrar um cartão com ele na mesa.
  const precisaCadastrar = !c.forma || c.forma.vencido || c.forma.tipo === 'us_bank_account' || decisao.acao === 'cadastrar'

  return (
    <div style={caixa}>
      <div style={{ fontSize: 12.5, color: '#4A3A6A', marginBottom: 8 }}>
        <b>💳 Cartão guardado:</b> {c.forma ? c.forma.rotulo : 'nenhum autorizado'}
        {c.forma?.vencido && <span style={{ color: '#B02020', fontWeight: 700 }}> — vencido</span>}
      </div>

      {c.forma && decisao.ok && (
        <button onClick={cobrar} disabled={busy || !valor} style={{ ...botao('#5A1A8A', busy || !valor), marginBottom: 8 }}>
          {busy ? 'Cobrando…' : `💳 Cobrar no cartão salvo — ${money(valor ?? decisao.valor)}${valor != null && valor < p.saldo ? ' (parcial)' : ''}`}
        </button>
      )}
      {c.forma && decisao.ok && previa.ok === false && (
        <div style={{ color: '#B02020', fontSize: 12.5, fontWeight: 700, marginBottom: 8 }}>⚠️ {previa.motivo}</div>
      )}
      {decisao.ok === false && c.forma && (
        <div style={{ fontSize: 12.5, color: decisao.acao === 'nenhuma' ? '#6A7A9A' : '#8A4A08', lineHeight: 1.5, marginBottom: 8 }}>
          {decisao.motivo}
        </div>
      )}

      {precisaCadastrar && !cadastro && (
        <button onClick={abrirCadastro} disabled={busy} style={botao('#2D3278', busy)}>
          Cadastrar o cartão do cliente (ele na mesa)
        </button>
      )}

      {cadastro && !qr && (
        <div style={{ marginTop: 6 }}>
          <div style={{ fontSize: 12, color: '#6A7A9A', marginBottom: 6 }}>Mostre ao cliente: ele lê, marca e digita o nome.</div>
          <div style={{ whiteSpace: 'pre-wrap', fontSize: 12, color: '#3A4A5A', background: '#fff', border: '1px solid #D8E0EE', borderRadius: 8, padding: 10, maxHeight: 200, overflow: 'auto' }}>
            {cadastro.autorizacao?.texto}
          </div>
          <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 13, margin: '8px 0', cursor: 'pointer' }}>
            <input type="checkbox" checked={marcou} onChange={e => setMarcou(e.target.checked)} style={{ marginTop: 3 }} />
            <span>{cadastro.rotulos?.autorizoCartao}</span>
          </label>
          <input value={nome} onChange={e => setNome(e.target.value)} placeholder={cadastro.rotulos?.nomeNoBalcao}
            style={{ width: '100%', boxSizing: 'border-box', padding: '8px 10px', border: '1px solid #C9D3E3', borderRadius: 8, fontSize: 13.5, marginBottom: 8 }} />
          <button onClick={registrar} disabled={busy || !marcou || nome.trim().length < 3} style={botao('#2D3278', busy || !marcou || nome.trim().length < 3)}>
            {busy ? 'Registrando…' : 'Registrar a autorização e mostrar o QR'}
          </button>
        </div>
      )}

      {qr && (
        <div style={{ textAlign: 'center', marginTop: 6 }}>
          {cartaoNovo ? (
            <div style={{ color: '#1A6B4A', fontWeight: 700, fontSize: 13.5, padding: '10px 0' }}>
              ✓ Cartão cadastrado: {cartaoNovo}. Feche e abra o Receber de novo para cobrar.
            </div>
          ) : (
            <>
              {/* QR em data URL: o otimizador de imagem do Next não tem o que fazer */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={qr.qr} alt="QR do cadastro do cartão" style={{ width: 220, height: 220 }} />
              <div style={{ fontSize: 12, color: '#6A7A9A', margin: '4px 0 8px' }}>
                O cliente aponta a câmera do telefone e cadastra o cartão. Esperando a confirmação do Stripe…
              </div>
              <button onClick={() => { navigator.clipboard?.writeText(qr.url); p.onMsg('✓ Link copiado.') }}
                style={{ background: 'none', border: '1px solid #C9D3E3', borderRadius: 8, padding: '6px 12px', fontSize: 12.5, cursor: 'pointer' }}>
                Copiar o link
              </button>
            </>
          )}
        </div>
      )}

      {c.forma && !c.forma.vencido && (
        <button onClick={remover} disabled={busy}
          style={{ background: 'none', border: 'none', color: '#8A2020', fontSize: 11.5, textDecoration: 'underline', cursor: 'pointer', padding: '8px 0 0' }}>
          Remover a autorização deste cartão
        </button>
      )}
    </div>
  )
}
