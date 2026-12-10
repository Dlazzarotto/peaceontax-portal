// lib/relatorios-financeiro.ts — relatórios do faturamento, exclusivos do sócio.
//
// Aqui ficam só as CONTAS (agregações), o DETALHE de cada linha e o HTML
// impresso. A rota /api/billing/reports e a do detalhe
// (/api/billing/reports/detalhe) leem os dados por
// lib/relatorios-financeiro-servidor.ts e conferem a permissão (verRelatorios,
// que só o owner tem — lib/billing-perms.ts). Funções puras, com imports
// relativos: o runner de testes as carrega sem banco (testes/relatorios-financeiro.mts).
//
// CADA LINHA ABRE O QUE A COMPÕE (decisão do sócio, 12/2026: "todos os
// relatórios clicáveis"). O detalhe de uma linha é a MESMA agregação aplicada
// ao subconjunto daquela linha — `agregarServicos` dos itens daquele serviço,
// `agregarFaturamento` das faturas e dos recebimentos daquele mês —, então a
// soma do detalhe é o número da linha por construção, e a rota ainda confere.
// A chave de cada agrupamento é UMA função exportada (`chaveDoServico`,
// `mesDoRecebimento`…): o detalhe filtra pela mesma que agrupou.
//
// Formato dos relatórios (especificação 4.2): preto e branco, timbre com a
// logo, subtotais em negrito, total em linha dupla, sinal de menos (nunca
// parênteses), Georgia/Times. Datas MM/DD/YYYY, moeda em dólar.

import { barraDoRelatorio, escaparHtml, META_RELATORIO } from './relatorio-barra.ts'
import { money, fmtUS } from './format.ts'
import { round2 } from './plans.ts'
import { FIRM } from './firma.ts'
import { valorMensalEquivalente } from './contrato-unico.ts'
import { dataDaFirma } from './dia-da-firma.ts'

export type Periodo = { from: string; to: string }   // YYYY-MM-DD, inclusivo

export const RELATORIOS = [
  { id: 'faturamento',  titulo: 'Faturamento por mês',        desc: 'Emitido, recebido e em aberto, mês a mês' },
  { id: 'recebimentos', titulo: 'Recebimentos',               desc: 'Por forma de pagamento e por cliente' },
  { id: 'aberto',       titulo: 'Contas a receber',           desc: 'Saldo em aberto por cliente e por atraso (aging)' },
  { id: 'recorrente',   titulo: 'Contratos e parcelamentos',  desc: 'Receita recorrente mensal e parcelas a receber' },
  { id: 'servicos',     titulo: 'Faturamento por serviço',    desc: 'O que foi faturado, por item do catálogo' },
  { id: 'estornos',     titulo: 'Estornos e cancelamentos',   desc: 'Pagamentos estornados e faturas canceladas' },
] as const
export type RelatorioId = typeof RELATORIOS[number]['id']
export const ehRelatorio = (v: unknown): v is RelatorioId => RELATORIOS.some(r => r.id === v)

export { round2 } from './plans.ts'
export { money, fmtUS } from './format.ts'
const MESES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
export const rotuloMes = (ym: string) => `${MESES[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`
export const nomeCliente = (c: any) => c?.business_name || c?.name || '—'

export const FORMA: Record<string, string> = {
  card: 'Cartão', ach: 'Débito em conta (ACH)', external: 'Financiado', cash: 'Dinheiro',
  zelle: 'Zelle', venmo: 'Venmo', check: 'Cheque', wire: 'Wire',
}

// ── As chaves de cada agrupamento: o relatório agrupa e o detalhe filtra por elas ──

/** O mês da fatura: o da EMISSÃO (uma data, sem fuso). */
export const mesDaFatura = (f: { issue_date?: unknown }) => String(f.issue_date ?? '').slice(0, 7)
/**
 * O dia do recebimento: o do ESCRITÓRIO. `received_at` é um instante em UTC, e
 * cortar o texto dele punha o pagamento das 20h do dia 31 em Malden no mês
 * seguinte — a janela da consulta já era do escritório; o agrupamento, não.
 */
