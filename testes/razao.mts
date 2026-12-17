// testes/razao.mts — o lançamento de diário (lib/razao.ts) e como ele entra
// no P&L e no Balanço (lib/balanco.ts, lib/grupo-do-resultado.ts).
//
// O que não se confere lendo: que o valor digitado vira o centavo certo, que
// o lançamento que não fecha é recusado com a diferença, que o estorno anula
// ao centavo, que a linha do diário entra no Balanço SEM perna de banco (não
// vira "Transactions Without a Bank Account" nem mexe no caixa) — e que, com
// depreciação, abertura e baixa de bem dentro, o Balanço fecha SEMPRE.

import {
  centavosDoTexto, valorEmDolar, validarLancamento, linhasDoEstorno, movimentoDaLinha, lancamentoVivo,
  mensagemDoRazao, podeLancarNoRazao, dataMaximaDoRazao, contaForaDoDiario, CONTAS_FORA_DO_DIARIO, LINHAS_MAXIMAS, ORIGEM_DO_DIARIO,
  TIPOS_DE_LANCAMENTO, ROTULO_DO_TIPO,
  type LinhaDoDiario, type ContaNoPlano, type LinhaGravada,
} from '../lib/razao.ts'
import {
  montarBalanco, detalharLinha, detalheFecha, valorDaLinhaNoBalanco, temPernaDeBanco,
  type LancamentoDoBalanco, type ContaDoBalanco,
} from '../lib/balanco.ts'
import { somarPorConta, secoesDoResultado, totaisDoResultado } from '../lib/grupo-do-resultado.ts'
import { CONTAS_DO_SISTEMA } from '../lib/plano-de-contas.ts'
import { linhasDaDepreciacao, linhasDaAbertura, linhasDaBaixa, mesDoTexto, type BemDoCadastro, type LinhaLancadaDoBem } from '../lib/depreciacao.ts'

let passou = 0, falhou = 0
const eq = (n: string, a: any, b: any) => {
  JSON.stringify(a) === JSON.stringify(b) ? passou++
    : (falhou++, console.log('FALHOU:', n, '\n  obtido:', JSON.stringify(a), '\n  esperado:', JSON.stringify(b)))
}
const ok = (n: string, c: boolean) => eq(n, c, true)

// ── O valor digitado ─────────────────────────────────────────────────────
{
  const casos: [unknown, number | null][] = [
    ['1,234.56', 123456], ['$1234.5', 123450], ['  12 ', 1200], ['0.07', 7], ['1,000,000.00', 100000000],
    [1234.56, 123456], [0.1 + 0.2, 30], [19.99, 1999], [0, 0],
    ['-5', null], [-5, null], ['1.234', null], [1.234, null], ['abc', null], ['', null], [null, null],
    ['1,23.00', null], ['12.', null], [Number.NaN, null], [Number.POSITIVE_INFINITY, null], ['1e3', null],
  ]
  for (const [v, c] of casos) eq(`valor digitado ${JSON.stringify(v)}`, centavosDoTexto(v), c)
  eq('centavos em dólar', [valorEmDolar(123456), valorEmDolar(5), valorEmDolar(0)], ['1,234.56', '0.05', '0.00'])
}

// ── Quem lança ───────────────────────────────────────────────────────────
{
  eq('quem lança: sócio e gerente', ['owner', 'manager', 'junior', '', null, 'firm'].map(podeLancarNoRazao), [true, true, false, false, false, false])
  eq('contas do sistema fora do diário: as mesmas de CONTAS_DO_SISTEMA', [...CONTAS_FORA_DO_DIARIO].sort(), Object.keys(CONTAS_DO_SISTEMA).sort())
  ok('contas do sistema: transferência e cartão estão lá', CONTAS_FORA_DO_DIARIO.includes('Transfer') && CONTAS_FORA_DO_DIARIO.includes('Credit Card Payment'))
  eq('fora do diário: a do sistema e a sub-conta dela', ['Transfer', ' Transfer ', 'Transfer: Banco X', 'Credit Card Payment:Visa', 'Transfers', 'Rent: Transfer', 'Equipment'].map(contaForaDoDiario), [true, true, true, true, false, false, false])
  eq('tipos: lista fechada com rótulo', TIPOS_DE_LANCAMENTO.every(t => ROTULO_DO_TIPO[t].length > 3), true)
  eq('data máxima: o fim do mês de hoje', [dataMaximaDoRazao('2026-12-17'), dataMaximaDoRazao('2028-02-01')], ['2026-12-31', '2028-02-29'])
}

