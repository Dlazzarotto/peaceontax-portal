// lib/razao-impresso.ts — os impressos do razão: o cadastro de bens (Fixed
// Asset Register) numa data e o diário (Journal) de um período. Módulo puro:
// recebe o que as rotas leram e devolve o miolo do HTML, com TUDO escapado —
// a descrição do bem, o histórico e o motivo são digitados por gente, e o
// nome do cliente, pelo próprio cliente no convite.
//
// Cada parte numa língua só. O que IMPRIME sai em inglês, como os
// demonstrativos (o livro é americano e o impresso pode ir ao contador do
// cliente): os grupos do cadastro e o tipo do lançamento têm rótulo próprio
// aqui, porque os da tela (`CATEGORIAS_DE_BEM`, `ROTULO_DO_TIPO`) são em
// português. O que é conferência interna — a do cadastro com o Balanço, a
// depreciação ainda não lançada, quem lançou e o motivo — fica em `.so-tela`:
// aparece para a equipe, em português, e não sai na impressão.

import { escaparHtml } from './relatorio-barra.ts'
import { valorEmDolar, type TipoDeLancamento } from './razao.ts'
import {
  CATEGORIAS_DE_BEM, mesDe, ehFimDoMes, mesPorExtenso,
  type BemDoCadastro, type SituacaoNaData, type ConferenciaDaConta, type CategoriaDeBem,
} from './depreciacao.ts'

