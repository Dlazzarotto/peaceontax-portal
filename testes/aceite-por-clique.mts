// testes/aceite-por-clique.mts — o contrato recorrente aceito por clique
//
// Decisão do sócio (12/2026): o contrato recorrente sai do DocuSign. O
// cliente lê, marca que aceita e vai direto ao Stripe (débito) ou o contrato
// passa a valer (fatura); a equipe também aceita com ele no balcão. O aceite
// só vale como assinatura se provar O QUE, QUEM e QUANDO — e se o que foi
// aceito é o que vai ser cobrado. Aqui: as regras (lib/aceite-por-clique.ts)
// e os textos versionados (lib/texto-de-aceite.ts).

import {
  termosDoContrato, mesmosTermos, aceiteValido, situacaoDoAceite, decidirAceite, decidirAutorizacao,
  linhaDoAceite, ipDe, navegadorDe, autorizacaoDoContrato, autorizacaoVigente, assinaturasQueValem, sha256,
  ehContratoRecorrente, type LinhaDeAceite,
} from '../lib/aceite-por-clique.ts'
import {
  VERSAO_CONTRATO, VERSAO_AVULSO, VERSAO_REVOGACAO, idiomaDoAceite, clausulaDoAceite,
  textoDaAutorizacao, textoDaRevogacao, ROTULOS,
} from '../lib/texto-de-aceite.ts'
import { FIRM } from '../lib/firma.ts'

let passou = 0, falhou = 0
const eq = (n: string, a: any, b: any) => {
  JSON.stringify(a) === JSON.stringify(b) ? passou++
    : (falhou++, console.log('FALHOU:', n, '\n  obtido:', JSON.stringify(a), '\n  esperado:', JSON.stringify(b)))
}
const ok = (n: string, c: any) => c ? passou++ : (falhou++, console.log('FALHOU:', n))
const lanca = (n: string, f: () => unknown, pedaco: string) => {
  try { f(); falhou++; console.log('FALHOU (não lançou):', n) }
  catch (e) { String((e as Error).message).includes(pedaco) ? passou++ : (falhou++, console.log('FALHOU:', n, '\n  mensagem:', (e as Error).message)) }
}

// ── Os termos comerciais ────────────────────────────────────────────────
const plano = (x: any = {}) => ({
  id: 'p1', kind: 'monthly', collection_method: 'debito', status: 'awaiting_setup',
  billing_interval: 'monthly', monthly_amount: 470, discount: 50, due_day: 5,
  start_date: '2026-12-05', end_date: null, due_days: 0, ...x,
})
const itens = [
  { description: 'Bookkeeping', quantity: 1, unit_price: 350 },
  { description: '  Payroll ', quantity: 1, unit_price: 170 },
  { description: '   ', quantity: 1, unit_price: 999 },          // linha vazia não é termo
]
const T = termosDoContrato(plano(), itens)
eq('termos: forma, intervalo e valores em centavos', [T.forma, T.intervalo, T.valor, T.desconto, T.dia, T.inicio], ['debito', 'monthly', 47000, 5000, 5, '2026-12-05'])
eq('termos: linha vazia fica fora e a descrição perde os espaços', T.linhas, [{ d: 'Bookkeeping', q: 1, u: 35000 }, { d: 'Payroll', q: 1, u: 17000 }])
eq('termos: contrato comum não tem franquia', [T.transacoes, T.excedente], [null, null])
const Tbk = termosDoContrato(plano({ kind: 'bookkeeping', included_transactions: 100, overage_rate: null }), itens)
eq('termos: bookkeeping leva a franquia, e o excedente padrão é 1,25', [Tbk.transacoes, Tbk.excedente], [100, 125])
eq('termos: fatura e prazo', [termosDoContrato(plano({ collection_method: 'fatura', due_days: 15.4 }), []).forma, termosDoContrato(plano({ due_days: 15.4 }), []).prazo], ['fatura', 15])
eq('termos: data com hora fica só no dia', termosDoContrato(plano({ start_date: '2026-12-05T00:00:00+00:00' }), []).inicio, '2026-12-05')
eq('termos: dia vazio é nulo (semanal)', termosDoContrato(plano({ due_day: null }), []).dia, null)
eq('termos: 470.1 e 470.10 são o mesmo valor', termosDoContrato(plano({ monthly_amount: '470.10' }), []).valor, termosDoContrato(plano({ monthly_amount: 470.1 }), []).valor)

