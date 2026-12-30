// lib/w9-impresso.ts — o FORMULÁRIO W-9 desenhado no modelo do IRS.
//
// Uma folha só (`folhaDoW9`) para os dois papéis: o formulário que se acabou
// de preencher (a tela manda imprimir — é este o papel que o prestador confere
// e assina) e a cópia do W-9 GUARDADO (o número mascarado, ou inteiro quando
// sócio ou gerente o pede com a própria senha e o motivo; a rota grava a
// trilha antes). Saírem iguais é o ponto: o papel assinado hoje e a cópia
// guardada são o mesmo formulário.
//
// O IRS aceita formulário SUBSTITUTO "substantially similar" ao oficial, com
// a certificação nas mesmas palavras (Instructions for the Requester of Form
// W-9). O desenho segue o Form W-9 Rev. March 2024: cabeçalho, linhas 1 a 7,
// o quadro do solicitante, as Partes I e II e a assinatura — e a linha da
// assinatura sai EM BRANCO quando o prestador ainda não assinou: o pagador
// preenche, quem certifica é o prestador.
//
// Puro (sem banco): o teste desenha e confere. Todo texto digitado passa por
// `esc` — o nome e o endereço vêm de quem preencheu. O CSS não leva `<`, `>`
// nem `&` (o mesmo cuidado do <style> das telas).

import {
  ROTULOS_W9, ROTULO_DA_CLASSIFICACAO, CLASSIFICACOES, CERTIFICACAO_W9, INSTRUCOES_DA_CERTIFICACAO,
  DEFINICAO_DE_PESSOA_DOS_EUA, REVISAO_DO_W9, dataDoW9, carimboDaAssinatura, cabe3b, assinadoPeloPrestador,
  type TipoDeTin,
} from './w9.ts'
import { shaDoDocumentoW9 } from './w9-prova.ts'
import { escaparHtml as esc } from './relatorio-barra.ts'

// ── O que vai na folha ─────────────────────────────────────────────────────

export interface CamposDaFolhaW9 {
  nome: string
  nomeEmpresa: string
  classificacao: string
  llcTipo: string
  outraClassificacao: string
  sociosEstrangeiros: boolean
  codigoIsencao: string
  codigoFatca: string
  endereco: string
  cidadeEstadoCep: string
  numerosConta: string
  tinTipo: TipoDeTin | ''
  /** Uma posição por caixa (9): o dígito, '•' (mascarado) ou '' (em branco). */
  caixasDoTin: string[]
  retencaoBackup: boolean
}

export type AssinaturaDaFolha =
  | { tipo: 'em_branco' }
  | { tipo: 'papel'; data: string }
  | { tipo: 'eletronica'; nome: string; data: string; carimbo: string }

export interface FolhaDoW9 {
  campos: CamposDaFolhaW9
  /** O quadro "Requester's name and address": uma linha por item. */
  solicitante: string[]
  assinatura: AssinaturaDaFolha
}

const TAMANHO = 200
const textoDaFolha = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, TAMANHO)

/**
 * O que a pessoa digitou, do jeito que está — para imprimir não se exige o
 * formulário completo (dá para imprimir quase em branco e o prestador
 * completar à mão). O que não for das listas fechadas some, em vez de sair
 * inventado.
 */
export function camposDoFormulario(v: any): CamposDaFolhaW9 {
  const e = v || {}
  const classificacao = (CLASSIFICACOES as readonly string[]).includes(e.classificacao) ? String(e.classificacao) : ''
  const llc = String(e.llcTipo ?? '').trim().toUpperCase()
  const tinTipo: TipoDeTin | '' = e.tinTipo === 'ssn' || e.tinTipo === 'ein' ? e.tinTipo : ''
  const digitos = String(e.tin ?? '').replace(/\D/g, '').slice(0, 9).split('')
  return {
    nome: textoDaFolha(e.nome),
    nomeEmpresa: textoDaFolha(e.nomeEmpresa),
    classificacao,
    llcTipo: classificacao === 'llc' && ['C', 'S', 'P'].includes(llc) ? llc : '',
    outraClassificacao: classificacao === 'outra' ? textoDaFolha(e.outraClassificacao) : '',
    sociosEstrangeiros: e.sociosEstrangeiros === true && cabe3b(classificacao, llc),
    codigoIsencao: textoDaFolha(e.codigoIsencao).slice(0, 2),
    codigoFatca: textoDaFolha(e.codigoFatca).slice(0, 1).toUpperCase(),
    endereco: textoDaFolha(e.endereco),
    cidadeEstadoCep: textoDaFolha(e.cidadeEstadoCep),
    numerosConta: textoDaFolha(e.numerosConta),
    tinTipo,
    caixasDoTin: tinTipo ? Array.from({ length: 9 }, (_, i) => digitos[i] || '') : Array(9).fill(''),
    retencaoBackup: e.retencaoBackup === true,
  }
}

