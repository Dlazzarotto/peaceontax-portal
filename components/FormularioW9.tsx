'use client'
// components/FormularioW9.tsx — o Form W-9 na tela, NO MODELO DO IRS.
//
// Quem preenche é o PAGADOR — o dono da empresa, pelo portal, ou a equipe —
// com os dados do prestador. As caixas são as do formulário oficial (Rev.
// March 2024), na mesma ordem: o cabeçalho, as linhas 1 a 7, o quadro do
// solicitante, a Parte I (SSN ou EIN) e a Parte II com a certificação nas
// palavras do IRS. O rótulo fica em inglês, como no papel; a ajuda vem na
// língua de quem preenche, em azul, e não é parte do formulário. Quem valida
// é `validarW9` (lib/w9.ts), a mesma função da rota: este arquivo só marca as
// caixas que o pai mandar marcar.
//
// A linha da assinatura fica EM BRANCO: quem assina é o prestador, no papel
// impresso. O impresso é desenhado no servidor (lib/w9-impresso.ts), com as
// mesmas linhas; este arquivo não o importa, porque ele usa node:crypto, que
// não vai ao navegador.

import {
  ROTULO_DA_CLASSIFICACAO, ROTULOS_W9, AJUDA_W9, RESUMO_DA_CERTIFICACAO, TELA_W9, CERTIFICACAO_W9,
  INSTRUCOES_DA_CERTIFICACAO, DEFINICAO_DE_PESSOA_DOS_EUA, REVISAO_DO_W9, TIPOS_DE_LLC,
  cabe3b, validarTin, textoDoAviso, tinDigitado, type Idioma, type CodigoDoErro, type TipoDeTin,
} from '@/lib/w9'

export const W9_VAZIO = {
  nome: '', nomeEmpresa: '', classificacao: '', llcTipo: '', outraClassificacao: '', sociosEstrangeiros: false,
  codigoIsencao: '', codigoFatca: '', endereco: '', cidadeEstadoCep: '', numerosConta: '',
  tinTipo: '', tin: '', retencaoBackup: false,
}
export type DadosDoFormularioW9 = typeof W9_VAZIO

/** A caixa onde aparece cada erro de `validarW9` ('data' é do pai: a assinatura fica fora do formulário). */
const CAIXA_DO_ERRO: Partial<Record<CodigoDoErro, string>> = {
  nome: 'l1', classificacao: 'l3', llc: 'l3', outra: 'l3', socios: 'l3', isencao: 'l4', fatca: 'l4',
  endereco: 'l5', cidade: 'l6', tin_tipo: 'p1', tin_formato: 'p1', tin_estrutura: 'p1',
}

const PRIMEIRA_LINHA_DO_3A = ['individual', 'c_corp', 's_corp', 'partnership', 'trust_estate'] as const

