// testes/final-da-conta.mts — o final da conta (lib/final-da-conta.ts).
//
// O caso real: a Activation Church ficou com três cartões 2493 e duas contas
// 8301, porque os importadores criavam conta sozinhos e só barravam nome
// IDÊNTICO. Aqui se confere o final de cada jeito que os bancos e o QuickBooks
// escrevem, a sugestão pelo nome do arquivo, o aviso de conta em dobro e a
// decisão sobre a conta nova (a mesma na rota e na tela).

import {
  finalDaConta, contasComOMesmoFinal, gruposComOMesmoFinal, contaPeloArquivo, decidirContaNova, avisoDeMesmoFinal,
} from '../lib/final-da-conta.ts'

let passou = 0, falhou = 0
const eq = (n: string, a: any, b: any) => {
  JSON.stringify(a) === JSON.stringify(b) ? passou++
    : (falhou++, console.log('FALHOU:', n, '\n  obtido:', JSON.stringify(a), '\n  esperado:', JSON.stringify(b)))
}
const contem = (n: string, txt: any, pedaco: string) =>
  String(txt || '').includes(pedaco) ? passou++
    : (falhou++, console.log('FALHOU:', n, '\n  obtido:', JSON.stringify(txt), '\n  devia conter:', pedaco))

// ── O final, de cada jeito que se escreve ──
eq('Plaid: "...2493"', finalDaConta('Capital One Discover it ...2493'), '2493')
eq('PDF antigo: "Discover ...2493"', finalDaConta('Discover ...2493'), '2493')
eq('com o número do produto antes ("12M")', finalDaConta('Bank of America 12M Flexible CD ...5412'), '5412')
eq('QuickBooks: "- 4258 - 1"', finalDaConta('Business Adv Relationship - 4258 - 1'), '4258')
eq('QuickBooks: "(3005) - 3"', finalDaConta('Business Platinum Card® (3005) - 3'), '3005')
eq('QuickBooks em maiúsculas: "(2493) - 2"', finalDaConta('DISCOVER IT CARD (2493) - 2'), '2493')
eq('dígitos colados ao texto', finalDaConta('CHK1234'), '1234')
eq('reticências unicode', finalDaConta('Savings …6593'), '6593')
eq('o ÚLTIMO grupo de 4: ano antes do final', finalDaConta('Checking 2024 ...1234'), '1234')
eq('sem final: null', finalDaConta('Caixa da igreja'), null)
eq('5 dígitos não são final', finalDaConta('Conta 12345'), null)
eq('3 dígitos não são final', finalDaConta('Conta 123'), null)
eq('data de 8 dígitos não é final', finalDaConta('Extrato 20251226'), null)
eq('nulo: null', finalDaConta(null), null)

// ── A carteira da Activation Church, como estava ──
const AC = [
  { id: 'amex', name: 'American Express Business Platinum Card® ...4003', type: 'credit_card' },
  { id: 'velha', name: 'Bank of America ...8301', type: 'checking' },
  { id: 'cd', name: 'Bank of America 12M Flexible CD ...5412', type: 'checking' },
  { id: 'pea', name: 'Bank of America Peabody ...8301', type: 'checking' },
  { id: 'cap', name: 'Capital One Discover it ...2493', type: 'credit_card' },
  { id: 'disc', name: 'Discover ...2493', type: 'checking' },
  { id: 'disc2', name: 'Discover IT Card ...2493', type: 'credit_card' },
  { id: 'caixa', name: 'Caixa da igreja', type: 'checking' },
]
const grupos = gruposComOMesmoFinal(AC)
eq('aviso: dois grupos em dobro (2493 e 8301), em ordem', grupos.map(g => g.final), ['2493', '8301'])
eq('aviso: os três cartões 2493', grupos[0].contas.map(c => c.id), ['cap', 'disc', 'disc2'])
eq('aviso: as duas 8301', grupos[1].contas.map(c => c.id), ['velha', 'pea'])
// Depois de juntar, a origem fica desativada e sai do aviso.
const juntadas = AC.map(c => (['velha', 'disc', 'disc2'].includes(c.id) ? { ...c, active: false } : c))
eq('aviso: contas desativadas (juntadas) não contam', gruposComOMesmoFinal(juntadas), [])
eq('aviso: conta sem final não entra', gruposComOMesmoFinal([{ id: 'a', name: 'Caixa' }, { id: 'b', name: 'Caixa 2' }]), [])

