// lib/relatorio-fornecedores.ts — o relatório de fornecedores (Vendor / Payee
// Report) e o detalhe de cada linha dele e do 1099, puro.
//
// O relatório agrupa os lançamentos DO REGISTRO (approved/reviewed) do período
// por payee: as saídas por fornecedor, as entradas por cliente (money in) e as
// saídas sem payee à parte. A conta morava dentro da rota; saiu para cá
// quando cada linha passou a abrir o que a compõe (decisão do sócio, 12/2026:
// "todos os relatórios clicáveis"): o detalhe escolhe os lançamentos pela
// MESMA função que agrupou (`linhaDoLancamento`), e o agrupamento deles tem de
// dar o número da linha — a rota confere antes de mostrar.
//
// O 1099 segue a regra dele (lib/relatorio-1099.ts: `classificar1099`,
// `lancamentosDo1099`); aqui ficam o endereço do detalhe e o HTML, que são os
// mesmos para os dois relatórios. Em CENTAVOS, como o 1099. Testado em
// testes/relatorio-fornecedores.mts.

import { escaparHtml, barraDoRelatorio, META_RELATORIO } from './relatorio-barra.ts'
import { periodoDeAno, anoDe, rotuloDoPeriodo, type Periodo } from './periodo-relatorio.ts'
import { FORMULARIOS_1099, type Formulario1099, type LinhaDo1099, type Classe1099 } from './relatorio-1099.ts'

const centavos = (v: unknown) => Math.round(Number(v) * 100)
const dolares = (c: number) => Math.round(c) / 100

export interface LancamentoDoRelatorio {
  id?: string
  tx_date?: string
  payee: string | null
  category: string | null
  amount: number | string
  account_id?: string | null
  description?: string | null
}

// ── O agrupamento ────────────────────────────────────────────

/** A linha do relatório de fornecedores em que um lançamento cai. */
export type LinhaDoFornecedor =
  | { tipo: 'fornecedor'; payee: string }
  | { tipo: 'cliente'; payee: string }
  | { tipo: 'sem-payee' }

/**
 * Saída (e o zero) com payee → fornecedor; entrada com payee → cliente; saída
 * sem payee → à parte. Entrada sem payee não aparece no relatório. O payee
 * agrupa EXATO, como sempre agrupou: juntar grafias aqui mudaria o relatório
 * (o 1099 junta, por lei — lá a chave é `chaveDoNome`).
 */
export function linhaDoLancamento(t: { payee?: unknown; amount?: unknown }): LinhaDoFornecedor | null {
  const v = Number(t.amount)
  if (!Number.isFinite(v)) return null
  const payee = t.payee == null ? '' : String(t.payee)
  if (v > 0) return payee ? { tipo: 'cliente', payee } : null
  return payee ? { tipo: 'fornecedor', payee } : { tipo: 'sem-payee' }
}

const mesmaLinha = (a: LinhaDoFornecedor, b: LinhaDoFornecedor) =>
  a.tipo === b.tipo && (a.tipo === 'sem-payee' || a.payee === (b as { payee: string }).payee)

export interface Fornecedores {
  fornecedores: { payee: string; total: number; count: number; cats: string[] }[]
  clientes: { payee: string; total: number; count: number }[]
  semPayee: { total: number; count: number }
}

export function agruparFornecedores(lancamentos: LancamentoDoRelatorio[]): Fornecedores {
  const forn = new Map<string, { c: number; n: number; cats: Set<string> }>()
  const cli = new Map<string, { c: number; n: number }>()
  let semC = 0, semN = 0
  for (const t of lancamentos || []) {
    const l = linhaDoLancamento(t)
    if (!l) continue
    const c = Math.abs(centavos(t.amount))
    if (l.tipo === 'sem-payee') { semC += c; semN++; continue }
    if (l.tipo === 'cliente') {
      const x = cli.get(l.payee) || { c: 0, n: 0 }
      x.c += c; x.n++; cli.set(l.payee, x)
      continue
    }
    const x = forn.get(l.payee) || { c: 0, n: 0, cats: new Set<string>() }
    x.c += c; x.n++
    if (t.category) x.cats.add(t.category)
    forn.set(l.payee, x)
  }
  return {
    fornecedores: Array.from(forn.entries()).map(([payee, v]) => ({ payee, total: dolares(v.c), count: v.n, cats: Array.from(v.cats) }))
      .sort((a, b) => b.total - a.total),
    clientes: Array.from(cli.entries()).map(([payee, v]) => ({ payee, total: dolares(v.c), count: v.n }))
      .sort((a, b) => b.total - a.total),
    semPayee: { total: dolares(semC), count: semN },
  }
}

