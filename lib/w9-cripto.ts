// lib/w9-cripto.ts — o número do W-9 (SSN, ITIN ou EIN) CIFRADO.
//
// O número fiscal do prestador é o dado mais sensível que o sistema guarda:
// com ele e o nome se abre crédito no nome da pessoa. A FTC Safeguards Rule
// (16 CFR 314.4(c)(3)) pede o dado do cliente cifrado também em repouso — o
// disco do Supabase já é cifrado, mas quem lê o banco (o SQL Editor, um
// backup, a service role) leria o número em claro. Aqui ele é cifrado ANTES
// de sair do servidor, e o banco só vê o cifrado e os 4 últimos dígitos.
//
// AES-256-GCM: a chave é de 32 bytes e vive só na Vercel (`W9_CHAVE`, em
// base64; `openssl rand -base64 32`). Cada número tem o seu IV de 12 bytes,
// e o GCM AUTENTICA: cifrado adulterado não se decifra — lança. O dado
// adicional (AAD) amarra o cifrado ao CLIENTE: copiar o cifrado para a linha
// de outro cliente também não se decifra.
//
// TROCA DE CHAVE sem regravar nada: a linha guarda a versão da chave
// (`tin_chave_versao`). `W9_CHAVE` é a versão 1; `W9_CHAVE_V2`, `_V3`… são
// as seguintes, e o número novo vai sempre na MAIOR. A antiga fica na
// Vercel enquanto houver linha com ela.
//
// SEM CHAVE NÃO SE GRAVA: `SemChaveDoW9` recusa o envio, em vez de gravar o
// número em claro "por enquanto". E a chave PERDIDA não tem volta: o resto
// do W-9 continua legível, o número não — guarde-a num cofre.

import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'

export class SemChaveDoW9 extends Error {
  constructor(motivo: string) { super(motivo) }
}

export const CHAVE_AUSENTE = 'A chave de criptografia do W-9 (W9_CHAVE) não está configurada na Vercel: dá para preencher e imprimir o W-9, mas não para salvar. Gere a chave com o comando openssl rand -base64 32 e cadastre em Settings → Environment Variables, com o nome W9_CHAVE.'

type Ambiente = Record<string, string | undefined>

function decodificar(nome: string, valor: string): Buffer {
  const b = Buffer.from(valor.trim(), 'base64')
  if (b.length !== 32) {
    throw new SemChaveDoW9(`${nome} inválida: precisa ser 32 bytes em base64 (gere com o comando openssl rand -base64 32); tem ${b.length}.`)
  }
  return b
}

/** As chaves configuradas, por versão. Chave mal formada LANÇA (nunca cifra com chave errada). */
export function chavesDoW9(env: Ambiente = process.env): Map<number, Buffer> {
  const mapa = new Map<number, Buffer>()
  if (env.W9_CHAVE) mapa.set(1, decodificar('W9_CHAVE', env.W9_CHAVE))
  for (let v = 2; v <= 9; v++) {
    const valor = env[`W9_CHAVE_V${v}`]
    if (valor) mapa.set(v, decodificar(`W9_CHAVE_V${v}`, valor))
  }
  return mapa
}

/** Há chave para gravar? (A tela avisa antes de mandar o link que não poderia ser gravado.) */
export function chaveDoW9Configurada(env: Ambiente = process.env): boolean {
  return problemaDaChaveDoW9(env) === null
}

/**
 * O que há de errado com a chave, dito como é: AUSENTE e MAL FORMADA pedem
 * consertos diferentes (cadastrar × gerar de novo), e "não configurada" para
 * uma chave colada pela metade mandaria procurar no lugar errado.
 */
export function problemaDaChaveDoW9(env: Ambiente = process.env): string | null {
  try { return chavesDoW9(env).size > 0 ? null : CHAVE_AUSENTE } catch (e: any) { return String(e?.message || e) }
}

const aad = (clientId: string) => Buffer.from(`payee_w9|${String(clientId)}`, 'utf8')

/** Cifra o número para o cliente: base64 de IV (12) · tag (16) · cifrado. */
export function cifrarTin(tin: string, clientId: string, env: Ambiente = process.env): { cifrado: string; versao: number } {
  const chaves = chavesDoW9(env)
  if (!chaves.size) throw new SemChaveDoW9(CHAVE_AUSENTE)
  const versao = Math.max(...Array.from(chaves.keys()))
  const iv = randomBytes(12)
  const c = createCipheriv('aes-256-gcm', chaves.get(versao)!, iv)
  c.setAAD(aad(clientId))
  const corpo = Buffer.concat([c.update(String(tin), 'utf8'), c.final()])
  return { cifrado: Buffer.concat([iv, c.getAuthTag(), corpo]).toString('base64'), versao }
}

/** Decifra; chave ausente, cifrado adulterado ou de outro cliente LANÇAM. */
export function decifrarTin(cifrado: string, versao: number, clientId: string, env: Ambiente = process.env): string {
  const chave = chavesDoW9(env).get(Number(versao))
  if (!chave) throw new SemChaveDoW9(`A chave versão ${versao} do W-9 não está configurada: este número não pode ser lido.`)
  const b = Buffer.from(String(cifrado || ''), 'base64')
  if (b.length < 12 + 16 + 1) throw new Error('Número cifrado do W-9 ilegível.')
  const d = createDecipheriv('aes-256-gcm', chave, b.subarray(0, 12))
  d.setAAD(aad(clientId))
  d.setAuthTag(b.subarray(12, 28))
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8')
}
