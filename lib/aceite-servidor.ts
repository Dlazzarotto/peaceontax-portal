// lib/aceite-servidor.ts — o aceite por clique e o cartão salvo, do lado do servidor.
//
// As regras moram em módulos puros, com teste: o que vale como aceite
// (lib/aceite-por-clique.ts), o texto aceito (lib/texto-de-aceite.ts) e
// quando o cartão guardado se cobra (lib/cartao-salvo.ts). Aqui fica só o
// que fala com o banco, o Stripe e o e-mail — e é por aqui que passam as
// quatro portas: o portal do cliente, o link pessoal mandado por e-mail
// (lib/aceite-link-servidor.ts), o balcão (a equipe com o cliente na mesa) e
// o webhook do Stripe.
//
// Antes da migração (sql/aceite-por-clique-v1.sql) as tabelas não existem:
// quem lê recebe `FaltaMigracaoDoAceite` e decide — a lista de contratos
// segue sem o aceite, o aceite recusa dizendo o arquivo. Nunca "não há
// aceite", que é uma afirmação falsa e mandaria o cliente aceitar de novo.

import Stripe from 'stripe'
import QRCode from 'qrcode'
import { montarContratoHtml } from '@/lib/contract-html'
import {
  termosDoContrato, linhaDoAceite, sha256, aceiteValido, situacaoDoAceite, autorizacaoDoContrato,
  type LinhaDeAceite, type PedidoDeLinha, type TermosDoContrato, type SituacaoDoAceite, assinaturasQueValem
} from '@/lib/aceite-por-clique'
import { textoDaAutorizacao, idiomaDoAceite, VERSAO_AVULSO, type Idioma } from '@/lib/texto-de-aceite'
import { formaAtiva, type FormaSalva } from '@/lib/cartao-salvo'
import { APP_URL, localeStripe, enviarEmail, emailComMarca } from '@/lib/avisos'
import { escaparHtml } from '@/lib/relatorio-barra'
import { FIRM } from '@/lib/firma'

export const MIGRACAO_ACEITE = 'Falta rodar sql/aceite-por-clique-v1.sql no Supabase: o aceite por clique e o cartão salvo ainda não estão disponíveis.'

/** As tabelas do aceite ainda não existem (código no ar antes da migração). */
export class FaltaMigracaoDoAceite extends Error {
  constructor() { super(MIGRACAO_ACEITE) }
}

/**
 * A recusa do banco é "a tabela do aceite não existe"? Só as DUAS tabelas
 * deste módulo: um 42P01 de outra tabela é outro defeito e não pode virar
 * "falta a migração do aceite".
 */
export function semTabelaDoAceite(e: any): boolean {
  const code = String(e?.code || ''), m = String(e?.message || '')
  if (!/client_acceptances|client_authorized_methods/.test(m)) return false
  return code === '42P01' || code === 'PGRST205' || /does not exist|could not find the table/i.test(m)
}

const falhou = (e: any, oQue: string) => (semTabelaDoAceite(e) ? new FaltaMigracaoDoAceite() : new Error(`${oQue}: ${e?.message || e}`))

// ─── O contrato ────────────────────────────────────────────────────────────

/** O contrato com o cliente: tudo o que o texto e os termos leem. */
export async function carregarContrato(db: any, planId: string): Promise<any | null> {
  const { data, error } = await db.from('payment_plans')
    .select('*, clients(id, name, email, business_name, type, language, user_id)')
    .eq('id', planId).maybeSingle()
  if (error) throw new Error(`Não foi possível ler o contrato: ${error.message}`)
  return data || null
}

/**
 * As linhas do contrato, na ORDEM de sempre (a do Financeiro): os termos e o
 * texto comparam a lista, e outra ordem daria "o contrato mudou" sem mudar.
 * Leitura que falha LANÇA: um contrato "sem linhas" seria outro texto.
 */
export async function itensDoContrato(db: any, planId: string): Promise<any[]> {
  const { data, error } = await db.from('payment_plan_items')
    .select('description, quantity, unit_price, sort_order')
    .eq('plan_id', planId).order('sort_order').order('created_at')
  if (error) throw new Error(`Não foi possível ler as linhas do contrato: ${error.message}`)
  return data || []
}