// O jsonb do banco devolve as chaves em outra ordem: tem de continuar igual.
const embaralhado = JSON.parse(JSON.stringify({ linhas: T.linhas, valor: T.valor, forma: T.forma, intervalo: T.intervalo, desconto: T.desconto, dia: T.dia, inicio: T.inicio, fim: T.fim, prazo: T.prazo, transacoes: T.transacoes, excedente: T.excedente }))
ok('mesmos termos: a ordem das chaves não importa', mesmosTermos(embaralhado, T))
ok('mesmos termos: valor diferente não é igual', !mesmosTermos({ ...T, valor: 47001 }, T))
ok('mesmos termos: linha a mais não é igual', !mesmosTermos({ ...T, linhas: [...T.linhas, { d: 'X', q: 1, u: 1 }] }, T))
ok('mesmos termos: ordem das LINHAS importa (é o que o cliente leu)', !mesmosTermos({ ...T, linhas: [...T.linhas].reverse() }, T))
ok('mesmos termos: nulo nunca é igual', !mesmosTermos(null, T) && !mesmosTermos(T, undefined))
ok('mesmos termos: termos vazios do banco não valem', !mesmosTermos({}, T))

// ── Qual aceite vale ────────────────────────────────────────────────────
const aceite = (x: Partial<LinhaDeAceite>): LinhaDeAceite => ({ id: 'a', criado_em: '2026-12-10T10:00:00+00:00', documento: 'contrato', plan_id: 'p1', termos: T, ...x })
eq('aceite: nenhum', aceiteValido([], 'p1', T), null)
eq('aceite: o deste contrato, com os termos de hoje, vale', aceiteValido([aceite({ id: 'a1' })], 'p1', T)?.id, 'a1')
eq('aceite: o de OUTRO contrato do cliente, com os mesmos termos, não vale por este', aceiteValido([aceite({ id: 'a1', plan_id: 'p2' })], 'p1', T), null)
eq('aceite: termos guardados com as chaves em outra ordem ainda valem', aceiteValido([aceite({ id: 'a1', termos: embaralhado })], 'p1', T)?.id, 'a1')
eq('aceite: contrato editado depois do aceite → velho', aceiteValido([aceite({ id: 'a1' })], 'p1', { ...T, valor: 50000 }), null)
eq('aceite: a autorização do cartão não é aceite de contrato', aceiteValido([aceite({ id: 'x', documento: 'cobranca_avulsa' })], 'p1', T), null)
{
  // A → B → A: o cliente aceitou B por último; voltar a A pede aceite de novo.
  const TB = { ...T, valor: 50000 }
  const lista = [aceite({ id: 'velhoA', criado_em: '2026-12-01T10:00:00+00:00', termos: T }), aceite({ id: 'B', criado_em: '2026-12-05T10:00:00+00:00', termos: TB })]
  eq('aceite: A → B → A não revive o aceite de A', aceiteValido(lista, 'p1', T), null)
  eq('aceite: o último (B) vale enquanto os termos são B', aceiteValido(lista, 'p1', TB)?.id, 'B')
  eq('aceite: a ordem da lista não importa, vale o mais recente', aceiteValido([...lista].reverse(), 'p1', TB)?.id, 'B')
}
{
  // Mesmo segundo, frações diferentes (o PostgREST corta os zeros à direita).
  const lista = [aceite({ id: 'antes', criado_em: '2026-12-05T10:00:00.1+00:00', termos: { ...T, valor: 1 } }), aceite({ id: 'depois', criado_em: '2026-12-05T10:00:00.12+00:00' })]
  eq('aceite: dentro do mesmo segundo, o mais recente ganha', aceiteValido(lista, 'p1', T)?.id, 'depois')
}
{
  // O segundo INTEIRO e a fração do mesmo segundo: o Postgres grava
  // "10:00:00+00:00" quando o microssegundo é zero. Pelo texto (localeCompare),
  // o inteiro passava por mais recente — e valia o aceite errado.
  const lista = [aceite({ id: 'antes', criado_em: '2026-12-05T10:00:00+00:00', termos: { ...T, valor: 1 } }), aceite({ id: 'depois', criado_em: '2026-12-05T10:00:00.5+00:00' })]
  eq('aceite: o segundo inteiro vem ANTES da fração do mesmo segundo', aceiteValido(lista, 'p1', T)?.id, 'depois')
  eq('aceite: idem, com a lista ao contrário', aceiteValido([...lista].reverse(), 'p1', T)?.id, 'depois')
}
{
  // O mesmo instante com deslocamentos diferentes: 07:00 em -04:00 é 11:00 UTC.
  const lista = [aceite({ id: 'antes', criado_em: '2026-12-05T10:30:00+00:00', termos: { ...T, valor: 1 } }), aceite({ id: 'depois', criado_em: '2026-12-05T07:00:00-04:00' })]
  eq('aceite: deslocamentos de fuso diferentes — vale o instante, não o texto', aceiteValido(lista, 'p1', T)?.id, 'depois')
  // Virada do horário de verão: 01:30 EDT (05:30 UTC) vem antes de 01:10 EST (06:10 UTC).
  const virada = [aceite({ id: 'antes', criado_em: '2026-11-01T01:30:00-04:00', termos: { ...T, valor: 1 } }), aceite({ id: 'depois', criado_em: '2026-11-01T01:10:00-05:00' })]
  eq('aceite: na virada do horário de verão, vale o instante', aceiteValido(virada, 'p1', T)?.id, 'depois')
  eq('aceite: data que não se lê nunca é a mais recente', aceiteValido([aceite({ id: 'ruim', criado_em: 'ontem', termos: { ...T, valor: 1 } }), aceite({ id: 'bom' })], 'p1', T)?.id, 'bom')
}

