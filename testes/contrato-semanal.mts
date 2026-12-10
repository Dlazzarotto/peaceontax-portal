// testes/contrato-semanal.mts — cobrança SEMANAL e QUINZENAL do contrato
// recorrente (pedido do sócio, 12/2026).
//
// O que pode dar errado aqui é calado e é dinheiro: a régua andar no dia
// errado, a segunda semana do mês virar "já emitida" e não sair fatura, o
// Stripe repetir em outro intervalo, a receita mensal do relatório sair com
// o valor de UMA semana. Cada bloco abaixo é um desses.

import {
  INTERVALOS, DIAS_DO_INTERVALO, COBRANCAS_POR_ANO, MESES_DO_INTERVALO, ROTULO_DO_INTERVALO,
  ehIntervalo, ehIntervaloEmDias, rotuloDoIntervalo,
} from '../lib/contrato-recorrente.ts'
import {
  cobrancaAPartirDe, cobrancaSeguinte, decidirEmissao, competenciaDoPeriodo, rotuloDoPeriodo,
  valorMensalEquivalente, recorrenciaDoStripe, porPeriodo, ancoraDoDebito, quandoCobra, diaDaSemana, reguaPorExtenso, dataComDiaDaSemana,
  type PlanoParaEmitir,
} from '../lib/contrato-unico.ts'
import { dataDaFirma } from '../lib/dia-da-firma.ts'

let passou = 0, falhou = 0
const eq = (n: string, a: any, b: any) => {
  JSON.stringify(a) === JSON.stringify(b) ? passou++
    : (falhou++, console.log('FALHOU:', n, '\n  obtido:', JSON.stringify(a), '\n  esperado:', JSON.stringify(b)))
}

// Conta de data INDEPENDENTE do módulo (o teste não pode usar a função que testa).
const mais = (d: string, n: number) => {
  const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10)
}
const entre = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86400000)
const semana = (d: string) => new Date(`${d}T12:00:00Z`).getUTCDay()
// Números "aleatórios" reproduzíveis: a mesma varredura em toda rodada.
let semente = 20261210
const sorteio = (n: number) => { semente = (semente * 1103515245 + 12345) % 2147483648; return semente % n }

// ── 1. As listas ──
eq('os cinco intervalos, do mais curto ao mais longo', [...INTERVALOS], ['weekly', 'biweekly', 'monthly', 'quarterly', 'annual'])
eq('em dias: só semanal e quinzenal', INTERVALOS.filter(i => ehIntervaloEmDias(i)), ['weekly', 'biweekly'])
eq('semanal 7 dias, quinzenal 14 (a cada duas semanas, não "dia 1 e 15")', DIAS_DO_INTERVALO, { weekly: 7, biweekly: 14 })
eq('todo intervalo tem rótulo e cobranças por ano',
   INTERVALOS.every(i => ROTULO_DO_INTERVALO[i] && COBRANCAS_POR_ANO[i] > 0), true)
eq('rótulos', ['weekly', 'biweekly', 'monthly', 'xyz', undefined].map(rotuloDoIntervalo),
   ['semanal', 'quinzenal', 'mensal', 'mensal', 'mensal'])
eq('intervalo que não existe não é intervalo', [ehIntervalo('daily'), ehIntervalo('weekly'), ehIntervaloEmDias('monthly')], [false, true, false])

