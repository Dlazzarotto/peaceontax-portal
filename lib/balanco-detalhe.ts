// lib/balanco-detalhe.ts — o Balanço clicável: quem pode, o endereço de cada
// linha e a página do detalhe.
//
// Decisão do sócio (11/2026): cada linha do Balance Sheet abre os lançamentos
// que a compõem — e SÓ para o sócio e o gerente. O pedido veio de um caso
// real: o Balanço de 12/31/2025 da Activation Church dizia "Transactions
// Awaiting Review −2,698.18", o Banking dizia "Para revisar: 0" em todas as
// contas, e não havia como ver QUAIS lançamentos eram. As duas telas contam
// coisas diferentes, e as duas estão certas no que contam:
//   · o Banking mostra o ANO escolhido no seletor (a tela abre no ano
//     corrente) e filtra por `fiscal_year`; os cartões são só das contas
//     ATIVAS; e só as abas `pending`/`auto` são "para revisar";
//   · o Balanço conta, até a data dele, todo lançamento não aprovado — de
//     qualquer ano, de conta desativada, sem conta, com qualquer situação.
// Por isso o detalhe da fila diz, em cada lançamento, ONDE ele aparece no
// Banking (`ondeEstaNoBanking`), e o que não aparece em lugar nenhum.
//
// Quem pode é por NÍVEL (sócio ou gerente), como mexer em contrato: não é
// uma chave de `perms` que se concede a uma pessoa — o detalhe abre a
// carteira do cliente lançamento por lançamento. A tela não decide: a rota
// do Balanço só desenha o link para quem `podeDetalharBalanco` aprova, e a
// rota do detalhe pergunta de novo. Nem o cliente (portal) nem o assistente
// veem link, e a rota recusa os dois.
//
// Módulo puro (a página é HTML montado aqui, com tudo escapado): a rota lê o
// banco e chama `htmlDoDetalhe`.

import { escaparHtml } from './relatorio-barra.ts'
import { valorDoTotal } from './demonstrativo.ts'
import type { DetalheDaLinha, LinhaDoBalanco, ParteDoDetalhe, LancamentoDoBalanco, Referencia } from './balanco.ts'
import { ORIGEM_DO_DIARIO } from './razao.ts'

/** Os níveis que abrem o detalhe (team_members.level). O "administrador" da casa é o sócio. */
export const NIVEIS_DO_DETALHE: readonly string[] = ['owner', 'manager']
export const podeDetalharBalanco = (nivel: unknown): boolean => NIVEIS_DO_DETALHE.includes(String(nivel ?? ''))

const ROTA = '/api/bookkeeping/balance-sheet/detalhe'

/** A linha pedida na URL; null quando não faz sentido (a rota responde 400). */
export function linhaDosParametros(get: (k: string) => string | null): LinhaDoBalanco | null {
  const tipo = get('linha')
  if (tipo === 'banco') {
    const id = (get('id') || '').trim()
    return /^[A-Za-z0-9_-]{1,64}$/.test(id) ? { tipo, id } : null
  }
  if (tipo === 'ativo' || tipo === 'passivo' || tipo === 'patrimonio') {
    const conta = get('conta')
    return conta && conta.trim() && conta.length <= 300 ? { tipo, conta } : null
  }
  if (tipo === 'sem-conta' || tipo === 'lucros' || tipo === 'aguardando') return { tipo }
  return null
}

/** O endereço do detalhe de uma linha. `from` só serve à volta (o período em que a tela estava). */
export function hrefDoDetalhe(base: { clientId: string; asOf: string; from?: string | null }, linha: LinhaDoBalanco): string {
  const p = new URLSearchParams({ clientId: base.clientId, asOf: base.asOf, linha: linha.tipo })
  if (linha.tipo === 'banco') p.set('id', linha.id)
  if (linha.tipo === 'ativo' || linha.tipo === 'passivo' || linha.tipo === 'patrimonio') p.set('conta', linha.conta)
  if (base.from && /^\d{4}-\d{2}-\d{2}$/.test(base.from)) p.set('from', base.from)
  return `${ROTA}?${p.toString()}`
}

