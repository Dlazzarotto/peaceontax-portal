// testes/deposito-match.mts — o depósito × os recebimentos que o compõem
//
// A conta de passagem ("Recebimentos a depositar") tem de FECHAR EM ZERO:
//   + recebimentos (bruto) − taxa − transferência para o banco = 0
// Se não fechar, a receita bruta não bate com o 1099-K e a taxa do Stripe
// deixa de ser despesa dedutível.

import { conferirDeposito, linhasDoDeposito, casarRepasse, round2, TOLERANCIA, CONTA_DO_DEPOSITO,
         itemDoTransito, conferirSelecao, nomeNoTexto, textoTrazPagador, pareceStripe, janelaDaForma,
         sugerirRecebimentos, sugerirParaTodos, ordemNaTela, FORMAS_DEPOSITADAS }
  from '../lib/deposito-match.ts'
import type { RecebimentoParaCasar } from '../lib/deposito-match.ts'

let passou = 0, falhou = 0
const eq = (n: string, a: any, b: any) => {
  JSON.stringify(a) === JSON.stringify(b) ? passou++
    : (falhou++, console.log('FALHOU:', n, '\n  obtido:', JSON.stringify(a), '\n  esperado:', JSON.stringify(b)))
}
const rec = (...v: number[]) => v.map((amount, i) => ({ id: `r${i}`, amount }))

// ── Depósito de cheque/Zelle: fecha exato ───────────────────────────────
{
  const c = conferirDeposito(1000, rec(1000))
  eq('cheque: um recebimento, um depósito', c.situacao, 'exato')
  eq('cheque: diferença zero', c.diferenca, 0)
  eq('cheque: pode conciliar', c.podeConciliar, true)
}
{
  const c = conferirDeposito(1750.25, rec(1000, 500.25, 250))
  eq('malote: três cheques num depósito', c.situacao, 'exato')
  eq('malote: soma', c.soma, 1750.25)
}

// ── Repasse do Stripe: chega LÍQUIDO ────────────────────────────────────
{
  const c = conferirDeposito(970, rec(1000))
  eq('stripe: a diferença é taxa', c.situacao, 'taxa')
  eq('stripe: $30 de taxa', c.diferenca, 30)
  eq('stripe: concilia', c.podeConciliar, true)
  eq('stripe: 3% não é suspeito', c.alerta, null)
}
{
  // 14 cobranças num repasse só — o caso real de "mesma conta"
  const cobrancas = rec(...Array.from({ length: 14 }, () => 100))
  const taxa = round2(14 * (100 * 0.029 + 0.30))
  const c = conferirDeposito(round2(1400 - taxa), cobrancas)
  eq('repasse de 14 cobranças: taxa', c.diferenca, taxa)
  eq('repasse de 14 cobranças: concilia', c.podeConciliar, true)
}

// ── Depósito MAIOR que os recebimentos: falta lançar ────────────────────
{
  const c = conferirDeposito(1500, rec(1000))
  eq('entrou mais do que se explica', c.situacao, 'falta_recebimento')
  eq('e NÃO concilia -- depósito não vira receita sozinho', c.podeConciliar, false)
  eq('a diferença é negativa', c.diferenca, -500)
  eq('a mensagem diz quanto falta', c.mensagem.includes('$500.00'), true)
}

// ── Nada escolhido ──────────────────────────────────────────────────────
{
  const c = conferirDeposito(970, [])
  eq('sem seleção não concilia', c.podeConciliar, false)
  eq('sem seleção tem situação própria', c.situacao, 'sem_selecao')
}

// ── O alerta de taxa implausível ────────────────────────────────────────
{
  const c = conferirDeposito(800, rec(1000))
  eq('20% de retenção concilia (pode haver reembolso no repasse)', c.podeConciliar, true)
  eq('mas avisa', c.alerta !== null, true)
}
{
  const c = conferirDeposito(903, rec(1000))
  eq('9,7% ainda avisa? nao -- o limite e 10%', c.alerta, null)
}

// ── Ruído de ponto flutuante ────────────────────────────────────────────
{
  const c = conferirDeposito(0.1 + 0.2, rec(0.3))
  eq('0.1+0.2 nao inventa diferenca', c.situacao, 'exato')
}
{
  const c = conferirDeposito(999.99, rec(1000))
  eq('um centavo JA e diferenca', c.situacao, 'taxa')
  eq('um centavo de taxa', c.diferenca, 0.01)
}
eq('a tolerancia e meio centavo', TOLERANCIA, 0.005)

