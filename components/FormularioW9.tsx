'use client'
// components/FormularioW9.tsx — as linhas 1 a 7 e a Parte I do Form W-9.
//
// O MESMO formulário na página pública do link (o prestador preenche) e na
// tela da equipe (o W-9 que veio em papel). O rótulo fica em inglês, como no
// papel; a ajuda, na língua de quem preenche. Quem valida é `validarW9`
// (lib/w9.ts) — a mesma função da rota —, e o aviso do número sai enquanto
// se digita (`validarTin`).
//
// Não leva assinatura: no link, a assinatura é a ÚLTIMA entrada (Announcement
// 2026-20) e vem depois da certificação, na página; no papel, não há.

import { CLASSIFICACOES, ROTULO_DA_CLASSIFICACAO, ROTULOS_W9, AJUDA_W9, TIPOS_DE_LLC, cabe3b, validarTin, textoDoAviso, type Idioma } from '@/lib/w9'

export const W9_VAZIO = {
  nome: '', nomeEmpresa: '', classificacao: '', llcTipo: '', outraClassificacao: '', sociosEstrangeiros: false,
  codigoIsencao: '', codigoFatca: '', endereco: '', cidadeEstadoCep: '', numerosConta: '',
  tinTipo: '', tin: '', retencaoBackup: false,
}

const rotulo = { display: 'block', fontSize: 12.5, color: '#2a3a5a', fontWeight: 600, margin: '12px 0 4px', lineHeight: 1.4 } as const
const ajuda = { fontSize: 12, color: '#6a7a9a', margin: '2px 0 4px', lineHeight: 1.4 } as const
const campo = { width: '100%', boxSizing: 'border-box', padding: '10px 11px', fontSize: 15, border: '1px solid #c8d2e4', borderRadius: 8, background: '#fff', color: '#0f2340' } as const
const marca = { display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 14, color: '#1a2a3a', margin: '5px 0', cursor: 'pointer', lineHeight: 1.35 } as const

