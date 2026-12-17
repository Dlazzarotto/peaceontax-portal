// testes/w9.mts — o Form W-9 do prestador (lib/w9.ts e lib/w9-prova.ts)
//
// Decisão do sócio (12/2026): na tabela do 1099, um link para o prestador
// preencher o W-9, que fica GUARDADO para os 1099 dos anos seguintes. Aqui:
// o número fiscal (o que se recusa e o que só se avisa), o formulário, qual
// W-9 vale, o link, a célula do 1099, o carimbo da assinatura eletrônica e o
// sha256 do texto e do documento.

import {
  validarTin, digitosDoTin, tinFormatado, tinMascarado, finalDoTin, validarW9, ehCorporacao, cabe3b,
  w9Atual, w9sAtuaisPorChave, situacaoDoLinkW9, urlDoW9, resumoDoW9, carimboDaAssinatura, textoDoPedidoW9,
  chaveDoPrestadorW9, textoAssinadoDoW9, CERTIFICACAO_W9, DECLARACAO_ELETRONICA, CLASSIFICACOES, idiomaDoW9,
  textoDoErro, dataValidaDoW9, dataDoW9, MOTIVO_RECEBIDO, MOTIVO_SUBSTITUIDO, VERSAO_DO_TEXTO_W9, AJUDA_W9,
  RESUMO_DA_CERTIFICACAO,
} from '../lib/w9.ts'
import {
  shaDoTextoW9, sha256, canonicoDoW9, shaDoDocumentoW9, CAMPOS_DO_DOCUMENTO_W9, expiraEmW9, gerarToken,
  tokenBemFormado, shaDoToken,
} from '../lib/w9-prova.ts'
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

// ── O formulário ───────────────────────────────────────────────────────────
const base = {
  nome: 'Maria da Silva', nomeEmpresa: '', classificacao: 'individual', llcTipo: '', outraClassificacao: '',
  sociosEstrangeiros: false, codigoIsencao: '', codigoFatca: '', endereco: '10 Main St, Apt 2',
  cidadeEstadoCep: 'Malden, MA 02148', numerosConta: '', tinTipo: 'ssn', tin: '123-45-6780',
  retencaoBackup: false, assinatura: 'Maria da Silva', autoridade: true,
}
const v = (e: any, origem: 'link' | 'equipe' = 'link', lang: any = 'en') => validarW9(e, { origem, lang, hoje: '2026-12-17' })
const codigos = (r: any) => r.ok ? [] : r.erros.map((x: any) => x.codigo)

const r0 = v(base)
ok('link completo passa', r0.ok)
eq('o número vai só com os dígitos', (r0 as any).dados.tin, '123456780')
eq('assinatura do link volta limpa', (r0 as any).assinatura, 'Maria da Silva')
eq('link: sem data do papel', (r0 as any).dataDoPapel, null)
eq('sem aviso no caso comum', (r0 as any).avisos, [])
eq('espaços repetidos e nas pontas saem', (v({ ...base, nome: '  Maria   da  Silva ' }) as any).dados.nome, 'Maria da Silva')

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
eq('vários erros de uma vez, sem repetir', codigos(v({ ...base, nome: '', endereco: '', tin: '1' })), ['nome', 'endereco', 'tin_formato'])
eq('link sem assinatura', codigos(v({ ...base, assinatura: ' ' })), ['assinatura'])
eq('link com assinatura de uma letra', codigos(v({ ...base, assinatura: 'M' })), ['assinatura'])
eq('link sem confirmar que é a pessoa da linha 1', codigos(v({ ...base, autoridade: false })), ['autoridade'])
eq('autoridade só com true de verdade', codigos(v({ ...base, autoridade: 'true' })), ['autoridade'])
eq('retenção só com true de verdade', (v({ ...base, retencaoBackup: 'yes' }) as any).dados.retencaoBackup, false)
ok('retenção marcada fica', (v({ ...base, retencaoBackup: true }) as any).dados.retencaoBackup === true)

