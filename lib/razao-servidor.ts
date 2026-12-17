// lib/razao-servidor.ts — o que o servidor LÊ do razão geral, e como chama as
// funções que gravam. Num lugar só: o P&L, o Balanço (e o detalhe dele), o
// detalhe por conta, a tela do diário e os impressos leem por aqui — se cada
// um lesse do seu jeito, o detalhe de uma linha somaria outro número.
//
// Antes das migrações (sql/razao-geral-v1.sql e as duas de funções) as
// tabelas não existem: a LEITURA devolve "indisponível" com a lista vazia — o
// P&L e o Balanço seguem como eram, porque não há lançamento de diário
// nenhum —, e a GRAVAÇÃO recusa citando as migrações. Qualquer outra falha de
// leitura é erro (relatório sem o diário seria demonstrativo errado, não
// incompleto).

import { todasAsLinhas } from '@/lib/paginar'
import type { serviceDb } from '@/lib/service-db'
import {
  movimentoDaLinha, mensagemDoRazao, centavosDaColuna, lancamentoVivo,
  type LinhaGravada, type CabecalhoGravado, type MovimentoDoDiario,
} from '@/lib/razao'

type Db = ReturnType<typeof serviceDb>

export const MIGRACAO_RAZAO =
  'Falta rodar as migrações do razão no Supabase, nesta ordem: sql/razao-geral-v1.sql, '
  + 'sql/plano-de-contas-edicao-funcao-v2.sql e sql/razao-geral-funcao-v1.sql. Até lá, o diário e os bens '
  + 'ficam indisponíveis; o resto segue como estava.'

/** As tabelas ou as funções do razão ainda não existem (código no ar antes da migração). */
export class FaltaMigracaoDoRazao extends Error {
  constructor() { super(MIGRACAO_RAZAO) }
}

/**
 * A recusa do banco é "a tabela do razão não existe"? Só as QUATRO tabelas
 * deste módulo: um 42P01 de outra tabela é outro defeito e não pode virar
 * "falta a migração do razão".
 */
export function semTabelaDoRazao(e: any): boolean {
  const code = String(e?.code || ''), m = String(e?.message || '')
  if (!/journal_entries|journal_entry_lines|fixed_assets|fixed_asset_audit/.test(m)) return false
  return code === '42P01' || code === 'PGRST205' || /does not exist|could not find the table/i.test(m)
}

/** A função do razão ainda não existe (PGRST202 no PostgREST, 42883 no banco). */
export function semFuncaoDoRazao(e: any): boolean {
  const code = String(e?.code || ''), m = String(e?.message || '')
  if (!/lancar_no_razao|estornar_lancamento_do_razao|cadastrar_bem|editar_bem|excluir_bem/.test(m)) return false
  return code === '42883' || code === 'PGRST202' || /could not find the function|does not exist/i.test(m)
}

const COLUNAS_DA_LINHA = 'id, entry_id, data, ordem, conta, debito, credito, memo, bem_id, papel'
const COLUNAS_DO_CABECALHO = 'id, numero, data, tipo, memo, motivo, criado_por, criado_em, estorno_de, estornado_por, bem_id, ate'

export interface CabecalhoLido extends CabecalhoGravado {
  data: string
  motivo: string
  criado_por: string | null
  criado_em: string
  bem_id: string | null
  ate: string | null
}
export interface LinhaLida extends LinhaGravada { ordem: number }

/** Os cabeçalhos do cliente (são poucos: dezenas, centenas). */
export async function cabecalhosDoCliente(db: Db, clientId: string): Promise<{ data: CabecalhoLido[]; error: any }> {
  return todasAsLinhas<CabecalhoLido>(() => db.from('journal_entries').select(COLUNAS_DO_CABECALHO).eq('client_id', clientId))
}

export type DiarioLido = { disponivel: boolean; movimentos: MovimentoDoDiario[] }

/**
 * O diário do cliente como lançamentos do livro (lib/razao.ts,
 * `movimentoDaLinha`): valor = crédito − débito, na conta da linha, sem
 * conta bancária. `de`/`ate` cortam pela data; `conta`, pela conta.
 */