// ── 2. A régua semanal: o dia da semana do INÍCIO ──
// 2026-12-04 é uma sexta-feira.
eq('ativado no dia do início: cobra hoje', cobrancaAPartirDe(1, '2026-12-04', 'weekly', '2026-12-04'), '2026-12-04')
eq('ativado na segunda: a sexta seguinte', cobrancaAPartirDe(1, '2026-12-04', 'weekly', '2026-12-07'), '2026-12-11')
eq('ativado numa sexta da régua: cobra hoje', cobrancaAPartirDe(1, '2026-12-04', 'weekly', '2026-12-11'), '2026-12-11')
eq('o dia do mês NÃO vale no semanal (28 ignorado)', cobrancaAPartirDe(28, '2026-12-04', 'weekly', '2026-12-07'), '2026-12-11')
eq('a seguinte: sete dias', cobrancaSeguinte(1, '2026-12-04', 'weekly', '2026-12-11'), '2026-12-18')
eq('quinzenal: a sexta da régua, não a mais próxima', cobrancaAPartirDe(1, '2026-12-04', 'biweekly', '2026-12-07'), '2026-12-18')
eq('quinzenal: catorze dias', cobrancaSeguinte(1, '2026-12-04', 'biweekly', '2026-12-18'), '2027-01-01')
eq('início no futuro: espera o início', cobrancaAPartirDe(1, '2027-01-08', 'weekly', '2026-12-10'), '2027-01-08')
eq('sem início: a régua começa no dia de ativar', cobrancaAPartirDe(1, null, 'weekly', '2026-12-10'), '2026-12-10')
eq('virada do ano', cobrancaSeguinte(1, '2026-12-25', 'weekly', '2026-12-25'), '2027-01-01')
eq('horário de verão começando (8/mar) não escorrega', cobrancaSeguinte(1, '2026-03-06', 'weekly', '2026-03-06'), '2026-03-13')
eq('horário de verão acabando (1/nov) não escorrega', cobrancaSeguinte(1, '2026-10-30', 'weekly', '2026-10-30'), '2026-11-06')
eq('fevereiro de ano bissexto', cobrancaSeguinte(1, '2028-02-25', 'weekly', '2028-02-25'), '2028-03-03')
eq('contrato antigo (sexta de 2020): a próxima sexta, sem laço longo', cobrancaAPartirDe(1, '2020-01-03', 'weekly', '2026-12-10'), '2026-12-11')
eq('início ilegível não derruba: devolve uma data', /^\d{4}-\d{2}-\d{2}$/.test(cobrancaAPartirDe(1, 'amanhã', 'weekly', '2026-12-10')), true)

// Varredura: em 600 combinações, a data é da régua, no dia da semana do
// início, não volta para trás e é a PRIMEIRA a partir do dia pedido.
{
  let ruins = 0
  const exemplos: string[] = []
  for (let k = 0; k < 600; k++) {
    const iv = k % 2 ? 'weekly' : 'biweekly'
    const passo = iv === 'weekly' ? 7 : 14
    const inicio = mais('2020-01-01', sorteio(3000))
    const desde = mais('2020-01-01', sorteio(3400))
    const r = cobrancaAPartirDe(1 + sorteio(28), inicio, iv, desde)
    const piso = desde > inicio ? desde : inicio
    const okRegua = entre(inicio, r) % passo === 0 && semana(r) === semana(inicio)
    const okPiso = r >= piso && entre(piso, r) < passo
    const okSeguinte = cobrancaSeguinte(1, inicio, iv, r) === mais(r, passo)
    if (!(okRegua && okPiso && okSeguinte)) { ruins++; if (exemplos.length < 3) exemplos.push(`${iv} ${inicio} ${desde} → ${r}`) }
  }
  eq('varredura da régua em dias (600 casos)', { ruins, exemplos }, { ruins: 0, exemplos: [] })
}

// ── 3. A emissão de UMA cobrança ──
const linhas = [{ description: 'Payroll semanal', quantity: 1, unit_price: 350 }]
const plano = (x: Partial<PlanoParaEmitir> = {}): PlanoParaEmitir => ({
  collection_method: 'fatura', status: 'active', due_day: 1, start_date: '2026-12-04',
  billing_interval: 'weekly', next_charge_date: '2026-12-11', due_days: 7, discount: 0, monthly_amount: 350,
  end_date: null, ...x,
})
{
  const e: any = decidirEmissao(plano(), linhas, '2026-12-11')
  eq('semanal: emite, com a competência = a data da cobrança (não o mês)',
     [e.emitir, e.competencia, e.seguinte, e.vencimento], [true, '2026-12-11', '2026-12-18', '2026-12-18'])
  // O quinzenal que começa em 04/12 tem a régua 04/12 · 18/12: 11/12 nem é data dele.
  const q: any = decidirEmissao(plano({ billing_interval: 'biweekly', start_date: '2026-12-11' }), linhas, '2026-12-11')
  eq('quinzenal: a seguinte é daqui a 14 dias', [q.competencia, q.seguinte], ['2026-12-11', '2026-12-25'])
  const m: any = decidirEmissao(plano({ billing_interval: 'monthly', due_day: 11 }), linhas, '2026-12-11')
  eq('mensal continua com o mês (nada muda para quem já cobra)', [m.competencia, m.seguinte], ['2026-12-01', '2027-01-11'])
  const fim: any = decidirEmissao(plano({ end_date: '2026-12-20', next_charge_date: '2026-12-18' }), linhas, '2026-12-18')
  eq('semanal com fim: a última antes do fim', [fim.emitir, fim.ultima], [true, true])
  const antes: any = decidirEmissao(plano({ end_date: '2026-12-20' }), linhas, '2026-12-18')
  eq('semanal com fim: a atrasada (11/12) ainda não é a última — 18/12 vem antes do fim', [antes.competencia, antes.ultima], ['2026-12-11', false])
}