/** Os lançamentos de UMA linha, escolhidos pela mesma função que agrupou, e o agrupamento só deles. */
export function lancamentosDoFornecedor<T extends LancamentoDoRelatorio>(lancamentos: T[], alvo: LinhaDoFornecedor) {
  const escolhidos = (lancamentos || []).filter(t => { const l = linhaDoLancamento(t); return !!l && mesmaLinha(l, alvo) })
  return { lancamentos: escolhidos, agrupado: agruparFornecedores(escolhidos) }
}

/** O que o relatório mostra para a linha — null quando ela não aparece nele. */
export function valorDaLinhaDeFornecedor(a: Fornecedores, alvo: LinhaDoFornecedor): { total: number; count: number } | null {
  if (alvo.tipo === 'sem-payee') return a.semPayee.count > 0 ? { total: a.semPayee.total, count: a.semPayee.count } : null
  const lista = alvo.tipo === 'fornecedor' ? a.fornecedores : a.clientes
  const l = lista.find(x => x.payee === alvo.payee)
  return l ? { total: l.total, count: l.count } : null
}

// ── Os endereços ─────────────────────────────────────────────

export type RelatorioDeFornecedores = 'vendors' | '1099'
export type AlvoDoDetalhe =
  | { report: 'vendors'; linha: LinhaDoFornecedor }
  | { report: '1099'; linha: LinhaDo1099 }

/** O 1099 é por ANO-CALENDÁRIO (lei): o período livre vira o ano do fim dele. O relatório e o detalhe perguntam aqui. */
export function periodoDoRelatorio(report: RelatorioDeFornecedores, pedido: Periodo): Periodo {
  return report === '1099' ? periodoDeAno(anoDe(pedido.ate)) : pedido
}

const ROTA_DO_DETALHE = '/api/bookkeeping/vendors/detalhe'
const DATA = /^\d{4}-\d{2}-\d{2}$/
const TEXTO_MAX = 500

function base(o: { clientId: string; de: string; ate: string }, report: RelatorioDeFornecedores) {
  const p = new URLSearchParams({ clientId: o.clientId })
  if (DATA.test(o.de)) p.set('from', o.de)
  if (DATA.test(o.ate)) p.set('to', o.ate)
  p.set('report', report)
  return p
}

/** O detalhe de uma linha. O período é o PEDIDO (o 1099 converte no servidor), para a volta cair no mesmo relatório. */
export function hrefDoDetalheDeFornecedor(o: { clientId: string; de: string; ate: string }, alvo: AlvoDoDetalhe): string {
  const p = base(o, alvo.report)
  const l = alvo.linha
  p.set('linha', l.tipo)
  if (l.tipo === 'fornecedor' || l.tipo === 'cliente') p.set('payee', l.payee)
  if (l.tipo === 'prestador') { p.set('formulario', l.formulario); p.set('prestador', l.prestador) }
  return `${ROTA_DO_DETALHE}?${p.toString()}`
}

/** O relatório de onde o detalhe saiu (a volta sem histórico). */
export function hrefDoRelatorioDeFornecedores(o: { clientId: string; de: string; ate: string }, report: RelatorioDeFornecedores): string {
  return `/api/bookkeeping/vendors?${base(o, report).toString()}`
}

