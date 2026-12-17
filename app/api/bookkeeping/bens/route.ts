// /api/bookkeeping/bens — o cadastro de bens e a depreciação de um cliente.
//
// GET   ?clientId=…[&ate=YYYY-MM-DD][&mes=YYYY-MM] — os bens, a situação de
//       cada um na data (`ate`, padrão hoje), o cronograma, as linhas que o
//       livro já tem de cada um e a PRÉVIA da depreciação até o fim do mês
//       `mes` (padrão: o último mês completo). Equipe com acesso ao cliente.
//       &parte=conferencia — só a conferência com o Balanço na data (lê o
//       livro inteiro do cliente: é pedido à parte para a lista abrir rápido).
//       &parte=compras — as compras do livro (saída classificada em conta de
//       ativo) que ainda não estão ligadas a um bem.
// POST  { clientId, bem: <formulário>, origemDoCusto: 'compra'|'abertura',
//       compraTxId?, motivo, senha } — cadastra. 'abertura': o bem é anterior
//       ao sistema e o custo entra como saldo de abertura; 'compra': a compra
//       já está no livro, na conta do bem (o custo não entra de novo).
// PATCH { clientId, acao, motivo, senha, … }
//       'editar'    { id, atualizadoEm, bem, compraTxId? }
//       'excluir'   { id } — só sem depreciação lançada; a abertura é estornada
//       'depreciar' { mes, total, ultimoNumero } — lança a prévia do mês;
//                   `total` é o que a tela mostrou e tem de bater
//       'baixar'    { id, data, contaResultado, valorContabil, ultimoNumero }
//
// Quem grava: sócio ou gerente, por NÍVEL (podeLancarNoRazao), com a PRÓPRIA
// senha e o motivo (princípio 3). As regras moram em lib/depreciacao.ts (o
// cálculo, a baixa) e lib/bens-formulario.ts (o formulário); o banco confere
// de novo (sql/razao-geral-funcao-v1.sql) — esta rota só pede.
//
// A depreciação é "o que o cálculo manda menos o que o livro já tem": a rota
// relê tudo na hora de lançar, recalcula e só lança se der o MESMO total que
// a tela mostrou; e passa ao banco o último número do razão que a tela leu e
// a versão de cada bem que ela própria leu — com qualquer mudança no meio, o
// banco recusa em vez de lançar em dobro.

import { NextRequest, NextResponse } from 'next/server'
import { getAuth, canAccessClient, serviceDb } from '@/lib/api-auth'
import { getStaffLevel } from '@/lib/staff-perms'
import { conferirSenhaDaPessoa } from '@/lib/senha-da-pessoa'
import { dataDaFirma } from '@/lib/dia-da-firma'
import {
  CATEGORIAS_DE_BEM, GRUPOS_DA_CONTA_DO_BEM, GRUPOS_DA_DESPESA, GRUPOS_DO_RESULTADO_DA_BAIXA,
  cronograma, situacaoNaData, linhasDaDepreciacao, linhasDaBaixa, validarBem, conferirComOLivro, travasDoBem,
  ultimoLancamentoVivo, dataValida, mesDe, mesDoTexto, mesPorExtenso, textoDoMes,
} from '@/lib/depreciacao'
import { pedidoDoFormulario, bemParaOBanco } from '@/lib/bens-formulario'
import {
  podeLancarNoRazao, validarLancamento, contaForaDoDiario, valorEmDolar,
  CONTAS_FORA_DO_DIARIO, LINHAS_MAXIMAS, MOTIVO_MINIMO,
} from '@/lib/razao'
import { chamarRazao, ultimoNumeroDoRazao, FaltaMigracaoDoRazao, MIGRACAO_RAZAO } from '@/lib/razao-servidor'
import { lerBens, lerPlanoDoRazao, saldosNoBalanco, comprasCandidatas, lerCompra, type BemLido } from '@/lib/bens-servidor'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
/** As contas do formulário, por uso. */
const SUGESTOES = { acumulada: 'Accumulated Depreciation', despesa: 'Depreciation Expense', resultado: 'Gain (Loss) on Sale of Assets' }