/**
 * O W-9 GUARDADO na folha: o número mascarado (os 4 últimos dígitos), ou o
 * inteiro quando a rota o revelou (com a trilha gravada antes).
 */
export function camposDaLinha(l: Record<string, any>, tinInteiro?: string | null): CamposDaFolhaW9 {
  const tinTipo: TipoDeTin | '' = l.tin_tipo === 'ssn' || l.tin_tipo === 'ein' ? l.tin_tipo : ''
  const inteiro = String(tinInteiro || '').replace(/\D/g, '')
  const final4 = String(l.tin_final || '').replace(/\D/g, '').slice(-4).padStart(4, '•')
  const caixas = inteiro.length === 9 ? inteiro.split('') : ['•', '•', '•', '•', '•', ...final4.split('')]
  return {
    nome: String(l.nome || ''),
    nomeEmpresa: String(l.nome_empresa || ''),
    classificacao: String(l.classificacao || ''),
    llcTipo: String(l.llc_tipo || ''),
    outraClassificacao: String(l.outra_classificacao || ''),
    sociosEstrangeiros: l.socios_estrangeiros === true,
    codigoIsencao: String(l.codigo_isencao || ''),
    codigoFatca: String(l.codigo_fatca || ''),
    endereco: String(l.endereco || ''),
    cidadeEstadoCep: String(l.cidade_estado_cep || ''),
    numerosConta: String(l.numeros_conta || ''),
    tinTipo,
    caixasDoTin: tinTipo ? caixas : Array(9).fill(''),
    retencaoBackup: l.retencao_backup === true,
  }
}

/** A assinatura do W-9 guardado: a eletrônica do link antigo, o papel que voltou assinado, ou a linha em branco. */
export function assinaturaDaLinha(l: Record<string, any>): AssinaturaDaFolha {
  if (l.origem === 'link') {
    return { tipo: 'eletronica', nome: String(l.assinatura || ''), data: dataDoW9(l as any),
      carimbo: carimboDaAssinatura({ assinatura: String(l.assinatura || ''), assinadoEm: l.assinado_em, ip: l.ip }) }
  }
  if (assinadoPeloPrestador(l)) return { tipo: 'papel', data: dataDoW9(l as any) }
  return { tipo: 'em_branco' }
}

/** O quadro do solicitante: o nome da empresa e o endereço do cadastro, sem linha vazia. */
export function linhasDoSolicitante(c: Record<string, any> | null | undefined): string[] {
  if (!c) return []
  const nome = String(c.business_name || c.name || '').trim()
  const rua = [c.address_line1, c.address_line2].map(x => String(x || '').trim()).filter(Boolean).join(', ')
  const estadoCep = [c.state, c.zip].map(x => String(x || '').trim()).filter(Boolean).join(' ')
  const cidade = [String(c.city || '').trim(), estadoCep].filter(Boolean).join(', ')
  return [nome, rua, cidade].filter(Boolean)
}

// ── A folha ────────────────────────────────────────────────────────────────

const caixa = (marcada: boolean) => `<span class="w9f-cx">${marcada ? 'X' : ''}</span>`
const valor = (v: string) => `<div class="w9f-val">${esc(v)}</div>`

