// lib/balanco-servidor.ts — o que o Balanço LÊ do banco, num lugar só.
//
// Duas rotas montam o Balanço: a do demonstrativo
// (/api/bookkeeping/balance-sheet) e a do detalhe de cada linha
// (/api/bookkeeping/balance-sheet/detalhe). Se cada uma lesse do seu jeito, o
// detalhe somaria outro número — bastava uma esquecer `reconciliation_id` (o
// manual conciliado da Braintree) ou ler só as contas ativas. Por isso a
// leitura é esta, e as duas chamam a mesma.
//
// Balanço com lançamento faltando é demonstrativo ERRADO, não incompleto:
// qualquer leitura que falhe recusa (`erro`). As conciliações são a exceção
// que já existia: a tabela nasceu no painel e se lê só com `*`; se a leitura
// falhar, o Balanço sai com a referência do extrato ou do banco e a nota da
// equipe diz que a da conciliação ficou de fora (`errConcs`).
//
// O LANÇAMENTO DE DIÁRIO (depreciação, abertura e baixa de bem, ajuste) entra
// aqui também, pela leitura única do razão (lib/razao-servidor.ts): as duas
// rotas do Balanço o recebem igual, e o detalhe de uma linha soma o mesmo
// número. Antes das migrações do razão, a lista dele vem vazia.

import { todasAsLinhas } from '@/lib/paginar'
import type { serviceDb } from '@/lib/service-db'
import type { ConciliacaoDoBalanco, ContaDoBalanco, LancamentoDoBalanco } from '@/lib/balanco'
import { lerDiarioComoLivro } from '@/lib/razao-servidor'

/**
 * As colunas que o Balanço soma. `reconciliation_id`: o manual conciliado
 * estava no extrato (lib/balanco.ts).
 */
export const COLUNAS_DO_BALANCO = 'account_id, tx_date, amount, balance, category, status, source, reconciliation_id'
/** O que o detalhe de uma linha mostra a mais: quem é o lançamento e em que ano o Banking o põe. */
export const COLUNAS_DO_DETALHE = 'id, description, payee, fiscal_year'

export interface LancamentoLido extends LancamentoDoBalanco {
  id?: string
  description?: string | null
  payee?: string | null
  fiscal_year?: number | string | null
}

export interface LivroDoBalanco {
  cliente: { name?: string | null; business_name?: string | null } | null
  contas: ContaDoBalanco[]
  lancamentos: LancamentoLido[]
  conciliacoes: ConciliacaoDoBalanco[]
  /** nome da conta → grupo (bookkeeping_categories.kind) */
  plano: Record<string, string>
  errConcs: { message: string } | null
  /** As tabelas do razão existem (sem elas, não há lançamento de diário). */
  diarioDisponivel: boolean
}

export async function lerLivroDoBalanco(
  db: ReturnType<typeof serviceDb>,
  clientId: string,
  o: { detalhe?: boolean } = {},
): Promise<LivroDoBalanco | { erro: string }> {
  const [
    { data: client, error: errCliente },
    { data: contas, error: errContas },
    { data: txs, error: errTxs },
    { data: cats, error: errCats },
  ] = await Promise.all([
    db.from('clients').select('name, business_name').eq('id', clientId).single(),
    // TODAS as contas, ativas ou não: a inativa (juntada a outra) tinha saldo
    // na data. `*`: as colunas do saldo do banco podem ainda não existir
    // (sql/caixa-saldo-da-conta-v1.sql) — sem elas, a referência do banco falta.
    db.from('bank_accounts').select('*').eq('client_id', clientId),
    // TODOS os lançamentos, de qualquer data: a referência de saldo pode ser
    // posterior à data do Balanço. Em páginas (o PostgREST para em mil).
    todasAsLinhas<LancamentoLido>(() => db.from('bank_transactions')
      .select(o.detalhe ? `${COLUNAS_DO_BALANCO}, ${COLUNAS_DO_DETALHE}` : COLUNAS_DO_BALANCO)
      .eq('client_id', clientId)),
    // O plano INTEIRO, ativo ou não, como o P&L lê: com planos diferentes o
    // Net Income do Balanço não bateria com o do P&L do mesmo ano.
    todasAsLinhas<{ name: string; kind: string }>(() => db.from('bookkeeping_categories').select('name, kind')),
  ])
  for (const [oque, err] of [['o cliente', errCliente], ['as contas bancárias', errContas], ['os lançamentos', errTxs],
                             ['o plano de contas', errCats]] as const) {
    if (err) return { erro: `Balanço não gerado — falhou ao ler ${oque}: ${err.message}` }
  }
  const { data: concs, error: errConcs } = await db.from('bank_reconciliations').select('*').eq('client_id', clientId)
  // O diário, de qualquer data, como os lançamentos do banco
  const diario = await lerDiarioComoLivro(db, clientId)
  if ('erro' in diario) return { erro: `Balanço não gerado — ${diario.erro}` }

  const plano: Record<string, string> = {}
  for (const c of cats || []) plano[c.name] = c.kind
  return {
    cliente: client,
    contas: contas || [],
    lancamentos: [...(txs || []), ...diario.movimentos],
    conciliacoes: errConcs ? [] : (concs || []),
    plano,
    errConcs: errConcs ? { message: errConcs.message } : null,
    diarioDisponivel: diario.disponivel,
  }
}
