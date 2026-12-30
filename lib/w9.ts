// lib/w9.ts — o FORM W-9 do PRESTADOR, no modelo do IRS: o dono da empresa
// (ou a equipe) preenche com os dados do prestador, imprime e SALVA. O W-9
// fica guardado para os 1099 dos anos seguintes.
//
// Decisões do sócio (12/2026): "na tabela de 1099, um link para preencher uma
// W-9 que também será gravada para futuros lançamentos" e, depois, "somente
// abra um link para W-9, onde o dono da empresa terá que colocar os dados do
// prestador de serviço no mesmo modelo do IRS; ele poderá imprimir e ao
// salvar fica salvo no sistema". O pedido por link pessoal AO PRESTADOR (com
// a assinatura eletrônica dele) saiu: a coluna W-9 do 1099 abre o formulário.
//
// DE QUEM É. O W-9 é do CLIENTE (quem paga e precisa emitir o 1099) e do
// PRESTADOR, pela MESMA chave que o 1099 usa para juntar o prestador
// (`chaveDoNome` do nome no livro, sem o formulário: o mesmo prestador em NEC
// e MISC tem um W-9 só). Por isso o W-9 de 2026 aparece no 1099 de 2027 sem
// ninguém refazer nada; e, se o nome mudar no livro, a linha do 1099 muda
// junto e o W-9 deixa de casar — o relatório mostra "sem W-9", nunca o W-9
// de outro.
//
// QUEM PREENCHE E QUEM CERTIFICA. Quem digita é o pagador: o cliente empresa
// pelo portal (origem 'cliente') ou a equipe (origem 'equipe'). Quem
// CERTIFICA é o prestador, assinando o papel impresso — o pagador não
// certifica por ele. Por isso o formulário impresso sai com a Parte II
// (`CERTIFICACAO_W9`, nas palavras do formulário oficial) e a linha da
// assinatura em branco, e a gravação diz se o papel já voltou assinado
// (`papelAssinado`, com a data). O IRS aceita formulário SUBSTITUTO
// "substantially similar" ao oficial, com a certificação nas mesmas palavras
// (Instructions for the Requester of Form W-9). Os textos são do Form W-9
// Rev. March 2024; mudou a redação, muda `VERSAO_DO_TEXTO_W9` — o W-9 guarda
// a versão e o sha256 do texto que saiu no formulário.
//
// O NÚMERO (SSN/EIN) nunca fica em claro: lib/w9-cripto.ts cifra, e só os 4
// últimos dígitos ficam legíveis. Aqui só se CONFERE a forma: o IRS não
// publica dígito verificador, então a conferência recusa o que nunca pode
// existir (SSN com área 000 ou 666, grupo 00, série 0000; EIN com prefixo 00)
// e AVISA o que provavelmente está errado (prefixo de EIN que o IRS não usa,
// ITIN fora das faixas, todos os dígitos iguais) — recusar um número novo
// que o IRS passou a emitir seria pior que avisar.
//
// Sem import do node: a tela (portal e equipe) usa este módulo. O sha256
// mora em lib/w9-prova.ts e o desenho do formulário em lib/w9-impresso.ts.

import { chaveDoNome } from './import-clientes.ts'
import { instante } from './dia-da-firma.ts'

export type Idioma = 'pt' | 'es' | 'en'

export function idiomaDoW9(x: unknown): Idioma {
  const s = String(x ?? '').trim().toLowerCase().slice(0, 2)
  return s === 'pt' || s === 'es' ? s : 'en'
}

// ── O formulário ───────────────────────────────────────────────────────────

export const REVISAO_DO_W9 = 'Rev. March 2024'
/** Mudou qualquer texto que sai no formulário (a Parte II e o que vem com ela), muda a versão. */
export const VERSAO_DO_TEXTO_W9 = 'w9-2024-03/2'
export const MIGRACAO_DO_W9 = 'sql/w9-prestador-v1.sql'
/** A que deixa o CLIENTE salvar pelo portal (origem 'cliente', `user_id`). */
export const MIGRACAO_DO_W9_PORTAL = 'sql/w9-prestador-v2.sql'
/** A que deixa o DONO imprimir o W-9 guardado completo: a trilha com o login dele. */
export const MIGRACAO_DO_W9_TRILHA = 'sql/w9-prestador-v3.sql'

/** Linha 3a: as sete caixas. A MESMA lista está no CHECK da migração. */
export const CLASSIFICACOES = ['individual', 'c_corp', 's_corp', 'partnership', 'trust_estate', 'llc', 'outra'] as const
export type Classificacao = typeof CLASSIFICACOES[number]
export const TIPOS_DE_LLC = ['C', 'S', 'P'] as const
export type TipoDeLlc = typeof TIPOS_DE_LLC[number]
export type TipoDeTin = 'ssn' | 'ein'

export const ROTULO_DA_CLASSIFICACAO: Record<Classificacao, string> = {
  individual: 'Individual/sole proprietor',
  c_corp: 'C corporation',
  s_corp: 'S corporation',
  partnership: 'Partnership',
  trust_estate: 'Trust/estate',
  llc: 'LLC',
  outra: 'Other (see instructions)',
}

/**
 * Os textos do formulário, em inglês, como no papel (Form W-9 Rev. March
 * 2024). Onde o oficial manda às instruções da página 3 ("later", "below"),
 * aqui se manda às instruções do IRS — o formulário substituto não as traz.
 */
export const ROTULOS_W9 = {
  revisao: '(Rev. March 2024)',
  departamento: 'Department of the Treasury Internal Revenue Service',
  titulo: 'Request for Taxpayer Identification Number and Certification',
  instrucoes: 'Go to www.irs.gov/FormW9 for instructions and the latest information.',
  entregue: 'Give form to the requester. Do not send to the IRS.',
  substituto: 'Substitute Form W-9, substantially similar to the official IRS Form W-9 (Rev. March 2024), with the certification in the same words.',
  linha1: '1 Name of entity/individual. An entry is required. (For a sole proprietor or disregarded entity, enter the owner’s name on line 1, and enter the business/disregarded entity’s name on line 2.)',
  linha2: '2 Business name/disregarded entity name, if different from above.',
  linha3a: '3a Check the appropriate box for federal tax classification of the entity/individual whose name is entered on line 1. Check only one of the following seven boxes.',
  llc: 'LLC. Enter the tax classification (C = C corporation, S = S corporation, P = Partnership)',
  notaLlc: 'Note: Check the “LLC” box above and, in the entry space, enter the appropriate code (C, S, or P) for the tax classification of the LLC, unless it is a disregarded entity. A disregarded entity should instead check the appropriate box for the tax classification of its owner.',
  outra: 'Other (see instructions)',
  linha3b: '3b If on line 3a you checked “Partnership” or “Trust/estate,” or checked “LLC” and entered “P” as its tax classification, and you are providing this form to a partnership, trust, or estate in which you have an ownership interest, check this box if you have any foreign partners, owners, or beneficiaries. See instructions.',
  linha4: '4 Exemptions (codes apply only to certain entities, not individuals; see instructions):',
  isencao: 'Exempt payee code (if any)',
  fatca: 'Exemption from Foreign Account Tax Compliance Act (FATCA) reporting code (if any)',
  fatcaNota: '(Applies to accounts maintained outside the United States.)',
  linha5: '5 Address (number, street, and apt. or suite no.). See instructions.',
  linha6: '6 City, state, and ZIP code',
  linha7: '7 List account number(s) here (optional)',
  solicitante: 'Requester’s name and address (optional)',
  parte1: 'Part I',
  parte1Titulo: 'Taxpayer Identification Number (TIN)',
  parte1Texto: 'Enter your TIN in the appropriate box. The TIN provided must match the name given on line 1 to avoid backup withholding. For individuals, this is generally your social security number (SSN). However, for a resident alien, sole proprietor, or disregarded entity, see the instructions for Part I. For other entities, it is your employer identification number (EIN). If you do not have a number, see How to get a TIN in the instructions.',
  parte1Nota: 'Note: If the account is in more than one name, see the instructions for line 1. See also What Name and Number To Give the Requester for guidelines on whose number to enter.',
  ssn: 'Social security number',
  ou: 'or',
  ein: 'Employer identification number',
  parte2: 'Part II',
  parte2Titulo: 'Certification',
  assineAqui: 'Sign Here',
  assinatura: 'Signature of U.S. person',
  data: 'Date',
} as const

