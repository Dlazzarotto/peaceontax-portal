// testes/balanco-detalhe.mts — o Balanço clicável (lib/balanco.ts: detalharLinha;
// lib/balanco-detalhe.ts: quem pode, o endereço, onde está no Banking, a página).
//
// O caso que originou: o Balanço de 12/31/2025 da Activation Church dizia
// "Transactions Awaiting Review −2,698.18" e o Banking dizia "Para revisar: 0"
// em todas as contas. O detalhe tem de (1) somar EXATAMENTE o número da linha
// — conferido numa varredura de livros aleatórios, em toda linha de todo
// Balanço —, (2) dizer onde cada lançamento da fila aparece no Banking, e
// (3) abrir só para o sócio e o gerente.

import {
  montarBalanco, detalharLinha, detalheFecha, valorDaLinhaNoBalanco, parearMovimentos, destinoNoBalanco,
  type LancamentoDoBalanco, type ContaDoBalanco, type LinhaDoBalanco, type Balanco,
} from '../lib/balanco.ts'
import {
  podeDetalharBalanco, linhaDosParametros, hrefDoDetalhe, hrefDoBalanco, ondeEstaNoBanking, htmlDoDetalhe, htmlDoErro,
  tituloDaParte, type ContaNoBanking,
} from '../lib/balanco-detalhe.ts'
import { escaparHtml } from '../lib/relatorio-barra.ts'

let passou = 0, falhou = 0
const eq = (n: string, a: any, b: any) => {
  JSON.stringify(a) === JSON.stringify(b) ? passou++
    : (falhou++, console.log('FALHOU:', n, '\n  obtido:', JSON.stringify(a), '\n  esperado:', JSON.stringify(b)))
}
const sim = (n: string, c: boolean, x = '') => (c ? passou++ : (falhou++, console.log('FALHOU:', n, x)))

const plano: Record<string, string> = {
  'Donations': 'income', 'Rent': 'expense', 'Utilities': 'expense', 'Equipment': 'asset', 'Equipment: Truck': 'asset',
  'Loans': 'liability', 'Owner Draw': 'non_pnl', 'Opening Balance Equity': 'non_pnl', 'Retained Earnings': 'non_pnl',
  'Transfer': 'non_pnl', 'Credit Card Payment': 'non_pnl',
}
type L = LancamentoDoBalanco & { id?: string; description?: string; fiscal_year?: unknown }

// ── Quem pode ─────────────────────────────────────────────────────────────
eq('sócio abre o detalhe', podeDetalharBalanco('owner'), true)
eq('gerente abre o detalhe', podeDetalharBalanco('manager'), true)
eq('assistente não abre', podeDetalharBalanco('junior'), false)
eq('sem nível não abre', podeDetalharBalanco(null), false)
eq('nível em maiúscula não abre (a lista é exata)', podeDetalharBalanco('OWNER'), false)
eq('nível vazio não abre', podeDetalharBalanco(''), false)

