// testes/w9.mts — o Form W-9 do prestador (lib/w9.ts, lib/w9-prova.ts e lib/w9-impresso.ts)
//
// Decisão do sócio (12/2026): na tabela do 1099, um link para o W-9 do
// prestador, que o DONO DA EMPRESA (ou a equipe) preenche no modelo do IRS,
// imprime para o prestador assinar e salva — o W-9 fica guardado para os 1099
// dos anos seguintes. Aqui: o número fiscal (o que se recusa e o que só se
// avisa), o formulário, qual W-9 vale, a célula do 1099, o sha256 do texto e
// do documento, e a FOLHA no modelo do IRS (o que se digita sai escapado, o
// número guardado sai mascarado, a assinatura sai em branco).

import {
  validarTin, digitosDoTin, tinFormatado, tinMascarado, tinDigitado, finalDoTin, validarW9, ehCorporacao, cabe3b,
  w9Atual, w9sAtuaisPorChave, resumoDoW9, carimboDaAssinatura, assinadoPeloPrestador, chaveDoPrestadorW9,
  textoAssinadoDoW9, CERTIFICACAO_W9, INSTRUCOES_DA_CERTIFICACAO, DEFINICAO_DE_PESSOA_DOS_EUA, CLASSIFICACOES,
  idiomaDoW9, textoDoErro, dataValidaDoW9, dataDoW9, VERSAO_DO_TEXTO_W9, AJUDA_W9, RESUMO_DA_CERTIFICACAO,
  TELA_W9, ROTULOS_W9, ROTULO_DA_CLASSIFICACAO, podeRevelarW9, impressaoInteira, linhaDaTrilhaW9,
} from '../lib/w9.ts'
import { shaDoTextoW9, sha256, canonicoDoW9, shaDoDocumentoW9, CAMPOS_DO_DOCUMENTO_W9, CAMPOS_ACRESCENTADOS_W9 } from '../lib/w9-prova.ts'
import {
  camposDoFormulario, camposDaLinha, assinaturaDaLinha, linhasDoSolicitante, folhaDoW9, htmlDoW9,
  htmlDoFormularioPreenchido, CSS_DA_FOLHA_W9, CSS_DO_W9,
} from '../lib/w9-impresso.ts'
import { escaparHtml } from '../lib/relatorio-barra.ts'
import { chaveDoPrestador } from '../lib/relatorio-1099.ts'

let passou = 0, falhou = 0
const eq = (n: string, a: any, b: any) => {
  JSON.stringify(a) === JSON.stringify(b) ? passou++
    : (falhou++, console.log('FALHOU:', n, '\n  obtido:', JSON.stringify(a), '\n  esperado:', JSON.stringify(b)))
}
const ok = (n: string, c: any) => c ? passou++ : (falhou++, console.log('FALHOU:', n))

// ── O número fiscal ────────────────────────────────────────────────────────
const tin = (t: any, n: any) => validarTin(t, n)
eq('SSN comum passa', tin('ssn', '123-45-6780'), { ok: true, tin: '123456780', tipo: 'ssn', itin: false, avisos: [] })
eq('EIN comum passa', tin('ein', '12-3456789'), { ok: true, tin: '123456789', tipo: 'ein', itin: false, avisos: ['tin_sequencia'] })
eq('EIN de prefixo do IRS sem aviso', tin('ein', '04-1234567'), { ok: true, tin: '041234567', tipo: 'ein', itin: false, avisos: [] })
eq('espaço, hífen e ponto saem', digitosDoTin(' 123 45.6789 '), '123456789')
eq('travessão do Word também sai', digitosDoTin('123–45—6789'), '123456789')
eq('tipo ausente recusa', tin(undefined, '123456780'), { ok: false, codigo: 'tin_tipo' })
eq('tipo inventado recusa', tin('itin', '912706789'), { ok: false, codigo: 'tin_tipo' })
eq('8 dígitos recusa', tin('ssn', '12345678'), { ok: false, codigo: 'tin_formato' })
eq('10 dígitos recusa', tin('ein', '1234567890'), { ok: false, codigo: 'tin_formato' })
eq('letra não se descarta: recusa', tin('ssn', '12345678O'), { ok: false, codigo: 'tin_formato' })
eq('vazio recusa', tin('ssn', ''), { ok: false, codigo: 'tin_formato' })
eq('SSN área 000 nunca existe', tin('ssn', '000-12-3456'), { ok: false, codigo: 'tin_estrutura' })
eq('SSN área 666 nunca existe', tin('ssn', '666-12-3456'), { ok: false, codigo: 'tin_estrutura' })
eq('SSN grupo 00 nunca existe', tin('ssn', '123-00-4567'), { ok: false, codigo: 'tin_estrutura' })
eq('SSN série 0000 nunca existe', tin('ssn', '123-45-0000'), { ok: false, codigo: 'tin_estrutura' })
eq('EIN prefixo 00 nunca existe', tin('ein', '00-1234567'), { ok: false, codigo: 'tin_estrutura' })
eq('EIN de prefixo que o IRS não usa: AVISA, não recusa', tin('ein', '07-1234567'), { ok: true, tin: '071234567', tipo: 'ein', itin: false, avisos: ['ein_prefixo'] })
for (const p of ['07', '08', '09', '17', '18', '19', '28', '29', '49', '69', '70', '78', '79', '89', '96', '97']) {
  const r = tin('ein', `${p}1234560`)
  ok(`EIN prefixo ${p}: aviso`, r.ok && (r as any).avisos.includes('ein_prefixo'))
}
for (const p of ['01', '06', '10', '16', '20', '27', '30', '31', '48', '50', '65', '68', '71', '77', '80', '88', '90', '95', '98', '99']) {
  const r = tin('ein', `${p}1234560`)
  ok(`EIN prefixo ${p}: sem aviso`, r.ok && !(r as any).avisos.includes('ein_prefixo'))
}
eq('ITIN (começa com 9, grupo 70) passa', tin('ssn', '912-70-1234'), { ok: true, tin: '912701234', tipo: 'ssn', itin: true, avisos: [] })
for (const g of ['50', '65', '70', '88', '90', '92', '94', '99']) {
  const r = tin('ssn', `912${g}1234`)
  ok(`ITIN grupo ${g}: sem aviso`, r.ok && (r as any).itin && !(r as any).avisos.length)
}
for (const g of ['01', '49', '66', '69', '89', '93']) {
  const r = tin('ssn', `912${g}1234`)
  ok(`ITIN grupo ${g}: aviso (não recusa)`, r.ok && (r as any).avisos.includes('itin_grupo'))
}
ok('todos iguais: aviso', (tin('ssn', '111111111') as any).avisos.includes('tin_repetido'))
ok('sequência: aviso', (tin('ssn', '123456789') as any).avisos.includes('tin_sequencia'))
eq('formatado: SSN', tinFormatado('ssn', '123456780'), '123-45-6780')
eq('formatado: EIN', tinFormatado('ein', '041234567'), '04-1234567')
eq('mascarado: SSN', tinMascarado('ssn', '6780'), 'SSN ***-**-6780')
eq('mascarado: EIN', tinMascarado('ein', '4567'), 'EIN **-***4567')
eq('mascarado: final curto não vaza nada a mais', tinMascarado('ssn', '80'), 'SSN ***-**-••80')
eq('final: os 4 últimos', finalDoTin('12-3456789'), '6789')

