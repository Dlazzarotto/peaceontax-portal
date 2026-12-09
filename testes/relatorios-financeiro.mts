// testes/relatorios-financeiro.mts — os seis relatórios do Financeiro e o
// detalhe de cada linha.
//
// O sócio decide em cima destes números, e cada linha agora abre o que a
// compõe (decisão do sócio, 12/2026: "todos os relatórios clicáveis"). O que
// se confere aqui: o detalhe de TODA linha soma o número da linha (varredura
// com carteiras aleatórias), o mês do recebimento é o do ESCRITÓRIO, o "a
// receber" do parcelamento é o saldo da fatura, o endereço do detalhe ida e
// volta, e o HTML escapa o que vem do banco.

import {
  agregarFaturamento, agregarRecebimentos, agregarAberto, agregarRecorrente, agregarServicos,
  detalheDoMes, detalheDosRecebimentos, detalheDoAberto, detalheDoServico,
  mesDoRecebimento, diaDoRecebimento, restanteDoParcelamento, chaveDoServico, rotuloForma, nomeCliente,
  hrefDoDetalhe, hrefDaFatura, hrefDoRelatorio, pedidoDoDetalhe, renderRelatorio, ehRelatorio, round2,
  type ChaveDoDetalhe,
} from '../lib/relatorios-financeiro.ts'

let passou = 0, falhou = 0
const eq = (n: string, a: any, b: any) => {
  JSON.stringify(a) === JSON.stringify(b) ? passou++
    : (falhou++, console.log('FALHOU:', n, '\n  obtido:', JSON.stringify(a), '\n  esperado:', JSON.stringify(b)))
}
const ok = (n: string, c: boolean) => eq(n, c, true)

// ── O mês do recebimento é o do escritório ──────────────────────────────
// 20h de 31/01 em Malden (EST, UTC−5) já é 01/02 em UTC
eq('20h do dia 31 em Malden fica em janeiro', mesDoRecebimento({ received_at: '2026-02-01T01:00:00Z' }), '2026-01')
eq('o dia é o do escritório', diaDoRecebimento({ received_at: '2026-02-01T01:00:00Z' }), '2026-01-31')
eq('meia-noite e um em Malden é o dia seguinte', diaDoRecebimento({ received_at: '2026-02-01T05:01:00Z' }), '2026-02-01')
// Horário de verão (EDT, UTC−4)
eq('20h de 31/07 em Malden fica em julho', mesDoRecebimento({ received_at: '2026-08-01T00:00:00Z' }), '2026-07')
eq('data sem hora fica como está', diaDoRecebimento({ received_at: '2026-03-15' }), '2026-03-15')
eq('com fuso explícito', diaDoRecebimento({ received_at: '2026-03-01T03:00:00+00:00' }), '2026-02-28')
{
  const r = agregarFaturamento([], [{ amount: 100, received_at: '2026-02-01T01:00:00Z' }, { amount: 50, received_at: '2026-02-01T12:00:00Z' }])
  eq('o recebimento das 20h do dia 31 entra no mês certo', r.linhas.map(l => [l.mes, l.recebidoNoMes]), [['2026-01', 100], ['2026-02', 50]])
}

// ── O que falta receber de um parcelamento ──────────────────────────────
eq('com fatura: o saldo da fatura', restanteDoParcelamento({ invoice_id: 'f1', invoices: { total: 1000, paid_total: 650 }, installments: 4, paid_installments: 1, installment_amount: 250 }), 350)
eq('com fatura quitada: zero, nunca negativo', restanteDoParcelamento({ invoice_id: 'f1', invoices: { total: 1000, paid_total: 1000.5 } }), 0)
eq('com fatura e entrada não paga: a entrada está no saldo', restanteDoParcelamento({ invoice_id: 'f1', invoices: { total: 1000, paid_total: 0 }, installments: 3, installment_amount: 250, entry_amount: 250 }), 1000)
eq('sem fatura (módulo antigo): pelas parcelas', restanteDoParcelamento({ installments: 6, paid_installments: 2, installment_amount: 100.1 }), 400.4)
eq('id sem a fatura embutida: pelas parcelas', restanteDoParcelamento({ invoice_id: 'f1', invoices: null, installments: 2, paid_installments: 0, installment_amount: 10 }), 20)
{
  const r = agregarRecorrente([
    { id: 'p1', kind: 'installment', status: 'active', invoice_id: 'f1', invoices: { total: 900, paid_total: 300 }, installments: 3, paid_installments: 1, installment_amount: 300 },
    { id: 'p2', kind: 'installment', status: 'cancelled', invoice_id: 'f2', invoices: { total: 500, paid_total: 0 } },
    { id: 'c1', kind: 'monthly', status: 'active', monthly_amount: 300, billing_interval: 'quarterly' },
    { id: 'c2', kind: 'monthly', status: 'paused', monthly_amount: 100, billing_interval: 'monthly' },
  ])
  eq('a receber soma o saldo das faturas vivas', r.aReceber, 600)
  eq('trimestral entra dividido por 3 na receita mensal', r.mrr, 100)
  eq('só o ativo conta', r.ativosMensais, 1)
}

