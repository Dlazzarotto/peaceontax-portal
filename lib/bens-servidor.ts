// lib/bens-servidor.ts — o que o servidor LÊ dos bens, num lugar só.
//
// A tela dos bens, a prévia e o lançamento da depreciação, a baixa e o
// impresso do cadastro leem por aqui. A depreciação é "o que o cálculo manda
// menos o que o livro já tem" (lib/depreciacao.ts): se a prévia lesse o
// livro de um jeito e o lançamento de outro, a diferença seria lançada em
// dobro ou faltaria. Por isso a prévia e o lançamento chamam a MESMA leitura,
// e o lançamento ainda confere que deu o mesmo total que a prévia mostrou.
//
// Antes das migrações do razão as tabelas não existem: `disponivel: false`
// com a lista vazia. Qualquer outra falha é erro — bem faltando na leitura
// seria depreciação que não se lança, e linha faltando, depreciação lançada
// de novo.

import { todasAsLinhas } from '@/lib/paginar'
import type { serviceDb } from '@/lib/service-db'
import {
  ehCategoriaDeBem, type BemDoCadastro, type LinhaLancadaDoBem,
} from '@/lib/depreciacao'
import { centavosDaColuna, lancamentoVivo, type ContaNoPlano } from '@/lib/razao'
import { semTabelaDoRazao, cabecalhosDoCliente } from '@/lib/razao-servidor'
import { lerLivroDoBalanco } from '@/lib/balanco-servidor'
import { montarBalanco } from '@/lib/balanco'

type Db = ReturnType<typeof serviceDb>

/** O bem como a tela e as rotas o usam: o do cálculo, mais o que só o cadastro tem. */
export interface BemLido extends BemDoCadastro {
  /** atualizado_em CRU, como o banco devolveu: é a versão que o lançamento confere ("nada mudou"). */
  atualizadoEm: string
  criadoEm: string
  compraTxId: string | null
  aberturaId: string | null
  baixaId: string | null
}

const COLUNAS_DO_BEM = 'id, client_id, descricao, categoria, em_uso_desde, custo, residual, vida_meses, conta_do_bem, '
  + 'conta_acumulada, conta_despesa, acumulada_anterior, anterior_ate, valores_declarados, compra_tx_id, situacao, '
  + 'baixado_em, baixa_id, abertura_id, criado_em, atualizado_em'

const dia = (v: unknown): string | null => (v ? String(v).slice(0, 10) : null)

/** jsonb {ano: centavos} → números; o que não for número inteiro fica de fora (o banco tem CHECK igual). */
function valoresDeclaradosDe(v: unknown): Record<string, number> {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
  const r: Record<string, number> = {}
  for (const [k, x] of Object.entries(o)) {
    const n = Number(x)
    if (/^\d{4}$/.test(k) && Number.isInteger(n) && n >= 0) r[k] = n
  }
  return r
}

export function bemDaLinha(r: any): BemLido {
  return {
    id: String(r.id),
    descricao: String(r.descricao || ''),
    categoria: ehCategoriaDeBem(r.categoria) ? r.categoria : 'outros',
    situacao: String(r.situacao || 'ativo'),
    emUsoDesde: dia(r.em_uso_desde) || '1900-01-01',
    custo: centavosDaColuna(r.custo),
    residual: centavosDaColuna(r.residual),
    vidaMeses: Number(r.vida_meses) || 1,
    contaDoBem: String(r.conta_do_bem || ''),
    contaAcumulada: String(r.conta_acumulada || ''),
    contaDespesa: String(r.conta_despesa || ''),
    acumuladaAnterior: centavosDaColuna(r.acumulada_anterior),
    anteriorAte: dia(r.anterior_ate),
    valoresDeclarados: valoresDeclaradosDe(r.valores_declarados),
    baixadoEm: dia(r.baixado_em),
    atualizadoEm: String(r.atualizado_em || ''),
    criadoEm: String(r.criado_em || ''),
    compraTxId: r.compra_tx_id ? String(r.compra_tx_id) : null,
    aberturaId: r.abertura_id ? String(r.abertura_id) : null,
    baixaId: r.baixa_id ? String(r.baixa_id) : null,
  }
}

export type BensLidos = {
  disponivel: boolean
  bens: BemLido[]
  /** As linhas do diário de cada bem (o lançado), com o tipo e se o lançamento vale. */
  linhasPorBem: Map<string, LinhaLancadaDoBem[]>
}

