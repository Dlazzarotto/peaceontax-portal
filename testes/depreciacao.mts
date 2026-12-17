// testes/depreciacao.mts — o cronograma, o lançamento ("alvo menos lançado"),
// a abertura e a baixa dos bens (lib/depreciacao.ts).
//
// O que não se confere lendo: o arredondamento que não deixa centavo para
// trás, o valor da declaração que muda os anos seguintes, o bem que chega no
// meio da vida, a baixa que lança o que faltava e tira o bem do livro — e que
// lançar duas vezes o mesmo mês dá zero.

import {
  cronograma, depreciacaoAte, lancadoAte, acumuladaNoLivro, ultimoLancamentoVivo,
  linhasDaDepreciacao, linhasDaAbertura, linhasDaBaixa, situacaoNaData, validarBem, validarValoresDeclarados,
  conferirComOLivro, travasDoBem,
  mesDe, fimDoMes, mesDoTexto, textoDoMes, ehFimDoMes, dataValida, CATEGORIAS_DE_BEM,
  type BemDoCadastro, type LinhaLancadaDoBem, type LinhaNova, type PedidoDoBem,
} from '../lib/depreciacao.ts'

let passou = 0, falhou = 0
const eq = (n: string, a: any, b: any) => {
  JSON.stringify(a) === JSON.stringify(b) ? passou++
    : (falhou++, console.log('FALHOU:', n, '\n  obtido:', JSON.stringify(a), '\n  esperado:', JSON.stringify(b)))
}
const ok = (n: string, c: boolean) => eq(n, c, true)

const M = (t: string) => mesDoTexto(t) as number
let seq = 0
const bem = (p: Partial<BemDoCadastro> = {}): BemDoCadastro => ({
  id: `b${++seq}`, descricao: 'Bem', categoria: 'computadores', situacao: 'ativo',
  custo: 600000, residual: 0, vidaMeses: 60, emUsoDesde: '2025-01-15',
  acumuladaAnterior: 0, anteriorAte: null, valoresDeclarados: {}, baixadoEm: null,
  contaDoBem: 'Equipment', contaAcumulada: 'Accumulated Depreciation', contaDespesa: 'Depreciation Expense',
  ...p,
})
/** As linhas novas, gravadas como se o banco as tivesse lançado numa data. */
const gravadas = (ls: LinhaNova[], data: string, tipo = 'depreciacao', vivo = true): LinhaLancadaDoBem[] =>
  ls.map(l => ({ data, debito: l.debito, credito: l.credito, papel: l.papel ?? null, tipo, vivo }))
const fecha = (ls: LinhaNova[]) => ls.reduce((s, l) => s + l.debito, 0) === ls.reduce((s, l) => s + l.credito, 0)

// ── Datas ────────────────────────────────────────────────────────────────
{
  eq('fim do mês: fevereiro bissexto', fimDoMes(M('2028-02')), '2028-02-29')
  eq('fim do mês: fevereiro comum', fimDoMes(M('2026-02')), '2026-02-28')
  eq('fim do mês: dezembro', fimDoMes(M('2025-12')), '2025-12-31')
  eq('mês por texto e de volta', textoDoMes(M('2025-07')), '2025-07')
  eq('mês inválido', [mesDoTexto('2025-13'), mesDoTexto('2025-7'), mesDoTexto(''), mesDoTexto(null)], [null, null, null, null])
  ok('é fim do mês', ehFimDoMes('2025-04-30') && !ehFimDoMes('2025-04-29') && !ehFimDoMes('2025-02-30'))
  ok('data que não existe', !dataValida('2025-02-30') && !dataValida('2025-1-01') && dataValida('2024-02-29'))
}

// ── O centavo do arredondamento não fica para trás ───────────────────────
{
  // $10,000.01 em 7 meses, de novembro a maio: 2/7 e depois o resto.
  const c = cronograma(bem({ custo: 1000001, vidaMeses: 7, emUsoDesde: '2025-11-03' }))
  eq('arredondamento: dois anos, o último com o resto', c.anos.map(a => [a.ano, a.meses, a.valor]), [[2025, 2, 285715], [2026, 5, 714286]])
  eq('arredondamento: fecha no custo', c.total, 1000001)
  // $1.00 em 36 meses desde julho: 17 + 33 + 33 + 17 centavos.
  const d = cronograma(bem({ custo: 100, vidaMeses: 36, emUsoDesde: '2025-07-01' }))
  eq('arredondamento: centavos', d.anos.map(a => a.valor), [17, 33, 33, 17])
  // A vida que acabou exatamente onde vai a anterior, com tudo depreciado: aceito, nada a lançar.
  const e = cronograma(bem({ custo: 240000, vidaMeses: 24, emUsoDesde: '2020-03-10', acumuladaAnterior: 240000, anteriorAte: '2022-02-28' }))
  eq('anterior até o fim da vida: nada a calcular', [e.anos.length, e.total], [0, 0])
}

