// lib/w9-impresso.ts — a CÓPIA IMPRESSA do W-9 guardado.
//
// O IRS pode pedir a cópia em papel do W-9 eletrônico (Announcement 98-27), e
// quem prepara o 1099 precisa do nome, do endereço e do número. A cópia sai
// com o número MASCARADO; o número inteiro só sai quando sócio ou gerente o
// pede com a própria senha e o motivo — e a trilha é gravada antes (a rota
// faz isso; aqui só se desenha).
//
// O W-9 eletrônico leva o carimbo da assinatura (Announcement 2026-20: nome,
// data e hora, e a declaração de que foi assinado eletronicamente) e o
// sha256 do documento, RECALCULADO aqui: "confere" quer dizer que nada na
// linha mudou desde que foi gravada.
//
// Puro (sem banco): o teste desenha e confere. Todo texto que veio do banco
// passa por `escaparHtml` — o nome e o endereço foram digitados por quem
// preencheu o link, sem login.

import {
  ROTULOS_W9, ROTULO_DA_CLASSIFICACAO, CLASSIFICACOES, CERTIFICACAO_W9, INSTRUCOES_DA_CERTIFICACAO,
  DEFINICAO_DE_PESSOA_DOS_EUA, DECLARACAO_ELETRONICA, REVISAO_DO_W9, tinMascarado, dataDoW9,
  carimboDaAssinatura, cabe3b, ehCorporacao,
} from './w9.ts'
import { shaDoDocumentoW9 } from './w9-prova.ts'
import { escaparHtml as esc } from './relatorio-barra.ts'

export interface ParaImprimirW9 {
  linha: Record<string, any>
  solicitante: string
  /** O número inteiro, formatado — só quando revelado (com a trilha já gravada). */
  tinInteiro?: string | null
  /** Para quem revelou, na tela (não sai no papel). */
  revelado?: { por: string; motivo: string; em: string } | null
}

const caixa = (marcada: boolean) => (marcada ? '☒' : '☐')

export function htmlDoW9(p: ParaImprimirW9): string {
  const l = p.linha
  const confere = shaDoDocumentoW9(l) === String(l.documento_sha256 || '')
  const tin = p.tinInteiro ? esc(p.tinInteiro) : esc(tinMascarado(l.tin_tipo, l.tin_final))
  const classificacoes = CLASSIFICACOES.map(c => {
    const marcada = l.classificacao === c
    const extra = c === 'llc' ? ` — tax classification: <b>${marcada ? esc(l.llc_tipo || '') : '&nbsp;'}</b>` : c === 'outra' && marcada ? ` — <b>${esc(l.outra_classificacao || '')}</b>` : ''
    return `<div class="opcao">${caixa(marcada)} ${esc(ROTULO_DA_CLASSIFICACAO[c])}${extra}</div>`
  }).join('')
  const item2 = (texto: string) => (l.retencao_backup ? `<s>${esc(texto)}</s> <i>(crossed out: subject to backup withholding)</i>` : esc(texto))
  const certificacao = CERTIFICACAO_W9.split('\n').map(t => `<p class="cert">${t.startsWith('2.') ? item2(t) : esc(t)}</p>`).join('')
  const assinatura = l.origem === 'link'
    ? `<div class="assina"><div><span class="rot">${esc(ROTULOS_W9.assine)}</span><div class="sig">/s/ ${esc(l.assinatura || '')}</div></div>
        <div><span class="rot">${esc(ROTULOS_W9.data)}</span><div class="sig">${esc(dataDoW9(l as any))}</div></div></div>
        <p class="carimbo">${esc(carimboDaAssinatura({ assinatura: l.assinatura || '', assinadoEm: l.assinado_em, ip: l.ip }))}</p>
        <p class="nota">${esc(DECLARACAO_ELETRONICA)}</p>`
    : `<div class="assina"><div><span class="rot">${esc(ROTULOS_W9.assine)}</span><div class="sig">Paper form ${
        l.papel_assinado === true ? '— signed' : l.papel_assinado === false ? '— NOT signed' : '— signature not recorded'}</div></div>
        <div><span class="rot">${esc(ROTULOS_W9.data)}</span><div class="sig">${esc(dataDoW9(l as any))}</div></div></div>
        <p class="carimbo">Entered from the paper Form W-9 by Peace on Tax Corp staff on ${esc(dataDoW9({ criado_em: l.criado_em }))}. The paper original is the signed document.</p>`
  const anulado = l.anulado_em
    ? `<div class="anulado">ANNULLED on ${esc(dataDoW9({ criado_em: l.anulado_em }))} — ${esc(l.motivo_anulacao || '')}. This W-9 is not used for the 1099.</div>`
    : ''
  const revelado = p.revelado
    ? `<div class="so-tela aviso">Número inteiro mostrado a ${esc(p.revelado.por)} em ${esc(p.revelado.em)} — motivo: ${esc(p.revelado.motivo)}. Registrado na trilha do W-9.</div>`
    : ''
  return `
  ${revelado}${anulado}
  <h1>Form W-9 <span class="rev">(${esc(REVISAO_DO_W9)})</span></h1>
  <p class="sub">Request for Taxpayer Identification Number and Certification — ${l.origem === 'link' ? 'electronic submission' : 'entered from a paper form'}</p>
  <p class="sub">${esc(ROTULOS_W9.solicitante)}: <b>${esc(p.solicitante)}</b>, c/o Peace on Tax Corp</p>
  <table class="w9">
    <tr><td class="rot">${esc(ROTULOS_W9.linha1)}</td><td class="val">${esc(l.nome)}</td></tr>
    <tr><td class="rot">${esc(ROTULOS_W9.linha2)}</td><td class="val">${esc(l.nome_empresa || '')}</td></tr>
    <tr><td class="rot">${esc(ROTULOS_W9.linha3a)}</td><td class="val">${classificacoes}${ehCorporacao(l.classificacao, l.llc_tipo) ? '<div class="nota">Corporation: generally exempt from 1099-NEC/MISC, except attorney fees and medical and health care payments.</div>' : ''}</td></tr>
    ${cabe3b(l.classificacao, l.llc_tipo) ? `<tr><td class="rot">${esc(ROTULOS_W9.linha3b)}</td><td class="val">${caixa(l.socios_estrangeiros === true)}</td></tr>` : ''}
    <tr><td class="rot">${esc(ROTULOS_W9.linha4)}<br>${esc(ROTULOS_W9.isencao)} · ${esc(ROTULOS_W9.fatca)}</td><td class="val">${esc(l.codigo_isencao || '—')} · ${esc(l.codigo_fatca || '—')}</td></tr>
    <tr><td class="rot">${esc(ROTULOS_W9.linha5)}</td><td class="val">${esc(l.endereco)}</td></tr>
    <tr><td class="rot">${esc(ROTULOS_W9.linha6)}</td><td class="val">${esc(l.cidade_estado_cep)}</td></tr>
    <tr><td class="rot">${esc(ROTULOS_W9.linha7)}</td><td class="val">${esc(l.numeros_conta || '')}</td></tr>
    <tr><td class="rot">${esc(ROTULOS_W9.parte1)} — ${esc(l.tin_tipo === 'ein' ? ROTULOS_W9.ein : ROTULOS_W9.ssn)}</td><td class="val tin">${tin}</td></tr>
  </table>
  <h2>${esc(ROTULOS_W9.parte2)}</h2>
  ${certificacao}
  <p class="nota">${esc(INSTRUCOES_DA_CERTIFICACAO)}</p>
  <p class="nota">${esc(DEFINICAO_DE_PESSOA_DOS_EUA)}</p>
  ${assinatura}
  <div class="registro">
    <div>Record: ${esc(l.id || '')} · text ${esc(l.texto_versao || '')} · text SHA-256 ${esc(l.texto_sha256 || '')}</div>
    <div>Document SHA-256 ${esc(l.documento_sha256 || '')} — ${confere ? '✓ verified: the record is unchanged since it was saved' : '✗ DOES NOT MATCH: the record changed after it was saved'}</div>
  </div>`
}