export async function GET(req: NextRequest) {
  const auth = await getAuth()
  if (!auth?.isStaff) return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 })
  const sp = req.nextUrl.searchParams
  const clientId = sp.get('clientId') || ''
  if (!UUID.test(clientId)) return NextResponse.json({ error: 'clientId inválido' }, { status: 400 })
  if (!(await canAccessClient(auth, clientId))) return NextResponse.json({ error: 'Sem acesso' }, { status: 403 })
  const hoje = dataDaFirma()
  const ate = sp.get('ate') || hoje
  if (!dataValida(ate)) return NextResponse.json({ error: 'Data inválida.' }, { status: 400 })
  const db = serviceDb()
  const parte = sp.get('parte')

  if (parte === 'conferencia') {
    const lidos = await lerBens(db, clientId)
    if ('erro' in lidos) return NextResponse.json({ error: lidos.erro }, { status: 500 })
    if (!lidos.disponivel) return NextResponse.json({ disponivel: false, migracao: MIGRACAO_RAZAO, conferencia: [] })
    const saldos = await saldosNoBalanco(db, clientId, ate)
    if ('erro' in saldos) return NextResponse.json({ error: `Conferência não feita — ${saldos.erro}` }, { status: 500 })
    return NextResponse.json({ disponivel: true, ate, conferencia: conferirComOLivro({ bens: lidos.bens, linhasPorBem: lidos.linhasPorBem, data: ate, saldoNoLivro: saldos.saldo }) })
  }

  if (parte === 'compras') {
    const [lidos, planoLido] = await Promise.all([lerBens(db, clientId), lerPlanoDoRazao(db)])
    if ('erro' in lidos) return NextResponse.json({ error: lidos.erro }, { status: 500 })
    if ('erro' in planoLido) return NextResponse.json({ error: planoLido.erro }, { status: 500 })
    const ligadas = new Set(lidos.bens.filter(b => b.situacao !== 'excluido' && b.compraTxId).map(b => String(b.compraTxId)))
    const r = await comprasCandidatas(db, clientId, planoLido.plano, ligadas)
    if ('erro' in r) return NextResponse.json({ error: r.erro }, { status: 500 })
    return NextResponse.json(r)
  }

  // A prévia: até o fim do mês pedido, ou do último mês completo
  const mesPedido = sp.get('mes')
  const mes = mesPedido ? mesDoTexto(mesPedido) : mesDe(hoje) - 1
  if (mes === null) return NextResponse.json({ error: 'Mês inválido.' }, { status: 400 })
  if (mes > mesDe(hoje)) return NextResponse.json({ error: 'A depreciação não se lança para um mês futuro.' }, { status: 400 })

  // O último número ANTES dos bens: se algo for lançado entre as duas
  // leituras, o número fica velho e o banco recusa o lançamento desta prévia.
  let ultimoNumero = 0
  try { ultimoNumero = await ultimoNumeroDoRazao(db, clientId) }
  catch (e) {
    if (!(e instanceof FaltaMigracaoDoRazao)) return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
  const [lidos, planoLido, nivel] = await Promise.all([lerBens(db, clientId), lerPlanoDoRazao(db), getStaffLevel(auth.userId)])
  if ('erro' in lidos) return NextResponse.json({ error: lidos.erro }, { status: 500 })
  if ('erro' in planoLido) return NextResponse.json({ error: planoLido.erro }, { status: 500 })

  const contasDe = (grupos: readonly string[]) => Array.from(planoLido.plano.entries())
    .filter(([n, c]) => c.active && n === n.trim() && !contaForaDoDiario(n) && grupos.includes(c.kind))
    .map(([n]) => n).sort((a, b) => a.localeCompare(b, 'en', { sensitivity: 'base' }))
  const ativas = (nome: string) => planoLido.plano.get(nome)?.active ? nome : ''

  const previa = linhasDaDepreciacao({ bens: lidos.bens, linhasPorBem: lidos.linhasPorBem, mes })
  return NextResponse.json({
    disponivel: lidos.disponivel,
    ...(lidos.disponivel ? {} : { migracao: MIGRACAO_RAZAO }),
    hoje, ate,
    ultimoNumero,
    podeLancar: podeLancarNoRazao(nivel),
    bens: lidos.bens.map(b => {
      const linhas = lidos.linhasPorBem.get(b.id) || []
      return {
        ...b,
        linhas,
        situacaoNaData: situacaoNaData(b, linhas, ate),
        cronograma: cronograma(b),
        ultimoLancamento: ultimoLancamentoVivo(linhas),
        travas: travasDoBem(linhas),
      }
    }),
    previa: {
      mes: textoDoMes(mes), rotulo: mesPorExtenso(mes), ate: previa.ate,
      total: previa.total, porBem: previa.porBem, pulados: previa.pulados, linhas: previa.linhas.length,
    },
    categorias: CATEGORIAS_DE_BEM,
    contas: {
      ativo: contasDe(GRUPOS_DA_CONTA_DO_BEM),
      despesa: contasDe(GRUPOS_DA_DESPESA),
      resultado: contasDe(GRUPOS_DO_RESULTADO_DA_BAIXA),
    },
    sugestoes: {
      acumulada: ativas(SUGESTOES.acumulada), despesa: ativas(SUGESTOES.despesa), resultado: ativas(SUGESTOES.resultado),
    },
    contasDoSistema: CONTAS_FORA_DO_DIARIO,
    motivoMinimo: MOTIVO_MINIMO,
  })
}