/** Os bens do cliente (de qualquer situação) e o que o livro tem de cada um. */
export async function lerBens(db: Db, clientId: string): Promise<BensLidos | { erro: string }> {
  const bens = await todasAsLinhas<any>(() => db.from('fixed_assets').select(COLUNAS_DO_BEM).eq('client_id', clientId))
  if (bens.error) {
    if (semTabelaDoRazao(bens.error)) return { disponivel: false, bens: [], linhasPorBem: new Map() }
    return { erro: `falhou ao ler os bens: ${bens.error.message}` }
  }
  const linhasPorBem = new Map<string, LinhaLancadaDoBem[]>()
  if (!bens.data.length) return { disponivel: true, bens: [], linhasPorBem }
  const [linhas, cabs] = await Promise.all([
    todasAsLinhas<any>(() => db.from('journal_entry_lines').select('id, entry_id, data, debito, credito, papel, bem_id')
      .eq('client_id', clientId).not('bem_id', 'is', null)),
    cabecalhosDoCliente(db, clientId),
  ])
  if (linhas.error) return { erro: `falhou ao ler os lançamentos dos bens: ${linhas.error.message}` }
  if (cabs.error) return { erro: `falhou ao ler os lançamentos dos bens: ${cabs.error.message}` }
  const cabPorId = new Map(cabs.data.map(c => [String(c.id), c]))
  for (const l of linhas.data) {
    const cab = cabPorId.get(String(l.entry_id))
    // Linha sem cabeçalho não existe (chave estrangeira); se aparecer, é leitura
    // torta — e depreciação calculada sobre ela sairia errada.
    if (!cab) return { erro: 'falhou ao ler os lançamentos dos bens: linha do diário sem o lançamento dela. Carregue de novo.' }
    const k = String(l.bem_id)
    const item: LinhaLancadaDoBem = {
      data: String(l.data).slice(0, 10),
      debito: centavosDaColuna(l.debito),
      credito: centavosDaColuna(l.credito),
      papel: l.papel ?? null,
      tipo: String(cab.tipo),
      vivo: lancamentoVivo(cab),
    }
    const lista = linhasPorBem.get(k)
    if (lista) lista.push(item)
    else linhasPorBem.set(k, [item])
  }
  return {
    disponivel: true,
    bens: bens.data.map(bemDaLinha).sort((a, b) => a.emUsoDesde.localeCompare(b.emUsoDesde) || a.descricao.localeCompare(b.descricao)),
    linhasPorBem,
  }
}

/** O plano inteiro, nome → {grupo, ativa}: o que a validação do lançamento e do cadastro confere. */
export async function lerPlanoDoRazao(db: Db): Promise<{ plano: Map<string, ContaNoPlano> } | { erro: string }> {
  const r = await todasAsLinhas<{ name: string; kind: string; active: boolean | null }>(() =>
    db.from('bookkeeping_categories').select('id, name, kind, active'))
  if (r.error) return { erro: `falhou ao ler o plano de contas: ${r.error.message}` }
  const plano = new Map<string, ContaNoPlano>()
  for (const c of r.data) {
    const nome = String(c.name)
    const ativa = c.active !== false
    // Nome repetido com e sem desativar: vale a ativa (o banco escolhe igual)
    const ja = plano.get(nome)
    if (!ja || (!ja.active && ativa)) plano.set(nome, { kind: String(c.kind || ''), active: ativa })
  }
  return { plano }
}

/** O saldo de cada conta do plano NO BALANÇO na data (centavos, débito positivo): a mesma leitura e a mesma conta do demonstrativo. */
export async function saldosNoBalanco(db: Db, clientId: string, data: string): Promise<{ saldo: (conta: string) => number } | { erro: string }> {
  const livro = await lerLivroDoBalanco(db, clientId)
  if ('erro' in livro) return { erro: livro.erro }
  const b = montarBalanco({ contas: livro.contas, lancamentos: livro.lancamentos, conciliacoes: livro.conciliacoes, plano: livro.plano, corte: data })
  const m = new Map<string, number>()
  for (const l of b.outrosAtivos) m.set(l.conta.trim(), (m.get(l.conta.trim()) || 0) + l.valor)
  return { saldo: (conta: string) => m.get(conta.trim()) || 0 }
}

export interface CompraCandidata { id: string; data: string; descricao: string; valor: number; conta: string; status: string }

/**
 * As compras do livro que podem ser a de um bem: saída de dinheiro
 * classificada numa conta de ATIVO do plano, ainda não ligada a bem nenhum,
 * da mais nova à mais antiga. É ligar para rastrear (e para o custo não
 * entrar duas vezes) — o cadastro com compra nunca lança o custo de novo.
 */
export async function comprasCandidatas(
  db: Db, clientId: string, plano: ReadonlyMap<string, ContaNoPlano>, jaLigadas: ReadonlySet<string>,
): Promise<{ compras: CompraCandidata[]; limitado: boolean } | { erro: string }> {
  const contasDeAtivo = Array.from(plano.entries()).filter(([, c]) => c.kind === 'asset').map(([n]) => n)
  if (!contasDeAtivo.length) return { compras: [], limitado: false }
  const LIMITE = 300
  const { data, error } = await db.from('bank_transactions')
    .select('id, tx_date, description, amount, category, status')
    .eq('client_id', clientId).in('category', contasDeAtivo).lt('amount', 0)
    .order('tx_date', { ascending: false }).order('id').limit(LIMITE + 1)
  if (error) return { erro: `falhou ao ler as compras: ${error.message}` }
  const linhas = (data || []) as any[]
  const compras = linhas.slice(0, LIMITE).filter(t => !jaLigadas.has(String(t.id))).map(t => ({
    id: String(t.id), data: String(t.tx_date).slice(0, 10), descricao: String(t.description || ''),
    valor: Math.round(-Number(t.amount) * 100), conta: String(t.category || ''), status: String(t.status || ''),
  }))
  return { compras, limitado: linhas.length > LIMITE }
}

/** Uma compra do livro, conferida: do mesmo cliente. */
export async function lerCompra(db: Db, clientId: string, id: string): Promise<{ compra: CompraCandidata | null } | { erro: string }> {
  const { data, error } = await db.from('bank_transactions').select('id, client_id, tx_date, description, amount, category, status')
    .eq('id', id).maybeSingle()
  if (error) return { erro: `falhou ao ler a compra: ${error.message}` }
  if (!data || String((data as any).client_id) !== clientId) return { compra: null }
  const t = data as any
  return { compra: { id: String(t.id), data: String(t.tx_date).slice(0, 10), descricao: String(t.description || ''),
    valor: Math.round(-Number(t.amount) * 100), conta: String(t.category || ''), status: String(t.status || '') } }
}
