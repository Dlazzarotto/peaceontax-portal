// testes/bens-formulario.mts — o formulário do bem (texto, como digitado) →
// o pedido em centavos (lib/bens-formulario.ts), e o caminho de volta.
//
// O que não se confere lendo: que o valor em dólar vira o centavo certo, que
// o mês da depreciação anterior vira o último dia dele, que um ano repetido
// nos valores da declaração é recusado (senão um dos dois sumiria calado), e
// que editar — o bem lido → o formulário → o pedido — devolve exatamente o
// que estava gravado (senão abrir e salvar sem mexer mudaria o bem).

import { readFileSync } from 'node:fs'
import { pedidoDoFormulario, bemParaOBanco, formularioDoBem, type FormularioDoBem } from '../lib/bens-formulario.ts'
import { validarBem, CATEGORIAS_DE_BEM, fimDoMes, type PedidoDoBem } from '../lib/depreciacao.ts'

let passou = 0, falhou = 0
const eq = (n: string, a: any, b: any) => {
  JSON.stringify(a) === JSON.stringify(b) ? passou++
    : (falhou++, console.log('FALHOU:', n, '\n  obtido:', JSON.stringify(a), '\n  esperado:', JSON.stringify(b)))
}
const ok = (n: string, c: boolean) => eq(n, c, true)

const base: FormularioDoBem = {
  descricao: '  Dell Latitude 5440 — recepção ', categoria: 'computadores', emUsoDesde: '2025-03-10',
  custo: '1,250.00', residual: '', vidaMeses: '60',
  contaDoBem: ' Equipment ', contaAcumulada: 'Accumulated Depreciation', contaDespesa: 'Depreciation Expense',
  acumuladaAnterior: '', anteriorAte: '', valoresDeclarados: [],
}
const f = (p: Partial<FormularioDoBem> = {}) => pedidoDoFormulario({ ...base, ...p })

// ── O pedido ─────────────────────────────────────────────────────────────
{
  const r = f()
  eq('válido: o pedido em centavos, sem espaço nas pontas', r.ok && r.pedido, {
    descricao: 'Dell Latitude 5440 — recepção', categoria: 'computadores', emUsoDesde: '2025-03-10',
    custo: 125000, residual: 0, vidaMeses: 60,
    contaDoBem: 'Equipment', contaAcumulada: 'Accumulated Depreciation', contaDespesa: 'Depreciation Expense',
    acumuladaAnterior: 0, anteriorAte: null, valoresDeclarados: {},
  })
  eq('custo com cifrão e sem vírgula', f({ custo: '$1250.5' }).ok && (f({ custo: '$1250.5' }) as any).pedido.custo, 125050)
  eq('vida como número', (f({ vidaMeses: 84 }) as any).pedido.vidaMeses, 84)
  eq('o mês da depreciação anterior vira o último dia dele', (f({ acumuladaAnterior: '300', anteriorAte: '2024-02' }) as any).pedido.anteriorAte, '2024-02-29')
  eq('o último dia do mês serve igual', (f({ acumuladaAnterior: '300', anteriorAte: '2024-12-31' }) as any).pedido.anteriorAte, '2024-12-31')
  eq('residual e anterior em dólar', [(f({ residual: '100' }) as any).pedido.residual, (f({ acumuladaAnterior: '1,000.10', anteriorAte: '2025-06' }) as any).pedido.acumuladaAnterior], [10000, 100010])
  const vd = f({ valoresDeclarados: [{ ano: '2025', valor: '1,250.00' }, { ano: '', valor: '' }, { ano: '2026', valor: '0' }] })
  eq('valores da declaração: em centavos; linha vazia some; zero é um valor', vd.ok && vd.pedido.valoresDeclarados, { 2025: 125000, 2026: 0 })
  const casos: [string, Partial<FormularioDoBem>, RegExp][] = [
    ['custo vazio', { custo: '' }, /Custo inválido/],
    ['custo com texto', { custo: 'mil' }, /Custo inválido/],
    ['custo negativo', { custo: '-5' }, /Custo inválido/],
    ['custo com três decimais', { custo: '10.005' }, /Custo inválido/],
    ['residual torto', { residual: 'x' }, /residual inválido/],
    ['anterior torta', { acumuladaAnterior: '1.2.3' }, /anterior inválida/],
    ['vida vazia', { vidaMeses: '' }, /Vida útil/],
    ['vida quebrada', { vidaMeses: '60.5' }, /Vida útil/],
    ['vida com texto', { vidaMeses: '5 anos' }, /Vida útil/],
    ['mês da anterior no meio do mês', { acumuladaAnterior: '300', anteriorAte: '2024-12-15' }, /mês até onde/],
    ['mês da anterior inexistente', { acumuladaAnterior: '300', anteriorAte: '2024-13' }, /mês até onde/],
    ['ano torto na declaração', { valoresDeclarados: [{ ano: '25', valor: '100' }] }, /Ano inválido/],
    ['ano sem valor na declaração', { valoresDeclarados: [{ ano: '2025', valor: '' }] }, /2025 é inválido/],
    ['valor torto na declaração', { valoresDeclarados: [{ ano: '2025', valor: 'abc' }] }, /2025 é inválido/],
    ['ano repetido na declaração', { valoresDeclarados: [{ ano: '2025', valor: '100' }, { ano: '2025', valor: '200' }] }, /duas vezes/],
  ]
  for (const [n, p, re] of casos) {
    const x = f(p)
    ok(`recusa: ${n}`, x.ok === false && re.test(x.erro))
  }
}