// ── As linhas gravadas: a conta de passagem ZERA ────────────────────────
{
  const l = linhasDoDeposito(970, rec(1000))
  eq('transferência sai pelo valor do banco', l.transferencia.amount, -970)
  eq('transferência não é despesa', l.transferencia.category, CONTA_DO_DEPOSITO)
  eq('taxa de $30 como despesa', l.taxa, { amount: -30, category: 'Taxas de processamento' })
  eq('A CONTA DE PASSAGEM ZERA', l.conferencia, 0)
}
{
  const l = linhasDoDeposito(1750.25, rec(1000, 500.25, 250))
  eq('sem taxa não cria linha de taxa', l.taxa, null)
  eq('e zera igual', l.conferencia, 0)
}
{
  // Centavos que não dividem redondo
  const l = linhasDoDeposito(96.77, rec(33.33, 33.33, 33.34))
  eq('centavo quebrado: taxa', l.taxa?.amount, -3.23)
  eq('centavo quebrado: zera', l.conferencia, 0)
}
{
  const l = linhasDoDeposito(1500, rec(1000))
  eq('depósito maior não vira taxa negativa', l.taxa, null)
  eq('e a conferência acusa que NÃO fecha', l.conferencia, -500)
}

// ── Casar o repasse do Stripe com os recebimentos ───────────────────────
{
  const r = casarRepasse(['ch_1', 'pi_2'], [
    { id: 'a', stripe_object: 'ch_1', reference: null },
    { id: 'b', stripe_object: 'cs_9', reference: 'pi_2' },
    { id: 'c', stripe_object: 'ch_zelle', reference: null },
  ])
  eq('casa pela cobrança e pela intenção, nas duas colunas', r.casados, ['a', 'b'])
  eq('o que não é do repasse sobra', r.naoCasados, ['c'])
  eq('e o repasse não tem cobrança órfã', r.semRecebimento, [])
}
{
  const r = casarRepasse(['ch_1', 'ch_2'], [{ id: 'a', stripe_object: 'ch_1' }])
  eq('cobrança no repasse sem recebimento lançado APARECE', r.semRecebimento, ['ch_2'])
}
{
  const r = casarRepasse([], [{ id: 'a', stripe_object: null, reference: null }])
  eq('recebimento sem chave do Stripe nunca casa por engano', r.casados, [])
  eq('e sobra para o cheque', r.naoCasados, ['a'])
}
// A cobrança chega com DUAS chaves (ch_ e pi_) e o recebimento guarda uma.
// Contada por chave, a cobrança casada pelo intent sobrava com o ch_ e a tela
// dizia "N cobrança(s) sem recebimento" de um repasse inteiro casado.
{
  const r = casarRepasse([['ch_1', 'pi_1'], ['ch_2', 'pi_2'], ['py_3', 'pi_3']], [
    { id: 'a', stripe_object: 'cs_1', reference: 'pi_1' },   // Checkout: sessão + intent
    { id: 'b', stripe_object: 'pi_2', reference: 'pi_2' },   // PaymentIntent solto
    { id: 'c', stripe_object: 'in_3', reference: 'pi_3' },   // mensalidade: invoice + intent
  ])
  eq('repasse inteiro casado pelo intent: nenhuma cobrança órfã', r.semRecebimento, [])
  eq('os três casam', r.casados, ['a', 'b', 'c'])
}
{
  const r = casarRepasse([['ch_1', 'pi_1'], ['ch_2', 'pi_2']], [{ id: 'a', stripe_object: 'cs_1', reference: 'pi_1' }])
  eq('a cobrança sem recebimento conta UMA vez, pela primeira chave', r.semRecebimento, ['ch_2'])
}
{
  const r = casarRepasse([['ch_1', 'pi_1']], [{ id: 'a', stripe_object: 'ch_1', reference: null }])
  eq('casar pela cobrança (ch_) também fecha o grupo', r.semRecebimento, [])
}
{
  const r = casarRepasse([['ch_1', 'pi_1'], 'ch_9', [], ['', null as any]], [{ id: 'a', reference: 'pi_1' }])
  eq('texto solto é uma cobrança de uma chave; grupo vazio não conta', r.semRecebimento, ['ch_9'])
}