// ── O que o contrato espera do cliente ──────────────────────────────────
eq('situação: parcelamento não é aceito por clique', situacaoDoAceite({ plano: plano({ kind: 'installments' }), aceito: false, pedidoEm: null }), 'nada')
eq('situação: débito aguardando o cadastro, sem aceite → aceitar', situacaoDoAceite({ plano: plano(), aceito: false, pedidoEm: null }), 'aceitar')
eq('situação: débito aguardando o cadastro, aceito → cadastrar o débito', situacaoDoAceite({ plano: plano(), aceito: true, pedidoEm: null }), 'cadastrar_debito')
eq('situação: débito em rascunho não chega ao cliente', situacaoDoAceite({ plano: plano({ status: 'draft' }), aceito: false, pedidoEm: '2026-12-01' }), 'nada')
eq('situação: débito ativo não pede nada', situacaoDoAceite({ plano: plano({ status: 'active' }), aceito: false, pedidoEm: null }), 'nada')
const fat = (x: any = {}) => plano({ collection_method: 'fatura', status: 'draft', ...x })
eq('situação: fatura em rascunho que a equipe NÃO enviou não aparece', situacaoDoAceite({ plano: fat(), aceito: false, pedidoEm: null }), 'nada')
eq('situação: fatura enviada para aceite → aceitar', situacaoDoAceite({ plano: fat(), aceito: false, pedidoEm: '2026-12-01' }), 'aceitar')
eq('situação: fatura aceita e ainda rascunho → falta ativar (é da equipe)', situacaoDoAceite({ plano: fat(), aceito: true, pedidoEm: '2026-12-01' }), 'falta_ativar')
eq('situação: fatura ativa não pede nada', situacaoDoAceite({ plano: fat({ status: 'active' }), aceito: false, pedidoEm: '2026-12-01' }), 'nada')
eq('situação: sem plano', situacaoDoAceite({ plano: null, aceito: false, pedidoEm: null }), 'nada')
ok('recorrente: monthly e bookkeeping sim; installments e vazio não', ehContratoRecorrente('monthly') && ehContratoRecorrente('bookkeeping') && !ehContratoRecorrente('installments') && !ehContratoRecorrente(undefined))

