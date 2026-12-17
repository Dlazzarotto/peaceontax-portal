// lib/aceite-por-clique.ts — as regras do aceite por clique do contrato.
//
// Decisão do sócio (12/2026): o contrato recorrente sai do DocuSign. O
// cliente lê no portal (ou no balcão, com a equipe), marca que aceita e vai
// direto ao Stripe (débito) ou o contrato já passa a valer (fatura). O
// DocuSign fica só para o Form 8879.
//
// O aceite só vale como assinatura se provar O QUE foi aceito, QUEM e
// QUANDO. Daqui saem as três provas:
//   * o texto exato e o sha256 dele (`linhaDoAceite`), e a recusa quando o
//     texto que a pessoa viu não é mais o atual (`decidirAceite`): o
//     contrato editado entre abrir e aceitar não pode ser aceito "às cegas";
//   * os TERMOS comerciais na linha (`termosDoContrato`): editou valor,
//     linhas, desconto, intervalo ou datas depois do aceite → o aceite fica
//     velho e o cliente aceita de novo (`aceiteValido`). O que o cliente
//     aceitou é exatamente o que vai ser cobrado;
//   * quem: o login do portal; a pessoa da equipe e o nome que o cliente
//     digitou no balcão; ou o LINK pessoal e o e-mail para onde ele foi
//     (lib/aceite-por-link.ts) — o banco recusa a linha sem um dos três.
//
// Puro (a não ser o sha256, que é do node): a rota do portal, a do balcão,
// o cadastro do débito e a tela da equipe decidem pela MESMA função.

import { createHash } from 'node:crypto'
import { instante, maisNovoPrimeiro } from './dia-da-firma.ts'
import { emailDoLink } from './aceite-por-link.ts'

export const DOCUMENTOS_DO_ACEITE = ['contrato', 'cobranca_avulsa', 'revogacao_avulsa'] as const
export type DocumentoDoAceite = typeof DOCUMENTOS_DO_ACEITE[number]
// 'email': o link pessoal mandado por e-mail, sem login (decisão do sócio,
// 12/2026 — "pelo e-mail, como eu tinha pedido"). A identidade é a do
// DocuSign no padrão: quem abriu tinha acesso àquela caixa de e-mail.
export const ORIGENS_DO_ACEITE = ['portal', 'balcao', 'email'] as const
export type OrigemDoAceite = typeof ORIGENS_DO_ACEITE[number]

/** Só o contrato RECORRENTE é aceito por clique; o parcelamento segue como estava. */
export const KINDS_DO_ACEITE = ['bookkeeping', 'monthly'] as const
export const ehContratoRecorrente = (kind: unknown) => (KINDS_DO_ACEITE as readonly string[]).includes(String(kind || ''))

export function sha256(texto: string): string {
  return createHash('sha256').update(String(texto), 'utf8').digest('hex')
}

const centavos = (n: unknown) => Math.round((Number(n) || 0) * 100)

export interface TermosDoContrato {
  forma: 'debito' | 'fatura'
  intervalo: string
  valor: number          // centavos, o de CADA cobrança
  desconto: number       // centavos
  dia: number | null
  inicio: string | null
  fim: string | null
  prazo: number
  transacoes: number | null
  excedente: number | null
  linhas: { d: string; q: number; u: number }[]
}

/** Os termos comerciais do contrato, no formato que se compara. */
export function termosDoContrato(plano: any, itens: any[]): TermosDoContrato {
  const bk = plano?.kind === 'bookkeeping'
  return {
    forma: plano?.collection_method === 'fatura' ? 'fatura' : 'debito',
    intervalo: String(plano?.billing_interval || 'monthly'),
    valor: centavos(plano?.monthly_amount),
    desconto: centavos(plano?.discount),
    dia: plano?.due_day == null || plano?.due_day === '' ? null : Number(plano.due_day),
    inicio: plano?.start_date ? String(plano.start_date).slice(0, 10) : null,
    fim: plano?.end_date ? String(plano.end_date).slice(0, 10) : null,
    prazo: Math.max(0, Math.round(Number(plano?.due_days) || 0)),
    transacoes: bk && plano?.included_transactions != null ? Number(plano.included_transactions) : null,
    excedente: bk ? centavos(plano?.overage_rate ?? 1.25) : null,
    linhas: (itens || [])
      .filter((l: any) => String(l?.description || '').trim())
      .map((l: any) => ({ d: String(l.description).trim(), q: Number(l.quantity) || 0, u: centavos(l.unit_price) })),
  }
}

