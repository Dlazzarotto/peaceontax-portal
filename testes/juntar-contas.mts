// testes/juntar-contas.mts — o que a tela diz antes e a rota responde depois
// de JUNTAR duas contas bancárias (lib/juntar-contas.ts).
//
// Quem decide é o banco (juntar_contas_bancarias, testada no PG 16); aqui se
// confere o texto: que a tela avisa que a conta de origem SAI das listas e
// leva as conciliações — o "mover" antigo dizia só "N lançamentos sairão" e a
// conta seguia no Balanço —, que zero é dito ("nenhum"), nunca omitido, e que
// toda recusa diz que nada foi alterado.

import { avisoAntesDeJuntar, mensagemDaJuncao, recusaDaJuncao, MIGRACOES_DA_JUNCAO } from '../lib/juntar-contas.ts'

let passou = 0, falhou = 0
const eq = (n: string, a: any, b: any) => {
  JSON.stringify(a) === JSON.stringify(b) ? passou++
    : (falhou++, console.log('FALHOU:', n, '\n  obtido:', JSON.stringify(a), '\n  esperado:', JSON.stringify(b)))
}
const contem = (n: string, txt: any, pedaco: string) =>
  String(txt || '').includes(pedaco) ? passou++
    : (falhou++, console.log('FALHOU:', n, '\n  obtido:', JSON.stringify(txt), '\n  devia conter:', pedaco))
const naoContem = (n: string, txt: any, pedaco: string) =>
  !String(txt || '').includes(pedaco) ? passou++
    : (falhou++, console.log('FALHOU:', n, '\n  obtido:', JSON.stringify(txt), '\n  nao devia conter:', pedaco))

const VELHA = 'Bank of America ...8301', PEA = 'Bank of America Peabody ...8301'

// ── Antes: a tela diz o que vai junto e que a origem sai das listas ──
const aviso = avisoAntesDeJuntar(VELHA, PEA, 380)
contem('aviso: quantos e para onde', aviso, `380 lançamentos de "${VELHA}" vão para "${PEA}"`)
contem('aviso: as conciliações vão junto', aviso, 'com as conciliações dela')
contem('aviso: a origem é desativada', aviso, `Depois "${VELHA}" é desativada`)
contem('aviso: sai do seletor da importação', aviso, 'seletor da importação')
contem('aviso: fica no histórico (não se apaga)', aviso, 'fica no histórico')
contem('aviso: um lançamento, singular', avisoAntesDeJuntar(VELHA, PEA, 1), '1 lançamento de')
contem('aviso: um lançamento, verbo no singular', avisoAntesDeJuntar(VELHA, PEA, 1), '" vai para "')
// O caso de agora: o "mover" antigo já levou os lançamentos; sobrou a conciliação.
contem('aviso: sem lançamento ainda leva as conciliações', avisoAntesDeJuntar(VELHA, PEA, 0),
       `"${VELHA}" não tem lançamento; as conciliações dela vão para "${PEA}"`)
contem('aviso: contagem inválida vira zero, não NaN', avisoAntesDeJuntar(VELHA, PEA, NaN), 'não tem lançamento')

// ── Depois: o que foi, com zero dito em voz alta ──
const tudo = mensagemDaJuncao({ ok: true, origem: VELHA, destino: PEA, lancamentos: 380, conciliacoes: 1, possiveis_duplicatas: 0 })
eq('resposta: lançamentos e conciliação',
   tudo, `380 lançamentos e 1 conciliação foram para "${PEA}". "${VELHA}" foi desativada: sai das listas e do seletor da importação, e fica no histórico.`)
contem('resposta: só lançamentos diz que não havia conciliação',
       mensagemDaJuncao({ ok: true, origem: VELHA, destino: PEA, lancamentos: 3, conciliacoes: 0 }), '(nenhuma conciliação a levar)')
eq('resposta: o caso de agora (só a conciliação que sobrou)',
   mensagemDaJuncao({ ok: true, origem: VELHA, destino: PEA, lancamentos: 0, conciliacoes: 1 }).split('. ')[0],
   `1 conciliação foi para "${PEA}" (nenhum lançamento a mover)`)
