// testes/relatorio-fornecedores.mts — o relatório de fornecedores e o detalhe
// de cada linha (dele e do 1099).
//
// A conta saiu de dentro da rota para lib/relatorio-fornecedores.ts quando
// cada linha passou a abrir o que a compõe (decisão do sócio, 12/2026). O que
// se confere: o agrupamento novo dá o MESMO que a conta antiga da rota
// (reimplementada aqui como referência), o detalhe de toda linha soma a linha
// (varredura), o endereço vai e volta, o 1099 usa o ano do fim do período, e o
// HTML escapa o que vem do banco — o payee nasce da descrição do extrato.

import {
  linhaDoLancamento, agruparFornecedores, lancamentosDoFornecedor, valorDaLinhaDeFornecedor,
  periodoDoRelatorio, hrefDoDetalheDeFornecedor, hrefDoRelatorioDeFornecedores, pedidoDoDetalheDeFornecedor,
  htmlDoDetalheDeFornecedor, tituloDoDetalhe, periodoDo1099, notaDoLancamento1099, dinheiro,
  type AlvoDoDetalhe, type LancamentoDoRelatorio, type LinhaDoFornecedor,
} from '../lib/relatorio-fornecedores.ts'
import { classificar1099 } from '../lib/relatorio-1099.ts'

let passou = 0, falhou = 0
const eq = (n: string, a: any, b: any) => {
  JSON.stringify(a) === JSON.stringify(b) ? passou++
    : (falhou++, console.log('FALHOU:', n, '\n  obtido:', JSON.stringify(a), '\n  esperado:', JSON.stringify(b)))
}
const ok = (n: string, c: boolean) => eq(n, c, true)

// ── Em que linha cai cada lançamento ────────────────────────────────────
eq('saída com payee: fornecedor', linhaDoLancamento({ payee: 'ACME', amount: -10 }), { tipo: 'fornecedor', payee: 'ACME' })
eq('zero conta como fornecedor, como sempre contou', linhaDoLancamento({ payee: 'ACME', amount: 0 }), { tipo: 'fornecedor', payee: 'ACME' })
eq('entrada com payee: cliente', linhaDoLancamento({ payee: 'Ana', amount: '25.50' }), { tipo: 'cliente', payee: 'Ana' })
eq('entrada sem payee: fora do relatório', linhaDoLancamento({ payee: null, amount: 5 }), null)
eq('saída sem payee: à parte', linhaDoLancamento({ payee: '', amount: -5 }), { tipo: 'sem-payee' })
eq('valor que não é número: fora', linhaDoLancamento({ payee: 'X', amount: 'abc' }), null)
eq('o payee agrupa exato (o relatório sempre agrupou assim)', linhaDoLancamento({ payee: 'acme ', amount: -1 }), { tipo: 'fornecedor', payee: 'acme ' })

// ── O agrupamento novo é o MESMO da conta antiga da rota ────────────────
// A referência é a rota de antes, copiada: floats, `Math.abs`, objeto por payee.
function contaAntiga(txs: any[]) {
  const byPayee: Record<string, { total: number; count: number; cats: Set<string> }> = {}
  const byCustomer: Record<string, { total: number; count: number }> = {}
  let noPayeeTotal = 0, noPayeeCount = 0
  for (const t of txs) {
    const val = Number(t.amount)
    const amt = Math.abs(val)
    if (val > 0) {
      if (t.payee) { if (!byCustomer[t.payee]) byCustomer[t.payee] = { total: 0, count: 0 }; byCustomer[t.payee].total += amt; byCustomer[t.payee].count++ }
      continue
    }
    if (!t.payee) { noPayeeTotal += amt; noPayeeCount++; continue }
    if (!byPayee[t.payee]) byPayee[t.payee] = { total: 0, count: 0, cats: new Set() }
    byPayee[t.payee].total += amt; byPayee[t.payee].count++
    if (t.category) byPayee[t.payee].cats.add(t.category)
  }
  return { byPayee, byCustomer, noPayeeTotal, noPayeeCount }
}
function sorteio(semente: number) {
  let s = semente >>> 0
  return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}
