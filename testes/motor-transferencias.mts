// testes/motor-transferencias.mts — o motor de verdade (applyRulesToClient)
// reconhecendo transferências entre contas do próprio cliente.
//
// "O arquivo é da conta final 3089 e o sistema não reconhece as
// transferências" (Cambridge Savings Bank). Duas causas, as duas aqui:
// (1) o banco escreve a outra ponta com UM X colado ("Transfer from ...
// X1741"), e o motor exigia dois; (2) conta JUNTADA a outra fica inativa e
// vazia, com o nome de antes, e o motor a lia: os 4 dígitos dela empatavam
// com os da conta certa, e com duas contas no mesmo final ele não decidia.
//
// lib/apply-rules.ts não importa nada e recebe o banco por parâmetro: o teste
// roda o motor inteiro contra um banco falso, em memória.

import { applyRulesToClient } from '../lib/apply-rules.ts'

let passou = 0, falhou = 0
const eq = (n: string, a: any, b: any) => {
  JSON.stringify(a) === JSON.stringify(b) ? passou++
    : (falhou++, console.log('FALHOU:', n, '\n  obtido:', JSON.stringify(a), '\n  esperado:', JSON.stringify(b)))
}

type Linha = Record<string, any>

// O suficiente do supabase-js para o motor: select/update com eq, in, or,
// order, range e maybeSingle; o await executa a consulta.
function bancoFalso(tabelas: Record<string, Linha[]>) {
  const consulta = (tabela: string) => {
    let modo: 'select' | 'update' = 'select'
    let valores: Linha = {}
    const filtros: ((l: Linha) => boolean)[] = []
    let ordem: { coluna: string; asc: boolean } | null = null
    let faixa: [number, number] | null = null
    const executar = () => {
      const linhas = (tabelas[tabela] ||= [])
      const alvo = linhas.filter(l => filtros.every(f => f(l)))
      if (modo === 'update') {
        for (const l of alvo) Object.assign(l, valores)
        return { data: null, error: null }
      }
      let saida = alvo.map(l => ({ ...l }))
      if (ordem) {
        const { coluna, asc } = ordem
        saida.sort((a, b) => (a[coluna] < b[coluna] ? -1 : a[coluna] > b[coluna] ? 1 : 0) * (asc ? 1 : -1))
      }
      if (faixa) saida = saida.slice(faixa[0], faixa[1] + 1)
      return { data: saida, error: null }
    }
    const q: any = {
      select: () => q,
      update: (v: Linha) => { modo = 'update'; valores = v; return q },
      eq: (c: string, v: unknown) => { filtros.push(l => l[c] === v); return q },
      in: (c: string, vs: unknown[]) => { filtros.push(l => vs.includes(l[c])); return q },
      or: () => q,   // regras: as do cliente e as gerais — aqui todas valem
      order: (c: string, o?: { ascending?: boolean }) => { ordem = { coluna: c, asc: o?.ascending !== false }; return q },
      range: (a: number, b: number) => { faixa = [a, b]; return q },
      maybeSingle: () => Promise.resolve(executar()).then(r => ({ data: (r.data as Linha[] | null)?.[0] ?? null, error: null })),
      then: (ok: any, erro: any) => Promise.resolve(executar()).then(ok, erro),
    }
    return q
  }
  return { from: consulta }
}

const CLIENTE = 'cli-1'
const conta = (id: string, name: string, type = 'checking', active: boolean | null = true) =>
  ({ id, client_id: CLIENTE, name, account_hint: name, type, active })
const lanc = (id: string, account_id: string, amount: number, description: string, tx_date = '2026-01-05') =>
  ({ id, client_id: CLIENTE, account_id, amount, description, tx_date, status: 'pending', category: null,
     transfer_match_id: null, counterparty_account_id: null })

// As contas do caso: a 3089 (o extrato importado), a 1741 de verdade, a TD,
// e a "Cambridge Savings 1741" antiga, juntada à 3089 (inativa e vazia).
const contasDoCaso = () => [
  conta('a3089', 'Cambridge Savings 3089'),
  conta('a1741', 'Cambridge Savings Bank ...1741'),
  conta('td2219', 'TD Bank TD BUSINESS PREMIER CHECKING ...2219'),
  conta('velha1741', 'Cambridge Savings 1741', 'checking', false),
]
// Uma regra que casa o depósito vindo da holding: a transferência entre
// contas do cliente vence a regra; a da holding (conta de fora) fica com ela.
const regras = () => [
  { pattern: 'transfer from excelled', category: 'Income', priority: 1, client_id: null, direction: 'in',
    match_type: 'contains', amount_op: null, amount_value: null, payee: null, account_id: null },
]
const rodar = async (txs: Linha[], contas = contasDoCaso()) => {
  const tabelas = { clients: [{ id: CLIENTE, business_kind: 'business' }], bookkeeping_rules: regras(), bank_accounts: contas, bank_transactions: txs }
  const n = await applyRulesToClient(bancoFalso(tabelas), CLIENTE)
  const por = (id: string) => tabelas.bank_transactions.find(t => t.id === id)!
  const ver = (id: string) => { const t = por(id); return [t.category, t.counterparty_account_id, t.transfer_match_id, t.status] }
  return { n, ver }
}