// ── O endereço: o que a rota do Balanço monta, a do detalhe lê igual ──────
{
  const base = { clientId: '7b7b7b7b-1111-4222-8333-000000006580', asOf: '2025-12-31', from: '2025-01-01' }
  const volta = (l: LinhaDoBalanco) => {
    const u = new URL(hrefDoDetalhe(base, l), 'http://x')
    return { caminho: u.pathname, linha: linhaDosParametros(k => u.searchParams.get(k)), cliente: u.searchParams.get('clientId'), asOf: u.searchParams.get('asOf'), from: u.searchParams.get('from') }
  }
  eq('banco: ida e volta', volta({ tipo: 'banco', id: 'a1b2-c3' }).linha, { tipo: 'banco', id: 'a1b2-c3' })
  eq('conta do plano com &, dois-pontos e acento: ida e volta', volta({ tipo: 'ativo', conta: 'Equipment: Truck & Trailer — São' }).linha,
    { tipo: 'ativo', conta: 'Equipment: Truck & Trailer — São' })
  eq('conta com espaço no fim chega igual', volta({ tipo: 'patrimonio', conta: 'Owner Draw ' }).linha, { tipo: 'patrimonio', conta: 'Owner Draw ' })
  eq('lucros: ida e volta', volta({ tipo: 'lucros' }).linha, { tipo: 'lucros' })
  eq('aguardando: ida e volta', volta({ tipo: 'aguardando' }).linha, { tipo: 'aguardando' })
  eq('sem-conta: ida e volta', volta({ tipo: 'sem-conta' }).linha, { tipo: 'sem-conta' })
  eq('o endereço leva cliente, data e o período da volta', [volta({ tipo: 'lucros' }).caminho, volta({ tipo: 'lucros' }).cliente, volta({ tipo: 'lucros' }).asOf, volta({ tipo: 'lucros' }).from],
    ['/api/bookkeeping/balance-sheet/detalhe', base.clientId, '2025-12-31', '2025-01-01'])
  eq('from que não é data não vai para o endereço', new URL(hrefDoDetalhe({ ...base, from: 'x"><script>' }, { tipo: 'lucros' }), 'http://x').searchParams.get('from'), null)
  eq('o Voltar sem histórico cai no Balanço da mesma data', hrefDoBalanco(base), `/api/bookkeeping/balance-sheet?clientId=${base.clientId}&asOf=2025-12-31&from=2025-01-01`)
  const pede = (o: Record<string, string>) => linhaDosParametros(k => o[k] ?? null)
  eq('linha desconhecida: null', pede({ linha: 'tudo' }), null)
  eq('banco sem id: null', pede({ linha: 'banco' }), null)
  eq('banco com id esquisito: null', pede({ linha: 'banco', id: "a' or 1=1" }), null)
  eq('conta do plano sem nome: null', pede({ linha: 'ativo' }), null)
  eq('conta do plano em branco: null', pede({ linha: 'passivo', conta: '   ' }), null)
  eq('conta do plano gigante: null', pede({ linha: 'patrimonio', conta: 'x'.repeat(301) }), null)
  eq('sem linha: null', pede({}), null)
}

