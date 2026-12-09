// lib/escopo-faturas-servidor.ts — QUEM está consultando, lido do banco.
//
// A regra é de lib/escopo-faturas.ts (pura). Aqui mora a LEITURA que ela
// precisa: o nível e a concessão (de `permissoesFinanceiro`) e a janela de
// consulta viva (`invoice_query_audit`, aberta por /api/billing/consulta).
// Três rotas abrem fatura pelo id — a de faturas (editar), a impressão e a
// lista de Parcelamentos — e as três leem por aqui: lida de três jeitos, a
// janela valeria numa tela e não na outra.

import type { serviceDb } from '@/lib/service-db'
import { janelaViva, type NivelFinanceiro, type QuemConsulta } from '@/lib/escopo-faturas'

/**
 * A janela de consulta ampliada desta pessoa está viva? Consulta que falha
 * NÃO vira "sem janela": quem acabou de ser autorizado seria trancado e
 * concluiria que a senha não pegou. A tabela ainda inexistente (código antes
 * da migração) é "sem janela" — não há o que ler.
 */
export async function janelaDeConsulta(
  db: ReturnType<typeof serviceDb>,
  userId: string,
): Promise<{ autorizado: boolean } | { erro: string }> {
  const { data: janela, error } = await db.from('invoice_query_audit')
    .select('expira_em').eq('performed_by', userId)
    .gt('expira_em', new Date().toISOString())
    .order('expira_em', { ascending: false }).limit(1).maybeSingle()
  if (error && !/does not exist|not find/i.test(error.message || '')) {
    return { erro: `Não foi possível ler a autorização de consulta: ${error.message}` }
  }
  return { autorizado: !!janela && janelaViva(janela.expira_em) }
}

/**
 * Quem consulta, pronto para `decidirConsulta` e `podeAbrirFatura`. A janela
 * é lida para todos, como a rota de faturas sempre leu: a tela mostra a faixa
 * "consulta liberada" a partir dela.
 */
export async function quemConsulta(
  db: ReturnType<typeof serviceDb>,
  userId: string,
  perms: { nivel: string; verTodasFaturas?: boolean },
): Promise<QuemConsulta | { erro: string }> {
  const nivel = (['owner', 'manager', 'junior'].includes(perms.nivel) ? perms.nivel : 'junior') as NivelFinanceiro
  const j = await janelaDeConsulta(db, userId)
  if ('erro' in j) return j
  return { nivel, userId, verTodas: !!perms.verTodasFaturas, autorizado: j.autorizado }
}