// ── Pode aceitar? ───────────────────────────────────────────────────────
const SHA = sha256('contrato')
const SHA_AUT = sha256('autorização')
const base = { plano: plano(), situacao: 'aceitar' as const, origem: 'portal' as const, marcouContrato: true, shaVisto: SHA, shaAtual: SHA, marcouAvulso: false, shaAvulsoAtual: SHA_AUT }
eq('decidir: portal, débito → Stripe', decidirAceite(base), { ok: true, depois: 'stripe' })
eq('decidir: portal, fatura → ativar', decidirAceite({ ...base, plano: fat() }), { ok: true, depois: 'ativar' })
eq('decidir: o portal só aceita o que espera o aceite', decidirAceite({ ...base, situacao: 'cadastrar_debito' }).ok, false)
eq('decidir: contrato encerrado', decidirAceite({ ...base, plano: plano({ status: 'cancelled' }) }), { ok: false, motivo: 'Este contrato foi encerrado.', status: 409 })
eq('decidir: parcelamento não é aceito aqui (404)', (decidirAceite({ ...base, plano: plano({ kind: 'installments' }) }) as any).status, 404)
eq('decidir: caixa desmarcada (400)', (decidirAceite({ ...base, marcouContrato: false }) as any).status, 400)
eq('decidir: "true" em texto não é marcar', (decidirAceite({ ...base, marcouContrato: 'true' }) as any).status, 400)
eq('decidir: o contrato mudou entre abrir e aceitar (409)', (decidirAceite({ ...base, shaVisto: sha256('outro') }) as any).status, 409)
eq('decidir: sem o sha do que viu (409)', (decidirAceite({ ...base, shaVisto: undefined }) as any).status, 409)
eq('decidir: autorização marcada com o texto mudado (409)', (decidirAceite({ ...base, marcouAvulso: true, shaAvulsoVisto: sha256('velha') }) as any).status, 409)
eq('decidir: autorização marcada sem texto atual (409)', (decidirAceite({ ...base, marcouAvulso: true, shaAvulsoVisto: SHA_AUT, shaAvulsoAtual: null }) as any).status, 409)
eq('decidir: autorização marcada com o texto certo', decidirAceite({ ...base, marcouAvulso: true, shaAvulsoVisto: SHA_AUT }).ok, true)
eq('decidir: autorização desmarcada não confere o sha dela', decidirAceite({ ...base, marcouAvulso: false, shaAvulsoVisto: 'lixo' }).ok, true)
const balcao = { ...base, origem: 'balcao' as const, situacao: 'nada' as const, nomeDigitado: 'Maria Souza' }
eq('decidir: balcão aceita rascunho de fatura sem "enviar" antes', decidirAceite({ ...balcao, plano: fat() }), { ok: true, depois: 'ativar' })
eq('decidir: balcão aceita débito em rascunho', decidirAceite({ ...balcao, plano: plano({ status: 'draft' }) }), { ok: true, depois: 'stripe' })
eq('decidir: balcão aceita débito aguardando o cadastro', decidirAceite(balcao).ok, true)
eq('decidir: balcão não aceita contrato que já cobra', (decidirAceite({ ...balcao, plano: plano({ status: 'active' }) }) as any).status, 409)
eq('decidir: balcão não aceita fatura ativa', (decidirAceite({ ...balcao, plano: fat({ status: 'active' }) }) as any).status, 409)
eq('decidir: balcão exige o nome (400)', (decidirAceite({ ...balcao, nomeDigitado: '  Jo  ' }) as any).status, 400)
eq('decidir: balcão com nome curto mas válido', decidirAceite({ ...balcao, nomeDigitado: 'Ana' }).ok, true)
eq('decidir: o portal não pede nome', decidirAceite({ ...base, nomeDigitado: '' }).ok, true)
// O link do e-mail é o cliente SOZINHO, como o portal: só o que a equipe enviou.
const peloEmail = { ...base, origem: 'email' as const }
eq('decidir: link do e-mail, débito → Stripe', decidirAceite(peloEmail), { ok: true, depois: 'stripe' })
eq('decidir: link do e-mail, fatura → ativar', decidirAceite({ ...peloEmail, plano: fat() }), { ok: true, depois: 'ativar' })
eq('decidir: link do e-mail não aceita rascunho que não foi enviado', (decidirAceite({ ...peloEmail, situacao: 'nada', plano: plano({ status: 'draft' }) }) as any).status, 409)
eq('decidir: link do e-mail não aceita o que já espera o débito', (decidirAceite({ ...peloEmail, situacao: 'cadastrar_debito' }) as any).status, 409)
eq('decidir: link do e-mail não pede nome', decidirAceite({ ...peloEmail, nomeDigitado: '' }).ok, true)
eq('decidir: link do e-mail confere o sha como o portal', (decidirAceite({ ...peloEmail, shaVisto: sha256('outro') }) as any).status, 409)
eq('decidir: link do e-mail exige a caixa marcada', (decidirAceite({ ...peloEmail, marcouContrato: 'true' }) as any).status, 400)
eq('decidir: link do e-mail não aceita contrato encerrado', (decidirAceite({ ...peloEmail, plano: plano({ status: 'completed' }) }) as any).status, 409)

