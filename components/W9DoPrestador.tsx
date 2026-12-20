'use client'
// components/W9DoPrestador.tsx — o W-9 de UM prestador de um cliente: a tela
// que a coluna "W-9" do 1099 abre (/dashboard/w9 e /portal/w9).
//
// O dono da empresa (pelo portal) ou a equipe preenche o W-9 do prestador NO
// MODELO DO IRS (components/FormularioW9.tsx), IMPRIME para o prestador
// conferir e assinar, e SALVA: o W-9 fica guardado para o 1099 deste ano e
// dos próximos. Imprimir não grava nada e funciona mesmo quando ainda não dá
// para salvar: é um POST numa aba nova, com o número no CORPO (nunca na URL)
// e a barra de todo impresso (Voltar, Imprimir).
//
// Quem pode o quê vem PRONTO do servidor (`pode`, `semSalvar`,
// `semImprimirInteiro`): a tela não decide. Na tela, o W-9 guardado aparece
// com o número mascarado para todos. O DONO da empresa imprime o dele
// COMPLETO, confirmando a senha do portal (decisão do sócio, 12/2026); na
// equipe, sócio e gerente veem ou imprimem o número inteiro com a própria
// senha e o motivo. Toda vez, a trilha grava antes.

import { useEffect, useMemo, useRef, useState } from 'react'
import FormularioW9, { W9_VAZIO, type DadosDoFormularioW9 } from '@/components/FormularioW9'
import { validarW9, TELA_W9, type Idioma } from '@/lib/w9'
import { dataDaFirma } from '@/lib/dia-da-firma'

const card = { background: '#fff', borderRadius: 12, padding: 18, marginBottom: 16, border: '1px solid #e2e8f4' } as const
const botao = (cor = '#2D3278', off = false) => ({ background: off ? '#e2e8f4' : cor, color: off ? '#9aaab0' : '#fff', border: 'none', padding: '11px 16px', borderRadius: 8, fontSize: 14, fontWeight: 600, cursor: off ? 'not-allowed' : 'pointer', minHeight: 44 }) as const
const claro = { background: '#fff', color: '#2D3278', border: '1px solid #c8d2e4', padding: '10px 14px', borderRadius: 8, fontSize: 14, fontWeight: 600, cursor: 'pointer', minHeight: 44 } as const
const campo = { padding: '9px 10px', fontSize: 15, border: '1px solid #c8d2e4', borderRadius: 7, boxSizing: 'border-box' } as const
const rot = { fontSize: 12, color: '#6a7a9a' } as const

async function pedirJson(url: string, init?: RequestInit) {
  const r = await fetch(url, init)
  const bruto = await r.text()
  let d: any = {}
  try { d = JSON.parse(bruto) } catch { d = { error: `Resposta inesperada (${r.status}).` } }
  return { r, d }
}

/** O W-9 guardado de volta no formulário, para preencher um novo: tudo, menos o número (que nunca volta à tela). */
function formularioDe(a: any): DadosDoFormularioW9 {
  return {
    ...W9_VAZIO,
    nome: a?.nome || '', nomeEmpresa: a?.nomeEmpresa || '', classificacao: a?.classificacao || '', llcTipo: a?.llcTipo || '',
    outraClassificacao: a?.outraClassificacao || '', sociosEstrangeiros: a?.sociosEstrangeiros === true,
    codigoIsencao: a?.codigoIsencao || '', codigoFatca: a?.codigoFatca || '', endereco: a?.endereco || '',
    cidadeEstadoCep: a?.cidadeEstadoCep || '', numerosConta: a?.numerosConta || '',
    tinTipo: a?.tinTipo || '', tin: '', retencaoBackup: a?.retencaoBackup === true,
  }
}