/** O Balanço de onde o detalhe saiu — para o Voltar sem histórico. */
export function hrefDoBalanco(base: { clientId: string; asOf: string; from?: string | null }): string {
  const p = new URLSearchParams({ clientId: base.clientId, asOf: base.asOf })
  if (base.from && /^\d{4}-\d{2}-\d{2}$/.test(base.from)) p.set('from', base.from)
  return `/api/bookkeeping/balance-sheet?${p.toString()}`
}

/** O P&L de um período — o Net Income e o resultado de cada ano anterior abrem nele. */
export function hrefDoResultado(clientId: string, de: string, ate: string): string {
  return `/api/bookkeeping/pnl?${new URLSearchParams({ clientId, from: de, to: ate }).toString()}`
}

const mmdd = (d: string) => `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}`
const dia = (v: unknown) => String(v ?? '').slice(0, 10)

export interface ContaNoBanking { nome: string; ativa: boolean }

/**
 * Onde um lançamento da fila aparece no Banking — e por que pode não
 * aparecer. É a pergunta do caso que originou o detalhe: "está dando que
 * tem transação sem revisar, mas está tudo revisado".
 */
export function ondeEstaNoBanking(
  l: { status?: string | null; account_id?: string | null; tx_date: unknown; fiscal_year?: unknown },
  contas: ReadonlyMap<string, ContaNoBanking>,
): { caminho: string | null; avisos: string[] } {
  const avisos: string[] = []
  const status = String(l.status ?? '')
  const aba = status === 'pending' ? '🟠 Não reconhecidas' : status === 'auto' ? '🔵 Reconhecidas' : null
  if (!aba) avisos.push(`situação "${status || 'vazia'}": nenhuma aba do Banking mostra este lançamento`)

  // O seletor de ano filtra por fiscal_year — que pode faltar ou não bater com a data.
  let ano: string | null = null
  const temAno = Object.prototype.hasOwnProperty.call(l, 'fiscal_year')
  const daData = dia(l.tx_date).slice(0, 4)
  if (temAno) {
    const fy = l.fiscal_year
    if (fy === null || fy === undefined || String(fy).trim() === '') avisos.push('sem ano gravado: só aparece com "Todos os anos" no seletor')
    else {
      ano = String(fy).trim()
      if (ano !== daData) avisos.push(`gravado no ano ${ano} (a data é de ${daData}): no seletor, só aparece em ${ano}`)
    }
  } else ano = daData

  const id = l.account_id ? String(l.account_id) : ''
  const conta = id ? contas.get(id) : undefined
  if (!id) avisos.push('sem conta bancária: não tem cartão no Banking, aparece só com "Todas as contas"')
  else if (!conta) avisos.push('a conta deste lançamento não existe mais: aparece só com "Todas as contas"')
  else if (!conta.ativa) avisos.push(`a conta "${conta.nome}" está desativada (juntada a outra?): sem cartão no Banking, aparece só com "Todas as contas"`)

  const caminho = aba ? `Banking → ${ano ?? 'Todos os anos'} → ${aba}` : null
  return { caminho, avisos }
}

const STATUS_PT: Record<string, string> = {
  approved: 'aprovado', reviewed: 'revisado', pending: 'não reconhecido', auto: 'reconhecido', excluded: 'excluído',
}
const situacao = (s: unknown) => STATUS_PT[String(s ?? '')] ?? (String(s ?? '') || '(vazia)')

/** "$1,234.56" e "-$1,234.56" — valor de lançamento (o zero aparece). */
function moeda(centavos: number): string {
  const c = Math.round(centavos)
  const abs = Math.abs(c)
  return `${c < 0 ? '-' : ''}$${Math.floor(abs / 100).toLocaleString('en-US')}.${String(abs % 100).padStart(2, '0')}`
}

