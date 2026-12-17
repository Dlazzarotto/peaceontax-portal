'use client'
// app/aceite/page.tsx — o cliente aceita o contrato pelo link do e-mail.
//
// Decisão do sócio (12/2026): "pelo e-mail, como eu tinha pedido". O link é
// /aceite#<token>: o token vem DEPOIS do `#`, que o navegador não manda ao
// servidor — ele sai daqui só no corpo do POST para /api/aceite/link, que é
// quem confere tudo (lib/aceite-link-servidor.ts). A tela não decide nada:
// mostra o texto que a rota mandou (num iframe isolado), devolve o sha256
// do que MOSTROU e segue a resposta — o Stripe, ou a mensagem.

import { useEffect, useState } from 'react'
import { money } from '@/lib/format'

const T: Record<string, Record<string, string>> = {
  pt: {
    carregando: 'Abrindo o seu contrato…', titulo: 'Seu contrato com a Peace on Tax',
    ola: 'Olá', ler: 'Leia o contrato abaixo. Para aceitar, marque a caixa e clique no botão — não precisa de senha.',
    refazer: 'O contrato mudou desde o seu último aceite — leia e aceite a versão atualizada.',
    aut: 'Ler a autorização', abrindo: 'Abrindo…', semLink: 'Este endereço não traz o link do contrato. Abra o botão do e-mail outra vez, ou fale conosco: (833) 732-2327.',
    erro: 'Não foi possível concluir agora. Tente de novo daqui a pouco, ou fale conosco: (833) 732-2327.',
    falta: 'Seu contrato já está aceito. Falta só cadastrar o pagamento automático.', cadastrar: 'Cadastrar o pagamento',
  },
  es: {
    carregando: 'Abriendo su contrato…', titulo: 'Su contrato con Peace on Tax',
    ola: 'Hola', ler: 'Lea el contrato de abajo. Para aceptar, marque la casilla y haga clic en el botón — no necesita contraseña.',
    refazer: 'El contrato cambió desde su última aceptación — lea y acepte la versión actualizada.',
    aut: 'Leer la autorización', abrindo: 'Abriendo…', semLink: 'Esta dirección no trae el enlace del contrato. Abra el botón del correo otra vez, o contáctenos: (833) 732-2327.',
    erro: 'No se pudo completar ahora. Intente de nuevo en un momento, o contáctenos: (833) 732-2327.',
    falta: 'Su contrato ya está aceptado. Solo falta registrar el pago automático.', cadastrar: 'Registrar el pago',
  },
  en: {
    carregando: 'Opening your agreement…', titulo: 'Your agreement with Peace on Tax',
    ola: 'Hello', ler: 'Please read the agreement below. To accept, check the box and click the button — no password needed.',
    refazer: 'The agreement changed since your last acceptance — please read and accept the updated version.',
    aut: 'Read the authorization', abrindo: 'Opening…', semLink: 'This address does not carry the agreement link. Please open the button in the e-mail again, or contact us: (833) 732-2327.',
    erro: 'Could not complete right now. Please try again in a moment, or contact us: (833) 732-2327.',
    falta: 'Your agreement is already accepted. All that is left is setting up the automatic payment.', cadastrar: 'Set up the payment',
  },
}

const caixa = { border: '1px solid #d8e0ee', borderRadius: 10, background: '#fbfcff' }

