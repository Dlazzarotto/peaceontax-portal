// /api/bookkeeping/razao — o diário (lançamentos sem banco) de um cliente.
//
// GET   ?clientId=…[&de=YYYY-MM-DD&ate=YYYY-MM-DD] — os lançamentos, com as
//       linhas, do mais novo ao mais antigo, e `ultimoNumero` (a impressão
//       digital do "nada mudou"). Equipe com acesso ao cliente.
// POST  { clientId, data, memo, motivo, senha, ultimoNumero, linhas: [{ conta,
//       debito, credito, memo? }] } — lançamento manual. Débito e crédito em
//       DÓLAR, como digitados ("1,234.56"); um dos dois por linha.
// PATCH { clientId, acao: 'estornar', id, motivo, senha } — o estorno: outro
//       lançamento, na mesma data, com os lados trocados. Nada se apaga.
//
// Quem lança e estorna: sócio ou gerente, por NÍVEL (lib/razao.ts,
// podeLancarNoRazao), com a PRÓPRIA senha e o motivo (princípio 3) — muda o
// P&L e o Balanço, inclusive de anos já fechados. A regra mora em
// lib/razao.ts (validarLancamento) e o banco confere de novo
// (sql/razao-geral-funcao-v1.sql): a rota só pede, nunca grava nas tabelas.
// A depreciação, o cadastro e a baixa de bens são de /api/bookkeeping/bens.

import { NextRequest, NextResponse } from 'next/server'
import { getAuth, canAccessClient, serviceDb } from '@/lib/api-auth'
import { getStaffLevel } from '@/lib/staff-perms'
import { conferirSenhaDaPessoa } from '@/lib/senha-da-pessoa'
import {
  validarLancamento, centavosDoTexto, podeLancarNoRazao, dataMaximaDoRazao, contaForaDoDiario,
  CONTAS_FORA_DO_DIARIO, LINHAS_MAXIMAS, MOTIVO_MINIMO, ROTULO_DO_TIPO,
} from '@/lib/razao'
import { dataValida } from '@/lib/depreciacao'
import { listarLancamentos, chamarRazao, FaltaMigracaoDoRazao, MIGRACAO_RAZAO } from '@/lib/razao-servidor'
import { lerPlanoDoRazao } from '@/lib/bens-servidor'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/

/** Os nomes de quem lançou (cosmético: falhar aqui não derruba a lista — fica sem o nome). */
async function nomesDaEquipe(db: ReturnType<typeof serviceDb>, ids: string[]): Promise<Record<string, string>> {
  const unicos = Array.from(new Set(ids.filter(i => UUID.test(i))))
  if (!unicos.length) return {}
  const { data, error: _semNome } = await db.from('team_members').select('user_id, name').in('user_id', unicos)
  const r: Record<string, string> = {}
  for (const m of (data || []) as any[]) if (m.user_id) r[String(m.user_id)] = String(m.name || '')
  return r
}

export async function GET(req: NextRequest) {
  const auth = await getAuth()
  if (!auth?.isStaff) return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 })
  const sp = req.nextUrl.searchParams
  const clientId = sp.get('clientId') || ''
  if (!UUID.test(clientId)) return NextResponse.json({ error: 'clientId inválido' }, { status: 400 })
  if (!(await canAccessClient(auth, clientId))) return NextResponse.json({ error: 'Sem acesso' }, { status: 403 })
  const de = sp.get('de'), ate = sp.get('ate')
  if ((de && !dataValida(de)) || (ate && !dataValida(ate)) || (de && ate && de > ate)) {
    return NextResponse.json({ error: 'Período inválido.' }, { status: 400 })
  }

  const db = serviceDb()
  const [lista, nivel, planoLido] = await Promise.all([
    listarLancamentos(db, clientId, { de: de || undefined, ate: ate || undefined }),
    getStaffLevel(auth.userId),
    lerPlanoDoRazao(db),
  ])
  if ('erro' in lista) return NextResponse.json({ error: lista.erro }, { status: 500 })
  if ('erro' in planoLido) return NextResponse.json({ error: planoLido.erro }, { status: 500 })
  const nomes = await nomesDaEquipe(db, lista.lancamentos.map(l => String(l.criado_por || '')))

  // As contas que o formulário oferece: ativas, sem as do sistema, com o nome
  // exato (nome com espaço nas pontas o banco não acharia pelo nome digitado).
  const contas = Array.from(planoLido.plano.entries())
    .filter(([n, c]) => c.active && n === n.trim() && !contaForaDoDiario(n))
    .map(([n, c]) => ({ nome: n, grupo: c.kind }))
    .sort((a, b) => a.nome.localeCompare(b.nome, 'en', { sensitivity: 'base' }))

  return NextResponse.json({
    disponivel: lista.disponivel,
    ...(lista.disponivel ? {} : { migracao: MIGRACAO_RAZAO }),
    lancamentos: lista.lancamentos.map(l => ({
      ...l, rotulo: ROTULO_DO_TIPO[l.tipo as keyof typeof ROTULO_DO_TIPO] || l.tipo,
      quem: l.criado_por ? nomes[l.criado_por] || null : null,
    })),
    ultimoNumero: lista.ultimoNumero,
    podeLancar: podeLancarNoRazao(nivel),
    dataMaxima: dataMaximaDoRazao(),
    contas,
    contasDoSistema: CONTAS_FORA_DO_DIARIO,
    linhasMaximas: LINHAS_MAXIMAS,
    motivoMinimo: MOTIVO_MINIMO,
  })
}