const FONTE: Record<Referencia['fonte'], string> = {
  conciliacao: 'conciliação concluída',
  extrato: 'saldo corrido do extrato importado',
  banco: 'saldo informado pelo banco',
}

/** O rótulo da linha como ela aparece no Balanço. */
export function rotuloDaLinha(linha: LinhaDoBalanco, nomeDaConta?: string): string {
  switch (linha.tipo) {
    case 'banco': return nomeDaConta || 'Conta'
    case 'sem-conta': return 'Transactions Without a Bank Account'
    case 'ativo': case 'passivo': case 'patrimonio': return linha.conta
    case 'lucros': return 'Retained Earnings'
    case 'aguardando': return 'Transactions Awaiting Review'
  }
}

/** O título de cada parte, em português (a página é da equipe). */
export function tituloDaParte(p: ParteDoDetalhe<unknown>, d: Pick<DetalheDaLinha<unknown>, 'linha' | 'conta'>, corte: string): string {
  const linha = d.linha
  const r = d.conta?.referencia
  switch (p.chave) {
    case 'referencia': return p.referencia
      ? `Saldo do extrato em ${mmdd(p.referencia.data)} — ${FONTE[p.referencia.fonte]}`
      : 'Saldo do extrato'
    case 'depois': return r ? `Lançamentos depois de ${mmdd(r.data)}, até ${mmdd(corte)}` : `Lançamentos até ${mmdd(corte)}`
    case 'por-cima': return `Fora do saldo do banco${r ? ` até ${mmdd(r.data)}` : ''}: lançamento manual não conciliado e conta de passagem`
    case 'lancamentos':
      if (linha.tipo === 'banco') return `Sem saldo do extrato até ${mmdd(corte)}: só os lançamentos do sistema`
      if (linha.tipo === 'sem-conta') return `Lançamentos sem conta bancária até ${mmdd(corte)}`
      if (linha.tipo === 'aguardando') return `Lançamentos na fila (não aprovados) até ${mmdd(corte)}`
      return `Lançamentos na conta até ${mmdd(corte)}, desde o começo`
    case 'anteriores': return `Resultado dos anos anteriores (P&L aprovado antes de 01/01/${corte.slice(0, 4)})`
    case 'conta-de-lucros': return 'Lançamentos na conta "Retained Earnings" do plano'
    case 'abertura-contas': return 'Saldo de abertura das contas bancárias e cartões (deduzido do saldo do extrato)'
    case 'abertura-plano': return 'Lançamentos na conta "Opening Balance Equity" do plano'
    case 'sem-par': return `Transferências e pagamentos de cartão com uma ponta só, até ${mmdd(corte)}`
  }
}