eq('autorizar: desmarcada', (decidirAutorizacao({ origem: 'portal', marcou: false, shaVisto: SHA_AUT, shaAtual: SHA_AUT }) as any).status, 400)
eq('autorizar: texto mudou', (decidirAutorizacao({ origem: 'portal', marcou: true, shaVisto: 'x', shaAtual: SHA_AUT }) as any).status, 409)
eq('autorizar: balcão sem nome', (decidirAutorizacao({ origem: 'balcao', marcou: true, shaVisto: SHA_AUT, shaAtual: SHA_AUT, nomeDigitado: '' }) as any).status, 400)
eq('autorizar: portal', decidirAutorizacao({ origem: 'portal', marcou: true, shaVisto: SHA_AUT, shaAtual: SHA_AUT }), { ok: true })
eq('autorizar: balcão com nome', decidirAutorizacao({ origem: 'balcao', marcou: true, shaVisto: SHA_AUT, shaAtual: SHA_AUT, nomeDigitado: 'Maria Souza' }), { ok: true })

// ── A linha da prova ────────────────────────────────────────────────────
const pedido = { clientId: 'c1', planId: 'p1', documento: 'contrato' as const, versao: VERSAO_CONTRATO, texto: '<p>contrato</p>', origem: 'portal' as const, userId: 'u1', termos: T }
const L = linhaDoAceite(pedido)
eq('linha: o sha256 é do texto gravado', L.texto_sha256, sha256('<p>contrato</p>'))
eq('linha: portal grava o login e não a equipe', [L.user_id, L.staff_id, L.origem], ['u1', null, 'portal'])
eq('linha: os termos vão junto', L.termos, T)
const Lb = linhaDoAceite({ ...pedido, origem: 'balcao', staffId: 's1', userId: 'u1', nomeDigitado: '  Maria Souza  ' })
eq('linha: balcão grava a equipe e o nome, e NÃO o login', [Lb.user_id, Lb.staff_id, Lb.nome_digitado], [null, 's1', 'Maria Souza'])
eq('linha: sem termos grava objeto vazio', linhaDoAceite({ ...pedido, documento: 'cobranca_avulsa', planId: null, termos: undefined }).termos, {})
lanca('linha: documento desconhecido', () => linhaDoAceite({ ...pedido, documento: 'outro' as any }), 'documento')
lanca('linha: origem desconhecida', () => linhaDoAceite({ ...pedido, origem: 'whatsapp' as any }), 'origem')
// Pelo link do e-mail: o link e o endereço são a prova de quem; nada de login nem equipe.
const Le = linhaDoAceite({ ...pedido, origem: 'email', userId: 'u1', staffId: 's1', linkId: 'l1', emailDestino: '  Maria@Exemplo.COM ' })
eq('linha: e-mail grava o link e o endereço normalizado', [Le.link_id, Le.email_destino, Le.origem], ['l1', 'maria@exemplo.com', 'email'])
eq('linha: e-mail NÃO grava login nem equipe, mesmo se vierem', [Le.user_id, Le.staff_id, Le.nome_digitado], [null, null, null])
ok('linha: portal e balcão NÃO levam as colunas do link (o insert de antes, que vale sem a migração do link)',
  !('link_id' in L) && !('email_destino' in L) && !('link_id' in Lb) && !('email_destino' in Lb))