// Papel (a equipe digita): sem assinatura digitada; a data é obrigatória e não passa de hoje.
const papel = { ...base, assinatura: '', autoridade: false, dataDoPapel: '2026-03-14' }
const rp = v(papel, 'equipe', 'pt')
ok('papel completo passa', rp.ok)
eq('papel: sem assinatura digitada', (rp as any).assinatura, null)
eq('papel: a data fica como DATA', (rp as any).dataDoPapel, '2026-03-14')
eq('papel sem data', codigos(v({ ...papel, dataDoPapel: '' }, 'equipe')), ['data'])
eq('papel com data impossível', codigos(v({ ...papel, dataDoPapel: '2026-02-30' }, 'equipe')), ['data'])
eq('papel com data no formato da tela', codigos(v({ ...papel, dataDoPapel: '03/14/2026' }, 'equipe')), ['data'])
eq('papel com data depois de hoje', codigos(v({ ...papel, dataDoPapel: '2026-12-18' }, 'equipe')), ['data_futura'])
ok('papel com a data de hoje passa', v({ ...papel, dataDoPapel: '2026-12-17' }, 'equipe').ok)
ok('data válida: ano bissexto', dataValidaDoW9('2024-02-29') && !dataValidaDoW9('2025-02-29'))

// Avisos: não impedem.
const rEnt = v({ ...base, classificacao: 'c_corp' })
ok('corporação com SSN: passa com aviso', rEnt.ok && (rEnt as any).avisos.some((a: any) => a.codigo === 'ssn_em_entidade'))
ok('Other com SSN: sem aviso de entidade', !(v({ ...base, classificacao: 'outra', outraClassificacao: 'x' }) as any).avisos.length)
const rCep = v({ ...base, cidadeEstadoCep: 'Malden, MA' })
ok('sem ZIP: passa com aviso', rCep.ok && (rCep as any).avisos.some((a: any) => a.codigo === 'cep'))
ok('ZIP+4 conta como ZIP', !(v({ ...base, cidadeEstadoCep: 'Malden, MA 02148-1234' }) as any).avisos.length)

// Idiomas: o erro sai na língua de quem preenche, e todas as chaves existem nas três.
ok('erro em português', (v({ ...base, nome: '' }, 'link', 'pt') as any).erros[0].texto.startsWith('Linha 1'))
ok('erro em espanhol', (v({ ...base, nome: '' }, 'link', 'es') as any).erros[0].texto.startsWith('Línea 1'))
eq('idioma: pt-BR vira pt', idiomaDoW9('pt-BR'), 'pt')
eq('idioma: desconhecido vira en', idiomaDoW9('fr'), 'en')
let faltaTexto = 0
for (const l of ['pt', 'es', 'en'] as const) {
  for (const c of ['nome', 'classificacao', 'llc', 'outra', 'socios', 'endereco', 'cidade', 'tin_tipo', 'tin_formato', 'tin_estrutura', 'isencao', 'fatca', 'tamanho', 'assinatura', 'autoridade', 'data', 'data_futura'] as const) {
    if (!textoDoErro(c, l)) faltaTexto++
  }
  if (Object.keys(AJUDA_W9[l]).sort().join() !== Object.keys(AJUDA_W9.en).sort().join()) faltaTexto++
}
eq('toda mensagem existe nas três línguas', faltaTexto, 0)
ok('resumo da certificação em pt e es', RESUMO_DA_CERTIFICACAO.pt.includes('perjúrio') && RESUMO_DA_CERTIFICACAO.es.includes('perjurio'))

// Corporação e 3b.
eq('corporação: C, S e LLC C/S', [ehCorporacao('c_corp'), ehCorporacao('s_corp'), ehCorporacao('llc', 'C'), ehCorporacao('llc', 'S')], [true, true, true, true])
eq('não corporação: pessoa, sociedade, LLC P, Other', [ehCorporacao('individual'), ehCorporacao('partnership'), ehCorporacao('llc', 'P'), ehCorporacao('outra')], [false, false, false, false])
eq('3b: sociedade, trust e LLC P', [cabe3b('partnership'), cabe3b('trust_estate'), cabe3b('llc', 'P'), cabe3b('llc', 'S'), cabe3b('individual')], [true, true, true, false, false])
eq('as sete caixas da linha 3a', CLASSIFICACOES, ['individual', 'c_corp', 's_corp', 'partnership', 'trust_estate', 'llc', 'outra'])