// ── O detalhe de cada linha soma o número da linha (varredura) ─────────
function sorteio(semente: number) {
  let s = semente >>> 0
  return () => { s = (s + 0x6D2B79F5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}
const CLIENTES = [{ name: 'Maria Silva' }, { name: 'João', business_name: 'Acme & Filhos LLC' }, { name: 'Ana' }, null, { business_name: '<b>X</b>' }]
const FORMAS = ['card', 'ach', 'zelle', 'check', 'cash', 'external', 'wire', 'novaforma']
const SERVICOS = [{ label: 'Bookkeeping' }, { label: 'Payroll' }, null, null]
let linhasConferidas = 0
for (let rodada = 0; rodada < 200; rodada++) {
  const r = sorteio(rodada + 1)
  const pick = <T,>(l: T[]) => l[Math.floor(r() * l.length)]
  const valor = () => round2(r() < 0.1 ? -r() * 50 : r() * 3000)
  const dia = () => `2026-${String(1 + Math.floor(r() * 12)).padStart(2, '0')}-${String(1 + Math.floor(r() * 28)).padStart(2, '0')}`
  const instante = () => { const d = dia(); return r() < 0.3 ? `${d}T${String(Math.floor(r() * 24)).padStart(2, '0')}:30:00Z` : `${d}T15:00:00+00:00` }
  const faturas = Array.from({ length: Math.floor(r() * 40) }, (_, i) => {
    const total = round2(10 + r() * 2000)
    return { id: `f${i}`, number: `INV-${i}`, issue_date: dia(), due_date: r() < 0.1 ? null : dia(), total,
             paid_total: r() < 0.4 ? total : round2(total * r()), clients: pick(CLIENTES) }
  })
  const pagamentos = Array.from({ length: Math.floor(r() * 60) }, (_, i) => ({
    id: `p${i}`, amount: Math.abs(valor()) || 1, method: pick(FORMAS), financier: r() < 0.5 ? 'Klarna' : null,
    received_at: instante(), invoice_id: `f${i % 7}`, clients: pick(CLIENTES),
  }))
  const itens = Array.from({ length: Math.floor(r() * 80) }, (_, i) => ({
    id: `i${i}`, invoice_id: `f${Math.floor(r() * 10)}`, description: pick(['Tax return', 'Discount', 'Consulting', '']),
    qty: 1 + Math.floor(r() * 3), amount: valor(), pricing_items: pick(SERVICOS),
  }))
  const hoje = '2026-09-15'

  for (const l of agregarFaturamento(faturas, pagamentos).linhas) {
    const d = detalheDoMes(faturas, pagamentos, l.mes)
    linhasConferidas++
    if (JSON.stringify(d.linha) !== JSON.stringify(l)) eq(`faturamento ${rodada} ${l.mes}: a linha do detalhe`, d.linha, l)
    const emitido = round2(d.faturas.reduce((s, f) => s + f.total, 0))
    const entrou = round2(d.pagamentos.reduce((s, p) => s + p.amount, 0))
    if (emitido !== l.emitido || entrou !== l.recebidoNoMes) eq(`faturamento ${rodada} ${l.mes}: a soma das faturas e dos recebimentos`, [emitido, entrou], [l.emitido, l.recebidoNoMes])
  }
  const rec = agregarRecebimentos(pagamentos)
  for (const l of rec.porForma) {
    const d = detalheDosRecebimentos(pagamentos, { forma: l.nome })
    linhasConferidas++
    if (d.total !== l.total || d.qtd !== l.qtd || d.pagamentos.some(p => rotuloForma(p) !== l.nome)) eq(`recebimentos ${rodada} forma ${l.nome}`, [d.total, d.qtd], [l.total, l.qtd])
  }
  for (const l of rec.porCliente) {
    const d = detalheDosRecebimentos(pagamentos, { cliente: l.nome })
    linhasConferidas++
    if (d.total !== l.total || d.qtd !== l.qtd || d.pagamentos.some(p => nomeCliente(p.clients) !== l.nome)) eq(`recebimentos ${rodada} cliente ${l.nome}`, [d.total, d.qtd], [l.total, l.qtd])
  }
  const ab = agregarAberto(faturas, hoje)
  for (const l of ab.linhas) {
    const d = detalheDoAberto(faturas, hoje, l.nome)
    linhasConferidas++
    if (JSON.stringify(d.linha) !== JSON.stringify(l)) eq(`aberto ${rodada} ${l.nome}`, d.linha, l)
    const soma = round2(d.faturas.reduce((s, f) => s + f.saldo, 0))
    if (soma !== l.total) eq(`aberto ${rodada} ${l.nome}: a soma dos saldos`, soma, l.total)
  }
  const sv = agregarServicos(itens)
  for (const l of sv.linhas) {
    const d = detalheDoServico(itens, l.nome)
    linhasConferidas++
    if (JSON.stringify(d.linha) !== JSON.stringify(l)) eq(`servicos ${rodada} ${l.nome}`, d.linha, l)
    const soma = round2(d.itens.reduce((s, it) => s + it.amount, 0))
    if (soma !== l.total || d.itens.some(it => chaveDoServico(it) !== l.nome)) eq(`servicos ${rodada} ${l.nome}: a soma dos itens`, soma, l.total)
  }
}
ok(`varredura: ${linhasConferidas} linhas, cada detalhe soma a sua linha`, linhasConferidas > 2000)

// ── O serviço: nome atual do catálogo, senão a descrição ────────────────
eq('catálogo pelo nome atual', chaveDoServico({ pricing_items: { label: 'Bookkeeping' }, description: 'Book jan' }), 'Bookkeeping')
eq('item livre pela descrição', chaveDoServico({ pricing_items: null, description: 'Consulting' }), 'Consulting')
eq('sem nada', chaveDoServico({}), '(sem descrição)')
eq('financiado leva quem financiou', rotuloForma({ method: 'external', financier: 'Klarna' }), 'Financiado (Klarna)')
eq('forma desconhecida sai como veio', rotuloForma({ method: 'novaforma' }), 'novaforma')

// ── O endereço do detalhe, ida e volta ──────────────────────────────────
const per = { from: '2026-01-01', to: '2026-03-31' }
const idaEVolta = (c: ChaveDoDetalhe) => {
  const u = new URL(hrefDoDetalhe(per, c), 'https://x')
  ok(`detalhe aponta para a rota (${c.report})`, u.pathname === '/api/billing/reports/detalhe')
  eq(`período vai junto (${c.report})`, [u.searchParams.get('from'), u.searchParams.get('to')], ['2026-01-01', '2026-03-31'])
  eq(`ida e volta: ${JSON.stringify(c)}`, pedidoDoDetalhe(k => u.searchParams.get(k)), c)
}
idaEVolta({ report: 'faturamento', mes: '2026-02' })
idaEVolta({ report: 'recebimentos', forma: 'Financiado (Klarna)' })
idaEVolta({ report: 'recebimentos', cliente: 'Acme & Filhos LLC #2 = 50%' })
idaEVolta({ report: 'aberto', cliente: 'José <script>alert(1)</script>' })
idaEVolta({ report: 'recorrente', contrato: '0a1b2c3d-1111-2222-3333-444455556666' })
idaEVolta({ report: 'servicos', servico: 'Tax return (1040) + state' })
const de = (q: string) => { const u = new URLSearchParams(q); return pedidoDoDetalhe(k => u.get(k)) }
eq('mês torto é recusado', de('report=faturamento&mes=2026-2'), null)
eq('mês ausente é recusado', de('report=faturamento'), null)
eq('forma E cliente juntos é recusado', de('report=recebimentos&forma=Zelle&cliente=Ana'), null)
eq('recebimentos sem nada é recusado', de('report=recebimentos'), null)
eq('texto vazio é recusado', de('report=servicos&servico='), null)
eq('texto longo demais é recusado', de(`report=aberto&cliente=${'x'.repeat(301)}`), null)
eq('contrato com caractere estranho é recusado', de("report=recorrente&contrato=1'or'1"), null)
eq('estornos não tem detalhe de linha', de('report=estornos'), null)
eq('relatório desconhecido é recusado', de('report=qualquer&mes=2026-01'), null)
eq('período torto não vai na URL', new URL(hrefDoDetalhe({ from: 'x', to: '2026-01-01' }, { report: 'faturamento', mes: '2026-01' }), 'https://x').searchParams.get('from'), null)
eq('fatura abre a impressão', hrefDaFatura('a b'), '/api/billing/print?id=a%20b')
eq('sem fatura, sem link', hrefDaFatura(null), null)
eq('a volta é o relatório no mesmo período', hrefDoRelatorio('servicos', per), '/api/billing/reports?report=servicos&from=2026-01-01&to=2026-03-31')
ok('ehRelatorio reconhece os seis', ['faturamento', 'recebimentos', 'aberto', 'recorrente', 'servicos', 'estornos'].every(ehRelatorio))
ok('ehRelatorio recusa o resto', !ehRelatorio('detalhe') && !ehRelatorio(null))

// ── O HTML: link só com endereço, e tudo escapado ───────────────────────
{
  const h = renderRelatorio({
    titulo: 'Teste <i>', periodo: '01/01/2026', dica: 'Clique numa linha',
    secoes: [{ colunas: [{ titulo: 'Cliente' }, { titulo: 'Total', direita: true }],
      linhas: [[{ valor: 'Ana <script>alert(1)</script>', href: hrefDoDetalhe(per, { report: 'aberto', cliente: 'Ana <script>' }) }, 10],
               [{ valor: 'Sem link', href: null }, 5], ['texto', { valor: 7, href: '/api/billing/print?id=1&x="y"' }]] }],
  })
  ok('o nome não vira HTML', !h.includes('<script>alert(1)</script>') && h.includes('Ana &lt;script&gt;alert(1)&lt;/script&gt;'))
  ok('o título é escapado', h.includes('Teste &lt;i&gt;'))
  ok('o endereço é escapado no atributo', h.includes('href="/api/billing/print?id=1&amp;x=&quot;y&quot;"'))
  eq('um link por célula com endereço', (h.match(/<a class="det"/g) || []).length, 2)
  ok('célula sem endereço sai sem link', h.includes('<td class="">Sem link</td>'))
  ok('número com link sai como dinheiro', /<a class="det" href="[^"]*">\$7\.00<\/a>/.test(h))
  ok('a dica é só da tela', h.includes('<p class="dica so-tela">Clique numa linha</p>') && h.includes('.so-tela { display:none !important; }'))
  ok('o link some na impressão', /@media print[\s\S]*?a\.det \{ border:none; \}/.test(h))
  // No celular a tabela larga rola sozinha (a página não vai para o lado); na
  // impressão a caixa de rolagem não pode cortar coluna nenhuma
  ok('toda tabela de seção fica numa caixa de rolagem', (h.match(/<div class="rolagem"><table>/g) || []).length === 1 && !/<\/table>(?!<\/div>)/.test(h.replace(/<table class="resumo">[\s\S]*?<\/table>/g, '')))
  ok('a caixa rola na tela e não corta na impressão', h.includes('.rolagem { overflow-x:auto;') && /@media print[^\n]*\.rolagem \{ overflow:visible; \}/.test(h))
}

console.log(`relatorios-financeiro: ${passou} passaram, ${falhou} falharam`)
if (falhou) process.exit(1)
