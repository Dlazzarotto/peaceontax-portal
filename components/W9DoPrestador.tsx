'use client'
// components/W9DoPrestador.tsx — o W-9 de UM prestador de um cliente: a tela
// que a coluna "W-9" do 1099 abre.
//
// A equipe (/dashboard/w9) pede o W-9 (o link pessoal, por e-mail ou para
// copiar), digita o que veio em papel, imprime e — sócio e gerente — vê o
// número inteiro (senha e motivo) e anula o que estiver errado. O cliente
// empresa (/portal/w9) vê a situação e pede o W-9 ao prestador dele; o número
// inteiro nunca vai ao portal. Quem pode o quê vem PRONTO do servidor
// (`pode`): a tela não decide.

import { useEffect, useRef, useState } from 'react'
import FormularioW9, { W9_VAZIO } from '@/components/FormularioW9'
import { validarW9 } from '@/lib/w9'

const card = { background: '#fff', borderRadius: 12, padding: 18, marginBottom: 16, border: '1px solid #e2e8f4' } as const
const botao = (cor = '#2D3278', off = false) => ({ background: off ? '#e2e8f4' : cor, color: off ? '#9aaab0' : '#fff', border: 'none', padding: '9px 14px', borderRadius: 8, fontSize: 13.5, fontWeight: 600, cursor: off ? 'not-allowed' : 'pointer' }) as const
const claro = { background: '#fff', color: '#2D3278', border: '1px solid #c8d2e4', padding: '9px 14px', borderRadius: 8, fontSize: 13.5, fontWeight: 600, cursor: 'pointer' } as const
const campo = { padding: '8px 10px', fontSize: 14, border: '1px solid #c8d2e4', borderRadius: 7, boxSizing: 'border-box' } as const
const rot = { fontSize: 12, color: '#6a7a9a' } as const

async function pedirJson(url: string, init?: RequestInit) {
  const r = await fetch(url, init)
  const bruto = await r.text()
  let d: any = {}
  try { d = JSON.parse(bruto) } catch { d = { error: `Resposta inesperada (${r.status}).` } }
  return { r, d }
}