// O texto de <style> não leva sinal de menor, maior nem e-comercial (nem em
// comentário): o servidor os escaparia e a hidratação falharia.
const CSS_DO_FORMULARIO_W9 = `
  .w9e { font-family: Arial, Helvetica, sans-serif; color: #000; background: #fff; border-top: 3px solid #000; border-bottom: 3px solid #000; font-size: 12px; line-height: 1.35; }
  .w9e p { margin: 0 0 5px; }
  .w9e-topo { display: grid; grid-template-columns: 1.3fr 3fr 1.3fr; border-bottom: 2px solid #000; }
  .w9e-form { border-right: 1px solid #000; padding: 6px 8px; }
  .w9e-nome { font-size: 13px; }
  .w9e-nome b { font-size: 30px; letter-spacing: -0.5px; }
  .w9e-rev { font-size: 10px; }
  .w9e-dep { font-size: 9px; margin-top: 4px; }
  .w9e-titulo { text-align: center; padding: 8px 10px; }
  .w9e-t1 { font-size: 18px; font-weight: 700; line-height: 1.2; }
  .w9e-t2 { font-size: 10px; font-weight: 700; margin-top: 5px; }
  .w9e-entregue { border-left: 1px solid #000; padding: 8px; font-size: 11px; font-weight: 700; display: flex; align-items: center; }
  .w9e-linha { border-bottom: 1px solid #000; padding: 5px 8px 8px; }
  .w9e-sem-borda { border-bottom: none; }
  .w9e-rot { font-size: 10.5px; line-height: 1.3; }
  label.w9e-rot { display: block; }
  .w9e-sub { margin-top: 8px; }
  .w9e-ajuda { font-size: 12px; color: #1f4fa0; margin: 3px 0 2px; line-height: 1.35; }
  .w9e-in { display: block; width: 100%; box-sizing: border-box; border: none; border-bottom: 1px solid #7d8fb3; background: #eef3fc; font-family: 'Courier New', Courier, monospace; font-size: 16px; padding: 7px 8px; margin-top: 4px; color: #000; border-radius: 4px 4px 0 0; }
  .w9e-in:focus { outline: 2px solid #2D3278; outline-offset: 0; background: #fff; }
  .w9e-in:disabled { background: #f1f1f1; color: #999; }
  .w9e-erro { background: #fff4f4; }
  .w9e-erro .w9e-in { background: #fde3e3; border-bottom-color: #b02020; }
  .w9e-duas { display: grid; grid-template-columns: minmax(0, 1fr) 2.7in; border-bottom: 1px solid #000; }
  .w9e-esq { border-right: 1px solid #000; min-width: 0; }
  .w9e-dir { min-width: 0; }
  .w9e-ops { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 16px; margin: 7px 0 4px; }
  .w9e-op { display: inline-flex; align-items: center; gap: 6px; font-size: 12.5px; cursor: pointer; }
  .w9e-op input { width: 18px; height: 18px; margin: 0; accent-color: #2D3278; flex: none; }
  .w9e-marca { display: flex; align-items: flex-start; margin-top: 8px; }
  .w9e-marca input { margin-top: 1px; }
  .w9e-cod { display: inline-block; width: 64px; margin: 0; text-align: center; }
  .w9e-outra { flex: 1 1 160px; width: auto; margin: 0; }
  .w9e-curto { max-width: 120px; }
  .w9e-nota { font-size: 10px; margin: 3px 0; }
  .w9e-solic { font-family: 'Courier New', Courier, monospace; font-size: 13px; margin-top: 4px; word-break: break-word; }
  .w9e-parte { border-bottom: 1px solid #000; display: flex; align-items: center; gap: 10px; }
  .w9e-pn { background: #000; color: #fff; font-weight: 700; font-size: 12px; padding: 3px 12px; }
  .w9e-pt { font-weight: 700; font-size: 12px; }
  .w9e-texto { padding: 6px 8px; font-size: 11px; }
  .w9e-tins { padding: 6px 8px 8px; }
  .w9e-tin { font-size: 18px; letter-spacing: 2px; max-width: 230px; }
  .w9e-ou { font-weight: 700; margin: 6px 0 2px; }
  .w9e-aviso { color: #8a4a08; font-size: 12px; margin-top: 5px; }
  .w9e-cert { padding: 6px 8px; border-bottom: 1px solid #000; font-size: 11px; }
  .w9e-riscado { text-decoration: line-through; }
  .w9e-instr { font-size: 10px; margin-top: 4px; }
  .w9e-assina { display: grid; grid-template-columns: 0.85in minmax(0, 1fr) 1.9in; border-bottom: 1px solid #000; min-height: 46px; align-items: end; }
  .w9e-sh { font-weight: 700; font-size: 14px; padding: 6px 8px; border-right: 1px solid #000; align-self: stretch; display: flex; align-items: center; }
  .w9e-sig, .w9e-dt { padding: 6px 8px 8px; display: flex; gap: 6px; align-items: flex-end; }
  .w9e-lin { flex: 1; border-bottom: 1px solid #000; min-height: 20px; color: #6a7a9a; font-size: 11px; font-style: italic; }
  .w9e-rodape { display: flex; justify-content: space-between; gap: 10px; font-size: 9.5px; padding: 4px 8px; }
  .w9e-rodape b { font-size: 12px; }
  @media (max-width: 700px) {
    .w9e-topo, .w9e-duas, .w9e-assina { grid-template-columns: minmax(0, 1fr); }
    .w9e-form, .w9e-entregue, .w9e-sh { border: none; }
    .w9e-esq { border-right: none; border-bottom: 1px solid #000; }
    .w9e-titulo { text-align: left; padding: 4px 8px; }
    .w9e-entregue { padding: 0 8px 8px; }
  }
`

