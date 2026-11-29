// lib/juntar-contas.ts
//
// O texto da JUNÇÃO de duas contas bancárias (Banking → ✏️ Editar conta →
// "Ou juntar com outra conta"). Quem decide é o banco — juntar_contas_bancarias,
// em sql/juntar-contas-funcao-v1.sql, numa transação só. Aqui fica o que a tela
// diz ANTES e o que a rota responde DEPOIS, num lugar só e sem import (o teste
// importa daqui).
//
// Por que "juntar" e não mais "mover": o "mover" antigo trocava só a conta dos
// lançamentos. A conta de origem ficava ativa, vazia, e com a conciliação dela
// — que continuava dando a ela o saldo do extrato no Balanço, com o mesmo
// dinheiro já somado no destino. Foi o caso das duas "Bank of America 8301" da
// Activation Church: os lançamentos foram e o Balanço seguiu mostrando as duas.

export interface ResultadoDaJuncao {
  ok?: boolean
  erro?: string
  origem?: string
  destino?: string
  /** mesma_data: as datas (MM/DD/YYYY) das conciliações que as duas contas têm. */
  datas?: string
  lancamentos?: number
  conciliacoes?: number
  possiveis_duplicatas?: number
  ja_estava_inativa?: boolean
}

/** As migrações de que a junção depende — a rota cita quando a função ainda não existe. */
export const MIGRACOES_DA_JUNCAO = 'sql/juntar-contas-v1.sql e sql/juntar-contas-funcao-v1.sql'

const qtd = (v: unknown): number => {
  const x = Math.trunc(Number(v))
  return Number.isFinite(x) && x > 0 ? x : 0
}
const plural = (q: number, um: string, varios: string) => `${q} ${q === 1 ? um : varios}`

/** O que a tela diz ANTES de juntar: embaixo da escolha do destino e na confirmação. */
export function avisoAntesDeJuntar(origem: string, destino: string, lancamentos: number): string {
  const l = qtd(lancamentos)
  const vao = l === 0
    ? `"${origem}" não tem lançamento; as conciliações dela vão para "${destino}".`
    : `${plural(l, 'lançamento', 'lançamentos')} de "${origem}" ${l === 1 ? 'vai' : 'vão'} para "${destino}", com as conciliações dela.`
  return `${vao} Depois "${origem}" é desativada: sai das listas e do seletor da importação, e fica no histórico. Nome e tipo não mudam.`
}

const RECUSAS: Record<string, (r: ResultadoDaJuncao) => string> = {
  pedido_incompleto: () => 'Pedido incompleto: escolha a conta de destino e escreva o motivo.',
  mesma_conta: () => 'A conta de destino é a mesma de origem.',
  conta_inexistente: () => 'Conta não encontrada — ela pode ter acabado de ser apagada. Recarregue a página.',
  outro_cliente: () => 'As duas contas precisam ser do mesmo cliente.',
  destino_inativo: r => `A conta de destino${r.destino ? ` ("${r.destino}")` : ''} está desativada. Escolha uma conta ativa.`,
  origem_no_plaid: r => `"${r.origem || 'Esta conta'}" recebe os lançamentos do banco pelo Plaid: esvaziada, a próxima `
    + 'sincronização a encheria de novo. Faça no sentido contrário — abra a outra conta e junte-a nesta. Se as duas '
    + 'recebem do Plaid, é a mesma conta conectada duas vezes: desconecte uma das conexões antes.',
  duas_em_andamento: () => 'As duas contas têm uma conciliação em andamento, e cada conta tem uma só. '
    + 'Conclua ou desfaça uma delas antes de juntar.',
  mesma_data: r => `As duas contas têm conciliação do extrato de ${r.datas || 'uma mesma data'}. Desfaça a de uma `
    + 'delas antes de juntar — senão o Balanço teria dois saldos para o mesmo dia.',
}

/** A recusa do banco, em português, sempre dizendo que nada foi alterado. */
export function recusaDaJuncao(r: ResultadoDaJuncao | null | undefined): string {
  const e = String(r?.erro || '')
  const f = RECUSAS[e]
  return `${f ? f(r || {}) : `Recusado (${e || 'sem motivo informado'}).`} Nada foi alterado.`
}

/** O que a rota responde depois de juntar. Zero é informação: diz-se "nenhum", nunca se omite. */
export function mensagemDaJuncao(r: ResultadoDaJuncao): string {
  const l = qtd(r.lancamentos), c = qtd(r.conciliacoes), d = qtd(r.possiveis_duplicatas)
  const origem = r.origem || 'a conta de origem'
  const destino = r.destino || 'a conta de destino'

  let foram: string
  if (l && c) foram = `${plural(l, 'lançamento', 'lançamentos')} e ${plural(c, 'conciliação', 'conciliações')} foram para "${destino}".`
  else if (l) foram = `${plural(l, 'lançamento', 'lançamentos')} ${l === 1 ? 'foi' : 'foram'} para "${destino}" (nenhuma conciliação a levar).`
  else if (c) foram = `${plural(c, 'conciliação', 'conciliações')} ${c === 1 ? 'foi' : 'foram'} para "${destino}" (nenhum lançamento a mover).`
  else foram = `Nada a mover de "${origem}" (nenhum lançamento, nenhuma conciliação).`

  const conta = r.ja_estava_inativa
    ? `"${origem}" já estava desativada.`
    : `"${origem}" foi desativada: sai das listas e do seletor da importação, e fica no histórico.`

  const dobro = d
    ? ` ⚠️ ${plural(d, 'lançamento', 'lançamentos')} de "${origem}" ${d === 1 ? 'tem' : 'têm'} o mesmo valor no mesmo dia `
      + `que um de "${destino}": confira se não é o mesmo extrato entrando duas vezes (o PDF e o Plaid escrevem a `
      + 'descrição de jeitos diferentes, e a trava de duplicidade não pega).'
    : ''

  return `${foram} ${conta}${dobro}`
}