// ── O caso: a fila que o Banking não mostra ───────────────────────────────
// Banking aberto em 2026: "Para revisar: 0". O Balanço de 12/31/2025 conta a
// fila de 2025 e de antes — de qualquer conta, com qualquer situação.
const contasAC: ContaDoBalanco[] = [
  { id: 'brt', name: 'Bank of America Braintree ...6580', type: 'checking', active: true },
  { id: 'pea', name: 'Bank of America Peabody ...8301', type: 'checking', active: true },
  { id: 'velha', name: 'Bank of America ...8301', type: 'checking', active: false },
  { id: 'disc', name: 'Capital One Discover it ...2493', type: 'credit_card', active: true },
]
const lancsAC: L[] = [
  { id: 't1', account_id: 'pea', tx_date: '2025-03-10', amount: -1200, category: 'Rent', status: 'pending', fiscal_year: 2025, description: 'RENT MARCH' },
  { id: 't2', account_id: 'velha', tx_date: '2025-01-15', amount: -500.18, category: 'Utilities', status: 'auto', fiscal_year: 2025, description: 'NATIONAL GRID' },
  { id: 't3', account_id: 'brt', tx_date: '2025-02-26', amount: -998, category: null, status: 'pending', fiscal_year: null, description: 'manual sem ano', source: 'manual' },
  { id: 't4', account_id: null, tx_date: '2024-11-30', amount: 0, category: 'Rent', status: 'categorized', fiscal_year: 2024, description: 'situação antiga' },
  { id: 't5', account_id: 'pea', tx_date: '2026-01-05', amount: -77, category: 'Rent', status: 'pending', fiscal_year: 2026, description: 'depois da data' },
  { id: 't6', account_id: 'pea', tx_date: '2025-06-01', amount: 5000, category: 'Donations', status: 'approved', fiscal_year: 2025 },
  // O pagamento do cartão em dobro na Braintree (o caso de 02/26/2025): um par, uma ponta sem par.
  { id: 'p1', account_id: 'brt', tx_date: '2025-02-26', amount: -3469.02, category: 'Credit Card Payment', status: 'approved', source: 'manual', reconciliation_id: 'rb' },
  { id: 'p2', account_id: 'brt', tx_date: '2025-02-26', amount: -3469.02, category: 'Credit Card Payment', status: 'approved', source: 'manual', reconciliation_id: 'rb' },
  { id: 'p3', account_id: 'disc', tx_date: '2025-02-26', amount: 3469.02, category: 'Credit Card Payment', status: 'approved', source: 'pdf' },
  { id: 'x1', account_id: 'pea', tx_date: '2025-04-01', amount: -2000, category: 'Transfer', status: 'pending' },
  { id: 'x2', account_id: 'brt', tx_date: '2025-04-03', amount: 2000, category: 'Transfer', status: 'approved' },
]
const concAC = [{ id: 'rb', account_id: 'brt', statement_date: '2025-12-31', ending_balance: 34251.62, status: 'completed' }]
const entradaAC = { contas: contasAC, lancamentos: lancsAC, conciliacoes: concAC, plano, corte: '2025-12-31' }
const bAC = montarBalanco(entradaAC)
const contasNoBanking = new Map<string, ContaNoBanking>(contasAC.map(c => [c.id, { nome: String(c.name), ativa: c.active !== false }]))
{
  const d = detalharLinha(entradaAC, { tipo: 'aguardando' })!
  eq('fila: os da data ou de antes, de qualquer conta e situação (não o de 2026)', d.partes[0].itens!.map(i => i.lancamento.id), ['t4', 't2', 't3', 't1'])
  eq('fila: soma = a linha do Balanço', [d.valor, bAC.aguardandoRevisao.valor], [-269818, -269818])
  sim('fila: fecha', detalheFecha(d))
  eq('fila: transferência na fila NÃO está aqui (é movimento)', d.partes[0].itens!.some(i => i.lancamento.id === 'x1'), false)
  const onde = (id: string) => ondeEstaNoBanking(lancsAC.find(l => l.id === id)!, contasNoBanking)
  eq('Banking: o pendente da conta ativa', onde('t1'), { caminho: 'Banking → 2025 → 🟠 Não reconhecidas', avisos: [] })
  eq('Banking: o reconhecido de conta desativada', onde('t2'), {
    caminho: 'Banking → 2025 → 🔵 Reconhecidas',
    avisos: ['a conta "Bank of America ...8301" está desativada (juntada a outra?): sem cartão no Banking, aparece só com "Todas as contas"'],
  })
  eq('Banking: sem ano gravado', onde('t3'), { caminho: 'Banking → Todos os anos → 🟠 Não reconhecidas', avisos: ['sem ano gravado: só aparece com "Todos os anos" no seletor'] })
  eq('Banking: situação que nenhuma aba mostra, sem conta', onde('t4'), {
    caminho: null,
    avisos: ['situação "categorized": nenhuma aba do Banking mostra este lançamento', 'sem conta bancária: não tem cartão no Banking, aparece só com "Todas as contas"'],
  })
  eq('Banking: ano gravado diferente da data', ondeEstaNoBanking({ status: 'auto', account_id: 'pea', tx_date: '2026-01-02', fiscal_year: 2025 }, contasNoBanking).avisos,
    ['gravado no ano 2025 (a data é de 2026): no seletor, só aparece em 2025'])
  eq('Banking: conta que não existe mais', ondeEstaNoBanking({ status: 'pending', account_id: 'sumiu', tx_date: '2025-01-01', fiscal_year: 2025 }, contasNoBanking).avisos,
    ['a conta deste lançamento não existe mais: aparece só com "Todas as contas"'])
  eq('Banking: sem a coluna do ano, usa o da data', ondeEstaNoBanking({ status: 'pending', account_id: 'pea', tx_date: '2025-05-05' }, contasNoBanking).caminho,
    'Banking → 2025 → 🟠 Não reconhecidas')
  eq('Banking: situação vazia', ondeEstaNoBanking({ status: null, account_id: 'pea', tx_date: '2025-05-05', fiscal_year: 2025 }, contasNoBanking).avisos[0],
    'situação "vazia": nenhuma aba do Banking mostra este lançamento')
}