export const CSS_DO_W9 = `
  body { font-family: Georgia, 'Times New Roman', serif; color: #0f2340; background: #f4f6fb; margin: 0; padding: 16px; }
  .folha { max-width: 820px; margin: 0 auto; background: #fff; padding: 28px; border-radius: 10px; box-shadow: 0 2px 10px rgba(15,35,64,.08); }
  h1 { font-size: 22px; margin: 0 0 4px; } h1 .rev { font-size: 14px; font-weight: 400; color: #4a5a7a; }
  h2 { font-size: 16px; margin: 18px 0 6px; border-bottom: 1px solid #c8d2e4; padding-bottom: 4px; }
  .sub { font-size: 13px; color: #3a4a6a; margin: 2px 0; }
  table.w9 { width: 100%; border-collapse: collapse; margin-top: 12px; font-size: 13px; }
  table.w9 td { border: 1px solid #c8d2e4; padding: 7px 9px; vertical-align: top; }
  td.rot { width: 46%; color: #3a4a6a; font-size: 12px; } td.val { font-weight: 600; word-break: break-word; }
  td.tin { font-family: 'Courier New', monospace; font-size: 15px; letter-spacing: 1px; }
  .opcao { font-weight: 400; margin: 1px 0; }
  .cert { font-size: 13px; margin: 4px 0; } .nota { font-size: 11.5px; color: #4a5a7a; margin: 6px 0; }
  .assina { display: flex; gap: 16px; margin-top: 14px; flex-wrap: wrap; } .assina > div { flex: 1 1 240px; }
  .assina .rot { font-size: 11.5px; color: #3a4a6a; } .sig { border-bottom: 1px solid #0f2340; font-size: 16px; padding: 4px 0; font-style: italic; }
  .carimbo { font-size: 12px; background: #f4f6fb; border-left: 3px solid #5A1A8A; padding: 6px 10px; margin: 10px 0; }
  .registro { font-family: 'Courier New', monospace; font-size: 10.5px; color: #4a5a7a; margin-top: 16px; word-break: break-all; }
  .anulado { background: #fdecec; color: #b02020; font-weight: 700; padding: 8px 12px; border-radius: 6px; margin-bottom: 10px; }
  .aviso { background: #fff7e0; color: #7a5200; padding: 8px 12px; border-radius: 6px; font-size: 13px; margin-bottom: 10px; }
  .pe { font-size: 11px; color: #6a7a9a; margin-top: 18px; }
  @media print { body { background: #fff; padding: 0; } .folha { box-shadow: none; padding: 0; } .so-tela { display: none !important; } }
`