// Varredura: nenhum número com estrutura impossível passa, e o formatado volta aos mesmos dígitos.
let impossivelPassou = 0, idaEVolta = 0
for (let k = 0; k < 4000; k++) {
  const d = String(Math.floor(Math.random() * 1e9)).padStart(9, '0')
  const tipo = k % 2 ? 'ssn' : 'ein'
  const r = validarTin(tipo, d)
  const impossivel = tipo === 'ssn'
    ? (d.slice(0, 3) === '000' || d.slice(0, 3) === '666' || d.slice(3, 5) === '00' || d.slice(5) === '0000')
    : d.slice(0, 2) === '00'
  if (impossivel && r.ok) impossivelPassou++
  if (!impossivel && (!r.ok || digitosDoTin(tinFormatado(tipo as any, d)) !== d)) idaEVolta++
}
eq('varredura: número impossível nunca passa', impossivelPassou, 0)
eq('varredura: o possível passa e o formatado volta aos mesmos dígitos', idaEVolta, 0)

// O número enquanto se digita: só dígitos, até 9, com os hífens do formulário.
eq('digitando SSN: 3 dígitos sem hífen', tinDigitado('ssn', '123'), '123')
eq('digitando SSN: o 4º dígito ganha o hífen', tinDigitado('ssn', '1234'), '123-4')
eq('digitando SSN: completo', tinDigitado('ssn', '123456789'), '123-45-6789')
eq('digitando SSN: colado com espaços', tinDigitado('ssn', '123 45 6789'), '123-45-6789')
eq('digitando SSN: o 10º dígito não entra', tinDigitado('ssn', '1234567890'), '123-45-6789')
eq('digitando EIN: 2 dígitos sem hífen', tinDigitado('ein', '12'), '12')
eq('digitando EIN: completo', tinDigitado('ein', '123456789'), '12-3456789')
eq('digitando EIN: colado no formato do SSN', tinDigitado('ein', '123-45-6789'), '12-3456789')
eq('digitando: letra não entra', tinDigitado('ssn', '12a3'), '123')
eq('digitando: apagou tudo fica vazio', tinDigitado('ein', '-'), '')
eq('digitando: nulo fica vazio', tinDigitado('ssn', null), '')
let digitadoQueNaoValida = 0
for (let k = 0; k < 2000; k++) {
  const d = String(Math.floor(Math.random() * 1e9)).padStart(9, '0')
  const tipo = k % 2 ? 'ssn' : 'ein'
  // O formato da tela volta aos mesmos dígitos que a validação lê.
  if (digitosDoTin(tinDigitado(tipo as any, d)) !== d) digitadoQueNaoValida++
}
eq('varredura: o que a tela formata volta aos mesmos 9 dígitos', digitadoQueNaoValida, 0)

// ── O formulário ───────────────────────────────────────────────────────────
// Quem preenche é o pagador; ele só diz se o prestador já assinou (e quando).
const base = {
  nome: 'Maria da Silva', nomeEmpresa: '', classificacao: 'individual', llcTipo: '', outraClassificacao: '',
  sociosEstrangeiros: false, codigoIsencao: '', codigoFatca: '', endereco: '10 Main St, Apt 2',
  cidadeEstadoCep: 'Malden, MA 02148', numerosConta: '', tinTipo: 'ssn', tin: '123-45-6780', retencaoBackup: false,
}
const v = (e: any, lang: any = 'en') => validarW9(e, { lang, hoje: '2026-12-17' })
const codigos = (r: any) => r.ok ? [] : r.erros.map((x: any) => x.codigo)

const r0 = v(base)
ok('formulário completo passa', r0.ok)
eq('o número vai só com os dígitos', (r0 as any).dados.tin, '123456780')
eq('sem dizer nada: o prestador ainda não assinou', [(r0 as any).papelAssinado, (r0 as any).dataDoPapel], [false, null])
eq('sem aviso no caso comum', (r0 as any).avisos, [])
eq('espaços repetidos e nas pontas saem', (v({ ...base, nome: '  Maria   da  Silva ' }) as any).dados.nome, 'Maria da Silva')
ok('a assinatura digitada não existe mais: o que sobra no corpo é ignorado', v({ ...base, assinatura: '', autoridade: false }).ok)