// ── 4. A rotina diária, quatro meses, com o banco recusando período repetido ──
// Emula o que lib/emissao-contratos.ts faz: emite; se a chave (contrato,
// competência) já existe, conta como "já emitida" e ANDA A RÉGUA — que é
// exatamente o caminho pelo qual uma semana sumiria sem fatura.
function simular(iv: string, inicio: string, de: string, ate: string,
  fora: (d: string) => boolean = () => false, chave: (c: string) => string = c => c) {
  let proxima = cobrancaAPartirDe(1, inicio, iv, de)
  const banco = new Map<string, string>()
  const puladas: string[] = []
  let rodadas = 0
  for (let dia = de; dia <= ate; dia = mais(dia, 1)) {
    if (fora(dia)) continue
    const d: any = decidirEmissao(plano({ billing_interval: iv, start_date: inicio, next_charge_date: proxima }), linhas, dia)
    if (!d.emitir) continue
    rodadas++
    if (banco.has(chave(d.competencia))) puladas.push(proxima)
    else banco.set(chave(d.competencia), d.competencia)
    proxima = d.seguinte
  }
  return { faturas: [...banco.values()], puladas, proxima, rodadas }
}
const sextas = (de: string, ate: string, passo: number) => {
  const out: string[] = []
  for (let d = de; d <= ate; d = mais(d, passo)) out.push(d)
  return out
}
{
  const s = simular('weekly', '2026-12-04', '2026-12-04', '2027-03-31')
  eq('semanal, 4 meses: uma fatura por sexta, nenhuma pulada',
     [s.faturas, s.puladas], [sextas('2026-12-04', '2027-03-31', 7), []])
  eq('dezembro tem QUATRO faturas semanais', s.faturas.filter(c => c.startsWith('2026-12')).length, 4)
  eq('janeiro tem CINCO', s.faturas.filter(c => c.startsWith('2027-01')).length, 5)

  // A rotina fora do ar por 16 dias: volta e põe em dia UMA por rodada, e a
  // competência é a da sexta, não a do dia em que saiu.
  const parada = simular('weekly', '2026-12-04', '2026-12-04', '2027-03-31', d => d >= '2027-01-05' && d <= '2027-01-20')
  eq('rotina parada 16 dias: nenhuma semana perdida', [parada.faturas, parada.puladas], [sextas('2026-12-04', '2027-03-31', 7), []])

  const q = simular('biweekly', '2026-12-04', '2026-12-04', '2027-03-31')
  eq('quinzenal, 4 meses: a cada 14 dias, nenhuma pulada', [q.faturas, q.puladas], [sextas('2026-12-04', '2027-03-31', 14), []])

  // A prova de que a chave importa: com a chave do MÊS (a regra até aqui),
  // só a primeira sexta de cada mês sairia — 13 das 17 semanas puladas.
  const antiga = simular('weekly', '2026-12-04', '2026-12-04', '2027-03-31', () => false, c => `${c.slice(0, 7)}-01`)
  eq('com a chave do mês, 13 semanas sumiriam sem fatura (o defeito evitado)', [antiga.faturas.length, antiga.puladas.length], [4, 13])

  const m = simular('monthly', '2026-12-01', '2026-12-01', '2027-03-31')
  eq('mensal na mesma simulação: uma por mês, como sempre', m.faturas, ['2026-12-01', '2027-01-01', '2027-02-01', '2027-03-01'])
}

// ── 5. O débito: a competência do webhook (início do período do Stripe) ──
eq('competência: semanal e quinzenal = a data', [competenciaDoPeriodo('2026-12-11', 'weekly'), competenciaDoPeriodo('2026-12-11', 'biweekly')],
   ['2026-12-11', '2026-12-11'])
eq('competência: mensal, trimestral, anual e desconhecido = o mês',
   ['monthly', 'quarterly', 'annual', null].map(i => competenciaDoPeriodo('2026-12-11', i)), ['2026-12-01', '2026-12-01', '2026-12-01', '2026-12-01'])
{
  // A âncora do débito é meio-dia UTC da data da régua (lib/plan-checkout.ts)
  // e o Stripe repete em semanas exatas: dois anos de cobranças semanais,
  // atravessando quatro mudanças de horário, dão competências todas
  // diferentes e iguais ao dia do ESCRITÓRIO do início do período.
  for (const iv of ['weekly', 'biweekly'] as const) {
    const passo = DIAS_DO_INTERVALO[iv]
    const ancora = Date.parse('2026-12-11T12:00:00Z')
    const comps: string[] = []
    let fora = 0
    let regua = '2026-12-11'
    for (let k = 0; k < 110; k++) {
      const ts = new Date(ancora + k * passo * 86400000)
      const c = competenciaDoPeriodo(ts.toISOString().slice(0, 10), iv)
      if (c !== dataDaFirma(ts) || c !== regua) fora++
      comps.push(c)
      regua = cobrancaSeguinte(1, '2026-12-11', iv, regua)
    }
    eq(`débito ${iv}: 110 períodos, competências distintas, no dia do escritório e na régua`,
       [new Set(comps).size, fora], [110, 0])
  }
}