const PAYEES = ['ACME LLC', 'Home Depot', 'John <b>Smith</b>', 'Venmo', '', null, 'Ana & Co', 'Ana & Co ']
const CATS = ['Contract Labor', 'Rent', 'Supplies', null, 'Legal & Professional']
let iguais = 0, linhasDoDetalhe = 0, emOrdem = 0
for (let rodada = 0; rodada < 300; rodada++) {
  const r = sorteio(rodada + 7)
  const pick = <T,>(l: T[]) => l[Math.floor(r() * l.length)]
  const txs: LancamentoDoRelatorio[] = Array.from({ length: Math.floor(r() * 120) }, (_, i) => ({
    id: `t${i}`, tx_date: `2025-0${1 + Math.floor(r() * 9)}-1${Math.floor(r() * 9)}`, payee: pick(PAYEES), category: pick(CATS),
    amount: Math.round((r() < 0.75 ? -1 : 1) * r() * 500000) / 100 * (r() < 0.02 ? 0 : 1), account_id: pick(['chk', 'card', 'sav']),
    description: pick(['CHECK 1042', 'VENMO PAYMENT', 'ZELLE TO JOHN', 'POS PURCHASE']),
  }))
  const novo = agruparFornecedores(txs)
  const velho = contaAntiga(txs)
  const c = (v: number) => Math.round(v * 100)
  const mesmo =
    novo.fornecedores.length === Object.keys(velho.byPayee).length &&
    novo.fornecedores.every(f => velho.byPayee[f.payee] && c(velho.byPayee[f.payee].total) === c(f.total) && velho.byPayee[f.payee].count === f.count &&
      JSON.stringify(Array.from(velho.byPayee[f.payee].cats)) === JSON.stringify(f.cats)) &&
    novo.clientes.length === Object.keys(velho.byCustomer).length &&
    novo.clientes.every(f => velho.byCustomer[f.payee] && c(velho.byCustomer[f.payee].total) === c(f.total) && velho.byCustomer[f.payee].count === f.count) &&
    c(velho.noPayeeTotal) === c(novo.semPayee.total) && velho.noPayeeCount === novo.semPayee.count
  if (mesmo) iguais++
  else eq(`rodada ${rodada}: o agrupamento novo dá o mesmo que o antigo`, novo, velho)
  if (novo.fornecedores.every((f, i, l) => i === 0 || l[i - 1].total >= f.total)) emOrdem++

  // O detalhe de cada linha soma a linha
  const alvos: LinhaDoFornecedor[] = [
    ...novo.fornecedores.map(f => ({ tipo: 'fornecedor' as const, payee: f.payee })),
    ...novo.clientes.map(f => ({ tipo: 'cliente' as const, payee: f.payee })),
    ...(novo.semPayee.count ? [{ tipo: 'sem-payee' as const }] : []),
  ]
  for (const alvo of alvos) {
    linhasDoDetalhe++
    const sub = lancamentosDoFornecedor(txs, alvo)
    const linha = valorDaLinhaDeFornecedor(novo, alvo)
    const doDetalhe = valorDaLinhaDeFornecedor(sub.agrupado, alvo)
    const somaDasLinhas = Math.round(sub.lancamentos.reduce((s, t) => s + Math.abs(Number(t.amount)) * 100, 0))
    if (JSON.stringify(linha) !== JSON.stringify(doDetalhe) || somaDasLinhas !== Math.round((linha?.total || 0) * 100))
      eq(`rodada ${rodada}: o detalhe de ${JSON.stringify(alvo)}`, doDetalhe, linha)
  }
}
eq('300 carteiras: o agrupamento novo é o antigo, em todas', iguais, 300)
eq('300 carteiras: o maior total primeiro, em todas', emOrdem, 300)
ok(`varredura: ${linhasDoDetalhe} linhas, cada detalhe soma a sua`, linhasDoDetalhe > 1500)
eq('linha que não existe não tem valor', valorDaLinhaDeFornecedor(agruparFornecedores([]), { tipo: 'fornecedor', payee: 'X' }), null)
eq('sem payee vazio não tem linha', valorDaLinhaDeFornecedor(agruparFornecedores([{ payee: 'A', category: null, amount: -1 }]), { tipo: 'sem-payee' }), null)
eq('em centavos: 0,1 + 0,2', agruparFornecedores([{ payee: 'A', category: null, amount: -0.1 }, { payee: 'A', category: null, amount: -0.2 }]).fornecedores[0].total, 0.3)