eq('nome vazio', codigos(v({ ...base, nome: '   ' })), ['nome'])
eq('nome só com número', codigos(v({ ...base, nome: '12345' })), ['nome'])
eq('classificação inventada', codigos(v({ ...base, classificacao: 'sole_prop' })), ['classificacao'])
eq('LLC sem C/S/P', codigos(v({ ...base, classificacao: 'llc' })), ['llc'])
eq('LLC com X', codigos(v({ ...base, classificacao: 'llc', llcTipo: 'x' })), ['llc'])
ok('LLC com "s" minúsculo vira S', (v({ ...base, classificacao: 'llc', llcTipo: 's', tinTipo: 'ein', tin: '04-1234567' }) as any).dados.llcTipo === 'S')
eq('LLC: o tipo não fica em quem não é LLC', (v({ ...base, llcTipo: 'C' }) as any).dados.llcTipo, null)
eq('Other sem descrição', codigos(v({ ...base, classificacao: 'outra' })), ['outra'])
ok('Other com descrição passa', v({ ...base, classificacao: 'outra', outraClassificacao: 'Nonprofit association' }).ok)
eq('descrição de Other não fica em quem não é Other', (v({ ...base, outraClassificacao: 'x' }) as any).dados.outraClassificacao, '')
eq('3b em pessoa física recusa', codigos(v({ ...base, sociosEstrangeiros: true })), ['socios'])
ok('3b em sociedade passa', v({ ...base, classificacao: 'partnership', tinTipo: 'ein', tin: '04-1234567', sociosEstrangeiros: true }).ok)
ok('3b em LLC tributada como sociedade passa', v({ ...base, classificacao: 'llc', llcTipo: 'P', tinTipo: 'ein', tin: '04-1234567', sociosEstrangeiros: true }).ok)
eq('3b em LLC tributada como C recusa', codigos(v({ ...base, classificacao: 'llc', llcTipo: 'C', tinTipo: 'ein', tin: '04-1234567', sociosEstrangeiros: true })), ['socios'])
eq('3b só vale com true de verdade', (v({ ...base, classificacao: 'partnership', tinTipo: 'ein', tin: '04-1234567', sociosEstrangeiros: 'true' }) as any).dados.sociosEstrangeiros, false)
for (const c of ['1', '5', '9', '10', '13']) ok(`código de isenção ${c} passa`, v({ ...base, codigoIsencao: c }).ok)
for (const c of ['0', '14', '05', 'A', '1a']) eq(`código de isenção ${c} recusa`, codigos(v({ ...base, codigoIsencao: c })), ['isencao'])
eq('FATCA minúsculo vira maiúsculo', (v({ ...base, codigoFatca: 'c' }) as any).dados.codigoFatca, 'C')
for (const c of ['N', 'Z', '1', 'AB']) eq(`FATCA ${c} recusa`, codigos(v({ ...base, codigoFatca: c })), ['fatca'])
eq('sem endereço', codigos(v({ ...base, endereco: '' })), ['endereco'])
eq('sem cidade', codigos(v({ ...base, cidadeEstadoCep: '02148' })), ['cidade'])
eq('campo longo demais', codigos(v({ ...base, endereco: 'x'.repeat(201) })), ['tamanho'])
eq('número errado entra na lista', codigos(v({ ...base, tin: '000-12-3456' })), ['tin_estrutura'])
eq('sem escolher SSN nem EIN', codigos(v({ ...base, tinTipo: '' })), ['tin_tipo'])
eq('vários erros de uma vez, sem repetir', codigos(v({ ...base, nome: '', endereco: '', tin: '1' })), ['nome', 'endereco', 'tin_formato'])
eq('retenção só com true de verdade', (v({ ...base, retencaoBackup: 'yes' }) as any).dados.retencaoBackup, false)
ok('retenção marcada fica', (v({ ...base, retencaoBackup: true }) as any).dados.retencaoBackup === true)

// O prestador já assinou: a data da assinatura é obrigatória e não passa de hoje.
const assinado = { ...base, papelAssinado: true, dataDoPapel: '2026-03-14' }
const ra = v(assinado, 'pt')
ok('assinado com a data passa', ra.ok)
eq('assinado: a data fica como DATA', [(ra as any).papelAssinado, (ra as any).dataDoPapel], [true, '2026-03-14'])
eq('assinado sem data', codigos(v({ ...assinado, dataDoPapel: '' })), ['data'])
eq('assinado com data impossível', codigos(v({ ...assinado, dataDoPapel: '2026-02-30' })), ['data'])
eq('assinado com data no formato da tela', codigos(v({ ...assinado, dataDoPapel: '03/14/2026' })), ['data'])
eq('assinado com data depois de hoje', codigos(v({ ...assinado, dataDoPapel: '2026-12-18' })), ['data_futura'])
ok('assinado com a data de hoje passa', v({ ...assinado, dataDoPapel: '2026-12-17' }).ok)
eq('"assinado" só com true de verdade', (v({ ...base, papelAssinado: 'true', dataDoPapel: '2026-03-14' }) as any).papelAssinado, false)
eq('ainda não assinou: a data mandada NÃO se grava (seria uma assinatura que não houve)', (v({ ...base, papelAssinado: false, dataDoPapel: '2026-03-14' }) as any).dataDoPapel, null)
ok('data válida: ano bissexto', dataValidaDoW9('2024-02-29') && !dataValidaDoW9('2025-02-29'))

// Avisos: não impedem.
const rEnt = v({ ...base, classificacao: 'c_corp' })
ok('corporação com SSN: passa com aviso', rEnt.ok && (rEnt as any).avisos.some((a: any) => a.codigo === 'ssn_em_entidade'))
ok('Other com SSN: sem aviso de entidade', !(v({ ...base, classificacao: 'outra', outraClassificacao: 'x' }) as any).avisos.length)
const rCep = v({ ...base, cidadeEstadoCep: 'Malden, MA' })
ok('sem ZIP: passa com aviso', rCep.ok && (rCep as any).avisos.some((a: any) => a.codigo === 'cep'))
ok('ZIP+4 conta como ZIP', !(v({ ...base, cidadeEstadoCep: 'Malden, MA 02148-1234' }) as any).avisos.length)

// Idiomas: o erro sai na língua de quem preenche, e todas as chaves existem nas três.
ok('erro em português', (v({ ...base, nome: '' }, 'pt') as any).erros[0].texto.startsWith('Linha 1'))
ok('erro em espanhol', (v({ ...base, nome: '' }, 'es') as any).erros[0].texto.startsWith('Línea 1'))
eq('idioma: pt-BR vira pt', idiomaDoW9('pt-BR'), 'pt')
eq('idioma: desconhecido vira en', idiomaDoW9('fr'), 'en')
let faltaTexto = 0
for (const l of ['pt', 'es', 'en'] as const) {
  for (const c of ['nome', 'classificacao', 'llc', 'outra', 'socios', 'endereco', 'cidade', 'tin_tipo', 'tin_formato', 'tin_estrutura', 'isencao', 'fatca', 'tamanho', 'data', 'data_futura'] as const) {
    if (!textoDoErro(c, l)) faltaTexto++
  }
  if (Object.keys(AJUDA_W9[l]).sort().join() !== Object.keys(AJUDA_W9.en).sort().join()) faltaTexto++
  if (Object.keys(TELA_W9[l]).sort().join() !== Object.keys(TELA_W9.pt).sort().join()) { faltaTexto++; console.log('  TELA_W9 sem as mesmas chaves em', l) }
  for (const [k, t] of Object.entries(TELA_W9[l])) if (!String(t).trim()) { faltaTexto++; console.log('  TELA_W9 vazio:', l, k) }
}
eq('toda mensagem existe nas três línguas (erros, ajuda e a tela)', faltaTexto, 0)
ok('resumo da certificação em pt e es', RESUMO_DA_CERTIFICACAO.pt.includes('perjúrio') && RESUMO_DA_CERTIFICACAO.es.includes('perjurio'))
ok('o resumo diz que quem assina é o prestador, nas três línguas',
  RESUMO_DA_CERTIFICACAO.pt.includes('prestador') && RESUMO_DA_CERTIFICACAO.es.includes('proveedor') && RESUMO_DA_CERTIFICACAO.en.includes('payee'))
ok('a tela nunca promete assinatura eletrônica', Object.values(TELA_W9).every(t => !Object.values(t).some(x => /assinatura eletr|firma electr|electronic signature/i.test(String(x)))))

