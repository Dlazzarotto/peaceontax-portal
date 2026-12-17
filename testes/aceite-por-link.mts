// testes/aceite-por-link.mts — o link pessoal do aceite, mandado por e-mail
//
// Decisão do sócio (12/2026): o cliente aceita o contrato recorrente pelo
// e-mail, sem login. O link é uma CHAVE: sorteado, guardado só pela
// impressão digital, no fragmento da URL (não vai ao servidor), 30 dias, um
// por contrato, e morre se o e-mail do cadastro mudar. Aqui: as regras de
// lib/aceite-por-link.ts.

import {
  gerarToken, tokenBemFormado, shaDoToken, urlDoLink, expiraEm, emailDoLink, situacaoDoLink,
  canalDoPedido, VALIDADE_DO_LINK_DIAS, MIGRACAO_DO_LINK,
} from '../lib/aceite-por-link.ts'

let passou = 0, falhou = 0
const eq = (n: string, a: any, b: any) => {
  JSON.stringify(a) === JSON.stringify(b) ? passou++
    : (falhou++, console.log('FALHOU:', n, '\n  obtido:', JSON.stringify(a), '\n  esperado:', JSON.stringify(b)))
}
const ok = (n: string, c: any) => c ? passou++ : (falhou++, console.log('FALHOU:', n))

// ── O token ─────────────────────────────────────────────────────────────
const t1 = gerarToken(), t2 = gerarToken()
eq('token: 43 caracteres de base64url (32 bytes)', [t1.length, /^[A-Za-z0-9_-]+$/.test(t1)], [43, true])
ok('token: dois sorteios nunca dão o mesmo', t1 !== t2)
// Mil sorteios: nenhum repetido, todos bem formados (o formato é o que a rota confere antes do banco).
const mil = new Set<string>()
let todosBemFormados = true
for (let k = 0; k < 1000; k++) { const t = gerarToken(); mil.add(t); if (!tokenBemFormado(t)) todosBemFormados = false }
eq('token: mil sorteios, mil diferentes', mil.size, 1000)
ok('token: todo sorteio passa na conferência de forma', todosBemFormados)
ok('forma: aceita o que nós geramos', tokenBemFormado(t1))
ok('forma: recusa curto', !tokenBemFormado(t1.slice(0, 42)))
ok('forma: recusa comprido', !tokenBemFormado(t1 + 'A'))
ok('forma: recusa caractere de fora do base64url', !tokenBemFormado(t1.slice(0, 42) + '='))
ok('forma: recusa barra (base64 comum)', !tokenBemFormado(t1.slice(0, 42) + '/'))
ok('forma: recusa texto com espaço', !tokenBemFormado(' ' + t1.slice(1)))
ok('forma: recusa o que não é texto', !tokenBemFormado(undefined) && !tokenBemFormado(null) && !tokenBemFormado(12345) && !tokenBemFormado({}))
ok('forma: recusa injeção', !tokenBemFormado("' or 1=1 --" + 'x'.repeat(31)))

