// /api/billing/cartao-balcao — o cartão do cliente para serviços avulsos, com ele na mesa
//
// GET  ?clientId=                                        → o cartão autorizado, o texto da
//                                                          autorização (e o sha) e os rótulos
// POST { acao: 'autorizar', clientId, marcou, sha, nome } → grava a autorização e devolve o
//                                                          QR do cadastro do cartão no Stripe
// POST { acao: 'remover', clientId, motivo }              → tira a autorização: o cartão deixa
//                                                          de ser cobrado pela equipe
//
// Quem: equipe com a chave `receber` (o cartão guardado é para receber), e o
// cliente passa pelo escopo por tipo (`canAccessClient`).
//
// No balcão o cliente lê a autorização na tela, marca, digita o nome — e a
// prova fica com quem da equipe estava junto (lib/aceite-por-clique.ts). O
// cadastro do cartão é no PRÓPRIO telefone do cliente, pelo QR: o número do
// cartão nunca passa pela máquina da firma.

import { NextRequest, NextResponse } from 'next/server'
import { getAuth, serviceDb, canAccessClient } from '@/lib/api-auth'
import { permissoesFinanceiro, RECUSA } from '@/lib/billing-perms'
import { stripeClient } from '@/lib/plan-checkout'
import { decidirAutorizacao, ipDe, navegadorDe } from '@/lib/aceite-por-clique'
import { ROTULOS, idiomaDoAceite } from '@/lib/texto-de-aceite'
import { rotuloDaForma, cartaoVencido } from '@/lib/cartao-salvo'
import { dataDaFirma } from '@/lib/dia-da-firma'
import {
  MIGRACAO_ACEITE, FaltaMigracaoDoAceite, autorizacaoPara, registrarAceite, criarSessaoDoCartao,
  qrDe, formaDoCliente, removerFormas, enviarCopiaDoAceite,
} from '@/lib/aceite-servidor'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

async function clienteDaRequisicao(db: any, clientId: string) {
  const { data, error } = await db.from('clients')
    .select('id, name, email, business_name, type, language').eq('id', clientId).maybeSingle()
  if (error) throw new Error(`Cliente: ${error.message}`)
  return data
}

export async function GET(req: NextRequest) {
  const auth = await getAuth()
  if (!auth?.isStaff) return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 })
  const perms = await permissoesFinanceiro(auth.userId)
  if (!perms.receber) return NextResponse.json({ error: RECUSA.receber }, { status: 403 })
  const clientId = req.nextUrl.searchParams.get('clientId') || ''
  if (!clientId) return NextResponse.json({ error: 'clientId obrigatório' }, { status: 400 })
  if (!(await canAccessClient(auth, clientId))) return NextResponse.json({ error: 'Sem acesso a este cliente' }, { status: 403 })

  const db = serviceDb()
  try {
    const cliente = await clienteDaRequisicao(db, clientId)
    if (!cliente) return NextResponse.json({ error: 'Cliente não encontrado.' }, { status: 404 })
    const forma = await formaDoCliente(db, clientId)
    const aut = autorizacaoPara(cliente)
    return NextResponse.json({
      cartao: forma ? { rotulo: rotuloDaForma(forma), tipo: forma.tipo, vencido: cartaoVencido(forma, dataDaFirma()), desde: forma.criado_em } : null,
      autorizacao: { texto: aut.texto, sha: aut.sha },
      rotulos: ROTULOS[idiomaDoAceite(cliente.language)],
    })
  } catch (e) {
    if (e instanceof FaltaMigracaoDoAceite) return NextResponse.json({ error: MIGRACAO_ACEITE }, { status: 409 })
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  const auth = await getAuth()
  if (!auth?.isStaff) return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 })
  const perms = await permissoesFinanceiro(auth.userId)
  if (!perms.receber) return NextResponse.json({ error: RECUSA.receber }, { status: 403 })

  const b = await req.json().catch(() => ({} as any))
  const clientId = String(b.clientId || '')
  if (!clientId) return NextResponse.json({ error: 'clientId obrigatório' }, { status: 400 })
  if (!(await canAccessClient(auth, clientId))) return NextResponse.json({ error: 'Sem acesso a este cliente' }, { status: 403 })
  const db = serviceDb()

  try {
    const cliente = await clienteDaRequisicao(db, clientId)
    if (!cliente) return NextResponse.json({ error: 'Cliente não encontrado.' }, { status: 404 })

    if (b.acao === 'remover') {
      const motivo = String(b.motivo || '').trim()
      if (motivo.length < 5) return NextResponse.json({ error: 'Descreva por que a autorização sai (mínimo 5 caracteres). Fica no registro.' }, { status: 400 })
      const n = await removerFormas(db, { clientId, por: auth.userId, motivo })
      return NextResponse.json({ ok: true, message: n ? 'Autorização removida: o cartão não será mais cobrado pela equipe.' : 'O cliente não tinha cartão autorizado.' })
    }

    if (b.acao !== 'autorizar') return NextResponse.json({ error: 'Ação desconhecida.' }, { status: 400 })
    if (!process.env.STRIPE_SECRET_KEY) return NextResponse.json({ error: 'Stripe não configurado.' }, { status: 503 })
    const aut = autorizacaoPara(cliente)
    const d = decidirAutorizacao({ origem: 'balcao', marcou: b.marcou, shaVisto: b.sha, shaAtual: aut.sha, nomeDigitado: b.nome })
    if (d.ok === false) return NextResponse.json({ error: d.motivo }, { status: d.status })
    const nome = String(b.nome).trim()
    const ip = ipDe(n => req.headers.get(n))
    const r = await registrarAceite(db, {
      clientId, documento: 'cobranca_avulsa', versao: aut.versao, texto: aut.texto, origem: 'balcao',
      staffId: auth.userId, nomeDigitado: nome, ip, navegador: navegadorDe(n => req.headers.get(n)),
    })
    const copia = await enviarCopiaDoAceite({ cliente, quando: r.criadoEm, origem: 'balcao', nome, ip, autorizacao: { texto: aut.texto, sha: aut.sha } })
    const s = await criarSessaoDoCartao(db, stripeClient(), { cliente, aceiteId: r.id, origem: 'balcao', voltarPara: '/portal/payments' })
    return NextResponse.json({
      ok: true, url: s.url, qr: await qrDe(s.url),
      message: 'Autorização registrada. O cliente aponta o telefone para o QR e cadastra o cartão (o link vale 24 horas).'
        + (copia.ok ? ' A cópia foi por e-mail.' : ` A cópia NÃO foi por e-mail: ${copia.motivo}.`),
    })
  } catch (e) {
    if (e instanceof FaltaMigracaoDoAceite) return NextResponse.json({ error: MIGRACAO_ACEITE }, { status: 409 })
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
