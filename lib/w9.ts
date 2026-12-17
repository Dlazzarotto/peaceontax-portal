// lib/w9.ts — o FORM W-9 do PRESTADOR: pedido por um link pessoal, assinado
// eletronicamente e GUARDADO para os 1099 dos anos seguintes.
//
// Decisão do sócio (12/2026): "na tabela de 1099, um link para preencher uma
// W-9 que também será gravada para futuros lançamentos".
//
// DE QUEM É. O W-9 é do CLIENTE (quem paga e precisa emitir o 1099) e do
// PRESTADOR, pela MESMA chave que o 1099 usa para juntar o prestador
// (`chaveDoNome` do nome no livro, sem o formulário: o mesmo prestador em NEC
// e MISC tem um W-9 só). Por isso o W-9 de 2026 aparece no 1099 de 2027 sem
// ninguém refazer nada; e, se o nome mudar no livro, a linha do 1099 muda
// junto e o W-9 deixa de casar — o relatório mostra "sem W-9", nunca o W-9
// de outro.
//
// QUEM PREENCHE. O prestador, pelo link pessoal (`/w9#token`, o mesmo desenho
// do aceite pelo link: o token vai depois do `#`, o banco guarda só a
// impressão digital, 30 dias, um link aberto por prestador). Ou a equipe,
// digitando o W-9 que o cliente entregou em papel (origem 'equipe').
//
// A ASSINATURA ELETRÔNICA segue o IRS:
//   * Announcement 2026-20 (12/2026, vale para W-9 entregue a partir de
//     12/07/2026): quem assina é a pessoa da linha 1 (ou quem pode assinar
//     por ela); a assinatura autentica e confere o envio; é a ÚLTIMA entrada;
//     e o formulário mostra que foi assinado eletronicamente — o nome, data e
//     hora, e a declaração de que foi assinado assim. Nome digitado SOZINHO
//     não vale, e por isso o carimbo (`carimboDaAssinatura`) sai no W-9
//     guardado e no impresso.
//   * Announcement 98-27: a declaração "under penalties of perjury" com o
//     texto do formulário em papel (`CERTIFICACAO_W9`), e a cópia impressa
//     para quando o IRS pedir.
// Os textos são do Form W-9 Rev. March 2024, o vigente em 12/2026 (há um
// rascunho de 06/2026). Mudou a redação, muda `VERSAO_DO_TEXTO_W9` — o W-9
// guarda a versão e o sha256 do texto que a pessoa viu.
//
// O NÚMERO (SSN/EIN) nunca fica em claro: lib/w9-cripto.ts cifra, e só os 4
// últimos dígitos ficam legíveis. Aqui só se CONFERE a forma: o IRS não
// publica dígito verificador, então a conferência recusa o que nunca pode
// existir (SSN com área 000 ou 666, grupo 00, série 0000; EIN com prefixo 00)
// e AVISA o que provavelmente está errado (prefixo de EIN que o IRS não usa,
// ITIN fora das faixas, todos os dígitos iguais) — recusar um número novo
// que o IRS passou a emitir seria pior que avisar.
//
// Sem import do node: a página pública e a tela da equipe usam este módulo.
// O sha256 e o token moram em lib/w9-prova.ts.

import { chaveDoNome } from './import-clientes.ts'
import { instante } from './dia-da-firma.ts'

export type Idioma = 'pt' | 'es' | 'en'

export function idiomaDoW9(x: unknown): Idioma {
  const s = String(x ?? '').trim().toLowerCase().slice(0, 2)
  return s === 'pt' || s === 'es' ? s : 'en'
}

// ── O formulário ───────────────────────────────────────────────────────────

export const REVISAO_DO_W9 = 'Rev. March 2024'
/** Mudou qualquer texto que a pessoa assina, muda a versão. */
export const VERSAO_DO_TEXTO_W9 = 'w9-2024-03/1'
export const VALIDADE_DO_LINK_W9_DIAS = 30
export const MIGRACAO_DO_W9 = 'sql/w9-prestador-v1.sql'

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