/** Parte II, nas palavras do formulário oficial (o substituto tem de repetir a certificação). */
export const CERTIFICACAO_W9 = [
  'Under penalties of perjury, I certify that:',
  '1. The number shown on this form is my correct taxpayer identification number (or I am waiting for a number to be issued to me); and',
  '2. I am not subject to backup withholding because (a) I am exempt from backup withholding, or (b) I have not been notified by the Internal Revenue Service (IRS) that I am subject to backup withholding as a result of a failure to report all interest or dividends, or (c) the IRS has notified me that I am no longer subject to backup withholding; and',
  '3. I am a U.S. citizen or other U.S. person (defined below); and',
  '4. The FATCA code(s) entered on this form (if any) indicating that I am exempt from FATCA reporting is correct.',
].join('\n')

export const INSTRUCOES_DA_CERTIFICACAO = 'Certification instructions. You must cross out item 2 above if you have been notified by the IRS that you are currently subject to backup withholding because you have failed to report all interest and dividends on your tax return. For real estate transactions, item 2 does not apply. For mortgage interest paid, acquisition or abandonment of secured property, cancellation of debt, contributions to an individual retirement arrangement (IRA), and, generally, payments other than interest and dividends, you are not required to sign the certification, but you must provide your correct TIN.'

export const DEFINICAO_DE_PESSOA_DOS_EUA = 'Definition of a U.S. person. For federal tax purposes, you are considered a U.S. person if you are: an individual who is a U.S. citizen or U.S. resident alien; a partnership, corporation, company, or association created or organized in the United States or under the laws of the United States; an estate (other than a foreign estate); or a domestic trust (as defined in Regulations section 301.7701-7).'

/** O texto que sai no formulário para o prestador assinar: é dele que se tira o sha256 (lib/w9-prova.ts). */
export function textoAssinadoDoW9(): string {
  return [CERTIFICACAO_W9, INSTRUCOES_DA_CERTIFICACAO, DEFINICAO_DE_PESSOA_DOS_EUA].join('\n\n')
}

/** Resumo informativo da Parte II, para quem preenche. Vale o texto em inglês. */
export const RESUMO_DA_CERTIFICACAO: Record<Idioma, string> = {
  en: 'The payee certifies Part II by signing the printed form: the requester cannot sign it for the payee.',
  pt: 'Resumo informativo (vale o texto em inglês): ao assinar, o prestador declara, sob pena de perjúrio, que (1) o número informado é o número fiscal correto dele; (2) ele não está sujeito à retenção reserva (backup withholding) — se o IRS avisou que está, o item 2 é riscado; (3) ele é cidadão ou residente dos EUA, ou entidade americana; e (4) o código FATCA, se houver, está correto. Quem assina é o prestador, no papel impresso: o pagador não assina por ele.',
  es: 'Resumen informativo (vale el texto en inglés): al firmar, el proveedor declara, bajo pena de perjurio, que (1) el número indicado es su número de identificación fiscal correcto; (2) no está sujeto a la retención adicional (backup withholding) — si el IRS le avisó que lo está, se tacha el punto 2; (3) es ciudadano o residente de EE. UU., o una entidad estadounidense; y (4) el código FATCA, si lo hay, es correcto. Quien firma es el proveedor, en el papel impreso: el pagador no firma por él.',
}

/** A ajuda de cada campo, na língua de quem preenche (o rótulo fica em inglês, como no papel). */
export const AJUDA_W9: Record<Idioma, Record<string, string>> = {
  en: {
    linha1: 'The payee’s name as shown on the payee’s income tax return. Sole proprietor or single-member LLC: the owner’s name here and the business name on line 2.',
    linha2: 'Only if the business name is different from line 1.',
    linha3a: 'A single-member LLC that is disregarded checks the box of its owner (usually “Individual/sole proprietor”). If unsure, ask the payee.',
    linha4: 'Most people and small businesses leave both codes blank.',
    tin: 'Individuals and sole proprietors: SSN or ITIN (or the business EIN). Corporations, partnerships and LLCs taxed as such: EIN. The number must belong to the name on line 1.',
    retencao: 'Check ONLY if the IRS notified the payee that the payee is currently subject to backup withholding. This crosses out item 2.',
  },
  pt: {
    linha1: 'O nome do prestador como aparece na declaração de imposto dele. Empresa individual ou LLC de um sócio só: o nome do dono aqui e o da empresa na linha 2.',
    linha2: 'Só se o nome da empresa for diferente da linha 1.',
    linha3a: 'LLC de um sócio só (disregarded) marca a caixa do dono — em geral “Individual/sole proprietor”. Na dúvida, pergunte ao prestador.',
    linha4: 'Pessoa física e empresa pequena deixam os dois códigos em branco.',
    tin: 'Pessoa física e empresa individual: SSN ou ITIN (ou o EIN da empresa). Corporação, sociedade e LLC tributada como tal: EIN. O número tem de ser o do nome da linha 1.',
    retencao: 'Marque SÓ se o IRS avisou o prestador que ele está sujeito à retenção reserva (backup withholding). Isso risca o item 2.',
  },
  es: {
    linha1: 'El nombre del proveedor como aparece en su declaración de impuestos. Negocio individual o LLC de un solo dueño: el nombre del dueño aquí y el del negocio en la línea 2.',
    linha2: 'Solo si el nombre del negocio es distinto de la línea 1.',
    linha3a: 'Una LLC de un solo dueño (disregarded) marca la casilla de su dueño — normalmente “Individual/sole proprietor”. Si tiene dudas, pregunte al proveedor.',
    linha4: 'Las personas y los negocios pequeños dejan ambos códigos en blanco.',
    tin: 'Personas y negocios individuales: SSN o ITIN (o el EIN del negocio). Corporaciones, sociedades y LLC tributadas como tales: EIN. El número debe ser el del nombre de la línea 1.',
    retencao: 'Marque SOLO si el IRS avisó al proveedor que está sujeto a la retención adicional (backup withholding). Esto tacha el punto 2.',
  },
}

