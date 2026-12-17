// lib/razao.ts — o lançamento de diário (o razão geral), em CENTAVOS.
// Módulo puro: a rota, a tela e os testes chamam as MESMAS funções.
//
// POR QUE EXISTE (decisão do sócio, 12/2026: "escrever o módulo de
// depreciação como um general ledger"). Até aqui todo lançamento do livro
// era "banco × conta": uma linha do extrato (ou um lançamento manual, que
// também escolhe a conta bancária) classificada numa conta do plano. O que
// não passa pelo banco não tinha como entrar — a depreciação é o caso
// clássico (despesa contra depreciação acumulada, sem dinheiro nenhum), e
// também a abertura de um bem que já existia e a baixa dele. O lançamento de
// diário são linhas de débito e crédito em contas do PLANO, que fecham entre
// si, sem perna de banco.
//
// COMO ENTRA NOS RELATÓRIOS. O livro do sistema guarda, em cada lançamento,
// o lado do plano com o sinal do extrato: crédito positivo (receita que
// entra, +; despesa que sai, −). Uma linha do diário vira exatamente isso:
// valor = crédito − débito, na conta da linha (`movimentoDaLinha`). Com isso
// o P&L soma a despesa de depreciação, o Balanço põe a acumulada no ativo, e
// as duas contas continuam fechando — as linhas de um lançamento somam zero,
// então o ativo muda o mesmo que o passivo + patrimônio. A ÚNICA diferença
// para o Balanço é que a linha do diário não tem conta bancária: ela não
// entra em "Transactions Without a Bank Account" (lib/balanco.ts,
// `temPernaDeBanco`).
//
// O QUE NÃO SE FAZ:
//   · Apagar ou editar: lançamento gravado se ESTORNA (outro lançamento, na
//     mesma data, com os lados trocados, apontando para o original). Nada se
//     apaga sem rastro (princípio 2) — o banco nem dá ao servidor o direito
//     de alterar as tabelas do razão: só as funções gravam.
//   · Lançar em conta que o código grava pelo nome (`CONTAS_DO_SISTEMA`):
//     transferência, pagamento de cartão e as do caixa da firma têm regra
//     própria, e uma linha do diário nelas desmontaria essa regra.
//   · Lançar em conta bancária: o caixa vem do banco (o saldo do Balanço é o
//     do extrato). O que passa pelo banco é lançamento manual do Banking.
// Quem lança é o sócio ou o gerente, com a própria senha e o motivo
// (princípio 3): muda o P&L e o Balanço, inclusive de anos já fechados.

import { CONTAS_DO_SISTEMA, MOTIVO_MINIMO } from './plano-de-contas.ts'
import { dataDaFirma } from './dia-da-firma.ts'
import { dataValida, fimDoMes, mesDe, VALOR_MAXIMO, PAPEIS_DA_LINHA, type LinhaNova, type PapelDaLinha } from './depreciacao.ts'

/** A origem que a linha do diário leva no livro: sem conta bancária. */
export const ORIGEM_DO_DIARIO = 'diario'

/** Os tipos de lançamento. Lista FECHADA: o CHECK do banco tem a mesma. */
export const TIPOS_DE_LANCAMENTO = ['manual', 'depreciacao', 'abertura', 'baixa', 'estorno'] as const
export type TipoDeLancamento = (typeof TIPOS_DE_LANCAMENTO)[number]
export const ROTULO_DO_TIPO: Record<TipoDeLancamento, string> = {
  manual: 'Lançamento manual',
  depreciacao: 'Depreciação',
  abertura: 'Saldo de abertura de bem',
  baixa: 'Baixa de bem',
  estorno: 'Estorno',
}

export { PAPEIS_DA_LINHA, MOTIVO_MINIMO }
export type { PapelDaLinha }
/** Uma linha a lançar: a mesma forma das que a depreciação monta. */
export type LinhaDoDiario = LinhaNova

/** Quem lança no razão e mexe nos bens: o sócio e o gerente, por NÍVEL (não se concede a uma pessoa). */
export const NIVEIS_DO_RAZAO: readonly string[] = ['owner', 'manager']
export const podeLancarNoRazao = (nivel: unknown): boolean => NIVEIS_DO_RAZAO.includes(String(nivel ?? ''))