/** O nível e o acesso ao cliente: o mesmo funil para toda gravação. */
async function quemGrava(clientId: unknown): Promise<{ userId: string; clientId: string } | NextResponse> {
  const auth = await getAuth()
  if (!auth?.isStaff) return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 })
  if (!podeLancarNoRazao(await getStaffLevel(auth.userId))) {
    return NextResponse.json({ error: 'Cadastrar bens e lançar a depreciação é do sócio ou do gerente.' }, { status: 403 })
  }
  const id = String(clientId || '')
  if (!UUID.test(id)) return NextResponse.json({ error: 'clientId inválido' }, { status: 400 })
  if (!(await canAccessClient(auth, id))) return NextResponse.json({ error: 'Sem acesso' }, { status: 403 })
  return { userId: auth.userId, clientId: id }
}

function respostaDoBanco(e: unknown): NextResponse {
  if (e instanceof FaltaMigracaoDoRazao) return NextResponse.json({ error: e.message }, { status: 409 })
  return NextResponse.json({ error: `Nada foi gravado (é tudo ou nada): ${(e as Error).message}` }, { status: 500 })
}

const motivoOk = (m: unknown) => String(m || '').trim().length >= MOTIVO_MINIMO
const RECADO_DO_MOTIVO = `Escreva o motivo (mínimo ${MOTIVO_MINIMO} caracteres): ele fica na trilha.`

/** A compra do livro que se liga ao bem: do cliente, na conta do bem, de nenhum outro bem. */
async function conferirCompra(
  db: ReturnType<typeof serviceDb>, clientId: string, compraTxId: string, contaDoBem: string, bens: BemLido[], ignorar?: string,
): Promise<{ aviso: string | null } | { erro: string; status: number }> {
  if (!UUID.test(compraTxId)) return { erro: 'Compra inválida.', status: 400 }
  const r = await lerCompra(db, clientId, compraTxId)
  if ('erro' in r) return { erro: r.erro, status: 500 }
  if (!r.compra) return { erro: 'A compra escolhida não é deste cliente (ou não existe mais). Carregue de novo.', status: 400 }
  if (r.compra.conta.trim() !== contaDoBem) {
    return { erro: `A compra está classificada em "${r.compra.conta || 'sem conta'}", e a conta do bem é "${contaDoBem}". Reclassifique a compra para a conta do bem (ou escolha a conta dela) — senão o custo fica numa conta e o bem noutra, e o Balanço não mostra o bem.`, status: 400 }
  }
  const outro = bens.find(b => b.id !== ignorar && b.situacao !== 'excluido' && b.compraTxId === compraTxId)
  if (outro) return { erro: `Esta compra já está ligada ao bem "${outro.descricao}".`, status: 409 }
  const aviso = ['approved', 'reviewed'].includes(r.compra.status) ? null
    : `A compra ainda não foi aprovada no Banking: até ser aprovada, o custo aparece no Balanço em "Transactions Awaiting Review", não na conta do bem.`
  return { aviso }
}