// ── O cronograma em linha reta ───────────────────────────────────────────
{
  // Computador de $6,000.00, 60 meses, em uso desde 01/15/2025: o mês conta inteiro.
  const b = bem()
  const c = cronograma(b)
  eq('linha reta: cinco anos de $1,200.00', c.anos.map(a => [a.ano, a.meses, a.valor]),
    [[2025, 12, 120000], [2026, 12, 120000], [2027, 12, 120000], [2028, 12, 120000], [2029, 12, 120000]])
  eq('linha reta: total é o custo', c.total, 600000)
  eq('linha reta: janeiro já deprecia (mês inteiro)', depreciacaoAte(b, M('2025-01')), 10000)
  eq('linha reta: junho', depreciacaoAte(b, M('2025-06')), 60000)
  eq('linha reta: dezembro de 2025', depreciacaoAte(b, M('2025-12')), 120000)
  eq('linha reta: antes de entrar em uso', depreciacaoAte(b, M('2024-12')), 0)
  eq('linha reta: no fim da vida', depreciacaoAte(b, M('2029-12')), 600000)
  eq('linha reta: depois do fim da vida não passa do custo', depreciacaoAte(b, M('2035-06')), 600000)
}
{
  // Móvel de $10,000.00, 84 meses, em uso desde 07/20/2025: seis meses em 2025.
  const b = bem({ custo: 1000000, vidaMeses: 84, emUsoDesde: '2025-07-20', categoria: 'moveis' })
  const c = cronograma(b)
  eq('meio do ano: 2025 com seis meses', [c.anos[0].ano, c.anos[0].meses, c.anos[0].valor], [2025, 6, 71429])
  eq('meio do ano: 2026 sobre o que falta pela vida que falta', c.anos[1].valor, 142857)
  eq('meio do ano: último ano (2032) com seis meses', [c.anos[c.anos.length - 1].ano, c.anos[c.anos.length - 1].meses], [2032, 6])
  eq('meio do ano: sem centavo para trás', c.total, 1000000)
  eq('meio do ano: oito anos-calendário', c.anos.length, 8)
}
{
  // Veículo de $20,000.00 com residual de $2,000.00: deprecia $18,000.00.
  const b = bem({ custo: 2000000, residual: 200000, vidaMeses: 60, categoria: 'veiculos' })
  eq('residual: deprecia custo menos residual', cronograma(b).total, 1800000)
  eq('residual: base', cronograma(b).base, 1800000)
}

// ── O valor da declaração ────────────────────────────────────────────────
{
  // Depreciação bônus de 100% no primeiro ano: o resto zera.
  const b = bem({ valoresDeclarados: { '2025': 600000 } })
  const c = cronograma(b)
  eq('declaração: bônus de 100% em 2025', c.anos.map(a => a.valor), [600000, 0, 0, 0, 0])
  ok('declaração: o ano veio da declaração', c.anos[0].declarado && !c.anos[1].declarado)
  eq('declaração: dezembro de 2025 já tem tudo', depreciacaoAte(b, M('2025-12')), 600000)
  eq('declaração: junho de 2025 é metade do ano declarado', depreciacaoAte(b, M('2025-06')), 300000)
}
{
  // MACRS de 5 anos (20% e 32%) nos dois primeiros anos; depois linha reta sobre o que falta.
  const b = bem({ custo: 1000000, emUsoDesde: '2025-01-01', valoresDeclarados: { '2025': 200000, '2026': 320000 } })
  const c = cronograma(b)
  eq('declaração: dois anos declarados', [c.anos[0].valor, c.anos[1].valor], [200000, 320000])
  eq('declaração: 2027 é o que falta ÷ a vida que falta', c.anos[2].valor, 160000)
  eq('declaração: total fecha no custo', c.total, 1000000)
}
{
  // Declarado maior que o que falta: o cronograma corta e a validação recusa.
  const b = bem({ valoresDeclarados: { '2025': 700000 } })
  eq('declaração maior: o cronograma não passa do custo', cronograma(b).total, 600000)
  ok('declaração maior: a validação recusa', /passa do que falta/.test(String(validarValoresDeclarados(b))))
  ok('declaração fora do uso: recusa', /não deprecia em 2031/.test(String(validarValoresDeclarados(bem({ valoresDeclarados: { '2031': 100 } })))))
  ok('declaração com ano torto: recusa', /Ano inválido/.test(String(validarValoresDeclarados(bem({ valoresDeclarados: { '25': 100 } as any })))))
  eq('declaração válida', validarValoresDeclarados(bem({ valoresDeclarados: { '2025': 100000 } })), null)
}

// ── O bem que já existia ─────────────────────────────────────────────────
{
  // $10,000.00, 84 meses desde 01/2020, $6,000.00 depreciados até 12/31/2024.
  const b = bem({ custo: 1000000, vidaMeses: 84, emUsoDesde: '2020-01-01', acumuladaAnterior: 600000, anteriorAte: '2024-12-31' })
  const c = cronograma(b)
  eq('anterior: começa em 2025', c.anos.map(a => a.ano), [2025, 2026])
  eq('anterior: $4,000.00 em 24 meses', c.anos.map(a => a.valor), [200000, 200000])
  eq('anterior: antes de 2025 nada se calcula (é abertura)', depreciacaoAte(b, M('2024-12')), 0)
  eq('anterior: dezembro de 2025', depreciacaoAte(b, M('2025-12')), 200000)
  // Já depreciado por inteiro antes do sistema: nada a calcular.
  const todo = bem({ custo: 100000, vidaMeses: 12, emUsoDesde: '2020-01-01', acumuladaAnterior: 100000, anteriorAte: '2024-12-31' })
  eq('anterior: tudo depreciado antes', cronograma(todo).total, 0)
}

// ── A baixa no cronograma ────────────────────────────────────────────────
{
  const b = bem({ emUsoDesde: '2025-01-01', baixadoEm: '2025-07-10' })
  const c = cronograma(b)
  eq('baixa: julho já não deprecia', [c.ultimoMes, c.anos[0].meses, c.anos[0].valor], [M('2025-06'), 6, 60000])
  eq('baixa: nada depois', depreciacaoAte(b, M('2026-12')), 60000)
}