// ── Para o banco: as chaves que as funções leem ──────────────────────────
{
  const r = f({ acumuladaAnterior: '300', anteriorAte: '2025-06', valoresDeclarados: [{ ano: '2025', valor: '10' }] })
  if (!r.ok) throw new Error(r.erro)
  const doBanco = bemParaOBanco(r.pedido, 'tx-1')
  eq('para o banco: snake_case e centavos', doBanco, {
    descricao: 'Dell Latitude 5440 — recepção', categoria: 'computadores', em_uso_desde: '2025-03-10',
    custo: 125000, residual: 0, vida_meses: 60,
    conta_do_bem: 'Equipment', conta_acumulada: 'Accumulated Depreciation', conta_despesa: 'Depreciation Expense',
    acumulada_anterior: 30000, anterior_ate: '2025-06-30', valores_declarados: { 2025: 1000 }, compra_tx_id: 'tx-1',
  })
  // Cada chave tem de ser lida pelas funções do banco (cadastrar_bem / editar_bem): uma chave que
  // só um dos lados conhece seria um campo que a tela manda e o banco ignora, calado.
  const sql = readFileSync(new URL('../sql/razao-geral-funcao-v1.sql', import.meta.url), 'utf8')
  const ignoradas = Object.keys(doBanco).filter(k => !new RegExp(`->>?'${k}'`).test(sql))
  eq('para o banco: toda chave é lida pelas funções do banco', ignoradas, [])
  eq('sem compra: null', bemParaOBanco(r.pedido, null).compra_tx_id, null)
}

// ── O caminho de volta: editar sem mexer não muda o bem ──────────────────
{
  let diferentes = 0, recusados = 0
  const cats = Object.keys(CATEGORIAS_DE_BEM)
  const plano = new Map([
    ['Equipment', { kind: 'asset', active: true }],
    ['Accumulated Depreciation', { kind: 'asset', active: true }],
    ['Depreciation Expense', { kind: 'expense', active: true }],
  ])
  for (let i = 0; i < 500; i++) {
    const custo = 1 + ((i * 104729) % 900000000)
    const residual = i % 3 ? 0 : Math.floor(custo / 10)
    const vidaMeses = 1 + ((i * 37) % 599)
    const ano = 2000 + (i % 25), mes = 1 + (i % 12)
    const emUsoDesde = `${ano}-${String(mes).padStart(2, '0')}-${String(1 + (i % 28)).padStart(2, '0')}`
    const comAnterior = i % 4 === 0
    const anteriorAte = comAnterior ? fimDoMes(ano * 12 + mes - 1 + (i % 7)) : null
    const acumuladaAnterior = comAnterior ? Math.floor((custo - residual) * ((i % 5) / 10)) : 0
    const pedido: PedidoDoBem = {
      descricao: `Bem ${i} <b>&"x"`, categoria: cats[i % cats.length], emUsoDesde, custo, residual, vidaMeses,
      contaDoBem: 'Equipment', contaAcumulada: 'Accumulated Depreciation', contaDespesa: 'Depreciation Expense',
      acumuladaAnterior, anteriorAte: acumuladaAnterior > 0 ? anteriorAte : null,
      valoresDeclarados: i % 6 === 0 ? { [String(ano)]: 0 } : {},
    }
    const volta = pedidoDoFormulario(formularioDoBem(pedido))
    if (volta.ok === false) { recusados++; continue }
    if (JSON.stringify(volta.pedido) !== JSON.stringify(pedido)) diferentes++
  }
  eq('varredura: bem → formulário → pedido devolve o mesmo bem (500 bens)', [diferentes, recusados], [0, 0])
  // E o formulário que passa aqui passa no cadastro (o pedido é o que validarBem confere).
  const r = f()
  ok('o pedido do formulário passa na validação do cadastro', r.ok && validarBem(r.pedido, plano, { hoje: '2026-12-17' }) === null)
}

console.log(`bens-formulario: ${passou} ok, ${falhou} falha(s)`)
if (falhou) process.exit(1)