// ── Qual W-9 vale ──────────────────────────────────────────────────────────
const reg = (id: string, o: any) => ({ id, chave_prestador: 'john smith', criado_em: '2026-01-01T00:00:00Z', ...o })
eq('nenhum W-9', w9Atual([]), null)
eq('o anulado não vale', w9Atual([reg('a', { assinado_em: '2026-05-01T10:00:00Z', anulado_em: '2026-06-01T00:00:00Z' })]), null)
eq('vale o assinado por último', w9Atual([
  reg('a', { assinado_em: '2026-05-01T10:00:00Z' }), reg('b', { assinado_em: '2026-03-01T10:00:00Z', criado_em: '2026-12-01T00:00:00Z' }),
])?.id, 'a')
eq('o papel de 2023 digitado hoje não passa na frente do eletrônico de 2026', w9Atual([
  reg('link', { assinado_em: '2026-05-01T10:00:00Z', criado_em: '2026-05-01T10:00:00Z' }),
  reg('papel', { data_do_papel: '2023-02-10', criado_em: '2026-12-17T15:00:00Z' }),
])?.id, 'link')
eq('o papel mais novo vale', w9Atual([
  reg('link', { assinado_em: '2025-05-01T10:00:00Z' }), reg('papel', { data_do_papel: '2026-02-10' }),
])?.id, 'papel')
eq('o anulado mais novo dá lugar ao anterior', w9Atual([
  reg('a', { assinado_em: '2025-05-01T10:00:00Z' }), reg('b', { assinado_em: '2026-05-01T10:00:00Z', anulado_em: '2026-06-01T00:00:00Z' }),
])?.id, 'a')
eq('"+00:00" e "Z" são o mesmo instante: desempata pelo gravado', w9Atual([
  reg('a', { assinado_em: '2026-05-01T10:00:00+00:00', criado_em: '2026-05-01T10:00:01Z' }),
  reg('b', { assinado_em: '2026-05-01T10:00:00.000Z', criado_em: '2026-05-01T10:00:02Z' }),
])?.id, 'b')
const empate = [reg('a', { assinado_em: '2026-05-01T10:00:00Z' }), reg('b', { assinado_em: '2026-05-01T10:00:00Z' })]
eq('empate total: a escolha não depende da ordem', [w9Atual(empate)?.id, w9Atual([...empate].reverse())?.id], ['b', 'b'])
const porChave = w9sAtuaisPorChave([
  reg('a', { chave_prestador: 'x', assinado_em: '2026-01-01T00:00:00Z' }), reg('b', { chave_prestador: 'x', assinado_em: '2026-02-01T00:00:00Z' }),
  reg('c', { chave_prestador: 'y', assinado_em: '2026-01-01T00:00:00Z', anulado_em: '2026-01-02T00:00:00Z' }),
])
eq('por prestador: o que vale de cada um, e o anulado some', [porChave.get('x')?.id, porChave.has('y')], ['b', false])

// A chave do W-9 é a do 1099 sem o formulário: NEC e MISC do mesmo prestador acham o mesmo W-9.
let chavesDiferentes = 0
for (const nome of ['John Smith', 'JOHN  SMITH', 'John Smith.', 'José Peña, LLC', "O'Brien Co", 'Ana  Lúcia']) {
  for (const f of ['NEC', 'MISC'] as const) if (chaveDoPrestador(f, nome) !== `${f}|${chaveDoPrestadorW9(nome)}`) chavesDiferentes++
}
eq('a chave do W-9 é a do 1099', chavesDiferentes, 0)
eq('maiúscula, acento e pontuação não separam', chaveDoPrestadorW9('JOSÉ PEÑA, LLC.'), chaveDoPrestadorW9('jose pena llc'))