export function diaDoRecebimento(p: { received_at?: unknown }): string {
  const bruto = String(p.received_at ?? '')
  // Data sem hora JÁ é o dia: `new Date('2026-03-15')` é meia-noite em UTC, que
  // em Malden ainda é o dia 14 — a data andaria para trás.
  if (/^\d{4}-\d{2}-\d{2}$/.test(bruto)) return bruto
  const t = new Date(bruto)
  return Number.isNaN(t.getTime()) ? bruto.slice(0, 10) : dataDaFirma(t)
}
export const mesDoRecebimento = (p: { received_at?: unknown }) => diaDoRecebimento(p).slice(0, 7)
/** A forma de pagamento como sai no relatório (o financiado leva o nome de quem financiou). */
export const rotuloForma = (p: any) => p.method === 'external' ? `Financiado (${p.financier || 'terceiro'})` : (FORMA[p.method] || p.method)
/** O serviço do item: o nome ATUAL no catálogo; item digitado livremente, a descrição da fatura. */
export const chaveDoServico = (it: any) => it.pricing_items?.label || it.description || '(sem descrição)'
/** O saldo em aberto de uma fatura. */
export const saldoDaFatura = (f: any) => round2(Number(f.total) - Number(f.paid_total || 0))

// ── Agregações ───────────────────────────────────────────────

/** Faturamento por mês de emissão + recebimentos por mês de entrada (no dia do escritório). */
export function agregarFaturamento(faturas: any[], pagamentos: any[]) {
  const meses: Record<string, { qtd: number; emitido: number; recebidoDessas: number; aberto: number; recebidoNoMes: number }> = {}
  const m = (ym: string) => (meses[ym] = meses[ym] || { qtd: 0, emitido: 0, recebidoDessas: 0, aberto: 0, recebidoNoMes: 0 })
  for (const f of faturas) {
    const x = m(mesDaFatura(f))
    x.qtd++; x.emitido = round2(x.emitido + Number(f.total))
    x.recebidoDessas = round2(x.recebidoDessas + Number(f.paid_total || 0))
    x.aberto = round2(x.aberto + Math.max(0, Number(f.total) - Number(f.paid_total || 0)))
  }
  for (const p of pagamentos) {
    const x = m(mesDoRecebimento(p))
    x.recebidoNoMes = round2(x.recebidoNoMes + Number(p.amount))
  }
  const linhas = Object.entries(meses).sort(([a], [b]) => a.localeCompare(b)).map(([ym, v]) => ({ mes: ym, ...v }))
  const total = linhas.reduce((t, l) => ({
    qtd: t.qtd + l.qtd, emitido: round2(t.emitido + l.emitido), recebidoDessas: round2(t.recebidoDessas + l.recebidoDessas),
    aberto: round2(t.aberto + l.aberto), recebidoNoMes: round2(t.recebidoNoMes + l.recebidoNoMes),
  }), { qtd: 0, emitido: 0, recebidoDessas: 0, aberto: 0, recebidoNoMes: 0 })
  return { linhas, total }
}

/** Recebimentos por forma e por cliente. */
export function agregarRecebimentos(pagamentos: any[]) {
  const porForma: Record<string, { qtd: number; total: number }> = {}
  const porCliente: Record<string, { qtd: number; total: number }> = {}
  for (const p of pagamentos) {
    const f = rotuloForma(p)
    porForma[f] = porForma[f] || { qtd: 0, total: 0 }
    porForma[f].qtd++; porForma[f].total = round2(porForma[f].total + Number(p.amount))
    const c = nomeCliente(p.clients)
    porCliente[c] = porCliente[c] || { qtd: 0, total: 0 }
    porCliente[c].qtd++; porCliente[c].total = round2(porCliente[c].total + Number(p.amount))
  }
  const total = round2(pagamentos.reduce((s, p) => s + Number(p.amount), 0))
  const ordenar = (o: Record<string, { qtd: number; total: number }>) =>
    Object.entries(o).map(([k, v]) => ({ nome: k, ...v })).sort((a, b) => b.total - a.total)
  return { porForma: ordenar(porForma), porCliente: ordenar(porCliente), total, qtd: pagamentos.length }
}