/** JSON com as chaves em ordem: o jsonb do banco não guarda a ordem em que se gravou. */
function canonico(x: any): string {
  if (Array.isArray(x)) return `[${x.map(canonico).join(',')}]`
  if (x && typeof x === 'object') {
    return `{${Object.keys(x).sort().map(k => `${JSON.stringify(k)}:${canonico(x[k])}`).join(',')}}`
  }
  return JSON.stringify(x === undefined ? null : x)
}

export function mesmosTermos(a: unknown, b: unknown): boolean {
  if (!a || !b) return false
  return canonico(a) === canonico(b)
}

export interface LinhaDeAceite {
  id: string
  criado_em: string
  documento: string
  plan_id?: string | null
  origem?: string | null
  user_id?: string | null
  staff_id?: string | null
  nome_digitado?: string | null
  termos?: any
  versao?: string | null
}

/** Quem aceita SEM a equipe do lado: o cliente sozinho, pelo portal ou pelo link do e-mail. */
const doProprioCliente = (origem: OrigemDoAceite) => origem === 'portal' || origem === 'email'

/**
 * O aceite que vale para o contrato AGORA: o mais recente DESTE contrato, se
 * os termos dele são os de hoje. Só o último conta — se o último ficou
 * velho, um aceite mais antigo com os mesmos termos não "revive" (valor
 * A → B → A pede aceite de novo: o cliente aceitou B por último). O id do
 * contrato filtra aqui dentro: o aceite de outro contrato do mesmo cliente,
 * com os mesmos termos, nunca vale por este.
 */
export function aceiteValido(aceites: LinhaDeAceite[], planId: string, termosAtuais: TermosDoContrato): LinhaDeAceite | null {
  const ultimo = (aceites || []).filter(a => a.documento === 'contrato' && a.plan_id === planId).sort(maisNovoPrimeiro)[0]
  if (!ultimo) return null
  return mesmosTermos(ultimo.termos, termosAtuais) ? ultimo : null
}

export type SituacaoDoAceite = 'aceitar' | 'cadastrar_debito' | 'falta_ativar' | 'nada'

/**
 * O que o contrato espera do CLIENTE no portal. `aceito`: há aceite válido
 * (ou o contrato foi assinado no DocuSign, antes do aceite por clique).
 *   débito  aguardando o cadastro: sem aceite válido → aceitar; com → cadastrar o débito
 *   fatura  rascunho enviado para aceite (`pedidoEm`): sem aceite válido → aceitar;
 *           com aceite válido e ainda rascunho → a ativação falhou: é da equipe
 * Rascunho que a equipe não enviou não aparece (rascunho nunca chega ao
 * cliente) — no balcão a equipe aceita com ele sem precisar enviar.
 */
export function situacaoDoAceite(p: { plano: any; aceito: boolean; pedidoEm: string | null }): SituacaoDoAceite {
  const { plano } = p
  if (!plano || !ehContratoRecorrente(plano.kind)) return 'nada'
  const fatura = plano.collection_method === 'fatura'
  if (!fatura) {
    if (plano.status !== 'awaiting_setup') return 'nada'
    return p.aceito ? 'cadastrar_debito' : 'aceitar'
  }
  if (plano.status !== 'draft' || !p.pedidoEm) return 'nada'
  return p.aceito ? 'falta_ativar' : 'aceitar'
}

export type DecisaoDoAceite =
  | { ok: true; depois: 'stripe' | 'ativar' }
  | { ok: false; motivo: string; status: number }

/**
 * Pode aceitar? A rota do portal e a do balcão perguntam aqui.
 *
 * `shaVisto` é o sha256 do texto que a tela MOSTROU; `shaAtual`, o do texto
 * montado agora. Diferentes = o contrato mudou entre abrir e aceitar, e o
 * cliente não aceita o que não leu.
 */