// ── Lançar: alvo menos lançado ───────────────────────────────────────────
{
  const a = bem({ id: 'A' }), z = bem({ id: 'Z', custo: 120000, vidaMeses: 12, emUsoDesde: '2025-03-01' })
  const linhasPorBem = new Map<string, LinhaLancadaDoBem[]>()
  const p1 = linhasDaDepreciacao({ bens: [a, z], linhasPorBem, mes: M('2025-03') })
  eq('lançar março: data do lançamento', p1.ate, '2025-03-31')
  eq('lançar março: por bem', p1.porBem.map(x => [x.id, x.alvo, x.lancado, x.diferenca]), [['A', 30000, 0, 30000], ['Z', 10000, 0, 10000]])
  eq('lançar março: duas linhas por bem', p1.linhas.length, 4)
  ok('lançar março: fecha', fecha(p1.linhas))
  eq('lançar março: débito na despesa, crédito na acumulada', p1.linhas.slice(0, 2).map(l => [l.conta, l.debito, l.credito, l.papel]),
    [['Depreciation Expense', 30000, 0, 'despesa'], ['Accumulated Depreciation', 0, 30000, 'acumulada']])
  eq('lançar março: total', p1.total, 40000)
  for (const b of [a, z]) linhasPorBem.set(b.id, gravadas(p1.linhas.filter(l => l.bemId === b.id), p1.ate))
  // De novo, o mesmo mês: nada.
  const p2 = linhasDaDepreciacao({ bens: [a, z], linhasPorBem, mes: M('2025-03') })
  eq('lançar março de novo: zero', [p2.linhas.length, p2.total], [0, 0])
  // Junho: só a diferença.
  const p3 = linhasDaDepreciacao({ bens: [a, z], linhasPorBem, mes: M('2025-06') })
  eq('lançar junho: só a diferença', p3.porBem.map(x => [x.id, x.diferenca]), [['A', 30000], ['Z', 30000]])
  // Estorno do de março (o par se anula): junho volta a lançar março também.
  for (const b of [a, z]) {
    const doBem = p1.linhas.filter(l => l.bemId === b.id)
    linhasPorBem.set(b.id, [...gravadas(doBem, '2025-03-31', 'depreciacao', false),
      ...gravadas(doBem.map(l => ({ ...l, debito: l.credito, credito: l.debito })), '2025-03-31', 'estorno', false)])
  }
  const p4 = linhasDaDepreciacao({ bens: [a, z], linhasPorBem, mes: M('2025-06') })
  eq('depois do estorno: junho lança desde janeiro', p4.porBem.map(x => [x.id, x.diferenca]), [['A', 60000], ['Z', 40000]])
  eq('depois do estorno: o lançado é zero', p4.porBem.map(x => x.lancado), [0, 0])
}
{
  // Lançamento vivo DEPOIS da data: o bem fica de fora (estornar antes).
  const a = bem({ id: 'A' })
  const ls = gravadas(linhasDaDepreciacao({ bens: [a], linhasPorBem: new Map(), mes: M('2025-12') }).linhas, '2025-12-31')
  const p = linhasDaDepreciacao({ bens: [a], linhasPorBem: new Map([['A', ls]]), mes: M('2025-06') })
  eq('data anterior ao último: pulado', [p.linhas.length, p.pulados.length], [0, 1])
  ok('data anterior ao último: diz o porquê', /12\/31\/2025/.test(p.pulados[0].motivo) && /estorne/.test(p.pulados[0].motivo))
  // O estornado não conta como lançamento vivo.
  const estornado = gravadas(linhasDaDepreciacao({ bens: [a], linhasPorBem: new Map(), mes: M('2025-12') }).linhas, '2025-12-31', 'depreciacao', false)
  eq('estornado não segura a data', ultimoLancamentoVivo(estornado), null)
}
{
  // O valor declarado baixou depois de lançado: o ajuste é para baixo (débito na acumulada).
  const a = bem({ id: 'A', emUsoDesde: '2025-01-01' })
  const ls = gravadas(linhasDaDepreciacao({ bens: [a], linhasPorBem: new Map(), mes: M('2025-12') }).linhas, '2025-12-31')
  const menor = { ...a, valoresDeclarados: { '2025': 100000 } }
  const p = linhasDaDepreciacao({ bens: [menor], linhasPorBem: new Map([['A', ls]]), mes: M('2025-12') })
  eq('ajuste para baixo: diferença negativa', p.porBem[0].diferenca, -20000)
  eq('ajuste para baixo: débito na acumulada, crédito na despesa', p.linhas.map(l => [l.conta, l.debito, l.credito, l.papel]),
    [['Accumulated Depreciation', 20000, 0, 'acumulada'], ['Depreciation Expense', 0, 20000, 'despesa']])
  eq('ajuste para baixo: o lançado depois fica no alvo', lancadoAte([...ls, ...gravadas(p.linhas, '2025-12-31')], '2025-12-31'), 100000)
}
{
  // Bem baixado e bem excluído não depreciam; bem que ainda não entrou em uso não gera linha.
  const p = linhasDaDepreciacao({ bens: [bem({ situacao: 'baixado' }), bem({ situacao: 'excluido' }), bem({ emUsoDesde: '2026-01-01' })], linhasPorBem: new Map(), mes: M('2025-12') })
  eq('só o ativo, e só com valor', p.linhas.length, 0)
}