// ── O link ─────────────────────────────────────────────────────────────────
const agora = new Date('2026-12-17T15:00:00Z')
const lk = (o: any = {}) => ({ expira_em: '2027-01-16T15:00:00Z', encerrado_em: null, motivo_encerramento: null, ...o })
eq('link aberto e no prazo', situacaoDoLinkW9(lk(), agora), 'valido')
eq('sem link', situacaoDoLinkW9(null, agora), 'inexistente')
eq('vencido', situacaoDoLinkW9(lk({ expira_em: '2026-12-17T14:59:59Z' }), agora), 'expirado')
eq('vence no instante exato: vencido', situacaoDoLinkW9(lk({ expira_em: '2026-12-17T15:00:00Z' }), agora), 'expirado')
eq('data ilegível: vencido', situacaoDoLinkW9(lk({ expira_em: 'amanhã' }), agora), 'expirado')
eq('substituído', situacaoDoLinkW9(lk({ encerrado_em: '2026-12-10T00:00:00Z', motivo_encerramento: MOTIVO_SUBSTITUIDO }), agora), 'encerrado')
eq('já trouxe o W-9 (encerrado pelo recebimento)', situacaoDoLinkW9(lk({ encerrado_em: '2026-12-10T00:00:00Z', motivo_encerramento: MOTIVO_RECEBIDO }), agora), 'recebido')
eq('já trouxe o W-9 mesmo se o encerramento falhou', situacaoDoLinkW9(lk(), agora, true), 'recebido')
eq('recebido vence o vencido', situacaoDoLinkW9(lk({ expira_em: '2020-01-01T00:00:00Z' }), agora, true), 'recebido')
eq('url: o token depois do #', urlDoW9('https://app.x/', 'TOKEN', 'en'), 'https://app.x/w9#TOKEN')
eq('url: o idioma na consulta, o token no fragmento', urlDoW9('https://app.x', 'TOKEN', 'pt'), 'https://app.x/w9?lang=pt#TOKEN')
eq('prazo do link: 30 dias', expiraEmW9(agora), '2027-01-16T15:00:00.000Z')
const tk = gerarToken()
ok('token do W-9: o mesmo formato do aceite', tokenBemFormado(tk) && tk.length === 43)
ok('impressão digital: 64 hex e não é o token', /^[0-9a-f]{64}$/.test(shaDoToken(tk)) && shaDoToken(tk) !== tk)

// ── A célula do 1099 ───────────────────────────────────────────────────────
const w9 = {
  tin_tipo: 'ein' as const, tin_final: '4567', nome: 'John Smith', nome_empresa: 'Smith Painting LLC', classificacao: 'individual',
  llc_tipo: null, retencao_backup: false, assinado_em: '2026-03-14T23:30:00Z', criado_em: '2026-03-14T23:30:00Z', origem: 'link',
}
const c1 = resumoDoW9({ atual: w9, link: null, agora })
eq('arquivado: a situação', c1.situacao, 'arquivado')
eq('arquivado: o texto (o dia é o de Malden, não o UTC)', c1.texto, '✓ W-9 on file · EIN **-***4567 · signed electronically 03/14/2026 · John Smith / Smith Painting LLC')
ok('arquivado: nunca o número inteiro', !/\d{5}/.test(c1.texto.replace(/\d{2}\/\d{2}\/\d{4}/, '')))
eq('papel: a data do papel, sem fuso', resumoDoW9({ atual: { ...w9, origem: 'equipe', assinado_em: null, data_do_papel: '2025-01-02' }, link: null, agora }).texto,
  '✓ W-9 on file · EIN **-***4567 · paper 01/02/2025 · John Smith / Smith Painting LLC')
ok('corporação: a nota da exceção', resumoDoW9({ atual: { ...w9, classificacao: 's_corp' }, link: null, agora }).notas[0].includes('attorney'))
ok('retenção: a nota dos 24%', resumoDoW9({ atual: { ...w9, retencao_backup: true }, link: null, agora }).notas.some(n => n.includes('24%')))
eq('pedido no prazo', resumoDoW9({ atual: null, link: { criado_em: '2026-12-10T15:00:00Z', expira_em: '2027-01-09T15:00:00Z' }, agora }),
  { situacao: 'pedido', texto: 'Requested 12/10/2026 · link valid until 01/09/2027', curto: 'W-9 requested', detalhe: '12/10/2026 · link valid until 01/09/2027', notas: [] })