/** As caixas do número: SSN 3-2-4, EIN 2-7. Só as do tipo escolhido levam os dígitos. */
function caixasDoNumero(f: CamposDaFolhaW9, tipo: TipoDeTin): string {
  const grupos = tipo === 'ssn' ? [3, 2, 4] : [2, 7]
  const meus = f.tinTipo === tipo ? f.caixasDoTin : Array(9).fill('')
  let i = 0
  return grupos.map(n => {
    const html = Array.from({ length: n }, () => `<span class="w9f-dg">${esc(meus[i++] || '')}</span>`).join('')
    return `<span class="w9f-grupo">${html}</span>`
  }).join('<span class="w9f-hifen">–</span>')
}

export function folhaDoW9(p: FolhaDoW9): string {
  const f = p.campos
  const R = ROTULOS_W9
  const op = (c: string, rotulo: string) => `<span class="w9f-op">${caixa(f.classificacao === c)}${esc(rotulo)}</span>`
  const linhaDeCima = ['individual', 'c_corp', 's_corp', 'partnership', 'trust_estate']
    .map(c => op(c, ROTULO_DA_CLASSIFICACAO[c as keyof typeof ROTULO_DA_CLASSIFICACAO])).join('')
  const certificacao = CERTIFICACAO_W9.split('\n').map(t =>
    `<p class="w9f-item">${t.startsWith('2.') && f.retencaoBackup ? `<s>${esc(t)}</s>` : esc(t)}</p>`).join('')
  const a = p.assinatura
  const assinatura = a.tipo === 'eletronica' ? `/s/ ${esc(a.nome)}` : a.tipo === 'papel' ? '(signed on the paper original)' : ''
  const data = a.tipo === 'em_branco' ? '' : esc(a.data)
  return `<div class="w9f">
  <div class="w9f-topo">
    <div class="w9f-form"><div class="w9f-nome">Form <b>W-9</b></div><div class="w9f-rev">${esc(R.revisao)}</div><div class="w9f-dep">${esc(R.departamento)}</div></div>
    <div class="w9f-titulo"><div class="w9f-t1">${esc(R.titulo)}</div><div class="w9f-t2">${esc(R.instrucoes)}</div></div>
    <div class="w9f-entregue">${esc(R.entregue)}</div>
  </div>
  <div class="w9f-linha"><div class="w9f-rot">${esc(R.linha1)}</div>${valor(f.nome)}</div>
  <div class="w9f-linha"><div class="w9f-rot">${esc(R.linha2)}</div>${valor(f.nomeEmpresa)}</div>
  <div class="w9f-duas">
    <div class="w9f-linha w9f-coluna">
      <div class="w9f-rot">${esc(R.linha3a)}</div>
      <div class="w9f-ops">${linhaDeCima}</div>
      <div class="w9f-ops">${op('llc', R.llc)}<span class="w9f-cod">${esc(f.llcTipo)}</span></div>
      <div class="w9f-nota">${esc(R.notaLlc)}</div>
      <div class="w9f-ops">${op('outra', R.outra)}<span class="w9f-cod w9f-cod-longo">${esc(f.outraClassificacao)}</span></div>
      <div class="w9f-3b"><span class="w9f-rot">${esc(R.linha3b)}</span> ${caixa(f.sociosEstrangeiros)}</div>
    </div>
    <div class="w9f-linha w9f-lado">
      <div class="w9f-rot">${esc(R.linha4)}</div>
      <div class="w9f-isencao">${esc(R.isencao)} <span class="w9f-cod">${esc(f.codigoIsencao)}</span></div>
      <div class="w9f-isencao">${esc(R.fatca)} <span class="w9f-cod">${esc(f.codigoFatca)}</span></div>
      <div class="w9f-nota">${esc(R.fatcaNota)}</div>
    </div>
  </div>
  <div class="w9f-duas">
    <div class="w9f-coluna">
      <div class="w9f-linha"><div class="w9f-rot">${esc(R.linha5)}</div>${valor(f.endereco)}</div>
      <div class="w9f-linha w9f-sem-borda"><div class="w9f-rot">${esc(R.linha6)}</div>${valor(f.cidadeEstadoCep)}</div>
    </div>
    <div class="w9f-linha w9f-lado w9f-sem-borda"><div class="w9f-rot">${esc(R.solicitante)}</div>${p.solicitante.map(l => valor(l)).join('')}</div>
  </div>
  <div class="w9f-linha"><div class="w9f-rot">${esc(R.linha7)}</div>${valor(f.numerosConta)}</div>
  <div class="w9f-parte"><span class="w9f-pn">${esc(R.parte1)}</span><span class="w9f-pt">${esc(R.parte1Titulo)}</span></div>
  <div class="w9f-duas w9f-p1">
    <div class="w9f-coluna w9f-texto"><p>${esc(R.parte1Texto)}</p><p>${esc(R.parte1Nota)}</p></div>
    <div class="w9f-lado w9f-tins">
      <div class="w9f-rot">${esc(R.ssn)}</div><div class="w9f-caixas">${caixasDoNumero(f, 'ssn')}</div>
      <div class="w9f-ou">${esc(R.ou)}</div>
      <div class="w9f-rot">${esc(R.ein)}</div><div class="w9f-caixas">${caixasDoNumero(f, 'ein')}</div>
    </div>
  </div>
  <div class="w9f-parte"><span class="w9f-pn">${esc(R.parte2)}</span><span class="w9f-pt">${esc(R.parte2Titulo)}</span></div>
  <div class="w9f-cert">${certificacao}<p class="w9f-instr">${esc(INSTRUCOES_DA_CERTIFICACAO)}</p></div>
  <div class="w9f-assina">
    <div class="w9f-sh">${esc(R.assineAqui)}</div>
    <div class="w9f-sig"><span class="w9f-rot">${esc(R.assinatura)}</span><span class="w9f-lin">${assinatura}</span></div>
    <div class="w9f-dt"><span class="w9f-rot">${esc(R.data)}</span><span class="w9f-lin">${data}</span></div>
  </div>
  ${a.tipo === 'eletronica' ? `<p class="w9f-carimbo">${esc(a.carimbo)}</p>` : ''}
  <p class="w9f-def">${esc(DEFINICAO_DE_PESSOA_DOS_EUA)}</p>
  <div class="w9f-rodape"><span>${esc(R.substituto)}</span><span>Form <b>W-9</b> (${esc(REVISAO_DO_W9)})</span></div>
</div>`
}