// ── A TELA soma o item COMO A ROTA O MONTA ──────────────────────────────
// O defeito: a rota mandava { valor } e a tela somava `amount` — "Bruto
// escolhido $0.00", "faltam $100" e o Conciliar sempre travado. Este bloco
// compõe as duas pontas: a linha do banco passa por itemDoTransito (a rota) e
// por conferirSelecao (a tela).
{
  // A linha real da conta de passagem, como o PostgREST a devolve (numeric vem texto)
  const linha = { id: 'bt-gustavo', tx_date: '2026-10-14', description: 'Gustavo de Lima — INV-2026-0033 (zelle)', amount: '100.00', payment_id: 'p-33' }
  const item = itemDoTransito(linha, 'zelle')
  eq('item: o valor vem do amount, em número', item.valor, 100)
  eq('item: a data é o dia', item.data, '2026-10-14')
  eq('item: a forma vai junto', item.forma, 'zelle')
  const c = conferirSelecao(100, [item, itemDoTransito({ id: 'outro', tx_date: '2026-10-14', amount: 650 }, 'card')], { 'bt-gustavo': true })
  eq('o Zelle de $100 marcado FECHA EXATO', c.situacao, 'exato')
  eq('o bruto escolhido é $100, não $0', c.soma, 100)
  eq('e o Conciliar libera', c.podeConciliar, true)
  eq('os ids que vão à rota são os que se somou', c.ids, ['bt-gustavo'])
  // O jeito antigo, para registro: a conta lendo `amount` de um item que só tem `valor`
  eq('o defeito reproduzido: somar o item da rota por amount dá zero', conferirDeposito(100, [item] as any).soma, 0)
}
{
  const t = [itemDoTransito({ id: 'a', tx_date: '2026-10-01', amount: 1000 }, 'card'),
             itemDoTransito({ id: 'b', tx_date: '2026-10-01', amount: 500.25 }, 'card')]
  const c = conferirSelecao(1455.24, t, { a: true, b: true })
  eq('repasse: bruto dos dois marcados', c.soma, 1500.25)
  eq('repasse: a diferença é taxa', c.situacao, 'taxa')
  eq('repasse: ids na ordem da lista', c.ids, ['a', 'b'])
  const nada = conferirSelecao(100, t, {})
  eq('nada marcado: pede a seleção', nada.situacao, 'sem_selecao')
  eq('nada marcado: nenhum id', nada.ids, [])
  const fantasma = conferirSelecao(100, t, { naoExiste: true })
  eq('marca de item que não está na lista não soma nem vai à rota', [fantasma.situacao, fantasma.ids], ['sem_selecao', []])
}