// ── A conta bancária: o saldo do extrato e o que soma por cima ────────────
{
  const d = detalharLinha(entradaAC, { tipo: 'banco', id: 'brt' })!
  eq('Braintree: o saldo da conciliação, nada depois, e o manual NÃO conciliado por cima', d.partes.map(p => [p.chave, p.valor]),
    [['referencia', 3425162], ['depois', 0], ['por-cima', -99800]])
  eq('Braintree: por cima, só o manual fora de conciliação', d.partes[2].itens!.map(i => i.lancamento.id), ['t3'])
  eq('Braintree: o manual conciliado e o do banco estão DENTRO do saldo (não somam de novo)', d.partes[0].dentroDaReferencia, 3)
  eq('Braintree: o valor é o da linha do Balanço', [d.valor, valorDaLinhaNoBalanco(bAC, { tipo: 'banco', id: 'brt' })], [3325362, 3325362])
  sim('Braintree: fecha', detalheFecha(d))
  const p = detalharLinha(entradaAC, { tipo: 'banco', id: 'pea' })!
  eq('Peabody sem saldo do extrato: só os lançamentos até a data', p.partes.map(x => [x.chave, x.valor, x.itens!.length]), [['lancamentos', 180000, 3]])
  eq('Peabody: a de 2026 fica fora', p.partes[0].itens!.some(i => i.lancamento.id === 't5'), false)
  const c = detalharLinha(entradaAC, { tipo: 'banco', id: 'disc' })!
  eq('cartão: no sinal do Balanço (dívida positiva; pagamento diminui)', [c.sinal, c.valor, c.partes[0].itens![0].valor], [-1, -346902, -346902])
  eq('cartão: o valor é o da linha do Balanço', c.valor, valorDaLinhaNoBalanco(bAC, { tipo: 'banco', id: 'disc' }))
  eq('conta que não é do cliente: null', detalharLinha(entradaAC, { tipo: 'banco', id: 'outra' }), null)
  eq('conta que não é do cliente: o Balanço também não tem', valorDaLinhaNoBalanco(bAC, { tipo: 'banco', id: 'outra' }), null)
}

// ── O Retained Earnings: as cinco partes, e a ponta sem par ───────────────
{
  const d = detalharLinha(entradaAC, { tipo: 'lucros' })!
  eq('RE: as partes, na ordem', d.partes.map(p => p.chave), ['anteriores', 'conta-de-lucros', 'abertura-contas', 'abertura-plano', 'sem-par'])
  eq('RE: soma = a linha do Balanço', [d.valor, bAC.lucrosAcumulados], [bAC.lucrosAcumulados, bAC.lucrosAcumulados])
  sim('RE: fecha', detalheFecha(d))
  const semPar = d.partes.find(p => p.chave === 'sem-par')!
  eq('RE: o pagamento em dobro é a ponta sem par (o par se anula)', semPar.itens!.map(i => i.lancamento.id), ['p2'])
  eq('RE: a transferência entre contas em 2 dias forma par', semPar.pareados, 4)
  eq('RE: a ponta sem par vale o dobro', semPar.valor, -346902)
  const ab = d.partes.find(p => p.chave === 'abertura-contas')!
  eq('RE: a abertura da Braintree (deduzida do saldo conciliado) aparece com a conta', ab.subtotais!.map(s => [s.contaId, s.valor]), [['brt', 3425162 + 346902 * 2 - 200000]])
}