// ── O número fiscal (TIN) ──────────────────────────────────────────────────

/**
 * Os prefixos de EIN que o IRS usa (campus e internet). Prefixo fora da
 * lista AVISA, não recusa: o IRS já abriu prefixo novo antes.
 */
const PREFIXOS_DE_EIN = new Set<string>([
  '01', '02', '03', '04', '05', '06',
  '10', '11', '12', '13', '14', '15', '16',
  '20', '21', '22', '23', '24', '25', '26', '27',
  ...Array.from({ length: 19 }, (_, i) => String(30 + i)), // 30–48
  ...Array.from({ length: 19 }, (_, i) => String(50 + i)), // 50–68
  '71', '72', '73', '74', '75', '76', '77',
  '80', '81', '82', '83', '84', '85', '86', '87', '88',
  '90', '91', '92', '93', '94', '95', '98', '99',
])

/** O grupo (4º e 5º dígitos) do ITIN: 50–65, 70–88, 90–92, 94–99. */
function grupoDeItin(g: number): boolean {
  return (g >= 50 && g <= 65) || (g >= 70 && g <= 88) || (g >= 90 && g <= 92) || (g >= 94 && g <= 99)
}

export type CodigoDoAviso = 'itin_grupo' | 'ein_prefixo' | 'tin_repetido' | 'tin_sequencia' | 'ssn_em_entidade' | 'cep'

export type ResultadoDoTin =
  | { ok: true; tin: string; tipo: TipoDeTin; itin: boolean; avisos: CodigoDoAviso[] }
  | { ok: false; codigo: 'tin_tipo' | 'tin_formato' | 'tin_estrutura' }

/** Os dígitos do número: tira só espaço, hífen e ponto (letra é erro, não se descarta). */
export function digitosDoTin(bruto: unknown): string {
  return String(bruto ?? '').replace(/[\s.\u2010-\u2015-]/g, '')
}

export function validarTin(tipo: unknown, bruto: unknown): ResultadoDoTin {
  if (tipo !== 'ssn' && tipo !== 'ein') return { ok: false, codigo: 'tin_tipo' }
  const tin = digitosDoTin(bruto)
  if (!/^\d{9}$/.test(tin)) return { ok: false, codigo: 'tin_formato' }
  const avisos: CodigoDoAviso[] = []
  if (/^(\d)\1{8}$/.test(tin)) avisos.push('tin_repetido')
  if (tin === '123456789' || tin === '987654321') avisos.push('tin_sequencia')
  if (tipo === 'ein') {
    const prefixo = tin.slice(0, 2)
    if (prefixo === '00') return { ok: false, codigo: 'tin_estrutura' }
    if (!PREFIXOS_DE_EIN.has(prefixo)) avisos.push('ein_prefixo')
    return { ok: true, tin, tipo, itin: false, avisos }
  }
  const area = tin.slice(0, 3), grupo = tin.slice(3, 5), serie = tin.slice(5)
  if (area === '000' || area === '666' || grupo === '00' || serie === '0000') return { ok: false, codigo: 'tin_estrutura' }
  // A SSA nunca emite SSN começando em 9: é ITIN.
  const itin = area.startsWith('9')
  if (itin && !grupoDeItin(Number(grupo))) avisos.push('itin_grupo')
  return { ok: true, tin, tipo, itin, avisos }
}

export function finalDoTin(tin: string): string {
  return digitosDoTin(tin).slice(-4)
}

/** O número completo, com os hífens do formulário. */
export function tinFormatado(tipo: TipoDeTin, tin: string): string {
  const d = digitosDoTin(tin)
  return tipo === 'ein' ? `${d.slice(0, 2)}-${d.slice(2)}` : `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}`
}

/**
 * O número enquanto se digita: só dígitos, no máximo 9, com os hífens no
 * lugar do formulário (123-45-6789 no SSN, 12-3456789 no EIN). Vazio fica
 * vazio — é o que diz à tela que a caixa foi apagada.
 */
export function tinDigitado(tipo: TipoDeTin, bruto: unknown): string {
  const d = String(bruto ?? '').replace(/\D/g, '').slice(0, 9)
  if (tipo === 'ein') return d.length > 2 ? `${d.slice(0, 2)}-${d.slice(2)}` : d
  if (d.length > 5) return `${d.slice(0, 3)}-${d.slice(3, 5)}-${d.slice(5)}`
  return d.length > 3 ? `${d.slice(0, 3)}-${d.slice(3)}` : d
}

/** O que a tela e o relatório mostram: só os 4 últimos dígitos. */
export function tinMascarado(tipo: TipoDeTin, final4: string): string {
  const f = String(final4 || '').replace(/\D/g, '').slice(-4).padStart(4, '•')
  return tipo === 'ein' ? `EIN **-***${f}` : `SSN ***-**-${f}`
}

/**
 * Na EQUIPE, ver o número INTEIRO (na tela ou no impresso) e anular um W-9:
 * sócio e gerente, por NÍVEL — não é chave de `perms` e não se concede a uma
 * pessoa. Preencher, imprimir e salvar é de quem abre o cliente (a equipe) e
 * do próprio cliente empresa, pelo portal — que imprime o DELE completo
 * (`impressaoInteira`).
 */
export function podeRevelarW9(nivel: unknown): boolean {
  return nivel === 'owner' || nivel === 'manager'
}

/**
 * Quem IMPRIME o W-9 guardado com o número inteiro, e confirmando o quê
 * (decisão do sócio, 12/2026: "o dono deverá ter a impressão sem supressão
 * de informação"):
 *   'dono'   — o cliente empresa, pelo portal, no próprio cadastro (quem
 *              chega aqui já passou por `acessoAoW9`): o W-9 é DELE — o IRS
 *              pede que o pagador o guarde, e é o número que vai no 1099.
 *              Confirma a própria senha; motivo não, porque não está vendo o
 *              dado de outra pessoa;
 *   'equipe' — sócio e gerente (`podeRevelarW9`), com a própria senha e o
 *              motivo, como para ver na tela;
 *   null     — ninguém mais: a cópia sai mascarada.
 * A tela pergunta por aqui (o GET manda pronto) e a rota do impresso também.
 */
export function impressaoInteira(quem: { tipo?: unknown; nivel?: unknown } | null | undefined): 'dono' | 'equipe' | null {
  if (quem?.tipo === 'cliente') return 'dono'
  if (quem?.tipo === 'equipe' && podeRevelarW9(quem.nivel)) return 'equipe'
  return null
}

