'use client'
// app/w9/page.tsx — o prestador preenche e assina o Form W-9 pelo link do e-mail.
//
// O link é /w9#<token>: o token vem DEPOIS do `#`, que o navegador não manda
// ao servidor — ele sai daqui só no corpo do POST para /api/w9/link, que é
// quem confere tudo (lib/w9-servidor.ts, `linkDoW9`). A tela valida pela
// MESMA função da rota (`validarW9`), mostra o texto que a rota mandou e
// devolve o sha256 do que MOSTROU. A assinatura é a ÚLTIMA entrada
// (Announcement 2026-20 do IRS): o nome digitado, depois da certificação.

import { useEffect, useState } from 'react'
import FormularioW9, { W9_VAZIO } from '@/components/FormularioW9'
import { validarW9, idiomaDoW9, AJUDA_W9, RESUMO_DA_CERTIFICACAO, dataDoW9, type Idioma } from '@/lib/w9'

const T: Record<Idioma, Record<string, string>> = {
  pt: {
    carregando: 'Abrindo o formulário…', titulo: 'Form W-9 — cadastro do seu número fiscal',
    pedido: 'Pedido por', livro: 'Como você aparece nos pagamentos', vale: 'Link válido até',
    intro: 'Preencha como no formulário em papel do IRS. Não precisa de conta nem senha. O número fica guardado criptografado.',
    parte2: 'Parte II — Certificação (assine abaixo)', assinar: 'Assinar e enviar', enviando: 'Enviando…',
    autoridade: 'Sou a pessoa da linha 1, ou posso assinar este formulário por ela.',
    conferir: 'Confira:', semLink: 'Este endereço não traz o link do formulário. Abra o botão do e-mail outra vez.',
    erro: 'Não foi possível concluir agora. Tente de novo daqui a pouco, ou fale conosco: (833) 732-2327.',
    item2: 'Item 2 riscado: você marcou que está sujeito à retenção reserva (backup withholding).',
  },
  es: {
    carregando: 'Abriendo el formulario…', titulo: 'Form W-9 — registro de su número fiscal',
    pedido: 'Solicitado por', livro: 'Cómo aparece usted en los pagos', vale: 'Enlace válido hasta',
    intro: 'Complételo como el formulario en papel del IRS. No necesita cuenta ni contraseña. El número se guarda cifrado.',
    parte2: 'Parte II — Certificación (firme abajo)', assinar: 'Firmar y enviar', enviando: 'Enviando…',
    autoridade: 'Soy la persona de la línea 1, o puedo firmar este formulario por ella.',
    conferir: 'Verifique:', semLink: 'Esta dirección no trae el enlace del formulario. Abra el botón del correo otra vez.',
    erro: 'No se pudo completar ahora. Intente de nuevo en un momento, o contáctenos: (833) 732-2327.',
    item2: 'Punto 2 tachado: usted marcó que está sujeto a la retención adicional (backup withholding).',
  },
  en: {
    carregando: 'Opening the form…', titulo: 'Form W-9 — Request for Taxpayer Identification Number and Certification',
    pedido: 'Requested by', livro: 'How you appear in the payments', vale: 'Link valid until',
    intro: 'Fill it out as you would the IRS paper form. No account or password needed. Your number is stored encrypted.',
    parte2: 'Part II — Certification (sign below)', assinar: 'Sign and submit', enviando: 'Submitting…',
    autoridade: 'I am the person named on line 1, or I am authorized to sign this form on its behalf.',
    conferir: 'Please check:', semLink: 'This address does not carry the form link. Please open the button in the e-mail again.',
    erro: 'Could not complete right now. Please try again in a moment, or contact us: (833) 732-2327.',
    item2: 'Item 2 crossed out: you checked that you are subject to backup withholding.',
  },
}

const card = { background: '#fff', borderRadius: 14, padding: 20, marginBottom: 18, border: '1px solid #e2e8f4' } as const