export async function POST(req: NextRequest) {
  let b: any
  try { b = await req.json() } catch { return NextResponse.json({ error: 'Pedido inválido.' }, { status: 400 }) }
  const quem = await quemGrava(b?.clientId)
  if (quem instanceof NextResponse) return quem

  const f = pedidoDoFormulario(b.bem || {})
  if (f.ok === false) return NextResponse.json({ error: f.erro }, { status: 400 })
  if (b.origemDoCusto !== 'compra' && b.origemDoCusto !== 'abertura') {
    return NextResponse.json({ error: 'Diga de onde vem o custo: a compra está no livro, ou o bem é anterior ao sistema (saldo de abertura).' }, { status: 400 })
  }
  const lancarCusto = b.origemDoCusto === 'abertura'
  const compraTxId = b.compraTxId ? String(b.compraTxId) : null
  if (lancarCusto && compraTxId) {
    return NextResponse.json({ error: 'Com a compra no livro o custo não entra como saldo de abertura (entraria duas vezes). Escolha um dos dois.' }, { status: 400 })
  }
  if (!motivoOk(b.motivo)) return NextResponse.json({ error: RECADO_DO_MOTIVO }, { status: 400 })

  const db = serviceDb()
  const [planoLido, lidos] = await Promise.all([lerPlanoDoRazao(db), lerBens(db, quem.clientId)])
  if ('erro' in planoLido) return NextResponse.json({ error: planoLido.erro }, { status: 500 })
  if ('erro' in lidos) return NextResponse.json({ error: lidos.erro }, { status: 500 })
  if (!lidos.disponivel) return NextResponse.json({ error: MIGRACAO_RAZAO }, { status: 409 })
  const erro = validarBem(f.pedido, planoLido.plano, { contasDoSistema: CONTAS_FORA_DO_DIARIO })
  if (erro) return NextResponse.json({ error: erro }, { status: 400 })
  let aviso: string | null = null
  if (compraTxId) {
    const c = await conferirCompra(db, quem.clientId, compraTxId, f.pedido.contaDoBem, lidos.bens)
    if ('erro' in c) return NextResponse.json({ error: c.erro }, { status: c.status })
    aviso = c.aviso
  }

  const senha = await conferirSenhaDaPessoa(quem.userId, b.senha, 'o cadastro do bem entra no livro do cliente.')
  if (senha.ok === false) return NextResponse.json({ error: senha.erro }, { status: senha.status })

  try {
    const r = await chamarRazao(db, 'cadastrar_bem', {
      client_id: quem.clientId, por: quem.userId, motivo: String(b.motivo).trim(),
      lancar_custo: lancarCusto, ...bemParaOBanco(f.pedido, compraTxId),
    })
    if (r.ok === false) return NextResponse.json({ error: r.mensagem, erro: r.erro }, { status: 409 })
    return NextResponse.json({
      ok: true, id: r.id,
      message: `✓ Bem cadastrado${r.abertura ? ` — saldo de abertura no lançamento nº ${r.abertura} do diário` : ''}.`,
      ...(aviso ? { aviso } : {}),
    })
  } catch (e) {
    return respostaDoBanco(e)
  }
}

type Db = ReturnType<typeof serviceDb>
type Plano = Map<string, { kind: string; active: boolean }>
interface Contexto { db: Db; quem: { userId: string; clientId: string }; b: any; motivo: string; plano: Plano; lidos: { bens: BemLido[]; linhasPorBem: Map<string, any[]> } }

export async function PATCH(req: NextRequest) {
  let b: any
  try { b = await req.json() } catch { return NextResponse.json({ error: 'Pedido inválido.' }, { status: 400 }) }
  const quem = await quemGrava(b?.clientId)
  if (quem instanceof NextResponse) return quem
  const acao = String(b.acao || '')
  if (!['editar', 'excluir', 'depreciar', 'baixar'].includes(acao)) return NextResponse.json({ error: 'Ação desconhecida.' }, { status: 400 })
  if (!motivoOk(b.motivo)) return NextResponse.json({ error: RECADO_DO_MOTIVO }, { status: 400 })
  if (acao !== 'depreciar' && !UUID.test(String(b.id || ''))) return NextResponse.json({ error: 'Bem inválido.' }, { status: 400 })
  if ((acao === 'depreciar' || acao === 'baixar') && (!Number.isInteger(b.ultimoNumero) || b.ultimoNumero < 0)) {
    return NextResponse.json({ error: 'Carregue a tela de novo antes de lançar (falta a conferência do "nada mudou").' }, { status: 400 })
  }

  const db = serviceDb()
  const [planoLido, lidos] = await Promise.all([lerPlanoDoRazao(db), lerBens(db, quem.clientId)])
  if ('erro' in planoLido) return NextResponse.json({ error: planoLido.erro }, { status: 500 })
  if ('erro' in lidos) return NextResponse.json({ error: lidos.erro }, { status: 500 })
  if (!lidos.disponivel) return NextResponse.json({ error: MIGRACAO_RAZAO }, { status: 409 })
  const ctx: Contexto = { db, quem, b, motivo: String(b.motivo).trim(), plano: planoLido.plano, lidos }
  if (acao === 'depreciar') return depreciar(ctx)
  const bem = lidos.bens.find(x => x.id === String(b.id))
  if (!bem) return NextResponse.json({ error: 'Bem não encontrado (pode ter sido excluído). Carregue de novo.' }, { status: 404 })
  if (acao === 'editar') return editar(ctx, bem)
  if (acao === 'excluir') return excluir(ctx, bem)
  return baixar(ctx, bem)
}