// ── Conta do plano: o nome sem espaço nas pontas, como a linha que se vê ──
{
  const contas: ContaDoBalanco[] = [{ id: 'a', name: 'Checking', type: 'checking' }]
  const lancs: L[] = [
    { id: 'd1', account_id: 'a', tx_date: '2025-01-02', amount: -300, category: 'Owner Draw', status: 'approved' },
    { id: 'd2', account_id: 'a', tx_date: '2025-01-03', amount: -200, category: 'Owner Draw ', status: 'approved' },
    { id: 'd3', account_id: 'a', tx_date: '2025-01-04', amount: -40, category: 'Owner Draw  ', status: 'approved' },
    { id: 'e1', account_id: 'a', tx_date: '2025-02-01', amount: -9000, category: 'Equipment: Truck', status: 'approved' },
    { id: 'e2', account_id: 'a', tx_date: '2025-03-01', amount: 1000, category: 'Equipment', status: 'reviewed' },
    { id: 'l1', account_id: 'a', tx_date: '2025-02-01', amount: 20000, category: 'Loans', status: 'approved' },
    { id: 'o1', account_id: 'a', tx_date: '2024-12-31', amount: 700, category: 'Opening Balance Equity', status: 'approved' },
    { id: 'r1', account_id: 'a', tx_date: '2024-12-31', amount: -50, category: 'Retained Earnings', status: 'approved' },
    { id: 'r2', account_id: 'a', tx_date: '2024-12-30', amount: -7, category: 'retained earnings', status: 'approved' },
    { id: 'n1', account_id: null, tx_date: '2025-05-01', amount: 42, category: 'Donations', status: 'approved' },
  ]
  // O plano com a mesma conta escrita com espaço no fim: a linha que se vê
  // ("Owner Draw") junta as duas, e o detalhe tem de juntar igual.
  const planoComEspaco = { ...plano, 'Owner Draw ': 'non_pnl' }
  const ent = { contas, lancamentos: lancs, plano: planoComEspaco, corte: '2025-12-31' }
  const b = montarBalanco(ent)
  const confere = (l: LinhaDoBalanco) => {
    const d = detalharLinha(ent, l)
    return d ? [d.valor, valorDaLinhaNoBalanco(b, l), detalheFecha(d), d.partes[0]?.itens?.map(i => i.lancamento.id)] : null
  }
  eq('patrimônio: "Owner Draw" junta a do plano com espaço no fim', confere({ tipo: 'patrimonio', conta: 'Owner Draw' }), [-50000, -50000, true, ['d1', 'd2']])
  eq('nome fora do plano é despesa, no P&L e no Balanço (não é "Owner Draw")', destinoNoBalanco(lancs.find(l => l.id === 'd3')!, planoComEspaco, '2025-01-01'),
    { tipo: 'resultado', anterior: false })
  eq('"retained earnings" fora do plano também é despesa (do ano anterior)', destinoNoBalanco(lancs.find(l => l.id === 'r2')!, planoComEspaco, '2025-01-01'),
    { tipo: 'resultado', anterior: true })
  eq('ativo: a sub-conta', confere({ tipo: 'ativo', conta: 'Equipment: Truck' }), [900000, 900000, true, ['e1']])
  eq('ativo: a mãe ("Equipment - Other") — o que voltou subtrai', confere({ tipo: 'ativo', conta: 'Equipment' }), [-100000, -100000, true, ['e2']])
  eq('passivo: o empréstimo', confere({ tipo: 'passivo', conta: 'Loans' }), [2000000, 2000000, true, ['l1']])
  eq('sem conta bancária', confere({ tipo: 'sem-conta' }), [4200, 4200, true, ['n1']])
  eq('Opening Balance Equity compõe o RE: não abre como patrimônio', detalharLinha(ent, { tipo: 'patrimonio', conta: 'Opening Balance Equity' }), null)
  eq('Retained Earnings (em minúscula) compõe o RE: não abre como patrimônio', detalharLinha(ent, { tipo: 'patrimonio', conta: ' Retained Earnings' }), null)
  const re = detalharLinha(ent, { tipo: 'lucros' })!
  eq('RE: a conta Retained Earnings do plano e a de abertura entram nas partes delas',
    [re.partes.find(p => p.chave === 'conta-de-lucros')!.valor, re.partes.find(p => p.chave === 'abertura-plano')!.valor], [-5000, 70000])
  eq('RE: = Balanço', re.valor, b.lucrosAcumulados)
  eq('conta do plano que não está no Balanço: zero, e fecha', confere({ tipo: 'passivo', conta: 'Nada' }), [0, 0, true, []])
}