/** Contas a receber com aging pelo vencimento, na data de referência. */
export const FAIXAS = ['A vencer', '1–30 dias', '31–60 dias', '61–90 dias', '> 90 dias'] as const
export function faixaAtraso(dueDate: string | null, hoje: string): number {
  if (!dueDate) return 0
  const dias = Math.floor((Date.UTC(+hoje.slice(0, 4), +hoje.slice(5, 7) - 1, +hoje.slice(8, 10))
    - Date.UTC(+dueDate.slice(0, 4), +dueDate.slice(5, 7) - 1, +dueDate.slice(8, 10))) / 86400000)
  if (dias <= 0) return 0
  if (dias <= 30) return 1
  if (dias <= 60) return 2
  if (dias <= 90) return 3
  return 4
}
export function agregarAberto(faturas: any[], hoje: string) {
  const porCliente: Record<string, { faixas: number[]; total: number; faturas: number }> = {}
  const totalFaixas = [0, 0, 0, 0, 0]
  for (const f of faturas) {
    const saldo = saldoDaFatura(f)
    if (saldo <= 0) continue
    const c = nomeCliente(f.clients)
    porCliente[c] = porCliente[c] || { faixas: [0, 0, 0, 0, 0], total: 0, faturas: 0 }
    const i = faixaAtraso(f.due_date, hoje)
    porCliente[c].faixas[i] = round2(porCliente[c].faixas[i] + saldo)
    porCliente[c].total = round2(porCliente[c].total + saldo)
    porCliente[c].faturas++
    totalFaixas[i] = round2(totalFaixas[i] + saldo)
  }
  const linhas = Object.entries(porCliente).map(([nome, v]) => ({ nome, ...v })).sort((a, b) => b.total - a.total)
  return { linhas, totalFaixas, total: round2(totalFaixas.reduce((s, v) => s + v, 0)) }
}

/**
 * Contratos recorrentes (MRR) e parcelamentos em andamento (a receber).
 *
 * `monthly_amount` é o valor de CADA COBRANÇA — num trimestral, o do
 * trimestre. A receita recorrente MENSAL divide pelo intervalo
 * (valorMensalEquivalente): somar o trimestre como se fosse mês triplicava o
 * número em que o sócio decide.
 *
 * O que falta receber de um parcelamento COM FATURA é o SALDO da fatura (total
 * menos o recebido, com a entrada ainda não paga dentro) — a mesma conta do
 * "Falta pagar" da aba Parcelamentos. (parcelas − pagas) × valor da parcela
 * errava depois de recebimento por fora que abate parcela, e o clique levaria a
 * uma fatura com outro número. Sem fatura (parcelamento antigo do módulo de
 * orçamentos), segue a conta pelas parcelas, que é o que existe.
 */
export function restanteDoParcelamento(p: any): number {
  if (p.invoice_id && p.invoices) return Math.max(0, saldoDaFatura(p.invoices))
  const pagas = Number(p.paid_installments || 0)
  const n = Number(p.installments || 0)
  return round2(Math.max(0, n - pagas) * Number(p.installment_amount || 0))
}
export function agregarRecorrente(planos: any[]) {
  const mensais = planos.filter(p => p.kind !== 'installment')
    .map(p => ({ ...p, mensal: valorMensalEquivalente(p.monthly_amount, p.billing_interval) }))
  const parcelados = planos.filter(p => p.kind === 'installment')
  const ativos = (l: any[]) => l.filter(p => p.status === 'active')
  const mrr = round2(ativos(mensais).reduce((s, p) => s + p.mensal, 0))
  const aReceber = round2(parcelados.filter(p => !['completed', 'cancelled'].includes(p.status)).reduce((s, p) => s + restanteDoParcelamento(p), 0))
  return {
    mensais: mensais.map(p => ({ ...p, cliente: nomeCliente(p.clients) })).sort((a, b) => b.mensal - a.mensal),
    parcelados: parcelados.map(p => ({ ...p, cliente: nomeCliente(p.clients), restante: restanteDoParcelamento(p) })).sort((a, b) => b.restante - a.restante),
    mrr, ativosMensais: ativos(mensais).length, aReceber,
  }
}

