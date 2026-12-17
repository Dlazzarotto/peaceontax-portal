// lib/w9-servidor.ts — o W-9 do prestador, do lado do servidor.
//
// As regras moram em lib/w9.ts (puro, com teste), a prova em lib/w9-prova.ts
// e a cifra em lib/w9-cripto.ts. Aqui fica só o que fala com o banco:
//   * criar o link (a equipe ou o cliente pede o W-9 de um prestador);
//   * RESOLVER o link (`linkDoW9`: a conferência de QUEM CHAMA da rota
//     pública /api/w9/link — ali não há sessão, quem identifica é o link);
//   * gravar o W-9 (do link ou do papel), sempre com o número CIFRADO;
//   * ler o que vale de cada prestador (o 1099 e a tela);
//   * mostrar o número inteiro, com a trilha ANTES (`revelarTin`);
//   * anular um W-9 errado, com motivo.
//
// Antes da migração (sql/w9-prestador-v1.sql) as tabelas não existem: quem
// lê recebe `null` (o 1099 sai como antes, sem a coluna), quem grava recebe
// `FaltaMigracaoDoW9`. Leitura que falha por outro motivo LANÇA: "sem W-9"
// dito por uma leitura que falhou mandaria pedir de novo o que já está lá.

import {
  chaveDoPrestadorW9, situacaoDoLinkW9, w9sAtuaisPorChave, MOTIVO_RECEBIDO, MOTIVO_SUBSTITUIDO,
  VERSAO_DO_TEXTO_W9, finalDoTin, tinFormatado, type DadosDoW9, type SituacaoDoLinkW9, type TipoDeTin,
} from '@/lib/w9'
import { gerarToken, tokenBemFormado, shaDoToken, expiraEmW9, shaDoTextoW9, shaDoDocumentoW9 } from '@/lib/w9-prova'
import { cifrarTin, decifrarTin } from '@/lib/w9-cripto'
import { todasAsLinhas } from '@/lib/paginar'

export const MIGRACAO_W9 = 'Falta rodar sql/w9-prestador-v1.sql no Supabase: o W-9 ainda não está disponível.'

export class FaltaMigracaoDoW9 extends Error {
  constructor() { super(MIGRACAO_W9) }
}

/** O W-9 deste link já chegou (o índice único de payee_w9.link_id recusou o segundo). */
export class W9JaRecebido extends Error {
  constructor() { super('Este link já trouxe um W-9.') }
}

/**
 * A recusa é "a tabela do W-9 não existe"? Só as tabelas DESTE módulo: um
 * 42P01 de outra tabela é outro defeito e não pode virar "falta a migração".
 */
export function semTabelaDoW9(e: any): boolean {
  const code = String(e?.code || ''), m = String(e?.message || '')
  if (!/payee_w9/.test(m)) return false
  return code === '42P01' || code === 'PGRST205' || /does not exist|could not find the table/i.test(m)
}

const falhou = (e: any, oQue: string) => (semTabelaDoW9(e) ? new FaltaMigracaoDoW9() : new Error(`${oQue}: ${e?.message || e}`))

/** O que se lê do W-9 para a tela e o 1099: tudo, MENOS o número cifrado. */
export const COLUNAS_DO_W9 = 'id, criado_em, client_id, chave_prestador, prestador, origem, link_id, staff_id, nome, nome_empresa, '
  + 'classificacao, llc_tipo, outra_classificacao, socios_estrangeiros, codigo_isencao, codigo_fatca, endereco, '
  + 'cidade_estado_cep, numeros_conta, tin_tipo, tin_final, retencao_backup, assinatura, assinado_em, data_do_papel, '
  + 'papel_assinado, ip, texto_versao, anulado_em, anulado_por, motivo_anulacao'
const COLUNAS_DO_LINK = 'id, criado_em, client_id, chave_prestador, prestador, email, expira_em, criado_por, encerrado_em, motivo_encerramento'

/**
 * A migração rodou? Uma leitura de uma linha (GET: a resposta HEAD não traz o
 * corpo do erro, e sem ele não se distingue "a tabela não existe" de outra
 * falha).
 */
export async function w9Disponivel(db: any): Promise<boolean> {
  const { error } = await db.from('payee_w9').select('id').limit(1)
  if (!error) return true
  if (semTabelaDoW9(error)) return false
  throw new Error(`W-9: ${error.message}`)
}