export default function FormularioW9({ lang, valor, onChange }: { lang: Idioma; valor: typeof W9_VAZIO; onChange: (v: typeof W9_VAZIO) => void }) {
  const A = AJUDA_W9[lang] || AJUDA_W9.en
  const muda = (k: keyof typeof W9_VAZIO, v: any) => onChange({ ...valor, [k]: v })
  const tin = valor.tin && valor.tinTipo ? validarTin(valor.tinTipo, valor.tin) : null
  const avisosDoTin = tin && tin.ok ? tin.avisos : []

  return (
    <div>
      <label style={rotulo} htmlFor="w9-nome">{ROTULOS_W9.linha1}</label>
      <div style={ajuda}>{A.linha1}</div>
      <input id="w9-nome" style={campo} value={valor.nome} maxLength={200} autoComplete="name" onChange={e => muda('nome', e.target.value)} />

      <label style={rotulo} htmlFor="w9-empresa">{ROTULOS_W9.linha2}</label>
      <div style={ajuda}>{A.linha2}</div>
      <input id="w9-empresa" style={campo} value={valor.nomeEmpresa} maxLength={200} autoComplete="organization" onChange={e => muda('nomeEmpresa', e.target.value)} />

      <span style={rotulo}>{ROTULOS_W9.linha3a}</span>
      <div style={ajuda}>{A.linha3a}</div>
      <div role="radiogroup" aria-label="3a">
        {CLASSIFICACOES.map(c => (
          <label key={c} style={marca}>
            <input type="radio" name="w9-classificacao" checked={valor.classificacao === c} onChange={() => onChange({ ...valor, classificacao: c, sociosEstrangeiros: false })} style={{ marginTop: 3 }} />
            <span>{c === 'llc' ? ROTULOS_W9.llc : ROTULO_DA_CLASSIFICACAO[c]}</span>
          </label>
        ))}
      </div>
      {valor.classificacao === 'llc' && (
        <div style={{ margin: '6px 0 0 24px' }}>
          <select aria-label="LLC tax classification" style={{ ...campo, width: 'auto', minWidth: 200 }} value={valor.llcTipo} onChange={e => onChange({ ...valor, llcTipo: e.target.value, sociosEstrangeiros: false })}>
            <option value="">—</option>
            {TIPOS_DE_LLC.map(t => <option key={t} value={t}>{t === 'C' ? 'C = C corporation' : t === 'S' ? 'S = S corporation' : 'P = Partnership'}</option>)}
          </select>
          <div style={ajuda}>{ROTULOS_W9.notaLlc}</div>
        </div>
      )}
      {valor.classificacao === 'outra' && (
        <input aria-label="Other classification" style={{ ...campo, marginTop: 6 }} value={valor.outraClassificacao} maxLength={200} onChange={e => muda('outraClassificacao', e.target.value)} />
      )}
      {cabe3b(valor.classificacao, valor.llcTipo) && (
        <label style={{ ...marca, marginTop: 10 }}>
          <input type="checkbox" checked={valor.sociosEstrangeiros} onChange={e => muda('sociosEstrangeiros', e.target.checked)} style={{ marginTop: 3 }} />
          <span style={{ fontSize: 12.5 }}>{ROTULOS_W9.linha3b}</span>
        </label>
      )}

      <span style={rotulo}>{ROTULOS_W9.linha4}</span>
      <div style={ajuda}>{A.linha4}</div>
      <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
        <div style={{ flex: '1 1 160px' }}>
          <div style={ajuda}>{ROTULOS_W9.isencao}</div>
          <input aria-label={ROTULOS_W9.isencao} style={campo} value={valor.codigoIsencao} maxLength={2} inputMode="numeric" onChange={e => muda('codigoIsencao', e.target.value)} />
        </div>
        <div style={{ flex: '1 1 160px' }}>
          <div style={ajuda}>{ROTULOS_W9.fatca} {ROTULOS_W9.fatcaNota}</div>
          <input aria-label="FATCA" style={campo} value={valor.codigoFatca} maxLength={1} onChange={e => muda('codigoFatca', e.target.value)} />
        </div>
      </div>

      <label style={rotulo} htmlFor="w9-endereco">{ROTULOS_W9.linha5}</label>
      <input id="w9-endereco" style={campo} value={valor.endereco} maxLength={200} autoComplete="street-address" onChange={e => muda('endereco', e.target.value)} />
      <label style={rotulo} htmlFor="w9-cidade">{ROTULOS_W9.linha6}</label>
      <input id="w9-cidade" style={campo} value={valor.cidadeEstadoCep} maxLength={200} onChange={e => muda('cidadeEstadoCep', e.target.value)} />
      <label style={rotulo} htmlFor="w9-contas">{ROTULOS_W9.linha7}</label>
      <input id="w9-contas" style={campo} value={valor.numerosConta} maxLength={200} onChange={e => muda('numerosConta', e.target.value)} />

      <div style={{ ...rotulo, fontSize: 14, marginTop: 18 }}>{ROTULOS_W9.parte1}</div>
      <div style={ajuda}>{ROTULOS_W9.parte1Texto}</div>
      <div style={ajuda}>{A.tin}</div>
      <div role="radiogroup" aria-label="TIN" style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
        <label style={marca}><input type="radio" name="w9-tin" checked={valor.tinTipo === 'ssn'} onChange={() => muda('tinTipo', 'ssn')} style={{ marginTop: 3 }} /><span>{ROTULOS_W9.ssn} (SSN / ITIN)</span></label>
        <label style={marca}><input type="radio" name="w9-tin" checked={valor.tinTipo === 'ein'} onChange={() => muda('tinTipo', 'ein')} style={{ marginTop: 3 }} /><span>{ROTULOS_W9.ein} (EIN)</span></label>
      </div>
      <input
        aria-label="TIN" style={{ ...campo, fontFamily: 'ui-monospace, Menlo, monospace', letterSpacing: 1, maxWidth: 260 }}
        value={valor.tin} maxLength={11} inputMode="numeric" autoComplete="off" spellCheck={false}
        placeholder={valor.tinTipo === 'ein' ? 'XX-XXXXXXX' : 'XXX-XX-XXXX'}
        onChange={e => muda('tin', e.target.value)}
      />
      {avisosDoTin.map(a => <div key={a} style={{ ...ajuda, color: '#8a4a08' }}>⚠ {textoDoAviso(a, lang)}</div>)}

      <label style={{ ...marca, marginTop: 14 }}>
        <input type="checkbox" checked={valor.retencaoBackup} onChange={e => muda('retencaoBackup', e.target.checked)} style={{ marginTop: 3 }} />
        <span style={{ fontSize: 13 }}>{A.retencao}</span>
      </label>
    </div>
  )
}