// ── A abertura ───────────────────────────────────────────────────────────
{
  const b = bem({ id: 'B', custo: 1000000, vidaMeses: 84, emUsoDesde: '2020-01-01', acumuladaAnterior: 600000, anteriorAte: '2024-12-31' })
  const a = linhasDaAbertura(b, { lancarCusto: true, contaDeAbertura: 'Opening Balance Equity' })!
  eq('abertura: na data da acumulada anterior', a.data, '2024-12-31')
  eq('abertura: custo e acumulada contra a conta de abertura', a.linhas.map(l => [l.conta, l.debito, l.credito, l.papel]), [
    ['Equipment', 1000000, 0, 'abertura_custo'], ['Opening Balance Equity', 0, 1000000, 'abertura_pl'],
    ['Opening Balance Equity', 600000, 0, 'abertura_pl'], ['Accumulated Depreciation', 0, 600000, 'abertura_acumulada'],
  ])
  ok('abertura: fecha', fecha(a.linhas))
  eq('abertura só da acumulada (a compra está no livro)', linhasDaAbertura(b, { lancarCusto: false, contaDeAbertura: 'OBE' })!.linhas.length, 2)
  eq('sem nada a abrir: null', linhasDaAbertura(bem(), { lancarCusto: false, contaDeAbertura: 'OBE' }), null)
  eq('só o custo: na data em que entrou em uso', linhasDaAbertura(bem({ emUsoDesde: '2023-05-02' }), { lancarCusto: true, contaDeAbertura: 'OBE' })!.data, '2023-05-02')
  // A acumulada de abertura não é depreciação do período: o lançado (papel 'acumulada') não a conta.
  const ls = gravadas(a.linhas, a.data, 'abertura')
  eq('abertura não entra no lançado', lancadoAte(ls, '2030-12-31'), 0)
  eq('abertura entra na acumulada do livro', acumuladaNoLivro(ls, '2030-12-31'), 600000)
  // Lançar 2025 depois da abertura: só o calculado.
  const p = linhasDaDepreciacao({ bens: [b], linhasPorBem: new Map([['B', ls]]), mes: M('2025-12') })
  eq('depois da abertura: 2025 é $2,000.00', p.porBem[0].diferenca, 200000)
  // Um mês coberto pelo saldo de abertura não tem o que lançar: nem linha,
  // nem "pulado" (a mensagem mandaria estornar a abertura, que não se estorna sozinha).
  const antes = linhasDaDepreciacao({ bens: [b], linhasPorBem: new Map([['B', ls]]), mes: M('2024-06') })
  eq('antes da abertura: nada a lançar, nada pulado', [antes.linhas.length, antes.pulados.length], [0, 0])
  // O bem que entra em uso DEPOIS do mês escolhido, com o custo como abertura: também nada.
  const novo = bem({ id: 'N', emUsoDesde: '2025-11-15' })
  const an = linhasDaAbertura(novo, { lancarCusto: true, contaDeAbertura: 'OBE' })!
  const pn = linhasDaDepreciacao({ bens: [novo], linhasPorBem: new Map([['N', gravadas(an.linhas, an.data, 'abertura')]]), mes: M('2025-10') })
  eq('em uso depois do mês, com abertura: nada pulado', [pn.linhas.length, pn.pulados.length], [0, 0])
  // No mês em que entrou em uso (a abertura no meio dele, antes do fim do mês): lança o mês.
  const pd = linhasDaDepreciacao({ bens: [novo], linhasPorBem: new Map([['N', gravadas(an.linhas, an.data, 'abertura')]]), mes: M('2025-11') })
  eq('em uso no mês, abertura no meio dele: lança novembro', pd.porBem.map(x => x.diferenca), [10000])
}