const e = escaparHtml
const mmddyyyy = (d: string | null | undefined) => {
  const s = String(d || '').slice(0, 10)
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s.slice(5, 7)}/${s.slice(8, 10)}/${s.slice(0, 4)}` : '—'
}
/** Valor de linha: sem cifrão, zero em branco (o desenho dos demonstrativos). */
const v = (c: number) => (c === 0 ? '' : valorEmDolar(c))
/** Valor de total: com cifrão. */
const vt = (c: number) => `$ ${valorEmDolar(c)}`

/** O grupo do cadastro no impresso. Uma chave por categoria: categoria nova sem rótulo aqui não compila. */
export const CATEGORIA_NO_IMPRESSO: Record<CategoriaDeBem, string> = {
  moveis: 'Furniture and fixtures',
  equipamentos: 'Office equipment',
  computadores: 'Computers and IT equipment',
  veiculos: 'Vehicles',
  maquinas: 'Machinery and tools',
  software: 'Software',
  benfeitorias: 'Leasehold improvements',
  imovel_residencial: 'Residential rental property (excluding land)',
  imovel_comercial: 'Commercial property (excluding land)',
  outros: 'Other assets',
}
const rotuloDaCategoria = (c: string) => (CATEGORIA_NO_IMPRESSO as Record<string, string>)[c] || 'Other assets'

/** O tipo do lançamento no impresso. Tipo novo sem rótulo aqui não compila. */
export const TIPO_NO_IMPRESSO: Record<TipoDeLancamento, string> = {
  manual: 'Manual entry',
  depreciacao: 'Depreciation',
  abertura: 'Asset opening balance',
  baixa: 'Asset disposal',
  estorno: 'Reversal',
}

export const CSS_DOS_IMPRESSOS = `
    body { font-family: Georgia, "Times New Roman", serif; max-width: 980px; margin: 34px auto; color: #000; padding: 0 20px; }
    h1 { font-size: 18px; font-weight: 700; margin: 0 0 2px; text-align: center; }
    h2 { font-size: 14px; margin: 2px 0 18px; font-weight: normal; text-align: center; }
    h3 { font-size: 13px; margin: 22px 0 6px; }
    .rolagem { overflow-x: auto; }
    table { width: 100%; border-collapse: collapse; font-size: 12.5px; }
    th { text-align: left; padding: 6px 7px; font-size: 11px; font-weight: 700; border-bottom: 1px solid #000; white-space: nowrap; }
    td { padding: 4px 7px; border-bottom: 1px solid #e8e8e8; vertical-align: top; }
    .r { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
    .sub td { font-weight: 700; border-top: 1px solid #000; }
    .total td { font-weight: 700; border-top: 1px solid #000; border-bottom: 3px double #000; }
    .muted { font-size: 11px; color: #444; }
    .aviso { border: 1px solid #000; padding: 8px 12px; font-size: 12px; margin: 12px 0; }
    .lanc td { border-bottom: none; }
    .lanc.cab td { padding-top: 10px; font-weight: 700; border-top: 1px solid #bbb; }
    .estornado td { color: #666; }
    .footer { margin-top: 28px; font-size: 11px; border-top: 1px solid #000; padding-top: 10px; text-align: center; line-height: 1.6; }
    @media print { body { margin: 14px auto; } .so-tela { display: none !important; } .rolagem { overflow: visible; } }`

/** O timbre dos impressos de apoio (o mesmo do Detalhe por conta): documento que sai leva a marca. */
export const TIMBRE_DA_FIRMA = `
  <div style="display:flex;align-items:center;gap:13px;border-bottom:2px solid #000;padding-bottom:11px;margin-bottom:14px">
    <img src="https://peaceontax-portal.vercel.app/logo.png" alt="Peace on Tax Corp" style="height:42px" />
    <div>
      <div style="font-size:18px;font-weight:700;letter-spacing:0.3px">Peace on Tax Corp</div>
      <div style="font-size:10px;line-height:1.45">75 Pleasant St Suite 119, Malden, MA 02148<br>(833) 732-2327 &middot; info@peaceontax.com &middot; peaceontax.com</div>
    </div>
  </div>`

/** O rodapé: quem preparou e quando (no fuso do escritório). */
export const rodapeDoImpresso = (carimbo: string) =>
  `<div class="footer">Prepared by Peace on Tax Corp · ${escaparHtml(carimbo)}<br>Internal working document — verify before filing</div>`

// ── O cadastro de bens ────────────────────────────────────────────────────

export interface BemDoImpresso extends BemDoCadastro {
  situacaoNaData: SituacaoNaData
}

export function htmlDoCadastroDeBens(d: {
  cliente: string
  data: string
  bens: readonly BemDoImpresso[]
  /** null: a conferência não foi feita (e `erroDaConferencia` diz por quê). */
  conferencia: readonly ConferenciaDaConta[] | null
  erroDaConferencia?: string | null
}): string {
  const ano = d.data.slice(0, 4)
  const emUso = d.bens.filter(b => b.situacao !== 'excluido' && b.emUsoDesde <= d.data && !(b.baixadoEm && b.baixadoEm <= d.data))
  const baixados = d.bens.filter(b => b.situacao !== 'excluido' && b.baixadoEm && b.baixadoEm <= d.data)
  const futuros = d.bens.filter(b => b.situacao !== 'excluido' && b.emUsoDesde > d.data)
  // Pelo rótulo da categoria, na ordem do cadastro
  const ordem = Object.keys(CATEGORIAS_DE_BEM)
  const grupos = new Map<string, BemDoImpresso[]>()
  for (const b of emUso.slice().sort((a, c) => ordem.indexOf(a.categoria) - ordem.indexOf(c.categoria) || a.emUsoDesde.localeCompare(c.emUsoDesde))) {
    const g = grupos.get(b.categoria)
    if (g) g.push(b)
    else grupos.set(b.categoria, [b])
  }
  const soma = (bs: readonly BemDoImpresso[], k: 'custo' | 'acumulada' | 'valorContabil' | 'noAno') => bs.reduce((s, b) => s + b.situacaoNaData[k], 0)
  const linhaDoBem = (b: BemDoImpresso) => `<tr>
      <td>${e(b.descricao)}</td>
      <td style="white-space:nowrap">${mmddyyyy(b.emUsoDesde)}</td>
      <td class="muted" style="white-space:nowrap">SL · ${Number(b.vidaMeses)} mo${b.residual ? ` · salvage ${valorEmDolar(b.residual)}` : ''}${Object.keys(b.valoresDeclarados).length ? ' · tax amounts' : ''}</td>
      <td class="r">${v(b.situacaoNaData.custo)}</td>
      <td class="r">${v(-b.situacaoNaData.acumulada)}</td>
      <td class="r">${v(b.situacaoNaData.valorContabil)}</td>
      <td class="r">${v(b.situacaoNaData.noAno)}</td>
    </tr>`
  const corpo = Array.from(grupos.entries()).map(([cat, bs]) => `
    <tr><td colspan="7" style="padding-top:12px;font-weight:700">${e(rotuloDaCategoria(cat))}</td></tr>
    ${bs.map(linhaDoBem).join('')}
    <tr class="sub"><td colspan="3">Total ${e(rotuloDaCategoria(cat))}</td>
      <td class="r">${v(soma(bs, 'custo'))}</td><td class="r">${v(-soma(bs, 'acumulada'))}</td>
      <td class="r">${v(soma(bs, 'valorContabil'))}</td><td class="r">${v(soma(bs, 'noAno'))}</td></tr>`).join('')

  const pendentes = emUso.filter(b => b.situacaoNaData.pendente !== 0)
  const mesCompleto = ehFimDoMes(d.data) ? mesDe(d.data) : mesDe(d.data) - 1
  const conferencia = d.conferencia
    ? d.conferencia.length
      ? `<div class="rolagem"><table>
          <tr><th>Conta</th><th>Uso</th><th class="r">No Balanço</th><th class="r">No cadastro</th><th class="r">Diferença</th></tr>
          ${d.conferencia.map(c => `<tr>
            <td>${e(c.conta)}</td>
            <td class="muted">${c.papeis.map(p => (p === 'bem' ? 'custo' : 'acumulada')).join(' + ')} · ${Number(c.bens)} ${c.bens === 1 ? 'bem' : 'bens'}</td>
            <td class="r">${valorEmDolar(c.livro)}</td><td class="r">${valorEmDolar(c.cadastro)}</td>
            <td class="r"${c.diferenca !== 0 ? ' style="font-weight:700"' : ''}>${c.diferenca === 0 ? '✓' : valorEmDolar(c.diferenca)}</td>
          </tr>`).join('')}
        </table></div>
        <p class="muted">Conta do custo com diferença: quase sempre compra classificada na conta sem cadastro de bem (ela nunca deprecia), ou
        bem cadastrado com o custo como saldo de abertura e com a compra também no extrato (o custo em dobro). Pode ser também a compra
        feita antes de o bem entrar em uso. Conta da acumulada com diferença: lançamento manual ou do extrato nela — só a depreciação
        dos bens deveria mexer ali.</p>`
      : '<p class="muted">Nenhuma conta de bem a conferir.</p>'
    : `<div class="aviso">⚠ A conferência com o Balanço não foi feita: ${e(d.erroDaConferencia || 'falha ao ler o livro')}.</div>`

  return `
  <h1>${e(d.cliente)}</h1>
  <h2>Fixed Asset Register — as of ${mmddyyyy(d.data)}</h2>
  <div class="so-tela">
    ${pendentes.length ? `<div class="aviso">⚠ Depreciação ainda não lançada até ${mesPorExtenso(mesCompleto)} em ${pendentes.length} ${pendentes.length === 1 ? 'bem' : 'bens'}:
      ${vt(pendentes.reduce((s, b) => s + b.situacaoNaData.pendente, 0))}. A coluna "Accumulated depreciation" mostra o que está no livro; lance a
      depreciação na aba Bens para o Balanço e o P&L ficarem em dia.</div>` : ''}
  </div>
  <div class="rolagem"><table>
    <tr><th>Asset</th><th>In service</th><th>Method</th><th class="r">Cost</th><th class="r">Accumulated depreciation</th><th class="r">Net book value</th><th class="r">Depreciation ${e(ano)} YTD</th></tr>
    ${corpo || '<tr><td colspan="7" class="muted">No assets in service on this date.</td></tr>'}
    <tr class="total"><td colspan="3">Total fixed assets</td>
      <td class="r">${vt(soma(emUso, 'custo'))}</td><td class="r">${vt(-soma(emUso, 'acumulada'))}</td>
      <td class="r">${vt(soma(emUso, 'valorContabil'))}</td><td class="r">${vt(soma(emUso, 'noAno'))}</td></tr>
  </table></div>
  ${baixados.length ? `<h3>Disposed assets</h3>
  <div class="rolagem"><table>
    <tr><th>Asset</th><th>In service</th><th>Disposed</th><th class="r">Cost</th></tr>
    ${baixados.map(b => `<tr><td>${e(b.descricao)}</td><td>${mmddyyyy(b.emUsoDesde)}</td><td>${mmddyyyy(b.baixadoEm)}</td><td class="r">${valorEmDolar(b.custo)}</td></tr>`).join('')}
  </table></div>` : ''}
  ${futuros.length ? `<p class="muted">${futuros.length} ${futuros.length === 1 ? 'asset' : 'assets'} placed in service after ${mmddyyyy(d.data)} ${futuros.length === 1 ? 'is' : 'are'} not listed.</p>` : ''}
  <p class="muted">Straight-line method, monthly convention: the month the asset is placed in service counts in full; the month of disposal does not.
  Where a tax amount is entered for a year, that year follows the tax return. MACRS, Section 179 and bonus depreciation are computed in the tax return software.</p>
  <div class="so-tela"><h3>Conferência com o Balanço em ${mmddyyyy(d.data)} (só na tela)</h3>${conferencia}</div>`
}

// ── O diário ──────────────────────────────────────────────────────────────

export interface LancamentoDoImpresso {
  numero: number
  data: string
  tipo: string
  memo: string
  motivo: string
  quem: string | null
  vivo: boolean
  numeroDoOriginal: number | null
  numeroDoEstorno: number | null
  linhas: { conta: string; debito: number; credito: number; memo: string | null }[]
  total: number
}

export function htmlDoDiario(d: { cliente: string; de: string; ate: string; lancamentos: readonly LancamentoDoImpresso[] }): string {
  const lista = d.lancamentos.slice().sort((a, b) => a.data.localeCompare(b.data) || a.numero - b.numero)
  const totalDeb = lista.reduce((s, l) => s + l.linhas.reduce((x, y) => x + y.debito, 0), 0)
  const totalCred = lista.reduce((s, l) => s + l.linhas.reduce((x, y) => x + y.credito, 0), 0)
  const rotulo = (t: string) => TIPO_NO_IMPRESSO[t as TipoDeLancamento] || t
  const corpo = lista.map(l => {
    const marca = l.numeroDoOriginal ? ` · reverses #${Number(l.numeroDoOriginal)}` : l.numeroDoEstorno ? ` · reversed by #${Number(l.numeroDoEstorno)}` : ''
    const classe = l.numeroDoEstorno || l.numeroDoOriginal ? ' estornado' : ''
    return `<tr class="lanc cab${classe}">
        <td style="white-space:nowrap">${mmddyyyy(l.data)}</td><td>#${Number(l.numero)}</td>
        <td colspan="3">${e(l.memo)}<span class="muted"> · ${e(rotulo(l.tipo))}${e(marca)}</span>
          <div class="so-tela muted">Motivo: ${e(l.motivo)}${l.quem ? ` · por ${e(l.quem)}` : ''}</div></td>
      </tr>
      ${l.linhas.map(x => `<tr class="lanc${classe}">
        <td></td><td></td>
        <td style="padding-left:${x.credito ? 28 : 14}px">${e(x.conta)}${x.memo && x.memo !== l.memo ? `<span class="muted"> — ${e(x.memo)}</span>` : ''}</td>
        <td class="r">${v(x.debito)}</td><td class="r">${v(x.credito)}</td>
      </tr>`).join('')}`
  }).join('')
  return `
  <h1>${e(d.cliente)}</h1>
  <h2>Journal — ${mmddyyyy(d.de)} to ${mmddyyyy(d.ate)}</h2>
  <div class="rolagem"><table>
    <tr><th>Date</th><th>No.</th><th>Account / Memo</th><th class="r">Debit</th><th class="r">Credit</th></tr>
    ${corpo || '<tr><td colspan="5" class="muted">No journal entries in this period.</td></tr>'}
    <tr class="total"><td colspan="3">Total</td><td class="r">${vt(totalDeb)}</td><td class="r">${vt(totalCred)}</td></tr>
  </table></div>
  <p class="muted">Journal entries are posted without a bank account (depreciation, opening balances, disposals and adjustments).
  An entry is never deleted: a reversal is a new entry, on the same date, with debits and credits swapped.</p>`
}