export async function lerDiarioComoLivro(
  db: Db, clientId: string, o: { de?: string; ate?: string; conta?: string } = {},
): Promise<DiarioLido | { erro: string }> {
  const linhas = await todasAsLinhas<LinhaLida>(() => {
    let q = db.from('journal_entry_lines').select(COLUNAS_DA_LINHA).eq('client_id', clientId)
    if (o.de) q = q.gte('data', o.de)
    if (o.ate) q = q.lte('data', o.ate)
    if (o.conta) q = q.eq('conta', o.conta)
    return q
  })
  if (linhas.error) {
    if (semTabelaDoRazao(linhas.error)) return { disponivel: false, movimentos: [] }
    return { erro: `falhou ao ler o diário: ${linhas.error.message}` }
  }
  if (!linhas.data.length) return { disponivel: true, movimentos: [] }
  const cabs = await cabecalhosDoCliente(db, clientId)
  if (cabs.error) return { erro: `falhou ao ler o diário: ${cabs.error.message}` }
  const porId = new Map(cabs.data.map(c => [String(c.id), c]))
  return { disponivel: true, movimentos: linhas.data.map(l => movimentoDaLinha(l, porId.get(String(l.entry_id)))) }
}

export interface LancamentoDoDiario {
  id: string
  numero: number
  data: string
  tipo: string
  memo: string
  motivo: string
  criado_por: string | null
  criado_em: string
  estorno_de: string | null
  estornado_por: string | null
  /** O número do lançamento que este estorna, ou que o estornou. */
  numeroDoEstorno: number | null
  numeroDoOriginal: number | null
  vivo: boolean
  bem_id: string | null
  linhas: { ordem: number; conta: string; debito: number; credito: number; memo: string | null; bem_id: string | null; papel: string | null }[]
  /** Centavos: a soma dos débitos (= a dos créditos). */
  total: number
}

/** Os lançamentos do cliente, com as linhas, do mais novo ao mais antigo. `de`/`ate` cortam pela data. */
export async function listarLancamentos(
  db: Db, clientId: string, o: { de?: string; ate?: string } = {},
): Promise<{ disponivel: boolean; lancamentos: LancamentoDoDiario[]; ultimoNumero: number } | { erro: string }> {
  const cabs = await cabecalhosDoCliente(db, clientId)
  if (cabs.error) {
    if (semTabelaDoRazao(cabs.error)) return { disponivel: false, lancamentos: [], ultimoNumero: 0 }
    return { erro: `falhou ao ler o diário: ${cabs.error.message}` }
  }
  const ultimoNumero = cabs.data.reduce((m, c) => Math.max(m, Number(c.numero) || 0), 0)
  const numeroDe = new Map(cabs.data.map(c => [String(c.id), Number(c.numero)]))
  const escolhidos = cabs.data.filter(c => (!o.de || String(c.data) >= o.de) && (!o.ate || String(c.data) <= o.ate))
  if (!escolhidos.length) return { disponivel: true, lancamentos: [], ultimoNumero }
  const linhas = await todasAsLinhas<LinhaLida>(() => {
    let q = db.from('journal_entry_lines').select(COLUNAS_DA_LINHA).eq('client_id', clientId)
    if (o.de) q = q.gte('data', o.de)
    if (o.ate) q = q.lte('data', o.ate)
    return q
  })
  if (linhas.error) return { erro: `falhou ao ler as linhas do diário: ${linhas.error.message}` }
  const porLancamento = new Map<string, LinhaLida[]>()
  for (const l of linhas.data) {
    const k = String(l.entry_id)
    const lista = porLancamento.get(k)
    if (lista) lista.push(l)
    else porLancamento.set(k, [l])
  }
  const lancamentos = escolhidos.map((c): LancamentoDoDiario => {
    const ls = (porLancamento.get(String(c.id)) || []).slice().sort((a, b) => Number(a.ordem) - Number(b.ordem))
      .map(l => ({ ordem: Number(l.ordem), conta: String(l.conta), debito: centavosDaColuna(l.debito), credito: centavosDaColuna(l.credito),
                   memo: l.memo ?? null, bem_id: l.bem_id ?? null, papel: l.papel ?? null }))
    return {
      id: String(c.id), numero: Number(c.numero), data: String(c.data).slice(0, 10), tipo: String(c.tipo),
      memo: String(c.memo || ''), motivo: String(c.motivo || ''), criado_por: c.criado_por ?? null, criado_em: String(c.criado_em || ''),
      estorno_de: c.estorno_de ?? null, estornado_por: c.estornado_por ?? null,
      numeroDoOriginal: c.estorno_de ? numeroDe.get(String(c.estorno_de)) ?? null : null,
      numeroDoEstorno: c.estornado_por ? numeroDe.get(String(c.estornado_por)) ?? null : null,
      vivo: lancamentoVivo(c), bem_id: c.bem_id ?? null,
      linhas: ls, total: ls.reduce((s, l) => s + l.debito, 0),
    }
  }).sort((a, b) => b.numero - a.numero)
  return { disponivel: true, lancamentos, ultimoNumero }
}

