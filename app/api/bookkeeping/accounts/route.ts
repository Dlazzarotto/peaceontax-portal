// PATCH /api/bookkeeping/accounts
//
// Altera uma conta bancária do cliente (nome, tipo) ou JUNTA a conta em outra
// do mesmo cliente (moveToAccountId).
//
// Exige, cumulativamente:
//   1. usuário da equipe com nível owner ou manager (staff_roles)
//   2. senha do próprio usuário, conferida no servidor
//   3. motivo com pelo menos 5 caracteres
// Tudo fica registrado em bank_account_audit — e a trilha vem ANTES: na edição,
// gravada e conferida antes de editar; na junção, na mesma transação.
//
// Juntar é UMA função do banco (juntar_contas_bancarias, em
// sql/juntar-contas-funcao-v1.sql): lançamentos E conciliações vão para o
// destino, a origem é desativada e a trilha é gravada — tudo ou nada. O
// "mover" antigo trocava só a conta dos lançamentos: a origem ficava ativa e
// com a conciliação, que seguia dando a ela o saldo do extrato no Balanço, com
// o mesmo dinheiro já somado no destino. O texto é de lib/juntar-contas.ts.

import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getAuth, canAccessClient, serviceDb } from '@/lib/api-auth'
import { getStaffLevel } from '@/lib/staff-perms'
import { mensagemDaJuncao, recusaDaJuncao, MIGRACOES_DA_JUNCAO, type ResultadoDaJuncao } from '@/lib/juntar-contas'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

const TIPOS = ['checking', 'savings', 'credit_card']

/** O erro da CHAMADA à função (não a recusa dela): função ausente, trava do livro, o resto. */
function erroDaJuncao(error: any): NextResponse {
  const m = String(error?.message || '')
  if (m.includes('juntar_contas_bancarias') && /does not exist|not find|schema cache/i.test(m)) {
    return NextResponse.json({
      error: `Juntar contas precisa das migrações ${MIGRACOES_DA_JUNCAO}. Rode no SQL Editor (ou pelo workflow Migrações do banco) e tente de novo. Nada foi alterado.`,
    }, { status: 409 })
  }
  return NextResponse.json({ error: `Nada foi alterado (a junção é tudo ou nada): ${m}` }, { status: 500 })
}