/** A linha pedida na URL do detalhe; null quando não faz sentido (400). */
export function pedidoDoDetalheDeFornecedor(get: (k: string) => string | null): AlvoDoDetalhe | null {
  const texto = (k: string) => { const v = get(k); return v != null && v.length > 0 && v.length <= TEXTO_MAX ? v : null }
  const report = get('report') === '1099' ? '1099' : get('report') === 'vendors' || get('report') == null ? 'vendors' : null
  const linha = get('linha')
  if (report === 'vendors') {
    if (linha === 'sem-payee') return { report, linha: { tipo: 'sem-payee' } }
    if (linha === 'fornecedor' || linha === 'cliente') { const payee = texto('payee'); return payee ? { report, linha: { tipo: linha, payee } } : null }
    return null
  }
  if (report === '1099') {
    if (linha === 'sem-prestador' || linha === 'cartao') return { report, linha: { tipo: linha } }
    if (linha === 'prestador') {
      const f = get('formulario'), prestador = texto('prestador')
      return f && (FORMULARIOS_1099 as readonly string[]).includes(f) && prestador
        ? { report, linha: { tipo: 'prestador', formulario: f as Formulario1099, prestador } } : null
    }
  }
  return null
}

// ── O HTML do detalhe ────────────────────────────────────────

const esc = escaparHtml
/** Dinheiro como o extrato: sinal de menos, separador de milhar. */
export function dinheiro(v: number): string {
  const abs = Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  return v < 0 ? `-$${abs}` : `$${abs}`
}
const dataUS = (d: unknown) => {
  const [y, m, day] = String(d ?? '').slice(0, 10).split('-')
  return y && m && day ? `${m}/${day}/${y}` : String(d ?? '')
}

/** A observação de um lançamento do 1099: por que ele entra (ou não) no total. */
export function notaDoLancamento1099(k: Classe1099): string {
  if (k.viaCartao) return 'Credit card — not on 1099-NEC/MISC (Form 1099-K)'
  if (k.valor > 0) return 'Refund — reduces the total'
  return k.viaPlataforma ? 'Via PayPal/Venmo/Cash App — included; confirm it was a personal transfer' : 'Paid from a bank account — included'
}

export interface DetalheParaHtml {
  cliente: string
  /** Ex.: "Vendor detail: ACME LLC". */
  titulo: string
  periodo: string
  /** Resumo em pares rótulo/valor (já formatados). */
  resumo: { rotulo: string; valor: string }[]
  lancamentos: (LancamentoDoRelatorio & { nota?: string })[]
  nomeDaConta: (id: string | null | undefined) => string
  /** A coluna de observação (o 1099 diz por que cada um entra). */
  comNota: boolean
  totalRotulo: string
  total: number
  avisos?: string[]
  voltarPara: string
  painelPara: string
  /** Rodapé do cliente no portal: "preliminar", não "documento interno". */
  doCliente: boolean
}