/** Faturamento por item do catálogo (ou descrição livre). */
export function agregarServicos(itens: any[]) {
  const por: Record<string, { qtd: number; total: number; faturas: Set<string> }> = {}
  for (const it of itens) {
    const k = chaveDoServico(it)
    por[k] = por[k] || { qtd: 0, total: 0, faturas: new Set() }
    por[k].qtd += Number(it.qty || 1); por[k].total = round2(por[k].total + Number(it.amount || 0)); por[k].faturas.add(it.invoice_id)
  }
  const linhas = Object.entries(por).map(([nome, v]) => ({ nome, qtd: v.qtd, total: v.total, faturas: v.faturas.size })).sort((a, b) => b.total - a.total)
  return { linhas, total: round2(linhas.reduce((s, l) => s + l.total, 0)) }
}

// ── O detalhe de cada linha: a MESMA agregação, no subconjunto da linha ──

/** As faturas emitidas e os recebimentos de um mês. `linha` é o que a agregação dá para eles — o mesmo número do relatório. */
export function detalheDoMes(faturas: any[], pagamentos: any[], ym: string) {
  const fs = faturas.filter(f => mesDaFatura(f) === ym)
  const ps = pagamentos.filter(p => mesDoRecebimento(p) === ym)
  const linha = agregarFaturamento(fs, ps).linhas[0] || null
  return { faturas: fs, pagamentos: ps, linha }
}

export type FiltroDeRecebimentos = { forma: string } | { cliente: string }
export function detalheDosRecebimentos(pagamentos: any[], filtro: FiltroDeRecebimentos) {
  const ps = pagamentos.filter(p => ('forma' in filtro ? rotuloForma(p) === filtro.forma : nomeCliente(p.clients) === filtro.cliente))
  const a = agregarRecebimentos(ps)
  return { pagamentos: ps, total: a.total, qtd: a.qtd }
}

export function detalheDoAberto(faturas: any[], hoje: string, cliente: string) {
  const fs = faturas.filter(f => nomeCliente(f.clients) === cliente && saldoDaFatura(f) > 0)
  const linha = agregarAberto(fs, hoje).linhas[0] || null
  return { faturas: fs.map(f => ({ ...f, saldo: saldoDaFatura(f), faixa: faixaAtraso(f.due_date, hoje) })), linha }
}

export function detalheDoServico(itens: any[], servico: string) {
  const its = itens.filter(it => chaveDoServico(it) === servico)
  const linha = agregarServicos(its).linhas[0] || null
  return { itens: its, linha }
}

// ── Os endereços ─────────────────────────────────────────────

/** O que identifica a linha que se abre. A rota do detalhe lê com `pedidoDoDetalhe`. */
export type ChaveDoDetalhe =
  | { report: 'faturamento'; mes: string }
  | { report: 'recebimentos'; forma: string }
  | { report: 'recebimentos'; cliente: string }
  | { report: 'aberto'; cliente: string }
  | { report: 'recorrente'; contrato: string }
  | { report: 'servicos'; servico: string }

const ROTA_DO_DETALHE = '/api/billing/reports/detalhe'
const DATA = /^\d{4}-\d{2}-\d{2}$/

export function hrefDoDetalhe(periodo: Periodo, chave: ChaveDoDetalhe): string {
  const p = new URLSearchParams({ report: chave.report })
  if (DATA.test(periodo.from)) p.set('from', periodo.from)
  if (DATA.test(periodo.to)) p.set('to', periodo.to)
  for (const [k, v] of Object.entries(chave)) if (k !== 'report') p.set(k, String(v))
  return `${ROTA_DO_DETALHE}?${p.toString()}`
}