/** A folha, no tamanho carta. Sem `<`, `>` nem `&` (o teste confere). */
export const CSS_DA_FOLHA_W9 = `
  .w9f { font-family: Arial, Helvetica, sans-serif; color: #000; background: #fff; max-width: 8in; margin: 0 auto; font-size: 10.5px; line-height: 1.3; border-top: 2px solid #000; border-bottom: 2px solid #000; }
  .w9f p { margin: 0 0 4px; }
  .w9f-topo { display: grid; grid-template-columns: 1.35in 1fr 1.35in; border-bottom: 2px solid #000; }
  .w9f-form { border-right: 1px solid #000; padding: 4px 6px; }
  .w9f-nome { font-size: 12px; } .w9f-nome b { font-size: 26px; letter-spacing: -0.5px; }
  .w9f-rev { font-size: 9.5px; } .w9f-dep { font-size: 8.5px; margin-top: 4px; }
  .w9f-titulo { text-align: center; padding: 6px 8px; }
  .w9f-t1 { font-size: 17px; font-weight: 700; line-height: 1.2; } .w9f-t2 { font-size: 9.5px; margin-top: 4px; font-weight: 700; }
  .w9f-entregue { border-left: 1px solid #000; padding: 6px; font-size: 10px; font-weight: 700; display: flex; align-items: center; }
  .w9f-linha { border-bottom: 1px solid #000; padding: 2px 6px 3px; }
  .w9f-sem-borda { border-bottom: none; }
  .w9f-rot { font-size: 9px; line-height: 1.25; }
  .w9f-val { font-family: 'Courier New', Courier, monospace; font-size: 13px; min-height: 16px; padding-top: 1px; word-break: break-word; }
  .w9f-duas { display: grid; grid-template-columns: 1fr 2.35in; border-bottom: 1px solid #000; }
  .w9f-duas .w9f-coluna { border-right: 1px solid #000; }
  .w9f-duas .w9f-linha.w9f-coluna, .w9f-duas .w9f-linha.w9f-lado { border-bottom: none; }
  .w9f-ops { display: flex; flex-wrap: wrap; gap: 2px 12px; margin: 3px 0; align-items: center; }
  .w9f-op { font-size: 9.5px; white-space: nowrap; }
  .w9f-cx { display: inline-block; width: 10px; height: 10px; border: 1px solid #000; font-size: 9px; line-height: 10px; text-align: center; vertical-align: -2px; margin-right: 4px; font-weight: 700; }
  .w9f-cod { display: inline-block; min-width: 28px; border-bottom: 1px solid #000; font-family: 'Courier New', Courier, monospace; font-size: 12px; text-align: center; padding: 0 3px; }
  .w9f-cod-longo { min-width: 1.8in; text-align: left; }
  .w9f-nota { font-size: 8.5px; margin: 2px 0; }
  .w9f-3b { margin-top: 3px; } .w9f-3b .w9f-rot { display: inline; }
  .w9f-isencao { font-size: 9px; margin: 5px 0; }
  .w9f-parte { border-bottom: 1px solid #000; display: flex; align-items: center; gap: 10px; }
  .w9f-pn { background: #000; color: #fff; font-weight: 700; font-size: 11px; padding: 2px 10px; }
  .w9f-pt { font-weight: 700; font-size: 11px; }
  .w9f-p1 .w9f-texto { padding: 4px 6px; font-size: 9.5px; }
  .w9f-tins { padding: 4px 6px; }
  .w9f-caixas { margin: 2px 0 4px; white-space: nowrap; }
  .w9f-grupo { display: inline-block; }
  .w9f-dg { display: inline-block; width: 16px; height: 19px; border: 1px solid #000; border-right: none; text-align: center; font-family: 'Courier New', Courier, monospace; font-size: 13px; line-height: 19px; vertical-align: middle; }
  .w9f-grupo .w9f-dg:last-child { border-right: 1px solid #000; }
  .w9f-hifen { display: inline-block; width: 10px; text-align: center; vertical-align: middle; }
  .w9f-ou { font-weight: 700; font-size: 10px; margin: 2px 0; }
  .w9f-cert { padding: 4px 6px; border-bottom: 1px solid #000; }
  .w9f-item { font-size: 9.5px; } .w9f-instr { font-size: 9px; margin-top: 4px; }
  .w9f-assina { display: grid; grid-template-columns: 0.75in 1fr 1.9in; align-items: end; border-bottom: 1px solid #000; min-height: 38px; }
  .w9f-sh { font-weight: 700; font-size: 13px; padding: 4px 6px; border-right: 1px solid #000; align-self: stretch; display: flex; align-items: center; }
  .w9f-sig, .w9f-dt { padding: 4px 6px; display: flex; gap: 6px; align-items: flex-end; }
  .w9f-lin { flex: 1; border-bottom: 1px solid #000; min-height: 18px; font-family: 'Courier New', Courier, monospace; font-size: 12px; font-style: italic; }
  .w9f-carimbo { font-size: 9px; padding: 4px 6px; border-bottom: 1px solid #000; }
  .w9f-def { font-size: 8.5px; padding: 4px 6px; }
  .w9f-rodape { display: flex; justify-content: space-between; gap: 10px; font-size: 8.5px; padding: 3px 6px; border-top: 1px solid #000; }
  .w9f-rodape b { font-size: 11px; }
  @media screen and (max-width: 640px) {
    .w9f-topo, .w9f-duas, .w9f-assina { grid-template-columns: 1fr; }
    .w9f-form, .w9f-entregue, .w9f-sh, .w9f-duas .w9f-coluna { border: none; }
    .w9f-op { white-space: normal; }
  }
`