export function decidirAceite(p: {
  plano: any
  situacao: SituacaoDoAceite
  origem: OrigemDoAceite
  marcouContrato: unknown
  shaVisto: unknown
  shaAtual: string
  marcouAvulso: unknown
  shaAvulsoVisto?: unknown
  shaAvulsoAtual?: string | null
  nomeDigitado?: unknown
}): DecisaoDoAceite {
  const { plano } = p
  if (!plano || !ehContratoRecorrente(plano.kind)) return { ok: false, motivo: 'Contrato não encontrado.', status: 404 }
  if (['cancelled', 'completed'].includes(plano.status)) {
    return { ok: false, motivo: 'Este contrato foi encerrado.', status: 409 }
  }
  const fatura = plano.collection_method === 'fatura'
  // O cliente sozinho (portal ou link do e-mail) só aceita o que a equipe
  // ENVIOU para aceite: rascunho nunca chega ao cliente.
  if (doProprioCliente(p.origem)) {
    if (p.situacao !== 'aceitar') return { ok: false, motivo: 'Este contrato não está esperando o seu aceite.', status: 409 }
  } else {
    // No balcão a equipe aceita com o cliente sem precisar "enviar" antes —
    // mas só o que ainda não começou a cobrar.
    const pode = fatura ? plano.status === 'draft' : ['draft', 'awaiting_setup'].includes(plano.status)
    if (!pode) return { ok: false, motivo: 'Só se aceita contrato que ainda não começou a cobrar.', status: 409 }
  }
  if (p.marcouContrato !== true) return { ok: false, motivo: 'Marque que leu e aceita o contrato.', status: 400 }
  if (typeof p.shaVisto !== 'string' || p.shaVisto !== p.shaAtual) {
    return { ok: false, motivo: 'O contrato mudou desde que foi aberto. Leia de novo antes de aceitar.', status: 409 }
  }
  if (p.marcouAvulso === true) {
    if (!p.shaAvulsoAtual || typeof p.shaAvulsoVisto !== 'string' || p.shaAvulsoVisto !== p.shaAvulsoAtual) {
      return { ok: false, motivo: 'A autorização do cartão mudou desde que foi aberta. Leia de novo antes de aceitar.', status: 409 }
    }
  }
  if (p.origem === 'balcao' && String(p.nomeDigitado || '').trim().length < 3) {
    return { ok: false, motivo: 'Digite o nome completo de quem aceita.', status: 400 }
  }
  return { ok: true, depois: fatura ? 'ativar' : 'stripe' }
}

/** A autorização do cartão sozinha (portal ou balcão, sem contrato). */
export function decidirAutorizacao(p: {
  origem: OrigemDoAceite
  marcou: unknown
  shaVisto: unknown
  shaAtual: string
  nomeDigitado?: unknown
}): { ok: true } | { ok: false; motivo: string; status: number } {
  if (p.marcou !== true) return { ok: false, motivo: 'Marque que leu e autoriza.', status: 400 }
  if (typeof p.shaVisto !== 'string' || p.shaVisto !== p.shaAtual) {
    return { ok: false, motivo: 'A autorização mudou desde que foi aberta. Leia de novo antes de aceitar.', status: 409 }
  }
  if (p.origem === 'balcao' && String(p.nomeDigitado || '').trim().length < 3) {
    return { ok: false, motivo: 'Digite o nome completo de quem autoriza.', status: 400 }
  }
  return { ok: true }
}

export interface PedidoDeLinha {
  clientId: string
  planId?: string | null
  documento: DocumentoDoAceite
  versao: string
  texto: string
  origem: OrigemDoAceite
  userId?: string | null
  staffId?: string | null
  nomeDigitado?: string | null
  /** origem 'email': o link usado e o endereço para onde ele foi mandado */
  linkId?: string | null
  emailDestino?: string | null
  ip?: string | null
  navegador?: string | null
  termos?: unknown
}

/**
 * A linha que vai para `client_acceptances`. Recusa (lança) a combinação que
 * o banco também recusaria — melhor saber aqui, com a frase certa, do que
 * pela mensagem do CHECK.
 */