/** A fatura impressa — a rota de impressão confere quem pode abri-la. */
export const hrefDaFatura = (id: unknown) => (id ? `/api/billing/print?id=${encodeURIComponent(String(id))}` : null)

/** O relatório de onde o detalhe saiu (a volta sem histórico). */
export function hrefDoRelatorio(report: RelatorioId, periodo: Periodo): string {
  const p = new URLSearchParams({ report })
  if (DATA.test(periodo.from)) p.set('from', periodo.from)
  if (DATA.test(periodo.to)) p.set('to', periodo.to)
  return `/api/billing/reports?${p.toString()}`
}

/** A linha pedida na URL do detalhe; null quando não faz sentido (400). */
export function pedidoDoDetalhe(get: (k: string) => string | null): ChaveDoDetalhe | null {
  const report = get('report')
  const texto = (k: string) => { const v = get(k); return v != null && v.length > 0 && v.length <= 300 ? v : null }
  if (report === 'faturamento') { const mes = get('mes'); return mes && /^\d{4}-\d{2}$/.test(mes) ? { report, mes } : null }
  if (report === 'recebimentos') {
    const forma = texto('forma'), cliente = texto('cliente')
    if (forma && !cliente) return { report, forma }
    if (cliente && !forma) return { report, cliente }
    return null
  }
  if (report === 'aberto') { const cliente = texto('cliente'); return cliente ? { report, cliente } : null }
  if (report === 'recorrente') { const c = get('contrato'); return c && /^[A-Za-z0-9_-]{1,64}$/.test(c) ? { report, contrato: c } : null }
  if (report === 'servicos') { const servico = texto('servico'); return servico ? { report, servico } : null }
  return null
}

// ── HTML ─────────────────────────────────────────────────────

export type Coluna = { titulo: string; direita?: boolean }
/** Uma célula: texto, número (sai como dinheiro) ou um dos dois com link para o detalhe. */
export type Celula = string | number | { valor: string | number; href?: string | null }
export type Secao = { titulo?: string; colunas: Coluna[]; linhas: Celula[][]; total?: Celula[]; nota?: string }

const esc = (s: any) => escaparHtml(s)