async function editar({ db, quem, b, motivo, plano, lidos }: Contexto, bem: BemLido): Promise<NextResponse> {
  const f = pedidoDoFormulario(b.bem || {})
  if (f.ok === false) return NextResponse.json({ error: f.erro }, { status: 400 })
  const erro = validarBem(f.pedido, plano, { contasDoSistema: CONTAS_FORA_DO_DIARIO })
  if (erro) return NextResponse.json({ error: erro }, { status: 400 })
  const compraTxId = b.compraTxId === undefined ? bem.compraTxId : b.compraTxId ? String(b.compraTxId) : null
  if (compraTxId && bem.aberturaId) {
    return NextResponse.json({ error: 'Este bem tem o custo no saldo de abertura: ligar a compra do livro poria o custo duas vezes.' }, { status: 400 })
  }
  let aviso: string | null = null
  if (compraTxId && compraTxId !== bem.compraTxId) {
    const c = await conferirCompra(db, quem.clientId, compraTxId, f.pedido.contaDoBem, lidos.bens, bem.id)
    if ('erro' in c) return NextResponse.json({ error: c.erro }, { status: c.status })
    aviso = c.aviso
  }
  const senha = await conferirSenhaDaPessoa(quem.userId, b.senha, 'a mudança no cadastro muda a depreciação do bem.')
  if (senha.ok === false) return NextResponse.json({ error: senha.erro }, { status: senha.status })
  try {
    const r = await chamarRazao(db, 'editar_bem', {
      client_id: quem.clientId, id: bem.id, atualizado_em: String(b.atualizadoEm || ''), motivo, por: quem.userId,
      bem: bemParaOBanco(f.pedido, compraTxId),
    })
    if (r.ok === false) return NextResponse.json({ error: r.mensagem, erro: r.erro }, { status: 409 })
    return NextResponse.json({ ok: true, message: '✓ Cadastro atualizado. A depreciação passa a seguir o cadastro novo a partir do próximo lançamento (a diferença entra como ajuste nele).', ...(aviso ? { aviso } : {}) })
  } catch (e) { return respostaDoBanco(e) }
}

async function excluir({ db, quem, b, motivo }: Contexto, bem: BemLido): Promise<NextResponse> {
  const senha = await conferirSenhaDaPessoa(quem.userId, b.senha, 'excluir o bem estorna o saldo de abertura dele.')
  if (senha.ok === false) return NextResponse.json({ error: senha.erro }, { status: senha.status })
  try {
    const r = await chamarRazao(db, 'excluir_bem', { client_id: quem.clientId, id: bem.id, motivo, por: quem.userId })
    if (r.ok === false) return NextResponse.json({ error: r.mensagem, erro: r.erro }, { status: 409 })
    return NextResponse.json({ ok: true, message: `✓ Bem excluído do cadastro${r.estorno_da_abertura ? ` — o saldo de abertura foi estornado (lançamento nº ${r.estorno_da_abertura})` : ''}. Nada foi apagado: fica na trilha.` })
  } catch (e) { return respostaDoBanco(e) }
}