// ── O nome do cliente no texto do banco ─────────────────────────────────
{
  const Z = 'Zelle payment from GUSTAVO DELIMA Conf# 0KA70JOTF'
  eq('o caso real: "Gustavo de Lima" × "GUSTAVO DELIMA"', nomeNoTexto('Gustavo de Lima', Z), true)
  eq('outra pessoa não casa', nomeNoTexto('Maria Souza', Z), false)
  eq('empresa com sufixo', nomeNoTexto('KHAOS Services Inc', 'Zelle payment from KHAOS SERVICES INC Conf# A1'), true)
  eq('empresa sem o sufixo no banco', nomeNoTexto('Lumen Group Company', 'Zelle payment from LUMEN GROUP Conf# B2'), true)
  eq('Neto não identifica: "Marcio J Campos Neto" × "MARCIO CAMPOS"', nomeNoTexto('Marcio J Campos Neto', 'Zelle from MARCIO CAMPOS'), true)
  eq('acento não importa', nomeNoTexto('José Conceição', 'ZELLE FROM JOSE CONCEICAO'), true)
  eq('ordem trocada no banco', nomeNoTexto('Elenir T Oliveira', 'Zelle from OLIVEIRA ELENIR'), true)
  eq('só o primeiro nome NÃO basta', nomeNoTexto('Gustavo de Lima', 'Zelle from GUSTAVO SANTOS'), false)
  eq('nome curto sozinho nunca casa', nomeNoTexto('Ana', 'BANANA REPUBLIC'), false)
  eq('nome vazio não casa', nomeNoTexto('', Z), false)
  eq('texto vazio não casa', nomeNoTexto('Gustavo de Lima', ''), false)
  eq('só sufixo jurídico não é nome', nomeNoTexto('LLC', 'ZELLE FROM ACME LLC'), false)
  // Palavras INTEIRAS: o nome não pode estar escondido dentro de outro nome.
  // Com o mesmo valor na mesma semana, o recebimento de outra pessoa viria
  // marcado, e a tela diria que o nome bate.
  eq('"Ana Lima" NÃO está em "JULIANA LIMA"', nomeNoTexto('Ana Lima', 'Zelle payment from JULIANA LIMA Conf# 1'), false)
  eq('"Ana Lima" está em "ANA LIMA"', nomeNoTexto('Ana Lima', 'Zelle payment from ANA LIMA Conf# 1'), true)
  eq('"Rafael Luiz Teixeira" NÃO está em "RAFAELA TEIXEIRA"', nomeNoTexto('Rafael Luiz Teixeira', 'Zelle from RAFAELA TEIXEIRA'), false)
  eq('"Rafael Luiz Teixeira" está em "RAFAEL TEIXEIRA"', nomeNoTexto('Rafael Luiz Teixeira', 'Zelle from RAFAEL TEIXEIRA'), true)
  eq('"Leo Santos" NÃO está em "CLEO SANTOS"', nomeNoTexto('Leo Santos', 'ZELLE FROM CLEO SANTOS'), false)
  eq('"Lima Costa" NÃO está em "PALIMA COSTAS"', nomeNoTexto('Lima Costa', 'ZELLE FROM PALIMA COSTAS'), false)
  eq('colado no cadastro, separado no banco', nomeNoTexto('Gustavo Delima', 'ZELLE FROM GUSTAVO DE LIMA'), true)
  eq('apóstrofo: "D\'Angelo Rossi" × "DANGELO ROSSI"', nomeNoTexto("D'Angelo Rossi", 'ZELLE FROM DANGELO ROSSI'), true)
  eq('apóstrofo: "D\'Angelo Rossi" × "D ANGELO ROSSI"', nomeNoTexto("D'Angelo Rossi", 'ZELLE FROM D ANGELO ROSSI'), true)
  eq('pontuação colada ao nome', nomeNoTexto('Gustavo de Lima', 'ZELLE FROM:GUSTAVO DE LIMA REF#123'), true)
  eq('nome cortado pelo banco não casa (o lado seguro)', nomeNoTexto('Gustavo de Lima', 'ZELLE FROM GUSTAVO DE LI'), false)
}
{
  eq('Zelle traz o pagador', textoTrazPagador('Zelle payment from X'), true)
  eq('depósito de balcão não traz', textoTrazPagador('DEPOSIT'), false)
  eq('depósito pelo celular não traz', textoTrazPagador('Mobile Deposit'), false)
  eq('repasse do Stripe', pareceStripe('STRIPE TRANSFER ST-ABC'), true)
  eq('Zelle não é Stripe', pareceStripe('Zelle payment from X'), false)
}

// ── As formas que a firma leva ao banco: lista FECHADA ──────────────────
{
  eq('a lista', [...FORMAS_DEPOSITADAS], ['zelle', 'wire', 'check', 'cash', 'venmo'])
  for (const f of ['card', 'ach', 'external', 'other', 'klarna', '', null]) {
    eq(`"${f}" não tem janela (chega no repasse, ou não diz como chegou)`, janelaDaForma(f as any), null)
  }
  eq('Zelle: poucos dias para cada lado', janelaDaForma('zelle'), { antes: 3, depois: 5 })
  eq('cheque: até um mês depois', janelaDaForma('check'), { antes: 3, depois: 30 })
  eq('maiúscula não muda', janelaDaForma('ZELLE'), { antes: 3, depois: 5 })
}

// ── A sugestão ───────────────────────────────────────────────────────────
const R = (id: string, data: string, valor: number, forma: string | null, ...nomes: string[]): RecebimentoParaCasar =>
  ({ id, data, valor, forma, nomes })