lanca('linha: e-mail sem o link', () => linhaDoAceite({ ...pedido, origem: 'email', emailDestino: 'maria@exemplo.com' }), 'link')
lanca('linha: e-mail sem o endereço', () => linhaDoAceite({ ...pedido, origem: 'email', linkId: 'l1' }), 'e-mail')
lanca('linha: e-mail com endereço que não serve', () => linhaDoAceite({ ...pedido, origem: 'email', linkId: 'l1', emailDestino: 'maria@' }), 'e-mail')
lanca('linha: sem texto não prova nada', () => linhaDoAceite({ ...pedido, texto: '   ' }), 'sem texto')
lanca('linha: contrato sem contrato', () => linhaDoAceite({ ...pedido, planId: null }), 'sem contrato')
lanca('linha: portal sem login', () => linhaDoAceite({ ...pedido, userId: null }), 'login')
lanca('linha: balcão sem a equipe', () => linhaDoAceite({ ...pedido, origem: 'balcao', nomeDigitado: 'Maria' }), 'balcão')
lanca('linha: balcão sem o nome', () => linhaDoAceite({ ...pedido, origem: 'balcao', staffId: 's1', nomeDigitado: 'Ma' }), 'balcão')

// ── De onde veio ────────────────────────────────────────────────────────
const cab = (h: Record<string, string>) => (n: string) => h[n] ?? null
eq('ip: o primeiro do x-forwarded-for', ipDe(cab({ 'x-forwarded-for': '203.0.113.7, 10.0.0.1' })), '203.0.113.7')
eq('ip: IPv6', ipDe(cab({ 'x-forwarded-for': '2001:db8::1' })), '2001:db8::1')
eq('ip: x-real-ip na falta do outro', ipDe(cab({ 'x-real-ip': '198.51.100.4' })), '198.51.100.4')
eq('ip: lixo não entra', ipDe(cab({ 'x-forwarded-for': '<script>' })), null)
eq('ip: comprido demais não entra', ipDe(cab({ 'x-forwarded-for': '1'.repeat(65) })), null)
eq('ip: ausente', ipDe(cab({})), null)
eq('navegador: cortado em 400', navegadorDe(cab({ 'user-agent': 'x'.repeat(900) }))?.length, 400)
eq('navegador: ausente', navegadorDe(cab({})), null)

