'use client'
// O aceite por clique no portal do cliente: "Contratos para aceitar" e
// "Cartão para serviços avulsos" (decisão do sócio, 12/2026).
//
// O cliente lê o contrato AQUI (o mesmo html que a rota grava, num iframe
// isolado), marca, aceita e vai direto ao Stripe. A tela manda de volta o
// sha256 do texto que MOSTROU: se o contrato mudou entre abrir e aceitar, a
// rota recusa e a tela carrega a versão nova — ninguém aceita o que não leu.
// As regras moram no servidor (lib/aceite-por-clique.ts); a tela não decide.

import { useEffect, useState } from 'react'
import { useSearchParams } from 'next/navigation'
import { money } from '@/lib/format'

const T: Record<string, Record<string, string>> = {
  pt: {
    contratos: 'Contratos para aceitar', ler: 'Leia o contrato abaixo antes de aceitar.',
    refazer: 'O contrato mudou desde o seu último aceite — leia e aceite a versão atualizada.',
    aut: 'Ler a autorização', abrindo: 'Abrindo…', erro: 'Não foi possível concluir. Tente de novo ou ligue (833) 732-2327.',
    cartao: 'Cartão para serviços avulsos', cartaoTem: 'Cartão autorizado', cartaoVencido: 'vencido — cadastre outro',
    cartaoExplica: 'Autorize uma vez e a Peace on Tax cobra neste cartão as faturas dos serviços que você pedir — sempre depois de enviar a fatura por e-mail. Você pode cancelar quando quiser.',
    cancelar: 'Cancelar autorização', confirmaCancelar: 'Cancelar a autorização? O cartão deixa de ser cobrado por serviços avulsos.',
    ok: 'Cartão cadastrado. Ele aparece aqui assim que o Stripe confirmar (alguns segundos).',
    naoConcluiu: 'O cadastro do cartão não foi concluído. Você pode tentar de novo quando quiser.',
    trocar: 'Cadastrar outro cartão',
  },
  es: {
    contratos: 'Contratos por aceptar', ler: 'Lea el contrato de abajo antes de aceptar.',
    refazer: 'El contrato cambió desde su última aceptación — lea y acepte la versión actualizada.',
    aut: 'Leer la autorización', abrindo: 'Abriendo…', erro: 'No se pudo completar. Intente de nuevo o llame al (833) 732-2327.',
    cartao: 'Tarjeta para servicios adicionales', cartaoTem: 'Tarjeta autorizada', cartaoVencido: 'vencida — registre otra',
    cartaoExplica: 'Autorice una vez y Peace on Tax cobra en esta tarjeta las facturas de los servicios que usted solicite — siempre después de enviar la factura por correo. Puede cancelar cuando quiera.',
    cancelar: 'Cancelar autorización', confirmaCancelar: '¿Cancelar la autorización? La tarjeta deja de ser cobrada por servicios adicionales.',
    ok: 'Tarjeta registrada. Aparece aquí en cuanto Stripe la confirme (unos segundos).',
    naoConcluiu: 'El registro de la tarjeta no se completó. Puede intentar de nuevo cuando quiera.',
    trocar: 'Registrar otra tarjeta',
  },
  en: {
    contratos: 'Agreements to accept', ler: 'Please read the agreement below before accepting.',
    refazer: 'The agreement changed since your last acceptance — please read and accept the updated version.',
    aut: 'Read the authorization', abrindo: 'Opening…', erro: 'Could not complete. Please try again or call (833) 732-2327.',
    cartao: 'Card for additional services', cartaoTem: 'Authorized card', cartaoVencido: 'expired — please add another',
    cartaoExplica: 'Authorize once and Peace on Tax charges this card for the invoices of services you request — always after e-mailing you the invoice. You can cancel anytime.',
    cancelar: 'Cancel authorization', confirmaCancelar: 'Cancel the authorization? The card will no longer be charged for additional services.',
    ok: 'Card saved. It shows up here as soon as Stripe confirms (a few seconds).',
    naoConcluiu: 'Card setup was not completed. You can try again whenever you want.',
    trocar: 'Add another card',
  },
}

const caixa = { border: '1px solid #d8e0ee', borderRadius: 10, background: '#fbfcff' }

