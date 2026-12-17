// testes/razao-impresso.mts — os impressos do razão (lib/razao-impresso.ts):
// o cadastro de bens numa data e o diário de um período.
//
// O que não se confere lendo: que todo texto digitado por gente (a descrição
// do bem, o histórico, o motivo, a conta, o nome do cliente) sai ESCAPADO —
// o impresso é HTML servido pelo nosso domínio, e um "<script>" na descrição
// rodaria na sessão de quem abre —, que os totais do cadastro são a soma das
// linhas, que o bem baixado e o futuro não entram nos totais, que o diário
// fecha (débito = crédito) também no total, e que cada parte sai numa língua
// só: o que imprime em inglês (o impresso pode ir ao contador do cliente), o
// que é só da tela (`.so-tela`) em português.

import {
  htmlDoCadastroDeBens, htmlDoDiario, CATEGORIA_NO_IMPRESSO, TIPO_NO_IMPRESSO,
  type BemDoImpresso, type LancamentoDoImpresso,
} from '../lib/razao-impresso.ts'
import { situacaoNaData, linhasDaDepreciacao, mesDoTexto, CATEGORIAS_DE_BEM, type BemDoCadastro, type LinhaLancadaDoBem } from '../lib/depreciacao.ts'
import { TIPOS_DE_LANCAMENTO } from '../lib/razao.ts'

let passou = 0, falhou = 0
const eq = (n: string, a: any, b: any) => {
  JSON.stringify(a) === JSON.stringify(b) ? passou++
    : (falhou++, console.log('FALHOU:', n, '\n  obtido:', JSON.stringify(a), '\n  esperado:', JSON.stringify(b)))
}
const ok = (n: string, c: boolean) => eq(n, c, true)

const MAU = '<script>alert(1)</script>'
const bem = (p: Partial<BemDoCadastro>): BemDoCadastro => ({
  id: 'b', descricao: 'Bem', categoria: 'computadores', situacao: 'ativo',
  custo: 600000, residual: 0, vidaMeses: 60, emUsoDesde: '2025-01-01',
  acumuladaAnterior: 0, anteriorAte: null, valoresDeclarados: {}, baixadoEm: null,
  contaDoBem: 'Equipment', contaAcumulada: 'Accumulated Depreciation', contaDespesa: 'Depreciation Expense',
  ...p,
})
const gravadas = (b: BemDoCadastro, mes: string): LinhaLancadaDoBem[] => {
  const m = mesDoTexto(mes) as number
  const p = linhasDaDepreciacao({ bens: [b], linhasPorBem: new Map(), mes: m })
  return p.linhas.map(l => ({ data: p.ate, debito: l.debito, credito: l.credito, papel: l.papel ?? null, tipo: 'depreciacao', vivo: true }))
}
const doImpresso = (b: BemDoCadastro, ls: LinhaLancadaDoBem[], data: string): BemDoImpresso => ({ ...b, situacaoNaData: situacaoNaData(b, ls, data) })

/** Separa o que IMPRIME do que é só da tela: cada `<div class="so-tela…">` até o `</div>` que o fecha, contando os aninhados. */
function partes(html: string): { impresso: string; tela: string } {
  let impresso = '', tela = '', i = 0
  for (;;) {
    const ini = html.indexOf('<div class="so-tela', i)
    if (ini < 0) { impresso += html.slice(i); break }
    impresso += html.slice(i, ini)
    let fundo = 0, j = ini
    for (;;) {
      const abre = html.indexOf('<div', j), fecha = html.indexOf('</div>', j)
      if (fecha < 0) throw new Error('so-tela sem fechamento')
      if (abre >= 0 && abre < fecha) { fundo++; j = abre + 4 } else { fundo--; j = fecha + 6; if (fundo === 0) break }
    }
    tela += html.slice(ini, j)
    i = j
  }
  return { impresso, tela }
}
// Os textos fixos de cada língua que não podem atravessar para a outra parte.
const PORTUGUES = ['Móveis', 'Computadores', 'Veículos', 'Equipamentos', 'Máquinas', 'Outros', 'Lançamento manual', 'Saldo de abertura',
  'Baixa de bem', 'Estorno', 'bem(ns)', 'Conferência', 'Motivo:', ' bens', 'Diário nº']