/** As contas que o código grava pelo nome: nenhuma recebe lançamento de diário. O banco tem a mesma lista. */
export const CONTAS_FORA_DO_DIARIO: readonly string[] = Object.keys(CONTAS_DO_SISTEMA)

/**
 * A conta que o diário não aceita: a do sistema e as sub-contas dela
 * ("Transfer: X" o Balanço também trata como movimento do motor). O banco
 * confere a mesma coisa, pela mesma lista.
 */
export function contaForaDoDiario(conta: string): boolean {
  const nome = String(conta ?? '').trim()
  const mae = nome.split(':')[0].trim()
  return CONTAS_FORA_DO_DIARIO.includes(nome) || CONTAS_FORA_DO_DIARIO.includes(mae)
}

/** Mais linhas que isso num lançamento é engano (a depreciação de 100 bens dá 200). */
export const LINHAS_MAXIMAS = 400

/**
 * Valor digitado → centavos. Aceita "1,234.56", "$1234.5" ou número; recusa
 * negativo, mais de dois decimais e texto. Null: não é um valor.
 */
export function centavosDoTexto(v: unknown): number | null {
  if (typeof v === 'number') {
    if (!Number.isFinite(v) || v < 0) return null
    const c = Math.round(v * 100)
    return Math.abs(c - v * 100) < 1e-6 ? c : null
  }
  const t = String(v ?? '').replace(/[\s$]/g, '').replace(/,(?=\d{3}(\D|$))/g, '')
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null
  const [inteiro, frac = ''] = t.split('.')
  const c = Number(inteiro) * 100 + Number((frac + '00').slice(0, 2))
  return Number.isSafeInteger(c) ? c : null
}