eq('pedido vencido', resumoDoW9({ atual: null, link: { criado_em: '2026-11-01T15:00:00Z', expira_em: '2026-12-01T15:00:00Z' }, agora }).situacao, 'vencido')
eq('sem nada', resumoDoW9({ atual: null, link: null, agora }), { situacao: 'falta', texto: 'No W-9 on file', curto: 'No W-9 on file', detalhe: 'open to request it by a personal link', notas: [] })
{
  // A célula do 1099 mostra `curto` (o link) e `detalhe` (embaixo): juntos, são o texto da tela do prestador.
  const casos = [
    resumoDoW9({ atual: w9, link: null, agora }),
    resumoDoW9({ atual: { ...w9, origem: 'equipe', assinado_em: null, data_do_papel: '2025-01-02', nome_empresa: null }, link: null, agora }),
  ]
  for (const c of casos) eq(`arquivado: curto · detalhe = texto (${c.detalhe.slice(0, 20)}…)`, `${c.curto} · ${c.detalhe}`, c.texto)
  const v = resumoDoW9({ atual: null, link: { criado_em: '2026-11-01T15:00:00Z', expira_em: '2026-12-01T15:00:00Z' }, agora })
  ok('vencido: o curto avisa e o detalhe manda pedir de novo', v.curto.includes('expired') && v.detalhe.includes('request again') && v.detalhe.includes('12/01/2026'))
  ok('nenhum curto vazio', [...casos, v, resumoDoW9({ atual: null, link: null, agora })].every(c => c.curto.trim().length > 0))
}
eq('arquivado vence o link aberto', resumoDoW9({ atual: w9, link: { criado_em: '2026-12-10T15:00:00Z', expira_em: '2027-01-09T15:00:00Z' }, agora }).situacao, 'arquivado')
eq('data do W-9 eletrônico perto da meia-noite UTC fica no dia de Malden', dataDoW9({ assinado_em: '2026-03-15T03:00:00Z', criado_em: '' }), '03/14/2026')

// ── O carimbo da assinatura (Announcement 2026-20) ─────────────────────────
const carimbo = carimboDaAssinatura({ assinatura: '  John Smith ', assinadoEm: '2026-03-14T23:30:05Z', ip: '203.0.113.7' })
eq('carimbo: nome, data, hora com fuso, IP e a declaração', carimbo,
  'Electronically signed by John Smith on 03/14/2026, 19:30:05 EDT from IP 203.0.113.7, through a personal link sent by Peace on Tax Corp.')
ok('carimbo no inverno: EST', carimboDaAssinatura({ assinatura: 'A B', assinadoEm: '2026-01-14T23:30:05Z' }).includes('18:30:05 EST'))

// ── O texto assinado e os sha256 ───────────────────────────────────────────
const textoW9 = textoAssinadoDoW9()
for (const trecho of [
  'Under penalties of perjury, I certify that:',
  '1. The number shown on this form is my correct taxpayer identification number',
  '2. I am not subject to backup withholding because (a) I am exempt from backup withholding',
  '3. I am a U.S. citizen or other U.S. person (defined below); and',
  '4. The FATCA code(s) entered on this form (if any) indicating that I am exempt from FATCA reporting is correct.',
  'You must cross out item 2 above',
  'Definition of a U.S. person.',
]) ok(`o texto assinado tem: ${trecho.slice(0, 50)}`, textoW9.includes(trecho))
ok('a declaração eletrônica vem por último e diz que a assinatura é a última entrada', textoW9.endsWith(DECLARACAO_ELETRONICA) && DECLARACAO_ELETRONICA.includes('last entry'))
ok('a certificação começa pela declaração de perjúrio', CERTIFICACAO_W9.startsWith('Under penalties of perjury'))
eq('sha do texto: estável e de 64 hex', [shaDoTextoW9() === sha256(textoW9), /^[0-9a-f]{64}$/.test(shaDoTextoW9())], [true, true])
ok('versão do texto declarada', /^w9-\d{4}-\d{2}\/\d+$/.test(VERSAO_DO_TEXTO_W9))