export interface ContratoParaAceite {
  html: string
  sha: string
  termos: TermosDoContrato
}

/**
 * O texto que o cliente aceita, o sha256 dele e os termos comerciais. É ESTE
 * html que a tela mostra e que o aceite grava — montado do mesmo jeito na
 * hora de mostrar e na hora de aceitar, para o sha comparar.
 */
export function contratoParaAceite(plano: any, itens: any[]): ContratoParaAceite {
  const cliente = plano?.clients || {}
  const html = montarContratoHtml({ plan: plano, client: cliente, signerTitle: null, previa: false, itens, modo: 'clique' })
  return { html, sha: sha256(html), termos: termosDoContrato(plano, itens) }
}

/** Quem autoriza o cartão: a pessoa do cadastro, e a empresa quando é empresa. */
export function nomeDeQuemAutoriza(cliente: any): string {
  const nome = String(cliente?.name || '').trim()
  const empresa = String(cliente?.business_name || '').trim()
  if (empresa && nome && empresa.toLowerCase() !== nome.toLowerCase()) return `${nome} (${empresa})`
  return nome || empresa
}

/** A autorização dos serviços avulsos no idioma do cliente, com o sha. */
export function autorizacaoPara(cliente: any): { texto: string; sha: string; versao: string; lang: Idioma } {
  const lang = idiomaDoAceite(cliente?.language)
  const texto = textoDaAutorizacao(lang, nomeDeQuemAutoriza(cliente))
  return { texto, sha: sha256(texto), versao: VERSAO_AVULSO, lang }
}

// ─── Os aceites gravados ───────────────────────────────────────────────────

const COLUNAS_ACEITE = 'id, criado_em, client_id, plan_id, documento, versao, origem, user_id, staff_id, nome_digitado, termos'

export async function aceitesDoCliente(db: any, clientId: string): Promise<LinhaDeAceite[]> {
  const { data, error } = await db.from('client_acceptances').select(COLUNAS_ACEITE)
    .eq('client_id', clientId).order('criado_em', { ascending: false })
  if (error) throw falhou(error, 'Aceites do cliente')
  return data || []
}

/** Os aceites de contrato de vários contratos — lotes de 100 ids (a lista vai na URL). */
export async function aceitesDosPlanos(db: any, planIds: string[]): Promise<Map<string, LinhaDeAceite[]>> {
  const mapa = new Map<string, LinhaDeAceite[]>()
  for (let k = 0; k < planIds.length; k += 100) {
    const { data, error } = await db.from('client_acceptances').select(COLUNAS_ACEITE)
      .eq('documento', 'contrato').in('plan_id', planIds.slice(k, k + 100))
      .order('criado_em', { ascending: false })
    if (error) throw falhou(error, 'Aceites dos contratos')
    for (const a of data || []) {
      const lista = mapa.get(a.plan_id)
      if (lista) lista.push(a); else mapa.set(a.plan_id, [a])
    }
  }
  return mapa
}

export interface MarcasDaTrilha {
  /** quando a equipe enviou para aceite (o mais recente) */
  pedidoEm: Map<string, string>
  /**
   * contrato assinado no DocuSign antes do aceite por clique: vale como
   * aceite — mas só se NÃO foi editado depois da assinatura. A trilha do
   * DocuSign não guarda os termos assinados; a edição (`edited`, com senha e
   * motivo) é a única prova de que eles mudaram, e o cliente que assinou o
   * valor velho não autorizou o novo.
   */
  assinadoNoDocusign: Set<string>
}

/**
 * O que a trilha diz de cada contrato: enviado para aceite e assinado no
 * DocuSign (o fluxo antigo). Leitura que falha LANÇA — "não foi enviado"
 * esconderia o contrato do cliente.
 */
