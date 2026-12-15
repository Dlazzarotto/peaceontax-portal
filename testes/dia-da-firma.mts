// testes/dia-da-firma.mts — o corte do dia no fuso do escritório
//
// Decide o que o assistente VÊ. Com a data do servidor (UTC), a lista dele
// zerava às 20h de Malden — no meio do expediente da temporada.

import { dataDaFirma, inicioDoDia, corteDeHoje, janelaDaFirma, FUSO_DA_FIRMA, instante, maisNovoPrimeiro } from '../lib/dia-da-firma.ts'

let passou = 0, falhou = 0
const eq = (n: string, a: any, b: any) => {
  JSON.stringify(a) === JSON.stringify(b) ? passou++
    : (falhou++, console.log('FALHOU:', n, '\n  obtido:', JSON.stringify(a), '\n  esperado:', JSON.stringify(b)))
}

eq('o fuso e o de Massachusetts', FUSO_DA_FIRMA, 'America/New_York')

// ── O caso que motivou o modulo ──
// 21h de Malden em setembro (EDT, -4h) = 01h do dia SEGUINTE em UTC.
// Pela data do servidor seria dia 18; no escritorio ainda e dia 17.
eq('21h de setembro ainda e o mesmo dia no escritorio',
   dataDaFirma(new Date('2026-09-18T01:30:00Z')), '2026-09-17')
eq('e em UTC ja virou',
   new Date('2026-09-18T01:30:00Z').toISOString().slice(0, 10), '2026-09-18')

// ── Horario de verao: EDT (-4h) ──
eq('setembro: o dia comeca as 04:00 UTC',
   inicioDoDia(new Date('2026-09-17T14:00:00Z')).toISOString(), '2026-09-17T04:00:00.000Z')

// ── Horario padrao: EST (-5h) ──
eq('janeiro: o dia comeca as 05:00 UTC',
   inicioDoDia(new Date('2026-01-15T14:00:00Z')).toISOString(), '2026-01-15T05:00:00.000Z')
eq('janeiro, 20h local, ainda e o mesmo dia',
   dataDaFirma(new Date('2026-01-16T01:00:00Z')), '2026-01-15')

// ── Os dois domingos em que o relogio muda ──
// 8 de marco de 2026: 2h vira 3h (EST -> EDT). O dia comecou em EST.
eq('domingo de marco: o dia comeca as 05:00 UTC',
   inicioDoDia(new Date('2026-03-08T18:00:00Z')).toISOString(), '2026-03-08T05:00:00.000Z')
// 1 de novembro de 2026: 2h volta para 1h (EDT -> EST). O dia comecou em EDT.
eq('domingo de novembro: o dia comeca as 04:00 UTC',
   inicioDoDia(new Date('2026-11-01T18:00:00Z')).toISOString(), '2026-11-01T04:00:00.000Z')
// A segunda seguinte ja e EST inteiro
eq('segunda depois da virada: 05:00 UTC',
   inicioDoDia(new Date('2026-11-02T18:00:00Z')).toISOString(), '2026-11-02T05:00:00.000Z')

// ── Meia-noite em ponto pertence ao dia que comeca ──
eq('00:00 local e o inicio do proprio dia',
   inicioDoDia(new Date('2026-09-17T04:00:00Z')).toISOString(), '2026-09-17T04:00:00.000Z')
eq('um minuto antes ainda e o dia anterior',
   dataDaFirma(new Date('2026-09-17T03:59:00Z')), '2026-09-16')

// ── Virada de ano e de mes ──
eq('31 de dezembro as 20h local ainda e dezembro',
   dataDaFirma(new Date('2027-01-01T01:00:00Z')), '2026-12-31')
eq('ultimo dia de fevereiro em ano comum', dataDaFirma(new Date('2026-03-01T04:30:00Z')), '2026-02-28')

// ── O corte e o mesmo instante, em texto ──
{
  const agora = new Date('2026-09-17T14:00:00Z')
  eq('corteDeHoje devolve o inicio do dia',
     corteDeHoje(agora), inicioDoDia(agora).toISOString())
  eq('o corte esta no passado', new Date(corteDeHoje(agora)) <= agora, true)
}

// ── A JANELA DO RELATORIO ──
// O relatorio cortava em UTC: recebimento das 20h do ultimo dia do mes caia
// no mes SEGUINTE. E o numero em que o socio decide.
{
  const j = janelaDaFirma('2026-09-01', '2026-09-30')
  eq('setembro comeca a meia-noite de Malden (04:00 UTC, EDT)',
     j.inicio, '2026-09-01T04:00:00.000Z')
  eq('setembro termina quando outubro comeca, e o fim e EXCLUSIVO',
     j.fimExclusivo, '2026-10-01T04:00:00.000Z')

  // O caso que motivou: 20h30 de 30/09 em Malden = 00h30 de 01/10 em UTC
  const balcaoDaNoite = new Date('2026-10-01T00:30:00Z')
  eq('o recebimento das 20h30 do dia 30 esta DENTRO de setembro',
     balcaoDaNoite >= new Date(j.inicio) && balcaoDaNoite < new Date(j.fimExclusivo), true)
  eq('e em UTC ele pareceria outubro',
     balcaoDaNoite.toISOString().slice(0, 7), '2026-10')
}
{
  // Janeiro: horario padrao, -5h
  const j = janelaDaFirma('2026-01-01', '2026-01-31')
  eq('janeiro comeca as 05:00 UTC (EST)', j.inicio, '2026-01-01T05:00:00.000Z')
  eq('janeiro termina as 05:00 UTC de 1/2', j.fimExclusivo, '2026-02-01T05:00:00.000Z')
}
{
  // Um dia so: a janela tem de ter 24h (fora dos domingos de mudanca)
  const j = janelaDaFirma('2026-06-15', '2026-06-15')
  eq('um dia so fecha em 24 horas',
     (new Date(j.fimExclusivo).getTime() - new Date(j.inicio).getTime()) / 3600000, 24)
}
{
  // Domingo da virada para o horario de verao: o dia tem 23 horas
  const j = janelaDaFirma('2026-03-08', '2026-03-08')
  eq('o domingo em que o relogio adianta tem 23 horas',
     (new Date(j.fimExclusivo).getTime() - new Date(j.inicio).getTime()) / 3600000, 23)
}
{
  // Domingo da volta: 25 horas
  const j = janelaDaFirma('2026-11-01', '2026-11-01')
  eq('o domingo em que o relogio atrasa tem 25 horas',
     (new Date(j.fimExclusivo).getTime() - new Date(j.inicio).getTime()) / 3600000, 25)
}
{
  // Dois periodos seguidos nao podem contar o mesmo instante duas vezes
  const set = janelaDaFirma('2026-09-01', '2026-09-30')
  const out = janelaDaFirma('2026-10-01', '2026-10-31')
  eq('o fim de setembro e o comeco de outubro', set.fimExclusivo, out.inicio)
}

