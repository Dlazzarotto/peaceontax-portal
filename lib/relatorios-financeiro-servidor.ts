// lib/relatorios-financeiro-servidor.ts — o que os relatórios do Financeiro
// LEEM do banco, num lugar só: o relatório (/api/billing/reports) e o detalhe
// de cada linha (/api/billing/reports/detalhe) leem por aqui. Lido de dois
// jeitos, o detalhe somaria outro número que a linha.
//
// Duas regras que os seis relatórios quebravam:
//  · LER TUDO. Nenhum paginava, e o PostgREST corta em mil linhas sem avisar:
//    numa temporada, faturas, itens e recebimentos passam disso, e o relatório
//    saía MENOR, calado — é o número em que o sócio decide;
//  · consulta que falha LANÇA. Em "Recebimentos", "Contas a receber" e "Por
//    serviço" o erro não era lido, e a falha virava "zero no período".
//
// As tabelas do faturamento nasceram no PAINEL, e o repositório não garante
// que todas tenham `id` (a coluna que a paginação ordena). `lerTudo` pagina
// por `id`; se a coluna não existir, faz UMA leitura CONTADA e recusa quando o
// banco diz que há mais do que veio — nunca um relatório truncado calado,
// nunca um relatório que hoje funciona derrubado por uma suposição de schema.

import { todasAsLinhas } from '@/lib/paginar'
import { colunaAusente } from '@/lib/caixa-firma'
import type { serviceDb } from '@/lib/service-db'

type Db = ReturnType<typeof serviceDb>
export interface Janela { inicio: string; fimExclusivo: string }