// ── 6. O período escrito na fatura ──
eq('período semanal', rotuloDoPeriodo('2026-12-11', 'weekly'), '12/11/2026 – 12/17/2026')
eq('período quinzenal', rotuloDoPeriodo('2026-12-11', 'biweekly'), '12/11/2026 – 12/24/2026')
eq('período semanal atravessando o ano', rotuloDoPeriodo('2026-12-28', 'weekly'), '12/28/2026 – 01/03/2027')
eq('período mensal não muda', rotuloDoPeriodo('2026-12-01', 'monthly'), 'dezembro de 2026')

// ── 7. A receita mensal equivalente (relatório e painel) ──
eq('semanal de $350 = $1,516.67 por mês (× 52 ÷ 12)', valorMensalEquivalente(350, 'weekly'), 1516.67)
eq('quinzenal de $700 = o mesmo $1,516.67', valorMensalEquivalente(700, 'biweekly'), 1516.67)
eq('semanal de $100', valorMensalEquivalente(100, 'weekly'), 433.33)
eq('um centavo quinzenal', valorMensalEquivalente(0.01, 'biweekly'), 0.02)
eq('os de meses não mudam', ['monthly', 'quarterly', 'annual'].map(i => valorMensalEquivalente(300, i)), [300, 100, 25])

// ── 8. O Stripe repete no MESMO intervalo da régua ──
eq('semanal no Stripe', recorrenciaDoStripe('weekly'), { interval: 'week', interval_count: 1 })
eq('quinzenal no Stripe', recorrenciaDoStripe('biweekly'), { interval: 'week', interval_count: 2 })
eq('todo intervalo: o Stripe anda o mesmo tanto que a régua',
   INTERVALOS.every(i => {
     const r = recorrenciaDoStripe(i)
     if (ehIntervaloEmDias(i)) return r.interval === 'week' && r.interval_count * 7 === DIAS_DO_INTERVALO[i]
     const meses = MESES_DO_INTERVALO[i]
     return r.interval === 'year' ? meses === 12 * r.interval_count : r.interval === 'month' && r.interval_count === meses
   }), true)
eq('por período', [porPeriodo('weekly'), porPeriodo('biweekly'), porPeriodo('weekly', 'en'), porPeriodo('biweekly', 'en')],
   ['/semana', '/quinzena', '/week', '/2 weeks'])

// ── 9. A primeira cobrança do débito: 3+ dias à frente, NA régua ──
eq('débito semanal: a sexta da régua a 4 dias', ancoraDoDebito(1, '2026-12-11', 'weekly', '2026-12-07'), '2026-12-11')
eq('débito semanal: a 3 dias ainda serve', ancoraDoDebito(1, '2026-12-11', 'weekly', '2026-12-08'), '2026-12-11')
eq('débito semanal: a 2 dias vai para a sexta seguinte', ancoraDoDebito(1, '2026-12-11', 'weekly', '2026-12-09'), '2026-12-18')
eq('débito quinzenal: a 1 dia pula a quinzena inteira (fica na régua)', ancoraDoDebito(1, '2026-12-11', 'biweekly', '2026-12-10'), '2026-12-25')
{
  let ruins = 0
  for (let k = 0; k < 400; k++) {
    const iv = k % 2 ? 'weekly' : 'biweekly'
    const passo = iv === 'weekly' ? 7 : 14
    const inicio = mais('2026-01-01', sorteio(400))
    const hoje = mais('2026-01-01', sorteio(500))
    const a = ancoraDoDebito(1 + sorteio(28), inicio, iv, hoje)
    const piso = mais(hoje, 3) > inicio ? mais(hoje, 3) : inicio
    if (!(entre(inicio, a) % passo === 0 && a >= piso && entre(piso, a) < passo)) ruins++
  }
  eq('varredura do débito (400): sempre a 3+ dias, na régua, a primeira possível', ruins, 0)
}

// ── 10. "Quando cobra", na tela e no portal ──
eq('mensal: o dia do mês', [quandoCobra({ billing_interval: 'monthly', due_day: 5 }), quandoCobra({ billing_interval: 'quarterly', due_day: 10 }, 'en')],
   ['dia 5', 'day 10'])