// ── A ordem de instantes gravados pelo banco (o "mais recente") ──
// O texto não serve: o Postgres corta os zeros da fração e o deslocamento
// do fuso muda o texto sem mudar o instante.
eq('instante: o que o PostgREST devolve (fração cortada)', instante('2026-12-15T20:14:47.2233+00:00'), Date.UTC(2026, 11, 15, 20, 14, 47, 223))
eq('instante: seis casas de fração', instante('2026-12-15T20:14:47.224334+00:00'), Date.UTC(2026, 11, 15, 20, 14, 47, 224))
eq('instante: segundo inteiro', instante('2026-12-15T20:14:47+00:00'), Date.UTC(2026, 11, 15, 20, 14, 47, 0))
eq('instante: Z e +00:00 são o mesmo instante', instante('2026-12-15T20:14:47.5Z') === instante('2026-12-15T20:14:47.5+00:00'), true)
eq('instante: -04:00 é quatro horas depois do mesmo relógio em UTC', instante('2026-12-15T07:00:00-04:00') - instante('2026-12-15T07:00:00+00:00'), 4 * 3600 * 1000)
eq('instante: o que não se lê vale -infinito', [instante('ontem'), instante(''), instante(null), instante(undefined)].every(v => v === Number.NEGATIVE_INFINITY), true)
{
  const ordem = (xs: string[]) => xs.map(c => ({ criado_em: c })).sort(maisNovoPrimeiro).map(x => x.criado_em)
  eq('mais novo primeiro: o segundo inteiro vem DEPOIS da fração (na lista do mais novo ao mais antigo)',
    ordem(['2026-12-05T10:00:00+00:00', '2026-12-05T10:00:00.5+00:00']), ['2026-12-05T10:00:00.5+00:00', '2026-12-05T10:00:00+00:00'])
  eq('mais novo primeiro: na virada do horário de verão, pelo instante',
    ordem(['2026-11-01T01:30:00-04:00', '2026-11-01T01:10:00-05:00']), ['2026-11-01T01:10:00-05:00', '2026-11-01T01:30:00-04:00'])
  eq('mais novo primeiro: data ruim vai para o fim', ordem(['xx', '2026-01-01T00:00:00+00:00', '2027-01-01T00:00:00+00:00']), ['2027-01-01T00:00:00+00:00', '2026-01-01T00:00:00+00:00', 'xx'])
  // Empate no milissegundo: fica a ordem em que veio (a do banco, que vê o microssegundo)
  eq('mais novo primeiro: empate no milissegundo mantém a ordem da leitura',
    [{ id: 'b', criado_em: '2026-12-05T10:00:00.123999+00:00' }, { id: 'a', criado_em: '2026-12-05T10:00:00.123001+00:00' }].sort(maisNovoPrimeiro).map(x => x.id), ['b', 'a'])
  // Varredura: em 2.000 pares de instantes aleatórios, com a fração cortada
  // como o Postgres corta e deslocamentos de fuso variados, a ordem é a do número.
  let erradas = 0
  const fmt = (ms: number, desloc: number) => {
    const d = new Date(ms + desloc * 3600 * 1000)
    const p2 = (n: number) => String(n).padStart(2, '0')
    let frac = String(d.getUTCMilliseconds()).padStart(3, '0').replace(/0+$/, '')
    const sinal = desloc < 0 ? '-' : '+'
    return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}T${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())}${frac ? '.' + frac : ''}${sinal}${p2(Math.abs(desloc))}:00`
  }
  let semente = 7
  const aleatorio = () => (semente = (semente * 1103515245 + 12345) % 2147483648) / 2147483648
  for (let k = 0; k < 2000; k++) {
    const base = Date.UTC(2026, 10, 1, 5, 0, 0)
    const x = base + Math.floor(aleatorio() * 4000) * 250, y = base + Math.floor(aleatorio() * 4000) * 250
    const dx = [0, -4, -5][Math.floor(aleatorio() * 3)], dy = [0, -4, -5][Math.floor(aleatorio() * 3)]
    const r = maisNovoPrimeiro({ criado_em: fmt(x, dx) }, { criado_em: fmt(y, dy) })
    if (Math.sign(r) !== Math.sign(y - x)) erradas++
  }
  eq('mais novo primeiro: varredura de 2.000 pares (fração cortada, fusos variados) sem nenhuma errada', erradas, 0)
}

console.log(`dia-da-firma: ${passou} passaram, ${falhou} falharam`)
if (falhou) process.exit(1)