export async function PATCH(req: NextRequest) {
  const auth = await getAuth()
  if (!auth?.isStaff) return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 })

  // 1. Nível de permissão
  const nivel = await getStaffLevel(auth.userId)
  if (nivel !== 'owner' && nivel !== 'manager') {
    return NextResponse.json({
      error: 'Somente sócio ou gerente pode alterar contas bancárias. Peça a alteração a um deles.',
    }, { status: 403 })
  }

  const b = await req.json()
  const { accountId, name, type, moveToAccountId, password, reason } = b

  if (!accountId) return NextResponse.json({ error: 'accountId obrigatório' }, { status: 400 })
  if (!String(reason || '').trim() || String(reason).trim().length < 5) {
    return NextResponse.json({ error: 'Informe o motivo da alteração (mínimo 5 caracteres).' }, { status: 400 })
  }
  if (!password) return NextResponse.json({ error: 'Confirme com a sua senha.' }, { status: 400 })

  const db = serviceDb()

  // 2. Senha conferida no servidor (não só no navegador)
  const { data: userInfo } = await db.auth.admin.getUserById(auth.userId)
  const email = userInfo?.user?.email
  if (!email) return NextResponse.json({ error: 'Não foi possível identificar seu login.' }, { status: 400 })

  const sbAuth = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
  )
  const { error: senhaErr } = await sbAuth.auth.signInWithPassword({
    email, password: String(password).trim(),   // espaço colado pelo navegador não derruba
  })
  if (senhaErr) {
    const m = senhaErr.message || ''
    if (/rate|too many|429/i.test(m)) {
      return NextResponse.json({
        error: 'Muitas tentativas de confirmação em pouco tempo. Aguarde 1 minuto e tente de novo.',
      }, { status: 429 })
    }
    if (/not confirmed/i.test(m)) {
      return NextResponse.json({ error: `Seu login (${email}) não está confirmado.` }, { status: 401 })
    }
    return NextResponse.json({
      error: `Senha não confere para ${email}. Use a mesma senha com que você entrou no sistema. (${m})`,
    }, { status: 401 })
  }

  // 3. A conta existe e é de um cliente que você acessa
  const { data: conta } = await db.from('bank_accounts')
    .select('id, client_id, name, type, account_hint').eq('id', accountId).single()
  if (!conta) return NextResponse.json({ error: 'Conta não encontrada' }, { status: 404 })
  if (!(await canAccessClient(auth, conta.client_id))) {
    return NextResponse.json({ error: 'Sem acesso a este cliente' }, { status: 403 })
  }

  // ── Juntar com outra conta ──
  // Uma função do banco, tudo ou nada: lançamentos e conciliações vão, a
  // origem é desativada, a trilha entra na mesma transação. A recusa (Plaid,
  // conciliação na mesma data, destino inativo…) volta como dado, não erro.
  if (moveToAccountId) {
    const { data, error } = await db.rpc('juntar_contas_bancarias', {
      p_origem: accountId, p_destino: moveToAccountId, p_ator: auth.userId,
      p_nivel: nivel, p_motivo: String(reason).trim(),
    })
    if (error) return erroDaJuncao(error)
    const r = (data || {}) as ResultadoDaJuncao
    if (!r.ok) return NextResponse.json({ error: recusaDaJuncao(r) }, { status: 409 })
    return NextResponse.json({
      ok: true, movidos: r.lancamentos ?? 0, conciliacoes: r.conciliacoes ?? 0,
      possiveisDuplicatas: r.possiveis_duplicatas ?? 0, destino: r.destino,
      message: mensagemDaJuncao(r),
    })
  }

  // A trilha da edição vem ANTES e o erro dela é conferido (princípio 2): a
  // versão antiga gravava depois e descartava a recusa — nenhuma edição de
  // conta tinha rastro garantido.
  const registrar = async (acao: string, novo: unknown) => {
    const { error } = await db.from('bank_account_audit').insert({
      account_id: conta.id,
      client_id: conta.client_id,
      action: acao,
      performed_by: auth.userId,
      staff_level: nivel,
      reason: String(reason).trim(),
      previous_state: { name: conta.name, type: conta.type },
      new_state: novo,
    })
    return error
  }

  // ── Alterar nome/tipo ──
  const upd: Record<string, unknown> = {}
  if (name !== undefined) {
    const n = String(name).trim()
    if (n.length < 3) return NextResponse.json({ error: 'Nome da conta muito curto.' }, { status: 400 })
    upd.name = n
    upd.account_hint = n          // o apelido acompanha: é onde ficam os 4 dígitos
  }
  if (type !== undefined) {
    if (!TIPOS.includes(type)) return NextResponse.json({ error: 'Tipo inválido.' }, { status: 400 })
    upd.type = type
  }
  if (Object.keys(upd).length === 0) {
    return NextResponse.json({ error: 'Nada para alterar.' }, { status: 400 })
  }

  // Nome de OUTRA conta do mesmo cliente: o banco recusaria a edição (um nome
  // por cliente — é a chave com que a sincronização do Plaid acha a conta), e
  // a trilha, que vem antes, diria que mudou. Se é a mesma conta cadastrada
  // duas vezes, o caminho é juntar.
  if (typeof upd.name === 'string' && upd.name !== conta.name) {
    const { data: outra, error: errNome } = await db.from('bank_accounts').select('id')
      .eq('client_id', conta.client_id).eq('name', upd.name).neq('id', accountId).limit(1)
    if (errNome) return NextResponse.json({ error: `Nada foi alterado: não deu para conferir o nome (${errNome.message}).` }, { status: 500 })
    if (outra?.length) {
      return NextResponse.json({
        error: `Já existe a conta "${upd.name}" neste cliente. Se é a mesma conta cadastrada duas vezes, junte as duas (Ou juntar com outra conta). Nada foi alterado.`,
      }, { status: 409 })
    }
  }

  const errTrilha = await registrar('account_edited', { name: upd.name ?? conta.name, type: upd.type ?? conta.type })
  if (errTrilha) {
    return NextResponse.json({
      error: `Nada foi alterado: a trilha da conta não gravou (${errTrilha.message}). A migração sql/juntar-contas-v1.sql acerta a tabela da trilha.`,
    }, { status: 500 })
  }

  const { data: nova, error } = await db.from('bank_accounts')
    .update(upd).eq('id', accountId)
    .select('id, name, type').single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  return NextResponse.json({
    ok: true, account: nova,
    message: `Conta atualizada para "${nova.name}".`,
  })
}