// ── A validação do lançamento ────────────────────────────────────────────
const plano = new Map<string, ContaNoPlano>([
  ['Equipment', { kind: 'asset', active: true }],
  ['Accumulated Depreciation', { kind: 'asset', active: true }],
  ['Depreciation Expense', { kind: 'expense', active: true }],
  ['Opening Balance Equity', { kind: 'non_pnl', active: true }],
  ['Loan Payable', { kind: 'liability', active: true }],
  ['Old Account', { kind: 'expense', active: false }],
  ['Transfer', { kind: 'non_pnl', active: true }],
  ['Credit Card Payment', { kind: 'non_pnl', active: true }],
])
{
  const L = (conta: string, debito: number, credito: number, extra: Partial<LinhaDoDiario> = {}): LinhaDoDiario => ({ conta, debito, credito, ...extra })
  const pedido = (p: Partial<{ data: string; memo: string; motivo: string; linhas: LinhaDoDiario[] }> = {}) => ({
    data: '2025-12-31', memo: 'Depreciação 2025', motivo: 'Fechamento do ano',
    linhas: [L('Depreciation Expense', 120000, 0), L('Accumulated Depreciation', 0, 120000)], ...p,
  })
  const v = (p: Parameters<typeof pedido>[0] = {}) => validarLancamento(pedido(p), plano, { hoje: '2026-12-17' })
  const r = v()
  eq('válido: total e linhas', r.ok ? [r.total, r.linhas.length, r.linhas[0].memo, r.linhas[0].bemId, r.linhas[0].papel] : r, [120000, 2, null, null, null])
  const tresLinhas = v({ linhas: [L('Equipment', 500000, 0), L('Loan Payable', 0, 400000), L('Opening Balance Equity', 0, 100000)] })
  eq('válido: três linhas', tresLinhas.ok && tresLinhas.total, 500000)
  const comEspaco = v({ linhas: [L(' Depreciation Expense ', 100, 0, { memo: '  m  ' }), L('Accumulated Depreciation', 0, 100)] })
  eq('a conta e o memo da linha sem espaço nas pontas', comEspaco.ok ? [comEspaco.linhas[0].conta, comEspaco.linhas[0].memo] : comEspaco, ['Depreciation Expense', 'm'])
  const casos: [string, Parameters<typeof pedido>[0], RegExp][] = [
    ['data torta', { data: '2025-02-30' }, /Data/],
    ['data antiga', { data: '1989-12-31' }, /Data/],
    ['depois do fim do mês de hoje', { data: '2027-01-01' }, /fim do mês de hoje/],
    ['sem histórico', { memo: '   ' }, /histórico/],
    ['histórico longo', { memo: 'x'.repeat(301) }, /300/],
    ['motivo curto', { motivo: 'ok' }, /motivo/],
    ['uma linha só', { linhas: [L('Equipment', 1, 0)] }, /duas linhas/],
    ['linhas demais', { linhas: Array.from({ length: LINHAS_MAXIMAS + 1 }, (_, i) => L('Equipment', i % 2 ? 0 : 1, i % 2 ? 1 : 0)) }, /demais/],
    ['sem conta', { linhas: [L('', 100, 0), L('Equipment', 0, 100)] }, /Linha 1: escolha a conta/],
    ['conta fora do plano', { linhas: [L('Equipment', 100, 0), L('Nao Existe', 0, 100)] }, /Linha 2: a conta "Nao Existe" não está/],
    ['conta desativada', { linhas: [L('Old Account', 100, 0), L('Equipment', 0, 100)] }, /desativada/],
    ['conta do sistema: Transfer', { linhas: [L('Transfer', 100, 0), L('Equipment', 0, 100)] }, /conta do sistema/],
    ['conta do sistema: cartão', { linhas: [L('Equipment', 100, 0), L('Credit Card Payment', 0, 100)] }, /conta do sistema/],
    ['sub-conta do sistema', { linhas: [L('Equipment', 100, 0), L('Transfer: Banco X', 0, 100)] }, /conta do sistema/],
    // as três linhas fecham entre si (200 × 200): só a regra da linha recusa
    ['débito e crédito na mesma linha', { linhas: [L('Equipment', 100, 100), L('Loan Payable', 0, 100), L('Accumulated Depreciation', 100, 0)] }, /^Linha 1: preencha o débito OU o crédito/],
    ['linha zerada', { linhas: [L('Equipment', 0, 0), L('Loan Payable', 0, 0)] }, /débito OU o crédito/],
    ['negativo', { linhas: [L('Equipment', -100, 0), L('Loan Payable', 0, -100)] }, /valor inválido/],
    ['quebrado (não é centavo)', { linhas: [L('Equipment', 100.5, 0), L('Loan Payable', 0, 100.5)] }, /valor inválido/],
    ['acima do teto', { linhas: [L('Equipment', 10_000_000_001, 0), L('Loan Payable', 0, 10_000_000_001)] }, /100 milhões/],
    ['papel desconhecido', { linhas: [L('Equipment', 100, 0, { papel: 'inventado' as any }), L('Loan Payable', 0, 100)] }, /papel/],
    ['não fecha, com a diferença', { linhas: [L('Equipment', 100000, 0), L('Loan Payable', 0, 99999)] }, /\(1,000\.00\)[\s\S]*\(999\.99\)[\s\S]*por 0\.01/],
  ]
  for (const [n, p, re] of casos) {
    const x = v(p)
    ok(`recusa: ${n}`, !x.ok && re.test(x.erro))
  }
  // A prévia da tela valida antes de o quadro pedir o motivo: sem motivo, o resto vale igual.
  const previa = (p: Parameters<typeof pedido>[0]) => validarLancamento(pedido(p), plano, { hoje: '2026-12-17', conferirMotivo: false })
  eq('prévia sem motivo: aceita', previa({ motivo: '' }).ok, true)
  ok('prévia sem motivo: o resto continua recusando', !previa({ motivo: '', linhas: [L('Equipment', 100000, 0), L('Loan Payable', 0, 99999)] }).ok)
  ok('prévia: motivo longo não importa', previa({ motivo: 'x'.repeat(900) }).ok)
  // A rota não passa a opção: sem ela, o motivo é conferido.
  ok('sem a opção: motivo vazio recusa', !v({ motivo: '' }).ok)
  ok('com a opção ligada de propósito: confere', !validarLancamento(pedido({ motivo: '' }), plano, { hoje: '2026-12-17', conferirMotivo: true }).ok)
}

