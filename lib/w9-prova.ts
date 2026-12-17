// lib/w9-prova.ts — o que PROVA o W-9: o sha256 do texto que a pessoa
// assinou, a forma canônica do W-9 gravado (e o sha256 dela) e o token do
// link pessoal.
//
// Usa o node (crypto) e por isso fica fora de lib/w9.ts, que vai ao
// navegador. Puro de banco: a rota pública, a rota da equipe, o impresso e
// os testes conferem pelas MESMAS funções.
//
// O sha256 do DOCUMENTO cobre o número CIFRADO, nunca o número em claro: o
// SSN tem só 9 dígitos, e um sha256 que dependesse dele com o resto da linha
// à vista se desfaria por força bruta em minutos. A integridade do número é
// a do AES-GCM (lib/w9-cripto.ts); a do resto, este sha256 — o impresso
// recalcula e diz se confere.

import { createHash } from 'node:crypto'
import { textoAssinadoDoW9, VALIDADE_DO_LINK_W9_DIAS } from './w9.ts'
import { gerarToken, tokenBemFormado, shaDoToken } from './aceite-por-link.ts'

// O token é o MESMO do aceite pelo link: 32 bytes do sorteio do sistema, em
// base64url; o banco guarda só a impressão digital.
export { gerarToken, tokenBemFormado, shaDoToken }

const DIA_MS = 24 * 60 * 60 * 1000

export function sha256(s: string): string {
  return createHash('sha256').update(String(s), 'utf8').digest('hex')
}

/** O sha256 do texto que se assina agora (a página devolve o que MOSTROU). */
export function shaDoTextoW9(): string {
  return sha256(textoAssinadoDoW9())
}

export function expiraEmW9(agora: Date): string {
  return new Date(agora.getTime() + VALIDADE_DO_LINK_W9_DIAS * DIA_MS).toISOString()
}

/**
 * Os campos que o sha256 do documento cobre, nesta ordem. Mudar a lista é
 * mudar o documento: o W-9 já gravado passaria a "não confere". Por isso a
 * lista é fixa e o teste a prende.
 */
export const CAMPOS_DO_DOCUMENTO_W9 = [
  'client_id', 'chave_prestador', 'prestador', 'origem', 'link_id', 'staff_id',
  'nome', 'nome_empresa', 'classificacao', 'llc_tipo', 'outra_classificacao', 'socios_estrangeiros',
  'codigo_isencao', 'codigo_fatca', 'endereco', 'cidade_estado_cep', 'numeros_conta',
  'tin_tipo', 'tin_cifrado', 'tin_chave_versao', 'tin_final', 'retencao_backup',
  'assinatura', 'assinado_em', 'data_do_papel', 'papel_assinado', 'ip', 'navegador',
  'texto_versao', 'texto_sha256',
] as const

const BOOLEANOS = new Set(['socios_estrangeiros', 'retencao_backup'])
const INSTANTES = new Set(['assinado_em'])

/**
 * A forma canônica: cada campo normalizado como o banco o devolve, para o
 * sha256 de agora e o de daqui a dez anos darem o mesmo. Texto vazio e nulo
 * são o mesmo; o instante vira ISO em UTC (o banco devolve "+00:00", o
 * código grava "Z"); o booleano, só true conta; o número, número.
 */
export function canonicoDoW9(linha: Record<string, any>): string {
  const pares = CAMPOS_DO_DOCUMENTO_W9.map(c => {
    const v = linha?.[c]
    if (BOOLEANOS.has(c)) return [c, v === true]
    if (c === 'papel_assinado') return [c, v === true ? true : v === false ? false : null]
    if (c === 'tin_chave_versao') return [c, Number(v) || 0]
    if (INSTANTES.has(c)) {
      const t = Date.parse(String(v ?? ''))
      return [c, Number.isFinite(t) ? new Date(t).toISOString() : '']
    }
    return [c, v === null || v === undefined ? '' : String(v)]
  })
  return JSON.stringify(pares)
}

export function shaDoDocumentoW9(linha: Record<string, any>): string {
  return sha256(canonicoDoW9(linha))
}