/**
 * O W-9 que vale e o link aberto de cada prestador do cliente — o que o 1099
 * mostra. `null` = a migração ainda não rodou. Lê em páginas (o PostgREST
 * corta em mil) e sem o número cifrado.
 */
export async function situacaoDosW9(db: any, clientId: string): Promise<{
  atuais: Map<string, any>
  links: Map<string, any>
} | null> {
  const { data: registros, error } = await todasAsLinhas(() => db.from('payee_w9').select(COLUNAS_DO_W9).eq('client_id', clientId))
  if (error) {
    if (semTabelaDoW9(error)) return null
    throw new Error(`W-9 do cliente: ${error.message}`)
  }
  const { data: abertos, error: eLinks } = await todasAsLinhas(() => db.from('payee_w9_links').select(COLUNAS_DO_LINK)
    .eq('client_id', clientId).is('encerrado_em', null))
  if (eLinks) {
    if (semTabelaDoW9(eLinks)) return null
    throw new Error(`Links do W-9: ${eLinks.message}`)
  }
  const links = new Map<string, any>()
  for (const l of abertos as any[]) links.set(String(l.chave_prestador), l)
  return { atuais: w9sAtuaisPorChave(registros as any[]), links }
}

/** Tudo de UM prestador do cliente: os W-9 (o mais novo primeiro) e os links. */
export async function historicoDoPrestador(db: any, clientId: string, prestador: string): Promise<{
  chave: string
  registros: any[]
  links: any[]
} | null> {
  const chave = chaveDoPrestadorW9(prestador)
  const { data: registros, error } = await db.from('payee_w9').select(COLUNAS_DO_W9)
    .eq('client_id', clientId).eq('chave_prestador', chave).order('criado_em', { ascending: false }).limit(200)
  if (error) {
    if (semTabelaDoW9(error)) return null
    throw new Error(`W-9 do prestador: ${error.message}`)
  }
  const { data: links, error: eLinks } = await db.from('payee_w9_links').select(COLUNAS_DO_LINK)
    .eq('client_id', clientId).eq('chave_prestador', chave).order('criado_em', { ascending: false }).limit(50)
  if (eLinks) {
    if (semTabelaDoW9(eLinks)) return null
    throw new Error(`Links do W-9: ${eLinks.message}`)
  }
  return { chave, registros: registros || [], links: links || [] }
}

/**
 * O link novo de UM prestador do cliente. Encerra ANTES o aberto dele — o
 * banco só admite um aberto por prestador (índice único parcial), então dois
 * pedidos ao mesmo tempo não deixam dois links valendo: o segundo recebe
 * 23505. Grava a impressão digital, nunca o token; devolve o token, que só
 * existe aqui e no e-mail (ou na tela de quem pediu, para copiar). Falhou →
 * LANÇA: sem o link gravado, o e-mail levaria uma chave que não abre nada.
 */
export async function criarLinkDoW9(db: any, p: {
  clientId: string
  prestador: string
  email: string | null
  por: string | null
  agora?: Date
}): Promise<{ token: string; id: string; expiraEm: string }> {
  const agora = p.agora || new Date()
  const chave = chaveDoPrestadorW9(p.prestador)
  const prestador = String(p.prestador || '').replace(/\s+/g, ' ').trim()
  if (!chave || !prestador) throw new Error('Prestador sem nome: o W-9 é pedido pelo nome que está no livro.')
  const { error: eFecha } = await db.from('payee_w9_links')
    .update({ encerrado_em: agora.toISOString(), motivo_encerramento: MOTIVO_SUBSTITUIDO })
    .eq('client_id', p.clientId).eq('chave_prestador', chave).is('encerrado_em', null)
  if (eFecha) throw falhou(eFecha, 'O link anterior não foi encerrado')
  const token = gerarToken()
  const expira = expiraEmW9(agora)
  const { data, error } = await db.from('payee_w9_links').insert({
    client_id: p.clientId, chave_prestador: chave, prestador, email: p.email,
    token_sha256: shaDoToken(token), expira_em: expira, criado_por: p.por,
  }).select('id').single()
  if (error) {
    if (String(error.code) === '23505') throw new Error('Outro pedido deste W-9 acabou de acontecer. Atualize a tela antes de pedir de novo.')
    throw falhou(error, 'O link não foi criado')
  }
  return { token, id: data.id, expiraEm: expira }
}