export function linhaDoAceite(p: PedidoDeLinha): Record<string, unknown> {
  if (!(DOCUMENTOS_DO_ACEITE as readonly string[]).includes(p.documento)) throw new Error(`documento desconhecido: ${p.documento}`)
  if (!(ORIGENS_DO_ACEITE as readonly string[]).includes(p.origem)) throw new Error(`origem desconhecida: ${p.origem}`)
  if (!String(p.texto || '').trim()) throw new Error('aceite sem texto não prova nada')
  if (p.documento === 'contrato' && !p.planId) throw new Error('aceite de contrato sem contrato')
  const nome = String(p.nomeDigitado || '').trim()
  // O mesmo critério que decide se o link sai (lib/aceite-por-link.ts).
  const emailDestino = emailDoLink(p.emailDestino)
  if (p.origem === 'portal' && !p.userId) throw new Error('aceite no portal sem o login de quem aceitou')
  if (p.origem === 'balcao' && (!p.staffId || nome.length < 3)) throw new Error('aceite no balcão sem a equipe ou sem o nome digitado')
  if (p.origem === 'email' && (!p.linkId || !emailDestino)) {
    throw new Error('aceite pelo link do e-mail sem o link ou sem o e-mail para onde ele foi')
  }
  // As colunas do link só entram no aceite PELO link: o portal e o balcão
  // continuam gravando a mesma linha de antes, que o banco aceita mesmo sem
  // a migração do link (sql/aceite-por-link-v1.sql) — coluna desconhecida no
  // insert derrubaria o aceite inteiro (PGRST204).
  const peloLink = p.origem === 'email' ? { link_id: p.linkId, email_destino: emailDestino } : {}
  return {
    client_id: p.clientId,
    plan_id: p.planId || null,
    documento: p.documento,
    versao: p.versao,
    texto: p.texto,
    texto_sha256: sha256(p.texto),
    origem: p.origem,
    user_id: p.origem === 'portal' ? p.userId : null,
    staff_id: p.origem === 'balcao' ? p.staffId : null,
    nome_digitado: nome || null,
    ip: p.ip || null,
    navegador: p.navegador || null,
    termos: p.termos ?? {},
    ...peloLink,
  }
}

/** O IP de quem chamou, pelo cabeçalho do proxy da Vercel. Só caracteres de IP. */
export function ipDe(get: (nome: string) => string | null | undefined): string | null {
  const bruto = String(get('x-forwarded-for') || get('x-real-ip') || '').split(',')[0].trim()
  if (!bruto || bruto.length > 64 || !/^[0-9a-fA-F:.]+$/.test(bruto)) return null
  return bruto
}

/** O navegador de quem chamou, cortado: é prova, não é dado para crescer sem limite. */
export function navegadorDe(get: (nome: string) => string | null | undefined): string | null {
  const ua = String(get('user-agent') || '').trim()
  return ua ? ua.slice(0, 400) : null
}

/**
 * A autorização avulsa feita JUNTO com este contrato e ainda não revogada.
 * O cartão que o cliente cadastrar no débito deste contrato é o que ela
 * autoriza — não um cartão de outro momento.
 */
export function autorizacaoDoContrato(aceites: LinhaDeAceite[], planId: string): LinhaDeAceite | null {
  const doCliente = [...(aceites || [])].sort(maisNovoPrimeiro)
  const avulsa = doCliente.find(a => a.documento === 'cobranca_avulsa' && a.plan_id === planId)
  if (!avulsa) return null
  return revogadaDepois(doCliente, avulsa) ? null : avulsa
}

/**
 * A autorização de cobrança avulsa com ESTE id, se ainda vale: existe, é uma
 * autorização (não o aceite de um contrato) e nenhuma revogação veio depois
 * dela. É o que o webhook pergunta antes de guardar o cartão — o cliente pode
 * ter revogado entre autorizar e concluir o cadastro no Stripe.
 */
export function autorizacaoVigente(aceites: LinhaDeAceite[], aceiteId: string): LinhaDeAceite | null {
  const aut = (aceites || []).find(a => a.id === aceiteId && a.documento === 'cobranca_avulsa')
  if (!aut) return null
  return revogadaDepois(aceites || [], aut) ? null : aut
}

/** Houve revogação DEPOIS desta autorização? Pelo instante, nunca pelo texto. */
function revogadaDepois(aceites: LinhaDeAceite[], aut: LinhaDeAceite): boolean {
  const desde = instante(aut.criado_em)
  return aceites.some(a => a.documento === 'revogacao_avulsa' && instante(a.criado_em) > desde)
}

/**
 * A assinatura do DocuSign vale só se veio DEPOIS da última edição do
 * contrato (pura; testada em testes/aceite-por-clique.mts). Data que não se
 * lê não vale — na dúvida, o cliente aceita de novo, que é barato; cobrar um
 * valor que ele não autorizou não é.
 */
export function assinaturasQueValem(assinatura: Map<string, string>, edicao: Map<string, string>): Set<string> {
  const valem = new Set<string>()
  for (const [plano, quando] of assinatura) {
    const assinou = Date.parse(quando)
    if (!Number.isFinite(assinou)) continue
    const editou = edicao.get(plano)
    if (editou === undefined) { valem.add(plano); continue }
    const ed = Date.parse(editou)
    if (Number.isFinite(ed) && assinou > ed) valem.add(plano)
  }
  return valem
}