// ── Pareamento das transferências ─────────────────────────────────────────
{
  const m = (account_id: string | null, tx_date: string, amount: number) => ({ account_id, tx_date, amount })
  eq('par em outra conta, no mesmo dia', parearMovimentos([m('a', '2025-01-01', -100), m('b', '2025-01-01', 100)]), { semPar: [], pareados: 2 })
  eq('par a 7 dias: forma', parearMovimentos([m('a', '2025-01-01', -100), m('b', '2025-01-08', 100)]).semPar, [])
  eq('a 8 dias: não forma', parearMovimentos([m('a', '2025-01-01', -100), m('b', '2025-01-09', 100)]).semPar, [0, 1])
  eq('mesma conta: só na segunda passada (estorno)', parearMovimentos([m('a', '2025-01-01', -100), m('a', '2025-01-02', 100)]).pareados, 2)
  eq('a outra conta tem preferência sobre a mesma conta', parearMovimentos([m('a', '2025-01-01', -100), m('a', '2025-01-01', 100), m('b', '2025-01-03', 100)]).semPar, [1])
  eq('o par mais próximo na data', parearMovimentos([m('a', '2025-01-05', -100), m('b', '2025-01-01', 100), m('b', '2025-01-06', 100)]).semPar, [1])
  eq('valor zero não aparece', parearMovimentos([m('a', '2025-01-01', 0)]), { semPar: [], pareados: 0 })
  eq('em dobro: um par e uma sobra', parearMovimentos([m('brt', '2025-02-26', -3469.02), m('brt', '2025-02-26', -3469.02), m('disc', '2025-02-26', 3469.02)]).semPar, [1])
  eq('centavos: 0.1 + 0.2 não engana o par', parearMovimentos([m('a', '2025-01-01', -0.3), m('b', '2025-01-01', 0.1 + 0.2)]).semPar, [])
}