export function renderRelatorio(opts: {
  titulo: string; periodo: string; secoes: Secao[]; resumo?: { rotulo: string; valor: string }[]; voltarPara?: string
  /** Texto curto que só aparece na tela (ex.: "clique numa linha…"). */
  dica?: string
}): string {
  const barra = barraDoRelatorio({ voltarPara: opts.voltarPara || '/dashboard/billing' })
  const conteudo = (v: string | number) => (typeof v === 'number' ? money(v) : esc(v))
  const cel = (c: Celula, col: Coluna, forte = false) => {
    const obj = typeof c === 'object' && c !== null ? c : null
    const v = obj ? obj.valor : (c as string | number)
    const dentro = obj?.href ? `<a class="det" href="${esc(obj.href)}">${conteudo(v)}</a>` : conteudo(v)
    return `<td class="${col.direita ? 'r' : ''}${forte ? ' b' : ''}">${dentro}</td>`
  }
  const secoes = opts.secoes.map(s => `
    ${s.titulo ? `<h3>${esc(s.titulo)}</h3>` : ''}
    <div class="rolagem"><table>
      <tr>${s.colunas.map(c => `<th class="${c.direita ? 'r' : ''}">${esc(c.titulo)}</th>`).join('')}</tr>
      ${s.linhas.length ? s.linhas.map(l => `<tr>${l.map((v, i) => cel(v, s.colunas[i])).join('')}</tr>`).join('')
        : `<tr><td colspan="${s.colunas.length}" class="muted">Nada no período.</td></tr>`}
      ${s.total ? `<tr class="total">${s.total.map((v, i) => cel(v, s.colunas[i], true)).join('')}</tr>` : ''}
    </table></div>
    ${s.nota ? `<p class="nota">${esc(s.nota)}</p>` : ''}`).join('')
  const resumo = opts.resumo?.length
    ? `<table class="resumo">${opts.resumo.map(r => `<tr><td>${esc(r.rotulo)}</td><td class="r b">${esc(r.valor)}</td></tr>`).join('')}</table>` : ''

  return `<!doctype html><html><head><meta charset="utf-8">${META_RELATORIO}<title>${esc(opts.titulo)} — ${esc(opts.periodo)}</title>
  <style>
    * { box-sizing:border-box; }
    body { font-family: Georgia, "Times New Roman", serif; color:#000; background:#fff; margin:0; padding:24px; font-size:13.5px; }
    .timbre { display:flex; align-items:center; gap:13px; border-bottom:2px solid #000; padding-bottom:11px; margin-bottom:14px; }
    .timbre img { height:42px; }
    .timbre .marca { font-size:18px; font-weight:700; letter-spacing:0.3px; }
    .timbre .contato { font-size:10px; line-height:1.45; }
    .sheet { max-width:860px; margin:0 auto; padding:24px 32px; }
    h1 { font-size:19px; font-weight:700; text-align:center; margin:0; }
    h2 { font-size:14px; text-align:center; font-weight:400; margin:4px 0 20px; }
    h3 { font-size:13px; font-weight:700; border-bottom:1px solid #000; padding-bottom:4px; margin:24px 0 6px; }
    table { width:100%; border-collapse:collapse; }
    th { text-align:left; font-size:11px; letter-spacing:0.4px; text-transform:uppercase; border-bottom:1px solid #000; padding:6px 8px; }
    td { padding:5px 8px; border-bottom:1px solid #e6e6e6; }
    td.r, th.r { text-align:right; font-variant-numeric:tabular-nums; white-space:nowrap; }
    td.b { font-weight:700; }
    tr.total td { border-top:1px solid #000; border-bottom:3px double #000; font-weight:700; }
    .resumo { width:auto; margin:0 auto 6px; }
    .resumo td { border:none; padding:3px 14px; font-size:14px; }
    .muted { color:#555; font-size:12px; }
    .nota { font-size:11.5px; color:#333; margin:6px 0 0; }
    .dica { font-size:11.5px; color:#555; text-align:center; margin:0 0 10px; }
    a.det { color:inherit; text-decoration:none; border-bottom:1px dotted #777; }
    a.det:hover { border-bottom-style:solid; }
    .foot { margin-top:32px; padding-top:10px; border-top:1px solid #000; text-align:center; font-size:11px; line-height:1.6; }
    /* No celular a tabela larga rola sozinha; a página não vai para o lado */
    .rolagem { overflow-x:auto; -webkit-overflow-scrolling:touch; }
    @media (max-width: 600px) { body { padding:12px; } .sheet { padding:12px 0; } }
    ${barra.css}
    @media print { body { padding:0; } .sheet { padding:0; } .rolagem { overflow:visible; } .so-tela { display:none !important; } a.det { border:none; } }
  </style></head><body>
  <div class="timbre">
    <img src="https://peaceontax-portal.vercel.app/logo.png" alt="${esc(FIRM.name)}" />
    <div><div class="marca">${esc(FIRM.name)}</div>
      <div class="contato">${esc(FIRM.address)}<br>${esc(FIRM.phone)} &middot; ${esc(FIRM.email)} &middot; peaceontax.com</div></div>
  </div>
  ${barra.html}
  <div class="sheet">
    <h1>${esc(opts.titulo)}</h1>
    <h2>${esc(opts.periodo)}</h2>
    ${opts.dica ? `<p class="dica so-tela">${esc(opts.dica)}</p>` : ''}
    ${resumo}
    ${secoes}
    <div class="foot">${esc(FIRM.name)} · ${esc(FIRM.address)} · ${esc(FIRM.phone)}<br>Relatório interno do sócio · gerado em ${fmtUS(dataDaFirma())} · confidencial</div>
  </div>
  </body></html>`
}