const DEP = (data: string, descricao: string, valor: number) => ({ data, descricao, valor })
{
  // O caso da tela do sócio: 62 recebimentos em trânsito, o Zelle de $100 no meio.
  const transito = [
    R('dl', '2026-08-19', 1, 'card', 'David Lazzarotto'),
    R('tav', '2026-09-13', 100, 'card', 'Tavares master painting inc'),
    R('bos', '2026-10-05', 100, 'card', 'BOSTON PRO QUALITY SERVICES'),
    R('alla', '2026-10-14', 1500, 'cash', 'Alla General Services Corp'),
    R('gus', '2026-10-14', 100, 'zelle', 'Gustavo de Lima'),
    R('kh', '2026-11-05', 1050, 'zelle', 'KHAOS Services Inc'),
  ]
  const s = sugerirRecebimentos(DEP('2026-10-14', 'Zelle payment from GUSTAVO DELIMA Conf# 0KA70JOTF', 100), transito)
  eq('o caso real: sugere o Zelle do Gustavo', s?.marcar, ['gus'])
  eq('o caso real: pelo nome', s?.forca, 'nome')
  eq('o caso real: os cartões de $100 não são candidatos (vêm no repasse)', s?.candidatos, ['gus'])
}
{
  const t = [R('a', '2026-10-14', 100, 'zelle', 'Gustavo de Lima')]
  eq('valor diferente por um centavo não é candidato', sugerirRecebimentos(DEP('2026-10-14', 'Zelle from GUSTAVO DELIMA', 100.01), t), null)
  eq('Zelle fora da janela (6 dias depois) não é candidato', sugerirRecebimentos(DEP('2026-10-20', 'Zelle from GUSTAVO DELIMA', 100), t), null)
  eq('Zelle 5 dias depois ainda é', sugerirRecebimentos(DEP('2026-10-19', 'Zelle from GUSTAVO DELIMA', 100), t)?.marcar, ['a'])
  eq('depósito 3 dias ANTES do lançamento da mesa ainda é', sugerirRecebimentos(DEP('2026-10-11', 'Zelle from GUSTAVO DELIMA', 100), t)?.marcar, ['a'])
  eq('4 dias antes já não é', sugerirRecebimentos(DEP('2026-10-10', 'Zelle from GUSTAVO DELIMA', 100), t), null)
  eq('repasse do Stripe nunca tem esta sugestão', sugerirRecebimentos(DEP('2026-10-14', 'STRIPE TRANSFER', 100), t), null)
  eq('saída não é depósito', sugerirRecebimentos(DEP('2026-10-14', 'Zelle from GUSTAVO DELIMA', -100), t), null)
  eq('sem trânsito, sem sugestão', sugerirRecebimentos(DEP('2026-10-14', 'X', 100), []), null)
}
{
  // Cheque: depositado dias depois, e o banco não diz de quem é
  const t = [R('ch', '2026-11-02', 480, 'check', 'Renato C Bispo')]
  const s = sugerirRecebimentos(DEP('2026-11-20', 'DEPOSIT', 480), t)
  eq('cheque único na janela, banco sem nome: vem marcado', s?.marcar, ['ch'])
  eq('cheque: como único, para conferir', s?.forca, 'unico')
  eq('cheque 31 dias depois: fora', sugerirRecebimentos(DEP('2026-12-03', 'DEPOSIT', 480), t), null)
}
{
  // O banco diz de quem veio, e é outra pessoa: não marca
  const t = [R('a', '2026-10-14', 100, 'zelle', 'Gustavo de Lima')]
  const s = sugerirRecebimentos(DEP('2026-10-14', 'Zelle payment from MARIA SOUZA Conf# X', 100), t)
  eq('pagador diferente: ninguém marcado', s?.marcar, [])
  eq('pagador diferente: conferir', s?.forca, 'conferir')
  eq('pagador diferente: o candidato continua no topo', s?.candidatos, ['a'])
}
{
  // Dois cheques de $500 sem nome: não se escolhe por palpite
  const t = [R('a', '2026-11-01', 500, 'check', 'A Corp'), R('b', '2026-11-03', 500, 'cash', 'B Corp')]
  const s = sugerirRecebimentos(DEP('2026-11-10', 'DEPOSIT', 500), t)
  eq('dois candidatos sem nome: ninguém marcado', s?.marcar, [])
  eq('dois candidatos: os dois listados', [...(s?.candidatos || [])].sort(), ['a', 'b'])
}
{
  // Dois do mesmo nome: vale o mais perto da data, se só um está ali
  const t = [R('a', '2026-10-14', 100, 'zelle', 'Gustavo de Lima'), R('b', '2026-10-17', 100, 'zelle', 'Gustavo de Lima')]
  eq('mesmo nome: o do dia', sugerirRecebimentos(DEP('2026-10-14', 'Zelle from GUSTAVO DELIMA', 100), t)?.marcar, ['a'])
  eq('mesmo nome: o outro dia leva o outro', sugerirRecebimentos(DEP('2026-10-17', 'Zelle from GUSTAVO DELIMA', 100), t)?.marcar, ['b'])
  const empate = sugerirRecebimentos(DEP('2026-10-15', 'Zelle from GUSTAVO DELIMA', 100),
    [R('a', '2026-10-14', 100, 'zelle', 'Gustavo de Lima'), R('b', '2026-10-16', 100, 'zelle', 'Gustavo de Lima')])
  eq('mesmo nome à mesma distância: conferir', [empate?.forca, empate?.marcar], ['conferir', []])
}
{
  // O nome vence o candidato sem nome
  const t = [R('outro', '2026-10-14', 100, 'zelle', 'Maria Souza'), R('gus', '2026-10-15', 100, 'zelle', 'Gustavo de Lima')]
  const s = sugerirRecebimentos(DEP('2026-10-14', 'Zelle from GUSTAVO DELIMA', 100), t)
  eq('o do nome é marcado, mesmo mais longe', s?.marcar, ['gus'])
  eq('e vem primeiro na lista', s?.candidatos[0], 'gus')
}
{
  // A razão social também serve
  const t = [R('k', '2026-11-05', 1050, 'zelle', 'Kleber Oliveira', 'KHAOS Services Inc')]
  eq('pela razão social', sugerirRecebimentos(DEP('2026-11-05', 'Zelle payment from KHAOS SERVICES INC', 1050), t)?.forca, 'nome')
}