export default function AceiteDoPortal({ lang, onMudou }: { lang: string; onMudou?: () => void }) {
  const t = T[lang] || T.en
  const params = useSearchParams()
  const [aceite, setAceite] = useState<any>(null)
  const [cartao, setCartao] = useState<any>(null)
  const [marcas, setMarcas] = useState<Record<string, { contrato: boolean; avulso: boolean }>>({})
  const [marcouCartao, setMarcouCartao] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [msg, setMsg] = useState<{ ok: boolean; txt: string } | null>(null)

  const carregar = () => {
    fetch('/api/portal/aceite').then(r => r.json()).then(d => setAceite(d)).catch(() => setAceite({ error: t.erro }))
    fetch('/api/portal/cartao').then(r => r.json()).then(d => setCartao(d)).catch(() => setCartao({ error: t.erro }))
  }
  useEffect(() => { carregar() }, []) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const c = params.get('cartao')
    if (c === 'ok') setMsg({ ok: true, txt: t.ok })
    if (c === 'cancelado') setMsg({ ok: false, txt: t.naoConcluiu })
    // A confirmação do cartão chega pelo webhook, segundos depois da volta.
    if (c === 'ok') { const id = setTimeout(carregar, 4000); return () => clearTimeout(id) }
  }, [params]) // eslint-disable-line react-hooks/exhaustive-deps

  const pedir = async (chave: string, url: string, body: any) => {
    setBusy(chave); setMsg(null)
    try {
      const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      const d = await r.json().catch(() => ({}))
      if (d?.url) { window.location.href = d.url; return }
      if (!r.ok || d?.error) {
        setMsg({ ok: false, txt: d?.error || t.erro })
        if (d?.recarregar) carregar()
      } else {
        setMsg({ ok: true, txt: d?.message || 'OK' })
        carregar()
        onMudou?.()
      }
    } catch { setMsg({ ok: false, txt: t.erro }) }
    setBusy(null)
  }

  const contratos: any[] = aceite?.contratos || []
  const R = aceite?.rotulos || cartao?.rotulos || {}
  const card = { background: '#fff', borderRadius: 14, padding: 22, marginBottom: 20 }
  const h2 = { fontFamily: 'Georgia,serif', fontSize: 16, color: '#0f2340', margin: '0 0 12px' }
  const botao = (cor: string, off: boolean) => ({ background: off ? '#e2e8f4' : cor, color: off ? '#9aaab0' : '#fff', border: 'none', padding: '11px 22px', borderRadius: 10, fontSize: 14, fontWeight: 700, cursor: off ? 'not-allowed' : 'pointer', fontFamily: 'Georgia,serif' })
  const caixaDeMarcar = { display: 'flex', gap: 10, alignItems: 'flex-start', fontSize: 14, color: '#1a2a3a', cursor: 'pointer', margin: '10px 0', lineHeight: 1.45 }

  return (
    <>
      {msg && <div style={{ background: msg.ok ? '#e8f5ee' : '#fdecec', color: msg.ok ? '#1a6b4a' : '#b02020', borderRadius: 10, padding: '12px 16px', fontSize: 14, fontWeight: 600, marginBottom: 18 }}>{msg.txt}</div>}
      {aceite?.error && <div style={{ background: '#fdecec', color: '#b02020', borderRadius: 10, padding: '12px 16px', fontSize: 14, marginBottom: 18 }}>{aceite.error}</div>}

      {/* Contratos para aceitar */}
      {contratos.length > 0 && (
        <div style={{ ...card, border: '2px solid #5A1A8A' }}>
          <h2 style={h2}>✍️ {t.contratos}</h2>
          {contratos.map(c => {
            const m = marcas[c.id] || { contrato: false, avulso: false }
            const marcar = (k: 'contrato' | 'avulso', v: boolean) => setMarcas(s => ({ ...s, [c.id]: { ...m, [k]: v } }))
            return (
              <div key={c.id} style={{ marginBottom: 18 }}>
                <div style={{ fontSize: 14, color: '#1a2a3a', marginBottom: 6 }}>
                  <b>{c.descricao || 'Service agreement'}</b> — {money(c.valor)} · {c.quando}
                </div>
                <div style={{ fontSize: 12.5, color: c.refazer ? '#8a4a08' : '#6a7a9a', marginBottom: 8 }}>{c.refazer ? t.refazer : t.ler}</div>
                {/* O texto exato que se aceita, isolado: nada do portal entra nele. */}
                <iframe title={c.descricao || 'agreement'} srcDoc={c.html} sandbox="" style={{ width: '100%', height: 420, ...caixa }} />
                <label style={caixaDeMarcar}>
                  <input type="checkbox" checked={m.contrato} onChange={e => marcar('contrato', e.target.checked)} style={{ marginTop: 3, width: 18, height: 18 }} />
                  <span>{R.aceitoContrato}</span>
                </label>
                {aceite?.autorizacao && (
                  <>
                    <label style={caixaDeMarcar}>
                      <input type="checkbox" checked={m.avulso} onChange={e => marcar('avulso', e.target.checked)} style={{ marginTop: 3, width: 18, height: 18 }} />
                      <span>{R.autorizoAvulsos}</span>
                    </label>
                    <details style={{ margin: '0 0 12px 28px' }}>
                      <summary style={{ fontSize: 12.5, color: '#2D3278', cursor: 'pointer' }}>{t.aut}</summary>
                      <div style={{ ...caixa, whiteSpace: 'pre-wrap', fontSize: 12.5, color: '#3a4a5a', padding: 12, marginTop: 8, maxHeight: 220, overflow: 'auto' }}>{aceite.autorizacao.texto}</div>
                    </details>
                  </>
                )}
                <button
                  disabled={!m.contrato || !!busy}
                  style={botao('#5A1A8A', !m.contrato || !!busy)}
                  onClick={() => pedir(`a${c.id}`, '/api/portal/aceite', {
                    planId: c.id, aceito: true, sha: c.sha,
                    avulso: m.avulso, shaAvulso: m.avulso ? aceite.autorizacao?.sha : undefined,
                  })}
                >
                  {busy === `a${c.id}` ? t.abrindo : (c.forma === 'fatura' ? R.botaoFatura : R.botaoDebito)}
                </button>
              </div>
            )
          })}
        </div>
      )}

      {/* Cartão para serviços avulsos */}
      {cartao?.disponivel && (
        <div style={{ ...card, border: '1px solid #e2e8f4' }}>
          <h2 style={h2}>💳 {t.cartao}</h2>
          {cartao.cartao ? (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
              <div style={{ fontSize: 14, color: '#1a2a3a' }}>
                {t.cartaoTem}: <b>{cartao.cartao.rotulo}</b>
                {cartao.cartao.vencido && <span style={{ color: '#b02020' }}> · {t.cartaoVencido}</span>}
              </div>
              <button disabled={!!busy} style={{ ...botao('#8a2020', !!busy), padding: '8px 16px', fontSize: 13 }}
                onClick={() => { if (window.confirm(t.confirmaCancelar)) pedir('rev', '/api/portal/cartao', { acao: 'revogar' }) }}>
                {busy === 'rev' ? t.abrindo : t.cancelar}
              </button>
            </div>
          ) : null}
          {(!cartao.cartao || cartao.cartao.vencido) && cartao.autorizacao && (
            <div style={{ marginTop: cartao.cartao ? 14 : 0 }}>
              <p style={{ fontSize: 13, color: '#3a4a5a', margin: '0 0 8px', lineHeight: 1.5 }}>{t.cartaoExplica}</p>
              <div style={{ ...caixa, whiteSpace: 'pre-wrap', fontSize: 12.5, color: '#3a4a5a', padding: 12, maxHeight: 220, overflow: 'auto' }}>{cartao.autorizacao.texto}</div>
              <label style={caixaDeMarcar}>
                <input type="checkbox" checked={marcouCartao} onChange={e => setMarcouCartao(e.target.checked)} style={{ marginTop: 3, width: 18, height: 18 }} />
                <span>{R.autorizoCartao}</span>
              </label>
              <button disabled={!marcouCartao || !!busy} style={botao('#2D3278', !marcouCartao || !!busy)}
                onClick={() => pedir('aut', '/api/portal/cartao', { acao: 'autorizar', marcou: true, sha: cartao.autorizacao.sha })}>
                {busy === 'aut' ? t.abrindo : (cartao.cartao ? t.trocar : R.botaoCartao)}
              </button>
            </div>
          )}
        </div>
      )}
    </>
  )
}
