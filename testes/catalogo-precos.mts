// testes/catalogo-precos.mts — quando um serviço aparece na fatura
//
// O item nascia com `active` nulo (o POST não gravava) e a fatura exigia
// `= true`: cadastrava-se um serviço e ele não aparecia onde seria usado.

import { ehItemAtivo, FILTRO_ATIVO, rotulosDoCatalogo } from '../lib/catalogo-precos.ts'

let passou = 0, falhou = 0
const eq = (n: string, a: any, b: any) => {
  JSON.stringify(a) === JSON.stringify(b) ? passou++
    : (falhou++, console.log('FALHOU:', n, '\n  obtido:', JSON.stringify(a), '\n  esperado:', JSON.stringify(b)))
}

eq('ativo explicito', ehItemAtivo(true), true)
eq('nulo e ativo -- ninguem desativou', ehItemAtivo(null), true)
eq('indefinido e ativo', ehItemAtivo(undefined), true)
eq('so false desativa', ehItemAtivo(false), false)

// Desativar e um ATO. Nada alem de false pode valer como desativado, senao
// um item volta a sumir por um detalhe de coluna.
eq('zero nao desativa', ehItemAtivo(0), true)
eq('string vazia nao desativa', ehItemAtivo(''), true)
eq('a string "false" nao desativa', ehItemAtivo('false'), true)

// O filtro que vai para o PostgREST tem de dizer a MESMA coisa.
eq('o filtro aceita nulo e true', FILTRO_ATIVO, 'active.is.null,active.eq.true')
eq('o filtro nao menciona false', FILTRO_ATIVO.includes('false'), false)


// ── O seletor mostra o NOME, nunca o preço (decisão do sócio, 12/2026) ──
// Era "Declaração Empresa s/ Contrato · $750.00". O preço continua no campo
// Preço ao lado, preenchido ao escolher.
const cat = [
  { id: 'a', nome: 'Declaração Empresa s/ Contrato', preco: 750 },
  { id: 'b', nome: 'Bookkeeping Mensal', preco: 350 },
]
eq('o rotulo e o nome, sem o preco', rotulosDoCatalogo(cat), [
  { id: 'a', rotulo: 'Declaração Empresa s/ Contrato' },
  { id: 'b', rotulo: 'Bookkeeping Mensal' },
])
eq('nenhum rotulo traz o valor', rotulosDoCatalogo(cat).some(r => /\$|750|350/.test(r.rotulo)), false)
eq('lista vazia', rotulosDoCatalogo([]), [])
eq('espaco sobrando nao aparece', rotulosDoCatalogo([{ id: 'a', nome: '  Payroll   mensal ' }]), [{ id: 'a', rotulo: 'Payroll mensal' }])
eq('servico sem nome nao vira opcao em branco', rotulosDoCatalogo([{ id: 'a', nome: '' }, { id: 'b' }]).map(r => r.rotulo),
  ['(sem nome) (1 de 2)', '(sem nome) (2 de 2)'])

// Nome repetido: sem o preço, as duas opções ficariam IGUAIS.
eq('repetido ganha "(k de n)" em TODOS do grupo, nao so no segundo',
  rotulosDoCatalogo([
    { id: 'x', nome: 'Declaração Empresa' }, { id: 'y', nome: 'Bookkeeping' }, { id: 'z', nome: 'Declaração Empresa' },
  ]).map(r => r.rotulo),
  ['Declaração Empresa (1 de 2)', 'Bookkeeping', 'Declaração Empresa (2 de 2)'])
eq('repetido e o que o olho nao separa: maiuscula, acento, espaco',
  rotulosDoCatalogo([{ id: '1', nome: 'Declaração Empresa' }, { id: '2', nome: ' declaracao  EMPRESA' }]).map(r => r.rotulo),
  ['Declaração Empresa (1 de 2)', 'declaracao EMPRESA (2 de 2)'])
eq('tres iguais e dois grupos ao mesmo tempo',
  rotulosDoCatalogo([
    { id: '1', nome: 'A' }, { id: '2', nome: 'B' }, { id: '3', nome: 'a' }, { id: '4', nome: 'B' }, { id: '5', nome: 'A' },
  ]).map(r => r.rotulo),
  ['A (1 de 3)', 'B (1 de 2)', 'a (2 de 3)', 'B (2 de 2)', 'A (3 de 3)'])
eq('nome parecido nao e repetido', rotulosDoCatalogo([{ id: '1', nome: 'Payroll' }, { id: '2', nome: 'Payroll 2' }]).map(r => r.rotulo),
  ['Payroll', 'Payroll 2'])

// Varredura: 400 catálogos com nomes sorteados de um punhado (para forçar
// repetição) e preços quaisquer. Em todos: mesma ordem e mesmos ids, NENHUMA
// opção igual a outra para o olho, nenhum cifrão, e cada rótulo começa pelo
// nome do serviço.
let semente = 20261210
const sorteio = (n: number) => { semente = (semente * 1103515245 + 12345) % 2147483648; return semente % n }
const POOL = ['Declaração Empresa', 'declaracao empresa', 'Bookkeeping', 'Payroll', 'PAYROLL', ' Sales Tax ', 'ITIN']
const olho = (s: string) => s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
let violacoes = 0
for (let k = 0; k < 400; k++) {
  const lista = Array.from({ length: 1 + sorteio(9) }, (_, i) => ({ id: `s${k}-${i}`, nome: POOL[sorteio(POOL.length)], preco: sorteio(500000) / 100 }))
  const r = rotulosDoCatalogo(lista)
  const ids = r.map(x => x.id).join(',') === lista.map(x => x.id).join(',')
  const unicos = new Set(r.map(x => olho(x.rotulo))).size === r.length
  const semCifrao = r.every(x => !x.rotulo.includes('$'))
  const peloNome = r.every((x, i) => x.rotulo.startsWith(lista[i].nome.replace(/\s+/g, ' ').trim()))
  if (!(ids && unicos && semCifrao && peloNome)) violacoes++
}
eq('varredura: 400 catalogos, nenhuma opcao igual a outra e nenhum preco', violacoes, 0)

console.log(`catalogo-precos: ${passou} passaram, ${falhou} falharam`)
if (falhou) process.exit(1)