// Corporação e 3b.
eq('corporação: C, S e LLC C/S', [ehCorporacao('c_corp'), ehCorporacao('s_corp'), ehCorporacao('llc', 'C'), ehCorporacao('llc', 'S')], [true, true, true, true])
eq('não corporação: pessoa, sociedade, LLC P, Other', [ehCorporacao('individual'), ehCorporacao('partnership'), ehCorporacao('llc', 'P'), ehCorporacao('outra')], [false, false, false, false])
eq('3b: sociedade, trust e LLC P', [cabe3b('partnership'), cabe3b('trust_estate'), cabe3b('llc', 'P'), cabe3b('llc', 'S'), cabe3b('individual')], [true, true, true, false, false])
eq('as sete caixas da linha 3a', CLASSIFICACOES, ['individual', 'c_corp', 's_corp', 'partnership', 'trust_estate', 'llc', 'outra'])

// ── Qual W-9 vale ──────────────────────────────────────────────────────────
// O SALVO por último: salvar de novo é como se corrige (o papel voltou assinado, o endereço mudou).
const reg = (id: string, o: any) => ({ id, chave_prestador: 'john smith', criado_em: '2026-01-01T00:00:00Z', ...o })
eq('nenhum W-9', w9Atual([]), null)
eq('o anulado não vale', w9Atual([reg('a', { anulado_em: '2026-06-01T00:00:00Z' })]), null)
eq('vale o salvo por último', w9Atual([reg('a', { criado_em: '2026-05-01T10:00:00Z' }), reg('b', { criado_em: '2026-03-01T10:00:00Z' })])?.id, 'a')
eq('o corrigido hoje vale, mesmo com a assinatura mais antiga que a do anterior', w9Atual([
  reg('rascunho', { criado_em: '2026-12-15T10:00:00Z', data_do_papel: null }),
  reg('corrigido', { criado_em: '2026-12-17T10:00:00Z', data_do_papel: '2026-12-16', papel_assinado: true }),
])?.id, 'corrigido')
eq('o anulado mais novo dá lugar ao anterior', w9Atual([
  reg('a', { criado_em: '2025-05-01T10:00:00Z' }), reg('b', { criado_em: '2026-05-01T10:00:00Z', anulado_em: '2026-06-01T00:00:00Z' }),
])?.id, 'a')
eq('"+00:00" e "Z" são o mesmo instante: desempata pelo id', w9Atual([
  reg('a', { criado_em: '2026-05-01T10:00:00+00:00' }), reg('b', { criado_em: '2026-05-01T10:00:00.000Z' }),
])?.id, 'b')
eq('o microssegundo conta (o banco grava ".5" e ":00")', w9Atual([
  reg('b', { criado_em: '2026-05-01T10:00:00+00:00' }), reg('a', { criado_em: '2026-05-01T10:00:00.5+00:00' }),
])?.id, 'a')
const empate = [reg('a', {}), reg('b', {})]
eq('empate total: a escolha não depende da ordem', [w9Atual(empate)?.id, w9Atual([...empate].reverse())?.id], ['b', 'b'])
const porChave = w9sAtuaisPorChave([
  reg('a', { chave_prestador: 'x', criado_em: '2026-01-01T00:00:00Z' }), reg('b', { chave_prestador: 'x', criado_em: '2026-02-01T00:00:00Z' }),
  reg('c', { chave_prestador: 'y', anulado_em: '2026-01-02T00:00:00Z' }),
])
eq('por prestador: o que vale de cada um, e o anulado some', [porChave.get('x')?.id, porChave.has('y')], ['b', false])
{
  // Varredura: em qualquer ordem de leitura, vale o não anulado de maior (instante, id).
  let errado = 0
  for (let k = 0; k < 300; k++) {
    const regs = Array.from({ length: 1 + (k % 6) }, (_, i) => reg(`r${(k * 7 + i * 3) % 11}-${i}`, {
      criado_em: new Date(Date.UTC(2026, 0, 1 + ((k + i * 5) % 4))).toISOString(),
      anulado_em: (k + i) % 4 === 0 ? '2026-06-01T00:00:00Z' : null,
    }))
    const vivos = regs.filter(r => !r.anulado_em)
    const esperado = vivos.sort((a, b) => Date.parse(b.criado_em) - Date.parse(a.criado_em) || (b.id > a.id ? 1 : -1))[0]?.id ?? null
    const embaralhado = [...regs].sort(() => Math.random() - 0.5)
    if ((w9Atual(embaralhado)?.id ?? null) !== esperado) errado++
  }
  eq('varredura: vale o salvo por último, em qualquer ordem', errado, 0)
}

// A chave do W-9 é a do 1099 sem o formulário: NEC e MISC do mesmo prestador acham o mesmo W-9.
let chavesDiferentes = 0
for (const nome of ['John Smith', 'JOHN  SMITH', 'John Smith.', 'José Peña, LLC', "O'Brien Co", 'Ana  Lúcia']) {
  for (const f of ['NEC', 'MISC'] as const) if (chaveDoPrestador(f, nome) !== `${f}|${chaveDoPrestadorW9(nome)}`) chavesDiferentes++
}
eq('a chave do W-9 é a do 1099', chavesDiferentes, 0)
eq('maiúscula, acento e pontuação não separam', chaveDoPrestadorW9('JOSÉ PEÑA, LLC.'), chaveDoPrestadorW9('jose pena llc'))

// ── A célula do 1099 ───────────────────────────────────────────────────────
const w9 = {
  tin_tipo: 'ein' as const, tin_final: '4567', nome: 'John Smith', nome_empresa: 'Smith Painting LLC', classificacao: 'individual',
  llc_tipo: null, retencao_backup: false, assinado_em: null, data_do_papel: '2026-03-14', papel_assinado: true,
  criado_em: '2026-03-15T03:30:00Z', origem: 'cliente',
}
const c1 = resumoDoW9({ atual: w9 })
eq('assinado: a situação', c1.situacao, 'assinado')
eq('assinado: o texto, com a data da assinatura como está (sem fuso)', c1.texto, '✓ W-9 on file · EIN **-***4567 · signed 03/14/2026 · John Smith / Smith Painting LLC')
ok('assinado: nunca o número inteiro', !/\d{5}/.test(c1.texto.replace(/\d{2}\/\d{2}\/\d{4}/, '')))
const c2 = resumoDoW9({ atual: { ...w9, papel_assinado: false, data_do_papel: null, nome_empresa: null } })
eq('sem a assinatura: não leva o ✓ (guardado, mas não certificado)', [c2.situacao, c2.curto], ['sem_assinatura', '⚠️ W-9 not signed'])
eq('sem a assinatura: o dia em que foi salvo, no fuso de Malden', c2.detalhe, 'EIN **-***4567 · entered 03/14/2026 · the payee must sign it · John Smith')
eq('"não se sabe" (nulo) não é assinado', resumoDoW9({ atual: { ...w9, papel_assinado: null } }).situacao, 'sem_assinatura')
eq('o do link antigo: assinado eletronicamente', resumoDoW9({ atual: { ...w9, origem: 'link', papel_assinado: null, data_do_papel: null, assinado_em: '2026-03-15T03:00:00Z' } }).detalhe,
  'EIN **-***4567 · signed electronically 03/14/2026 · John Smith / Smith Painting LLC')