/** Os rótulos do formulário, em inglês, como no papel. */
export const ROTULOS_W9 = {
  titulo: 'Form W-9 — Request for Taxpayer Identification Number and Certification',
  linha1: '1 Name of entity/individual. An entry is required. (For a sole proprietor or disregarded entity, enter the owner’s name on line 1, and enter the business/disregarded entity’s name on line 2.)',
  linha2: '2 Business name/disregarded entity name, if different from above.',
  linha3a: '3a Check the appropriate box for federal tax classification of the entity/individual whose name is entered on line 1. Check only one of the following seven boxes.',
  llc: 'LLC. Enter the tax classification (C = C corporation, S = S corporation, P = Partnership)',
  notaLlc: 'Note: Check the “LLC” box above and, in the entry space, enter the appropriate code (C, S, or P) for the tax classification of the LLC, unless it is a disregarded entity. A disregarded entity should instead check the appropriate box for the tax classification of its owner.',
  outra: 'Other (see instructions)',
  linha3b: '3b If on line 3a you checked “Partnership” or “Trust/estate,” or checked “LLC” and entered “P” as its tax classification, and you are providing this form to a partnership, trust, or estate in which you have an ownership interest, check this box if you have any foreign partners, owners, or beneficiaries.',
  linha4: '4 Exemptions (codes apply only to certain entities, not individuals):',
  isencao: 'Exempt payee code (if any)',
  fatca: 'Exemption from Foreign Account Tax Compliance Act (FATCA) reporting code (if any)',
  fatcaNota: '(Applies to accounts maintained outside the United States.)',
  linha5: '5 Address (number, street, and apt. or suite no.)',
  linha6: '6 City, state, and ZIP code',
  linha7: '7 List account number(s) here (optional)',
  solicitante: 'Requester’s name and address (optional)',
  parte1: 'Part I — Taxpayer Identification Number (TIN)',
  parte1Texto: 'Enter your TIN in the appropriate box. The TIN provided must match the name given on line 1 to avoid backup withholding. For individuals, this is generally your social security number (SSN). However, for a resident alien, sole proprietor, or disregarded entity, see the instructions for Part I. For other entities, it is your employer identification number (EIN).',
  ssn: 'Social security number',
  ein: 'Employer identification number',
  parte2: 'Part II — Certification',
  assine: 'Sign Here — Signature of U.S. person',
  data: 'Date',
} as const

/** Parte II, como no formulário em papel (Announcement 98-27). */
export const CERTIFICACAO_W9 = [
  'Under penalties of perjury, I certify that:',
  '1. The number shown on this form is my correct taxpayer identification number (or I am waiting for a number to be issued to me); and',
  '2. I am not subject to backup withholding because (a) I am exempt from backup withholding, or (b) I have not been notified by the Internal Revenue Service (IRS) that I am subject to backup withholding as a result of a failure to report all interest or dividends, or (c) the IRS has notified me that I am no longer subject to backup withholding; and',
  '3. I am a U.S. citizen or other U.S. person (defined below); and',
  '4. The FATCA code(s) entered on this form (if any) indicating that I am exempt from FATCA reporting is correct.',
].join('\n')

export const INSTRUCOES_DA_CERTIFICACAO = 'Certification instructions. You must cross out item 2 above if you have been notified by the IRS that you are currently subject to backup withholding because you have failed to report all interest and dividends on your tax return. For real estate transactions, item 2 does not apply. For mortgage interest paid, acquisition or abandonment of secured property, cancellation of debt, contributions to an individual retirement arrangement (IRA), and, generally, payments other than interest and dividends, you are not required to sign the certification, but you must provide your correct TIN.'

export const DEFINICAO_DE_PESSOA_DOS_EUA = 'Definition of a U.S. person. For federal tax purposes, you are considered a U.S. person if you are: an individual who is a U.S. citizen or U.S. resident alien; a partnership, corporation, company, or association created or organized in the United States or under the laws of the United States; an estate (other than a foreign estate); or a domestic trust (as defined in Regulations section 301.7701-7).'