const linha = {
  client_id: 'c1', chave_prestador: 'john smith', prestador: 'JOHN SMITH', origem: 'link', link_id: 'l1', staff_id: null,
  nome: 'John Smith', nome_empresa: 'Smith Painting LLC', classificacao: 'individual', llc_tipo: null, outra_classificacao: '',
  socios_estrangeiros: false, codigo_isencao: '', codigo_fatca: '', endereco: '10 Main St', cidade_estado_cep: 'Malden, MA 02148',
  numeros_conta: '', tin_tipo: 'ein', tin_cifrado: 'QUJD', tin_chave_versao: 1, tin_final: '4567', retencao_backup: false,
  assinatura: 'John Smith', assinado_em: '2026-03-14T23:30:05.123Z', data_do_papel: null, papel_assinado: null,
  ip: '203.0.113.7', navegador: 'Mozilla', texto_versao: VERSAO_DO_TEXTO_W9, texto_sha256: shaDoTextoW9(),
}
const doBanco = { ...linha, id: 'x', criado_em: '2026-03-14T23:30:06+00:00', assinado_em: '2026-03-14T23:30:05.123+00:00', outra_classificacao: null, codigo_isencao: null, codigo_fatca: null, numeros_conta: null, tin_chave_versao: '1' }
eq('documento: o que o banco devolve dá o mesmo sha256 do que se gravou', shaDoDocumentoW9(doBanco), shaDoDocumentoW9(linha))
let mudouSemMudarSha = 0
for (const c of CAMPOS_DO_DOCUMENTO_W9) {
  const outra: any = { ...linha }
  outra[c] = typeof linha[c] === 'boolean' ? !linha[c] : c === 'papel_assinado' ? true : c === 'tin_chave_versao' ? 2
    : c === 'assinado_em' ? '2026-03-14T23:30:06Z' : `${linha[c] ?? ''}X`
  if (shaDoDocumentoW9(outra) === shaDoDocumentoW9(linha)) { mudouSemMudarSha++; console.log('  campo sem efeito no sha:', c) }
}
eq('documento: mudar QUALQUER campo muda o sha256', mudouSemMudarSha, 0)
eq('documento: o número em claro nunca entra (nem por engano na linha)', shaDoDocumentoW9({ ...linha, tin: '041234567' }), shaDoDocumentoW9(linha))
ok('documento: a forma canônica não tem o número em claro', !canonicoDoW9({ ...linha, tin: '041234567' }).includes('041234567'))
eq('documento: a lista dos campos é fixa (mudar = W-9 antigo "não confere")', CAMPOS_DO_DOCUMENTO_W9.length, 30)
ok('documento: cobre o cifrado e a versão da chave, não o número', CAMPOS_DO_DOCUMENTO_W9.includes('tin_cifrado') && CAMPOS_DO_DOCUMENTO_W9.includes('tin_chave_versao') && !(CAMPOS_DO_DOCUMENTO_W9 as readonly string[]).includes('tin'))

// ── O e-mail do pedido ─────────────────────────────────────────────────────
for (const l of ['pt', 'es', 'en'] as const) {
  const t = textoDoPedidoW9(l, 'Activation Church')
  ok(`e-mail ${l}: assunto com quem pede`, t.assunto.includes('Activation Church') && t.assunto.includes('W-9'))
  ok(`e-mail ${l}: diz que o link é pessoal e vale 30 dias`, t.paragrafos.join(' ').includes('30'))
  ok(`e-mail ${l}: botão`, !!t.botao)
}
ok('e-mail sem nome de quem pede não sai vazio', textoDoPedidoW9('en', '  ').assunto.includes('Our client'))

console.log(`\n${passou} passaram, ${falhou} falharam`)
if (falhou) process.exit(1)