// ── O estorno ────────────────────────────────────────────────────────────
{
  const linhas: LinhaDoDiario[] = [
    { conta: 'Depreciation Expense', debito: 1000, credito: 0, bemId: 'b1', papel: 'despesa', memo: 'x' },
    { conta: 'Accumulated Depreciation', debito: 0, credito: 1000, bemId: 'b1', papel: 'acumulada', memo: 'x' },
  ]
  const e = linhasDoEstorno(linhas)
  eq('estorno: lados trocados, mesma conta, bem e papel', e, [
    { conta: 'Depreciation Expense', debito: 0, credito: 1000, bemId: 'b1', papel: 'despesa', memo: 'x' },
    { conta: 'Accumulated Depreciation', debito: 1000, credito: 0, bemId: 'b1', papel: 'acumulada', memo: 'x' },
  ])
  eq('estorno do estorno volta ao original', linhasDoEstorno(e), linhas)
  const soma = (ls: LinhaDoDiario[], conta: string) => ls.filter(l => l.conta === conta).reduce((s, l) => s + l.credito - l.debito, 0)
  eq('original + estorno = zero em cada conta', ['Depreciation Expense', 'Accumulated Depreciation'].map(c => soma([...linhas, ...e], c)), [0, 0])
  eq('vivo: o estornado e o estorno não valem', [
    lancamentoVivo({ tipo: 'depreciacao', estornado_por: null }),
    lancamentoVivo({ tipo: 'depreciacao', estornado_por: 'x' }),
    lancamentoVivo({ tipo: 'estorno', estornado_por: null }),
  ], [true, false, false])
}