ok('corporação: a nota da exceção', resumoDoW9({ atual: { ...w9, classificacao: 's_corp' } }).notas[0].includes('attorney'))
ok('retenção: a nota dos 24%', resumoDoW9({ atual: { ...w9, retencao_backup: true } }).notas.some(n => n.includes('24%')))
eq('sem nada', resumoDoW9({ atual: null }), { situacao: 'falta', texto: 'No W-9 on file', curto: 'No W-9 on file', detalhe: 'open to fill it in on the IRS form', notas: [] })
for (const c of [c1, c2]) eq(`curto · detalhe = texto (${c.situacao})`, `${c.curto} · ${c.detalhe}`, c.texto)
eq('assinado pelo prestador: o link antigo, ou quem salvou disse que sim', [
  assinadoPeloPrestador({ origem: 'link' }), assinadoPeloPrestador({ origem: 'cliente', papel_assinado: true }),
  assinadoPeloPrestador({ origem: 'equipe', papel_assinado: false }), assinadoPeloPrestador({ origem: 'equipe', papel_assinado: null }),
], [true, true, false, false])
eq('data do W-9 eletrônico perto da meia-noite UTC fica no dia de Malden', dataDoW9({ assinado_em: '2026-03-15T03:00:00Z', criado_em: '' }), '03/14/2026')

// ── O carimbo da assinatura eletrônica (W-9 do link antigo) ────────────────
const carimbo = carimboDaAssinatura({ assinatura: '  John Smith ', assinadoEm: '2026-03-14T23:30:05Z', ip: '203.0.113.7' })
eq('carimbo: nome, data, hora com fuso, IP e a declaração', carimbo,
  'Electronically signed by John Smith on 03/14/2026, 19:30:05 EDT from IP 203.0.113.7, through a personal link sent by Peace on Tax Corp.')
ok('carimbo no inverno: EST', carimboDaAssinatura({ assinatura: 'A B', assinadoEm: '2026-01-14T23:30:05Z' }).includes('18:30:05 EST'))

// ── O texto da certificação e os sha256 ────────────────────────────────────
const textoW9 = textoAssinadoDoW9()
for (const trecho of [
  'Under penalties of perjury, I certify that:',
  '1. The number shown on this form is my correct taxpayer identification number',
  '2. I am not subject to backup withholding because (a) I am exempt from backup withholding',
  '3. I am a U.S. citizen or other U.S. person (defined below); and',
  '4. The FATCA code(s) entered on this form (if any) indicating that I am exempt from FATCA reporting is correct.',
  'You must cross out item 2 above',
  'Definition of a U.S. person.',
]) ok(`o texto da certificação tem: ${trecho.slice(0, 50)}`, textoW9.includes(trecho))
eq('o texto é a certificação, as instruções e a definição, nessa ordem', textoW9, [CERTIFICACAO_W9, INSTRUCOES_DA_CERTIFICACAO, DEFINICAO_DE_PESSOA_DOS_EUA].join('\n\n'))
ok('a certificação começa pela declaração de perjúrio', CERTIFICACAO_W9.startsWith('Under penalties of perjury'))
eq('sha do texto: estável e de 64 hex', [shaDoTextoW9() === sha256(textoW9), /^[0-9a-f]{64}$/.test(shaDoTextoW9())], [true, true])
ok('versão do texto declarada', /^w9-\d{4}-\d{2}\/\d+$/.test(VERSAO_DO_TEXTO_W9))

const linha = {
  client_id: 'c1', chave_prestador: 'john smith', prestador: 'JOHN SMITH', origem: 'equipe', link_id: null, staff_id: 's1',
  nome: 'John Smith', nome_empresa: 'Smith Painting LLC', classificacao: 'individual', llc_tipo: null, outra_classificacao: '',
  socios_estrangeiros: false, codigo_isencao: '', codigo_fatca: '', endereco: '10 Main St', cidade_estado_cep: 'Malden, MA 02148',
  numeros_conta: '', tin_tipo: 'ein', tin_cifrado: 'QUJD', tin_chave_versao: 1, tin_final: '4567', retencao_backup: false,
  assinatura: null, assinado_em: null, data_do_papel: '2026-03-14', papel_assinado: true,
  ip: '203.0.113.7', navegador: 'Mozilla', texto_versao: VERSAO_DO_TEXTO_W9, texto_sha256: shaDoTextoW9(),
}
const doBanco = { ...linha, id: 'x', criado_em: '2026-03-14T23:30:06+00:00', outra_classificacao: null, codigo_isencao: null, codigo_fatca: null, numeros_conta: null, tin_chave_versao: '1', user_id: null }
eq('documento: o que o banco devolve dá o mesmo sha256 do que se gravou', shaDoDocumentoW9(doBanco), shaDoDocumentoW9(linha))
let mudouSemMudarSha = 0
for (const c of CAMPOS_DO_DOCUMENTO_W9) {
  const outra: any = { ...linha }
  outra[c] = typeof (linha as any)[c] === 'boolean' ? !(linha as any)[c] : c === 'papel_assinado' ? false : c === 'tin_chave_versao' ? 2
    : c === 'assinado_em' ? '2026-03-14T23:30:06Z' : `${(linha as any)[c] ?? ''}X`
  if (shaDoDocumentoW9(outra) === shaDoDocumentoW9(linha)) { mudouSemMudarSha++; console.log('  campo sem efeito no sha:', c) }
}
eq('documento: mudar QUALQUER campo muda o sha256', mudouSemMudarSha, 0)
eq('documento: o número em claro nunca entra (nem por engano na linha)', shaDoDocumentoW9({ ...linha, tin: '041234567' }), shaDoDocumentoW9(linha))
ok('documento: a forma canônica não tem o número em claro', !canonicoDoW9({ ...linha, tin: '041234567' }).includes('041234567'))
eq('documento: a lista dos campos é fixa (mudar = W-9 antigo "não confere")', CAMPOS_DO_DOCUMENTO_W9.length, 30)
ok('documento: cobre o cifrado e a versão da chave, não o número', CAMPOS_DO_DOCUMENTO_W9.includes('tin_cifrado') && CAMPOS_DO_DOCUMENTO_W9.includes('tin_chave_versao') && !(CAMPOS_DO_DOCUMENTO_W9 as readonly string[]).includes('tin'))
// Quem salvou pelo portal (v2) entra no sha256 só quando existe: o W-9 de antes não muda de sha.
eq('acrescentados: só quem salvou pelo portal', [...CAMPOS_ACRESCENTADOS_W9], ['user_id'])
eq('W-9 de antes da v2 (sem user_id, ou nulo): o mesmo sha256', [shaDoDocumentoW9({ ...linha, user_id: null }), shaDoDocumentoW9({ ...linha, user_id: '' })], [shaDoDocumentoW9(linha), shaDoDocumentoW9(linha)])
const doPortal = { ...linha, origem: 'cliente', staff_id: null, user_id: 'u1' }
ok('quem salvou pelo portal entra no sha256', shaDoDocumentoW9(doPortal) !== shaDoDocumentoW9({ ...doPortal, user_id: null }))
ok('trocar quem salvou muda o sha256', shaDoDocumentoW9(doPortal) !== shaDoDocumentoW9({ ...doPortal, user_id: 'u2' }))

