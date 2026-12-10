// lib/relatorio-fornecedores-servidor.ts — o que o relatório de fornecedores e
// o 1099 LEEM do banco, num lugar só: o relatório (/api/bookkeeping/vendors) e
// o detalhe de cada linha (/api/bookkeeping/vendors/detalhe) leem por aqui.
// Lido de dois jeitos, o detalhe somaria outro número que a linha.
//
// Por DATA (fiscal_year nasce dela) e em páginas de 1000: `.limit(10000)`
// parava em mil sem avisar — e o 1099 saía com fornecedor FALTANDO.

import { todasAsLinhas } from '@/lib/paginar'
import { colunaAusente } from '@/lib/caixa-firma'
import { ehCartao } from '@/lib/tipo-de-conta'
import { ehContaDeDespesa, formularioDoPedido, type Formulario1099 } from '@/lib/relatorio-1099'
import type { LancamentoDoRelatorio } from '@/lib/relatorio-fornecedores'
import type { serviceDb } from '@/lib/service-db'

type Db = ReturnType<typeof serviceDb>

/** Os lançamentos do registro (approved/reviewed) do cliente no período. Consulta que falha devolve o erro — nunca uma lista vazia. */
export async function lerLancamentosDoRelatorio(db: Db, clientId: string, de: string, ate: string) {
  const r = await todasAsLinhas<LancamentoDoRelatorio>(() =>
    db.from('bank_transactions')
      .select('id, tx_date, payee, category, amount, account_id, description')
      .eq('client_id', clientId)
      .gte('tx_date', de).lte('tx_date', ate)
      .in('status', ['approved', 'reviewed']))
  // A paginação ordena por id; o relatório se lê por data
  r.data.sort((a, b) => String(a.tx_date ?? '').localeCompare(String(b.tx_date ?? '')))
  return r
}

/**
 * O que o 1099 precisa além dos lançamentos: as contas marcadas no plano e as
 * contas do cliente que são cartão. Sem as contas não dá para separar o
 * cartão: o 1099 sairia com pagamento que não vai nele — falhar é melhor que
 * errar. "O que é cartão" é UMA definição (`ehCartao`): a importação do
 * QuickBooks gravava `credit`, e a comparação com `credit_card` só deixava o
 * cartão de lá entrar no total do 1099.
 */
export async function lerBaseDo1099(db: Db, clientId: string): Promise<
  | { formularioDaConta: Record<string, Formulario1099>; contas1099: { name: string; form: Formulario1099 }[]; contasDeCartao: string[]; nomeDaConta: Map<string, string> }
  | { status: number; erro: string }> {
  const [{ data: cats, error: errCats }, { data: contasBanco, error: errContas }] = await Promise.all([
    db.from('bookkeeping_categories').select('name, kind, form_1099').not('form_1099', 'is', null),
    db.from('bank_accounts').select('id, name, type').eq('client_id', clientId),
  ])
  if (errCats) {
    return colunaAusente(errCats)
      ? { status: 409, erro: 'O 1099 por conta precisa da migração sql/plano-de-contas-1099-v1.sql. Rode no SQL Editor e abra o relatório de novo.' }
      : { status: 500, erro: `Relatório não gerado — falhou ao ler o plano de contas: ${errCats.message}` }
  }
  if (errContas) return { status: 500, erro: `Relatório não gerado — falhou ao ler as contas do cliente: ${errContas.message}` }
  const formularioDaConta: Record<string, Formulario1099> = {}
  const contas1099: { name: string; form: Formulario1099 }[] = []
  for (const c of (cats || []) as any[]) {
    const f = formularioDoPedido(c.form_1099)
    if (f && ehContaDeDespesa(c.kind)) { formularioDaConta[c.name] = f; contas1099.push({ name: c.name, form: f }) }
  }
  contas1099.sort((a, b) => a.form.localeCompare(b.form) || a.name.localeCompare(b.name))
  const contas = (contasBanco || []) as any[]
  return {
    formularioDaConta, contas1099,
    contasDeCartao: contas.filter(a => ehCartao(a.type)).map(a => a.id),
    nomeDaConta: new Map(contas.map(a => [a.id, a.name])),
  }
}

/** Os nomes das contas bancárias do cliente (o detalhe mostra de qual conta saiu). */
export async function lerNomesDasContas(db: Db, clientId: string) {
  const { data, error } = await db.from('bank_accounts').select('id, name').eq('client_id', clientId)
  if (error) return { erro: error.message } as const
  return { nomes: new Map(((data || []) as any[]).map(a => [a.id, a.name])) } as const
}