/** O último número do razão do cliente (a "impressão digital" do "nada mudou"). */
export async function ultimoNumeroDoRazao(db: Db, clientId: string): Promise<number> {
  const { data, error } = await db.from('journal_entries').select('numero').eq('client_id', clientId)
    .order('numero', { ascending: false }).limit(1)
  if (error) {
    if (semTabelaDoRazao(error)) throw new FaltaMigracaoDoRazao()
    throw new Error(`falhou ao ler o razão: ${error.message}`)
  }
  return Number(data?.[0]?.numero) || 0
}

/**
 * Quantas linhas do diário e quantos bens citam cada conta. O plano de
 * contas pergunta antes de desativar, renomear ou apagar: as funções do banco
 * (sql/plano-de-contas-edicao-funcao-v2.sql) contam igual, e a tela tem de
 * dizer o mesmo que o banco vai recusar. Antes da migração do razão, zero.
 * `nomes` ausente: todas as contas (a lista do plano de contas).
 */
export async function usoNoRazao(db: Db, nomes?: readonly string[]): Promise<{
  diario: Record<string, number>; bens: Record<string, number>; bensAtivos: Record<string, number>
} | { erro: string }> {
  const diario: Record<string, number> = {}, bens: Record<string, number> = {}, bensAtivos: Record<string, number> = {}
  if (nomes) {
    for (const nome of nomes) {
      const r = await db.from('journal_entry_lines').select('id', { count: 'exact', head: true }).eq('conta', nome)
      if (r.error) {
        if (semTabelaDoRazao(r.error)) return { diario: {}, bens: {}, bensAtivos: {} }
        return { erro: `Não foi possível contar o diário de "${nome}": ${r.error.message}` }
      }
      diario[nome] = r.count ?? 0
    }
  } else {
    const ls = await todasAsLinhas<{ conta: string }>(() => db.from('journal_entry_lines').select('id, conta'))
    if (ls.error) {
      if (semTabelaDoRazao(ls.error)) return { diario: {}, bens: {}, bensAtivos: {} }
      return { erro: `Não foi possível contar o diário das contas: ${ls.error.message}` }
    }
    for (const l of ls.data) diario[String(l.conta)] = (diario[String(l.conta)] || 0) + 1
  }
  const fa = await todasAsLinhas<{ conta_do_bem: string; conta_acumulada: string; conta_despesa: string; situacao: string }>(() =>
    db.from('fixed_assets').select('id, conta_do_bem, conta_acumulada, conta_despesa, situacao'))
  if (fa.error) {
    if (semTabelaDoRazao(fa.error)) return { diario, bens: {}, bensAtivos: {} }
    return { erro: `Não foi possível contar os bens das contas: ${fa.error.message}` }
  }
  const quer = nomes ? new Set(nomes) : null
  for (const b of fa.data) {
    for (const conta of new Set([b.conta_do_bem, b.conta_acumulada, b.conta_despesa].map(String))) {
      if (quer && !quer.has(conta)) continue
      bens[conta] = (bens[conta] || 0) + 1
      if (b.situacao === 'ativo') bensAtivos[conta] = (bensAtivos[conta] || 0) + 1
    }
  }
  return { diario, bens, bensAtivos }
}

export type RespostaDoRazao =
  | { ok: true; [k: string]: unknown }
  | { ok: false; erro: string; mensagem: string; [k: string]: unknown }

/**
 * Chama uma função do razão. A recusa de regra (`{ok:false, erro}`) volta
 * com a mensagem em português; função que não existe vira
 * FaltaMigracaoDoRazao; qualquer outra falha lança.
 */
export async function chamarRazao(
  db: Db,
  funcao: 'lancar_no_razao' | 'estornar_lancamento_do_razao' | 'cadastrar_bem' | 'editar_bem' | 'excluir_bem',
  p: Record<string, unknown>,
): Promise<RespostaDoRazao> {
  const { data, error } = await db.rpc(funcao, { p })
  if (error) {
    if (semFuncaoDoRazao(error) || semTabelaDoRazao(error)) throw new FaltaMigracaoDoRazao()
    throw new Error(`O banco recusou (${funcao}): ${error.message}`)
  }
  const r = (data || {}) as Record<string, unknown>
  if (r.ok === true) return r as RespostaDoRazao
  const erro = String(r.erro || 'desconhecido')
  return { ...r, ok: false, erro, mensagem: mensagemDoRazao(erro, r) }
}