// ── A baixa ──────────────────────────────────────────────────────────────
{
  // $6,000.00 desde 01/2025, lançado até março ($300.00), vendido em 07/10/2025.
  const b = bem({ id: 'C', emUsoDesde: '2025-01-01' })
  const ls = gravadas(linhasDaDepreciacao({ bens: [b], linhasPorBem: new Map(), mes: M('2025-03') }).linhas, '2025-03-31')
  const r = linhasDaBaixa({ bem: b, linhas: ls, data: '2025-07-10', contaResultado: 'Gain (Loss) on Sale of Assets', hoje: '2026-01-05' })
  if (!r.ok) throw new Error(r.erro)
  eq('baixa: lança abril a junho', r.ajuste, 30000)
  eq('baixa: acumulada na baixa', r.acumulada, 60000)
  eq('baixa: valor contábil', r.valorContabil, 540000)
  eq('baixa: as linhas', r.linhas.map(l => [l.conta, l.debito, l.credito, l.papel]), [
    ['Depreciation Expense', 30000, 0, 'despesa'], ['Accumulated Depreciation', 0, 30000, 'acumulada'],
    ['Accumulated Depreciation', 60000, 0, 'baixa_acumulada'], ['Equipment', 0, 600000, 'baixa_custo'],
    ['Gain (Loss) on Sale of Assets', 540000, 0, 'baixa_resultado'],
  ])
  ok('baixa: fecha', fecha(r.linhas))
  const depois = [...ls, ...gravadas(r.linhas, '2025-07-10', 'baixa')]
  eq('baixa: a acumulada do bem zera no livro', acumuladaNoLivro(depois, '2025-07-10'), 0)
  eq('baixa: antes dela, a acumulada continua', acumuladaNoLivro(depois, '2025-06-30'), 30000)
  // Totalmente depreciado: sem ganho ou perda.
  const velho = bem({ id: 'D', custo: 120000, vidaMeses: 12, emUsoDesde: '2024-01-01' })
  const lv = gravadas(linhasDaDepreciacao({ bens: [velho], linhasPorBem: new Map(), mes: M('2024-12') }).linhas, '2024-12-31')
  const rv = linhasDaBaixa({ bem: velho, linhas: lv, data: '2025-03-01', contaResultado: 'Gain', hoje: '2025-06-01' })
  if (!rv.ok) throw new Error(rv.erro)
  eq('totalmente depreciado: sem linha de resultado', rv.linhas.map(l => l.papel), ['baixa_acumulada', 'baixa_custo'])
  // Vendido no mesmo mês em que entrou em uso: nada depreciado, a perda é o custo todo.
  const rn = linhasDaBaixa({ bem: bem({ id: 'E', emUsoDesde: '2025-05-02' }), linhas: [], data: '2025-05-20', contaResultado: 'Gain', hoje: '2025-06-01' })
  eq('mesmo mês: o custo todo vai ao resultado', rn.ok && rn.linhas.map(l => [l.papel, l.debito, l.credito]), [['baixa_custo', 0, 600000], ['baixa_resultado', 600000, 0]])
}
{
  const b = bem({ id: 'F', emUsoDesde: '2025-01-01' })
  const ls = gravadas(linhasDaDepreciacao({ bens: [b], linhasPorBem: new Map(), mes: M('2025-07') }).linhas, '2025-07-31')
  const r = linhasDaBaixa({ bem: b, linhas: ls, data: '2025-07-10', contaResultado: 'Gain', hoje: '2026-01-01' })
  ok('baixa com lançamento no mês dela: recusa e manda estornar', !r.ok && /Estorne/.test(r.erro) && /07\/2025/.test(r.erro))
  ok('baixa antes do uso: recusa', !linhasDaBaixa({ bem: b, linhas: [], data: '2024-12-31', contaResultado: 'G', hoje: '2026-01-01' }).ok)
  ok('baixa no futuro: recusa', !linhasDaBaixa({ bem: b, linhas: [], data: '2026-02-01', contaResultado: 'G', hoje: '2026-01-01' }).ok)
  ok('baixa sem conta: recusa', !linhasDaBaixa({ bem: b, linhas: [], data: '2025-02-01', contaResultado: ' ', hoje: '2026-01-01' }).ok)
  ok('baixa de bem baixado: recusa', !linhasDaBaixa({ bem: { ...b, situacao: 'baixado' }, linhas: [], data: '2025-02-01', contaResultado: 'G', hoje: '2026-01-01' }).ok)
}
{
  // A mesma regra do banco: a abertura no mês da baixa (o bem que entrou e
  // saiu no mesmo mês, com o custo como abertura) NÃO bloqueia; só a abertura
  // DEPOIS da data. A depreciação no mês da baixa bloqueia sempre.
  const b = bem({ id: 'H', emUsoDesde: '2025-05-02' })
  const ab = linhasDaAbertura(b, { lancarCusto: true, contaDeAbertura: 'OBE' })!
  const la = gravadas(ab.linhas, ab.data, 'abertura')
  const r = linhasDaBaixa({ bem: b, linhas: la, data: '2025-05-20', contaResultado: 'Gain', hoje: '2025-06-01' })
  eq('abertura no mês da baixa: aceita, o custo todo ao resultado', r.ok && r.linhas.map(l => [l.papel, l.debito, l.credito]), [['baixa_custo', 0, 600000], ['baixa_resultado', 600000, 0]])
  ok('abertura no mês da baixa: fecha', r.ok && fecha(r.linhas))
  ok('abertura no mesmo dia da baixa: aceita', linhasDaBaixa({ bem: b, linhas: la, data: '2025-05-02', contaResultado: 'Gain', hoje: '2025-06-01' }).ok)
  // A abertura da acumulada anterior fica no FIM do mês: baixa antes dela, no mesmo mês, recusa.
  const v = bem({ id: 'I', emUsoDesde: '2022-01-01', acumuladaAnterior: 100000, anteriorAte: '2025-06-30' })
  const av = linhasDaAbertura(v, { lancarCusto: true, contaDeAbertura: 'OBE' })!
  const rv = linhasDaBaixa({ bem: v, linhas: gravadas(av.linhas, av.data, 'abertura'), data: '2025-06-15', contaResultado: 'Gain', hoje: '2025-08-01' })
  ok('baixa antes da abertura: recusa e diz a data dela', !rv.ok && /abertura/.test(rv.erro) && /06\/30\/2025/.test(rv.erro))
  // A abertura estornada (o bem excluído) não conta.
  ok('abertura estornada não bloqueia', linhasDaBaixa({ bem: v, linhas: gravadas(av.linhas, av.data, 'abertura', false), data: '2025-06-15', contaResultado: 'Gain', hoje: '2025-08-01' }).ok)
}

// ── A situação na data (o relatório) ─────────────────────────────────────
{
  const b = bem({ id: 'G', emUsoDesde: '2025-01-01' })
  const ls = gravadas(linhasDaDepreciacao({ bens: [b], linhasPorBem: new Map(), mes: M('2025-06') }).linhas, '2025-06-30')
  const s = situacaoNaData(b, ls, '2025-12-31')
  eq('situação: custo, acumulada, valor contábil', [s.custo, s.acumulada, s.valorContabil], [600000, 60000, 540000])
  eq('situação: esperada e pendente em dezembro', [s.esperada, s.pendente], [120000, 60000])
  eq('situação: lançado no ano', s.noAno, 60000)
  // No meio do mês, o mês corrente ainda não é pendente.
  eq('situação no meio de julho: pendente só até junho', situacaoNaData(b, ls, '2025-07-15').pendente, 0)
  eq('situação antes do uso: nada', situacaoNaData(b, [], '2024-12-31'), { custo: 0, acumulada: 0, valorContabil: 0, esperada: 0, pendente: 0, noAno: 0, baixado: false })
}

