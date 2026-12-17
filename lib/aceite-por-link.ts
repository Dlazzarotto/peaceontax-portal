// lib/aceite-por-link.ts — o LINK PESSOAL do aceite, mandado por e-mail.
//
// Decisão do sócio (12/2026): "o cliente aceita pelo e-mail, como eu tinha
// pedido". A primeira versão do aceite por clique (PR #91) mandava um e-mail
// que só AVISAVA e levava ao portal — login, Pagamentos, e só então o aceite
// — e recusava quem não tinha acesso ao portal, que é a carteira importada
// inteira (ela nunca recebeu convite). Agora o botão manda um link pessoal:
// o cliente clica, lê, marca, aceita e vai direto ao Stripe (débito) ou o
// contrato ativa (fatura). Sem senha.
//
// QUEM ACEITOU. O link prova que a pessoa tinha acesso à caixa de e-mail para
// onde ele foi — é exatamente a conferência de identidade do DocuSign no
// padrão (autenticação por e-mail), que a firma usava até aqui. A prova
// grava o link usado e o endereço (lib/aceite-por-clique.ts, origem
// 'email'), junto com o texto exato, o sha256, IP, navegador e hora.
//
// O LINK É UMA CHAVE, e por isso:
//   * 256 bits aleatórios (`gerarToken`), em base64url;
//   * o banco guarda só a impressão digital (`shaDoToken`): quem ler a
//     tabela não tem como abrir o aceite de ninguém;
//   * vai DEPOIS do `#` (`urlDoLink`): o navegador não manda o que vem
//     depois do `#` ao servidor, então o link não fica no log da Vercel nem
//     no cabeçalho Referer de quem a página chamar;
//   * vale 30 dias, um por contrato (reenviar encerra o anterior), e morre se
//     o e-mail do cadastro mudar — o link foi para o endereço de antes, que
//     pode ser justamente o que estava errado.
//
// Puro (a não ser o sorteio e o sha256, que são do node): a rota pública, o
// botão "Enviar p/ aceite" e os testes decidem pelas MESMAS funções.

import { createHash, randomBytes } from 'node:crypto'
import { instante } from './dia-da-firma.ts'

export const VALIDADE_DO_LINK_DIAS = 30
const DIA_MS = 24 * 60 * 60 * 1000

/** 32 bytes do sorteio do sistema → 43 caracteres de base64url. */
export function gerarToken(): string {
  return randomBytes(32).toString('base64url')
}

const FORMATO_DO_TOKEN = /^[A-Za-z0-9_-]{43}$/

/** O token tem a forma de um que nós geramos? Conferido ANTES de ir ao banco. */
export function tokenBemFormado(t: unknown): t is string {
  return typeof t === 'string' && FORMATO_DO_TOKEN.test(t)
}

/** A impressão digital do token: é só ela que o banco guarda. */
export function shaDoToken(token: string): string {
  return createHash('sha256').update(String(token), 'utf8').digest('hex')
}

/** O endereço do link. O token vai no FRAGMENTO, que não sai do navegador. */
export function urlDoLink(base: string, token: string): string {
  return `${String(base || '').replace(/\/+$/, '')}/aceite#${token}`
}

/** Até quando o link vale. */
export function expiraEm(agora: Date): string {
  return new Date(agora.getTime() + VALIDADE_DO_LINK_DIAS * DIA_MS).toISOString()
}

/**
 * O e-mail serve para mandar o link? Devolve o endereço normalizado (sem
 * espaço, minúsculo) ou `null`. É a MESMA conta que compara o endereço do
 * link com o do cadastro — maiúscula ou espaço não podem matar um link.
 */
export function emailDoLink(e: unknown): string | null {
  const s = String(e ?? '').trim().toLowerCase()
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : null
}

export type SituacaoDoLink = 'valido' | 'inexistente' | 'encerrado' | 'expirado' | 'email_mudou'

export interface LinhaDoLink {
  id?: string
  email: string
  expira_em: string
  encerrado_em?: string | null
}

/**
 * O link ainda abre o aceite? Nesta ordem — a primeira resposta que serve é
 * a que se dá: não existe · foi encerrado (outro link no lugar) · venceu ·
 * o e-mail do cadastro não é mais aquele. Data que não se lê é vencida: na
 * dúvida, a equipe manda outro link, que é barato.
 */
export function situacaoDoLink(link: LinhaDoLink | null | undefined, emailDoCadastro: unknown, agora: Date): SituacaoDoLink {
  if (!link) return 'inexistente'
  if (link.encerrado_em) return 'encerrado'
  if (!(instante(link.expira_em) > agora.getTime())) return 'expirado'
  const doLink = emailDoLink(link.email)
  if (!doLink || doLink !== emailDoLink(emailDoCadastro)) return 'email_mudou'
  return 'valido'
}

export type CanalDoPedido =
  | { canal: 'link'; email: string }
  | { canal: 'portal'; aviso: string | null }
  // 'nenhum' e não null: com `strict: false` o TypeScript não estreita por
  // null, e quem lê `motivo` depois do `if` não compilaria.
  | { canal: 'nenhum'; motivo: string }

export const MIGRACAO_DO_LINK = 'sql/aceite-por-link-v1.sql'

/**
 * Por onde vai o pedido de aceite. O link é o caminho (decisão do sócio); o
 * portal só sobra em dois casos, e cada um diz por quê:
 *   * a migração do link ainda não rodou → o aviso no portal, como antes,
 *     para quem tem login; quem não tem é recusado apontando o arquivo;
 *   * o cadastro não tem e-mail que sirva → quem tem login vê no portal;
 *     quem não tem, o conserto é a ficha (ou o aceite no balcão).
 */
export function canalDoPedido(p: { linkDisponivel: boolean; email: unknown; temLogin: boolean }): CanalDoPedido {
  const email = emailDoLink(p.email)
  if (p.linkDisponivel && email) return { canal: 'link', email }
  if (!p.linkDisponivel) {
    if (p.temLogin) return { canal: 'portal', aviso: `O link por e-mail, sem login, depende de ${MIGRACAO_DO_LINK} no Supabase: este pedido foi pelo portal.` }
    return { canal: 'nenhum', motivo: `O cliente não tem acesso ao portal, e o link por e-mail ainda depende de ${MIGRACAO_DO_LINK} no Supabase. Rode a migração, mande o convite pela ficha, ou faça o aceite no balcão.` }
  }
  const qual = String(p.email ?? '').trim()
  if (p.temLogin) return { canal: 'portal', aviso: `O cadastro não tem um e-mail que sirva (${qual || 'vazio'}): o link não saiu, e o cliente vê o contrato só no portal. Corrija o e-mail na ficha e reenvie.` }
  return { canal: 'nenhum', motivo: `O cadastro não tem um e-mail que sirva (${qual || 'vazio'}): corrija o e-mail na ficha do cliente e envie de novo, ou faça o aceite no balcão.` }
}