/** Uma frase que explica a parte — o que entra nela e por quê. */
function notaDaParte(p: ParteDoDetalhe<unknown>, d: DetalheDaLinha<unknown>, corte: string): string {
  switch (p.chave) {
    case 'referencia': {
      const abertura = d.conta ? valorDoTotal(d.sinal * d.conta.abertura) : null
      return `${p.dentroDaReferencia ?? 0} lançamento(s) até essa data já estão DENTRO deste saldo e não se somam de novo.`
        + (abertura ? ` O saldo de abertura deduzido dele (${abertura}) compõe o Retained Earnings.` : '')
    }
    case 'depois': return 'Tudo o que entrou e saiu depois do saldo do extrato, até a data do Balanço.'
    case 'por-cima': return 'O que não passa pelo saldo do banco (cheque ainda não compensado, ajuste, conta de passagem) soma por cima. O manual marcado numa conciliação concluída até a data do saldo já está dentro dele e não aparece aqui.'
    case 'lancamentos':
      if (d.linha.tipo === 'banco') {
        const est = d.conta?.estimativa
        return 'Sem saldo conhecido até a data (conciliação, extrato com saldo ou saldo do banco), a conta sai com a soma do que está no sistema.'
          + (est ? ` Pelo saldo conhecido em ${mmdd(est.referencia.data)}, desfazendo os lançamentos de depois, seria ${valorDoTotal(d.sinal * est.saldo)} — conclua a conciliação do mês de ${mmdd(corte).slice(0, 2)}/${corte.slice(0, 4)} com o saldo final do extrato.` : '')
      }
      if (d.linha.tipo === 'aguardando') return 'O caixa já os inclui (o dinheiro passou pelo banco); o resultado ainda não. Aprovados, saem daqui para o Net Income ou para a conta de balanço deles. A última coluna diz onde cada um aparece no Banking.'
      if (d.linha.tipo === 'sem-conta') return 'O caixa deles não tem onde ficar. Atribua a conta bancária no lançamento.'
      return d.linha.tipo === 'ativo'
        ? 'Conta de ativo: o que saiu do banco para ela soma, o que voltou subtrai — acumulado desde o começo, não só no ano.'
        : 'Acumulado desde o começo, não só no ano.'
    case 'anteriores': return 'Cada ano abre no P&L daquele ano.'
    case 'conta-de-lucros': return ''
    case 'abertura-contas': return 'Saldo de abertura muito acima do patrimônio do ano anterior quer dizer histórico que falta (meses, anos ou contas inteiras) ou conta cadastrada em dobro.'
    case 'abertura-plano': return 'A importação do QuickBooks traz esta conta; ela compõe o saldo de abertura.'
    case 'sem-par': return `${p.pareados ?? 0} lançamento(s) formam pares (mesmo valor com sinal oposto, em até 7 dias) e se anulam — não aparecem. Os de baixo são os que sobram: a outra ponta caiu depois da data, está numa conta ou período fora do sistema, ou é lançamento em dobro. O pareamento é só para mostrar: o total é o líquido de todos.`
  }
}

/** Quantas linhas de cada parte a página desenha (o total soma TODAS). */
export const LIMITE_DE_LINHAS = 2000

export interface PaginaDoDetalhe<T extends LancamentoDoBalanco & { id?: string; description?: string | null; payee?: string | null; fiscal_year?: unknown }> {
  empresa: string
  corte: string
  detalhe: DetalheDaLinha<T>
  /** Nome e situação de cada conta bancária do cliente. */
  contas: ReadonlyMap<string, ContaNoBanking>
  /** O P&L de um ano (o resultado anterior abre nele). */
  hrefDoAno: (ano: number) => string
  /** O detalhe de outra conta bancária (o saldo de abertura de cada uma abre nela). */
  hrefDaConta: (id: string) => string
  meta: string
  barra: { css: string; html: string }
  agora: Date
}