async function depreciar({ db, quem, b, motivo, plano, lidos }: Contexto): Promise<NextResponse> {
  const mes = mesDoTexto(b.mes)
  if (mes === null) return NextResponse.json({ error: 'Mês inválido.' }, { status: 400 })
  if (mes > mesDe(dataDaFirma())) return NextResponse.json({ error: 'A depreciação não se lança para um mês futuro.' }, { status: 400 })
  const previa = linhasDaDepreciacao({ bens: lidos.bens, linhasPorBem: lidos.linhasPorBem, mes })
  if (!previa.linhas.length) return NextResponse.json({ error: `Nada a lançar até ${mesPorExtenso(mes)}: a depreciação dos bens já está em dia.` }, { status: 400 })
  if (!Number.isInteger(b.total) || b.total !== previa.total) {
    return NextResponse.json({ error: `A depreciação mudou desde que a tela foi carregada (agora: ${valorEmDolar(previa.total)}). Carregue de novo e confira antes de lançar.` }, { status: 409 })
  }
  if (previa.linhas.length > LINHAS_MAXIMAS) {
    return NextResponse.json({ error: `São ${previa.porBem.length} bens num lançamento só (o máximo é ${LINHAS_MAXIMAS / 2}). Avise a equipe técnica.` }, { status: 400 })
  }
  const memo = `Depreciation through ${mesPorExtenso(mes)} (${previa.porBem.length} ${previa.porBem.length === 1 ? 'asset' : 'assets'})`
  const v = validarLancamento({ data: previa.ate, memo, motivo, linhas: previa.linhas }, plano)
  if (v.ok === false) return NextResponse.json({ error: v.erro }, { status: 400 })
  const senha = await conferirSenhaDaPessoa(quem.userId, b.senha, 'a depreciação entra no P&L e no Balanço do cliente.')
  if (senha.ok === false) return NextResponse.json({ error: senha.erro }, { status: senha.status })
  // A versão de cada bem que ESTA leitura viu: editado no meio, o banco recusa
  const versoes = Object.fromEntries(previa.porBem.map(x => [x.id, lidos.bens.find(y => y.id === x.id)?.atualizadoEm || '']))
  try {
    const r = await chamarRazao(db, 'lancar_no_razao', {
      client_id: quem.clientId, data: previa.ate, tipo: 'depreciacao', memo, motivo, por: quem.userId,
      ultimo_numero: b.ultimoNumero, versoes,
      linhas: v.linhas.map(l => ({ conta: l.conta, debito: l.debito, credito: l.credito, memo: l.memo || null, bem_id: l.bemId, papel: l.papel })),
    })
    if (r.ok === false) return NextResponse.json({ error: r.mensagem, erro: r.erro }, { status: 409 })
    return NextResponse.json({ ok: true, numero: r.numero, message: `✓ Depreciação até ${mesPorExtenso(mes)} lançada: ${valorEmDolar(previa.total)} (lançamento nº ${r.numero} do diário).` })
  } catch (e) { return respostaDoBanco(e) }
}

async function baixar({ db, quem, b, motivo, plano, lidos }: Contexto, bem: BemLido): Promise<NextResponse> {
  const contaResultado = String(b.contaResultado || '').trim()
  const conta = plano.get(contaResultado)
  if (!conta || !conta.active || contaForaDoDiario(contaResultado) || !(GRUPOS_DO_RESULTADO_DA_BAIXA as readonly string[]).includes(conta.kind)) {
    return NextResponse.json({ error: 'Escolha a conta de ganho ou perda na baixa (receita ou despesa, ativa no plano de contas).' }, { status: 400 })
  }
  const baixa = linhasDaBaixa({ bem, linhas: lidos.linhasPorBem.get(bem.id) || [], data: String(b.data || ''), contaResultado })
  if (baixa.ok === false) return NextResponse.json({ error: baixa.erro }, { status: 400 })
  if (!Number.isInteger(b.valorContabil) || b.valorContabil !== baixa.valorContabil) {
    return NextResponse.json({ error: `O valor contábil mudou desde que a tela foi carregada (agora: ${valorEmDolar(baixa.valorContabil)}). Carregue de novo e confira.` }, { status: 409 })
  }
  const memo = `Disposal: ${bem.descricao}`.slice(0, 300)
  const v = validarLancamento({ data: String(b.data), memo, motivo, linhas: baixa.linhas }, plano)
  if (v.ok === false) return NextResponse.json({ error: v.erro }, { status: 400 })
  const senha = await conferirSenhaDaPessoa(quem.userId, b.senha, 'a baixa tira o bem do livro e lança o ganho ou a perda.')
  if (senha.ok === false) return NextResponse.json({ error: senha.erro }, { status: senha.status })
  try {
    const r = await chamarRazao(db, 'lancar_no_razao', {
      client_id: quem.clientId, data: String(b.data), tipo: 'baixa', bem_id: bem.id, memo, motivo, por: quem.userId,
      ultimo_numero: b.ultimoNumero, versoes: { [bem.id]: bem.atualizadoEm },
      linhas: v.linhas.map(l => ({ conta: l.conta, debito: l.debito, credito: l.credito, memo: l.memo || null, bem_id: l.bemId, papel: l.papel })),
    })
    if (r.ok === false) return NextResponse.json({ error: r.mensagem, erro: r.erro }, { status: 409 })
    return NextResponse.json({ ok: true, numero: r.numero, message: `✓ Baixa de "${bem.descricao}" lançada (nº ${r.numero} do diário). O dinheiro da venda, se houver, entra pelo extrato: classifique-o na mesma conta de ganho ou perda.` })
  } catch (e) { return respostaDoBanco(e) }
}
