// lib/w9-servidor.ts — o W-9 do prestador, do lado do servidor.
//
// As regras moram em lib/w9.ts (puro, com teste), a prova em lib/w9-prova.ts
// e a cifra em lib/w9-cripto.ts. Aqui fica só o que fala com o banco:
//   * gravar o W-9 que o pagador preencheu (a equipe, ou o cliente empresa
//     pelo portal), sempre com o número CIFRADO;
//   * ler o que vale de cada prestador (o 1099 e a tela);
//   * mostrar o número inteiro, com a trilha ANTES (`revelarTin`): à equipe
//     (sócio e gerente, com o motivo) e ao DONO da empresa, que imprime o
//     W-9 dele completo;
//   * anular um W-9 errado, com motivo.
//
// Antes da migração (sql/w9-prestador-v1.sql) as tabelas não existem: quem
// lê recebe `null` (o 1099 sai como antes, sem a coluna), quem grava recebe
// `FaltaMigracaoDoW9`. Salvar pede também a sql/w9-prestador-v2.sql (a origem
// 'cliente', o `user_id` e o W-9 que ainda não voltou assinado): sem ela,
// `FaltaMigracaoDoW9Portal`. A impressão completa do dono pede a
// sql/w9-prestador-v3.sql (a trilha com o login dele): sem ela,
// `FaltaMigracaoDoW9Trilha` — e a equipe segue vendo o número como antes.
// Leitura que falha por outro motivo LANÇA: "sem W-9" dito por uma leitura
// que falhou mandaria preencher de novo o que já está lá.

import {
  chaveDoPrestadorW9, w9sAtuaisPorChave, VERSAO_DO_TEXTO_W9, MIGRACAO_DO_W9, MIGRACAO_DO_W9_PORTAL,
  MIGRACAO_DO_W9_TRILHA, finalDoTin, tinFormatado, linhaDaTrilhaW9,
  type DadosDoW9, type TipoDeTin, type AutorDaTrilhaW9,
} from '@/lib/w9'
import { shaDoTextoW9, shaDoDocumentoW9 } from '@/lib/w9-prova'
import { cifrarTin, decifrarTin, problemaDaChaveDoW9 } from '@/lib/w9-cripto'
import { colunaAusente } from '@/lib/caixa-firma'
import { todasAsLinhas } from '@/lib/paginar'

export const MIGRACAO_W9 = `Falta rodar ${MIGRACAO_DO_W9} no Supabase: o W-9 ainda não está disponível.`
export const MIGRACAO_W9_PORTAL = `Falta rodar ${MIGRACAO_DO_W9_PORTAL} no Supabase: dá para preencher e imprimir o W-9, mas ainda não para salvar.`
export const MIGRACAO_W9_TRILHA = `Falta rodar ${MIGRACAO_DO_W9_TRILHA} no Supabase: o dono da empresa ainda não imprime o W-9 guardado com o número inteiro (a cópia dele sai mascarada).`

export class FaltaMigracaoDoW9 extends Error {
  constructor() { super(MIGRACAO_W9) }
}
export class FaltaMigracaoDoW9Portal extends Error {
  constructor() { super(MIGRACAO_W9_PORTAL) }
}
export class FaltaMigracaoDoW9Trilha extends Error {
  constructor() { super(MIGRACAO_W9_TRILHA) }
}

/**
 * A recusa é "a tabela do W-9 não existe"? Só as tabelas DESTE módulo: um
 * 42P01 de outra tabela é outro defeito e não pode virar "falta a migração".
 * E COLUNA que falta não é tabela que falta: o PostgREST escreve a coluna
 * com a tabela na frente ("column payee_w9.user_id does not exist"), e o
 * "does not exist" fazia a v2 que não rodou passar por v1 que não rodou —
 * a equipe leria o arquivo errado. Coluna é `semMigracaoDoPortal` (v2) ou a
 * trilha (v3).
 */
export function semTabelaDoW9(e: any): boolean {
  const code = String(e?.code || ''), m = String(e?.message || '')
  if (!/payee_w9/.test(m)) return false
  if (code === '42703' || code === 'PGRST204' || /\bcolumn\b/i.test(m)) return false
  return code === '42P01' || code === 'PGRST205' || /does not exist|could not find the table/i.test(m)
}

/**
 * A recusa é "a v2 ainda não rodou"? A coluna `user_id` que o PostgREST não
 * conhece, ou um dos dois CHECKs que a v2 troca (a origem 'cliente' e o W-9
 * sem a data do papel). Outro 23514 — o tamanho do código, a classificação —
 * é defeito do pedido e não pode virar "falta a migração".
 */
export function semMigracaoDoPortal(e: any): boolean {
  // A trilha (payee_w9_views) também ganha um `user_id`, na v3: a coluna que
  // falta LÁ é a v3, não a v2.
  if (/payee_w9_views/.test(String(e?.message || ''))) return false
  if (colunaAusente(e) === 'user_id') return true
  return String(e?.code || '') === '23514' && /payee_w9_(origem|quem)_ck/.test(String(e?.message || ''))
}