// ── A folha no modelo do IRS ───────────────────────────────────────────────
const formulario = {
  nome: 'Maria <script>alert(1)</script> & Silva', nomeEmpresa: 'M&S "Cleaning"', classificacao: 'llc', llcTipo: 'p',
  outraClassificacao: 'não vale (não é Other)', sociosEstrangeiros: true, codigoIsencao: '5', codigoFatca: 'c',
  endereco: '10 Main St', cidadeEstadoCep: 'Malden, MA 02148', numerosConta: '', tinTipo: 'ein', tin: '04-1234567', retencaoBackup: false,
}
const campos = camposDoFormulario(formulario)
eq('formulário: a LLC leva o código em maiúsculo', [campos.classificacao, campos.llcTipo], ['llc', 'P'])
eq('formulário: a descrição de Other só em Other', campos.outraClassificacao, '')
eq('formulário: a 3b fica (LLC P)', campos.sociosEstrangeiros, true)
eq('formulário: FATCA em maiúsculo', campos.codigoFatca, 'C')
eq('formulário: o número nas 9 caixas', campos.caixasDoTin, ['0', '4', '1', '2', '3', '4', '5', '6', '7'])
eq('formulário: classificação inventada some (não sai inventada no papel)', camposDoFormulario({ classificacao: 'sole_prop' }).classificacao, '')
eq('formulário: 3b sem caber some', camposDoFormulario({ classificacao: 'individual', sociosEstrangeiros: true }).sociosEstrangeiros, false)
eq('formulário: sem SSN/EIN, as caixas em branco (mesmo com dígitos)', camposDoFormulario({ tinTipo: 'itin', tin: '123456789' }).caixasDoTin, Array(9).fill(''))
eq('formulário: número pela metade preenche só o que há', camposDoFormulario({ tinTipo: 'ssn', tin: '123-4' }).caixasDoTin, ['1', '2', '3', '4', '', '', '', '', ''])
eq('formulário: texto longo para em 200', camposDoFormulario({ nome: 'x'.repeat(300) }).nome.length, 200)
eq('formulário: vazio não quebra', camposDoFormulario(null).nome, '')

const folha = folhaDoW9({ campos, solicitante: ['Oficina Silva LLC', '1 Main St', 'Malden, MA 02148'], assinatura: { tipo: 'em_branco' } })
ok('folha: o que se digitou sai escapado (nada de <script>)', !folha.includes('<script') && folha.includes('&lt;script&gt;'))
ok('folha: o "&" e as aspas escapados', folha.includes('M&amp;S &quot;Cleaning&quot;'))
let rotuloFaltando = 0
for (const [k, t] of Object.entries(ROTULOS_W9)) if (!folha.includes(escaparHtml(t))) { rotuloFaltando++; console.log('  rótulo do IRS fora da folha:', k) }
eq('folha: todo rótulo do formulário do IRS está nela', rotuloFaltando, 0)
let certFaltando = 0
for (const t of CERTIFICACAO_W9.split('\n')) if (!folha.includes(escaparHtml(t))) certFaltando++
eq('folha: a certificação inteira, nas palavras do IRS', certFaltando, 0)
ok('folha: as instruções da certificação e a definição de pessoa dos EUA', folha.includes(escaparHtml(INSTRUCOES_DA_CERTIFICACAO)) && folha.includes(escaparHtml(DEFINICAO_DE_PESSOA_DOS_EUA)))
for (const c of CLASSIFICACOES) if (c !== 'llc' && c !== 'outra') ok(`folha: a caixa "${ROTULO_DA_CLASSIFICACAO[c]}"`, folha.includes(escaparHtml(ROTULO_DA_CLASSIFICACAO[c])))
eq('folha: só a caixa escolhida marcada (LLC) e a 3b', (folha.match(/class="w9f-cx">X</g) || []).length, 2)
ok('folha: o requerente (o pagador) no quadro dele', folha.includes('Oficina Silva LLC') && folha.includes('Malden, MA 02148'))
ok('folha: a linha da assinatura EM BRANCO (quem assina é o prestador)', /class="w9f-lin"><\/span>[\s\S]*class="w9f-lin"><\/span>/.test(folha) && !folha.includes('/s/'))
ok('folha: o item 2 inteiro, sem risco', !folha.includes('<s>'))
const comRetencao = folhaDoW9({ campos: camposDoFormulario({ ...formulario, retencaoBackup: true }), solicitante: [], assinatura: { tipo: 'em_branco' } })
ok('folha: com retenção reserva, o item 2 sai riscado (e só ele)', /<s>2\. I am not subject to backup withholding/.test(comRetencao) && (comRetencao.match(/<s>/g) || []).length === 1)
ok('folha: diz que é o substituto do formulário do IRS', folha.includes(escaparHtml(ROTULOS_W9.substituto)))
ok('folha: o EIN nas caixas do EIN, e as do SSN vazias', /Employer identification number<\/div><div class="w9f-caixas"><span class="w9f-grupo"><span class="w9f-dg">0<\/span>/.test(folha)
  && /Social security number<\/div><div class="w9f-caixas"><span class="w9f-grupo"><span class="w9f-dg"><\/span>/.test(folha))

const preenchido = htmlDoFormularioPreenchido({ folha: { campos, solicitante: [], assinatura: { tipo: 'em_branco' } }, nota: 'Entregue <ao> prestador' })
ok('formulário preenchido: a nota só na tela, escapada', preenchido.startsWith('<div class="so-tela aviso">Entregue &lt;ao&gt; prestador</div>'))