// ── O 1099 é por ano-calendário ─────────────────────────────────────────
eq('1099: o ano do fim do período', periodoDoRelatorio('1099', { de: '2025-07-01', ate: '2026-03-31' }), { de: '2026-01-01', ate: '2026-12-31' })
eq('fornecedores: o período como veio', periodoDoRelatorio('vendors', { de: '2025-07-01', ate: '2026-03-31' }), { de: '2025-07-01', ate: '2026-03-31' })

// ── O endereço do detalhe, ida e volta ──────────────────────────────────
const o = { clientId: '0a1b2c3d-1111-2222-3333-444455556666', de: '2025-01-01', ate: '2025-12-31' }
const idaEVolta = (alvo: AlvoDoDetalhe) => {
  const u = new URL(hrefDoDetalheDeFornecedor(o, alvo), 'https://x')
  ok(`aponta para o detalhe (${alvo.linha.tipo})`, u.pathname === '/api/bookkeeping/vendors/detalhe')
  eq(`cliente e período vão junto (${alvo.linha.tipo})`, [u.searchParams.get('clientId'), u.searchParams.get('from'), u.searchParams.get('to')], [o.clientId, o.de, o.ate])
  eq(`ida e volta: ${JSON.stringify(alvo)}`, pedidoDoDetalheDeFornecedor(k => u.searchParams.get(k)), alvo)
}
idaEVolta({ report: 'vendors', linha: { tipo: 'fornecedor', payee: 'Ana & Co #2 = 50% <script>' } })
idaEVolta({ report: 'vendors', linha: { tipo: 'cliente', payee: 'José Ação' } })
idaEVolta({ report: 'vendors', linha: { tipo: 'sem-payee' } })
idaEVolta({ report: '1099', linha: { tipo: 'prestador', formulario: 'NEC', prestador: 'John Smith.' } })
idaEVolta({ report: '1099', linha: { tipo: 'prestador', formulario: 'MISC', prestador: 'Landlord LLC' } })
idaEVolta({ report: '1099', linha: { tipo: 'sem-prestador' } })
idaEVolta({ report: '1099', linha: { tipo: 'cartao' } })
const de = (q: string) => { const u = new URLSearchParams(q); return pedidoDoDetalheDeFornecedor(k => u.get(k)) }
eq('fornecedor sem payee é recusado', de('report=vendors&linha=fornecedor'), null)
eq('payee longo demais é recusado', de(`report=vendors&linha=fornecedor&payee=${'x'.repeat(501)}`), null)
eq('formulário desconhecido é recusado', de('report=1099&linha=prestador&formulario=K&prestador=X'), null)
eq('prestador sem nome é recusado', de('report=1099&linha=prestador&formulario=NEC'), null)
eq('linha do 1099 no relatório de fornecedores é recusada', de('report=vendors&linha=cartao'), null)
eq('linha de fornecedores no 1099 é recusada', de('report=1099&linha=sem-payee'), null)
eq('relatório desconhecido é recusado', de('report=pnl&linha=sem-payee'), null)
eq('sem report é o de fornecedores, como a rota', de('linha=sem-payee'), { report: 'vendors', linha: { tipo: 'sem-payee' } })
eq('a volta é o relatório no período pedido', hrefDoRelatorioDeFornecedores(o, '1099'),
   `/api/bookkeeping/vendors?clientId=${o.clientId}&from=2025-01-01&to=2025-12-31&report=1099`)