const falhou = (e: any, oQue: string) => (semTabelaDoW9(e) ? new FaltaMigracaoDoW9()
  : semMigracaoDoPortal(e) ? new FaltaMigracaoDoW9Portal() : new Error(`${oQue}: ${e?.message || e}`))

/**
 * O que se lê do W-9 para a tela e o 1099: tudo, MENOS o número cifrado. Sem
 * `user_id` de propósito: antes da v2 a coluna não existe, e a leitura do
 * 1099 falharia inteira por causa dela (a origem 'cliente' já diz que foi o
 * portal).
 */
export const COLUNAS_DO_W9 = 'id, criado_em, client_id, chave_prestador, prestador, origem, link_id, staff_id, nome, nome_empresa, '
  + 'classificacao, llc_tipo, outra_classificacao, socios_estrangeiros, codigo_isencao, codigo_fatca, endereco, '
  + 'cidade_estado_cep, numeros_conta, tin_tipo, tin_final, retencao_backup, assinatura, assinado_em, data_do_papel, '
  + 'papel_assinado, ip, texto_versao, anulado_em, anulado_por, motivo_anulacao'

/**
 * Dá para SALVAR? As duas migrações rodaram: a tabela existe (v1) e tem a
 * coluna `user_id` (v2). Uma leitura de uma linha (GET: a resposta HEAD não
 * traz o corpo do erro, e sem ele não se distingue "falta a coluna" de outra
 * falha). Outra falha LANÇA.
 */
export async function salvarW9Disponivel(db: any): Promise<{ ok: true } | { ok: false; motivo: string }> {
  const { error } = await db.from('payee_w9').select('id, user_id').limit(1)
  if (!error) return { ok: true }
  if (semTabelaDoW9(error)) return { ok: false, motivo: MIGRACAO_W9 }
  if (colunaAusente(error) === 'user_id') return { ok: false, motivo: MIGRACAO_W9_PORTAL }
  throw new Error(`W-9: ${error.message}`)
}

/**
 * O DONO já imprime o W-9 dele completo? A v3 rodou: a trilha tem as colunas
 * de quem imprimiu pelo portal. Mesma forma de `salvarW9Disponivel` — uma
 * leitura de uma linha (o HEAD não traz o corpo do erro); aqui a tabela
 * consultada é conhecida, então QUALQUER coluna que falte é a v3, seja qual
 * for a frase do erro. Outra falha LANÇA.
 */
export async function impressaoDoDonoDisponivel(db: any): Promise<{ ok: true } | { ok: false; motivo: string }> {
  const { error } = await db.from('payee_w9_views').select('id, origem, user_id, ip, navegador').limit(1)
  if (!error) return { ok: true }
  if (semTabelaDoW9(error)) return { ok: false, motivo: MIGRACAO_W9 }
  if (colunaAusente(error)) return { ok: false, motivo: MIGRACAO_W9_TRILHA }
  throw new Error(`W-9: ${error.message}`)
}

/**
 * Por que o dono ainda não imprime o W-9 dele completo (null = imprime): a
 * chave (o número se decifra) e a v3 (a trilha com o login dele). A MESMA
 * conta no botão (o GET da tela) e na trava (o POST do impresso), que
 * recusa ANTES de pedir a senha — a tela não oferece o que a rota recusaria.
 */
export async function porQueNaoImprimeInteiro(db: any): Promise<string | null> {
  const problema = problemaDaChaveDoW9()
  if (problema) return problema
  const s = await impressaoDoDonoDisponivel(db)
  return s.ok === false ? s.motivo : null
}

/**
 * O W-9 que vale de cada prestador do cliente — o que o 1099 mostra. `null` =
 * a migração ainda não rodou. Lê em páginas (o PostgREST corta em mil) e sem
 * o número cifrado.
 */
export async function situacaoDosW9(db: any, clientId: string): Promise<{ atuais: Map<string, any> } | null> {
  const { data: registros, error } = await todasAsLinhas(() => db.from('payee_w9').select(COLUNAS_DO_W9).eq('client_id', clientId))
  if (error) {
    if (semTabelaDoW9(error)) return null
    throw new Error(`W-9 do cliente: ${error.message}`)
  }
  return { atuais: w9sAtuaisPorChave(registros as any[]) }
}

/** Tudo de UM prestador do cliente: os W-9, o mais novo primeiro. `null` = a migração ainda não rodou. */
export async function historicoDoPrestador(db: any, clientId: string, prestador: string): Promise<{
  chave: string
  registros: any[]
} | null> {
  const chave = chaveDoPrestadorW9(prestador)
  const { data: registros, error } = await db.from('payee_w9').select(COLUNAS_DO_W9)
    .eq('client_id', clientId).eq('chave_prestador', chave).order('criado_em', { ascending: false }).limit(200)
  if (error) {
    if (semTabelaDoW9(error)) return null
    throw new Error(`W-9 do prestador: ${error.message}`)
  }
  return { chave, registros: registros || [] }
}