/** Encerra o link aberto do prestador (a equipe desistiu do pedido, ou o mandou ao endereço errado). */
export async function encerrarLinkDoW9(db: any, p: { clientId: string; prestador: string; motivo: string; agora?: Date }): Promise<number> {
  const chave = chaveDoPrestadorW9(p.prestador)
  const { data, error } = await db.from('payee_w9_links')
    .update({ encerrado_em: (p.agora || new Date()).toISOString(), motivo_encerramento: p.motivo })
    .eq('client_id', p.clientId).eq('chave_prestador', chave).is('encerrado_em', null).select('id')
  if (error) throw falhou(error, 'O link não foi encerrado')
  return (data || []).length
}

export type LinkDoW9Resolvido =
  | { situacao: Exclude<SituacaoDoLinkW9, 'valido'>; cliente: any | null }
  | { situacao: 'valido'; link: { id: string; client_id: string; chave_prestador: string; prestador: string; email: string | null; expira_em: string }; cliente: any }

/**
 * QUEM CHAMA a rota pública: o token do link, nesta ordem —
 *   1. a FORMA, antes de ir ao banco (lixo não vira consulta);
 *   2. a busca pela IMPRESSÃO DIGITAL (o banco não tem o token);
 *   3. o cliente do link tem de existir;
 *   4. a situação: já trouxe um W-9, encerrado ou vencido.
 * Leitura que falha LANÇA: "link inexistente" mandaria o prestador pedir
 * outro sem motivo.
 */
export async function linkDoW9(db: any, token: unknown, agora: Date = new Date()): Promise<LinkDoW9Resolvido> {
  if (!tokenBemFormado(token)) return { situacao: 'inexistente', cliente: null }
  const { data: link, error } = await db.from('payee_w9_links').select(COLUNAS_DO_LINK)
    .eq('token_sha256', shaDoToken(token)).maybeSingle()
  if (error) throw falhou(error, 'Link do W-9')
  if (!link) return { situacao: 'inexistente', cliente: null }
  const { data: cliente, error: eCli } = await db.from('clients').select('id, name, business_name').eq('id', link.client_id).maybeSingle()
  if (eCli) throw new Error(`Cliente do link do W-9: ${eCli.message}`)
  if (!cliente) return { situacao: 'inexistente', cliente: null }
  const { data: jaTem, error: eJa } = await db.from('payee_w9').select('id').eq('link_id', link.id).limit(1)
  if (eJa) throw falhou(eJa, 'W-9 do link')
  const situacao = situacaoDoLinkW9(link, agora, (jaTem || []).length > 0)
  if (situacao !== 'valido') return { situacao, cliente }
  return { situacao, link, cliente }
}

/**
 * Grava o W-9: o número vai CIFRADO (sem a chave na Vercel, `cifrarTin`
 * recusa — nunca em claro "por enquanto"), com os 4 últimos dígitos, a
 * versão e o sha256 do texto e o sha256 do documento. Pelo link, o link se
 * encerra DEPOIS ("w9 recebido"); se o encerramento falhar, o índice único
 * de `link_id` já impede o segundo W-9 pelo mesmo link.
 */