export default function W9DoPrestador({ modo }: { modo: 'equipe' | 'cliente' }) {
  const [alvo, setAlvo] = useState<{ cliente: string; prestador: string } | null>(null)
  const [dados, setDados] = useState<any>(null)
  const [msg, setMsg] = useState<{ ok: boolean; txt: string } | null>(null)
  const [busy, setBusy] = useState(false)
  const [email, setEmail] = useState('')
  const [lang, setLang] = useState('en')
  const [url, setUrl] = useState<string | null>(null)
  const [papel, setPapel] = useState(false)
  const [form, setForm] = useState({ ...W9_VAZIO })
  const [dataDoPapel, setDataDoPapel] = useState('')
  const [papelAssinado, setPapelAssinado] = useState('')
  const [revelar, setRevelar] = useState<{ id: string; senha: string; motivo: string; tin?: string } | null>(null)
  const [anular, setAnular] = useState<{ id: string; motivo: string } | null>(null)
  const relogio = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (relogio.current) clearTimeout(relogio.current) }, [])

  const carregar = async (a = alvo) => {
    if (!a) return
    const q = new URLSearchParams({ clientId: a.cliente, prestador: a.prestador })
    try {
      const { r, d } = await pedirJson(`/api/bookkeeping/w9?${q}`)
      setDados(r.ok ? d : { error: d.error || 'Falhou ao carregar.' })
    } catch { setDados({ error: 'Falhou ao carregar.' }) }
  }

  useEffect(() => {
    const q = new URLSearchParams(window.location.search)
    const a = { cliente: q.get('cliente') || '', prestador: q.get('prestador') || '' }
    setAlvo(a)
    carregar(a)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const agir = async (corpo: any, depois?: (d: any) => void) => {
    setBusy(true); setMsg(null)
    try {
      const { r, d } = await pedirJson('/api/bookkeeping/w9', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(corpo) })
      if (!r.ok || d.error) setMsg({ ok: false, txt: d.error || 'Falhou.' })
      else { setMsg({ ok: d.email ? !!d.email.ok : true, txt: d.message || 'Feito.' }); depois?.(d); await carregar() }
    } catch { setMsg({ ok: false, txt: 'Falhou: sem resposta do servidor.' }) }
    setBusy(false)
  }

  // Veio do 1099 (mesma origem) → volta para ele, no período em que estava;
  // aberto direto (link guardado) → a aba de relatórios do cliente.
  const voltar = () => {
    let daCasa = false
    try { daCasa = !!document.referrer && new URL(document.referrer).origin === window.location.origin } catch { /* referrer torto: vai pelo destino fixo */ }
    if (daCasa && window.history.length > 1) { window.history.back(); return }
    window.location.href = modo === 'equipe' ? `/clients/${encodeURIComponent(alvo?.cliente || '')}?aba=bookkeeping&vista=reports` : '/portal/reports'
  }

  if (!alvo) return null
  if (!alvo.cliente || !alvo.prestador) return <div style={card}>Abra esta tela pela coluna “W-9” do relatório 1099.</div>
  const p = dados?.pode || {}
  const atual = dados?.atual

  const erroDoPapel = (() => {
    if (!papel) return null
    const v = validarW9({ ...form, dataDoPapel }, { origem: 'equipe', lang: 'pt' })
    return v.ok === false ? v.erros.map(e => e.texto) : null
  })()

  const podeRevelarAgora = !!revelar && revelar.motivo.trim().length >= 3 && revelar.senha.length > 0

  return (
    <div style={{ maxWidth: 880, margin: '0 auto', padding: '16px 16px 40px' }}>
      <button onClick={voltar} style={{ ...claro, marginBottom: 10 }}>← Voltar</button>
      <h1 style={{ fontFamily: 'Georgia, serif', fontSize: 21, color: '#0f2340', margin: '0 0 4px' }}>Form W-9 — {alvo.prestador}</h1>
      <div style={{ fontSize: 13.5, color: '#4a5a7a', marginBottom: 14 }}>{dados?.cliente?.nome ? `Pagador: ${dados.cliente.nome}` : ''}</div>

      {msg && <div role="status" style={{ background: msg.ok ? '#e8f5ee' : '#fdecec', color: msg.ok ? '#1a6b4a' : '#b02020', borderRadius: 10, padding: '11px 14px', fontSize: 14, fontWeight: 600, marginBottom: 14 }}>{msg.txt}</div>}
      {!dados && <div style={card}>Carregando…</div>}
      {dados?.error && <div style={{ ...card, color: '#b02020' }}>{dados.error}</div>}
      {dados && !dados.error && !dados.disponivel && <div style={{ ...card, background: '#fff7e0', color: '#7a5200' }}>{dados.aviso}</div>}
      {dados?.disponivel && !dados.chaveConfigurada && (
        <div style={{ ...card, background: '#fff7e0', color: '#7a5200', fontSize: 13.5 }}>
          {modo === 'equipe' ? dados.chaveAviso : 'O pedido de W-9 ainda não está disponível. Fale com a Peace on Tax.'}
        </div>
      )}

      {dados?.disponivel && (
        <>
          <div style={card}>
            <div style={{ fontSize: 15, fontWeight: 700, color: dados.resumo?.situacao === 'arquivado' ? '#1a6b4a' : '#7a5200' }}>{dados.resumo?.texto}</div>
            {(dados.resumo?.notas || []).map((n: string, i: number) => <div key={i} style={{ fontSize: 12.5, color: '#8a4a08', marginTop: 4 }}>⚠ {n}</div>)}
            {atual && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10, marginTop: 12, fontSize: 13.5 }}>
                <div><div style={rot}>1 · Nome</div>{atual.nome}</div>
                <div><div style={rot}>2 · Empresa</div>{atual.nomeEmpresa || '—'}</div>
                <div><div style={rot}>3a · Classificação</div>{atual.rotuloClassificacao}</div>
                <div><div style={rot}>Parte I</div><span style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>{revelar?.id === atual.id && revelar.tin ? revelar.tin : atual.tin}</span></div>
                <div><div style={rot}>5 · Endereço</div>{atual.endereco}</div>
                <div><div style={rot}>6 · Cidade, estado, ZIP</div>{atual.cidadeEstadoCep}</div>
                <div><div style={rot}>Origem</div>{atual.origem === 'link' ? `Assinado pelo link (${atual.assinatura})` : `Papel${atual.papelAssinado === true ? ', assinado' : atual.papelAssinado === false ? ', SEM assinatura' : ''}`} · {atual.data}</div>
              </div>
            )}
            {atual && modo === 'equipe' && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 14 }}>
                {p.imprimir && <button style={claro} onClick={() => window.open(`/api/bookkeeping/w9/impresso?id=${atual.id}`, '_blank')}>🖨 Imprimir (número mascarado)</button>}
                {p.revelar && <button style={botao('#5A1A8A')} onClick={() => setRevelar({ id: atual.id, senha: '', motivo: '' })}>Ver o número inteiro…</button>}
                {p.anular && <button style={botao('#b02020')} onClick={() => setAnular({ id: atual.id, motivo: '' })}>Anular este W-9…</button>}
              </div>
            )}
            {revelar && !revelar.tin && (
              <div style={{ marginTop: 12, padding: 12, background: '#f4f6fb', borderRadius: 10 }}>
                <div style={{ fontSize: 13, color: '#3a4a5a', marginBottom: 8 }}>O número inteiro fica registrado: quem viu, quando e por quê.</div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <input style={{ ...campo, flex: '2 1 220px' }} placeholder="Motivo (ex.: preparar o 1099-NEC de 2026)" value={revelar.motivo} onChange={e => setRevelar({ ...revelar, motivo: e.target.value })} />
                  <input style={{ ...campo, flex: '1 1 160px' }} type="password" placeholder="Sua senha" autoComplete="current-password" value={revelar.senha} onChange={e => setRevelar({ ...revelar, senha: e.target.value })} />
                  <button style={botao('#5A1A8A', busy || !podeRevelarAgora)} disabled={busy || !podeRevelarAgora} onClick={() => agir({ acao: 'revelar', id: revelar.id, senha: revelar.senha, motivo: revelar.motivo }, d => {
                    setRevelar({ ...revelar, senha: '', tin: d.tin })
                    // O número sai da tela sozinho: quem levantou não deixa o SSN aberto no balcão.
                    if (relogio.current) clearTimeout(relogio.current)
                    relogio.current = setTimeout(() => setRevelar(null), 60000)
                  })}>Mostrar</button>
                  {/* O impresso com o número: formulário para uma aba nova (senha no corpo, nunca na URL). */}
                  <form method="post" action="/api/bookkeeping/w9/impresso" target="_blank" style={{ display: 'inline' }} onSubmit={() => setTimeout(() => setRevelar(null), 0)}>
                    <input type="hidden" name="id" value={revelar.id} />
                    <input type="hidden" name="motivo" value={revelar.motivo} />
                    <input type="hidden" name="senha" value={revelar.senha} />
                    <button type="submit" style={botao('#2D3278', busy || !podeRevelarAgora)} disabled={busy || !podeRevelarAgora}>Imprimir com o número</button>
                  </form>
                  <button style={claro} onClick={() => setRevelar(null)}>Cancelar</button>
                </div>
              </div>
            )}
            {revelar?.tin && <div style={{ fontSize: 12, color: '#6a7a9a', marginTop: 8 }}>O número inteiro some da tela em 1 minuto.</div>}
            {anular && (
              <div style={{ marginTop: 12, padding: 12, background: '#fdecec', borderRadius: 10 }}>
                <div style={{ fontSize: 13, color: '#7a1a1a', marginBottom: 8 }}>Anular não apaga: o W-9 fica no histórico, marcado, e deixa de valer no 1099.</div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <input style={{ ...campo, flex: '1 1 280px' }} placeholder="Motivo (ex.: W-9 de outro prestador)" value={anular.motivo} onChange={e => setAnular({ ...anular, motivo: e.target.value })} />
                  <button style={botao('#b02020', busy || anular.motivo.trim().length < 3)} disabled={busy || anular.motivo.trim().length < 3} onClick={() => agir({ acao: 'anular', id: anular.id, motivo: anular.motivo }, () => setAnular(null))}>Anular</button>
                  <button style={claro} onClick={() => setAnular(null)}>Cancelar</button>
                </div>
              </div>
            )}
          </div>

          {p.pedir && (
            <div style={card}>
              <div style={{ fontSize: 15, fontWeight: 700, color: '#0f2340', marginBottom: 4 }}>{atual ? 'Pedir um W-9 novo' : 'Pedir o W-9 ao prestador'}</div>
              <div style={{ fontSize: 13, color: '#4a5a7a', marginBottom: 10 }}>
                O prestador recebe um link pessoal (30 dias, um envio só), preenche e assina sem conta nem senha. O W-9 fica guardado para os 1099 dos próximos anos.
                {dados.linkAberto && <> Há um pedido aberto desde {new Date(dados.linkAberto.criadoEm).toLocaleDateString('en-US')}{dados.linkAberto.email ? `, enviado a ${dados.linkAberto.email}` : ''}, válido até {new Date(dados.linkAberto.expiraEm).toLocaleDateString('en-US')}: pedir de novo encerra o anterior.</>}
              </div>
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                <input style={{ ...campo, flex: '2 1 240px' }} type="email" placeholder="E-mail do prestador (opcional: sem ele, copie o link)" value={email} onChange={e => setEmail(e.target.value)} />
                <select aria-label="Idioma do e-mail" style={{ ...campo, flex: '0 0 auto' }} value={lang} onChange={e => setLang(e.target.value)}>
                  <option value="en">English</option><option value="es">Español</option><option value="pt">Português</option>
                </select>
                <button style={botao('#5A1A8A', busy)} disabled={busy} onClick={() => agir({ acao: 'pedir', clientId: alvo.cliente, prestador: alvo.prestador, email, lang }, d => setUrl(d.url))}>
                  {email.trim() ? 'Enviar o link' : 'Gerar o link'}
                </button>
                {dados.linkAberto && <button style={{ ...botao('#fff'), color: '#b02020', border: '1px solid #e8c0c0' }} disabled={busy} onClick={() => agir({ acao: 'encerrar_link', clientId: alvo.cliente, prestador: alvo.prestador }, () => setUrl(null))}>Encerrar o pedido</button>}
              </div>
              {url && (
                <div style={{ marginTop: 10, display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                  <input readOnly value={url} style={{ ...campo, flex: '1 1 300px', fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 12 }} onFocus={e => e.target.select()} />
                  <button style={botao('#2D3278')} onClick={() => navigator.clipboard?.writeText(url).then(() => setMsg({ ok: true, txt: 'Link copiado.' }), () => setMsg({ ok: false, txt: 'Não deu para copiar: selecione e copie à mão.' }))}>Copiar</button>
                  <div style={{ ...rot, flexBasis: '100%' }}>Este endereço só aparece agora: o sistema guarda só a impressão digital dele.</div>
                </div>
              )}
            </div>
          )}

          {p.registrar && (
            <div style={card}>
              <button style={claro} onClick={() => setPapel(!papel)}>{papel ? '− Fechar' : '+ Registrar um W-9 que veio em papel'}</button>
              {papel && (
                <div style={{ marginTop: 10 }}>
                  <FormularioW9 lang="pt" valor={form} onChange={setForm} />
                  <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 12 }}>
                    <label style={{ fontSize: 13 }}>Data do papel (a da assinatura; sem data, a do recebimento)<br />
                      <input type="date" style={campo} value={dataDoPapel} onChange={e => setDataDoPapel(e.target.value)} /></label>
                    <label style={{ fontSize: 13 }}>O papel veio assinado?<br />
                      <select style={campo} value={papelAssinado} onChange={e => setPapelAssinado(e.target.value)}>
                        <option value="">Não informado</option><option value="sim">Sim</option><option value="nao">Não</option>
                      </select></label>
                  </div>
                  {erroDoPapel && <div style={{ fontSize: 12.5, color: '#8a4a08', marginTop: 8 }}>{erroDoPapel.join(' ')}</div>}
                  <button style={{ ...botao('#1a6b4a', busy || !!erroDoPapel), marginTop: 12 }} disabled={busy || !!erroDoPapel} onClick={() => agir({
                    acao: 'registrar', clientId: alvo.cliente, prestador: alvo.prestador, dados: form, dataDoPapel,
                    papelAssinado: papelAssinado === 'sim' ? true : papelAssinado === 'nao' ? false : null,
                  }, () => { setPapel(false); setForm({ ...W9_VAZIO }); setDataDoPapel(''); setPapelAssinado('') })}>Gravar o W-9</button>
                  <div style={{ ...rot, marginTop: 6 }}>Guarde o papel (ou o PDF) nos documentos do cliente: ele é o documento assinado.</div>
                </div>
              )}
            </div>
          )}

          {(dados.historico || []).some((h: any) => !h.atual) && (
            <div style={card}>
              <div style={{ fontSize: 14, fontWeight: 700, color: '#0f2340', marginBottom: 8 }}>Histórico deste prestador</div>
              {dados.historico.map((h: any) => (
                <div key={h.id} style={{ fontSize: 13, padding: '6px 0', borderTop: '1px solid #eef1f7', color: h.anulado ? '#9aaab0' : '#1a2a3a' }}>
                  {h.data} · {h.origem === 'link' ? 'pelo link' : 'papel'} · {h.nome} · {h.tin}
                  {h.atual ? ' · ✓ vale' : h.anulado ? ` · anulado: ${h.anulado.motivo}` : ' · substituído'}
                  {modo === 'equipe' && <> · <a href={`/api/bookkeeping/w9/impresso?id=${h.id}`} target="_blank" rel="noreferrer" style={{ color: '#2D3278' }}>imprimir</a></>}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}