// ── A linha do diário no livro ───────────────────────────────────────────
{
  const g: LinhaGravada = { id: 'l1', entry_id: 'e1', data: '2025-12-31', conta: 'Depreciation Expense', debito: '1200.00', credito: '0', memo: null }
  const m = movimentoDaLinha(g, { id: 'e1', numero: 7, memo: 'Depreciação 2025', tipo: 'depreciacao' })
  eq('movimento: débito vira valor negativo (despesa que sai)', [m.amount, m.category, m.status, m.source, m.account_id], [-1200, 'Depreciation Expense', 'approved', 'diario', null])
  eq('movimento: id, data, ano e histórico', [m.id, m.tx_date, m.fiscal_year, m.description], ['diario:l1', '2025-12-31', 2025, 'Journal #7 — Depreciação 2025'])
  eq('movimento: aponta o lançamento', m.lancamento, { id: 'e1', numero: 7, tipo: 'depreciacao' })
  const c = movimentoDaLinha({ ...g, id: 'l2', conta: 'Accumulated Depreciation', debito: 0, credito: 1200, memo: 'Laptop' }, { id: 'e1', numero: 7, memo: 'Depreciação 2025', tipo: 'depreciacao' })
  eq('movimento: crédito vira positivo; o memo da linha vence', [c.amount, c.description], [1200, 'Journal #7 — Laptop'])
  eq('movimento: sem cabeçalho não inventa número', movimentoDaLinha({ ...g, data: '2025-12-31T00:00:00+00:00' }).description, 'Journal #?')
  eq('movimento: o estorno se lê como estorno, não como o original', movimentoDaLinha({ ...g, memo: 'Depreciation: Van' }, { id: 'e2', numero: 8, memo: 'Reversal of #7 — Depreciação 2025', tipo: 'estorno' }).description, 'Journal #8 — Reversal of #7 — Depreciação 2025')
  eq('movimento: data cortada no dia', movimentoDaLinha({ ...g, data: '2025-12-31T00:00:00+00:00' }).tx_date, '2025-12-31')
  eq('movimento: centavo exato (0.1 + 0.2)', movimentoDaLinha({ ...g, debito: 0.1 + 0.2 }).amount, -0.3)
  ok('sem perna de banco: só a origem do diário', !temPernaDeBanco({ source: ORIGEM_DO_DIARIO }) && temPernaDeBanco({ source: 'manual' }) && temPernaDeBanco({ source: null }) && temPernaDeBanco({ source: 'plaid' }))
  eq('mensagens: conhecida e desconhecida', [mensagemDoRazao('conta_inativa', { conta: 'X' }), mensagemDoRazao('zzz')], ['A conta "X" está desativada no plano de contas.', 'Recusado pelo banco: zzz.'])
}

// ── No Balanço e no P&L ──────────────────────────────────────────────────
const planoDoBalanco: Record<string, string> = {
  'Sales': 'income', 'Rent': 'expense', 'Depreciation Expense': 'expense', 'Gain (Loss) on Sale of Assets': 'other_income',
  'Equipment': 'asset', 'Vehicles': 'asset', 'Accumulated Depreciation': 'asset', 'Loan Payable': 'liability',
  'Owner Draw': 'non_pnl', 'Opening Balance Equity': 'non_pnl', 'Retained Earnings': 'non_pnl', 'Transfer': 'non_pnl', 'Credit Card Payment': 'non_pnl',
}
let seqLinha = 0
/** As linhas de um lançamento, como o servidor as devolve ao livro. */
const doDiario = (data: string, numero: number, linhas: readonly { conta: string; debito: number; credito: number; memo?: string | null }[]) =>
  linhas.map(l => movimentoDaLinha({ id: `j${++seqLinha}`, entry_id: `e${numero}`, data, conta: l.conta, debito: l.debito / 100, credito: l.credito / 100, memo: l.memo ?? null }, { id: `e${numero}`, numero, memo: `Lançamento ${numero}`, tipo: 'manual' }))