// ── Títulos e notas ─────────────────────────────────────────────────────
eq('título do fornecedor', tituloDoDetalhe({ report: 'vendors', linha: { tipo: 'fornecedor', payee: 'ACME' } }), 'Vendor detail: ACME')
eq('título do prestador', tituloDoDetalhe({ report: '1099', linha: { tipo: 'prestador', formulario: 'NEC', prestador: 'John' } }), '1099-NEC detail: John')
eq('o período do 1099 é o ano-calendário, dito uma vez', periodoDo1099(2025), 'calendar year 2025')
const cartoes = new Set(['card'])
const contas = { 'Contract Labor': 'NEC' as const }
const k = (payee: string, amount: number, account_id = 'chk', description = '') =>
  classificar1099({ payee, category: 'Contract Labor', amount, account_id, description }, contas, cartoes)!
eq('nota: conta bancária entra', notaDoLancamento1099(k('John', -100)), 'Paid from a bank account — included')
eq('nota: cartão fica fora', notaDoLancamento1099(k('John', -100, 'card')), 'Credit card — not on 1099-NEC/MISC (Form 1099-K)')
eq('nota: devolução abate', notaDoLancamento1099(k('John', 100)), 'Refund — reduces the total')
ok('nota: plataforma entra e pede conferência', notaDoLancamento1099(k('John', -100, 'chk', 'VENMO PAYMENT')).startsWith('Via PayPal/Venmo/Cash App — included'))
eq('dinheiro com sinal e milhar', [dinheiro(-1234.5), dinheiro(0), dinheiro(1e6)], ['-$1,234.50', '$0.00', '$1,000,000.00'])

// ── O HTML escapa o que vem do banco ────────────────────────────────────
{
  const h = htmlDoDetalheDeFornecedor({
    cliente: 'Igreja <script>x</script>', titulo: 'Vendor detail: <img src=x onerror=alert(1)>', periodo: 'January 1 – December 31, 2025',
    resumo: [{ rotulo: 'Paid (report)', valor: '$10.00' }],
    lancamentos: [{ tx_date: '2025-03-05', payee: '<b>p</b>', category: 'Rent & <i>', amount: -10, account_id: 'a1', description: 'DESC <svg onload=alert(1)>', nota: '<u>n</u>' }],
    nomeDaConta: () => 'BofA <8301>', comNota: true, totalRotulo: 'Total <paid>', total: -10,
    avisos: ['⚠️ <a href="javascript:alert(1)">x</a>'], voltarPara: '/api/bookkeeping/vendors?clientId=1', painelPara: '/dashboard', doCliente: false,
  })
  ok('nada do banco vira HTML', !/<script>x|<img src=x|<svg onload|<b>p<\/b>|<i>|<u>n<\/u>|BofA <8301>|<a href="javascript/.test(h))
  ok('o texto aparece escapado', h.includes('Igreja &lt;script&gt;x&lt;/script&gt;') && h.includes('BofA &lt;8301&gt;'))
  ok('a data sai no padrão dos EUA', h.includes('03/05/2025'))
  ok('a coluna da nota só no 1099', h.includes('<th>Note</th>'))
  ok('documento interno no rodapé da equipe', h.includes('Internal working document'))
  const hc = htmlDoDetalheDeFornecedor({ cliente: 'C', titulo: 'T', periodo: 'P', resumo: [], lancamentos: [], nomeDaConta: () => '—',
    comNota: false, totalRotulo: 'Total', total: 0, voltarPara: '/x', painelPara: '/portal', doCliente: true })
  ok('no portal, preliminar', hc.includes('Relatório preliminar') && !hc.includes('Internal working document'))
  ok('sem lançamentos diz isso', hc.includes('No entries.'))
  ok('sem a coluna da nota fora do 1099', !hc.includes('<th>Note</th>'))
  ok('a tabela fica numa caixa de rolagem: no celular rola ela, não a página', /<div class="rolagem"><table>[\s\S]*?<\/table><\/div>/.test(h))
  ok('a caixa de rolagem não corta coluna na impressão', /@media print[^\n]*\.rolagem \{ overflow: visible; \}/.test(h))
}

console.log(`relatorio-fornecedores: ${passou} passaram, ${falhou} falharam`)
if (falhou) process.exit(1)