export default function W9PeloLink() {
  const [token, setToken] = useState<string | null>(null)
  const [lang, setLang] = useState<Idioma>('en')
  const [dados, setDados] = useState<any>(null)
  const [form, setForm] = useState({ ...W9_VAZIO })
  const [assinatura, setAssinatura] = useState('')
  const [autoridade, setAutoridade] = useState(false)
  const [erros, setErros] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [feito, setFeito] = useState<string | null>(null)
  const t = T[lang]

  const pedir = async (corpo: any) => {
    const r = await fetch('/api/w9/link', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(corpo) })
    // Texto antes de JSON: uma página de erro da Vercel não pode virar silêncio.
    const bruto = await r.text()
    let d: any = {}
    try { d = JSON.parse(bruto) } catch { d = { error: T[lang].erro } }
    return { r, d }
  }

  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get('lang')
    const l = idiomaDoW9(q || navigator.language)
    setLang(l)
    const abrir = () => {
      let tk = ''
      try { tk = decodeURIComponent(window.location.hash.replace(/^#/, '')).trim() } catch { tk = '' }
      setFeito(null); setDados(null); setErros([])
      if (!tk) { setToken(null); setDados({ error: T[l].semLink }); return }
      setToken(tk)
      pedir({ token: tk, acao: 'ver', lang: l }).then(({ d }) => setDados(d)).catch(() => setDados({ error: T[l].erro }))
    }
    abrir()
    // Trocar só o que vem depois do # (colar o link na mesma aba) não recarrega a página.
    window.addEventListener('hashchange', abrir)
    return () => window.removeEventListener('hashchange', abrir)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const enviar = async () => {
    if (!token || !dados?.sha) return
    const corpo = { ...form, assinatura, autoridade }
    // A MESMA conta da rota, antes de enviar.
    const v = validarW9(corpo, { origem: 'link', lang })
    if (v.ok === false) { setErros(v.erros.map(e => e.texto)); return }
    setBusy(true); setErros([])
    try {
      const { r, d } = await pedir({ token, acao: 'enviar', lang, sha: dados.sha, dados: corpo })
      if (r.ok && d?.ok) { setFeito(d.message); window.scrollTo(0, 0) }
      else if (d?.recarregar) {
        setErros([d.error])
        const { d: novo } = await pedir({ token, acao: 'ver', lang })
        setDados(novo)
      } else if (d?.situacao) { setDados({ error: d.error }) }
      else setErros(d?.erros?.length ? d.erros.map((e: any) => e.texto) : [d?.error || t.erro])
    } catch { setErros([t.erro]) }
    setBusy(false)
  }

  const linhasDaCertificacao: string[] = String(dados?.texto?.certificacao || '').split('\n')

  return (
    <div>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10, flexWrap: 'wrap' }}>
        <h1 style={{ fontFamily: 'Georgia, serif', fontSize: 20, color: '#0f2340', margin: '4px 0 14px', flex: '1 1 260px' }}>{t.titulo}</h1>
        <div role="group" aria-label="Language" style={{ display: 'flex', gap: 4 }}>
          {(['en', 'es', 'pt'] as Idioma[]).map(l => (
            <button key={l} onClick={() => setLang(l)} style={{ border: '1px solid #c8d2e4', background: l === lang ? '#2D3278' : '#fff', color: l === lang ? '#fff' : '#2D3278', borderRadius: 6, padding: '5px 9px', fontSize: 12.5, cursor: 'pointer' }}>{l.toUpperCase()}</button>
          ))}
        </div>
      </div>

      {feito && <div style={{ ...card, background: '#e8f5ee', color: '#1a6b4a', fontWeight: 600, fontSize: 15 }}>✓ {feito}</div>}
      {!feito && !dados && <div style={card}>{t.carregando}</div>}
      {!feito && dados?.error && <div style={{ ...card, color: '#b02020', fontSize: 14.5 }}>{dados.error}</div>}

      {!feito && dados?.situacao === 'valido' && (
        <>
          <div style={card}>
            <div style={{ fontSize: 14.5, color: '#1a2a3a' }}>{t.pedido}: <b>{dados.solicitante}</b></div>
            <div style={{ fontSize: 13, color: '#6a7a9a', marginTop: 4 }}>{t.livro}: {dados.prestador} · {t.vale} {dataDoW9({ criado_em: dados.expiraEm })}</div>
            <p style={{ fontSize: 13.5, color: '#3a4a5a', margin: '10px 0 0' }}>{t.intro}</p>
          </div>

          <div style={card}>
            <FormularioW9 lang={lang} valor={form} onChange={setForm} />
          </div>

          <div style={card}>
            <div style={{ fontSize: 15, fontWeight: 700, color: '#0f2340', marginBottom: 8 }}>{t.parte2}</div>
            {linhasDaCertificacao.map((l, i) => (
              <p key={i} style={{ fontSize: 13.5, margin: '5px 0', color: '#1a2a3a', lineHeight: 1.45 }}>
                {l.startsWith('2.') && form.retencaoBackup ? <s>{l}</s> : l}
              </p>
            ))}
            {form.retencaoBackup && <p style={{ fontSize: 12.5, color: '#8a4a08' }}>{t.item2}</p>}
            {RESUMO_DA_CERTIFICACAO[lang] && <p style={{ fontSize: 12.5, color: '#4a5a7a', background: '#f4f6fb', padding: '8px 10px', borderRadius: 8 }}>{RESUMO_DA_CERTIFICACAO[lang]}</p>}
            <details style={{ margin: '8px 0' }}>
              <summary style={{ fontSize: 12.5, color: '#2D3278', cursor: 'pointer' }}>Certification instructions · Definition of a U.S. person</summary>
              <p style={{ fontSize: 12, color: '#4a5a7a' }}>{dados.texto?.instrucoes}</p>
              <p style={{ fontSize: 12, color: '#4a5a7a' }}>{dados.texto?.definicao}</p>
            </details>
            <p style={{ fontSize: 12.5, color: '#3a4a5a', lineHeight: 1.45 }}>{dados.texto?.declaracao}</p>
            <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 14, color: '#1a2a3a', margin: '10px 0', cursor: 'pointer' }}>
              <input type="checkbox" checked={autoridade} onChange={e => setAutoridade(e.target.checked)} style={{ marginTop: 3, width: 18, height: 18, flex: '0 0 auto' }} />
              <span>{t.autoridade}</span>
            </label>
            <label htmlFor="w9-assinatura" style={{ display: 'block', fontSize: 12.5, fontWeight: 600, color: '#2a3a5a', margin: '10px 0 4px' }}>Signature of U.S. person — {AJUDA_W9[lang].assinatura}</label>
            <input
              id="w9-assinatura" value={assinatura} maxLength={200} autoComplete="name" onChange={e => setAssinatura(e.target.value)}
              style={{ width: '100%', boxSizing: 'border-box', padding: '11px 12px', fontSize: 17, fontStyle: 'italic', fontFamily: 'Georgia, serif', border: '1px solid #c8d2e4', borderRadius: 8 }}
            />
            {erros.length > 0 && (
              <div role="alert" style={{ background: '#fdecec', color: '#b02020', borderRadius: 8, padding: '10px 12px', fontSize: 13.5, margin: '12px 0 0' }}>
                <b>{t.conferir}</b>
                <ul style={{ margin: '6px 0 0 18px', padding: 0 }}>{erros.map((e, i) => <li key={i}>{e}</li>)}</ul>
              </div>
            )}
            <button
              onClick={enviar} disabled={busy}
              style={{ marginTop: 14, background: busy ? '#e2e8f4' : '#5A1A8A', color: busy ? '#9aaab0' : '#fff', border: 'none', padding: '13px 22px', borderRadius: 10, fontSize: 15, fontWeight: 700, cursor: busy ? 'not-allowed' : 'pointer', width: '100%', maxWidth: 420 }}
            >
              {busy ? t.enviando : t.assinar}
            </button>
          </div>
        </>
      )}
    </div>
  )
}