/**
 * Grava o W-9 que o pagador preencheu: o número vai CIFRADO (sem a chave na
 * Vercel, `cifrarTin` recusa — nunca em claro "por enquanto"), com os 4
 * últimos dígitos, a versão e o sha256 do texto do formulário e o sha256 do
 * documento. QUEM salvou vem da sessão, nunca do corpo: a equipe (`staff_id`)
 * ou o cliente pelo portal (`user_id`). A data do papel só existe se o papel
 * voltou assinado (a validação garante).
 */
export async function gravarW9(db: any, p: {
  clientId: string
  prestador: string
  origem: 'equipe' | 'cliente'
  staffId?: string | null
  userId?: string | null
  dados: DadosDoW9
  papelAssinado: boolean
  dataDoPapel: string | null
  ip?: string | null
  navegador?: string | null
}): Promise<{ id: string; documentoSha: string }> {
  const d = p.dados
  const cifra = cifrarTin(d.tin, p.clientId)
  const vazio = (s: string) => (s ? s : null)
  const linha: Record<string, any> = {
    client_id: p.clientId,
    chave_prestador: chaveDoPrestadorW9(p.prestador),
    prestador: String(p.prestador || '').replace(/\s+/g, ' ').trim(),
    origem: p.origem,
    link_id: null,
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
    assinatura: null,
    assinado_em: null,
    data_do_papel: p.papelAssinado ? p.dataDoPapel : null,
    papel_assinado: p.papelAssinado === true,
    ip: p.ip || null,
    navegador: p.navegador ? String(p.navegador).slice(0, 400) : null,
    texto_versao: VERSAO_DO_TEXTO_W9,
    texto_sha256: shaDoTextoW9(),
  }
  // `user_id` só na linha do portal: antes da v2 a coluna não existe, e o
  // PostgREST recusa a gravação inteira por uma coluna que ele não conhece.
  if (p.origem === 'cliente') linha.user_id = p.userId
  linha.documento_sha256 = shaDoDocumentoW9(linha)
  const { data, error } = await db.from('payee_w9').insert(linha).select('id').single()
  if (error) throw falhou(error, 'O W-9 não foi gravado')
  return { id: data.id, documentoSha: linha.documento_sha256 }
}

/** De qual cliente é este W-9 — a rota confere o acesso ANTES de qualquer outra coisa. */
export async function clienteDoW9(db: any, id: string): Promise<string | null> {
  const { data, error } = await db.from('payee_w9').select('client_id').eq('id', id).maybeSingle()
  if (error) throw falhou(error, 'W-9')
  return data?.client_id || null
}

/**
 * O número inteiro. A TRILHA vem antes (quem, quando, e se foi para a tela
 * ou para o impresso; da equipe, o motivo; do dono, o login, o IP e o
 * navegador): se ela não grava, o número não sai. A linha da trilha é UMA
 * montagem (`linhaDaTrilhaW9`, pura).
 */
export async function revelarTin(db: any, p: {
  id: string
  acao: 'revelar' | 'imprimir'
  autor: AutorDaTrilhaW9
}): Promise<{ tin: string; tipo: TipoDeTin; linha: any }> {
  const { data: linha, error } = await db.from('payee_w9').select('*').eq('id', p.id).maybeSingle()
  if (error) throw falhou(error, 'W-9')
  if (!linha) throw new Error('W-9 não encontrado.')
  const { error: eTrilha } = await db.from('payee_w9_views')
    .insert(linhaDaTrilhaW9({ w9Id: linha.id, clientId: linha.client_id, acao: p.acao, autor: p.autor }))
  if (eTrilha) {
    // A linha do dono leva as colunas da v3: qualquer uma que o banco não
    // conheça é a v3 que não rodou (a da equipe não as leva).
    if (p.autor.origem === 'cliente' && colunaAusente(eTrilha)) throw new FaltaMigracaoDoW9Trilha()
    throw falhou(eTrilha, 'A trilha não foi gravada, e o número não foi mostrado')
  }
  const tin = decifrarTin(linha.tin_cifrado, linha.tin_chave_versao, linha.client_id)
  return { tin: tinFormatado(linha.tin_tipo, tin), tipo: linha.tin_tipo, linha }
}

/** O W-9 inteiro para o impresso SEM o número (o número só sai por `revelarTin`). */
export async function w9ParaImprimir(db: any, id: string): Promise<any | null> {
  const { data, error } = await db.from('payee_w9').select('*').eq('id', id).maybeSingle()
  if (error) throw falhou(error, 'W-9')
  return data || null
}

/** Anula um W-9 errado (o prestador errado, o número errado), com motivo. Nunca apaga. */
export async function anularW9(db: any, p: { id: string; por: string; motivo: string; agora?: Date }): Promise<void> {
  const { data, error } = await db.from('payee_w9')
    .update({ anulado_em: (p.agora || new Date()).toISOString(), anulado_por: p.por, motivo_anulacao: String(p.motivo || '').trim() })
    .eq('id', p.id).is('anulado_em', null).select('id')
  if (error) throw falhou(error, 'O W-9 não foi anulado')
  if (!(data || []).length) throw new Error('Este W-9 já estava anulado.')
}
