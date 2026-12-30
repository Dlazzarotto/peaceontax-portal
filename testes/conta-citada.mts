// testes/conta-citada.mts — quais contas a descrição de uma transferência cita
//
// "O arquivo é da conta final 3089 e o sistema não reconhece as transferências":
// o Cambridge Savings Bank escreve a outra ponta com UM X colado aos dígitos
// ("Transfer from Excelled Group Holding, Inc X2401"), e o motor só aceitava
// dois ou mais (XX1741). Aqui: o formato do banco, os formatos que já
// funcionavam (nada pode mudar neles) e o que continua não sendo conta.

import { CONTA_CITADA, contasCitadas } from '../lib/conta-citada.ts'

let passou = 0, falhou = 0
const eq = (n: string, a: any, b: any) => {
  JSON.stringify(a) === JSON.stringify(b) ? passou++
    : (falhou++, console.log('FALHOU:', n, '\n  obtido:', JSON.stringify(a), '\n  esperado:', JSON.stringify(b)))
}

// ── O formato do Cambridge Savings Bank ─────────────────────────────────────
eq('X colado: a conta de fora que o banco cita', contasCitadas('Deposit — Deposit Transfer from Excelled Group Holding , Inc X2401'), ['2401'])
eq('X colado: transferência para a outra conta do cliente', contasCitadas('Withdrawal — Withdrawal Transfer to Excelled Group X1741'), ['1741'])
eq('x minúsculo', contasCitadas('transfer to operating x3089'), ['3089'])
eq('SAV seguido de X1234 (antes, nem o SAV salvava)', contasCitadas('TRANSFER FROM SAV X9814'), ['9814'])
eq('as duas pontas no mesmo texto, na ordem', contasCitadas('Transfer from X3089 to X1741'), ['3089', '1741'])
eq('entre parênteses', contasCitadas('Transfer to Payroll (X1741)'), ['1741'])
eq('no começo do texto', contasCitadas('X1741 transfer from'), ['1741'])
eq('depois de hífen', contasCitadas('Online transfer to acct-X2219'), ['2219'])

// ── O que já funcionava continua igual ──────────────────────────────────────
eq('CHK, com o número da confirmação ignorado', contasCitadas('Online Banking transfer from CHK 7495 Confirmation# 1234567890'), ['7495'])
eq('SAV', contasCitadas('Online Banking transfer to SAV 9814'), ['9814'])
eq('XXXXXX1741', contasCitadas('Transfer to Checking XXXXXX1741'), ['1741'])
eq('account ending in', contasCitadas('Transfer to account ending in 3089'), ['3089'])
eq('ending sem o in', contasCitadas('Transfer to card ending 0132'), ['0132'])
eq('reticências', contasCitadas('Transfer to ...1741'), ['1741'])
eq('card', contasCitadas('Payment to card 0132'), ['0132'])
eq('acct com #', contasCitadas('Transfer from acct# 5678'), ['5678'])
eq('asteriscos', contasCitadas('Transfer to **6538'), ['6538'])
eq('bolinhas', contasCitadas('Transfer to ••2219'), ['2219'])

// ── O que continua NÃO sendo conta ──────────────────────────────────────────
eq('número de confirmação (5 dígitos depois das máscaras)', contasCitadas('Zelle XXXXX32635'), [])
eq('X com 5 dígitos', contasCitadas('Transfer to X12345'), [])
eq('X separado dos dígitos', contasCitadas('Transfer from Inc X 2401'), [])
eq('fim de palavra: BOX', contasCitadas('BOX1234 transfer to'), [])
eq('fim de palavra: FAX', contasCitadas('transfer to FAX 1234'), [])
eq('fim de palavra: TX', contasCitadas('transfer to TX1234'), [])
eq('fim de palavra: MAX', contasCitadas('transfer to MAX1234'), [])
eq('dígito antes do X', contasCitadas('transfer to 1X2345'), [])
eq('letra maiúscula antes do X', contasCitadas('transfer to AX1741'), [])
eq('texto sem conta', contasCitadas('Withdrawal — Withdrawal Payroll December 22nd to 28th, 202, 5. Wages'), [])
eq('cheque não é conta', contasCitadas('Check — Check (Check #3192)'), [])
eq('vazio, nulo e indefinido', [contasCitadas(''), contasCitadas(null), contasCitadas(undefined)], [[], [], []])

// ── A constante não guarda estado entre chamadas ────────────────────────────
{
  const t = 'Transfer from X3089 to X1741'
  eq('duas leituras seguidas dão o mesmo', [contasCitadas(t), contasCitadas(t)], [['3089', '1741'], ['3089', '1741']])
  eq('a constante tem as bandeiras do motor (g e i)', CONTA_CITADA.flags, 'gi')
  eq('o lastIndex da constante não anda', CONTA_CITADA.lastIndex, 0)
}

// ── Varredura: a expressão nova só ACRESCENTA a conta do X colado ──────────
// A anterior, copiada do motor como estava. Em todo texto, o que ela lia a
// nova também lê, na mesma ordem; e em texto sem a letra x as duas são iguais.
{
  const ANTES = /(?:chk|sav|checking|savings|acct|account|card|ending(?:\s+in)?|[x*•]{2,}|\.{3})\s*#?\s*(\d{4})(?!\d)/gi
  const lerAntes = (t: string) => {
    const re = new RegExp(ANTES.source, ANTES.flags); const a: string[] = []; let m: RegExpExecArray | null
    while ((m = re.exec(t)) !== null) a.push(m[1])
    return a
  }
  const subsequencia = (curta: string[], longa: string[]) => {
    let i = 0
    for (const x of longa) if (i < curta.length && x === curta[i]) i++
    return i === curta.length
  }
  const pedacos = ['transfer to ', 'transfer from ', 'CHK ', 'SAV ', 'acct# ', 'card ', 'ending in ', '...', 'XX', 'X', 'x', '*', '**', '•',
    '1741', '3089', '2401', '12345', '0', ' ', '-', '(', ')', 'BOX', 'Inc ', 'Conf# ', 'TX', 'MAX', ', ', 'Payroll ']
  let semento = 20261230
  const sorteio = (n: number) => { semento = (semento * 1103515245 + 12345) % 2147483648; return semento % n }
  let contido = 0, igualSemX = 0, semX = 0
  for (let k = 0; k < 3000; k++) {
    let t = ''
    const tamanho = 1 + sorteio(9)
    for (let j = 0; j < tamanho; j++) t += pedacos[sorteio(pedacos.length)]
    const antes = lerAntes(t), agora = contasCitadas(t)
    if (subsequencia(antes, agora)) contido++
    else console.log('  perdeu conta que já lia:', JSON.stringify(t), antes, agora)
    if (!/x/i.test(t)) { semX++; if (JSON.stringify(antes) === JSON.stringify(agora)) igualSemX++ }
  }
  eq('varredura: em 3.000 textos, a nova lê tudo o que a anterior lia, na ordem', contido, 3000)
  eq('varredura: sem a letra x, as duas leem exatamente o mesmo', igualSemX, semX)
  eq('varredura: houve texto sem x para conferir', semX > 100, true)
}

console.log(`conta-citada: ${passou} passaram, ${falhou} falharam`)
if (falhou) process.exit(1)