// ── A validação do cadastro ──────────────────────────────────────────────
{
  const plano = new Map([
    ['Equipment', { kind: 'asset', active: true }],
    ['Accumulated Depreciation', { kind: 'asset', active: true }],
    ['Depreciation Expense', { kind: 'expense', active: true }],
    ['Old Asset', { kind: 'asset', active: false }],
    ['Sales', { kind: 'income', active: true }],
    ['Transfer', { kind: 'non_pnl', active: true }],
  ])
  const base: PedidoDoBem = {
    descricao: 'Laptop', categoria: 'computadores', emUsoDesde: '2025-03-10', custo: 150000, residual: 0, vidaMeses: 60,
    contaDoBem: 'Equipment', contaAcumulada: 'Accumulated Depreciation', contaDespesa: 'Depreciation Expense',
    acumuladaAnterior: 0, anteriorAte: null, valoresDeclarados: {},
  }
  const v = (p: Partial<PedidoDoBem>) => validarBem({ ...base, ...p }, plano, { hoje: '2026-01-10', contasDoSistema: ['Transfer'] })
  eq('cadastro válido', v({}), null)
  eq('cadastro válido: já todo depreciado antes do sistema', v({ emUsoDesde: '2020-03-10', vidaMeses: 24, acumuladaAnterior: 150000, anteriorAte: '2022-06-30' }), null)
  const casos: [string, Partial<PedidoDoBem>, RegExp][] = [
    ['sem descrição', { descricao: '  ' }, /Descreva/],
    ['categoria', { categoria: 'carro' }, /categoria/],
    ['data futura', { emUsoDesde: '2026-02-01' }, /futura/],
    ['data torta', { emUsoDesde: '2025-02-30' }, /data/],
    ['custo zero', { custo: 0 }, /custo/],
    ['custo quebrado', { custo: 10.5 }, /custo/],
    ['residual igual ao custo', { residual: 150000 }, /residual/],
    ['vida zero', { vidaMeses: 0 }, /vida/],
    ['vida demais', { vidaMeses: 601 }, /vida/],
    ['conta do bem inexistente', { contaDoBem: 'Nada' }, /não está no plano/],
    ['conta do bem de receita', { contaDoBem: 'Sales' }, /grupo asset/],
    ['conta inativa', { contaAcumulada: 'Old Asset' }, /desativada/],
    ['despesa que é ativo', { contaDespesa: 'Equipment' }, /grupo expense/],
    ['conta do sistema', { contaDoBem: 'Transfer' }, /conta do sistema/],
    ['acumulada igual ao bem', { contaAcumulada: 'Equipment' }, /outra conta/],
    ['anterior sem mês', { acumuladaAnterior: 1000 }, /até que mês/],
    ['anterior fora do fim do mês', { acumuladaAnterior: 1000, anteriorAte: '2025-06-15' }, /até que mês/],
    ['anterior antes do uso', { acumuladaAnterior: 1000, anteriorAte: '2025-01-31' }, /antes de o bem entrar em uso/],
    ['anterior maior que a base', { acumuladaAnterior: 150001, anteriorAte: '2025-06-30' }, /passa do custo/],
    ['mês sem acumulada', { anteriorAte: '2025-06-30' }, /Sem depreciação acumulada anterior/],
    ['vida acaba antes da anterior e ainda falta', { emUsoDesde: '2020-03-10', vidaMeses: 24, acumuladaAnterior: 100000, anteriorAte: '2022-06-30' }, /terminaria de depreciar em 02\/2022[\s\S]*\$500\.00/],
    ['declaração fora do uso', { valoresDeclarados: { '2024': 100 } }, /não deprecia em 2024/],
  ]
  for (const [n, p, re] of casos) ok(`cadastro recusa: ${n}`, re.test(String(v(p))))
  ok('categorias: toda categoria tem vida e rótulo', Object.values(CATEGORIAS_DE_BEM).every(c => c.vidaMeses > 0 && c.rotulo.length > 2))
}