// ── Um recebimento nunca vem marcado em dois depósitos ──────────────────
{
  const t = [R('ch', '2026-11-02', 480, 'check', 'Renato C Bispo')]
  const m = sugerirParaTodos([
    { id: 'd1', ...DEP('2026-11-10', 'DEPOSIT', 480) },
    { id: 'd2', ...DEP('2026-11-20', 'DEPOSIT', 480) },
  ], t)
  eq('mesmo cheque para dois depósitos: o mais perto leva', m.get('d1')?.marcar, ['ch'])
  eq('e o outro vira conferir', [m.get('d2')?.forca, m.get('d2')?.marcar], ['conferir', []])
}
{
  const t = [R('gus', '2026-10-14', 100, 'zelle', 'Gustavo de Lima')]
  const m = sugerirParaTodos([
    { id: 'sem', ...DEP('2026-10-14', 'DEPOSIT', 100) },
    { id: 'com', ...DEP('2026-10-15', 'Zelle from GUSTAVO DELIMA', 100) },
  ], t)
  eq('o nome vence o único, mesmo mais longe', m.get('com')?.marcar, ['gus'])
  eq('o único perde a marca', m.get('sem')?.marcar, [])
}
{
  const t = [R('x', '2026-11-05', 200, 'cash', 'A')]
  const m = sugerirParaTodos([
    { id: 'd1', ...DEP('2026-11-08', 'DEPOSIT', 200) },
    { id: 'd2', ...DEP('2026-11-08', 'COUNTER CREDIT', 200) },
  ], t)
  eq('empate de verdade: ninguém leva', [m.get('d1')?.marcar, m.get('d2')?.marcar], [[], []])
}