eq('semanal: o dia da semana do início', [quandoCobra({ billing_interval: 'weekly', start_date: '2026-12-11' }), quandoCobra({ billing_interval: 'weekly', start_date: '2026-12-11' }, 'en')],
   ['toda sexta-feira', 'every Friday'])
eq('quinzenal', [quandoCobra({ billing_interval: 'biweekly', start_date: '2026-12-11' }), quandoCobra({ billing_interval: 'biweekly', start_date: '2026-12-11' }, 'en')],
   ['sexta-feira, a cada 2 semanas', 'every other Friday'])
eq('sábado e domingo são "todo"', [quandoCobra({ billing_interval: 'weekly', start_date: '2026-12-12' }), quandoCobra({ billing_interval: 'weekly', start_date: '2026-12-13' })],
   ['todo sábado', 'todo domingo'])
eq('sem início: o dia da semana da próxima cobrança (a mesma régua)',
   quandoCobra({ billing_interval: 'weekly', start_date: null, next_charge_date: '2026-12-14' }), 'toda segunda-feira')
eq('sem data nenhuma: não inventa dia', [quandoCobra({ billing_interval: 'weekly' }), quandoCobra({ billing_interval: 'biweekly' }, 'en')],
   ['semanal', 'every 2 weeks'])
eq('mensal sem dia não inventa "dia 5"', quandoCobra({ billing_interval: 'monthly', due_day: null }), 'dia —')
eq('dia da semana: data que não existe é null', [diaDaSemana('2026-12-11'), diaDaSemana('2026-02-30'), diaDaSemana('x')], [5, null, null])

// ── 11. O contrato que o cliente ASSINA (DocuSign) ──
eq('contrato semanal: a régua por extenso, com a data que a fixa',
   [reguaPorExtenso({ billing_interval: 'weekly', start_date: '2026-12-11' }), reguaPorExtenso({ billing_interval: 'weekly', start_date: '2026-12-11' }, 'en')],
   ['toda semana, a partir de 12/11/2026 (sexta-feira)', 'every week, starting 12/11/2026 (Friday)'])
eq('contrato quinzenal: a data diz QUAIS sextas',
   [reguaPorExtenso({ billing_interval: 'biweekly', start_date: '2026-12-11' }), reguaPorExtenso({ billing_interval: 'biweekly', start_date: '2026-12-11' }, 'en')],
   ['a cada duas semanas, a partir de 12/11/2026 (sexta-feira)', 'every two weeks, starting 12/11/2026 (Friday)'])
eq('contrato sem data: não inventa', reguaPorExtenso({ billing_interval: 'biweekly', start_date: null }), 'a cada duas semanas')
eq('contrato com data que não existe usa a próxima cobrança',
   reguaPorExtenso({ billing_interval: 'weekly', start_date: '2026-02-30', next_charge_date: '2026-12-14' }), 'toda semana, a partir de 12/14/2026 (segunda-feira)')
eq('contrato mensal: o texto do dia do mês continua (null aqui)', [reguaPorExtenso({ billing_interval: 'monthly', start_date: '2026-12-11' }), reguaPorExtenso({})], [null, null])

// ── 12. A data com o dia da semana (mensagens da tela e a régua do contrato) ──
eq('data com o dia da semana, nos dois idiomas',
   [dataComDiaDaSemana('2026-12-11'), dataComDiaDaSemana('2026-12-13', 'en'), dataComDiaDaSemana('2026-12-12T15:00:00Z')],
   ['12/11/2026 (sexta-feira)', '12/13/2026 (Sunday)', '12/12/2026 (sábado)'])
eq('data que não existe volta como veio, nunca vira outra data',
   [dataComDiaDaSemana('2026-02-30'), dataComDiaDaSemana(''), dataComDiaDaSemana(null), dataComDiaDaSemana('x')],
   ['2026-02-30', '', '', 'x'])
{
  // varredura: dois anos de datas, o dia da semana bate com o calendário e
  // a data impressa é a mesma que entrou (sem escorregar no horário de verão)
  let ruins = 0
  for (let k = 0; k < 731; k++) {
    const d = new Date(Date.UTC(2026, 0, 1) + k * 86400000)
    const iso = d.toISOString().slice(0, 10)
    const esperado = `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)} (${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d.getUTCDay()]})`
    if (dataComDiaDaSemana(iso, 'en') !== esperado) ruins++
  }
  eq('varredura de 731 dias: o dia da semana e a data conferem', ruins, 0)
}

console.log(`contrato-semanal: ${passou} passaram, ${falhou} falharam`)
process.exit(falhou ? 1 : 0)