const INGLES = ['asset(s)', 'Used for', 'Balance Sheet</th>', 'Register</th>', 'Difference', 'accumulated', '>cost']

// ── O cadastro de bens ───────────────────────────────────────────────────
{
  const data = '2025-12-31'
  const a = bem({ id: 'A', descricao: `Laptop ${MAU}`, emUsoDesde: '2025-01-01' })
  const b = bem({ id: 'B', descricao: 'Mesa & cadeira', categoria: 'moveis', custo: 240000, vidaMeses: 84, emUsoDesde: '2025-07-01' })
  const v = bem({ id: 'V', descricao: `Carro "velho" ${MAU}`, categoria: 'veiculos', custo: 900000, emUsoDesde: '2023-01-01', situacao: 'baixado', baixadoEm: '2025-05-10' })
  const fut = bem({ id: 'F', descricao: 'Futuro', emUsoDesde: '2026-02-01' })
  const exc = bem({ id: 'X', descricao: 'Excluído', situacao: 'excluido' })
  const la = gravadas(a, '2025-12'), lb = gravadas(b, '2025-09')
  const bens = [doImpresso(a, la, data), doImpresso(b, lb, data), doImpresso(v, [], data), doImpresso(fut, [], data), doImpresso(exc, [], data)]
  const html = htmlDoCadastroDeBens({
    cliente: `A & B <Corp> ${MAU}`, data, bens,
    conferencia: [{ conta: `Equip ${MAU}`, papeis: ['bem'], livro: 840000, cadastro: 840000, diferenca: 0, bens: 2 }],
  })
  ok('cadastro: nenhum <script> cru', !/<script/i.test(html))
  ok('cadastro: o nome do cliente escapado', html.includes('A &amp; B &lt;Corp&gt; &lt;script&gt;'))
  ok('cadastro: a descrição escapada', html.includes('Laptop &lt;script&gt;alert(1)&lt;/script&gt;'))
  ok('cadastro: a descrição do baixado escapada (aspas também)', html.includes('Carro &quot;velho&quot;') || html.includes('Carro &#34;velho&#34;') || html.includes('Carro &#39;velho&#39;'))
  ok('cadastro: a conta da conferência escapada', html.includes('Equip &lt;script&gt;'))
  ok('cadastro: o título e a data', html.includes('Fixed Asset Register — as of 12/31/2025'))
  // Os totais: só os bens em uso na data (A e B), nunca o baixado, o futuro ou o excluído.
  const custo = 600000 + 240000
  const acum = situacaoNaData(a, la, data).acumulada + situacaoNaData(b, lb, data).acumulada
  ok('cadastro: total do custo é a soma dos em uso', html.includes('$ 8,400.00'))
  ok('cadastro: total da acumulada negativo', html.includes(`$ -${(acum / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`))
  ok('cadastro: valor contábil total', html.includes(`$ ${((custo - acum) / 100).toLocaleString('en-US', { minimumFractionDigits: 2 })}`))
  ok('cadastro: o baixado na lista de baixados', /Disposed assets[\s\S]*Carro[\s\S]*05\/10\/2025/.test(html))
  ok('cadastro: o futuro só contado, no singular', html.includes('1 asset placed in service after 12/31/2025 is not listed.'))
  ok('cadastro: o excluído não aparece', !html.includes('Excluído'))
  ok('cadastro: o grupo pelo rótulo em inglês', html.includes('Furniture and fixtures') && html.includes('Computers and IT equipment')
    && html.includes('Total Furniture and fixtures'))
  // B só tem depreciação até setembro: aviso de pendente, só na tela.
  ok('cadastro: pendente em .so-tela, no singular', /<div class="so-tela">\s*<div class="aviso">⚠ Depreciação ainda não lançada até 12\/2025 em 1 bem:/.test(html))
  ok('cadastro: a conferência em .so-tela', /<div class="so-tela"><h3>Conferência com o Balanço/.test(html))
  ok('cadastro: a conferência em português', /<th>Conta<\/th><th>Uso<\/th><th class="r">No Balanço<\/th><th class="r">No cadastro<\/th><th class="r">Diferença<\/th>/.test(html)
    && html.includes('custo · 2 bens'))
  {
    const { impresso, tela } = partes(html)
    const vazouPt = PORTUGUES.filter(t => impresso.includes(t)), vazouEn = INGLES.filter(t => tela.includes(t))
    ok(`cadastro: o que imprime não tem português fixo (${vazouPt.join(', ')})`, vazouPt.length === 0)
    ok(`cadastro: o que é só da tela não tem inglês fixo (${vazouEn.join(', ')})`, vazouEn.length === 0)
    ok('cadastro: as duas partes existem (a separação não é vazia)', impresso.includes('Fixed Asset Register') && tela.includes('Conferência com o Balanço'))
  }
  // O plural: dois bens futuros, dois pendentes, uma conta com um bem só.
  {
    const c1 = bem({ id: 'C1', descricao: 'C1', emUsoDesde: '2025-01-01' }), c2 = bem({ id: 'C2', descricao: 'C2', emUsoDesde: '2025-03-01' })
    const f1 = bem({ id: 'F1', descricao: 'F1', emUsoDesde: '2026-02-01' }), f2 = bem({ id: 'F2', descricao: 'F2', emUsoDesde: '2026-03-01' })
    const plural = htmlDoCadastroDeBens({
      cliente: 'C', data,
      bens: [doImpresso(c1, [], data), doImpresso(c2, [], data), doImpresso(f1, [], data), doImpresso(f2, [], data)],
      conferencia: [{ conta: 'Equipment', papeis: ['bem', 'acumulada'], livro: 0, cadastro: 1, diferenca: -1, bens: 1 }],
    })
    ok('plural: dois futuros', plural.includes('2 assets placed in service after 12/31/2025 are not listed.'))
    ok('plural: dois pendentes', plural.includes('em 2 bens:'))
    ok('plural: a conta com um bem só, e as duas funções dela', plural.includes('custo + acumulada · 1 bem<'))
  }
  // Toda categoria e todo tipo têm rótulo no impresso (a tela tem os dela, em português).
  eq('rótulo: uma categoria do impresso para cada do cadastro', Object.keys(CATEGORIA_NO_IMPRESSO).sort(), Object.keys(CATEGORIAS_DE_BEM).sort())
  eq('rótulo: um tipo do impresso para cada tipo de lançamento', Object.keys(TIPO_NO_IMPRESSO).sort(), [...TIPOS_DE_LANCAMENTO].sort())
  ok('rótulo: nenhum rótulo do impresso igual ao da tela (exceto Software)',
    Object.entries(CATEGORIA_NO_IMPRESSO).every(([k, r]) => k === 'software' || r !== (CATEGORIAS_DE_BEM as any)[k].rotulo))
  // A conferência que falhou diz por quê, escapado.
  const sem = htmlDoCadastroDeBens({ cliente: 'C', data, bens: [], conferencia: null, erroDaConferencia: `livro ${MAU}` })
  ok('cadastro: conferência que falhou avisa, escapado', sem.includes('A conferência com o Balanço não foi feita: livro &lt;script&gt;') && !/<script/i.test(sem))
  ok('cadastro: sem bens diz que não há', sem.includes('No assets in service on this date.'))
  ok('cadastro: sem bens, total zero', sem.includes('$ 0.00'))
}