// ── A autorização do cartão feita com o contrato ────────────────────────
{
  const av = (id: string, criado: string, plan: string | null = 'p1', doc = 'cobranca_avulsa'): LinhaDeAceite => ({ id, criado_em: criado, documento: doc, plan_id: plan })
  eq('avulsa: a do contrato', autorizacaoDoContrato([av('v1', '2026-12-01T10:00:00+00:00')], 'p1')?.id, 'v1')
  eq('avulsa: a de outro contrato não serve', autorizacaoDoContrato([av('v1', '2026-12-01T10:00:00+00:00', 'p2')], 'p1'), null)
  eq('avulsa: revogada depois → não vale', autorizacaoDoContrato([av('v1', '2026-12-01T10:00:00+00:00'), av('r', '2026-12-02T10:00:00+00:00', null, 'revogacao_avulsa')], 'p1'), null)
  eq('avulsa: revogação ANTES dela não a desfaz', autorizacaoDoContrato([av('r', '2026-11-30T10:00:00+00:00', null, 'revogacao_avulsa'), av('v1', '2026-12-01T10:00:00+00:00')], 'p1')?.id, 'v1')
  eq('avulsa: a mais recente do contrato', autorizacaoDoContrato([av('v1', '2026-12-01T10:00:00+00:00'), av('v2', '2026-12-03T10:00:00+00:00')], 'p1')?.id, 'v2')
  eq('avulsa: revogada na fração do MESMO segundo (o inteiro vem antes) → não vale',
    autorizacaoDoContrato([av('v1', '2026-12-01T10:00:00+00:00'), av('r', '2026-12-01T10:00:00.5+00:00', null, 'revogacao_avulsa')], 'p1'), null)

  // A autorização com ESTE id (o que o webhook pergunta antes de guardar o cartão)
  eq('vigente: existe e não foi revogada', autorizacaoVigente([av('v1', '2026-12-01T10:00:00+00:00', null)], 'v1')?.id, 'v1')
  eq('vigente: revogada depois → não vale', autorizacaoVigente([av('v1', '2026-12-01T10:00:00+00:00', null), av('r', '2026-12-02T10:00:00+00:00', null, 'revogacao_avulsa')], 'v1'), null)
  eq('vigente: revogação ANTES dela não a desfaz', autorizacaoVigente([av('r', '2026-11-30T10:00:00+00:00', null, 'revogacao_avulsa'), av('v1', '2026-12-01T10:00:00+00:00', null)], 'v1')?.id, 'v1')
  eq('vigente: revogada na fração do mesmo segundo → não vale', autorizacaoVigente([av('v1', '2026-12-01T10:00:00+00:00', null), av('r', '2026-12-01T10:00:00.5+00:00', null, 'revogacao_avulsa')], 'v1'), null)
  eq('vigente: revogação com outro deslocamento de fuso, DEPOIS no instante → não vale', autorizacaoVigente([av('v1', '2026-12-01T10:30:00+00:00', null), av('r', '2026-12-01T07:00:00-04:00', null, 'revogacao_avulsa')], 'v1'), null)
  eq('vigente: o id de um aceite de CONTRATO não autoriza cartão', autorizacaoVigente([av('c1', '2026-12-01T10:00:00+00:00', 'p1', 'contrato')], 'c1'), null)
  eq('vigente: id que não existe', autorizacaoVigente([av('v1', '2026-12-01T10:00:00+00:00', null)], 'outro'), null)
  eq('vigente: lista vazia ou nula', [autorizacaoVigente([], 'v1'), autorizacaoVigente(null as any, 'v1')], [null, null])
  eq('vigente: autorizar de novo depois de revogar vale pela NOVA', [
    autorizacaoVigente([av('v1', '2026-12-01T10:00:00+00:00', null), av('r', '2026-12-02T10:00:00+00:00', null, 'revogacao_avulsa'), av('v2', '2026-12-03T10:00:00+00:00', null)], 'v1'),
    autorizacaoVigente([av('v1', '2026-12-01T10:00:00+00:00', null), av('r', '2026-12-02T10:00:00+00:00', null, 'revogacao_avulsa'), av('v2', '2026-12-03T10:00:00+00:00', null)], 'v2')?.id,
  ], [null, 'v2'])
}