// ── A lista do depósito aberto ──────────────────────────────────────────
{
  const itens = [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }]
  const o = ordemNaTela(itens, { marcar: [], candidatos: ['c', 'a'], forca: 'conferir', motivo: '' })
  eq('candidatos primeiro, na ordem da sugestão', o.map(x => x.item.id), ['c', 'a', 'b', 'd'])
  eq('e marcados como candidatos', o.map(x => x.candidato), [true, true, false, false])
  eq('sem sugestão: a lista como veio', ordemNaTela(itens, null).map(x => x.item.id), ['a', 'b', 'c', 'd'])
  // O que o Stripe marcou vem antes de tudo — na ordem da lista (a de data) —,
  // e não se repete entre os candidatos.
  const r = ordemNaTela(itens, { marcar: [], candidatos: ['c', 'a'], forca: 'conferir', motivo: '' }, ['d', 'a'])
  eq('o do repasse primeiro, depois os candidatos, depois o resto', r.map(x => x.item.id), ['a', 'd', 'c', 'b'])
  eq('marcados como do repasse', r.map(x => x.doRepasse), [true, true, false, false])
  eq('o candidato que é do repasse não aparece duas vezes', r.map(x => x.candidato), [false, false, true, false])
  eq('resposta vazia do Stripe não muda nada', ordemNaTela(itens, null, []).map(x => x.item.id), ['a', 'b', 'c', 'd'])
  eq('id do Stripe que não está no trânsito é ignorado', ordemNaTela(itens, null, ['zz']).map(x => x.item.id), ['a', 'b', 'c', 'd'])
}

// ── Varredura: o que a sugestão nunca pode fazer ────────────────────────
{
  let s0 = 7
  const rnd = () => (s0 = (s0 * 1103515245 + 12345) % 2147483648) / 2147483648
  const pick = <T,>(a: T[]) => a[Math.floor(rnd() * a.length)]
  const NOMES = ['Gustavo de Lima', 'Maria Souza', 'KHAOS Services Inc', 'Renato C Bispo', 'Lumen Group Company', 'Ana Paula Reis']
  const FORMAS = ['zelle', 'check', 'cash', 'venmo', 'wire', 'card', 'ach', 'external', 'other', null]
  const VALORES = [100, 250, 480, 500, 1050]
  const dia = (n: number) => new Date(Date.UTC(2026, 9, 1) + n * 86400000).toISOString().slice(0, 10)
  let violacoes = 0, marcadas = 0, conferir = 0
  for (let rodada = 0; rodada < 400; rodada++) {
    const transito = Array.from({ length: 2 + Math.floor(rnd() * 10) }, (_, i) =>
      R(`r${i}`, dia(Math.floor(rnd() * 40)), pick(VALORES), pick(FORMAS), pick(NOMES)))
    const depositos = Array.from({ length: 1 + Math.floor(rnd() * 5) }, (_, i) => ({
      id: `d${i}`, data: dia(Math.floor(rnd() * 40)), valor: pick(VALORES),
      descricao: pick(['DEPOSIT', 'Mobile Deposit', 'STRIPE TRANSFER', `Zelle payment from ${pick(NOMES).toUpperCase()} Conf# Q`, 'Zelle payment from JOHN DOE']),
    }))
    const m = sugerirParaTodos(depositos, transito)
    const usados = new Map<string, number>()
    for (const d of depositos) {
      const s = m.get(d.id)
      if (!s) continue
      if (s.forca === 'conferir') conferir++
      for (const id of s.marcar) {
        marcadas++
        usados.set(id, (usados.get(id) || 0) + 1)
        const r = transito.find(x => x.id === id)!
        const j = janelaDaForma(r.forma)
        const dias = Math.round((Date.parse(d.data + 'T12:00:00Z') - Date.parse(r.data + 'T12:00:00Z')) / 86400000)
        if (Math.round(r.valor * 100) !== Math.round(d.valor * 100)) violacoes++          // valor diferente
        if (!j || dias < -j.antes || dias > j.depois) violacoes++                          // fora da janela ou forma do Stripe
        if (!s.candidatos.includes(id)) violacoes++                                       // marcado fora dos candidatos
        if (s.forca === 'unico' && (s.candidatos.length !== 1 || textoTrazPagador(d.descricao))) violacoes++
        if (s.forca === 'nome' && !r.nomes.some(n => nomeNoTexto(n, d.descricao))) violacoes++
        if (pareceStripe(d.descricao)) violacoes++
      }
      if (s.marcar.length > 1) violacoes++
      if (s.forca === 'conferir' && s.marcar.length) violacoes++
    }
    for (const n of Array.from(usados.values())) if (n > 1) violacoes++                    // um recebimento em dois depósitos
  }
  eq('varredura: 400 cenários sem nenhuma violação', violacoes, 0)
  eq('varredura: e a sugestão aconteceu (não é vazia por construção)', marcadas > 50 && conferir > 20, true)
}

console.log(`deposito-match: ${passou} passaram, ${falhou} falharam`)
if (falhou) process.exit(1)