/** `monta(contar)` devolve a consulta; com `contar`, pedindo a contagem exata. */
async function lerTudo<T = any>(oque: string, monta: (contar?: boolean) => any): Promise<T[]> {
  const r = await todasAsLinhas<T>(() => monta())
  if (!r.error) return r.data
  // Só a falta do `id` (a coluna da paginação) leva à leitura contada; outra
  // coluna que falta é erro de verdade e sobe como tal.
  if (!(colunaAusente(r.error) && /(\.|")id\b/.test(r.error.message || ''))) throw new Error(`${oque}: ${r.error.message}`)
  const { data, error, count } = await monta(true)
  if (error) throw new Error(`${oque}: ${error.message}`)
  const linhas = (data || []) as T[]
  if (count != null && count > linhas.length) {
    throw new Error(`${oque}: o período tem ${count} linhas e só ${linhas.length} vieram (a tabela não tem a coluna id para paginar). Escolha um período menor.`)
  }
  return linhas
}

const porInstante = (campo: string) => (a: any, b: any) => String(a[campo] ?? '').localeCompare(String(b[campo] ?? ''))

/** Faturamento por mês: as faturas emitidas no período e o que entrou no período. */
export async function lerFaturamento(db: Db, from: string, to: string, janela: Janela) {
  const [faturas, pagamentos] = await Promise.all([
    lerTudo('Faturas', c => db.from('invoices')
      .select('id, number, issue_date, total, paid_total, status, clients(name, business_name)', c ? { count: 'exact' } : undefined)
      .eq('doc_type', 'invoice').not('status', 'in', '(draft,void)').gte('issue_date', from).lte('issue_date', to)),
    lerRecebimentos(db, janela),
  ])
  return { faturas: faturas.sort(porInstante('issue_date')), pagamentos }
}

/** Os recebimentos do período (janela do dia do escritório), em ordem de entrada. */
export async function lerRecebimentos(db: Db, janela: Janela) {
  const pagamentos = await lerTudo('Recebimentos', c => db.from('invoice_payments')
    .select('id, amount, method, financier, received_at, reference, invoice_id, invoices(number), clients(name, business_name)', c ? { count: 'exact' } : undefined)
    .gte('received_at', janela.inicio).lt('received_at', janela.fimExclusivo))
  return pagamentos.sort(porInstante('received_at'))
}

/** As faturas em aberto hoje. */
export async function lerAberto(db: Db) {
  const faturas = await lerTudo('Faturas em aberto', c => db.from('invoices')
    .select('id, number, issue_date, due_date, total, paid_total, status, clients(name, business_name)', c ? { count: 'exact' } : undefined)
    .eq('doc_type', 'invoice').in('status', ['sent', 'partial', 'overdue']))
  return faturas.sort(porInstante('due_date'))
}

/**
 * Os contratos e parcelamentos vivos. `invoices!invoice_id`: o parcelamento
 * mostra o SALDO da fatura dele (agregarRecorrente) — e há duas relações entre
 * planos e faturas, então a coluna é dita.
 */
export async function lerRecorrente(db: Db) {
  try {
    // Do mais novo ao mais antigo, como o relatório sempre listou: a agregação
    // ordena pelo valor e a ordenação é estável — no empate vale esta ordem.
    const planos = await lerTudo('Contratos', c => db.from('payment_plans')
      .select('id, kind, status, description, monthly_amount, billing_interval, collection_method, due_day, start_date, total, entry_amount, installments, installment_amount, paid_installments, next_charge_date, created_at, invoice_id, clients(name, business_name), invoices!invoice_id(total, paid_total)', c ? { count: 'exact' } : undefined)
      .in('status', ['active', 'paused', 'payment_failed', 'awaiting_entry', 'awaiting_setup']))
    return planos.sort((a: any, b: any) => String(b.created_at ?? '').localeCompare(String(a.created_at ?? '')))
  } catch (e) {
    // Coluna do contrato único que falta: a migração não rodou. Consulta que
    // falha não é "receita recorrente zero".
    const msg = (e as Error).message
    if (/billing_interval|collection_method|due_day|start_date/.test(msg) && /does not exist|Could not find/i.test(msg)) {
      throw new Error('Falta rodar sql/contrato-unico-v1.sql no Supabase: o relatório divide cada contrato pelo intervalo dele.')
    }
    throw e
  }
}

/** As faturas que um contrato gerou (as do mês, no débito; as emitidas pela rotina, na fatura). */
export async function lerFaturasDoContrato(db: Db, planoId: string) {
  const faturas = await lerTudo('Faturas do contrato', c => db.from('invoices')
    .select('id, number, issue_date, due_date, total, paid_total, status', c ? { count: 'exact' } : undefined)
    .eq('plan_id', planoId).eq('doc_type', 'invoice'))
  return faturas.sort(porInstante('issue_date'))
}

/**
 * Os itens das faturas emitidas no período (sem rascunho nem cancelada), com a
 * fatura de cada um. O `id` do item fica FORA do select de propósito: a tabela
 * nasceu no painel, e se não tiver a coluna a leitura contada de `lerTudo`
 * precisa conseguir ler sem ela (com o `id` no select, as duas falhariam).
 */
export async function lerServicos(db: Db, from: string, to: string) {
  const itens = await lerTudo('Itens das faturas', c => db.from('invoice_items')
    .select('invoice_id, description, qty, amount, pricing_items(label), invoices!inner(id, number, issue_date, status, doc_type, clients(name, business_name))', c ? { count: 'exact' } : undefined)
    .eq('invoices.doc_type', 'invoice').not('invoices.status', 'in', '(draft,void)')
    .gte('invoices.issue_date', from).lte('invoices.issue_date', to))
  return itens.sort((a: any, b: any) => String(a.invoices?.issue_date ?? '').localeCompare(String(b.invoices?.issue_date ?? '')))
}

/** Os estornos e os cancelamentos do período. */
export async function lerEstornos(db: Db, janela: Janela) {
  const [estornos, cancelamentos] = await Promise.all([
    lerTudo('Estornos', c => db.from('payment_reversals')
      .select('invoice_id, amount, method, reason, created_at, staff_level, invoices(id, number, clients(name, business_name))', c ? { count: 'exact' } : undefined)
      .gte('created_at', janela.inicio).lt('created_at', janela.fimExclusivo)),
    lerTudo('Cancelamentos', c => db.from('invoice_audit')
      .select('invoice_id, created_at, reason, staff_level, invoices(id, number, total, clients(name, business_name))', c ? { count: 'exact' } : undefined)
      .eq('action', 'canceled').gte('created_at', janela.inicio).lt('created_at', janela.fimExclusivo)),
  ])
  return { estornos: estornos.sort(porInstante('created_at')), cancelamentos: cancelamentos.sort(porInstante('created_at')) }
}