export type AutorDaTrilhaW9 =
  | { origem: 'equipe'; staffId: string; motivo: string }
  | { origem: 'cliente'; userId: string; ip?: string | null; navegador?: string | null }

/**
 * A linha da trilha (`payee_w9_views`) de quem vai ver o número inteiro — UMA
 * montagem para a tela e para o impresso. A da equipe sai SEM as colunas da
 * v3 (`origem`, `user_id`, `ip`, `navegador`): antes da migração elas não
 * existem, e o PostgREST recusaria a gravação inteira por uma coluna que não
 * conhece — o sócio deixaria de ver o número por causa do portal. O padrão
 * da coluna diz 'equipe'. A do cliente leva as quatro, e só existe depois
 * da v3 (o CHECK novo: um autor só, e o cliente só IMPRIME).
 * Pedido torto LANÇA: é defeito de quem chama, nunca do usuário.
 */
export function linhaDaTrilhaW9(p: { w9Id: string; clientId: string; acao: 'revelar' | 'imprimir'; autor: AutorDaTrilhaW9 }): Record<string, unknown> {
  if (!p.w9Id || !p.clientId) throw new Error('Trilha do W-9 sem o W-9 ou sem o cliente.')
  if (p.acao !== 'revelar' && p.acao !== 'imprimir') throw new Error(`Ação da trilha do W-9 fora da lista: ${String(p.acao)}`)
  const a = p.autor
  if (a?.origem === 'equipe') {
    const motivo = String(a.motivo || '').trim()
    if (!a.staffId) throw new Error('Trilha do W-9 da equipe sem quem viu.')
    if (motivo.length < 3) throw new Error('Trilha do W-9 da equipe sem o motivo.')
    return { w9_id: p.w9Id, client_id: p.clientId, staff_id: a.staffId, acao: p.acao, motivo }
  }
  if (a?.origem === 'cliente') {
    if (!a.userId) throw new Error('Trilha do W-9 do portal sem quem imprimiu.')
    if (p.acao !== 'imprimir') throw new Error('O cliente só imprime o W-9 completo: a tela dele não revela o número.')
    return {
      w9_id: p.w9Id, client_id: p.clientId, origem: 'cliente', user_id: a.userId, staff_id: null,
      acao: 'imprimir', motivo: null,
      ip: a.ip ? String(a.ip).slice(0, 100) : null,
      navegador: a.navegador ? String(a.navegador).slice(0, 400) : null,
    }
  }
  throw new Error('Trilha do W-9 sem autor.')
}

// ── Regras do formulário ───────────────────────────────────────────────────

/** Corporação (C, S, ou LLC tributada como C ou S): em geral fora do 1099-NEC/MISC. */
export function ehCorporacao(c: Classificacao | string | null | undefined, llc?: TipoDeLlc | string | null): boolean {
  return c === 'c_corp' || c === 's_corp' || (c === 'llc' && (llc === 'C' || llc === 'S'))
}

/** A linha 3b só existe para sociedade, trust/espólio ou LLC tributada como sociedade. */
export function cabe3b(c: Classificacao | string | null | undefined, llc?: TipoDeLlc | string | null): boolean {
  return c === 'partnership' || c === 'trust_estate' || (c === 'llc' && llc === 'P')
}

export interface DadosDoW9 {
  nome: string
  nomeEmpresa: string
  classificacao: Classificacao
  llcTipo: TipoDeLlc | null
  outraClassificacao: string
  sociosEstrangeiros: boolean
  codigoIsencao: string
  codigoFatca: string
  endereco: string
  cidadeEstadoCep: string
  numerosConta: string
  tinTipo: TipoDeTin
  /** Só em memória: o banco recebe o número CIFRADO e os 4 últimos dígitos. */
  tin: string
  retencaoBackup: boolean
}

export type CodigoDoErro =
  | 'nome' | 'classificacao' | 'llc' | 'outra' | 'socios' | 'endereco' | 'cidade'
  | 'tin_tipo' | 'tin_formato' | 'tin_estrutura' | 'isencao' | 'fatca' | 'tamanho'
  | 'data' | 'data_futura'

const ERROS: Record<Idioma, Record<CodigoDoErro, string>> = {
  en: {
    nome: 'Line 1: the name is required.',
    classificacao: 'Line 3a: choose the federal tax classification.',
    llc: 'Line 3a: for an LLC, enter C, S or P.',
    outra: 'Line 3a: describe the “Other” classification.',
    socios: 'Line 3b applies only to a partnership, a trust/estate, or an LLC taxed as a partnership.',
    endereco: 'Line 5: the address is required.',
    cidade: 'Line 6: city, state, and ZIP code are required.',
    tin_tipo: 'Part I: choose Social security number or Employer identification number.',
    tin_formato: 'Part I: the number must have 9 digits.',
    tin_estrutura: 'Part I: this number cannot be a valid SSN, ITIN or EIN. Please check it.',
    isencao: 'Line 4: the exempt payee code is a number from 1 to 13 (most people leave it blank).',
    fatca: 'Line 4: the FATCA code is one letter from A to M (most people leave it blank).',
    tamanho: 'A field is too long (up to 200 characters).',
    data: 'Enter the date the payee signed the form (MM/DD/YYYY).',
    data_futura: 'The signature date cannot be after today.',
  },
  pt: {
    nome: 'Linha 1: o nome é obrigatório.',
    classificacao: 'Linha 3a: escolha a classificação fiscal.',
    llc: 'Linha 3a: para LLC, informe C, S ou P.',
    outra: 'Linha 3a: descreva a classificação “Other”.',
    socios: 'A linha 3b só vale para sociedade, trust/espólio ou LLC tributada como sociedade.',
    endereco: 'Linha 5: o endereço é obrigatório.',
    cidade: 'Linha 6: cidade, estado e ZIP code são obrigatórios.',
    tin_tipo: 'Parte I: escolha SSN ou EIN.',
    tin_formato: 'Parte I: o número tem 9 dígitos.',
    tin_estrutura: 'Parte I: este número não pode ser um SSN, ITIN ou EIN válido. Confira.',
    isencao: 'Linha 4: o código de isenção é um número de 1 a 13 (quase todos deixam em branco).',
    fatca: 'Linha 4: o código FATCA é uma letra de A a M (quase todos deixam em branco).',
    tamanho: 'Um campo passou do tamanho (até 200 caracteres).',
    data: 'Informe a data em que o prestador assinou (MM/DD/YYYY).',
    data_futura: 'A data da assinatura não pode ser depois de hoje.',
  },
  es: {
    nome: 'Línea 1: el nombre es obligatorio.',
    classificacao: 'Línea 3a: elija la clasificación tributaria.',
    llc: 'Línea 3a: para una LLC, indique C, S o P.',
    outra: 'Línea 3a: describa la clasificación “Other”.',
    socios: 'La línea 3b solo aplica a una sociedad, un fideicomiso/sucesión o una LLC tributada como sociedad.',
    endereco: 'Línea 5: la dirección es obligatoria.',
    cidade: 'Línea 6: ciudad, estado y código postal son obligatorios.',
    tin_tipo: 'Parte I: elija SSN o EIN.',
    tin_formato: 'Parte I: el número tiene 9 dígitos.',
    tin_estrutura: 'Parte I: este número no puede ser un SSN, ITIN o EIN válido. Verifíquelo.',
    isencao: 'Línea 4: el código de exención es un número del 1 al 13 (casi todos lo dejan en blanco).',
    fatca: 'Línea 4: el código FATCA es una letra de la A a la M (casi todos lo dejan en blanco).',
    tamanho: 'Un campo es demasiado largo (hasta 200 caracteres).',
    data: 'Indique la fecha en que el proveedor firmó (MM/DD/YYYY).',
    data_futura: 'La fecha de la firma no puede ser posterior a hoy.',
  },
}