export async function gravarW9(db: any, p: {
  clientId: string
  prestador: string
  origem: 'link' | 'equipe'
  linkId?: string | null
  staffId?: string | null
  dados: DadosDoW9
  assinatura?: string | null
  dataDoPapel?: string | null
  papelAssinado?: boolean | null
  ip?: string | null
  navegador?: string | null
  agora?: Date
}): Promise<{ id: string; documentoSha: string }> {
  const agora = p.agora || new Date()
  const d = p.dados
  const cifra = cifrarTin(d.tin, p.clientId)
  const vazio = (s: string) => (s ? s : null)
  const linha: Record<string, any> = {
    client_id: p.clientId,
    chave_prestador: chaveDoPrestadorW9(p.prestador),
    prestador: String(p.prestador || '').replace(/\s+/g, ' ').trim(),
    origem: p.origem,
    link_id: p.origem === 'link' ? p.linkId : null,
    staff_id: p.origem === 'equipe' ? p.staffId : null,
    nome: d.nome,
    nome_empresa: vazio(d.nomeEmpresa),
    classificacao: d.classificacao,
    llc_tipo: d.llcTipo,
    outra_classificacao: vazio(d.outraClassificacao),
    socios_estrangeiros: d.sociosEstrangeiros,
    codigo_isencao: vazio(d.codigoIsencao),
    codigo_fatca: vazio(d.codigoFatca),
    endereco: d.endereco,
    cidade_estado_cep: d.cidadeEstadoCep,
    numeros_conta: vazio(d.numerosConta),
    tin_tipo: d.tinTipo,
    tin_cifrado: cifra.cifrado,
    tin_chave_versao: cifra.versao,
    tin_final: finalDoTin(d.tin),
    retencao_backup: d.retencaoBackup,
    assinatura: p.origem === 'link' ? p.assinatura : null,
    assinado_em: p.origem === 'link' ? agora.toISOString() : null,
    data_do_papel: p.origem === 'equipe' ? p.dataDoPapel : null,
    papel_assinado: p.origem === 'equipe' ? (p.papelAssinado === true ? true : p.papelAssinado === false ? false : null) : null,
    ip: p.ip || null,
    navegador: p.navegador ? String(p.navegador).slice(0, 400) : null,
    texto_versao: VERSAO_DO_TEXTO_W9,
    texto_sha256: shaDoTextoW9(),
  }
  linha.documento_sha256 = shaDoDocumentoW9(linha)
  const { data, error } = await db.from('payee_w9').insert(linha).select('id').single()
  if (error) {
    if (String(error.code) === '23505') throw new W9JaRecebido()
    throw falhou(error, 'O W-9 não foi gravado')
  }
  if (p.origem === 'link' && p.linkId) {
    const { error: eFecha } = await db.from('payee_w9_links')
      .update({ encerrado_em: agora.toISOString(), motivo_encerramento: MOTIVO_RECEBIDO })
      .eq('id', p.linkId).is('encerrado_em', null)
    // O W-9 está gravado; o índice único de link_id segura o segundo envio.
    if (eFecha) console.error('W-9: o link não foi encerrado depois do recebimento', p.linkId, eFecha.message)
  }
  return { id: data.id, documentoSha: linha.documento_sha256 }
}

/** De qual cliente é este W-9 — a rota confere o acesso ANTES de qualquer outra coisa. */
export async function clienteDoW9(db: any, id: string): Promise<string | null> {
  const { data, error } = await db.from('payee_w9').select('client_id').eq('id', id).maybeSingle()
  if (error) throw falhou(error, 'W-9')
  return data?.client_id || null
}

/**
 * O número inteiro. A TRILHA vem antes (quem, quando, por que, e se foi para
 * a tela ou para o impresso): se ela não grava, o número não sai.
 */
export async function revelarTin(db: any, p: {
  id: string
  staffId: string
  motivo: string
  acao: 'revelar' | 'imprimir'
}): Promise<{ tin: string; tipo: TipoDeTin; linha: any }> {
  const { data: linha, error } = await db.from('payee_w9').select('*').eq('id', p.id).maybeSingle()
  if (error) throw falhou(error, 'W-9')
  if (!linha) throw new Error('W-9 não encontrado.')
  const { error: eTrilha } = await db.from('payee_w9_views').insert({
    w9_id: linha.id, client_id: linha.client_id, staff_id: p.staffId, acao: p.acao, motivo: String(p.motivo || '').trim(),
  })
  if (eTrilha) throw falhou(eTrilha, 'A trilha não foi gravada, e o número não foi mostrado')
  const tin = decifrarTin(linha.tin_cifrado, linha.tin_chave_versao, linha.client_id)
  return { tin: tinFormatado(linha.tin_tipo, tin), tipo: linha.tin_tipo, linha }
}

/** O W-9 inteiro para o impresso SEM o número (o número só sai por `revelarTin`). */
export async function w9ParaImprimir(db: any, id: string): Promise<any | null> {
  const { data, error } = await db.from('payee_w9').select('*').eq('id', id).maybeSingle()
  if (error) throw falhou(error, 'W-9')
  return data || null
}

/** Anula um W-9 errado (o prestador errado, o papel de outro), com motivo. Nunca apaga. */
export async function anularW9(db: any, p: { id: string; por: string; motivo: string; agora?: Date }): Promise<void> {
  const { data, error } = await db.from('payee_w9')
    .update({ anulado_em: (p.agora || new Date()).toISOString(), anulado_por: p.por, motivo_anulacao: String(p.motivo || '').trim() })
    .eq('id', p.id).is('anulado_em', null).select('id')
  if (error) throw falhou(error, 'O W-9 não foi anulado')
  if (!(data || []).length) throw new Error('Este W-9 já estava anulado.')
}