{
  const contas: ContaDoBalanco[] = [{ id: 'a', name: 'Checking', type: 'checking' }]
  const banco: LancamentoDoBalanco[] = [
    { account_id: 'a', tx_date: '2024-03-01', amount: 20000, category: 'Sales', status: 'approved' },
    { account_id: 'a', tx_date: '2024-04-10', amount: -6000, category: 'Equipment', status: 'approved' },
    { account_id: 'a', tx_date: '2025-02-01', amount: -1500, category: 'Rent', status: 'approved' },
  ]
  // Depreciação de 2024 (8 meses) e de 2025 do equipamento de $6,000 em 60 meses.
  const diario = [
    ...doDiario('2024-12-31', 1, [{ conta: 'Depreciation Expense', debito: 80000, credito: 0 }, { conta: 'Accumulated Depreciation', debito: 0, credito: 80000 }]),
    ...doDiario('2025-12-31', 2, [{ conta: 'Depreciation Expense', debito: 120000, credito: 0 }, { conta: 'Accumulated Depreciation', debito: 0, credito: 120000 }]),
  ]
  const sem = montarBalanco({ contas, lancamentos: banco, plano: planoDoBalanco, corte: '2025-12-31' })
  const com = montarBalanco({ contas, lancamentos: [...banco, ...diario], plano: planoDoBalanco, corte: '2025-12-31' })
  eq('com o diário o Balanço fecha', [com.fecha, com.totais.ativo === com.totais.passivoEPatrimonio], [true, true])
  eq('o caixa não muda (o diário não passa pelo banco)', com.bancos, sem.bancos)
  eq('não vira "Transactions Without a Bank Account"', com.semConta, { quantidade: 0, valor: 0 })
  // Mesmo que uma linha do diário chegasse com conta bancária, ela não é dinheiro
  // no banco. (Só UMA linha: as duas de um lançamento somam zero e se anulariam.)
  const comConta = montarBalanco({ contas, lancamentos: [...banco, ...diario.map((l, i) => (i === 0 ? { ...l, account_id: 'a' as any } : l))], plano: planoDoBalanco, corte: '2025-12-31' })
  eq('linha do diário com conta bancária: o caixa continua o do banco', [comConta.bancos, comConta.fecha], [sem.bancos, true])
  eq('a acumulada entra no ativo, negativa', com.outrosAtivos.find(x => x.conta === 'Accumulated Depreciation')?.valor, -200000)
  eq('o equipamento segue pelo custo', com.outrosAtivos.find(x => x.conta === 'Equipment')?.valor, 600000)
  eq('ativo total: menos a depreciação de dois anos', com.totais.ativo, sem.totais.ativo - 200000)
  eq('Net Income de 2025: menos a depreciação de 2025', com.resultadoDoExercicio, sem.resultadoDoExercicio - 120000)
  eq('Retained Earnings: menos a depreciação de 2024', com.composicaoDosLucros.resultadoAnterior, sem.composicaoDosLucros.resultadoAnterior - 80000)
  // O P&L de 2025: a despesa de depreciação é despesa, e o NET INCOME bate com o do Balanço.
  const de2025 = [...banco, ...diario].filter(l => String(l.tx_date) >= '2025-01-01' && String(l.tx_date) <= '2025-12-31')
    .map(l => ({ category: l.category as string, amount: l.amount as number }))
  const pnl = totaisDoResultado(secoesDoResultado(somarPorConta(de2025), planoDoBalanco))
  eq('P&L: NET INCOME = Net Income do Balanço', Math.round(pnl.liquido * 100), com.resultadoDoExercicio)
  eq('P&L: a depreciação nas despesas (aluguel + depreciação, com o sinal do livro)', Math.round(pnl.despesa * 100), -(150000 + 120000))
  // O detalhe da linha da acumulada lista os dois lançamentos e fecha no número da linha.
  const entrada = { contas, lancamentos: [...banco, ...diario], plano: planoDoBalanco, corte: '2025-12-31' }
  const d = detalharLinha(entrada, { tipo: 'ativo', conta: 'Accumulated Depreciation' })!
  eq('detalhe da acumulada: os dois lançamentos do diário', d.partes.flatMap(p => p.itens.map(i => [(i.lancamento as any).id.startsWith('diario:'), i.valor])), [[true, -80000], [true, -120000]])
  eq('detalhe da acumulada: o valor é o da linha', [d.valor, valorDaLinhaNoBalanco(com, { tipo: 'ativo', conta: 'Accumulated Depreciation' })], [-200000, -200000])
  ok('detalhe da acumulada: fecha', detalheFecha(d))
  const s = detalharLinha(entrada, { tipo: 'sem-conta' })!
  eq('detalhe "sem conta": nenhuma linha do diário', [s.valor, s.partes.flatMap(p => p.itens).length], [0, 0])
  const r = detalharLinha(entrada, { tipo: 'lucros' })!
  ok('detalhe do Retained Earnings: fecha com o diário dentro', detalheFecha(r) && r.valor === com.lucrosAcumulados)
}