/** A página do impresso: o fundo, o papel e o que só aparece na tela. */
export const CSS_DO_W9 = `
  body { font-family: Arial, Helvetica, sans-serif; color: #0f2340; background: #f4f6fb; margin: 0; padding: 16px; }
  .folha { max-width: 8.4in; margin: 0 auto; background: #fff; padding: 0.3in; border-radius: 6px; box-shadow: 0 2px 10px rgba(15,35,64,.08); box-sizing: border-box; }
  .registro { font-family: 'Courier New', monospace; font-size: 9.5px; color: #3a4a6a; margin-top: 10px; word-break: break-all; }
  .anulado { background: #fdecec; color: #b02020; font-weight: 700; padding: 8px 12px; border-radius: 6px; margin-bottom: 10px; }
  .aviso { background: #fff7e0; color: #7a5200; padding: 8px 12px; border-radius: 6px; font-size: 13px; margin-bottom: 10px; }
  @page { size: letter; margin: 0.35in; }
  @media print { body { background: #fff; padding: 0; } .folha { box-shadow: none; padding: 0; max-width: none; } .so-tela { display: none !important; } }
  @media screen and (max-width: 640px) { body { padding: 8px; } .folha { padding: 10px; } }
  /* A barra do relatório é fixa no canto de cima: sem esta folga ela cobria o
     fim do aviso da tela (quem imprimiu, quando) no computador. No celular a
     folga é a da própria barra; na impressão, nenhuma. */
  @media screen and (min-width: 641px) { body { padding-top: 76px; } }
  ${CSS_DA_FOLHA_W9}
`