export async function marcasDaTrilha(db: any, planIds: string[]): Promise<MarcasDaTrilha> {
  const pedidoEm = new Map<string, string>()
  const assinatura = new Map<string, string>()   // a ÚLTIMA assinatura no DocuSign
  const edicao = new Map<string, string>()       // a ÚLTIMA edição do contrato
  for (let k = 0; k < planIds.length; k += 100) {
    const { data, error } = await db.from('plan_audit').select('plan_id, action, created_at')
      .in('plan_id', planIds.slice(k, k + 100))
      .in('action', ['acceptance_requested', 'contract_signed_by_client', 'edited'])
      .order('created_at', { ascending: false })
    if (error) throw new Error(`Trilha dos contratos: ${error.message}`)
    // Em ordem decrescente: a primeira de cada tipo é a mais recente.
    for (const a of data || []) {
      const quando = String(a.created_at)
      const mapa = a.action === 'contract_signed_by_client' ? assinatura
        : a.action === 'edited' ? edicao : pedidoEm
      if (!mapa.has(a.plan_id)) mapa.set(a.plan_id, quando)
    }
  }
  return { pedidoEm, assinadoNoDocusign: assinaturasQueValem(assinatura, edicao) }
}

export interface EstadoDoAceite {
  aceite: LinhaDeAceite | null
  /** o último aceite existe, mas o contrato mudou depois dele */
  velho: boolean
  legado: boolean
  pedidoEm: string | null
  situacao: SituacaoDoAceite
}

/** O estado do aceite de UM contrato, a partir do que já foi lido. */
export function estadoDoAceite(plano: any, itens: any[], aceites: LinhaDeAceite[], marcas: MarcasDaTrilha): EstadoDoAceite {
  const termos = termosDoContrato(plano, itens)
  const aceite = aceiteValido(aceites, plano.id, termos)
  const temAlgum = (aceites || []).some(a => a.documento === 'contrato' && a.plan_id === plano.id)
  const legado = !aceite && marcas.assinadoNoDocusign.has(plano.id)
  const pedidoEm = marcas.pedidoEm.get(plano.id) || null
  return {
    aceite, velho: !aceite && temAlgum, legado, pedidoEm,
    situacao: situacaoDoAceite({ plano, aceito: !!aceite || legado, pedidoEm }),
  }
}

/** Grava a prova. Falhou → LANÇA: sem prova, não há aceite (nem Stripe, nem ativação). */
export async function registrarAceite(db: any, pedido: PedidoDeLinha): Promise<{ id: string; criadoEm: string }> {
  const linha = linhaDoAceite(pedido)
  const { data, error } = await db.from('client_acceptances').insert(linha).select('id, criado_em').single()
  if (error) throw falhou(error, 'O aceite NÃO foi registrado')
  return { id: data.id, criadoEm: String(data.criado_em) }
}

// ─── O cartão ──────────────────────────────────────────────────────────────

const COLUNAS_FORMA = 'id, criado_em, client_id, aceite_id, stripe_customer, stripe_payment_method, tipo, marca, final, validade_mes, validade_ano, origem, removido_em'

export async function formasDoCliente(db: any, clientId: string): Promise<FormaSalva[]> {
  const { data, error } = await db.from('client_authorized_methods').select(COLUNAS_FORMA)
    .eq('client_id', clientId).order('criado_em', { ascending: false })
  if (error) throw falhou(error, 'Cartão do cliente')
  return data || []
}

export async function formaDoCliente(db: any, clientId: string): Promise<FormaSalva | null> {
  return formaAtiva(await formasDoCliente(db, clientId))
}

/**
 * O cliente no Stripe: o de um contrato dele, o de um cartão já guardado, ou
 * um novo. Um cliente, um customer — dois deixariam o cartão de um invisível
 * para o outro.
 */
export async function clienteDoStripe(db: any, stripe: Stripe, cliente: { id: string; name?: string | null; email?: string | null }): Promise<string> {
  const { data: plano, error: e1 } = await db.from('payment_plans').select('stripe_customer_id')
    .eq('client_id', cliente.id).not('stripe_customer_id', 'is', null).limit(1)
  if (e1) throw new Error(`Cliente no Stripe: ${e1.message}`)
  if (plano?.[0]?.stripe_customer_id) return plano[0].stripe_customer_id
  const { data: forma, error: e2 } = await db.from('client_authorized_methods').select('stripe_customer')
    .eq('client_id', cliente.id).order('criado_em', { ascending: false }).limit(1)
  if (e2 && !semTabelaDoAceite(e2)) throw new Error(`Cliente no Stripe: ${e2.message}`)
  if (forma?.[0]?.stripe_customer) return forma[0].stripe_customer
  const c = await stripe.customers.create({
    name: cliente.name || undefined, email: cliente.email || undefined, metadata: { clientId: cliente.id },
  })
  return c.id
}