// ── Varredura: 600 bens aleatórios ───────────────────────────────────────
{
  let s = 20261217
  const rnd = (n: number) => { s = (s * 1103515245 + 12345) % 2147483648; return s % n }
  let erros = 0
  const falha = (n: string, ...x: any[]) => { if (erros++ < 5) console.log('varredura:', n, ...x) }
  for (let i = 0; i < 600; i++) {
    const custo = 1000 + rnd(5_000_000)
    const residual = rnd(3) === 0 ? rnd(Math.floor(custo / 2)) : 0
    const vidaMeses = 1 + rnd(120)
    const inicio = M('2018-01') + rnd(96)
    const emUsoDesde = `${textoDoMes(inicio)}-${String(1 + rnd(28)).padStart(2, '0')}`
    const base = custo - residual
    let acumuladaAnterior = 0, anteriorAte: string | null = null
    if (rnd(4) === 0) { acumuladaAnterior = rnd(base + 1); anteriorAte = fimDoMes(inicio + rnd(vidaMeses + 6)) }
    const valoresDeclarados: Record<string, number> = {}
    if (rnd(3) === 0) valoresDeclarados[String(Math.floor(inicio / 12) + rnd(4))] = rnd(Math.max(1, Math.floor(base / 2)))
    const baixadoEm = rnd(5) === 0 ? fimDoMes(inicio + rnd(vidaMeses + 12)).slice(0, 8) + '10' : null
    const b = bem({ id: `v${i}`, custo, residual, vidaMeses, emUsoDesde, acumuladaAnterior: anteriorAte ? acumuladaAnterior : 0, anteriorAte: acumuladaAnterior ? anteriorAte : null, valoresDeclarados, baixadoEm })
    const c = cronograma(b)
    const teto = Math.max(0, base - b.acumuladaAnterior)
    if (c.total > teto) falha('total passa do que falta', i, c.total, teto)
    if (c.anos.some(a => a.valor < 0)) falha('ano negativo', i)
    if (!Object.keys(valoresDeclarados).length && !baixadoEm && c.anos.length && c.total !== teto) falha('sem declaração nem baixa, não fecha', i, c.total, teto)
    let antes = 0
    for (let m = inicio - 2; m <= c.ultimoMes + 3; m++) {
      const d = depreciacaoAte(b, m)
      if (d < antes) { falha('andou para trás', i, m); break }
      antes = d
    }
    if (c.anos.length && depreciacaoAte(b, c.ultimoMes) !== c.total) falha('no último mês não é o total', i)
    if (depreciacaoAte(b, c.inicio - 1) !== 0) falha('antes do início não é zero', i)
    // Lançar em meses crescentes: depois de cada lançamento o lançado é o alvo, e relançar dá zero.
    const viva = { ...b, baixadoEm: null }
    let ls: LinhaLancadaDoBem[] = []
    for (let m = inicio; m <= inicio + vidaMeses + 2; m += 1 + rnd(9)) {
      const p = linhasDaDepreciacao({ bens: [viva], linhasPorBem: new Map([[viva.id, ls]]), mes: m })
      if (!fecha(p.linhas)) falha('lançamento não fecha', i, m)
      ls = [...ls, ...gravadas(p.linhas, p.ate)]
      if (lancadoAte(ls, fimDoMes(m)) !== depreciacaoAte(viva, m)) falha('lançado diferente do alvo', i, m)
      const de_novo = linhasDaDepreciacao({ bens: [viva], linhasPorBem: new Map([[viva.id, ls]]), mes: m })
      if (de_novo.linhas.length) falha('relançar não deu zero', i, m)
    }
    // A baixa fecha e zera o bem no livro.
    if (baixadoEm && baixadoEm >= emUsoDesde) {
      const ultimo = ultimoLancamentoVivo(ls)
      const r = linhasDaBaixa({ bem: viva, linhas: ls.filter(l => !ultimo || l.data <= fimDoMes(mesDe(baixadoEm) - 1)), data: baixadoEm, contaResultado: 'G', hoje: '2099-01-01' })
      if (r.ok) {
        if (!fecha(r.linhas)) falha('baixa não fecha', i)
        const depois = [...ls.filter(l => l.data <= fimDoMes(mesDe(baixadoEm) - 1)), ...gravadas(r.linhas, baixadoEm, 'baixa')]
        if (acumuladaNoLivro(depois, baixadoEm) !== 0) falha('baixa não zera a acumulada', i)
        if (r.valorContabil !== custo - r.acumulada) falha('valor contábil', i)
      }
    }
  }
  eq('varredura: 600 bens sem nenhuma quebra', erros, 0)
}


// ── As travas do cadastro (o banco recusa igual, em editar_bem e excluir_bem) ──
{
  const b = bem({ id: 'T', emUsoDesde: '2025-01-01' })
  eq('travas: sem lançamento, nada travado', travasDoBem([]), { custoEDatas: false, contas: false, podeExcluir: true })
  const ab = linhasDaAbertura(b, { lancarCusto: true, contaDeAbertura: 'OBE' })!
  const la = gravadas(ab.linhas, ab.data, 'abertura')
  eq('travas: abertura viva trava custo, datas e contas, e ainda se exclui', travasDoBem(la), { custoEDatas: true, contas: true, podeExcluir: true })
  const ld = gravadas(linhasDaDepreciacao({ bens: [b], linhasPorBem: new Map(), mes: M('2025-03') }).linhas, '2025-03-31')
  eq('travas: depreciação viva trava as contas e não se exclui', travasDoBem(ld), { custoEDatas: false, contas: true, podeExcluir: false })
  const estornada = [...gravadas(ld, '2025-03-31', 'depreciacao', false), ...gravadas(ld.map(l => ({ ...l, debito: l.credito, credito: l.debito })) as any, '2025-03-31', 'estorno', false)]
  eq('travas: depreciação estornada solta tudo', travasDoBem(estornada), { custoEDatas: false, contas: false, podeExcluir: true })
  eq('travas: baixa viva não se exclui', travasDoBem([{ data: '2025-06-10', debito: 0, credito: 600000, papel: 'baixa_custo', tipo: 'baixa', vivo: true }]).podeExcluir, false)
  eq('travas: abertura estornada (bem excluído) não trava', travasDoBem(gravadas(ab.linhas, ab.data, 'abertura', false)), { custoEDatas: false, contas: false, podeExcluir: true })
}