// ── O caso real: as duas pontas, com o X sozinho do Cambridge Savings ───────
{
  const { n, ver } = await rodar([
    lanc('t1', 'a3089', 5000, 'Deposit — Deposit Transfer from Excelled Group X1741'),
    lanc('t2', 'a1741', -5000, 'Withdrawal — Withdrawal Transfer to Excelled Group X3089'),
    lanc('t3', 'a3089', 70710, 'Deposit — Deposit Transfer from Excelled Group Holding , Inc X2401'),
  ])
  eq('3089 ← 1741: transferência, com a outra ponta ligada', ver('t1'), ['Transfer', 'a1741', 't2', 'auto'])
  eq('1741 → 3089: a outra ponta, ligada de volta', ver('t2'), ['Transfer', 'a3089', 't1', 'auto'])
  eq('a transferência vence a regra que casaria o texto', ver('t1')[0] === 'Income', false)
  eq('X2401 (conta de fora): não vira transferência, fica com a regra', ver('t3'), ['Income', null, null, 'auto'])
  eq('o motor conta as três que saíram de "não reconhecidas"', n, 3)
}

// ── Só a ponta da 3089 (o extrato da 1741 daquele mês ainda não entrou) ────
// Aqui não há a outra ponta para desempatar: com a conta antiga juntada
// ainda lida pelo motor, ele achava DUAS contas 1741 e não decidia.
{
  const { ver } = await rodar([lanc('t1', 'a3089', 5000, 'Deposit — Deposit Transfer from Excelled Group X1741')])
  eq('a conta juntada (inativa) não empata com a 1741 de verdade', ver('t1'), ['Transfer', 'a1741', null, 'auto'])
}
{
  const { ver } = await rodar([lanc('t1', 'a3089', -800, 'Withdrawal — Withdrawal Transfer to Excelled Group X1741')],
    contasDoCaso().filter(c => c.id !== 'a1741'))
  eq('só a conta juntada tem o final: não há para onde transferir, fica para decisão', ver('t1'), [null, null, null, 'pending'])
}
{
  const contas = contasDoCaso().map(c => c.id === 'velha1741' ? { ...c, active: null } : c)
  const { ver } = await rodar([lanc('t1', 'a3089', 5000, 'Deposit — Deposit Transfer from Excelled Group X1741')], contas)
  // E é o que acontecia em produção quando o motor não decidia: a regra que
  // casa o texto leva a transferência entre contas do cliente como RECEITA.
  eq('active nulo conta como ativa: duas 1741, não decide, e a regra a leva como receita', ver('t1'), ['Income', null, null, 'auto'])
}

// ── O formato que já funcionava continua igual ─────────────────────────────
{
  const { ver } = await rodar([
    lanc('u1', 'td2219', -100, 'Online Banking transfer to CHK 3089 Confirmation# 1234567890', '2026-02-10'),
    lanc('u2', 'a3089', 100, 'Online Banking transfer from CHK 2219 Confirmation# 1234567890', '2026-02-11'),
  ])
  eq('CHK 3089: ligada à 3089', ver('u1'), ['Transfer', 'a3089', 'u2', 'auto'])
  eq('CHK 2219: ligada à TD', ver('u2'), ['Transfer', 'td2219', 'u1', 'auto'])
}
{
  const { ver } = await rodar([
    lanc('v1', 'a3089', -250, 'Withdrawal — Withdrawal Transfer to Excelled Group X1741', '2026-03-01'),
    lanc('v2', 'a1741', 250, 'Deposit — Deposit Transfer from Excelled Group X3089', '2026-03-12'),
  ])
  eq('outra ponta a mais de 7 dias: as duas reconhecidas, sem ligar', [ver('v1'), ver('v2')],
    [['Transfer', 'a1741', null, 'auto'], ['Transfer', 'a3089', null, 'auto']])
}
{
  const { ver } = await rodar([lanc('w1', 'a3089', -3192, 'Check — Check (Check #3192)')])
  eq('cheque não é transferência', ver('w1'), [null, null, null, 'pending'])
}

// ── O cartão juntado: o nome dele também empatava ──────────────────────────
{
  const contas = [
    conta('chk', 'Bank of America ...8301'),
    conta('cartao', 'Capital One Discover it ...2493', 'credit_card'),
    conta('cartaoVelho', 'Discover ...2493', 'credit_card', false),
  ]
  const { ver } = await rodar([lanc('p1', 'chk', -300, 'DISCOVER E-PAYMENT', '2026-04-02')], contas)
  eq('pagamento do cartão pelo nome: a cópia juntada não empata', ver('p1'), ['Credit Card Payment', 'cartao', null, 'auto'])
}

console.log(`motor-transferencias: ${passou} passaram, ${falhou} falharam`)
if (falhou) process.exit(1)