const AVISOS: Record<Idioma, Record<CodigoDoAviso, string>> = {
  en: {
    itin_grupo: 'This number starts with 9 (an ITIN), but its middle digits are outside the ranges the IRS uses for ITINs. Please check it.',
    ein_prefixo: 'This EIN starts with digits the IRS does not use for EINs. Please check it.',
    tin_repetido: 'All digits are the same. Please check the number.',
    tin_sequencia: 'This looks like a sample number. Please check it.',
    ssn_em_entidade: 'A corporation, partnership, trust or LLC taxed as such usually gives its EIN, not an SSN.',
    cep: 'Line 6 has no 5-digit ZIP code. Please check it.',
  },
  pt: {
    itin_grupo: 'Este número começa com 9 (ITIN), mas os dígitos do meio estão fora das faixas que o IRS usa. Confira.',
    ein_prefixo: 'Este EIN começa com dígitos que o IRS não usa em EIN. Confira.',
    tin_repetido: 'Todos os dígitos são iguais. Confira o número.',
    tin_sequencia: 'Parece um número de exemplo. Confira.',
    ssn_em_entidade: 'Corporação, sociedade, trust ou LLC tributada como tal costuma informar o EIN, não o SSN.',
    cep: 'A linha 6 não tem um ZIP code de 5 dígitos. Confira.',
  },
  es: {
    itin_grupo: 'Este número empieza con 9 (ITIN), pero los dígitos del medio están fuera de los rangos que usa el IRS. Verifíquelo.',
    ein_prefixo: 'Este EIN empieza con dígitos que el IRS no usa en los EIN. Verifíquelo.',
    tin_repetido: 'Todos los dígitos son iguales. Verifique el número.',
    tin_sequencia: 'Parece un número de ejemplo. Verifíquelo.',
    ssn_em_entidade: 'Una corporación, sociedad, fideicomiso o LLC tributada como tal suele dar su EIN, no un SSN.',
    cep: 'La línea 6 no tiene un código postal de 5 dígitos. Verifíquelo.',
  },
}

export function textoDoErro(codigo: CodigoDoErro, lang: Idioma = 'en'): string {
  return (ERROS[lang] || ERROS.en)[codigo]
}
export function textoDoAviso(codigo: CodigoDoAviso, lang: Idioma = 'en'): string {
  return (AVISOS[lang] || AVISOS.en)[codigo]
}

const TAMANHO_MAXIMO = 200
const texto = (v: unknown) => String(v ?? '').replace(/\s+/g, ' ').trim()
const DATA = /^(\d{4})-(\d{2})-(\d{2})$/

/** Data AAAA-MM-DD que existe no calendário. */
export function dataValidaDoW9(s: unknown): boolean {
  const m = DATA.exec(String(s ?? ''))
  if (!m) return false
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])))
  return d.getUTCFullYear() === Number(m[1]) && d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]) && Number(m[1]) >= 1990
}

export type ValidacaoDoW9 =
  | { ok: true; dados: DadosDoW9; papelAssinado: boolean; dataDoPapel: string | null; avisos: { codigo: CodigoDoAviso; texto: string }[] }
  | { ok: false; erros: { codigo: CodigoDoErro; texto: string }[] }

/**
 * O que veio do formulário vira um W-9 — ou a lista do que falta, na língua
 * de quem preenche. A MESMA função na tela (antes de salvar) e na rota.
 *
 * A assinatura é do PRESTADOR, no papel: quem preenche só diz se o papel já
 * voltou assinado. Assinado, a data da assinatura é obrigatória e não passa
 * de `hoje` (o dia do escritório); ainda não, a data não se grava (uma data
 * de assinatura num W-9 que ninguém assinou seria falsa). É só uma DATA:
 * gravada como instante, a meia-noite UTC cairia no dia anterior em Malden.
 */
export function validarW9(entrada: any, opts: { lang?: Idioma; hoje?: string } = {}): ValidacaoDoW9 {
  const lang = opts.lang || 'en'
  const e = entrada || {}
  const erros: CodigoDoErro[] = []
  const falta = (c: CodigoDoErro) => { if (!erros.includes(c)) erros.push(c) }

  const nome = texto(e.nome), nomeEmpresa = texto(e.nomeEmpresa)
  const outraClassificacao = texto(e.outraClassificacao)
  const endereco = texto(e.endereco), cidadeEstadoCep = texto(e.cidadeEstadoCep), numerosConta = texto(e.numerosConta)
  for (const v of [nome, nomeEmpresa, outraClassificacao, endereco, cidadeEstadoCep, numerosConta]) {
    if (v.length > TAMANHO_MAXIMO) falta('tamanho')
  }
  if (!/\p{L}/u.test(nome)) falta('nome')

  const classificacao = (CLASSIFICACOES as readonly string[]).includes(e.classificacao) ? e.classificacao as Classificacao : null
  if (!classificacao) falta('classificacao')
  const llcBruto = String(e.llcTipo ?? '').trim().toUpperCase()
  const llcTipo = classificacao === 'llc' ? ((TIPOS_DE_LLC as readonly string[]).includes(llcBruto) ? llcBruto as TipoDeLlc : null) : null
  if (classificacao === 'llc' && !llcTipo) falta('llc')
  if (classificacao === 'outra' && !/\p{L}/u.test(outraClassificacao)) falta('outra')
  const sociosEstrangeiros = e.sociosEstrangeiros === true
  if (sociosEstrangeiros && classificacao && !cabe3b(classificacao, llcTipo)) falta('socios')

  const codigoIsencao = texto(e.codigoIsencao)
  if (codigoIsencao && !/^(?:[1-9]|1[0-3])$/.test(codigoIsencao)) falta('isencao')
  const codigoFatca = texto(e.codigoFatca).toUpperCase()
  if (codigoFatca && !/^[A-M]$/.test(codigoFatca)) falta('fatca')

  if (!/\p{L}|\d/u.test(endereco)) falta('endereco')
  if (!/\p{L}/u.test(cidadeEstadoCep)) falta('cidade')

  const t = validarTin(e.tinTipo, e.tin)
  if (t.ok === false) falta(t.codigo)

  const papelAssinado = e.papelAssinado === true
  let dataDoPapel: string | null = null
  if (papelAssinado) {
    const d = String(e.dataDoPapel ?? '').trim()
    if (!dataValidaDoW9(d)) falta('data')
    else if (opts.hoje && d > opts.hoje) falta('data_futura')
    else dataDoPapel = d
  }

  if (erros.length || !t.ok || !classificacao) {
    return { ok: false, erros: erros.map(codigo => ({ codigo, texto: textoDoErro(codigo, lang) })) }
  }

  const avisos: CodigoDoAviso[] = [...t.avisos]
  if (t.tipo === 'ssn' && classificacao !== 'individual' && classificacao !== 'outra') avisos.push('ssn_em_entidade')
  if (!/\b\d{5}(?:-\d{4})?\b/.test(cidadeEstadoCep)) avisos.push('cep')

  return {
    ok: true,
    dados: {
      nome, nomeEmpresa, classificacao, llcTipo, outraClassificacao: classificacao === 'outra' ? outraClassificacao : '',
      sociosEstrangeiros, codigoIsencao, codigoFatca, endereco, cidadeEstadoCep, numerosConta,
      tinTipo: t.tipo, tin: t.tin, retencaoBackup: e.retencaoBackup === true,
    },
    papelAssinado, dataDoPapel,
    avisos: avisos.map(codigo => ({ codigo, texto: textoDoAviso(codigo, lang) })),
  }
}