// ── A conta que o nome do arquivo cita ──
const sug = contaPeloArquivo('Discover-Statement-20251226-2493.pdf', AC.filter(c => !['disc', 'disc2'].includes(c.id)))
eq('arquivo cita 2493: sugere o cartão do Plaid', sug && sug.conta.id, 'cap')
eq('arquivo cita 2493: diz o final', sug && sug.final, '2493')
eq('arquivo sem final (só a data): não sugere', contaPeloArquivo('Discover-AccountActivity-20250126.pdf', AC), null)
eq('três contas com o final citado: não sugere (ambíguo)', contaPeloArquivo('Discover-Statement-20251226-2493.pdf', AC), null)
eq('final citado de conta desativada: não sugere', contaPeloArquivo('extrato-8301.pdf', [{ id: 'v', name: 'BofA ...8301', active: false }]), null)
eq('dois finais citados, uma conta só bate: sugere', contaPeloArquivo('stmt 4003 9999.csv', AC)?.conta.id, 'amex')
eq('dois finais citados, duas contas: não sugere', contaPeloArquivo('transfer 4003 5412.csv', AC), null)
eq('CSV do QuickBooks com o final no nome', contaPeloArquivo('Peabody_8301_2025.csv', AC.filter(c => c.id !== 'velha'))?.conta.id, 'pea')
eq('nome de arquivo vazio: não sugere', contaPeloArquivo('', AC), null)

// ── A conta nova ──
const semDobros = AC.filter(c => !['disc', 'disc2', 'velha'].includes(c.id))
let d = decidirContaNova('Discover ...2493', semDobros, false)
eq('mesmo final de uma existente: recusa', d.ok ? 'ok' : d.motivo, 'mesmo_final')
eq('mesmo final: aponta a existente', d.ok ? [] : d.contas.map(c => c.id), ['cap'])
contem('mesmo final: o texto diz qual e o final', d.ok ? '' : d.mensagem, '"Capital One Discover it ...2493" com o final 2493')
contem('mesmo final: o texto diz como seguir se for outra', d.ok ? '' : d.mensagem, 'É outra conta, com o mesmo final')
eq('mesmo final, confirmado que é outra: passa', decidirContaNova('Chase ...2493', semDobros, true), { ok: true })
eq('final novo: passa', decidirContaNova('Chase Ink ...7777', semDobros, false), { ok: true })
eq('sem final: passa (não dá para comparar)', decidirContaNova('Caixa do evento', semDobros, false), { ok: true })
d = decidirContaNova('capital one discover it   ...2493', semDobros, true)
eq('nome igual, sem diferença de maiúscula e espaço: recusa MESMO confirmado', d.ok ? 'ok' : d.motivo, 'nome_repetido')
contem('nome igual: manda escolher na lista', d.ok ? '' : d.mensagem, 'escolha-a na lista')
d = decidirContaNova('Discover ...2493', [{ id: 'disc', name: 'Discover ...2493', active: false }, ...semDobros], false)
eq('nome igual a uma DESATIVADA: recusa (o banco só admite um nome por cliente)', d.ok ? 'ok' : d.motivo, 'nome_repetido')
contem('nome igual a uma desativada: diz que ela foi juntada', d.ok ? '' : d.mensagem, 'desativada (foi juntada a outra)')
eq('mesmo final só de conta desativada: passa', decidirContaNova('Novo Discover ...2493', [{ id: 'x', name: 'Discover ...2493', active: false }], false), { ok: true })
const duas = decidirContaNova('BofA ...8301', AC, false)
contem('duas existentes com o final: cita as duas', duas.ok ? '' : duas.mensagem, 'as contas "Bank of America ...8301", "Bank of America Peabody ...8301" com o final 8301')
eq('a tela e a rota dizem o MESMO texto', avisoDeMesmoFinal('Discover ...2493', [AC[4]]), (decidirContaNova('Discover ...2493', semDobros, false) as any).mensagem)

console.log(`final-da-conta: ${passou} passaram, ${falhou} falharam`)
if (falhou) process.exit(1)
