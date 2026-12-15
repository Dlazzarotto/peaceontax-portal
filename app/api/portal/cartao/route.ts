// /api/portal/cartao — o CLIENTE autoriza (ou cancela) a cobrança de serviços avulsos no cartão
//
// GET                                   → o cartão autorizado (bandeira, final, validade),
//                                         o texto da autorização (e o sha) e os rótulos
// POST { acao: 'autorizar', marcou, sha } → grava a autorização e devolve o link do
//                                         cadastro do cartão no Stripe
// POST { acao: 'revogar' }               → cancela: grava a revogação e o cartão deixa de
//                                         ser cobrado pela equipe
//
// Só o dono do cadastro. Decisão do sócio (12/2026): o cliente autoriza uma
// vez e a equipe cobra, ao clicar em Receber, os serviços que ele pedir — a
// autorização (lib/texto-de-aceite.ts) diz o quê, quando e como cancelar, e
// cancelar é AQUI, a qualquer momento, sem falar com ninguém.

import { NextRequest, NextResponse } from 'next/server'
import { getAuth, serviceDb } from '@/lib/api-auth'
import { stripeClient } from '@/lib/plan-checkout'
import { decidirAutorizacao, ipDe, navegadorDe } from '@/lib/aceite-por-clique'
import { ROTULOS, VERSAO_REVOGACAO, textoDaRevogacao, idiomaDoAceite, type Idioma } from '@/lib/texto-de-aceite'
import { rotuloDaForma, cartaoVencido } from '@/lib/cartao-salvo'
import { dataDaFirma } from '@/lib/dia-da-firma'
import {
  FaltaMigracaoDoAceite, autorizacaoPara, registrarAceite, criarSessaoDoCartao, formaDoCliente,
  removerFormas, enviarCopiaDoAceite, nomeDeQuemAutoriza,
} from '@/lib/aceite-servidor'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const FRASES: Record<Idioma, Record<string, string>> = {
  pt: {
    indisponivel: 'Este recurso ainda não está disponível. Fale conosco: (833) 732-2327.',
    recarregar: 'O texto da autorização foi atualizado. Leia a versão nova antes de autorizar.',
    marcar: 'Marque que leu e autoriza.',
    stripeFora: 'O cadastro do cartão está indisponível agora. Tente de novo daqui a pouco.',
    revogada: 'Autorização cancelada. O cartão não será mais cobrado por serviços avulsos.',
  },
  es: {
    indisponivel: 'Este recurso aún no está disponible. Contáctenos: (833) 732-2327.',
    recarregar: 'El texto de la autorización fue actualizado. Lea la versión nueva antes de autorizar.',
    marcar: 'Marque que leyó y autoriza.',
    stripeFora: 'El registro de la tarjeta no está disponible ahora. Intente de nuevo en un momento.',
    revogada: 'Autorización cancelada. La tarjeta ya no será cobrada por servicios adicionales.',
  },
  en: {
    indisponivel: 'This feature is not available yet. Contact us: (833) 732-2327.',
    recarregar: 'The authorization text was updated. Please read the new version before authorizing.',
    marcar: 'Check the box to confirm you read and authorize.',
    stripeFora: 'Card setup is unavailable right now. Please try again in a moment.',
    revogada: 'Authorization cancelled. Your card will no longer be charged for additional services.',
  },
}

async function clienteDoLogin(db: any, userId: string) {
  const { data, error } = await db.from('clients')
    .select('id, name, email, business_name, type, language').eq('user_id', userId).maybeSingle()
  if (error) throw new Error(`Cadastro: ${error.message}`)
  return data
}

export async function GET() {
  const auth = await getAuth()
  if (!auth) return NextResponse.json({ error: 'Não autenticado' }, { status: 401 })
  if (auth.isStaff) return NextResponse.json({ error: 'Rota do cliente' }, { status: 403 })
  const db = serviceDb()
  try {
    const c = await clienteDoLogin(db, auth.userId)
    if (!c) return NextResponse.json({ error: 'Cadastro não encontrado' }, { status: 404 })
    const forma = await formaDoCliente(db, c.id)
    const aut = autorizacaoPara(c)
    return NextResponse.json({
      disponivel: true,
      // Só o que o cliente precisa ver: nada de id do Stripe.
      cartao: forma ? { rotulo: rotuloDaForma(forma), tipo: forma.tipo, vencido: cartaoVencido(forma, dataDaFirma()) } : null,
      autorizacao: { texto: aut.texto, sha: aut.sha },
      rotulos: ROTULOS[idiomaDoAceite(c.language)],
    })
  } catch (e) {
    if (e instanceof FaltaMigracaoDoAceite) return NextResponse.json({ disponivel: false, cartao: null })
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  const auth = await getAuth()
  if (!auth) return NextResponse.json({ error: 'Não autenticado' }, { status: 401 })
  if (auth.isStaff) return NextResponse.json({ error: 'Rota do cliente' }, { status: 403 })
  const b = await req.json().catch(() => ({} as any))
  const db = serviceDb()
  let F = FRASES.en
  try {
    const c = await clienteDoLogin(db, auth.userId)
    if (!c) return NextResponse.json({ error: 'Cadastro não encontrado' }, { status: 404 })
    const lang = idiomaDoAceite(c.language)
    F = FRASES[lang]
    const ip = ipDe(n => req.headers.get(n))
    const navegador = navegadorDe(n => req.headers.get(n))

    if (b.acao === 'revogar') {
      // A revogação também é prova: linha nova, nunca apagar a autorização.
      await registrarAceite(db, {
        clientId: c.id, documento: 'revogacao_avulsa', versao: VERSAO_REVOGACAO,
        texto: textoDaRevogacao(lang, nomeDeQuemAutoriza(c)), origem: 'portal', userId: auth.userId, ip, navegador,
      })
      await removerFormas(db, { clientId: c.id, por: auth.userId, motivo: 'autorização cancelada pelo cliente no portal' })
      return NextResponse.json({ ok: true, message: F.revogada })
    }

    if (b.acao !== 'autorizar') return NextResponse.json({ error: 'Ação desconhecida.' }, { status: 400 })
    if (!process.env.STRIPE_SECRET_KEY) return NextResponse.json({ error: F.stripeFora }, { status: 503 })
    const aut = autorizacaoPara(c)
    const d = decidirAutorizacao({ origem: 'portal', marcou: b.marcou, shaVisto: b.sha, shaAtual: aut.sha })
    if (d.ok === false) {
      return NextResponse.json({ error: d.status === 409 ? F.recarregar : F.marcar, recarregar: d.status === 409 }, { status: d.status })
    }
    const r = await registrarAceite(db, {
      clientId: c.id, documento: 'cobranca_avulsa', versao: aut.versao, texto: aut.texto,
      origem: 'portal', userId: auth.userId, ip, navegador,
    })
    const copia = await enviarCopiaDoAceite({
      cliente: c, quando: r.criadoEm, origem: 'portal', nome: nomeDeQuemAutoriza(c), ip,
      autorizacao: { texto: aut.texto, sha: aut.sha },
    })
    if (!copia.ok) console.error('portal cartão: a cópia da autorização não foi por e-mail:', copia.motivo)
    const s = await criarSessaoDoCartao(db, stripeClient(), { cliente: c, aceiteId: r.id, origem: 'portal', voltarPara: '/portal/payments' })
    return NextResponse.json({ ok: true, url: s.url })
  } catch (e) {
    if (e instanceof FaltaMigracaoDoAceite) return NextResponse.json({ error: F.indisponivel }, { status: 409 })
    console.error('portal cartão:', (e as Error).message)
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