export default function W9DoPrestador({ modo }: { modo: 'equipe' | 'cliente' }) {
  const [alvo, setAlvo] = useState<{ cliente: string; prestador: string } | null>(null)
  const [dados, setDados] = useState<any>(null)
  const [msg, setMsg] = useState<{ ok: boolean; txt: string; avisos?: string[] } | null>(null)
  const [busy, setBusy] = useState(false)
  const [aberto, setAberto] = useState(false)
  // De onde o formulário partiu: em branco (sem W-9 guardado) ou da cópia do guardado.
  const [partiu, setPartiu] = useState<'branco' | 'copia'>('branco')
  const [form, setForm] = useState<DadosDoFormularioW9>({ ...W9_VAZIO })
  const [assinou, setAssinou] = useState<'nao' | 'sim'>('nao')
  const [dataDoPapel, setDataDoPapel] = useState('')
  const [tentou, setTentou] = useState(false)
  const [salvo, setSalvo] = useState(false)
  const [revelar, setRevelar] = useState<{ id: string; senha: string; motivo: string; tin?: string } | null>(null)
  const [anular, setAnular] = useState<{ id: string; motivo: string; senha: string } | null>(null)
  // A impressão completa do dono: qual W-9 e onde a caixa da senha abriu (no
  // W-9 que vale ou na linha do histórico) — uma caixa só na tela.
  const [dono, setDono] = useState<{ id: string; onde: 'atual' | 'historico'; senha: string } | null>(null)
  const relogio = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => { if (relogio.current) clearTimeout(relogio.current) }, [])

  const lang: Idioma = dados?.idioma || 'pt'
  const T = TELA_W9[lang] || TELA_W9.pt

  const carregar = async (a = alvo) => {
    if (!a) return null
    const q = new URLSearchParams({ clientId: a.cliente, prestador: a.prestador })
    try {
      const { r, d } = await pedirJson(`/api/bookkeeping/w9?${q}`)
      const novo = r.ok ? d : { error: d.error || T.falhouCarregar }
      setDados(novo)
      return novo
    } catch { setDados({ error: T.falhouCarregar }); return null }
  }

  useEffect(() => {
    const q = new URLSearchParams(window.location.search)
    const a = { cliente: q.get('cliente') || '', prestador: q.get('prestador') || '' }
    setAlvo(a)
    // Sem W-9 guardado, o formulário já abre: é a primeira coisa a fazer.
    carregar(a).then(d => { if (d?.disponivel && !d.atual) { setPartiu('branco'); setAberto(true) } })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  // A MESMA validação da rota (a data da assinatura pelo dia do escritório).
  const validacao = useMemo(() => validarW9({ ...form, papelAssinado: assinou === 'sim', dataDoPapel }, { lang, hoje: dataDaFirma() }), [form, assinou, dataDoPapel, lang])
  const erros = validacao.ok === false ? validacao.erros : []

  const mudaForm = (v: DadosDoFormularioW9) => { setForm(v); setSalvo(false) }

  const agir = async (corpo: any, depois?: (d: any) => void) => {
    setBusy(true); setMsg(null)
    try {
      const { r, d } = await pedirJson('/api/bookkeeping/w9', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(corpo) })
      if (!r.ok || d.error) setMsg({ ok: false, txt: d.error || T.falhou })
      else { setMsg({ ok: true, txt: d.message || T.salvo, avisos: (d.avisos || []).map((x: any) => x.texto) }); depois?.(d); await carregar() }
    } catch { setMsg({ ok: false, txt: T.semResposta }) }
    setBusy(false)
  }

  const salvar = () => {
    setTentou(true)
    if (validacao.ok === false || !alvo) { setMsg(null); return }
    agir({
      acao: 'salvar', clientId: alvo.cliente, prestador: alvo.prestador, dados: form,
      papelAssinado: assinou === 'sim', dataDoPapel: assinou === 'sim' ? dataDoPapel : null,
    }, () => setSalvo(true))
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
  if (!alvo.cliente || !alvo.prestador) return <div style={{ ...card, margin: 16 }}>{T.abraPeloRelatorio}</div>
  const p = dados?.pode || {}
  const atual = dados?.atual
  const imprimirGuardado = (id: string) => window.open(`/api/bookkeeping/w9/impresso?id=${encodeURIComponent(id)}`, '_blank')
  const podeRevelarAgora = !!revelar && revelar.motivo.trim().length >= 3 && revelar.senha.length > 0
  const podeAnularAgora = !!anular && anular.motivo.trim().length >= 3 && anular.senha.length > 0
  const quemDigitou = (h: any) => h.origem === 'link' ? T.peloLink : h.origem === 'cliente' ? T.peloPortal : T.pelaEquipe
  // O dono imprime COMPLETO (a senha do portal); sem isso, a cópia mascarada.
  const imprimir = (id: string, onde: 'atual' | 'historico') => (p.imprimirInteiro ? setDono({ id, onde, senha: '' }) : imprimirGuardado(id))
  const caixaDoDono = (id: string, onde: 'atual' | 'historico') => dono && dono.id === id && dono.onde === onde && (
    <div style={{ marginTop: 10, padding: 12, background: '#f4f6fb', borderRadius: 10 }}>
      <div style={{ fontSize: 13, color: '#3a4a5a', marginBottom: 8 }}>{T.inteiroPedeSenha}</div>
      {/* O impresso completo: formulário para uma aba nova (a senha no corpo, nunca na URL). */}
      <form method="post" action="/api/bookkeeping/w9/impresso" target="_blank" style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }} onSubmit={() => setTimeout(() => setDono(null), 0)}>
        <input type="hidden" name="id" value={dono.id} />
        <input style={{ ...campo, flex: '1 1 200px' }} type="password" name="senha" placeholder={T.senhaDoPortal} aria-label={T.senhaDoPortal} autoComplete="current-password" value={dono.senha} onChange={e => setDono({ ...dono, senha: e.target.value })} />
        <button type="submit" style={botao('#2D3278', !dono.senha)} disabled={!dono.senha}>{T.imprimirCompleto}</button>
        <button type="button" style={claro} onClick={() => setDono(null)}>{T.fechar}</button>
      </form>
    </div>
  )

  return (
    <div style={{ maxWidth: 900, margin: '0 auto', padding: '16px 12px 48px' }}>
      <button onClick={voltar} style={{ ...claro, marginBottom: 10 }}>{T.voltar}</button>
      <h1 style={{ fontFamily: 'Georgia, serif', fontSize: 21, color: '#0f2340', margin: '0 0 4px' }}>Form W-9 — {alvo.prestador}</h1>
      <div style={{ fontSize: 13.5, color: '#4a5a7a', marginBottom: 14, lineHeight: 1.5 }}>
        {dados?.cliente?.nome && <div>{T.pagador}: {dados.cliente.nome}</div>}
        <div>{T.prestadorNoLivro}: {alvo.prestador}</div>
      </div>

      {msg && (
        <div role="status" style={{ background: msg.ok ? '#e8f5ee' : '#fdecec', color: msg.ok ? '#1a6b4a' : '#b02020', borderRadius: 10, padding: '11px 14px', fontSize: 14, fontWeight: 600, marginBottom: 14 }}>
          {msg.txt}
          {(msg.avisos || []).map(a => <div key={a} style={{ fontWeight: 400, color: '#8a4a08', marginTop: 4 }}>⚠ {a}</div>)}
        </div>
      )}
      {!dados && <div style={card}>{T.carregando}</div>}
      {dados?.error && <div style={{ ...card, color: '#b02020' }}>{dados.error}</div>}
      {dados && !dados.error && !dados.disponivel && <div style={{ ...card, background: '#fff7e0', color: '#7a5200' }}>{dados.aviso}</div>}

      {dados?.disponivel && (
        <>
          <div style={card}>
            <div style={{ fontSize: 15, fontWeight: 700, color: atual ? '#1a6b4a' : '#7a5200' }}>{atual ? `✓ ${T.guardado}` : T.nenhum}</div>
            {(dados.resumo?.notas || []).map((n: string, i: number) => <div key={i} style={{ fontSize: 12.5, color: '#8a4a08', marginTop: 4 }}>⚠ {n}</div>)}
            {atual && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 10, marginTop: 12, fontSize: 13.5 }}>
                <div><div style={rot}>{T.campoNome}</div>{atual.nome}</div>
                <div><div style={rot}>{T.campoEmpresa}</div>{atual.nomeEmpresa || '—'}</div>
                <div><div style={rot}>{T.campoClassificacao}</div>{atual.rotuloClassificacao}</div>
                <div><div style={rot}>{T.campoNumero}</div><span style={{ fontFamily: 'ui-monospace, Menlo, monospace' }}>{revelar?.id === atual.id && revelar.tin ? revelar.tin : atual.tin}</span></div>
                <div><div style={rot}>{T.campoEndereco}</div>{atual.endereco}<br />{atual.cidadeEstadoCep}</div>
                <div><div style={rot}>{T.campoRegistro}</div>{quemDigitou(atual)} · {atual.assinado ? `${T.assinadoEm} ${atual.data}` : `${atual.data} · ${T.semAssinatura}`}</div>
              </div>
            )}
            {atual && (
              <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 14 }}>
                {(p.imprimirInteiro || p.imprimir) && <button style={claro} onClick={() => imprimir(atual.id, 'atual')}>{T.imprimirGuardado}</button>}
                {modo === 'equipe' && p.revelar && <button style={botao('#5A1A8A')} onClick={() => setRevelar({ id: atual.id, senha: '', motivo: '' })}>Ver o número inteiro…</button>}
                {modo === 'equipe' && p.anular && <button style={botao('#b02020')} onClick={() => setAnular({ id: atual.id, motivo: '', senha: '' })}>Anular este W-9…</button>}
                {!aberto && <button style={botao('#2D3278')} onClick={() => { setForm(formularioDe(atual)); setAssinou('nao'); setDataDoPapel(''); setTentou(false); setSalvo(false); setMsg(null); setPartiu('copia'); setAberto(true) }}>{T.preencherNovo}</button>}
              </div>
            )}
            {atual && p.imprimirInteiro && <div style={{ ...rot, marginTop: 6 }}>{T.inteiroNota}</div>}
            {atual && !p.imprimirInteiro && p.imprimir && <div style={{ ...rot, marginTop: 6 }}>{dados.semImprimirInteiro || T.numeroMascarado}</div>}
            {atual && caixaDoDono(atual.id, 'atual')}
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
                  <input style={{ ...campo, flex: '2 1 220px' }} placeholder="Motivo (ex.: W-9 de outro prestador)" value={anular.motivo} onChange={e => setAnular({ ...anular, motivo: e.target.value })} />
                  <input style={{ ...campo, flex: '1 1 160px' }} type="password" placeholder="Sua senha" autoComplete="current-password" value={anular.senha} onChange={e => setAnular({ ...anular, senha: e.target.value })} />
                  <button style={botao('#b02020', busy || !podeAnularAgora)} disabled={busy || !podeAnularAgora} onClick={() => agir({ acao: 'anular', id: anular.id, senha: anular.senha, motivo: anular.motivo }, () => setAnular(null))}>Anular</button>
                  <button style={claro} onClick={() => setAnular(null)}>Cancelar</button>
                </div>
              </div>
            )}
          </div>

          {aberto && (
            <div style={{ ...card, padding: '18px 14px' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', gap: 10, alignItems: 'flex-start', marginBottom: 10 }}>
                <div style={{ fontSize: 14, color: '#2a3a5a', lineHeight: 1.5 }}>{partiu === 'copia' ? T.preencherNovoNota : T.intro}</div>
                {atual && <button style={{ ...claro, flex: 'none' }} onClick={() => setAberto(false)}>{T.fechar}</button>}
              </div>
              {dados.semSalvar && <div style={{ background: '#fff7e0', color: '#7a5200', borderRadius: 8, padding: '10px 12px', fontSize: 13.5, marginBottom: 12 }}>{dados.semSalvar}</div>}

              <FormularioW9 lang={lang} valor={form} onChange={mudaForm} solicitante={dados.cliente?.solicitante || []} erros={tentou ? erros.map(e => e.codigo) : []} />

              <div style={{ marginTop: 16, padding: 12, background: '#f4f6fb', borderRadius: 10 }}>
                <div style={{ fontSize: 14, fontWeight: 600, color: '#0f2340', marginBottom: 6 }}>{T.assinouPergunta}</div>
                <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 14, margin: '6px 0', cursor: 'pointer' }}>
                  <input type="radio" name="w9-assinou" checked={assinou === 'nao'} onChange={() => { setAssinou('nao'); setSalvo(false) }} style={{ width: 18, height: 18 }} />{T.assinouNao}
                </label>
                <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 14, margin: '6px 0', cursor: 'pointer', flexWrap: 'wrap' }}>
                  <input type="radio" name="w9-assinou" checked={assinou === 'sim'} onChange={() => { setAssinou('sim'); setSalvo(false) }} style={{ width: 18, height: 18 }} />{T.assinouSim}
                  <input type="date" aria-label={T.assinouSim} style={campo} value={dataDoPapel} max={dataDaFirma()} onChange={e => { setDataDoPapel(e.target.value); setAssinou('sim'); setSalvo(false) }} />
                </label>
                <div style={{ ...rot, marginTop: 6 }}>{T.guardePapel}</div>
              </div>

              {tentou && erros.length > 0 && (
                <div role="alert" style={{ marginTop: 12, background: '#fdecec', color: '#b02020', borderRadius: 8, padding: '10px 12px', fontSize: 13.5 }}>
                  <div style={{ fontWeight: 700, marginBottom: 4 }}>{T.paraSalvar}</div>
                  {erros.map(e => <div key={e.codigo}>• {e.texto}</div>)}
                </div>
              )}

              {/* Imprimir: a folha do IRS com o que está digitado, numa aba nova — o número vai no corpo, nunca na URL. */}
              <form method="post" action="/api/bookkeeping/w9/formulario" target="_blank" style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginTop: 14 }}>
                <input type="hidden" name="clientId" value={alvo.cliente} />
                <input type="hidden" name="prestador" value={alvo.prestador} />
                <input type="hidden" name="dados" value={JSON.stringify(form)} />
                <button type="submit" style={botao('#2D3278')}>{T.imprimir}</button>
                {p.salvar && (
                  <button type="button" style={botao('#1a6b4a', busy || salvo)} disabled={busy || salvo} onClick={salvar}>
                    {busy ? T.salvando : salvo ? T.salvoCurto : T.salvar}
                  </button>
                )}
              </form>
              {salvo && <div style={{ ...rot, marginTop: 8 }}>{p.imprimirInteiro ? T.salvoNotaDono : T.salvoNota}</div>}
            </div>
          )}

          {(dados.historico || []).some((h: any) => !h.atual) && (
            <div style={card}>
              <div style={{ fontSize: 14, fontWeight: 700, color: '#0f2340', marginBottom: 8 }}>{T.historico}</div>
              {dados.historico.map((h: any) => (
                <div key={h.id} style={{ fontSize: 13, padding: '7px 0', borderTop: '1px solid #eef1f7', color: h.anulado ? '#9aaab0' : '#1a2a3a', lineHeight: 1.5 }}>
                  {h.data} · {quemDigitou(h)} · {h.nome} · {h.tin} · {h.assinado ? T.assinado : T.semAssinatura}
                  {h.atual ? ` · ${T.vale}` : h.anulado ? ` · ${T.anulado}: ${h.anulado.motivo}` : ` · ${T.substituido}`}
                  {' · '}<button aria-label={T.imprimirGuardado} onClick={() => imprimir(h.id, 'historico')} style={{ background: 'none', border: 'none', color: '#2D3278', textDecoration: 'underline', cursor: 'pointer', padding: 0, fontSize: 13 }}>🖨️</button>
                  {caixaDoDono(h.id, 'historico')}
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  )
}