// ── As duas páginas ────────────────────────────────────────────────────────

/** O formulário que se acabou de preencher: a folha, com a nota (só na tela) de entregar ao prestador. */
export function htmlDoFormularioPreenchido(p: { folha: FolhaDoW9; nota: string }): string {
  return `<div class="so-tela aviso">${esc(p.nota)}</div>${folhaDoW9(p.folha)}`
}

export interface ParaImprimirW9 {
  linha: Record<string, any>
  solicitante: string[]
  /** O número inteiro, formatado — só quando revelado (com a trilha já gravada). */
  tinInteiro?: string | null
  /** Para quem revelou, na tela (não sai no papel). */
  revelado?: { por: string; motivo: string; em: string } | null
  /** Recado pronto, na língua de quem imprime, só na tela — o do DONO, que imprime o W-9 dele completo. */
  notaDaTela?: string | null
}

const QUEM_DIGITOU: Record<string, string> = {
  equipe: 'entered by Peace on Tax Corp staff',
  cliente: 'entered by the requester in the Peace on Tax portal',
  link: 'submitted and signed electronically by the payee',
}

/**
 * A cópia do W-9 GUARDADO: a mesma folha, o aviso de anulado (sai no papel) e
 * o registro — quem digitou, quando, a versão do texto e o sha256 do
 * documento, RECALCULADO aqui ("confere" quer dizer que nada na linha mudou
 * desde que foi gravada).
 */
export function htmlDoW9(p: ParaImprimirW9): string {
  const l = p.linha
  const confere = shaDoDocumentoW9(l) === String(l.documento_sha256 || '')
  const revelado = p.revelado
    ? `<div class="so-tela aviso">Número inteiro mostrado a ${esc(p.revelado.por)} em ${esc(p.revelado.em)} — motivo: ${esc(p.revelado.motivo)}. Registrado na trilha do W-9.</div>`
    : p.notaDaTela ? `<div class="so-tela aviso">${esc(p.notaDaTela)}</div>` : ''
  const anulado = l.anulado_em
    ? `<div class="anulado">ANNULLED on ${esc(dataDoW9({ criado_em: l.anulado_em }))} — ${esc(l.motivo_anulacao || '')}. This W-9 is not used for the 1099.</div>`
    : ''
  const folha = folhaDoW9({ campos: camposDaLinha(l, p.tinInteiro), solicitante: p.solicitante, assinatura: assinaturaDaLinha(l) })
  const assinado = assinadoPeloPrestador(l) ? '' : ' Not signed by the payee: the payee certifies Part II by signing.'
  return `${revelado}${anulado}${folha}
  <div class="registro">
    <div>Record: ${esc(QUEM_DIGITOU[String(l.origem)] || String(l.origem || ''))} on ${esc(dataDoW9({ criado_em: l.criado_em }))}.${esc(assinado)}</div>
    <div>Record ${esc(l.id || '')} · text ${esc(l.texto_versao || '')} · text SHA-256 ${esc(l.texto_sha256 || '')}</div>
    <div>Document SHA-256 ${esc(l.documento_sha256 || '')} — ${confere ? '✓ verified: the record is unchanged since it was saved' : '✗ DOES NOT MATCH: the record changed after it was saved'}</div>
  </div>`
}