/**
 * O cadastro do cartão no Stripe (Checkout em modo 'setup': guarda, não
 * cobra). Só CARTÃO: a cobrança avulsa em conta bancária pede a aprovação do
 * cliente a cada vez (decisão do sócio), então guardar a conta para isso
 * seria prometer uma cobrança que não vai acontecer.
 */
export async function criarSessaoDoCartao(db: any, stripe: Stripe, p: {
  cliente: { id: string; name?: string | null; email?: string | null; language?: string | null }
  aceiteId: string
  origem: 'portal' | 'balcao' | 'email'
  /** a tela para onde o cliente volta: o portal, a página do link, ou a de "pronto" do balcão */
  voltarPara: string
  baseUrl?: string
}): Promise<{ url: string; sessionId: string }> {
  const customer = await clienteDoStripe(db, stripe, p.cliente)
  const base = (p.baseUrl || APP_URL).replace(/\/$/, '')
  const metadata = { kind: 'cartao_avulso', aceiteId: p.aceiteId, clientId: p.cliente.id, origem: p.origem }
  const sep = p.voltarPara.includes('?') ? '&' : '?'
  const session = await stripe.checkout.sessions.create({
    mode: 'setup',
    customer,
    payment_method_types: ['card'],
    setup_intent_data: { metadata },
    metadata,
    success_url: `${base}${p.voltarPara}${sep}cartao=ok`,
    cancel_url: `${base}${p.voltarPara}${sep}cartao=cancelado`,
    locale: localeStripe(p.cliente.language) as Stripe.Checkout.SessionCreateParams.Locale,
  })
  return { url: session.url!, sessionId: session.id }
}

/** O QR do link, para o cliente na mesa apontar o próprio telefone (como a cobrança do balcão). */
export async function qrDe(url: string): Promise<string> {
  return QRCode.toDataURL(url, { width: 420, margin: 1 })
}

export type GravacaoDaForma = 'gravada' | 'ja_gravada' | 'nao_guardavel'

/**
 * Guarda a REFERÊNCIA da forma de pagamento que o Stripe confirmou — nunca
 * o número. O mesmo `pm` duas vezes (o webhook entregue de novo) bate no
 * índice único e volta `ja_gravada`. O cartão novo substitui o anterior: uma
 * autorização, um cartão — a equipe nunca escolhe entre dois.
 */
export async function gravarFormaSalva(db: any, p: {
  clientId: string
  aceiteId: string
  customer: string
  pm: Stripe.PaymentMethod
  origem: 'portal' | 'balcao' | 'contrato' | 'email'
}): Promise<GravacaoDaForma> {
  const pm = p.pm
  const tipo = pm.type === 'card' ? 'card' : pm.type === 'us_bank_account' ? 'us_bank_account' : null
  if (!tipo) return 'nao_guardavel'
  const detalhes = tipo === 'card'
    ? { marca: pm.card?.brand || null, final: pm.card?.last4 || null, validade_mes: pm.card?.exp_month || null, validade_ano: pm.card?.exp_year || null }
    : { marca: pm.us_bank_account?.bank_name || null, final: pm.us_bank_account?.last4 || null, validade_mes: null, validade_ano: null }
  const { data, error } = await db.from('client_authorized_methods').insert({
    client_id: p.clientId, aceite_id: p.aceiteId, stripe_customer: p.customer,
    stripe_payment_method: pm.id, tipo, ...detalhes, origem: p.origem,
  }).select('id').single()
  if (error) {
    if (String(error.code) === '23505') return 'ja_gravada'
    throw falhou(error, 'O cartão NÃO foi guardado')
  }
  const { error: errTroca } = await db.from('client_authorized_methods').update({
    removido_em: new Date().toISOString(), motivo_remocao: 'substituído por outro cartão autorizado',
  }).eq('client_id', p.clientId).is('removido_em', null).neq('id', data.id)
  // A troca não é a prova: o novo já é o mais recente e é ele que vale
  // (formaAtiva). Falhar aqui deixa o antigo marcado como ativo na lista.
  if (errTroca) console.error('gravarFormaSalva: o cartão anterior não foi marcado como substituído', errTroca.message)
  return 'gravada'
}