export function htmlDoDetalheDeFornecedor(d: DetalheParaHtml): string {
  const barra = barraDoRelatorio({ voltarPara: d.voltarPara, painelPara: d.painelPara })
  const linhas = d.lancamentos.map(t => `<tr>
      <td class="nw">${esc(dataUS(t.tx_date))}</td>
      <td>${esc(String(t.description ?? '').slice(0, 90))}</td>
      <td>${t.payee ? esc(t.payee) : '<span class="muted">—</span>'}</td>
      <td>${t.category ? esc(t.category) : '<span class="muted">—</span>'}</td>
      <td class="muted">${esc(d.nomeDaConta(t.account_id))}</td>
      ${d.comNota ? `<td class="muted">${esc(t.nota || '')}</td>` : ''}
      <td class="r">${esc(dinheiro(Number(t.amount)))}</td>
    </tr>`).join('')
  const colunas = d.comNota ? 7 : 6
  const rodape = d.doCliente ? 'Relatório preliminar — sujeito a revisão da nossa equipe' : 'Internal working document — verify before filing'
  return `<!doctype html><html><head><meta charset="utf-8">${META_RELATORIO}<title>${esc(d.titulo)} — ${esc(d.periodo)}</title>
  <style>
    body { font-family: Georgia, "Times New Roman", serif; max-width: 960px; margin: 34px auto; color: #000; padding: 0 20px; }
    .timbre { display:flex; align-items:center; gap:13px; border-bottom:2px solid #000; padding-bottom:11px; margin-bottom:14px; }
    .timbre img { height:42px; }
    .timbre .marca { font-size:18px; font-weight:700; letter-spacing:0.3px; }
    .timbre .contato { font-size:10px; line-height:1.45; }
    h1 { font-size: 18px; font-weight: 700; margin: 0 0 2px; text-align: center; }
    h2 { font-size: 14px; margin: 2px 0 18px; font-weight: normal; text-align: center; }
    table { width: 100%; border-collapse: collapse; font-size: 13px; }
    th { text-align: left; padding: 7px 8px; font-size: 11px; font-weight: 700; border-bottom: 1px solid #000; }
    td { padding: 5px 8px; border-bottom: 1px solid #e8e8e8; vertical-align: top; }
    .r { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .nw { white-space: nowrap; }
    .muted { font-size: 11.5px; color: #444; }
    .total td { border-top: 1px solid #000; border-bottom: 3px double #000; font-weight: 700; }
    .resumo { width: auto; margin: 0 auto 14px; }
    .resumo td { border: none; padding: 2px 14px; font-size: 13.5px; }
    .warn { border: 1px solid #000; padding: 9px 12px; font-size: 12px; margin: 14px 0; }
    .footer { margin-top: 30px; font-size: 11px; border-top: 1px solid #000; padding-top: 10px; text-align: center; line-height: 1.6; }
    /* No celular a tabela larga rola sozinha; a página não vai para o lado */
    .rolagem { overflow-x: auto; -webkit-overflow-scrolling: touch; }
    @media (max-width: 600px) { body { margin: 14px auto; padding: 0 10px; } }
    ${barra.css}
    @media print { body { margin: 14px auto; } .rolagem { overflow: visible; } }
  </style></head><body>
  ${barra.html}
  <div class="timbre">
    <img src="https://peaceontax-portal.vercel.app/logo.png" alt="Peace on Tax Corp" />
    <div>
      <div class="marca">Peace on Tax Corp</div>
      <div class="contato">75 Pleasant St Suite 119, Malden, MA 02148<br>(833) 732-2327 &middot; info@peaceontax.com &middot; peaceontax.com</div>
    </div>
  </div>
  <h1>${esc(d.cliente)}</h1>
  <h2>${esc(d.titulo)} — ${esc(d.periodo)} <span class="muted">(register only: approved entries)</span></h2>
  ${d.resumo.length ? `<table class="resumo">${d.resumo.map(r => `<tr><td>${esc(r.rotulo)}</td><td class="r"><b>${esc(r.valor)}</b></td></tr>`).join('')}</table>` : ''}
  ${(d.avisos || []).map(a => `<div class="warn">${esc(a)}</div>`).join('')}
  <div class="rolagem"><table>
    <tr><th>Date</th><th>Description</th><th>Payee</th><th>Account</th><th>Bank account</th>${d.comNota ? '<th>Note</th>' : ''}<th class="r">Amount</th></tr>
    ${linhas || `<tr><td colspan="${colunas}" class="muted">No entries.</td></tr>`}
    <tr class="total"><td colspan="${colunas - 1}">${esc(d.totalRotulo)}</td><td class="r">${esc(dinheiro(d.total))}</td></tr>
  </table></div>
  <div class="footer">Peace on Tax Corp · 75 Pleasant St Suite 119, Malden, MA 02148 · (833) 732-2327<br>Prepared by Peace on Tax Corp · ${esc(rodape)}</div>
  </body></html>`
}

/** O título da página do detalhe, pela linha. */
export function tituloDoDetalhe(alvo: AlvoDoDetalhe): string {
  const l = alvo.linha
  if (l.tipo === 'fornecedor') return `Vendor detail: ${l.payee}`
  if (l.tipo === 'cliente') return `Customer detail: ${l.payee}`
  if (l.tipo === 'sem-payee') return 'Payments without a payee'
  if (l.tipo === 'prestador') return `1099-${l.formulario} detail: ${l.prestador}`
  if (l.tipo === 'sem-prestador') return '1099 accounts: payments without a payee'
  return '1099 accounts: paid by credit card'
}

/** O período do 1099 é o ANO-CALENDÁRIO (lei), seja qual for o período escolhido na tela. */
export const periodoDo1099 = (ano: number) => `calendar year ${ano}`

export { rotuloDoPeriodo }