// ── Abertura e baixa de um bem, pelo módulo da depreciação ───────────────
{
  const bem: BemDoCadastro = {
    id: 'v1', descricao: 'Van', categoria: 'veiculos', situacao: 'ativo', custo: 3000000, residual: 0, vidaMeses: 60,
    emUsoDesde: '2022-01-05', acumuladaAnterior: 1800000, anteriorAte: '2024-12-31', valoresDeclarados: {}, baixadoEm: null,
    contaDoBem: 'Vehicles', contaAcumulada: 'Accumulated Depreciation', contaDespesa: 'Depreciation Expense',
  }
  const abertura = linhasDaAbertura(bem, { lancarCusto: true, contaDeAbertura: 'Opening Balance Equity' })!
  const contas: ContaDoBalanco[] = [{ id: 'a', name: 'Checking', type: 'checking' }]
  const livro: LancamentoDoBalanco[] = [{ account_id: 'a', tx_date: '2025-01-02', amount: 5000, category: 'Sales', status: 'approved' }]
  const ab = doDiario(abertura.data, 1, abertura.linhas)
  const b1 = montarBalanco({ contas, lancamentos: [...livro, ...ab], plano: planoDoBalanco, corte: '2025-01-31' })
  eq('abertura: a van pelo custo e a acumulada anterior', [b1.outrosAtivos.find(x => x.conta === 'Vehicles')?.valor, b1.outrosAtivos.find(x => x.conta === 'Accumulated Depreciation')?.valor], [3000000, -1800000])
  eq('abertura: o valor líquido vai para o saldo de abertura do Retained Earnings', b1.composicaoDosLucros.saldoDeAbertura, 1200000)
  ok('abertura: fecha', b1.fecha)
  // Depreciação de 2025 lançada em 12/31; baixa em 03/15/2026 (vendida).
  const linhasDoBem: LinhaLancadaDoBem[] = abertura.linhas.map(l => ({ data: abertura.data, debito: l.debito, credito: l.credito, papel: l.papel ?? null, tipo: 'abertura', vivo: true }))
  const dep = linhasDaDepreciacao({ bens: [bem], linhasPorBem: new Map([[bem.id, linhasDoBem]]), mes: mesDoTexto('2025-12')! })
  eq('2025: um ano de $6,000.00 (o que falta ÷ a vida que falta)', dep.total, 600000)
  const comDep = [...linhasDoBem, ...dep.linhas.map(l => ({ data: dep.ate, debito: l.debito, credito: l.credito, papel: l.papel ?? null, tipo: 'depreciacao', vivo: true }))]
  const baixa = linhasDaBaixa({ bem, linhas: comDep, data: '2026-03-15', contaResultado: 'Gain (Loss) on Sale of Assets', hoje: '2026-12-17' })
  ok('baixa: monta', baixa.ok)
  if (baixa.ok) {
    eq('baixa: dois meses de 2026 e o valor contábil', [baixa.ajuste, baixa.acumulada, baixa.valorContabil], [100000, 2500000, 500000])
    const todos = [...livro, ...ab, ...doDiario(dep.ate, 2, dep.linhas), ...doDiario('2026-03-15', 3, baixa.linhas),
      // o dinheiro da venda entra pelo banco, classificado na conta de ganho ou perda
      { account_id: 'a', tx_date: '2026-03-20', amount: 7000, category: 'Gain (Loss) on Sale of Assets', status: 'approved' } as LancamentoDoBalanco]
    const b2 = montarBalanco({ contas, lancamentos: todos, plano: planoDoBalanco, corte: '2026-03-31' })
    eq('depois da baixa: a van e a acumulada saem do Balanço', [b2.outrosAtivos.find(x => x.conta === 'Vehicles')?.valor ?? 0, b2.outrosAtivos.find(x => x.conta === 'Accumulated Depreciation')?.valor ?? 0], [0, 0])
    ok('depois da baixa: fecha', b2.fecha)
    const de2026 = todos.filter(l => String(l.tx_date) >= '2026-01-01').map(l => ({ category: l.category as string, amount: l.amount as number }))
    const pnl = totaisDoResultado(secoesDoResultado(somarPorConta(de2026), planoDoBalanco))
    // vendida por $7,000 com valor contábil de $5,000: ganho de $2,000; dois meses de depreciação ($1,000).
    eq('P&L de 2026: ganho de $2,000 e depreciação de $1,000', [Math.round(pnl.outrasReceitas * 100), Math.round(pnl.liquido * 100)], [200000, 200000 - 100000])
  }
}