/**
 * Tira a autorização: o cartão deixa de ser cobrado pela equipe. NÃO se
 * desliga a forma no Stripe — ela pode ser a do débito do contrato, e o
 * contrato é outra autorização. Devolve quantas formas foram removidas.
 */
export async function removerFormas(db: any, p: { clientId: string; por: string | null; motivo: string }): Promise<number> {
  const motivo = String(p.motivo || '').trim()
  if (!motivo) throw new Error('Remover a autorização pede o motivo.')
  const { data, error } = await db.from('client_authorized_methods').update({
    removido_em: new Date().toISOString(), removido_por: p.por, motivo_remocao: motivo,
  }).eq('client_id', p.clientId).is('removido_em', null).select('id')
  if (error) throw falhou(error, 'A autorização NÃO foi removida')
  return (data || []).length
}

// ─── A cópia ao cliente ────────────────────────────────────────────────────

/** O miolo do html do contrato (o e-mail não leva <html> dentro de outro). */
function corpoDoContrato(html: string): string {
  const m = /<body[^>]*>([\s\S]*)<\/body>/i.exec(html)
  return m ? m[1] : html
}

const QUANDO = (iso: string) => new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York', month: '2-digit', day: '2-digit', year: 'numeric',
  hour: '2-digit', minute: '2-digit', hour12: true, timeZoneName: 'short',
}).format(new Date(iso))

/**
 * A cópia do que foi aceito, por e-mail — a cláusula promete. Leva o texto,
 * a hora no fuso do escritório, quem aceitou, de onde e o sha256 (o código
 * que prova que o texto é aquele). Devolve o resultado do envio: quem chama
 * grava na trilha, nunca descarta.
 */
export async function enviarCopiaDoAceite(p: {
  cliente: { name?: string | null; email?: string | null; language?: string | null }
  quando: string
  origem: 'portal' | 'balcao' | 'email'
  nome: string
  /** origem 'email': o endereço para onde o link foi — é parte de "quem" */
  emailDestino?: string | null
  ip: string | null
  contrato?: { html: string; sha: string } | null
  autorizacao?: { texto: string; sha: string } | null
}): Promise<{ ok: boolean; motivo?: string }> {
  const lang = idiomaDoAceite(p.cliente.language)
  const T = lang === 'pt'
    ? { assunto: `Cópia do seu aceite — ${FIRM.name}`, intro: 'Segue a cópia do que você aceitou eletronicamente. Guarde este e-mail.', quando: 'Data e hora', quem: 'Aceito por', onde: 'Onde', portal: 'portal do cliente', balcao: 'no escritório, com a nossa equipe', email: 'link pessoal enviado por e-mail a', ip: 'Endereço IP', codigo: 'Código de verificação (SHA-256)', aut: 'Autorização de cobrança de serviços avulsos' }
    : lang === 'es'
      ? { assunto: `Copia de su aceptación — ${FIRM.name}`, intro: 'Esta es la copia de lo que usted aceptó electrónicamente. Guarde este correo.', quando: 'Fecha y hora', quem: 'Aceptado por', onde: 'Dónde', portal: 'portal del cliente', balcao: 'en la oficina, con nuestro equipo', email: 'enlace personal enviado por correo a', ip: 'Dirección IP', codigo: 'Código de verificación (SHA-256)', aut: 'Autorización de cobro de servicios adicionales' }
      : { assunto: `Copy of your acceptance — ${FIRM.name}`, intro: 'Here is a copy of what you accepted electronically. Please keep this e-mail.', quando: 'Date and time', quem: 'Accepted by', onde: 'Where', portal: 'client portal', balcao: 'at our office, with our staff', email: 'personal link e-mailed to', ip: 'IP address', codigo: 'Verification code (SHA-256)', aut: 'Authorization to charge additional services' }
  const linha = (rotulo: string, valor: string) => `<tr><td style="padding:2px 12px 2px 0;color:#6a7a9a">${escaparHtml(rotulo)}</td><td>${escaparHtml(valor)}</td></tr>`
  const registro = `<table style="font-size:13px;border-collapse:collapse;margin:12px 0">
    ${linha(T.quando, QUANDO(p.quando))}
    ${linha(T.quem, p.nome)}
    ${linha(T.onde, p.origem === 'portal' ? T.portal : p.origem === 'email' ? `${T.email} ${p.emailDestino || ''}`.trim() : T.balcao)}
    ${p.ip ? linha(T.ip, p.ip) : ''}
  </table>`
  const contrato = p.contrato
    ? `<div style="border:1px solid #e2e8f4;padding:16px;margin:16px 0">${corpoDoContrato(p.contrato.html)}</div>
       <p style="font-size:12px;color:#6a7a9a">${escaparHtml(T.codigo)}: ${p.contrato.sha}</p>`
    : ''
  const autorizacao = p.autorizacao
    ? `<h3 style="margin-top:20px">${escaparHtml(T.aut)}</h3>
       <div style="white-space:pre-wrap;border:1px solid #e2e8f4;padding:16px">${escaparHtml(p.autorizacao.texto)}</div>
       <p style="font-size:12px;color:#6a7a9a">${escaparHtml(T.codigo)}: ${p.autorizacao.sha}</p>`
    : ''
  const corpo = `<p>${escaparHtml(T.intro)}</p>${registro}${contrato}${autorizacao}`
  const r = await enviarEmail(p.cliente.email || '', T.assunto, emailComMarca({ lang, nome: p.cliente.name ? escaparHtml(p.cliente.name) : null, corpoHtml: corpo }))
  return { ok: !!r.ok, ...(r.ok ? {} : { motivo: r.motivo }) }
}