// O W-9 GUARDADO: o número mascarado, ou o inteiro quando revelado.
const guardada = { ...linha, id: 'w1', criado_em: '2026-03-14T23:30:06+00:00', tin_final: '4567' }
const mascarado = camposDaLinha(guardada)
eq('guardado: o número mascarado nas caixas', mascarado.caixasDoTin, ['•', '•', '•', '•', '•', '4', '5', '6', '7'])
eq('guardado: o número inteiro só quando revelado', camposDaLinha(guardada, '04-1234567').caixasDoTin.join(''), '041234567')
eq('guardado: número revelado torto não vaza pela metade', camposDaLinha(guardada, '0412').caixasDoTin.join(''), '•••••4567')
eq('assinatura: o papel que voltou assinado leva a data', assinaturaDaLinha(guardada), { tipo: 'papel', data: '03/14/2026' })
eq('assinatura: sem a do prestador, em branco', assinaturaDaLinha({ ...guardada, papel_assinado: false }), { tipo: 'em_branco' })
eq('assinatura: o link antigo, a eletrônica com o carimbo', assinaturaDaLinha({ ...guardada, origem: 'link', assinatura: 'John Smith', assinado_em: '2026-03-14T23:30:05Z', ip: null }).tipo, 'eletronica')

const comSha = { ...guardada, documento_sha256: shaDoDocumentoW9(guardada) }
const copia = htmlDoW9({ linha: comSha, solicitante: ['Oficina Silva LLC'] })
ok('cópia guardada: confere (nada mudou desde que foi salva)', copia.includes('✓ verified'))
ok('cópia guardada: o número mascarado, nunca o inteiro', !copia.includes('041234567') && copia.includes('<span class="w9f-dg">•</span>'))
ok('cópia guardada: quem digitou e quando', copia.includes('entered by Peace on Tax Corp staff on 03/14/2026'))
ok('cópia guardada: assinada, sem o aviso de "não assinado"', !copia.includes('Not signed by the payee'))
ok('cópia guardada: linha alterada no banco depois de salva → NÃO CONFERE', htmlDoW9({ linha: { ...comSha, endereco: '99 Other St' }, solicitante: [] }).includes('✗ DOES NOT MATCH'))
ok('cópia do portal: quem digitou foi o pagador, no portal', htmlDoW9({ linha: { ...comSha, origem: 'cliente', staff_id: null, user_id: 'u1', documento_sha256: shaDoDocumentoW9({ ...guardada, origem: 'cliente', staff_id: null, user_id: 'u1' }) }, solicitante: [] })
  .includes('entered by the requester in the Peace on Tax portal'))
const semAssinar = { ...guardada, papel_assinado: false, data_do_papel: null }
ok('cópia sem a assinatura do prestador: diz que ele assina', htmlDoW9({ linha: { ...semAssinar, documento_sha256: shaDoDocumentoW9(semAssinar) }, solicitante: [] }).includes('Not signed by the payee'))
ok('cópia anulada: o aviso sai no papel', htmlDoW9({ linha: { ...comSha, anulado_em: '2026-06-01T12:00:00Z', motivo_anulacao: 'outro <b>prestador</b>' }, solicitante: [] })
  .includes('ANNULLED on 06/01/2026 — outro &lt;b&gt;prestador&lt;/b&gt;'))
const revelada = htmlDoW9({ linha: comSha, solicitante: [], tinInteiro: '04-1234567', revelado: { por: 'socio@x.com', motivo: '1099 <2026>', em: '12/17/2026' } })
ok('cópia revelada: o número inteiro nas caixas e o aviso só na tela, escapado', revelada.includes('<span class="w9f-dg">0</span><span class="w9f-dg">4</span>') && revelada.includes('<div class="so-tela aviso">') && revelada.includes('1099 &lt;2026&gt;'))
eq('quadro do requerente: a empresa e o endereço, sem linha vazia', linhasDoSolicitante({ name: 'Oficina', business_name: 'Oficina Silva LLC', address_line1: '1 Main St', address_line2: ' ', city: 'Malden', state: 'MA', zip: '02148' }),
  ['Oficina Silva LLC', '1 Main St', 'Malden, MA 02148'])
eq('quadro do requerente: sem cadastro, vazio', linhasDoSolicitante(null), [])
eq('quadro do requerente: só o nome', linhasDoSolicitante({ name: 'Maria' }), ['Maria'])
for (const [n, css] of [['folha', CSS_DA_FOLHA_W9], ['página', CSS_DO_W9]] as const) ok(`CSS da ${n} sem < > &`, !/[<>&]/.test(css))

// ── Quem imprime o número inteiro, e a linha da trilha ────────────────────
// Decisão do sócio (12/2026): "o dono deverá ter a impressão sem supressão de
// informação". O dono (o cliente empresa, pelo portal) imprime o W-9 DELE
// completo com a senha do portal; na equipe, sócio e gerente, com o motivo.
eq('impressão inteira: o dono, pelo portal', impressaoInteira({ tipo: 'cliente' }), 'dono')
eq('impressão inteira: o sócio', impressaoInteira({ tipo: 'equipe', nivel: 'owner' }), 'equipe')
eq('impressão inteira: o gerente', impressaoInteira({ tipo: 'equipe', nivel: 'manager' }), 'equipe')
eq('impressão inteira: o assistente não', impressaoInteira({ tipo: 'equipe', nivel: 'junior' }), null)
eq('impressão inteira: equipe sem nível não', impressaoInteira({ tipo: 'equipe' }), null)
eq('impressão inteira: o cliente é o dono, seja qual for o "nível" que viesse junto', impressaoInteira({ tipo: 'cliente', nivel: 'junior' }), 'dono')
eq('impressão inteira: ninguém', impressaoInteira(null), null)
eq('impressão inteira: tipo fora da lista não', impressaoInteira({ tipo: 'firm', nivel: 'owner' }), null)
{
  let erradas = 0
  for (const tipo of ['equipe', 'cliente', 'firm', '', undefined, 'Cliente'])
    for (const nivel of ['owner', 'manager', 'junior', 'admin', '', undefined, 'OWNER']) {
      const esperado = tipo === 'cliente' ? 'dono' : tipo === 'equipe' && podeRevelarW9(nivel) ? 'equipe' : null
      if (impressaoInteira({ tipo, nivel }) !== esperado) erradas++
    }
  eq('impressão inteira: varredura (o dono, ou a equipe pela mesma regra de ver na tela)', erradas, 0)
}