// ── Varredura: em todo Balanço, toda linha abre no número dela ────────────
{
  let semente = 20261129
  const sorte = () => { semente = (semente * 1103515245 + 12345) % 2147483648; return semente / 2147483648 }
  const escolha = <T,>(xs: readonly T[]) => xs[Math.floor(sorte() * xs.length)]
  const categorias = [...Object.keys(plano), 'Conta Nova', null, 'Loans: Banco X', 'Owner Draw ', ' Equipment', 'opening balance equity', 'Transfer: Poupança']
  const status = ['approved', 'reviewed', 'pending', 'auto', 'excluded', null, 'categorized']
  const origens = ['plaid', 'csv', 'manual', 'quickbooks', 'recebimento', null]
  let linhas = 0, falhas = 0, cruzadas = 0
  const exemplo: string[] = []
  for (let rodada = 0; rodada < 300; rodada++) {
    const contas: ContaDoBalanco[] = [
      { id: 'a', name: 'A', type: 'checking', current_balance: sorte() < 0.5 ? Math.round(sorte() * 1e6) / 100 : null, balance_as_of: '2025-06-01T12:00:00Z' },
      { id: 'b', name: 'B', type: escolha(['savings', 'credit_card', 'credit']), current_balance: sorte() < 0.5 ? Math.round(sorte() * 1e5) / 100 : null, balance_as_of: '2024-09-30T23:00:00Z', active: sorte() < 0.8 },
    ]
    const lancs: L[] = []
    const n = Math.floor(sorte() * 70)
    for (let i = 0; i < n; i++) {
      const mes = 1 + Math.floor(sorte() * 12), d = 1 + Math.floor(sorte() * 28)
      lancs.push({
        id: `t${i}`,
        account_id: escolha(['a', 'b', 'b', 'a', null, 'sumiu']),
        tx_date: `${escolha([2023, 2024, 2025])}-${String(mes).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
        // Às vezes o par exato de uma transferência anterior (para exercitar o pareamento)
        amount: lancs.length && sorte() < 0.15 ? -Number(lancs[lancs.length - 1].amount) : Math.round((sorte() - 0.5) * 2e5) / 100,
        balance: sorte() < 0.3 ? Math.round((sorte() - 0.3) * 1e6) / 100 : null,
        category: escolha(categorias), status: escolha(status), source: escolha(origens),
        reconciliation_id: escolha([null, null, 'rc', 'rand', 'sumiu']),
      })
    }
    const conc = sorte() < 0.3 ? [
      { id: 'rc', account_id: 'a', statement_date: escolha(['2024-06-30', '2025-01-31']), ending_balance: Math.round(sorte() * 1e5) / 100, status: 'completed' },
      { id: 'rand', account_id: 'a', statement_date: '2024-12-31', ending_balance: 0, status: 'in_progress' },
    ] : []
    const corte = escolha(['2023-12-31', '2024-06-30', '2024-12-31', '2025-03-15'])
    const ent = { contas, lancamentos: lancs, plano, corte, conciliacoes: conc }
    const b: Balanco = montarBalanco(ent)
    const pedidas: LinhaDoBalanco[] = [
      ...contas.map(c => ({ tipo: 'banco' as const, id: c.id })),
      { tipo: 'sem-conta' }, { tipo: 'lucros' }, { tipo: 'aguardando' },
      ...b.outrosAtivos.map(x => ({ tipo: 'ativo' as const, conta: x.conta })),
      ...b.outrosPassivos.map(x => ({ tipo: 'passivo' as const, conta: x.conta })),
      ...b.patrimonio.map(x => ({ tipo: 'patrimonio' as const, conta: x.conta })),
    ]
    let somaDosItensDaFila = 0
    for (const l of pedidas) {
      linhas++
      const d = detalharLinha(ent, l)
      const v = valorDaLinhaNoBalanco(b, l)
      if (!d || v === null || d.valor !== v || !detalheFecha(d)) {
        falhas++
        if (exemplo.length < 3) exemplo.push(`${rodada} ${JSON.stringify(l)} detalhe=${d?.valor} balanço=${v}`)
      }
      if (l.tipo === 'aguardando' && d) somaDosItensDaFila = d.partes[0].itens!.length
    }
    // A contagem da fila do Balanço é a quantidade de itens do detalhe.
    if (somaDosItensDaFila !== b.aguardandoRevisao.quantidade) cruzadas++
    // Toda linha de valor do Balanço tem a soma do seu detalhe: o ATIVO é a soma das linhas do ativo.
    const somaAtivo = b.bancos.reduce((s, x) => s + (detalharLinha(ent, { tipo: 'banco', id: x.id! })?.valor ?? NaN), 0)
      + (detalharLinha(ent, { tipo: 'sem-conta' })?.valor ?? NaN)
      + b.outrosAtivos.reduce((s, x) => s + (detalharLinha(ent, { tipo: 'ativo', conta: x.conta })?.valor ?? NaN), 0)
    if (somaAtivo !== b.totais.ativo) cruzadas++
  }
  eq(`varredura: ${linhas} linhas em 300 Balanços — todo detalhe soma o número da linha`, falhas, 0)
  if (exemplo.length) console.log(exemplo.join('\n'))
  eq('varredura: a fila do detalhe tem a contagem do Balanço, e o ativo é a soma dos detalhes', cruzadas, 0)
}

// ── Uma só definição: o detalhe usa a destinoNoBalanco do Balanço ─────────
eq('destino: transferência na fila é movimento (regra do motor)', destinoNoBalanco({ tx_date: '2025-01-01', amount: 1, category: 'Transfer', status: 'pending' }, plano, '2025-01-01'), { tipo: 'movimento' })
eq('destino: resultado de antes do ano é anterior', destinoNoBalanco({ tx_date: '2024-12-31', amount: 1, category: 'Rent', status: 'approved' }, plano, '2025-01-01'), { tipo: 'resultado', anterior: true })
eq('destino: situação desconhecida é fila', destinoNoBalanco({ tx_date: '2025-01-01', amount: 1, category: 'Rent', status: 'categorized' }, plano, '2025-01-01'), { tipo: 'aguardando' })

// ── A página escapa o que vem do banco ────────────────────────────────────
{
  const perigo = '<script>alert(1)</script>'
  const contas: ContaDoBalanco[] = [{ id: 'a', name: `Conta ${perigo}`, type: 'checking' }]
  const lancs: L[] = [
    { id: 'z1', account_id: 'a', tx_date: '2025-01-02', amount: -10, category: `Rent"><img src=x onerror=alert(1)>`, status: 'pending', description: perigo, fiscal_year: 2025 },
  ]
  const ent = { contas, lancamentos: lancs, plano, corte: '2025-12-31' }
  const barra = { css: '.b{}', html: '<div class="barra-relatorio"></div>' }
  const pg = (l: LinhaDoBalanco) => htmlDoDetalhe({
    empresa: `Empresa ${perigo}`, corte: '2025-12-31', detalhe: detalharLinha(ent, l)!,
    contas: new Map([['a', { nome: `Conta ${perigo}`, ativa: true }]]),
    hrefDoAno: (ano: number) => `/api/bookkeeping/pnl?x="${ano}`, hrefDaConta: (id: string) => `/x?id=${id}&"`,
    meta: '<meta name="viewport" content="width=device-width, initial-scale=1">', barra, agora: new Date('2026-11-29T12:00:00Z'),
  })
  for (const l of [{ tipo: 'aguardando' }, { tipo: 'banco', id: 'a' }, { tipo: 'lucros' }] as LinhaDoBalanco[]) {
    const h = pg(l)
    sim(`página (${l.tipo}): nenhum <script> nem atributo vindo do banco`, !h.includes(perigo) && !h.includes('<img src=x') && !/href="[^"]*"[^ >]/.test(h.replace(/&quot;/g, '')), h.slice(0, 300))
    sim(`página (${l.tipo}): o nome escapado aparece`, h.includes(escaparHtml(`Empresa ${perigo}`)))
    sim(`página (${l.tipo}): viewport e barra`, h.includes('name="viewport"') && h.includes('barra-relatorio'))
    sim(`página (${l.tipo}): a soma confere (✓)`, h.includes(' ✓</span>'))
  }
  sim('página da fila: diz onde está no Banking', pg({ tipo: 'aguardando' }).includes('Banking → 2025 → 🟠 Não reconhecidas'))
  const erro = htmlDoErro('Só o sócio e o gerente', `x ${perigo}`, '<meta>', barra)
  sim('página de erro escapa', !erro.includes(perigo) && erro.includes(escaparHtml(perigo)))
  eq('título da parte "depois" diz a data do extrato', tituloDaParte({ chave: 'depois', valor: 0, itens: [] },
    { linha: { tipo: 'banco', id: 'a' }, conta: { id: 'a', nome: 'A', cartao: false, saldo: 0, abertura: 0, referencia: { data: '2025-10-31', saldo: 0, fonte: 'conciliacao' }, estimativa: null } }, '2025-12-31'),
    'Lançamentos depois de 10/31/2025, até 12/31/2025')
}

console.log(`balanco-detalhe: ${passou} passaram, ${falhou} falharam`)
if (falhou) process.exit(1)