// ── A assinatura antiga do DocuSign ─────────────────────────────────────
{
  const m = (o: Record<string, string>) => new Map(Object.entries(o))
  const v = assinaturasQueValem(
    m({ semEdicao: '2026-11-01T10:00:00+00:00', editouAntes: '2026-11-05T10:00:00+00:00', editouDepois: '2026-11-01T10:00:00+00:00', dataRuim: 'ontem', mesmoInstante: '2026-11-01T10:00:00+00:00', edicaoRuim: '2026-11-01T10:00:00+00:00' }),
    m({ editouAntes: '2026-11-01T10:00:00+00:00', editouDepois: '2026-11-03T10:00:00+00:00', mesmoInstante: '2026-11-01T10:00:00+00:00', edicaoRuim: 'xx' }),
  )
  eq('docusign: assinado sem edição vale; editado antes vale; depois não', [...v].sort(), ['editouAntes', 'semEdicao'])
}

// ── Os textos ───────────────────────────────────────────────────────────
ok('versões: três, distintas', new Set([VERSAO_CONTRATO, VERSAO_AVULSO, VERSAO_REVOGACAO]).size === 3)
eq('idioma: pt, es, e inglês na falta', [idiomaDoAceite('PT'), idiomaDoAceite('es'), idiomaDoAceite(undefined), idiomaDoAceite('fr')], ['pt', 'es', 'en', 'en'])
for (const l of ['pt', 'es', 'en'] as const) {
  const t = textoDaAutorizacao(l, 'Maria Souza')
  ok(`autorização ${l}: os seis itens`, [1, 2, 3, 4, 5, 6].every(n => t.includes(`\n${n}. `)))
  ok(`autorização ${l}: diz QUEM autoriza`, t.includes('Maria Souza'))
  ok(`autorização ${l}: diz a firma, o endereço e o e-mail de cancelamento`, t.includes(FIRM.name) && t.includes(FIRM.address) && t.includes(FIRM.email))
  eq(`autorização ${l}: o mesmo texto dá o mesmo sha (prova reproduzível)`, sha256(textoDaAutorizacao(l, 'Maria Souza')), sha256(t))
  ok(`autorização ${l}: nome diferente, texto diferente`, sha256(textoDaAutorizacao(l, 'João')) !== sha256(t))
  ok(`autorização ${l}: sem nome não fica vazio`, textoDaAutorizacao(l, '  ').includes('—'))
  ok(`revogação ${l}: diz quem`, textoDaRevogacao(l, 'Maria Souza').includes('Maria Souza'))
  const R = ROTULOS[l]
  ok(`rótulos ${l}: todos preenchidos`, Object.values(R).every(v => String(v).trim().length > 5))
}
ok('autorização: o item 5 diz que conta bancária pede aprovação a cada vez', textoDaAutorizacao('pt', 'X').includes('Cobrança avulsa em conta bancária pede a minha aprovação a cada vez'))
for (const l of ['pt', 'en'] as const) {
  const c = clausulaDoAceite(l)
  ok(`cláusula ${l}: cita o E-SIGN e a lei de Massachusetts`, c.paragrafos.join(' ').includes('E-SIGN') && c.paragrafos.join(' ').includes('110G'))
  ok(`cláusula ${l}: diz que a cópia vai por e-mail`, /e-mail|e-mails/.test(c.paragrafos.join(' ')))
}

console.log(`\n${passou} passaram, ${falhou} falharam`)
process.exit(falhou ? 1 : 0)