/** O que a pessoa declara ao assinar no link (Announcement 2026-20 e E-SIGN). */
export const DECLARACAO_ELETRONICA = 'Electronic signature. By typing my name below and selecting “Sign and submit”, I sign this Form W-9 electronically, under penalties of perjury, and agree that my electronic signature has the same effect as a handwritten signature (E-SIGN Act, 15 U.S.C. 7001; Massachusetts Uniform Electronic Transactions Act, M.G.L. c. 110G). I am the person named on line 1, or I am authorized to sign this form on its behalf. My signature is the last entry of this form.'

/** O texto exato que se assina: é dele que se tira o sha256 (lib/w9-prova.ts). */
export function textoAssinadoDoW9(): string {
  return [CERTIFICACAO_W9, INSTRUCOES_DA_CERTIFICACAO, DEFINICAO_DE_PESSOA_DOS_EUA, DECLARACAO_ELETRONICA].join('\n\n')
}

/** Resumo informativo da Parte II. Vale o texto em inglês. */
export const RESUMO_DA_CERTIFICACAO: Record<Idioma, string> = {
  en: '',
  pt: 'Resumo informativo (vale o texto em inglês): você declara, sob pena de perjúrio, que (1) o número informado é o seu número fiscal correto; (2) você não está sujeito à retenção reserva (backup withholding) — se o IRS avisou que está, marque a caixa da retenção; (3) você é cidadão ou residente dos EUA, ou entidade americana; e (4) o código FATCA, se houver, está correto.',
  es: 'Resumen informativo (vale el texto en inglés): usted declara, bajo pena de perjurio, que (1) el número indicado es su número de identificación fiscal correcto; (2) no está sujeto a la retención adicional (backup withholding) — si el IRS le avisó que lo está, marque la casilla de retención; (3) es ciudadano o residente de EE. UU., o una entidad estadounidense; y (4) el código FATCA, si lo hay, es correcto.',
}