// ── Varredura: com o diário dentro, o Balanço fecha SEMPRE ───────────────
{
  let semente = 20261217
  const sorte = () => { semente = (semente * 1103515245 + 12345) % 2147483648; return semente / 2147483648 }
  const escolha = <T,>(xs: readonly T[]) => xs[Math.floor(sorte() * xs.length)]
  const categorias = [...Object.keys(planoDoBalanco), 'Conta Nova', null]
  const contasDoDiario = Object.keys(planoDoBalanco).filter(c => !CONTAS_FORA_DO_DIARIO.includes(c))
  let falhas = 0, semContaMexeu = 0, caixaMexeu = 0
  for (let rodada = 0; rodada < 300; rodada++) {
    const contas: ContaDoBalanco[] = [
      { id: 'a', name: 'A', type: 'checking', current_balance: sorte() < 0.5 ? Math.round(sorte() * 1e6) / 100 : null, balance_as_of: '2025-06-01T12:00:00Z' },
      { id: 'b', name: 'B', type: escolha(['savings', 'credit_card']), current_balance: null },
    ]
    const banco: LancamentoDoBalanco[] = []
    for (let i = 0, n = Math.floor(sorte() * 40); i < n; i++) {
      banco.push({
        account_id: escolha(['a', 'b', null]), tx_date: `${escolha([2023, 2024, 2025])}-${String(1 + Math.floor(sorte() * 12)).padStart(2, '0')}-${String(1 + Math.floor(sorte() * 28)).padStart(2, '0')}`,
        amount: Math.round((sorte() - 0.5) * 2e5) / 100, category: escolha(categorias), status: escolha(['approved', 'reviewed', 'pending', 'excluded']), source: escolha(['plaid', 'csv', 'manual', null]),
      })
    }
    const diario: LancamentoDoBalanco[] = []
    for (let j = 0, n = Math.floor(sorte() * 8); j < n; j++) {
      const data = `${escolha([2023, 2024, 2025])}-${String(1 + Math.floor(sorte() * 12)).padStart(2, '0')}-${String(1 + Math.floor(sorte() * 28)).padStart(2, '0')}`
      // de 2 a 5 linhas que fecham: os débitos aleatórios e um crédito (ou dois) que completa
      const linhas: { conta: string; debito: number; credito: number }[] = []
      let total = 0
      for (let k = 0, q = 1 + Math.floor(sorte() * 3); k < q; k++) { const v = 1 + Math.floor(sorte() * 500000); total += v; linhas.push({ conta: escolha(contasDoDiario), debito: v, credito: 0 }) }
      const parte = sorte() < 0.5 ? total : Math.floor(total / 2)
      linhas.push({ conta: escolha(contasDoDiario), debito: 0, credito: parte })
      if (total - parte > 0) linhas.push({ conta: escolha(contasDoDiario), debito: 0, credito: total - parte })
      diario.push(...doDiario(data, 100 + j, linhas))
    }
    const corte = escolha(['2023-12-31', '2024-06-30', '2024-12-31', '2025-12-31'])
    const sem = montarBalanco({ contas, lancamentos: banco, plano: planoDoBalanco, corte })
    const com = montarBalanco({ contas, lancamentos: [...banco, ...diario], plano: planoDoBalanco, corte })
    if (!com.fecha || com.totais.ativo !== com.totais.passivoEPatrimonio) falhas++
    if (JSON.stringify(com.semConta) !== JSON.stringify(sem.semConta)) semContaMexeu++
    if (JSON.stringify(com.bancos) !== JSON.stringify(sem.bancos) || JSON.stringify(com.cartoes) !== JSON.stringify(sem.cartoes)) caixaMexeu++
  }
  eq('varredura: 300 livros com diário, todos fecham ao centavo', falhas, 0)
  eq('varredura: o diário nunca mexe em "sem conta"', semContaMexeu, 0)
  eq('varredura: o diário nunca mexe no caixa nem nos cartões', caixaMexeu, 0)
}

console.log(`razao: ${passou} ok, ${falhou} falha(s)`)
if (falhou) process.exit(1)