export default function FormularioW9({ lang, valor, onChange, solicitante, erros }: {
  lang: Idioma
  valor: DadosDoFormularioW9
  onChange: (v: DadosDoFormularioW9) => void
  /** O quadro "Requester's name and address": o pagador, do cadastro. */
  solicitante: string[]
  /** Os erros a marcar nas caixas — o pai decide quando (depois de tentar salvar). */
  erros?: CodigoDoErro[]
}) {
  const R = ROTULOS_W9
  const A = AJUDA_W9[lang] || AJUDA_W9.en
  const T = TELA_W9[lang] || TELA_W9.en
  const marcadas = new Set((erros || []).map(e => CAIXA_DO_ERRO[e]).filter(Boolean))
  const caixa = (base: string, qual: string) => marcadas.has(qual) ? `${base} w9e-erro` : base
  const muda = (k: keyof DadosDoFormularioW9, v: any) => onChange({ ...valor, [k]: v })
  // Trocar a classificação desmarca a 3b quando ela deixa de caber (o banco recusaria).
  const classifica = (classificacao: string, llcTipo: string) =>
    onChange({ ...valor, classificacao, llcTipo, sociosEstrangeiros: cabe3b(classificacao, llcTipo) ? valor.sociosEstrangeiros : false })
  const cabe = cabe3b(valor.classificacao, valor.llcTipo)
  // As duas caixas da Parte I, como no papel: digitar numa escolhe o tipo;
  // apagar a escolhida desfaz a escolha.
  const digita = (tipo: TipoDeTin, bruto: string) => {
    const t = tinDigitado(tipo, bruto)
    if (t) onChange({ ...valor, tinTipo: tipo, tin: t })
    else if (valor.tinTipo === tipo) onChange({ ...valor, tinTipo: '', tin: '' })
  }
  const tin = valor.tin && valor.tinTipo ? validarTin(valor.tinTipo, valor.tin) : null
  const avisosDoTin = tin && tin.ok ? tin.avisos : []

  return (
    <div className="w9e">
      <style>{CSS_DO_FORMULARIO_W9}</style>
      <div className="w9e-topo">
        <div className="w9e-form">
          <div className="w9e-nome">Form <b>W-9</b></div>
          <div className="w9e-rev">{R.revisao}</div>
          <div className="w9e-dep">{R.departamento}</div>
        </div>
        <div className="w9e-titulo">
          <div className="w9e-t1">{R.titulo}</div>
          <div className="w9e-t2">{R.instrucoes}</div>
        </div>
        <div className="w9e-entregue">{R.entregue}</div>
      </div>

      <div className={caixa('w9e-linha', 'l1')}>
        <label className="w9e-rot" htmlFor="w9-nome">{R.linha1}</label>
        <div className="w9e-ajuda">{A.linha1}</div>
        <input id="w9-nome" className="w9e-in" value={valor.nome} maxLength={200} autoComplete="off" onChange={e => muda('nome', e.target.value)} />
      </div>
      <div className="w9e-linha">
        <label className="w9e-rot" htmlFor="w9-empresa">{R.linha2}</label>
        <div className="w9e-ajuda">{A.linha2}</div>
        <input id="w9-empresa" className="w9e-in" value={valor.nomeEmpresa} maxLength={200} autoComplete="off" onChange={e => muda('nomeEmpresa', e.target.value)} />
      </div>

      <div className="w9e-duas">
        <div className={caixa('w9e-linha w9e-esq w9e-sem-borda', 'l3')}>
          <div className="w9e-rot">{R.linha3a}</div>
          <div className="w9e-ajuda">{A.linha3a}</div>
          <div className="w9e-ops" role="radiogroup" aria-label="3a">
            {PRIMEIRA_LINHA_DO_3A.map(c => (
              <label key={c} className="w9e-op">
                <input type="radio" name="w9-classificacao" checked={valor.classificacao === c} onChange={() => classifica(c, '')} />
                {ROTULO_DA_CLASSIFICACAO[c]}
              </label>
            ))}
          </div>
          <div className="w9e-ops">
            <label className="w9e-op">
              <input type="radio" name="w9-classificacao" checked={valor.classificacao === 'llc'} onChange={() => classifica('llc', valor.llcTipo)} />
              {R.llc}
            </label>
            <select aria-label="LLC tax classification" className="w9e-in w9e-cod" value={valor.llcTipo} onChange={e => classifica(e.target.value ? 'llc' : valor.classificacao, e.target.value)}>
              <option value="">—</option>
              {TIPOS_DE_LLC.map(t => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>
          <div className="w9e-nota">{R.notaLlc}</div>
          <div className="w9e-ops">
            <label className="w9e-op">
              <input type="radio" name="w9-classificacao" checked={valor.classificacao === 'outra'} onChange={() => classifica('outra', '')} />
              {R.outra}
            </label>
            <input aria-label="Other (see instructions)" className="w9e-in w9e-outra" value={valor.outraClassificacao} maxLength={200}
              onChange={e => onChange({ ...valor, outraClassificacao: e.target.value, ...(e.target.value.trim() ? { classificacao: 'outra', llcTipo: '', sociosEstrangeiros: false } : {}) })} />
          </div>
          <label className="w9e-op w9e-marca">
            <input type="checkbox" checked={cabe && valor.sociosEstrangeiros} disabled={!cabe} onChange={e => muda('sociosEstrangeiros', e.target.checked)} />
            <span className="w9e-rot">{R.linha3b}</span>
          </label>
        </div>
        <div className={caixa('w9e-linha w9e-dir w9e-sem-borda', 'l4')}>
          <div className="w9e-rot">{R.linha4}</div>
          <div className="w9e-ajuda">{A.linha4}</div>
          <label className="w9e-rot w9e-sub" htmlFor="w9-isencao">{R.isencao}</label>
          <input id="w9-isencao" className="w9e-in w9e-curto" value={valor.codigoIsencao} maxLength={2} inputMode="numeric" autoComplete="off" onChange={e => muda('codigoIsencao', e.target.value)} />
          <label className="w9e-rot w9e-sub" htmlFor="w9-fatca">{R.fatca}</label>
          <input id="w9-fatca" className="w9e-in w9e-curto" value={valor.codigoFatca} maxLength={1} autoComplete="off" onChange={e => muda('codigoFatca', e.target.value.toUpperCase())} />
          <div className="w9e-nota">{R.fatcaNota}</div>
        </div>
      </div>

      <div className="w9e-duas">
        <div className="w9e-esq">
          <div className={caixa('w9e-linha', 'l5')}>
            <label className="w9e-rot" htmlFor="w9-endereco">{R.linha5}</label>
            <input id="w9-endereco" className="w9e-in" value={valor.endereco} maxLength={200} autoComplete="off" onChange={e => muda('endereco', e.target.value)} />
          </div>
          <div className={caixa('w9e-linha w9e-sem-borda', 'l6')}>
            <label className="w9e-rot" htmlFor="w9-cidade">{R.linha6}</label>
            <input id="w9-cidade" className="w9e-in" value={valor.cidadeEstadoCep} maxLength={200} autoComplete="off" onChange={e => muda('cidadeEstadoCep', e.target.value)} />
          </div>
        </div>
        <div className="w9e-linha w9e-dir w9e-sem-borda">
          <div className="w9e-rot">{R.solicitante}</div>
          <div className="w9e-ajuda">{T.solicitanteAjuda}</div>
          <div className="w9e-solic">{solicitante.length ? solicitante.map((l, i) => <div key={i}>{l}</div>) : '—'}</div>
        </div>
      </div>
      <div className="w9e-linha">
        <label className="w9e-rot" htmlFor="w9-contas">{R.linha7}</label>
        <input id="w9-contas" className="w9e-in" value={valor.numerosConta} maxLength={200} autoComplete="off" onChange={e => muda('numerosConta', e.target.value)} />
      </div>

      <div className="w9e-parte"><span className="w9e-pn">{R.parte1}</span><span className="w9e-pt">{R.parte1Titulo}</span></div>
      <div className={caixa('w9e-duas', 'p1')}>
        <div className="w9e-esq w9e-texto"><p>{R.parte1Texto}</p><p>{R.parte1Nota}</p></div>
        <div className="w9e-dir w9e-tins">
          <div className="w9e-ajuda">{A.tin}</div>
          <label className="w9e-rot w9e-sub" htmlFor="w9-ssn">{R.ssn}</label>
          <input id="w9-ssn" className="w9e-in w9e-tin" value={valor.tinTipo === 'ssn' ? valor.tin : ''} maxLength={20} inputMode="numeric"
            autoComplete="off" spellCheck={false} placeholder="XXX-XX-XXXX" onChange={e => digita('ssn', e.target.value)} />
          <div className="w9e-ou">{R.ou}</div>
          <label className="w9e-rot" htmlFor="w9-ein">{R.ein}</label>
          <input id="w9-ein" className="w9e-in w9e-tin" value={valor.tinTipo === 'ein' ? valor.tin : ''} maxLength={20} inputMode="numeric"
            autoComplete="off" spellCheck={false} placeholder="XX-XXXXXXX" onChange={e => digita('ein', e.target.value)} />
          {avisosDoTin.map(a => <div key={a} className="w9e-aviso">⚠ {textoDoAviso(a, lang)}</div>)}
        </div>
      </div>

      <div className="w9e-parte"><span className="w9e-pn">{R.parte2}</span><span className="w9e-pt">{R.parte2Titulo}</span></div>
      <div className="w9e-cert">
        {CERTIFICACAO_W9.split('\n').map((t, i) => (
          <p key={i} className={t.startsWith('2.') && valor.retencaoBackup ? 'w9e-riscado' : undefined}>{t}</p>
        ))}
        <p className="w9e-instr">{INSTRUCOES_DA_CERTIFICACAO}</p>
        <label className="w9e-op w9e-marca">
          <input type="checkbox" checked={valor.retencaoBackup} onChange={e => muda('retencaoBackup', e.target.checked)} />
          <span className="w9e-ajuda">{A.retencao}</span>
        </label>
        <div className="w9e-ajuda">{RESUMO_DA_CERTIFICACAO[lang] || RESUMO_DA_CERTIFICACAO.en}</div>
      </div>
      <div className="w9e-assina">
        <div className="w9e-sh">{R.assineAqui}</div>
        <div className="w9e-sig"><span className="w9e-rot">{R.assinatura}</span><span className="w9e-lin">{T.linhaDaAssinatura}</span></div>
        <div className="w9e-dt"><span className="w9e-rot">{R.data}</span><span className="w9e-lin" /></div>
      </div>
      <div className="w9e-cert"><p className="w9e-instr">{DEFINICAO_DE_PESSOA_DOS_EUA}</p></div>
      <div className="w9e-rodape"><span>{R.substituto}</span><span>Form <b>W-9</b> ({REVISAO_DO_W9})</span></div>
    </div>
  )
}