export default function AceitePeloLink() {
  const [token, setToken] = useState<string | null>(null)
  const [dados, setDados] = useState<any>(null)
  const [marcou, setMarcou] = useState({ contrato: false, avulso: false })
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; txt: string } | null>(null)

  const lang = dados?.lang || 'en'
  const t = T[lang] || T.en

  const pedir = async (corpo: any) => {
    const r = await fetch('/api/aceite/link', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(corpo) })
    // Texto antes de JSON: uma página de erro da Vercel não pode virar silêncio.
    const bruto = await r.text()
    let d: any = {}
    try { d = JSON.parse(bruto) } catch { d = { error: (T[lang] || T.en).erro } }
    return { r, d }
  }

  const carregar = async (tk: string) => {
    try {
      const { d } = await pedir({ token: tk, acao: 'ver' })
      setDados(d)
      setMarcou({ contrato: false, avulso: false })
    } catch { setDados({ error: (T.en).erro }) }
  }

  useEffect(() => {
    // O token é base64url (nada a decodificar), mas um leitor de e-mail que
    // codifique o fragmento não pode derrubar a página: % solto lança.
    const abrir = () => {
      let tk = ''
      try { tk = decodeURIComponent(window.location.hash.replace(/^#/, '')).trim() } catch { tk = '' }
      setMsg(null); setDados(null)
      if (!tk) { setToken(null); setDados({ error: T.en.semLink }); return }
      setToken(tk)
      carregar(tk)
    }
    abrir()
    // Trocar só o que vem depois do # (colar o link na mesma aba) não recarrega
    // a página: sem ouvir a troca, ela seguiria mostrando o contrato anterior.
    window.addEventListener('hashchange', abrir)
    return () => window.removeEventListener('hashchange', abrir)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const agir = async (corpo: any) => {
    if (!token) return
    setBusy(true); setMsg(null)
    try {
      const { r, d } = await pedir({ token, ...corpo })
      if (d?.url) { window.location.href = d.url; return }
      if (!r.ok || d?.error) {
        setMsg({ ok: false, txt: d?.error || t.erro })
        if (d?.recarregar) await carregar(token)
      } else {
        setMsg({ ok: true, txt: d?.message || 'OK' })
        await carregar(token)
      }
    } catch { setMsg({ ok: false, txt: t.erro }) }
    setBusy(false)
  }

  const R = dados?.rotulos || {}
  const card = { background: '#fff', borderRadius: 14, padding: 20, marginBottom: 18, border: '1px solid #e2e8f4' }
  const botao = (off: boolean) => ({ background: off ? '#e2e8f4' : '#5A1A8A', color: off ? '#9aaab0' : '#fff', border: 'none', padding: '13px 22px', borderRadius: 10, fontSize: 15, fontWeight: 700, cursor: off ? 'not-allowed' : 'pointer', width: '100%', maxWidth: 420 })
  const caixaDeMarcar = { display: 'flex', gap: 10, alignItems: 'flex-start', fontSize: 14.5, color: '#1a2a3a', cursor: 'pointer', margin: '12px 0', lineHeight: 1.45 }
  const resumo = dados?.descricao ? `${dados.descricao} — ${money(dados.valor)} · ${dados.quando}` : null

  return (
    <div>
      <h1 style={{ fontFamily: 'Georgia, serif', fontSize: 21, color: '#0f2340', margin: '4px 0 14px' }}>{t.titulo}</h1>
      {msg && <div style={{ background: msg.ok ? '#e8f5ee' : '#fdecec', color: msg.ok ? '#1a6b4a' : '#b02020', borderRadius: 10, padding: '12px 16px', fontSize: 14.5, fontWeight: 600, marginBottom: 16 }}>{msg.txt}</div>}

      {!dados && <div style={card}>{t.carregando}</div>}
      {dados?.error && !msg && <div style={{ ...card, color: '#b02020', fontSize: 14.5 }}>{dados.error}</div>}

      {dados?.estado === 'aceitar' && (
        <div style={card}>
          {dados.nome && <div style={{ fontSize: 15, color: '#1a2a3a', marginBottom: 4 }}>{t.ola}, <b>{dados.nome}</b>.</div>}
          {resumo && <div style={{ fontSize: 14, color: '#1a2a3a', marginBottom: 8 }}>{resumo}</div>}
          <div style={{ fontSize: 13, color: dados.refazer ? '#8a4a08' : '#6a7a9a', marginBottom: 10 }}>{dados.refazer ? t.refazer : t.ler}</div>
          {/* O texto exato que se aceita, isolado: nada da página entra nele. */}
          <iframe title={dados.descricao || 'agreement'} srcDoc={dados.html} sandbox="" style={{ width: '100%', height: '60vh', minHeight: 360, ...caixa }} />
          <label style={caixaDeMarcar}>
            <input type="checkbox" checked={marcou.contrato} onChange={e => setMarcou(m => ({ ...m, contrato: e.target.checked }))} style={{ marginTop: 3, width: 20, height: 20, flex: '0 0 auto' }} />
            <span>{R.aceitoContrato}</span>
          </label>
          {dados.autorizacao && (
            <>
              <label style={caixaDeMarcar}>
                <input type="checkbox" checked={marcou.avulso} onChange={e => setMarcou(m => ({ ...m, avulso: e.target.checked }))} style={{ marginTop: 3, width: 20, height: 20, flex: '0 0 auto' }} />
                <span>{R.autorizoAvulsos}</span>
              </label>
              <details style={{ margin: '0 0 14px 30px' }}>
                <summary style={{ fontSize: 13, color: '#2D3278', cursor: 'pointer' }}>{t.aut}</summary>
                <div style={{ ...caixa, whiteSpace: 'pre-wrap', fontSize: 13, color: '#3a4a5a', padding: 12, marginTop: 8, maxHeight: 240, overflow: 'auto' }}>{dados.autorizacao.texto}</div>
              </details>
            </>
          )}
          <button
            disabled={!marcou.contrato || busy}
            style={botao(!marcou.contrato || busy)}
            onClick={() => agir({
              acao: 'aceitar', aceito: true, sha: dados.sha,
              avulso: marcou.avulso, shaAvulso: marcou.avulso ? dados.autorizacao?.sha : undefined,
            })}
          >
            {busy ? t.abrindo : (dados.forma === 'fatura' ? R.botaoFatura : R.botaoDebito)}
          </button>
        </div>
      )}

      {dados?.estado === 'cadastrar_debito' && (
        <div style={card}>
          {resumo && <div style={{ fontSize: 14, color: '#1a2a3a', marginBottom: 8 }}>{resumo}</div>}
          <p style={{ fontSize: 14.5, color: '#1a2a3a', margin: '0 0 14px' }}>{t.falta}</p>
          <button disabled={busy} style={botao(busy)} onClick={() => agir({ acao: 'continuar' })}>
            {busy ? t.abrindo : t.cadastrar}
          </button>
        </div>
      )}

      {['ativo', 'equipe', 'encerrado', 'nada'].includes(dados?.estado) && !msg && (
        <div style={{ ...card, fontSize: 14.5, color: dados.estado === 'ativo' ? '#1a6b4a' : '#1a2a3a' }}>
          {resumo && <div style={{ fontSize: 14, color: '#6a7a9a', marginBottom: 8 }}>{resumo}</div>}
          {dados.message}
        </div>
      )}
    </div>
  )
}