// ─── O que os outros caminhos perguntam ────────────────────────────────────

/**
 * A migração do aceite rodou? Uma leitura de uma linha (GET, não HEAD: a
 * resposta HEAD não traz o corpo do erro, e sem ele não se distingue "a
 * tabela não existe" de outra falha).
 */
export async function aceiteDisponivel(db: any): Promise<boolean> {
  const { error } = await db.from('client_acceptances').select('id').limit(1)
  if (!error) return true
  if (semTabelaDoAceite(error)) return false
  throw new Error(`Aceites: ${error.message}`)
}

/**
 * Quais destes contratos do cliente já têm aceite — por clique, válido para
 * os termos de hoje, ou a assinatura no DocuSign de antes da troca — e qual
 * autorização de avulsos veio junto com cada um. O portal (o botão de
 * cadastrar o débito) e a rota que cria a sessão perguntam AQUI: a tela não
 * oferece o que a rota recusa. `disponivel: false` = a migração não rodou, e
 * vale o fluxo antigo.
 */
export async function contratosAceitos(db: any, clientId: string, planIds: string[]): Promise<{
  disponivel: boolean
  aceitos: Set<string>
  avulsoPorPlano: Map<string, string>
}> {
  const aceitos = new Set<string>()
  const avulsoPorPlano = new Map<string, string>()
  let aceites: LinhaDeAceite[]
  try {
    aceites = await aceitesDoCliente(db, clientId)
  } catch (e) {
    if (e instanceof FaltaMigracaoDoAceite) return { disponivel: false, aceitos, avulsoPorPlano }
    throw e
  }
  if (!planIds.length) return { disponivel: true, aceitos, avulsoPorPlano }
  const { data: planos, error } = await db.from('payment_plans').select('*').in('id', planIds).eq('client_id', clientId)
  if (error) throw new Error(`Contratos: ${error.message}`)
  const marcas = await marcasDaTrilha(db, planIds)
  for (const p of planos || []) {
    const itens = await itensDoContrato(db, p.id)
    const e = estadoDoAceite(p, itens, aceites.filter(a => a.plan_id === p.id), marcas)
    if (e.aceite || e.legado) aceitos.add(p.id)
    const aut = autorizacaoDoContrato(aceites, p.id)
    if (aut) avulsoPorPlano.set(p.id, aut.id)
  }
  return { disponivel: true, aceitos, avulsoPorPlano }
}