contem('resposta: nada a mover diz que nada havia',
       mensagemDaJuncao({ ok: true, origem: VELHA, destino: PEA, lancamentos: 0, conciliacoes: 0 }), 'nenhum lançamento, nenhuma conciliação')
contem('resposta: um lançamento, singular',
       mensagemDaJuncao({ ok: true, origem: VELHA, destino: PEA, lancamentos: 1, conciliacoes: 0 }), '1 lançamento foi para')
contem('resposta: duas conciliações, plural',
       mensagemDaJuncao({ ok: true, origem: VELHA, destino: PEA, lancamentos: 0, conciliacoes: 2 }), '2 conciliações foram para')
contem('resposta: repetir diz que já estava desativada',
       mensagemDaJuncao({ ok: true, origem: VELHA, destino: PEA, lancamentos: 0, conciliacoes: 0, ja_estava_inativa: true }), 'já estava desativada')
naoContem('resposta: repetir não diz que desativou agora',
          mensagemDaJuncao({ ok: true, origem: VELHA, destino: PEA, ja_estava_inativa: true }), 'foi desativada')

// ── Possíveis duplicatas: aviso, com quantas ──
const dobro = mensagemDaJuncao({ ok: true, origem: VELHA, destino: PEA, lancamentos: 40, conciliacoes: 0, possiveis_duplicatas: 12 })
contem('duplicatas: quantas', dobro, '⚠️ 12 lançamentos de')
contem('duplicatas: o que fazer', dobro, 'mesmo extrato entrando duas vezes')
contem('duplicatas: uma, singular', mensagemDaJuncao({ ok: true, origem: VELHA, destino: PEA, possiveis_duplicatas: 1 }), '1 lançamento de "' + VELHA + '" tem o mesmo valor')
naoContem('duplicatas: zero não avisa', tudo, '⚠️')

// ── Recusas: cada uma diz o porquê e que nada mudou ──
const r = (erro: string, extra: Record<string, unknown> = {}) => recusaDaJuncao({ ok: false, erro, ...extra })
for (const e of ['pedido_incompleto', 'mesma_conta', 'conta_inexistente', 'outro_cliente', 'destino_inativo',
                 'origem_no_plaid', 'duas_em_andamento', 'mesma_data', 'erro_que_nao_existe']) {
  contem(`recusa ${e}: nada foi alterado`, r(e), 'Nada foi alterado.')
}
contem('recusa Plaid: diz qual conta', r('origem_no_plaid', { origem: PEA }), `"${PEA}" recebe os lançamentos do banco pelo Plaid`)
contem('recusa Plaid: diz o caminho', r('origem_no_plaid', { origem: PEA }), 'sentido contrário')
contem('recusa Plaid: as duas no Plaid é a mesma conta conectada duas vezes', r('origem_no_plaid'), 'conectada duas vezes')
contem('recusa mesma data: diz as datas', r('mesma_data', { datas: '12/31/2024, 01/31/2025' }), 'extrato de 12/31/2024, 01/31/2025')
contem('recusa mesma data: diz por quê', r('mesma_data', { datas: '01/31/2025' }), 'dois saldos para o mesmo dia')
contem('recusa destino inativo: diz qual', r('destino_inativo', { destino: VELHA }), `("${VELHA}") está desativada`)
contem('recusa desconhecida: mostra o código', r('erro_que_nao_existe'), 'erro_que_nao_existe')
contem('recusa sem nada: não fica muda', recusaDaJuncao(null), 'sem motivo informado')

// ── A rota cita as duas migrações quando a função ainda não existe ──
contem('migrações: a trilha', MIGRACOES_DA_JUNCAO, 'sql/juntar-contas-v1.sql')
contem('migrações: a função', MIGRACOES_DA_JUNCAO, 'sql/juntar-contas-funcao-v1.sql')

console.log(`juntar-contas: ${passou} passaram, ${falhou} falharam`)
if (falhou) process.exit(1)