/** Centavos → "1,234.56" (sem cifrão), como a tela e o impresso mostram. */
export const valorEmDolar = (c: number): string =>
  (c / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

export interface ContaNoPlano { kind: string; active: boolean }

export interface PedidoDeLancamento {
  data: string
  memo: string
  motivo: string
  linhas: readonly LinhaDoDiario[]
}

export type ValidacaoDoLancamento =
  | { ok: true; linhas: LinhaDoDiario[]; total: number }
  | { ok: false; erro: string }

/** A data mais adiante que o razão aceita: o fim do mês de hoje (a depreciação de dezembro lança-se em 12/31, mesmo no dia 15). */
export const dataMaximaDoRazao = (hoje: string = dataDaFirma()): string => fimDoMes(mesDe(hoje))

/**
 * O lançamento como o banco o aceita: data, histórico, motivo, de 2 a
 * LINHAS_MAXIMAS linhas, cada uma com débito OU crédito (em centavos, sem
 * negativo), em conta do plano ativa e que não seja do sistema, e débito
 * igual a crédito. O banco confere de novo — esta é a mensagem que se lê.
 */
export function validarLancamento(
  p: PedidoDeLancamento,
  plano: ReadonlyMap<string, ContaNoPlano>,
  /** `conferirMotivo: false`: a prévia da tela, antes de o quadro pedir o motivo (a rota confere sempre). */
  o: { hoje?: string; conferirMotivo?: boolean } = {},
): ValidacaoDoLancamento {
  const hoje = o.hoje || dataDaFirma()
  if (!dataValida(p.data) || p.data < '1990-01-01') return { ok: false, erro: 'Data do lançamento inválida.' }
  if (p.data > dataMaximaDoRazao(hoje)) return { ok: false, erro: 'O lançamento não pode passar do fim do mês de hoje.' }
  const memo = String(p.memo ?? '').trim()
  if (!memo) return { ok: false, erro: 'Escreva o histórico do lançamento (o que ele é).' }
  if (memo.length > 300) return { ok: false, erro: 'O histórico passa de 300 caracteres.' }
  const motivo = String(p.motivo ?? '').trim()
  if (o.conferirMotivo !== false) {
    if (motivo.length < MOTIVO_MINIMO) return { ok: false, erro: `Escreva o motivo (mínimo ${MOTIVO_MINIMO} caracteres): ele fica na trilha.` }
    if (motivo.length > 500) return { ok: false, erro: 'O motivo passa de 500 caracteres.' }
  }
  if (!Array.isArray(p.linhas) || p.linhas.length < 2) return { ok: false, erro: 'O lançamento precisa de pelo menos duas linhas (um débito e um crédito).' }
  if (p.linhas.length > LINHAS_MAXIMAS) return { ok: false, erro: `Linhas demais num lançamento só (máximo ${LINHAS_MAXIMAS}).` }
  const linhas: LinhaDoDiario[] = []
  let debitos = 0, creditos = 0
  for (let i = 0; i < p.linhas.length; i++) {
    const l = p.linhas[i]
    const n = `Linha ${i + 1}`
    const conta = String(l?.conta ?? '').trim()
    if (!conta) return { ok: false, erro: `${n}: escolha a conta.` }
    if (contaForaDoDiario(conta)) return { ok: false, erro: `${n}: "${conta}" é conta do sistema (o código lança nela pelo nome) e não recebe lançamento de diário.` }
    const c = plano.get(conta)
    if (!c) return { ok: false, erro: `${n}: a conta "${conta}" não está no plano de contas.` }
    if (!c.active) return { ok: false, erro: `${n}: a conta "${conta}" está desativada no plano de contas.` }
    const d = l.debito, k = l.credito
    if (!Number.isInteger(d) || !Number.isInteger(k) || d < 0 || k < 0) return { ok: false, erro: `${n}: valor inválido.` }
    if ((d > 0) === (k > 0)) return { ok: false, erro: `${n}: preencha o débito OU o crédito (um dos dois, maior que zero).` }
    if (d > VALOR_MAXIMO || k > VALOR_MAXIMO) return { ok: false, erro: `${n}: valor acima de US$ 100 milhões — confira.` }
    const memoDaLinha = l.memo == null ? null : String(l.memo).trim().slice(0, 300) || null
    if (l.papel != null && !(PAPEIS_DA_LINHA as readonly string[]).includes(String(l.papel))) return { ok: false, erro: `${n}: papel desconhecido.` }
    debitos += d
    creditos += k
    linhas.push({ conta, debito: d, credito: k, memo: memoDaLinha, bemId: l.bemId ?? null, papel: l.papel ?? null })
  }
  if (debitos !== creditos) {
    return { ok: false, erro: `Débito (${valorEmDolar(debitos)}) diferente do crédito (${valorEmDolar(creditos)}): o lançamento não fecha por ${valorEmDolar(Math.abs(debitos - creditos))}.` }
  }
  return { ok: true, linhas, total: debitos }
}

/** O estorno: as mesmas linhas com os lados trocados (a mesma conta, o mesmo bem e papel). */
export function linhasDoEstorno(linhas: readonly LinhaDoDiario[]): LinhaDoDiario[] {
  return linhas.map(l => ({ ...l, debito: l.credito, credito: l.debito }))
}

// ── A linha do diário no livro ────────────────────────────────────────────

/** A linha como o banco a devolve (journal_entry_lines), com o cabeçalho dela. */
export interface LinhaGravada {
  id: string
  entry_id: string
  data: string
  conta: string
  debito: unknown
  credito: unknown
  memo?: string | null
  bem_id?: string | null
  papel?: string | null
}
export interface CabecalhoGravado {
  id: string
  numero: number
  memo: string
  tipo: string
  estorno_de?: string | null
  estornado_por?: string | null
}

const cent = (v: unknown): number => {
  const n = Math.round(Number(v) * 100)
  return Number.isFinite(n) ? n : 0
}
export const centavosDaColuna = cent

/** O que o P&L, o Balanço e os detalhes leem de uma linha do diário: o lado do plano, com o sinal do extrato. */
export interface MovimentoDoDiario {
  id: string
  tx_date: string
  /** Dólares, como bank_transactions.amount: crédito − débito. */
  amount: number
  category: string
  status: 'approved'
  source: typeof ORIGEM_DO_DIARIO
  account_id: null
  description: string
  payee: null
  fiscal_year: number
  /** Do diário: para o detalhe dizer qual lançamento é. */
  lancamento: { id: string; numero: number | null; tipo: string | null }
}

export function movimentoDaLinha(l: LinhaGravada, cab?: CabecalhoGravado | null): MovimentoDoDiario {
  const data = String(l.data).slice(0, 10)
  const numero = cab ? Number(cab.numero) : null
  // O estorno copia as linhas do original (o memo da linha diz o bem): o
  // histórico dele ("Reversal of #3 — …") vem antes, senão o estorno se
  // leria igual ao lançamento que ele desfaz.
  const historico = String((cab?.tipo === 'estorno' ? cab.memo : '') || l.memo || cab?.memo || '').trim()
  return {
    id: `diario:${l.id}`,
    tx_date: data,
    amount: (cent(l.credito) - cent(l.debito)) / 100,
    category: String(l.conta),
    status: 'approved',
    source: ORIGEM_DO_DIARIO,
    account_id: null,
    description: `Journal #${numero ?? '?'}${historico ? ` — ${historico}` : ''}`,
    payee: null,
    fiscal_year: Number(data.slice(0, 4)),
    lancamento: { id: String(l.entry_id), numero, tipo: cab ? String(cab.tipo) : null },
  }
}

/** Um lançamento vale quando não foi estornado e não é, ele mesmo, um estorno. */
export const lancamentoVivo = (c: Pick<CabecalhoGravado, 'tipo' | 'estornado_por'>): boolean =>
  c.tipo !== 'estorno' && !c.estornado_por

/** As recusas do banco (as funções do razão) em português, para a tela. */
export function mensagemDoRazao(erro: string, extra: Record<string, unknown> = {}): string {
  const m: Record<string, string> = {
    pedido_incompleto: 'Pedido incompleto.',
    cliente_inexistente: 'Cliente não encontrado.',
    data_invalida: 'Data do lançamento inválida.',
    tipo_invalido: 'Tipo de lançamento inválido.',
    sem_historico: 'Escreva o histórico do lançamento.',
    motivo_obrigatorio: `Escreva o motivo (mínimo ${MOTIVO_MINIMO} caracteres).`,
    poucas_linhas: 'O lançamento precisa de pelo menos duas linhas.',
    linha_invalida: `Linha ${extra.linha ?? '?'}: preencha o débito OU o crédito, maior que zero e com até dois decimais.`,
    conta_inexistente: `A conta "${extra.conta ?? ''}" não está no plano de contas.`,
    conta_inativa: `A conta "${extra.conta ?? ''}" está desativada no plano de contas.`,
    conta_do_sistema: `"${extra.conta ?? ''}" é conta do sistema e não recebe lançamento de diário.`,
    nao_fecha: 'Débito diferente do crédito: o lançamento não fecha.',
    bem_de_outro_cliente: 'Uma das linhas aponta para um bem de outro cliente.',
    mudou_no_meio: 'O razão deste cliente mudou enquanto você conferia (outro lançamento entrou). Carregue de novo e confira antes de lançar.',
    lancamento_posterior: `O bem "${extra.bem ?? ''}" já tem lançamento depois desta data — estorne-o antes.`,
    inexistente: 'Lançamento não encontrado.',
    ja_estornado: 'Este lançamento já foi estornado.',
    estorno_nao_se_estorna: 'Estorno não se estorna: lance de novo, se for o caso.',
    abertura_so_com_o_bem: 'O saldo de abertura de um bem sai junto com o cadastro dele: exclua o bem (só dá antes de qualquer depreciação lançada).',
    bem_baixado: `O bem "${extra.bem ?? ''}" já foi baixado: estorne a baixa antes de estornar a depreciação dele.`,
    bem_nao_ativo: 'O bem não está ativo.',
    bem_inexistente: 'Bem não encontrado.',
    tem_depreciacao: 'O bem já tem depreciação lançada: estorne os lançamentos antes de excluir o cadastro.',
    campo_travado: `O campo "${extra.campo ?? ''}" não se muda depois do cadastro (ele está no saldo de abertura lançado). Exclua e cadastre de novo, se não houver depreciação lançada.`,
    falta_conta_de_abertura: 'Falta no plano de contas a conta "Opening Balance Equity" (rode sql/razao-geral-v1.sql).',
    categoria_invalida: 'Escolha a categoria do bem.',
    conta_de_outro_grupo: `A conta "${extra.conta ?? ''}" não é do grupo certo para esse uso (o bem e a acumulada são ativo; a despesa, despesa).`,
    conta_do_bem_errada: 'Uma linha do bem não está na conta do cadastro dele (despesa, acumulada ou a conta do bem). Carregue de novo e confira.',
    baixa_nao_zera: 'A baixa não tira o bem inteiro do livro (o custo ou a acumulada não fecham). Carregue de novo e confira os lançamentos do bem.',
  }
  return m[erro] || `Recusado pelo banco: ${erro}.`
}