/** O nível e o acesso ao cliente: o mesmo funil para lançar e estornar. */
async function quemLanca(clientId: unknown): Promise<{ userId: string; clientId: string } | NextResponse> {
  const auth = await getAuth()
  if (!auth?.isStaff) return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 })
  if (!podeLancarNoRazao(await getStaffLevel(auth.userId))) {
    return NextResponse.json({ error: 'Lançar e estornar no diário é do sócio ou do gerente.' }, { status: 403 })
  }
  const id = String(clientId || '')
  if (!UUID.test(id)) return NextResponse.json({ error: 'clientId inválido' }, { status: 400 })
  if (!(await canAccessClient(auth, id))) return NextResponse.json({ error: 'Sem acesso' }, { status: 403 })
  return { userId: auth.userId, clientId: id }
}

/** A resposta de uma função do razão para a tela. */
function respostaDoBanco(e: unknown): NextResponse {
  if (e instanceof FaltaMigracaoDoRazao) return NextResponse.json({ error: e.message }, { status: 409 })
  return NextResponse.json({ error: `Nada foi gravado (o lançamento é tudo ou nada): ${(e as Error).message}` }, { status: 500 })
}

export async function POST(req: NextRequest) {
  let b: any
  try { b = await req.json() } catch { return NextResponse.json({ error: 'Pedido inválido.' }, { status: 400 }) }
  const quem = await quemLanca(b?.clientId)
  if (quem instanceof NextResponse) return quem

  // As linhas como digitadas: débito OU crédito, em dólar
  if (!Array.isArray(b.linhas)) return NextResponse.json({ error: 'O lançamento precisa das linhas.' }, { status: 400 })
  const linhas = []
  for (let i = 0; i < b.linhas.length; i++) {
    const l = b.linhas[i] || {}
    const vazio = (v: unknown) => v === undefined || v === null || String(v).trim() === ''
    const d = vazio(l.debito) ? 0 : centavosDoTexto(l.debito)
    const k = vazio(l.credito) ? 0 : centavosDoTexto(l.credito)
    if (d === null || k === null) return NextResponse.json({ error: `Linha ${i + 1}: valor inválido (use até dois decimais, sem sinal).` }, { status: 400 })
    linhas.push({ conta: String(l.conta || '').trim(), debito: d, credito: k, memo: l.memo ? String(l.memo) : null })
  }

  const db = serviceDb()
  const planoLido = await lerPlanoDoRazao(db)
  if ('erro' in planoLido) return NextResponse.json({ error: planoLido.erro }, { status: 500 })
  const v = validarLancamento({ data: String(b.data || ''), memo: String(b.memo || ''), motivo: String(b.motivo || ''), linhas }, planoLido.plano)
  if (v.ok === false) return NextResponse.json({ error: v.erro }, { status: 400 })
  if (!Number.isInteger(b.ultimoNumero) || b.ultimoNumero < 0) {
    return NextResponse.json({ error: 'Carregue o diário de novo antes de lançar (falta a conferência do "nada mudou").' }, { status: 400 })
  }

  const senha = await conferirSenhaDaPessoa(quem.userId, b.senha, 'o lançamento de diário muda o P&L e o Balanço do cliente.')
  if (senha.ok === false) return NextResponse.json({ error: senha.erro }, { status: senha.status })

  try {
    const r = await chamarRazao(db, 'lancar_no_razao', {
      client_id: quem.clientId, data: String(b.data), tipo: 'manual',
      memo: String(b.memo).trim(), motivo: String(b.motivo).trim(), por: quem.userId,
      ultimo_numero: b.ultimoNumero,
      linhas: v.linhas.map(l => ({ conta: l.conta, debito: l.debito, credito: l.credito, memo: l.memo || null })),
    })
    if (r.ok === false) return NextResponse.json({ error: r.mensagem, erro: r.erro }, { status: 409 })
    return NextResponse.json({ ok: true, numero: r.numero, message: `✓ Lançamento nº ${r.numero} gravado no diário.` })
  } catch (e) {
    return respostaDoBanco(e)
  }
}

export async function PATCH(req: NextRequest) {
  let b: any
  try { b = await req.json() } catch { return NextResponse.json({ error: 'Pedido inválido.' }, { status: 400 }) }
  const quem = await quemLanca(b?.clientId)
  if (quem instanceof NextResponse) return quem
  if (b.acao !== 'estornar') return NextResponse.json({ error: 'Ação desconhecida.' }, { status: 400 })
  if (!UUID.test(String(b.id || ''))) return NextResponse.json({ error: 'Lançamento inválido.' }, { status: 400 })
  const motivo = String(b.motivo || '').trim()
  if (motivo.length < MOTIVO_MINIMO) return NextResponse.json({ error: `Escreva o motivo do estorno (mínimo ${MOTIVO_MINIMO} caracteres).` }, { status: 400 })

  const senha = await conferirSenhaDaPessoa(quem.userId, b.senha, 'o estorno muda o P&L e o Balanço do cliente.')
  if (senha.ok === false) return NextResponse.json({ error: senha.erro }, { status: senha.status })

  try {
    const r = await chamarRazao(serviceDb(), 'estornar_lancamento_do_razao', {
      client_id: quem.clientId, id: String(b.id), motivo, por: quem.userId,
    })
    if (r.ok === false) return NextResponse.json({ error: r.mensagem, erro: r.erro }, { status: 409 })
    return NextResponse.json({ ok: true, numero: r.numero, message: `✓ Lançamento nº ${r.estornado} estornado pelo nº ${r.numero}, na mesma data.` })
  } catch (e) {
    return respostaDoBanco(e)
  }
}