// ── O diário ─────────────────────────────────────────────────────────────
{
  const L = (conta: string, debito: number, credito: number, memo: string | null = null) => ({ conta, debito, credito, memo })
  const lancs: LancamentoDoImpresso[] = [
    { numero: 2, data: '2025-12-31', tipo: 'estorno', memo: 'Reversal of #1', motivo: 'errado', quem: 'Ana', vivo: false, numeroDoOriginal: 1, numeroDoEstorno: null, linhas: [L('Accumulated Depreciation', 50000, 0), L('Depreciation Expense', 0, 50000)], total: 50000 },
    { numero: 1, data: '2025-12-31', tipo: 'depreciacao', memo: `Depreciation through 12/2025 ${MAU}`, motivo: `fechamento ${MAU}`, quem: `Bob ${MAU}`, vivo: false, numeroDoOriginal: null, numeroDoEstorno: 2, linhas: [L('Depreciation Expense', 50000, 0, 'Depreciation: Laptop'), L('Accumulated Depreciation', 0, 50000)], total: 50000 },
    { numero: 3, data: '2025-11-30', tipo: 'manual', memo: 'Ajuste', motivo: 'acerto', quem: null, vivo: true, numeroDoOriginal: null, numeroDoEstorno: null, linhas: [L(`Conta ${MAU}`, 1234, 0, `linha ${MAU}`), L('Loan Payable', 0, 1234)], total: 1234 },
  ]
  const html = htmlDoDiario({ cliente: `Cliente ${MAU}`, de: '2025-01-01', ate: '2025-12-31', lancamentos: lancs })
  ok('diário: nenhum <script> cru', !/<script/i.test(html))
  ok('diário: histórico, motivo, quem, conta e memo da linha escapados',
    ['Depreciation through 12/2025 &lt;script&gt;', 'fechamento &lt;script&gt;', 'Bob &lt;script&gt;', 'Conta &lt;script&gt;', 'linha &lt;script&gt;', 'Cliente &lt;script&gt;'].every(t => html.includes(t)))
  ok('diário: o período', html.includes('Journal — 01/01/2025 to 12/31/2025'))
  const ordem = ['#3', '#1', '#2'].map(n => html.indexOf(`<td>${n}</td>`))
  ok('diário: pela data e pelo número', ordem.every(i => i >= 0) && ordem[0] < ordem[1] && ordem[1] < ordem[2])
  ok('diário: as marcas do estorno', html.includes('reverses #1') && html.includes('reversed by #2'))
  ok('diário: o total fecha (débito = crédito)', html.includes('<td class="r">$ 1,012.34</td><td class="r">$ 1,012.34</td>'))
  ok('diário: motivo e quem só na tela', /<div class="so-tela muted">Motivo: errado · por Ana<\/div>/.test(html))
  ok('diário: o memo da linha igual ao do lançamento não se repete', !/Ajuste<span class="muted"> — Ajuste/.test(html))
  ok('diário: o tipo do lançamento em inglês', html.includes(' · Reversal') && html.includes(' · Depreciation') && html.includes(' · Manual entry'))
  {
    const { impresso, tela } = partes(html)
    const vazouPt = PORTUGUES.filter(t => impresso.includes(t))
    ok(`diário: o que imprime não tem português fixo (${vazouPt.join(', ')})`, vazouPt.length === 0)
    ok('diário: o que é só da tela é o motivo e quem lançou', tela.includes('Motivo: acerto') && !tela.includes('Journal'))
  }
  const vazio = htmlDoDiario({ cliente: 'C', de: '2025-01-01', ate: '2025-01-31', lancamentos: [] })
  ok('diário vazio: diz que não há', vazio.includes('No journal entries in this period.') && vazio.includes('$ 0.00'))
  ok('diário: data torta vira traço, não texto cru', htmlDoDiario({ cliente: 'C', de: `<b>`, ate: '2025-01-31', lancamentos: [] }).includes('Journal — — to 01/31/2025'))
}

console.log(`razao-impresso: ${passou} ok, ${falhou} falha(s)`)
if (falhou) process.exit(1)