// ── A impressão digital ─────────────────────────────────────────────────
eq('sha: 64 hexadecimais', /^[0-9a-f]{64}$/.test(shaDoToken(t1)), true)
eq('sha: o mesmo token dá a mesma impressão', shaDoToken(t1), shaDoToken(t1))
ok('sha: tokens diferentes, impressões diferentes', shaDoToken(t1) !== shaDoToken(t2))
ok('sha: a impressão não contém o token', !shaDoToken(t1).includes(t1))
eq('sha: valor conhecido (sha256 de "abc")', shaDoToken('abc'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')

// ── O endereço ──────────────────────────────────────────────────────────
eq('url: o token vai no fragmento', urlDoLink('https://app.exemplo.com', 'TOK'), 'https://app.exemplo.com/aceite#TOK')
eq('url: barra no fim da base não dobra', urlDoLink('https://app.exemplo.com/', 'TOK'), 'https://app.exemplo.com/aceite#TOK')
eq('url: várias barras no fim também não', urlDoLink('https://app.exemplo.com///', 'TOK'), 'https://app.exemplo.com/aceite#TOK')
const u = new URL(urlDoLink('https://app.exemplo.com', t1))
eq('url: o servidor não vê o token (caminho e busca sem ele)', [u.pathname, u.search, u.hash], ['/aceite', '', `#${t1}`])

// ── A validade ──────────────────────────────────────────────────────────
eq('validade: 30 dias', VALIDADE_DO_LINK_DIAS, 30)
const agora = new Date('2026-12-15T15:00:00Z')
eq('validade: expira 30 dias depois, no mesmo instante', expiraEm(agora), '2027-01-14T15:00:00.000Z')

// ── O e-mail ────────────────────────────────────────────────────────────
eq('e-mail: normaliza espaço e maiúscula', emailDoLink('  Maria@Exemplo.COM '), 'maria@exemplo.com')
eq('e-mail: vazio não serve', emailDoLink(''), null)
eq('e-mail: nulo não serve', emailDoLink(null), null)
eq('e-mail: sem @ não serve', emailDoLink('maria.exemplo.com'), null)
eq('e-mail: sem domínio não serve', emailDoLink('maria@'), null)
eq('e-mail: domínio sem ponto não serve', emailDoLink('maria@exemplo'), null)
eq('e-mail: dois @ não serve', emailDoLink('ma@ria@exemplo.com'), null)
eq('e-mail: espaço no meio não serve', emailDoLink('maria souza@exemplo.com'), null)
eq('e-mail: subdomínio e mais serve', emailDoLink('maria+contrato@mail.exemplo.com.br'), 'maria+contrato@mail.exemplo.com.br')

// ── O link ainda abre? ──────────────────────────────────────────────────
const link = (x: any = {}) => ({ id: 'l1', email: 'maria@exemplo.com', expira_em: '2027-01-14T15:00:00.000Z', encerrado_em: null, ...x })
eq('situação: válido', situacaoDoLink(link(), 'maria@exemplo.com', agora), 'valido')
eq('situação: não existe', situacaoDoLink(null, 'maria@exemplo.com', agora), 'inexistente')
eq('situação: encerrado (outro link no lugar)', situacaoDoLink(link({ encerrado_em: '2026-12-16T10:00:00Z' }), 'maria@exemplo.com', agora), 'encerrado')
eq('situação: venceu', situacaoDoLink(link({ expira_em: '2026-12-15T14:59:59Z' }), 'maria@exemplo.com', agora), 'expirado')
eq('situação: vence no instante exato = vencido', situacaoDoLink(link({ expira_em: '2026-12-15T15:00:00Z' }), 'maria@exemplo.com', agora), 'expirado')
eq('situação: um segundo antes de vencer ainda vale', situacaoDoLink(link({ expira_em: '2026-12-15T15:00:01Z' }), 'maria@exemplo.com', agora), 'valido')
eq('situação: data que não se lê é vencida', situacaoDoLink(link({ expira_em: 'amanhã' }), 'maria@exemplo.com', agora), 'expirado')
eq('situação: data com fuso também se lê pelo instante', situacaoDoLink(link({ expira_em: '2026-12-15T10:00:01-05:00' }), 'maria@exemplo.com', agora), 'valido')
eq('situação: o e-mail do cadastro mudou → o link morre', situacaoDoLink(link(), 'outra@exemplo.com', agora), 'email_mudou')
eq('situação: cadastro sem e-mail → o link morre', situacaoDoLink(link(), null, agora), 'email_mudou')
eq('situação: maiúscula e espaço não matam o link', situacaoDoLink(link({ email: 'Maria@Exemplo.com' }), ' MARIA@exemplo.COM ', agora), 'valido')
eq('situação: encerrado vence o vencido (a primeira resposta que serve)', situacaoDoLink(link({ encerrado_em: '2026-12-01T00:00:00Z', expira_em: '2026-01-01T00:00:00Z' }), 'x@y.com', agora), 'encerrado')
eq('situação: vencido vence o e-mail mudado', situacaoDoLink(link({ expira_em: '2026-01-01T00:00:00Z' }), 'x@y.com', agora), 'expirado')
// Varredura: dentro dos 30 dias vale; depois, nunca.
const criado = new Date('2026-12-01T12:00:00Z')
const l30 = link({ expira_em: expiraEm(criado) })
let dentro = true, fora = true
for (let h = 0; h < 30 * 24; h += 7) if (situacaoDoLink(l30, 'maria@exemplo.com', new Date(criado.getTime() + h * 3600e3)) !== 'valido') dentro = false
for (let h = 30 * 24; h < 60 * 24; h += 7) if (situacaoDoLink(l30, 'maria@exemplo.com', new Date(criado.getTime() + h * 3600e3)) !== 'expirado') fora = false
ok('varredura: vale em toda hora dos 30 dias', dentro)
ok('varredura: vencido em toda hora depois dos 30 dias', fora)

// ── Por onde vai o pedido ───────────────────────────────────────────────
eq('canal: com a migração e e-mail que serve → link (mesmo com login)', canalDoPedido({ linkDisponivel: true, email: ' Maria@Exemplo.com', temLogin: true }), { canal: 'link', email: 'maria@exemplo.com' })
eq('canal: sem login também vai pelo link (a carteira importada)', canalDoPedido({ linkDisponivel: true, email: 'maria@exemplo.com', temLogin: false }), { canal: 'link', email: 'maria@exemplo.com' })
const semMigComLogin = canalDoPedido({ linkDisponivel: false, email: 'maria@exemplo.com', temLogin: true }) as any
eq('canal: sem a migração, com login → portal, avisando o arquivo', [semMigComLogin.canal, semMigComLogin.aviso.includes(MIGRACAO_DO_LINK)], ['portal', true])
const semMigSemLogin = canalDoPedido({ linkDisponivel: false, email: 'maria@exemplo.com', temLogin: false }) as any
eq('canal: sem a migração e sem login → recusa apontando o arquivo', [semMigSemLogin.canal, semMigSemLogin.motivo.includes(MIGRACAO_DO_LINK)], ['nenhum', true])
const semEmailComLogin = canalDoPedido({ linkDisponivel: true, email: 'maria@', temLogin: true }) as any
eq('canal: e-mail que não serve, com login → portal, dizendo qual e-mail', [semEmailComLogin.canal, semEmailComLogin.aviso.includes('maria@')], ['portal', true])
const semEmailSemLogin = canalDoPedido({ linkDisponivel: true, email: '', temLogin: false }) as any
eq('canal: sem e-mail e sem login → recusa mandando à ficha', [semEmailSemLogin.canal, /ficha/.test(semEmailSemLogin.motivo), /vazio/.test(semEmailSemLogin.motivo)], ['nenhum', true, true])
// Varredura das oito combinações: o link só sai com a migração E um e-mail que serve.
for (const linkDisponivel of [true, false]) for (const email of ['maria@exemplo.com', 'ruim']) for (const temLogin of [true, false]) {
  const r = canalDoPedido({ linkDisponivel, email, temLogin }) as any
  const esperado = linkDisponivel && email !== 'ruim' ? 'link' : temLogin ? 'portal' : 'nenhum'
  eq(`canal: ${linkDisponivel ? 'com' : 'sem'} migração · e-mail ${email} · ${temLogin ? 'com' : 'sem'} login`, r.canal, esperado)
  if (r.canal === 'nenhum') ok(`canal: a recusa diz o que fazer (${linkDisponivel}/${email}/${temLogin})`, /balcão/.test(r.motivo))
}

console.log(`\n${passou} passaram, ${falhou} falharam`)
if (falhou) process.exit(1)