const W9 = '11111111-1111-4111-8111-111111111111', CLI = '22222222-2222-4222-8222-222222222222'
const EQ = '33333333-3333-4333-8333-333333333333', US = '44444444-4444-4444-8444-444444444444'
const daEquipe = linhaDaTrilhaW9({ w9Id: W9, clientId: CLI, acao: 'revelar', autor: { origem: 'equipe', staffId: EQ, motivo: '  1099 de 2026 ' } })
eq('trilha da equipe: a linha de sempre, sem as colunas da v3 (vale antes da migração)', daEquipe,
  { w9_id: W9, client_id: CLI, staff_id: EQ, acao: 'revelar', motivo: '1099 de 2026' })
eq('trilha da equipe: o impresso também', linhaDaTrilhaW9({ w9Id: W9, clientId: CLI, acao: 'imprimir', autor: { origem: 'equipe', staffId: EQ, motivo: 'preparar o 1099' } }).acao, 'imprimir')
const doDono = linhaDaTrilhaW9({ w9Id: W9, clientId: CLI, acao: 'imprimir', autor: { origem: 'cliente', userId: US, ip: '203.0.113.9', navegador: 'Mozilla/5.0' } })
eq('trilha do dono: o login, o IP e o navegador; sem motivo e sem ninguém da equipe', doDono,
  { w9_id: W9, client_id: CLI, origem: 'cliente', user_id: US, staff_id: null, acao: 'imprimir', motivo: null, ip: '203.0.113.9', navegador: 'Mozilla/5.0' })
eq('trilha do dono: sem IP e sem navegador, nulos', linhaDaTrilhaW9({ w9Id: W9, clientId: CLI, acao: 'imprimir', autor: { origem: 'cliente', userId: US } }).ip, null)
eq('trilha do dono: o navegador cortado em 400', String(linhaDaTrilhaW9({ w9Id: W9, clientId: CLI, acao: 'imprimir', autor: { origem: 'cliente', userId: US, navegador: 'x'.repeat(900) } }).navegador).length, 400)
const lanca = (f: () => unknown) => { try { f(); return false } catch { return true } }
ok('trilha: o dono não REVELA na tela (só imprime)', lanca(() => linhaDaTrilhaW9({ w9Id: W9, clientId: CLI, acao: 'revelar', autor: { origem: 'cliente', userId: US } })))
ok('trilha: o dono sem login recusa', lanca(() => linhaDaTrilhaW9({ w9Id: W9, clientId: CLI, acao: 'imprimir', autor: { origem: 'cliente', userId: '' } })))
ok('trilha: a equipe sem motivo recusa', lanca(() => linhaDaTrilhaW9({ w9Id: W9, clientId: CLI, acao: 'revelar', autor: { origem: 'equipe', staffId: EQ, motivo: ' ab ' } })))
ok('trilha: a equipe sem quem viu recusa', lanca(() => linhaDaTrilhaW9({ w9Id: W9, clientId: CLI, acao: 'revelar', autor: { origem: 'equipe', staffId: '', motivo: 'preparar o 1099' } })))
ok('trilha: sem autor recusa', lanca(() => linhaDaTrilhaW9({ w9Id: W9, clientId: CLI, acao: 'imprimir', autor: undefined as any })))
ok('trilha: autor de origem desconhecida recusa', lanca(() => linhaDaTrilhaW9({ w9Id: W9, clientId: CLI, acao: 'imprimir', autor: { origem: 'link', userId: US } as any })))
ok('trilha: ação fora da lista recusa', lanca(() => linhaDaTrilhaW9({ w9Id: W9, clientId: CLI, acao: 'baixar' as any, autor: { origem: 'equipe', staffId: EQ, motivo: 'preparar o 1099' } })))
ok('trilha: sem o W-9 recusa', lanca(() => linhaDaTrilhaW9({ w9Id: '', clientId: CLI, acao: 'imprimir', autor: { origem: 'cliente', userId: US } })))
{
  // O CHECK da v3 (sql/w9-prestador-v3.sql), em JavaScript: a linha que a
  // função monta tem de passar nele — a da equipe com o padrão 'equipe'.
  const cabe = (l: any) => {
    const origem = l.origem ?? 'equipe'
    return (origem === 'equipe' && !!l.staff_id && l.user_id == null && ['revelar', 'imprimir'].includes(l.acao) && String(l.motivo ?? '').trim().length >= 3)
      || (origem === 'cliente' && !!l.user_id && l.staff_id == null && l.acao === 'imprimir')
  }
  let montadas = 0, foraDoCheck = 0
  for (const acao of ['revelar', 'imprimir'] as const)
    for (const autor of [
      { origem: 'equipe', staffId: EQ, motivo: 'preparar o 1099' }, { origem: 'equipe', staffId: EQ, motivo: 'abc' },
      { origem: 'cliente', userId: US }, { origem: 'cliente', userId: US, ip: '::1', navegador: 'UA' },
    ] as any[]) {
      let l: any
      try { l = linhaDaTrilhaW9({ w9Id: W9, clientId: CLI, acao, autor }) } catch { continue }
      montadas++
      if (!cabe(l)) foraDoCheck++
    }
  eq('trilha: toda linha montada cabe no CHECK da v3 (6 combinações válidas)', [montadas, foraDoCheck], [6, 0])
}
for (const l of ['pt', 'es', 'en'] as const) {
  ok(`tela (${l}): o recado do impresso do dono diz quem e quando`, TELA_W9[l].impressoDono.includes('{quem}') && TELA_W9[l].impressoDono.includes('{quando}'))
}
const doDonoImpresso = htmlDoW9({ linha: comSha, solicitante: [], tinInteiro: '04-1234567', notaDaTela: 'Cópia completa, impressa por <dono>@x.com' })
const digitosDasCaixas = (h: string) => [...h.matchAll(/<span class="w9f-dg">(\d)<\/span>/g)].map(m => m[1]).join('')
eq('cópia do dono: o número inteiro nas caixas', digitosDasCaixas(doDonoImpresso), '041234567')
eq('cópia mascarada: só os 4 últimos nas caixas', digitosDasCaixas(htmlDoW9({ linha: comSha, solicitante: [] })), '4567')
ok('cópia do dono: o recado só na tela, escapado', doDonoImpresso.includes('<div class="so-tela aviso">Cópia completa, impressa por &lt;dono&gt;@x.com</div>'))
ok('cópia do dono: sem o recado da equipe (motivo)', !doDonoImpresso.includes('Número inteiro mostrado a'))
ok('cópia mascarada: sem recado nenhum', !htmlDoW9({ linha: comSha, solicitante: [] }).includes('so-tela aviso'))

console.log(`\n${passou} passaram, ${falhou} falharam`)
if (falhou) process.exit(1)