/** A ajuda de cada campo, na língua de quem preenche (o rótulo fica em inglês, como no papel). */
export const AJUDA_W9: Record<Idioma, Record<string, string>> = {
  en: {
    linha1: 'Your name as shown on your income tax return. A sole proprietor or single-member LLC: the owner’s name here and the business name on line 2.',
    linha2: 'Only if the business name is different from line 1.',
    linha3a: 'A single-member LLC that is disregarded checks the box of its owner (usually “Individual/sole proprietor”).',
    linha4: 'Most people and small businesses leave both codes blank.',
    tin: 'Individuals and sole proprietors: SSN or ITIN (or the business EIN). Corporations, partnerships and LLCs taxed as such: EIN.',
    retencao: 'Check ONLY if the IRS notified you that you are currently subject to backup withholding. This crosses out item 2.',
    assinatura: 'Type your full name. This is your signature.',
  },
  pt: {
    linha1: 'Seu nome como aparece na declaração de imposto. Empresa individual ou LLC de um sócio só: o nome do dono aqui e o da empresa na linha 2.',
    linha2: 'Só se o nome da empresa for diferente da linha 1.',
    linha3a: 'LLC de um sócio só (disregarded) marca a caixa do dono — em geral “Individual/sole proprietor”.',
    linha4: 'Pessoa física e empresa pequena deixam os dois códigos em branco.',
    tin: 'Pessoa física e empresa individual: SSN ou ITIN (ou o EIN da empresa). Corporação, sociedade e LLC tributada como tal: EIN.',
    retencao: 'Marque SÓ se o IRS avisou que você está sujeito à retenção reserva (backup withholding). Isso risca o item 2.',
    assinatura: 'Digite o seu nome completo. Esta é a sua assinatura.',
  },
  es: {
    linha1: 'Su nombre como aparece en su declaración de impuestos. Negocio individual o LLC de un solo dueño: el nombre del dueño aquí y el del negocio en la línea 2.',
    linha2: 'Solo si el nombre del negocio es distinto de la línea 1.',
    linha3a: 'Una LLC de un solo dueño (disregarded) marca la casilla de su dueño — normalmente “Individual/sole proprietor”.',
    linha4: 'Las personas y los negocios pequeños dejan ambos códigos en blanco.',
    tin: 'Personas y negocios individuales: SSN o ITIN (o el EIN del negocio). Corporaciones, sociedades y LLC tributadas como tales: EIN.',
    retencao: 'Marque SOLO si el IRS le avisó que está sujeto a la retención adicional (backup withholding). Esto tacha el punto 2.',
    assinatura: 'Escriba su nombre completo. Esta es su firma.',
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

/** O que a tela e o relatório mostram: só os 4 últimos dígitos. */
export function tinMascarado(tipo: TipoDeTin, final4: string): string {
  const f = String(final4 || '').replace(/\D/g, '').slice(-4).padStart(4, '•')
  return tipo === 'ein' ? `EIN **-***${f}` : `SSN ***-**-${f}`
}

/**
 * Ver o número INTEIRO (na tela ou no impresso) e anular um W-9: sócio e
 * gerente, por NÍVEL — não é chave de `perms` e não se concede a uma pessoa.
 * Pedir o W-9 e digitar o de papel é de quem abre o cliente.
 */
export function podeRevelarW9(nivel: unknown): boolean {
  return nivel === 'owner' || nivel === 'manager'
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
  | 'assinatura' | 'autoridade' | 'data' | 'data_futura'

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
    assinatura: 'Type your full name to sign.',
    autoridade: 'Confirm that you are the person on line 1, or authorized to sign for it.',
    data: 'Enter the date of the signature (MM/DD/YYYY).',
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
    assinatura: 'Digite o seu nome completo para assinar.',
    autoridade: 'Confirme que você é a pessoa da linha 1, ou que pode assinar por ela.',
    data: 'Informe a data da assinatura (MM/DD/YYYY).',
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
    assinatura: 'Escriba su nombre completo para firmar.',
    autoridade: 'Confirme que usted es la persona de la línea 1, o que puede firmar por ella.',
    data: 'Indique la fecha de la firma (MM/DD/YYYY).',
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
  | { ok: true; dados: DadosDoW9; assinatura: string | null; dataDoPapel: string | null; avisos: { codigo: CodigoDoAviso; texto: string }[] }
  | { ok: false; erros: { codigo: CodigoDoErro; texto: string }[] }

/**
 * O que veio do formulário vira um W-9 — ou a lista do que falta, na língua
 * de quem preenche. A MESMA função na página (antes de enviar), na rota
 * pública e na rota da equipe.
 *
 * origem 'link': a assinatura (o nome digitado) e a confirmação de que a
 *   pessoa é a da linha 1 são obrigatórias; a data é a do servidor.
 * origem 'equipe': o W-9 veio em papel — não há assinatura digitada, e a
 *   data do papel (a da assinatura, ou a do recebimento se veio sem data) é
 *   obrigatória e não passa de `hoje`. É só uma DATA: gravada como instante,
 *   a meia-noite UTC cairia no dia anterior em Malden.
 */
export function validarW9(entrada: any, opts: { origem: 'link' | 'equipe'; lang?: Idioma; hoje?: string }): ValidacaoDoW9 {
  const lang = opts.lang || 'en'
  const e = entrada || {}
  const erros: CodigoDoErro[] = []
  const falta = (c: CodigoDoErro) => { if (!erros.includes(c)) erros.push(c) }

  const nome = texto(e.nome), nomeEmpresa = texto(e.nomeEmpresa)
  const outraClassificacao = texto(e.outraClassificacao)
  const endereco = texto(e.endereco), cidadeEstadoCep = texto(e.cidadeEstadoCep), numerosConta = texto(e.numerosConta)
  for (const v of [nome, nomeEmpresa, outraClassificacao, endereco, cidadeEstadoCep, numerosConta, texto(e.assinatura)]) {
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

  let assinatura: string | null = null
  let dataDoPapel: string | null = null
  if (opts.origem === 'link') {
    assinatura = texto(e.assinatura)
    if (!/\p{L}.*\p{L}/u.test(assinatura)) falta('assinatura')
    if (e.autoridade !== true) falta('autoridade')
  } else {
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
    assinatura, dataDoPapel,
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
  /** O instante da assinatura eletrônica (origem 'link'). */
  assinado_em?: string | null
  /** A data do W-9 em papel (origem 'equipe'), AAAA-MM-DD. */
  data_do_papel?: string | null
  anulado_em?: string | null
}

/** Quando o W-9 foi assinado: o instante do link, ou o meio-dia (UTC) da data do papel. */
function quandoAssinou(r: RegistroDoW9): number {
  if (r.assinado_em) {
    const a = instante(r.assinado_em)
    if (Number.isFinite(a)) return a
  }
  if (r.data_do_papel && DATA.test(String(r.data_do_papel))) return instante(`${r.data_do_papel}T12:00:00Z`)
  return instante(r.criado_em)
}

/**
 * O W-9 que vale entre os do mesmo prestador: o anulado não conta; vale o
 * assinado por ÚLTIMO (pelo instante — o W-9 em papel de 2023 digitado hoje
 * não passa na frente do eletrônico de 2026); empate pelo gravado por último,
 * e depois pelo id, para a escolha não depender da ordem da leitura.
 */
export function w9Atual<T extends RegistroDoW9>(registros: T[]): T | null {
  let melhor: T | null = null
  for (const r of registros || []) {
    if (r.anulado_em) continue
    if (!melhor) { melhor = r; continue }
    const a = quandoAssinou(r), b = quandoAssinou(melhor)
    if (a > b) { melhor = r; continue }
    if (a < b) continue
    const c = instante(r.criado_em), d = instante(melhor.criado_em)
    if (c > d || (c === d && String(r.id) > String(melhor.id))) melhor = r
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

// ── O link ─────────────────────────────────────────────────────────────────

export const MOTIVO_RECEBIDO = 'w9 recebido'
export const MOTIVO_SUBSTITUIDO = 'substituido por um link novo'

export type SituacaoDoLinkW9 = 'valido' | 'inexistente' | 'recebido' | 'encerrado' | 'expirado'

/**
 * O link ainda abre o formulário? A primeira resposta que serve: não existe ·
 * já trouxe um W-9 (um W-9 por link — corrigir é pedir outro) · foi
 * encerrado (outro no lugar) · venceu. Data que não se lê é vencida.
 */
export function situacaoDoLinkW9(
  link: { expira_em: string; encerrado_em?: string | null; motivo_encerramento?: string | null } | null | undefined,
  agora: Date, jaTemW9DoLink = false,
): SituacaoDoLinkW9 {
  if (!link) return 'inexistente'
  if (jaTemW9DoLink || (link.encerrado_em && link.motivo_encerramento === MOTIVO_RECEBIDO)) return 'recebido'
  if (link.encerrado_em) return 'encerrado'
  if (!(instante(link.expira_em) > agora.getTime())) return 'expirado'
  return 'valido'
}

/** O endereço do link: o idioma vai na consulta (não é segredo), o token depois do `#`. */
export function urlDoW9(base: string, token: string, lang: Idioma = 'en'): string {
  const b = String(base || '').replace(/\/+$/, '')
  return `${b}/w9${lang !== 'en' ? `?lang=${lang}` : ''}#${token}`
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
  criado_em: string
  origem: 'link' | 'equipe' | string
}

export type SituacaoDoPrestador = 'arquivado' | 'pedido' | 'vencido' | 'falta'

/** MM/DD/YYYY do dia do instante, no fuso do escritório. */
function diaDoInstante(iso: string | null | undefined): string {
  const t = instante(iso)
  if (!Number.isFinite(t)) return ''
  const p = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(t))
  const v = (k: string) => p.find(x => x.type === k)?.value || ''
  return `${v('month')}/${v('day')}/${v('year')}`
}

/** A data do W-9: a do papel, tal como está, ou o dia (em Malden) da assinatura eletrônica. */
export function dataDoW9(r: { assinado_em?: string | null; data_do_papel?: string | null; criado_em: string }): string {
  const p = String(r.data_do_papel || '')
  if (DATA.test(p)) return `${p.slice(5, 7)}/${p.slice(8, 10)}/${p.slice(0, 4)}`
  return diaDoInstante(r.assinado_em || r.criado_em)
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
export function resumoDoW9(p: {
  atual: W9NoRelatorio | null
  link: { expira_em: string; criado_em: string } | null
  agora: Date
}): { situacao: SituacaoDoPrestador; texto: string; curto: string; detalhe: string; notas: string[] } {
  const notas: string[] = []
  if (p.atual) {
    const a = p.atual
    const legal = [a.nome, a.nome_empresa].map(x => String(x || '').trim()).filter(Boolean).join(' / ')
    if (ehCorporacao(a.classificacao, a.llc_tipo)) notas.push('Corporation: generally exempt from 1099-NEC/MISC, except attorney fees and medical and health care payments.')
    if (a.retencao_backup) notas.push('Subject to backup withholding (item 2 crossed out): withhold 24%.')
    const curto = '✓ W-9 on file'
    const detalhe = `${tinMascarado(a.tin_tipo, a.tin_final)} · ${a.origem === 'link' ? 'signed electronically' : 'paper'} ${dataDoW9(a)}${legal ? ` · ${legal}` : ''}`
    return { situacao: 'arquivado', texto: `${curto} · ${detalhe}`, curto, detalhe, notas }
  }
  if (p.link) {
    const pedido = diaDoInstante(p.link.criado_em), fim = diaDoInstante(p.link.expira_em)
    if (instante(p.link.expira_em) > p.agora.getTime()) {
      return { situacao: 'pedido', texto: `Requested ${pedido} · link valid until ${fim}`, curto: 'W-9 requested', detalhe: `${pedido} · link valid until ${fim}`, notas }
    }
    return { situacao: 'vencido', texto: `Requested ${pedido} · link expired ${fim}`, curto: '⚠️ Request expired', detalhe: `requested ${pedido} · link expired ${fim}: request again`, notas }
  }
  return { situacao: 'falta', texto: 'No W-9 on file', curto: 'No W-9 on file', detalhe: 'open to request it by a personal link', notas }
}

/** O carimbo da assinatura eletrônica (Announcement 2026-20): nome, data e hora, e a declaração. */
export function carimboDaAssinatura(p: { assinatura: string; assinadoEm: string; ip?: string | null }): string {
  const t = instante(p.assinadoEm)
  const quando = Number.isFinite(t)
    ? new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZoneName: 'short' }).format(new Date(t))
    : String(p.assinadoEm || '')
  return `Electronically signed by ${String(p.assinatura || '').trim()} on ${quando}${p.ip ? ` from IP ${p.ip}` : ''}, through a personal link sent by Peace on Tax Corp.`
}

// ── O e-mail do pedido ─────────────────────────────────────────────────────

/** O texto do e-mail que leva o link (sem HTML: quem monta o e-mail escapa). */
export function textoDoPedidoW9(lang: Idioma, solicitante: string): { assunto: string; paragrafos: string[]; botao: string } {
  const quem = String(solicitante || '').trim() || 'Our client'
  if (lang === 'pt') return {
    assunto: `Form W-9 solicitado por ${quem}`,
    paragrafos: [
      `${quem} trabalha com a Peace on Tax no bookkeeping e nas obrigações fiscais, e nos pediu o seu Form W-9 (o cadastro do seu número fiscal para o 1099).`,
      'Leva uns 3 minutos e não precisa de conta nem senha. O link é pessoal, vale 30 dias e serve para um envio só. O número fica guardado criptografado.',
    ],
    botao: 'Preencher o Form W-9',
  }
  if (lang === 'es') return {
    assunto: `Form W-9 solicitado por ${quem}`,
    paragrafos: [
      `${quem} trabaja con Peace on Tax en su contabilidad y obligaciones fiscales, y nos pidió su Form W-9 (el registro de su número fiscal para el 1099).`,
      'Toma unos 3 minutos y no necesita cuenta ni contraseña. El enlace es personal, vale 30 días y sirve para un solo envío. El número se guarda cifrado.',
    ],
    botao: 'Completar el Form W-9',
  }
  return {
    assunto: `Form W-9 requested by ${quem}`,
    paragrafos: [
      `${quem} works with Peace on Tax for its bookkeeping and tax filings, and asked us to collect your Form W-9 (Request for Taxpayer Identification Number and Certification).`,
      'It takes about 3 minutes; no account or password needed. The link is personal, valid for 30 days and good for one submission. Your number is stored encrypted.',
    ],
    botao: 'Fill out Form W-9',
  }
}