// ── O W-9 que vale ─────────────────────────────────────────────────────────

/** A chave do prestador: a mesma do 1099, sem o formulário (NEC e MISC têm um W-9 só). */
export function chaveDoPrestadorW9(nome: unknown): string {
  return chaveDoNome(String(nome ?? ''))
}

export interface RegistroDoW9 {
  id: string
  criado_em: string
  chave_prestador: string
  anulado_em?: string | null
}

/**
 * O W-9 que vale entre os do mesmo prestador: o anulado não conta; vale o
 * SALVO POR ÚLTIMO (pelo instante; empate pelo id, para a escolha não
 * depender da ordem da leitura). Salvar de novo é como se corrige um W-9 —
 * o endereço mudou, o papel voltou assinado — e o anterior fica no
 * histórico. O errado se anula. (A primeira versão ordenava pela data da
 * assinatura; com o pagador digitando, o W-9 corrigido HOJE de um papel
 * assinado ontem ficaria atrás do rascunho de anteontem.)
 */
export function w9Atual<T extends RegistroDoW9>(registros: T[]): T | null {
  let melhor: T | null = null
  for (const r of registros || []) {
    if (r.anulado_em) continue
    if (!melhor) { melhor = r; continue }
    const a = instante(r.criado_em), b = instante(melhor.criado_em)
    if (a > b || (a === b && String(r.id) > String(melhor.id))) melhor = r
  }
  return melhor
}

/** O W-9 que vale de cada prestador do cliente. */
export function w9sAtuaisPorChave<T extends RegistroDoW9>(registros: T[]): Map<string, T> {
  const grupos = new Map<string, T[]>()
  for (const r of registros || []) {
    const k = String(r.chave_prestador || '')
    if (!grupos.has(k)) grupos.set(k, [])
    grupos.get(k)!.push(r)
  }
  const mapa = new Map<string, T>()
  for (const [k, lista] of Array.from(grupos.entries())) {
    const atual = w9Atual(lista)
    if (atual) mapa.set(k, atual)
  }
  return mapa
}

// ── O que o 1099 mostra ────────────────────────────────────────────────────

export interface W9NoRelatorio {
  tin_tipo: TipoDeTin
  tin_final: string
  nome: string
  nome_empresa?: string | null
  classificacao: Classificacao | string
  llc_tipo?: string | null
  retencao_backup?: boolean | null
  assinado_em?: string | null
  data_do_papel?: string | null
  papel_assinado?: boolean | null
  criado_em: string
  origem: 'link' | 'equipe' | 'cliente' | string
}

export type SituacaoDoPrestador = 'assinado' | 'sem_assinatura' | 'falta'

/** MM/DD/YYYY do dia do instante, no fuso do escritório. */
function diaDoInstante(iso: string | null | undefined): string {
  const t = instante(iso)
  if (!Number.isFinite(t)) return ''
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(t))
  const v = (k: string) => p.find(x => x.type === k)?.value || ''
  return `${v('month')}/${v('day')}/${v('year')}`
}

/** A data do W-9: a da assinatura no papel, tal como está; senão o dia (em Malden) da assinatura eletrônica ou de quando foi salvo. */
export function dataDoW9(r: { assinado_em?: string | null; data_do_papel?: string | null; criado_em: string }): string {
  const p = String(r.data_do_papel || '')
  if (DATA.test(p)) return `${p.slice(5, 7)}/${p.slice(8, 10)}/${p.slice(0, 4)}`
  return diaDoInstante(r.assinado_em || r.criado_em)
}

/**
 * O prestador assinou? O W-9 do link antigo foi assinado eletronicamente; o
 * digitado, só se quem salvou disse que o papel voltou assinado. "Não se
 * sabe" (nulo) não é assinado.
 */
export function assinadoPeloPrestador(r: { origem?: string | null; papel_assinado?: boolean | null }): boolean {
  return r.origem === 'link' || r.papel_assinado === true
}

/**
 * A célula "W-9" de cada prestador no 1099, em inglês como o relatório. A
 * célula diz o que há — nunca "sem W-9" quando a leitura falhou (isso a rota
 * resolve antes: sem leitura, não há célula).
 *
 * `curto` é o que a célula mostra como link e `detalhe` a linha pequena embaixo;
 * `texto` junta os dois (a tela do W-9 mostra assim). Uma função só para as
 * duas telas: o 1099 e a tela do prestador não podem dizer coisas diferentes.
 */
export function resumoDoW9(p: { atual: W9NoRelatorio | null }): {
  situacao: SituacaoDoPrestador; texto: string; curto: string; detalhe: string; notas: string[]
} {
  const notas: string[] = []
  const a = p.atual
  if (!a) return { situacao: 'falta', texto: 'No W-9 on file', curto: 'No W-9 on file', detalhe: 'open to fill it in on the IRS form', notas }
  const legal = [a.nome, a.nome_empresa].map(x => String(x || '').trim()).filter(Boolean).join(' / ')
  if (ehCorporacao(a.classificacao, a.llc_tipo)) notas.push('Corporation: generally exempt from 1099-NEC/MISC, except attorney fees and medical and health care payments.')
  if (a.retencao_backup) notas.push('Subject to backup withholding (item 2 crossed out): withhold 24%.')
  const assinado = assinadoPeloPrestador(a)
  // Sem a assinatura do prestador o W-9 está guardado, mas não certificado: a
  // célula diz isso em vez do ✓, senão quem prepara o 1099 o toma por pronto.
  const quando = a.origem === 'link' ? `signed electronically ${dataDoW9(a)}`
    : assinado ? `signed ${dataDoW9(a)}` : `entered ${dataDoW9(a)} · the payee must sign it`
  const curto = assinado ? '✓ W-9 on file' : '⚠️ W-9 not signed'
  const detalhe = `${tinMascarado(a.tin_tipo, a.tin_final)} · ${quando}${legal ? ` · ${legal}` : ''}`
  return { situacao: assinado ? 'assinado' : 'sem_assinatura', texto: `${curto} · ${detalhe}`, curto, detalhe, notas }
}