// ── A conferência do cadastro com o Balanço ──────────────────────────────
{
  // A: $6,000 em Equipment, depreciado até junho ($600). B: $2,400 em Equipment, sem lançamento.
  // C: veículo em Vehicles, baixado em 05/2025. X: excluído (não conta).
  const a = bem({ id: 'A', emUsoDesde: '2025-01-01' })
  const b = bem({ id: 'B', custo: 240000, emUsoDesde: '2025-03-01' })
  const c = bem({ id: 'C', custo: 900000, emUsoDesde: '2024-01-01', contaDoBem: 'Vehicles', situacao: 'baixado', baixadoEm: '2025-05-10' })
  const x = bem({ id: 'X', custo: 777700, situacao: 'excluido' })
  const la = gravadas(linhasDaDepreciacao({ bens: [a], linhasPorBem: new Map(), mes: M('2025-06') }).linhas, '2025-06-30')
  const lc0 = gravadas(linhasDaDepreciacao({ bens: [{ ...c, situacao: 'ativo', baixadoEm: null }], linhasPorBem: new Map(), mes: M('2025-04') }).linhas, '2025-04-30')
  const rc = linhasDaBaixa({ bem: { ...c, situacao: 'ativo', baixadoEm: null }, linhas: lc0, data: '2025-05-10', contaResultado: 'Gain', hoje: '2025-12-31' })
  if (!rc.ok) throw new Error(rc.erro)
  const lc = [...lc0, ...gravadas(rc.linhas, '2025-05-10', 'baixa')]
  const linhasPorBem = new Map<string, LinhaLancadaDoBem[]>([['A', la], ['C', lc]])
  // O livro que bate: Equipment = 6,000 + 2,400; Vehicles = 0 (saiu na baixa); acumulada = −600.
  const livroCerto: Record<string, number> = { Equipment: 840000, Vehicles: 0, 'Accumulated Depreciation': -60000 }
  const r = conferirComOLivro({ bens: [a, b, c, x], linhasPorBem, data: '2025-12-31', saldoNoLivro: n => livroCerto[n] ?? 0 })
  eq('conferência: as contas, em ordem de nome', r.map(k => k.conta), ['Accumulated Depreciation', 'Equipment', 'Vehicles'])
  eq('conferência: o livro que bate não tem diferença', r.map(k => k.diferenca), [0, 0, 0])
  eq('conferência: o cadastro explica o custo dos que estão em uso', r.find(k => k.conta === 'Equipment')!.cadastro, 840000)
  eq('conferência: a acumulada sai negativa (débito positivo)', r.find(k => k.conta === 'Accumulated Depreciation')!.cadastro, -60000)
  eq('conferência: os papéis', r.map(k => k.papeis), [['acumulada'], ['bem'], ['bem']])
  eq('conferência: quantos bens em cada conta (o excluído fora)', r.map(k => k.bens), [3, 2, 1])
  // A compra que ninguém cadastrou: o livro tem mais custo que o cadastro.
  const r2 = conferirComOLivro({ bens: [a, b, c, x], linhasPorBem, data: '2025-12-31', saldoNoLivro: n => (n === 'Equipment' ? 990000 : livroCerto[n] ?? 0) })
  eq('conferência: compra sem cadastro aparece como diferença no custo', r2.find(k => k.conta === 'Equipment')!.diferenca, 150000)
  // Lançamento manual na acumulada: diferença ali.
  const r3 = conferirComOLivro({ bens: [a, b, c, x], linhasPorBem, data: '2025-12-31', saldoNoLivro: n => (n === 'Accumulated Depreciation' ? -70000 : livroCerto[n] ?? 0) })
  eq('conferência: lançamento de fora na acumulada aparece', r3.find(k => k.conta === 'Accumulated Depreciation')!.diferenca, -10000)
  // Antes da baixa, o veículo conta inteiro.
  const r4 = conferirComOLivro({ bens: [c], linhasPorBem, data: '2025-04-30', saldoNoLivro: () => 0 })
  eq('conferência antes da baixa: o veículo conta', r4.map(k => [k.conta, k.cadastro]), [['Accumulated Depreciation', -acumuladaNoLivro(lc, '2025-04-30')], ['Vehicles', 900000]])
  // Conta com espaço sobrando no cadastro casa com a do livro.
  const r5 = conferirComOLivro({ bens: [{ ...b, contaDoBem: ' Equipment ' }], linhasPorBem: new Map(), data: '2025-12-31', saldoNoLivro: n => (n === 'Equipment' ? 240000 : 0) })
  eq('conferência: o nome da conta sem espaço nas pontas', r5.find(k => k.papeis.includes('bem'))!.conta, 'Equipment')
  // Varredura: lançar a depreciação de um mês nunca muda a diferença (o livro e o cadastro andam juntos).
  let quebrou = 0
  for (let i = 0; i < 200; i++) {
    const custo = 10000 + ((i * 7919) % 5000000)
    const vida = 1 + ((i * 31) % 120)
    const inicio = `20${20 + (i % 6)}-${String(1 + (i % 12)).padStart(2, '0')}-15`
    const bi = bem({ id: `S${i}`, custo, vidaMeses: vida, emUsoDesde: inicio })
    const mes = mesDe(inicio) + (i % 40)
    const ls = gravadas(linhasDaDepreciacao({ bens: [bi], linhasPorBem: new Map(), mes }).linhas, fimDoMes(mes))
    const data = fimDoMes(mes)
    const livro = (n: string) => (n === bi.contaDoBem ? custo : n === bi.contaAcumulada ? -acumuladaNoLivro(ls, data) : 0)
    if (conferirComOLivro({ bens: [bi], linhasPorBem: new Map([[bi.id, ls]]), data, saldoNoLivro: livro }).some(k => k.diferenca !== 0)) quebrou++
  }
  eq('varredura: depreciação lançada não abre diferença (200 bens)', quebrou, 0)
}

console.log(`depreciacao: ${passou} ok, ${falhou} falha(s)`)
if (falhou) process.exit(1)