export function htmlDoDetalhe<T extends LancamentoDoBalanco & { id?: string; description?: string | null; payee?: string | null; fiscal_year?: unknown }>(
  pg: PaginaDoDetalhe<T>,
): string {
  const d = pg.detalhe
  const linha = d.linha
  const nomeDaConta = (id: unknown) => pg.contas.get(String(id ?? ''))?.nome ?? (id ? '(conta que não existe mais)' : '(sem conta)')
  // A linha do diário não passa pelo banco: "(sem conta)" diria que falta classificar
  const contaDoLancamento = (l: { account_id?: unknown; source?: unknown }) =>
    String(l.source ?? '') === ORIGEM_DO_DIARIO ? 'Diário (sem banco)' : nomeDaConta(l.account_id)
  const rotulo = rotuloDaLinha(linha, linha.tipo === 'banco' ? pg.contas.get(linha.id)?.nome : undefined)
  const naFila = linha.tipo === 'aguardando'
  const doBanco = linha.tipo === 'banco'

  const tabelaDeItens = (p: ParteDoDetalhe<T>): string => {
    const itens = p.itens || []
    if (!itens.length) return '<p class="vazio">Nenhum lançamento.</p>'
    const mostrados = itens.length > LIMITE_DE_LINHAS ? itens.slice(-LIMITE_DE_LINHAS) : itens
    const cab = ['Data', 'Descrição', ...(doBanco ? ['Origem'] : ['Conta bancária']), 'Conta do plano', 'Situação', ...(naFila ? ['Onde está no Banking'] : []), 'Valor']
    const linhas = mostrados.map(({ lancamento: l, valor }) => {
      const onde = naFila ? ondeEstaNoBanking(l, pg.contas) : null
      const descricao = [l.description, l.payee && l.payee !== l.description ? '(' + l.payee + ')' : ''].filter(Boolean).join(' ')
      return `<tr${onde && (!onde.caminho || onde.avisos.length) ? ' class="alerta"' : ''}>`
        + `<td class="data">${escaparHtml(mmdd(dia(l.tx_date)))}</td>`
        + `<td>${escaparHtml(descricao || '—')}</td>`
        + (doBanco ? `<td>${escaparHtml(l.source || '—')}</td>` : `<td>${escaparHtml(contaDoLancamento(l))}</td>`)
        + `<td>${escaparHtml(l.category || '(sem conta)')}</td>`
        + `<td>${escaparHtml(situacao(l.status))}</td>`
        + (onde ? `<td class="onde">${escaparHtml(onde.caminho || 'Não aparece no Banking')}${onde.avisos.map(a => `<div class="aviso">⚠️ ${escaparHtml(a)}</div>`).join('')}</td>` : '')
        + `<td class="v">${escaparHtml(moeda(valor))}</td></tr>`
    }).join('\n')
    const aviso = mostrados.length < itens.length
      ? `<p class="corte">Mostrando os ${mostrados.length.toLocaleString('en-US')} mais recentes de ${itens.length.toLocaleString('en-US')}. O total desta parte soma TODOS.</p>`
      : ''
    return `${aviso}<table class="itens"><thead><tr>${cab.map((c, i) => `<th${i === cab.length - 1 ? ' class="v"' : ''}>${escaparHtml(c)}</th>`).join('')}</tr></thead>
<tbody>
${linhas}
</tbody></table>`
  }

  const tabelaDeSubtotais = (p: ParteDoDetalhe<T>): string => {
    const subs = p.subtotais || []
    if (!subs.length) return '<p class="vazio">Nada.</p>'
    return `<table class="itens"><tbody>${subs.map(s => {
      const nome = s.ano !== undefined ? String(s.ano) : (s.nome || s.chave)
      const href = s.ano !== undefined ? pg.hrefDoAno(s.ano) : s.contaId ? pg.hrefDaConta(s.contaId) : null
      const texto = href ? `<a href="${escaparHtml(href)}">${escaparHtml(nome)}</a>` : escaparHtml(nome)
      return `<tr><td>${texto}</td><td class="v">${escaparHtml(moeda(s.valor))}</td></tr>`
    }).join('')}</tbody></table>`
  }

  const partes = d.partes.map(p => {
    const titulo = tituloDaParte(p, d, pg.corte)
    const nota = notaDaParte(p, d, pg.corte)
    const corpo = p.subtotais ? tabelaDeSubtotais(p) : p.itens ? tabelaDeItens(p) : ''
    return `<section class="parte">
  <div class="parte-cab"><h3>${escaparHtml(titulo)}</h3><div class="v">${escaparHtml(valorDoTotal(p.valor))}</div></div>
  ${nota ? `<p class="nota">${escaparHtml(nota)}</p>` : ''}
  ${corpo}
</section>`
  }).join('\n')

  const soma = d.partes.reduce((s, p) => s + p.valor, 0)
  const cartao = doBanco && d.sinal === -1
    ? '<p class="nota">Cartão: o Balanço mostra a dívida positiva. Aqui também: compra aumenta (positivo), pagamento diminui (negativo).</p>'
    : ''
  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8">${pg.meta}
<title>${escaparHtml(['Detalhe', rotulo, pg.empresa].join(' — '))}</title>
<style>
  * { box-sizing: border-box; }
  body { margin: 0; background: #eef0f3; color: #1d1f22; font-family: "Helvetica Neue", Helvetica, Arial, sans-serif; font-size: 13px; }
  .folha { background: #fff; max-width: 11in; margin: 84px auto 28px; padding: 28px 32px; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.14); }
  .cab { text-align: center; margin-bottom: 18px; }
  .cab .empresa { font-size: 18px; text-transform: uppercase; }
  .cab .titulo { font-size: 14px; margin-top: 6px; }
  .cab .linha { font-size: 16px; font-weight: 700; margin-top: 10px; }
  .cab .valor { font-size: 15px; margin-top: 4px; font-variant-numeric: tabular-nums; }
  .parte { margin-top: 22px; }
  .parte-cab { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; border-bottom: 1px solid #5f6368; padding-bottom: 4px; }
  .parte-cab h3 { margin: 0; font-size: 13.5px; }
  .parte-cab .v { font-weight: 700; white-space: nowrap; font-variant-numeric: tabular-nums; }
  .nota { color: #4a4f57; margin: 6px 0 8px; line-height: 1.45; }
  .vazio { color: #80868b; margin: 6px 0; }
  .corte { border: 1px solid #d6a700; background: #fff8e1; padding: 6px 10px; }
  table.itens { width: 100%; border-collapse: collapse; margin-top: 4px; }
  table.itens th { text-align: left; font-size: 11px; font-weight: 700; padding: 5px 6px; border-bottom: 1px solid #b6b9be; }
  table.itens td { padding: 4px 6px; border-bottom: 1px solid #eceef1; vertical-align: top; }
  table.itens .v { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
  table.itens td.data { white-space: nowrap; }
  table.itens tr.alerta td { background: #fff8e1; }
  table.itens td.onde .aviso { color: #8a5a00; font-size: 11.5px; margin-top: 2px; }
  table.itens a { color: #2D3278; }
  .fecho { margin-top: 24px; border-top: 3px double #5f6368; padding-top: 8px; display: flex; justify-content: space-between; font-weight: 700; }
  .rodape { margin-top: 26px; text-align: center; color: #9aa0a6; font-size: 10px; }
  ${pg.barra.css}
  @media screen and (max-width: 700px) {
    body { background: #fff; }
    .folha { margin: 0; padding: 18px 12px; box-shadow: none; }
    table.itens { font-size: 12px; }
  }
  @media print {
    body { background: #fff; }
    .folha { margin: 0; max-width: none; padding: 0; box-shadow: none; }
    table.itens tr { break-inside: avoid; }
  }
</style></head><body>
${pg.barra.html}
<div class="folha">
  <div class="cab">
    <div class="empresa">${escaparHtml(pg.empresa)}</div>
    <div class="titulo">Balance Sheet — as of ${escaparHtml(mmdd(pg.corte))}</div>
    <div class="linha">${escaparHtml(rotulo)}</div>
    <div class="valor">No Balanço: ${escaparHtml(valorDoTotal(d.valor))}</div>
  </div>
  ${cartao}
  ${partes}
  <div class="fecho"><span>Soma das partes</span><span>${escaparHtml(valorDoTotal(soma))}${soma === d.valor ? ' ✓' : ' ✗'}</span></div>
  <div class="rodape">Documento interno da equipe — Peace on Tax Corp · gerado em ${escaparHtml(pg.agora.toLocaleString('en-US', { timeZone: 'America/New_York' }))}</div>
</div>
</body></html>`
}

/** A página de recusa ou de erro (o detalhe abre na mesma aba: JSON cru seria a tela). */
export function htmlDoErro(titulo: string, mensagem: string, meta: string, barra: { css: string; html: string }): string {
  return `<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8">${meta}<title>${escaparHtml(titulo)}</title>
<style>body { font-family: "Helvetica Neue", Helvetica, Arial, sans-serif; max-width: 720px; margin: 90px auto; padding: 0 20px; color: #1d1f22; }
h2 { color: #b02020; font-size: 18px; } p { font-size: 14px; line-height: 1.5; } ${barra.css}</style></head><body>
${barra.html}
<h2>${escaparHtml(titulo)}</h2><p>${escaparHtml(mensagem)}</p>
</body></html>`
}