/**
 * O carimbo da assinatura eletrônica de um W-9 do link antigo (Announcement
 * 2026-20: nome, data e hora). O link saiu; o carimbo fica para o impresso
 * de algum W-9 que tenha entrado por ele.
 */
export function carimboDaAssinatura(p: { assinatura: string; assinadoEm: string; ip?: string | null }): string {
  const t = instante(p.assinadoEm)
  const quando = Number.isFinite(t)
    ? new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZoneName: 'short' }).format(new Date(t))
    : String(p.assinadoEm || '')
  return `Electronically signed by ${String(p.assinatura || '').trim()} on ${quando}${p.ip ? ` from IP ${p.ip}` : ''}, through a personal link sent by Peace on Tax Corp.`
}

// ── A tela ─────────────────────────────────────────────────────────────────

/**
 * Os textos da tela do W-9, na língua de quem a abre: o cliente no portal vê
 * a dele (`clients.language`); a equipe, português. O formulário em si fica
 * em inglês, como o do IRS.
 */
export const TELA_W9: Record<Idioma, Record<string, string>> = {
  pt: {
    voltar: '← Voltar',
    pagador: 'Pagador',
    prestadorNoLivro: 'Prestador no livro',
    carregando: 'Carregando…',
    falhouCarregar: 'Falhou ao carregar.',
    semResposta: 'Falhou: sem resposta do servidor.',
    abraPeloRelatorio: 'Abra esta tela pela coluna “W-9” do relatório 1099.',
    indisponivel: 'O W-9 ainda não está disponível. Fale com a Peace on Tax.',
    semSalvar: 'Por enquanto dá para preencher e imprimir; salvar no sistema ainda não está disponível. Fale com a Peace on Tax.',
    guardado: 'W-9 guardado',
    nenhum: 'Nenhum W-9 guardado para este prestador.',
    imprimirGuardado: '🖨️ Imprimir o W-9 guardado',
    numeroMascarado: 'O número sai mascarado: só os 4 últimos dígitos.',
    inteiroNota: 'A cópia sai completa, com o número inteiro. Cada impressão fica registrada.',
    inteiroPedeSenha: 'Para imprimir com o número completo, confirme a senha do portal.',
    senhaDoPortal: 'Senha do portal',
    imprimirCompleto: '🖨️ Imprimir completo',
    inteiroIndisponivel: 'Por enquanto a cópia guardada sai com o número mascarado; a impressão completa ainda não está disponível. Fale com a Peace on Tax.',
    senhaFalta: 'Confirme a senha do portal para imprimir com o número completo.',
    senhaNaoConfere: 'A senha não confere. Use a senha com que você entra no portal.',
    muitasTentativas: 'Muitas tentativas. Aguarde 1 minuto e tente de novo.',
    naoImpresso: 'W-9 não impresso',
    impressoDono: 'Cópia com o número completo, impressa por {quem} em {quando}. A impressão fica registrada.',
    salvoNotaDono: 'Até sair desta tela, o Imprimir sai direto. Depois, a cópia guardada também sai completa, com o número inteiro: basta confirmar a senha do portal.',
    preencherNovo: '✏️ Preencher um W-9 novo',
    preencherNovoNota: 'Os dados do W-9 guardado vêm preenchidos; o número fiscal é digitado de novo. O novo vale no lugar do anterior, que fica no histórico.',
    intro: 'Preencha com os dados do prestador, no modelo do formulário do IRS. Imprima para ele conferir e assinar, e salve: o W-9 fica guardado para o 1099 deste ano e dos próximos.',
    assinouPergunta: 'O prestador já assinou este W-9?',
    assinouNao: 'Ainda não: vou imprimir para ele assinar',
    assinouSim: 'Sim, assinou em',
    imprimir: '🖨️ Imprimir',
    salvar: '💾 Salvar o W-9',
    salvando: 'Salvando…',
    salvo: '✓ W-9 salvo. Ele vale para o 1099 deste ano e dos próximos.',
    salvoNota: 'Até sair desta tela, o Imprimir sai com o número inteiro. Depois, a cópia guardada sai com o número mascarado.',
    paraSalvar: 'Para salvar, falta:',
    guardePapel: 'Guarde o W-9 assinado pelo prestador: é o papel assinado que vale como a certificação dele perante o IRS.',
    historico: 'Histórico deste prestador',
    vale: '✓ vale',
    anulado: 'anulado',
    substituido: 'substituído',
    pelaEquipe: 'digitado pela Peace on Tax',
    peloPortal: 'digitado no portal',
    peloLink: 'assinado pelo link',
    assinadoEm: 'assinado em',
    semAssinatura: 'sem a assinatura do prestador',
    notaDoImpresso: 'Imprima e entregue ao prestador para conferir e assinar. Guarde o papel assinado.',
    linhaDaAssinatura: 'o prestador assina aqui, no papel impresso',
    solicitanteAjuda: 'O pagador: a empresa do cadastro.',
    fechar: 'Fechar',
    falhou: 'Não deu certo.',
    campoNome: 'Linha 1 · nome',
    campoEmpresa: 'Linha 2 · empresa',
    campoClassificacao: 'Linha 3a · classificação',
    campoNumero: 'Parte I · número',
    campoEndereco: 'Linhas 5 e 6 · endereço',
    campoRegistro: 'Registro',
    salvoCurto: '✓ Salvo',
    assinado: 'assinado',
  },
  es: {
    voltar: '← Volver',
    pagador: 'Pagador',
    prestadorNoLivro: 'Proveedor en los libros',
    carregando: 'Cargando…',
    falhouCarregar: 'No se pudo cargar.',
    semResposta: 'Falló: el servidor no respondió.',
    abraPeloRelatorio: 'Abra esta pantalla desde la columna “W-9” del informe 1099.',
    indisponivel: 'El W-9 todavía no está disponible. Hable con Peace on Tax.',
    semSalvar: 'Por ahora puede completar e imprimir; guardar en el sistema todavía no está disponible. Hable con Peace on Tax.',
    guardado: 'W-9 guardado',
    nenhum: 'No hay ningún W-9 guardado para este proveedor.',
    imprimirGuardado: '🖨️ Imprimir el W-9 guardado',
    numeroMascarado: 'El número sale enmascarado: solo los 4 últimos dígitos.',
    inteiroNota: 'La copia sale completa, con el número entero. Cada impresión queda registrada.',
    inteiroPedeSenha: 'Para imprimir con el número completo, confirme la contraseña del portal.',
    senhaDoPortal: 'Contraseña del portal',
    imprimirCompleto: '🖨️ Imprimir completo',
    inteiroIndisponivel: 'Por ahora la copia guardada sale con el número enmascarado; la impresión completa todavía no está disponible. Hable con Peace on Tax.',
    senhaFalta: 'Confirme la contraseña del portal para imprimir con el número completo.',
    senhaNaoConfere: 'La contraseña no coincide. Use la contraseña con la que entra al portal.',
    muitasTentativas: 'Demasiados intentos. Espere 1 minuto e inténtelo de nuevo.',
    naoImpresso: 'W-9 no impreso',
    impressoDono: 'Copia con el número completo, impresa por {quem} el {quando}. La impresión queda registrada.',
    salvoNotaDono: 'Hasta que salga de esta pantalla, Imprimir sale directo. Después, la copia guardada también sale completa, con el número entero: solo confirme la contraseña del portal.',
    preencherNovo: '✏️ Completar un W-9 nuevo',
    preencherNovoNota: 'Los datos del W-9 guardado vienen completados; el número fiscal se escribe de nuevo. El nuevo reemplaza al anterior, que queda en el historial.',
    intro: 'Complete con los datos del proveedor, en el modelo del formulario del IRS. Imprímalo para que él lo revise y lo firme, y guárdelo: el W-9 queda guardado para el 1099 de este año y de los próximos.',
    assinouPergunta: '¿El proveedor ya firmó este W-9?',
    assinouNao: 'Todavía no: lo voy a imprimir para que lo firme',
    assinouSim: 'Sí, lo firmó el',
    imprimir: '🖨️ Imprimir',
    salvar: '💾 Guardar el W-9',
    salvando: 'Guardando…',
    salvo: '✓ W-9 guardado. Vale para el 1099 de este año y de los próximos.',
    salvoNota: 'Hasta que salga de esta pantalla, Imprimir sale con el número completo. Después, la copia guardada sale con el número enmascarado.',
    paraSalvar: 'Para guardar, falta:',
    guardePapel: 'Guarde el W-9 firmado por el proveedor: el papel firmado es lo que vale como su certificación ante el IRS.',
    historico: 'Historial de este proveedor',
    vale: '✓ vigente',
    anulado: 'anulado',
    substituido: 'reemplazado',
    pelaEquipe: 'ingresado por Peace on Tax',
    peloPortal: 'ingresado en el portal',
    peloLink: 'firmado por el enlace',
    assinadoEm: 'firmado el',
    semAssinatura: 'sin la firma del proveedor',
    notaDoImpresso: 'Imprímalo y entréguelo al proveedor para que lo revise y lo firme. Guarde el papel firmado.',
    linhaDaAssinatura: 'el proveedor firma aquí, en el papel impreso',
    solicitanteAjuda: 'El pagador: la empresa del registro.',
    fechar: 'Cerrar',
    falhou: 'No se pudo.',
    campoNome: 'Línea 1 · nombre',
    campoEmpresa: 'Línea 2 · empresa',
    campoClassificacao: 'Línea 3a · clasificación',
    campoNumero: 'Parte I · número',
    campoEndereco: 'Líneas 5 y 6 · dirección',
    campoRegistro: 'Registro',
    salvoCurto: '✓ Guardado',
    assinado: 'firmado',
  },
  en: {
    voltar: '← Back',
    pagador: 'Payer',
    prestadorNoLivro: 'Payee in the books',
    carregando: 'Loading…',
    falhouCarregar: 'Could not load.',
    semResposta: 'Failed: no response from the server.',
    abraPeloRelatorio: 'Open this page from the “W-9” column of the 1099 report.',
    indisponivel: 'The W-9 is not available yet. Please contact Peace on Tax.',
    semSalvar: 'For now you can fill it in and print it; saving it in the system is not available yet. Please contact Peace on Tax.',
    guardado: 'W-9 on file',
    nenhum: 'No W-9 on file for this payee.',
    imprimirGuardado: '🖨️ Print the W-9 on file',
    numeroMascarado: 'The number prints masked: only the last 4 digits.',
    inteiroNota: 'The copy prints complete, with the full number. Each printing is logged.',
    inteiroPedeSenha: 'To print with the full number, confirm your portal password.',
    senhaDoPortal: 'Portal password',
    imprimirCompleto: '🖨️ Print complete',
    inteiroIndisponivel: 'For now the copy on file prints with the number masked; printing it complete is not available yet. Please contact Peace on Tax.',
    senhaFalta: 'Confirm your portal password to print with the full number.',
    senhaNaoConfere: 'The password does not match. Use the password you sign in to the portal with.',
    muitasTentativas: 'Too many attempts. Wait 1 minute and try again.',
    naoImpresso: 'W-9 not printed',
    impressoDono: 'Copy with the full number, printed by {quem} on {quando}. This printing is logged.',
    salvoNotaDono: 'Until you leave this page, Print goes straight out. After that, the copy on file also prints complete, with the full number: just confirm your portal password.',
    preencherNovo: '✏️ Fill in a new W-9',
    preencherNovoNota: 'The data of the W-9 on file comes filled in; type the tax number again. The new one replaces the previous one, which stays in the history.',
    intro: 'Fill it in with the payee’s information, on the IRS form layout. Print it for the payee to review and sign, and save it: the W-9 stays on file for this year’s 1099 and the next ones.',
    assinouPergunta: 'Has the payee already signed this W-9?',
    assinouNao: 'Not yet: I will print it for the payee to sign',
    assinouSim: 'Yes, signed on',
    imprimir: '🖨️ Print',
    salvar: '💾 Save the W-9',
    salvando: 'Saving…',
    salvo: '✓ W-9 saved. It applies to this year’s 1099 and the next ones.',
    salvoNota: 'Until you leave this page, Print shows the full number. After that, the copy on file prints with the number masked.',
    paraSalvar: 'To save it, fix:',
    guardePapel: 'Keep the W-9 signed by the payee: the signed paper is the payee’s certification for the IRS.',
    historico: 'History of this payee',
    vale: '✓ current',
    anulado: 'annulled',
    substituido: 'replaced',
    pelaEquipe: 'entered by Peace on Tax',
    peloPortal: 'entered in the portal',
    peloLink: 'signed by the link',
    assinadoEm: 'signed on',
    semAssinatura: 'not signed by the payee',
    notaDoImpresso: 'Print it and give it to the payee to review and sign. Keep the signed paper.',
    linhaDaAssinatura: 'the payee signs here, on the printed form',
    solicitanteAjuda: 'The payer: the business on file.',
    fechar: 'Close',
    falhou: 'It did not work.',
    campoNome: 'Line 1 · name',
    campoEmpresa: 'Line 2 · business name',
    campoClassificacao: 'Line 3a · classification',
    campoNumero: 'Part I · number',
    campoEndereco: 'Lines 5 and 6 · address',
    campoRegistro: 'Record',
    salvoCurto: '✓ Saved',
    assinado: 'signed',
  },
}
