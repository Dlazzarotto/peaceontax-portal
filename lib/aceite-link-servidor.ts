// lib/aceite-link-servidor.ts — o link pessoal do aceite, do lado do servidor.
//
// As regras moram em lib/aceite-por-link.ts (puro, com teste): o formato e a
// impressão digital do token, a validade, e por onde vai o pedido. Aqui fica
// só o que fala com o banco: criar o link (o botão "Enviar p/ aceite") e
// RESOLVER o link (a rota pública /api/aceite/link).
//
// `linkDoAceite` é a conferência de QUEM CHAMA da rota pública — ali não há
// sessão, e é o link que identifica: a prova de que a pessoa tinha acesso
// à caixa de e-mail para onde ele foi. A auditoria o aceita como conferência
// de identidade só por isso, e confere que ele faz as quatro coisas: forma
// antes do banco, busca pela impressão digital, contrato do MESMO cliente do
// link e a situação do link (encerrado, vencido, e-mail mudou).
//
// Antes da migração (sql/aceite-por-link-v1.sql) a tabela não existe: quem
// cria recebe `FaltaMigracaoDoLink` e o botão segue pelo portal; quem
// resolve responde que o recurso ainda não está disponível.

import { gerarToken, shaDoToken, tokenBemFormado, expiraEm, situacaoDoLink, type SituacaoDoLink } from '@/lib/aceite-por-link'
import { carregarContrato } from '@/lib/aceite-servidor'
import { todasAsLinhas } from '@/lib/paginar'

export const MIGRACAO_LINK = 'Falta rodar sql/aceite-por-link-v1.sql no Supabase: o link do aceite por e-mail ainda não está disponível.'

export class FaltaMigracaoDoLink extends Error {
  constructor() { super(MIGRACAO_LINK) }
}

/**
 * A recusa é "a tabela do link não existe"? Só a tabela DESTE módulo: um
 * 42P01 de outra tabela é outro defeito e não pode virar "falta a migração".
 */
export function semTabelaDoLink(e: any): boolean {
  const code = String(e?.code || ''), m = String(e?.message || '')
  if (!/client_acceptance_links/.test(m)) return false
  return code === '42P01' || code === 'PGRST205' || /does not exist|could not find the table/i.test(m)
}

const falhou = (e: any, oQue: string) => (semTabelaDoLink(e) ? new FaltaMigracaoDoLink() : new Error(`${oQue}: ${e?.message || e}`))

const COLUNAS_LINK = 'id, criado_em, client_id, plan_id, email, expira_em, encerrado_em'

/**
 * A migração do link rodou? Uma leitura de uma linha (GET, não HEAD: a
 * resposta HEAD não traz o corpo do erro, e sem ele não se distingue "a
 * tabela não existe" de outra falha).
 */
export async function linkDisponivel(db: any): Promise<boolean> {
  const { error } = await db.from('client_acceptance_links').select('id').limit(1)
  if (!error) return true
  if (semTabelaDoLink(error)) return false
  throw new Error(`Links do aceite: ${error.message}`)
}

/**
 * O link novo de UM contrato. Encerra ANTES os abertos dele — o banco só
 * admite um aberto por contrato (índice único parcial), então dois envios ao
 * mesmo tempo não deixam dois links valendo: o segundo recebe 23505. Grava a
 * impressão digital, nunca o token; devolve o token, que só existe aqui e no
 * e-mail. Falhou → LANÇA: sem o link gravado, o e-mail levaria uma chave que
 * não abre nada.
 */
export async function criarLinkDoAceite(db: any, p: {
  plano: { id: string; client_id: string }
  email: string
  por: string | null
  agora?: Date
}): Promise<{ token: string; id: string; expiraEm: string }> {
  const agora = p.agora || new Date()
  const { error: eFecha } = await db.from('client_acceptance_links')
    .update({ encerrado_em: agora.toISOString(), motivo_encerramento: 'substituido por um link novo' })
    .eq('plan_id', p.plano.id).is('encerrado_em', null)
  if (eFecha) throw falhou(eFecha, 'O link anterior não foi encerrado')
  const token = gerarToken()
  const expira = expiraEm(agora)
  const { data, error } = await db.from('client_acceptance_links').insert({
    client_id: p.plano.client_id, plan_id: p.plano.id, email: p.email,
    token_sha256: shaDoToken(token), expira_em: expira, criado_por: p.por,
  }).select('id').single()
  if (error) {
    if (String(error.code) === '23505') throw new Error('Outro envio deste contrato acabou de acontecer. Atualize a lista antes de enviar de novo.')
    throw falhou(error, 'O link não foi criado')
  }
  return { token, id: data.id, expiraEm: expira }
}

export type LinkResolvido =
  | { situacao: Exclude<SituacaoDoLink, 'valido'>; plano: any | null }
  | { situacao: 'valido'; link: { id: string; client_id: string; plan_id: string; email: string; expira_em: string }; plano: any }

/**
 * QUEM CHAMA a rota pública: o token do link, nesta ordem —
 *   1. a FORMA, antes de ir ao banco (lixo não vira consulta);
 *   2. a busca pela IMPRESSÃO DIGITAL (o banco não tem o token);
 *   3. o contrato tem de ser do MESMO cliente do link;
 *   4. a situação do link: encerrado, vencido, ou o e-mail do cadastro
 *      mudou (o link foi para o endereço de antes).
 * Leitura que falha LANÇA: "link inexistente" mandaria o cliente pedir outro
 * sem motivo.
 */
export async function linkDoAceite(db: any, token: unknown, agora: Date = new Date()): Promise<LinkResolvido> {
  if (!tokenBemFormado(token)) return { situacao: 'inexistente', plano: null }
  const { data: link, error } = await db.from('client_acceptance_links').select(COLUNAS_LINK)
    .eq('token_sha256', shaDoToken(token)).maybeSingle()
  if (error) throw falhou(error, 'Link do aceite')
  if (!link) return { situacao: 'inexistente', plano: null }
  const plano = await carregarContrato(db, link.plan_id)
  if (!plano || plano.client_id !== link.client_id) return { situacao: 'inexistente', plano: null }
  const situacao = situacaoDoLink(link, plano.clients?.email, agora)
  if (situacao !== 'valido') return { situacao, plano }
  return { situacao, link, plano }
}

/**
 * O link ABERTO de cada contrato (no máximo um: índice único parcial), para a
 * lista do Financeiro dizer até quando ele vale — link vencido sem ninguém
 * saber é cliente que não consegue aceitar e equipe esperando. Lê só os
 * abertos (sem lista de ids na URL) e em páginas. `null` = a migração do link
 * ainda não rodou; leitura que falha por outro motivo LANÇA.
 */
export async function linksAbertos(db: any): Promise<Map<string, { expiraEm: string; email: string; clientId: string }> | null> {
  const { data, error } = await todasAsLinhas(() => db.from('client_acceptance_links')
    .select('id, client_id, plan_id, email, expira_em').is('encerrado_em', null))
  if (error) {
    if (semTabelaDoLink(error)) return null
    throw new Error(`Links do aceite: ${error.message}`)
  }
  const mapa = new Map<string, { expiraEm: string; email: string; clientId: string }>()
  for (const l of data as any[]) mapa.set(l.plan_id, { expiraEm: l.expira_em, email: l.email, clientId: l.client_id })
  return mapa
}
