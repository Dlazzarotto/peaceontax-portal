// /api/portal/aceite — o CLIENTE aceita o contrato recorrente por clique
//
// GET  → os contratos esperando o aceite dele (o texto e o sha256 do texto),
//        a autorização do cartão para serviços avulsos e os rótulos das caixas
// POST { planId, aceito: true, sha, avulso?: true, shaAvulso? }
//        débito → grava o aceite e devolve o link do cadastro no Stripe
//        fatura → grava o aceite e ativa o contrato; se ele autorizou os
//                 avulsos, devolve o link do cadastro do cartão
//
// Só o dono do cadastro (o login dele) e só contrato que a equipe ENVIOU
// para aceite: rascunho nunca chega ao cliente.
//
// Decisão do sócio (12/2026): o contrato recorrente sai do DocuSign — o
// cliente lê, marca, aceita e vai direto ao Stripe. O que vale como aceite é
// `decidirAceite` (lib/aceite-por-clique.ts): o texto que a tela mostrou tem
// de ser o texto de agora (sha256), senão o cliente lê de novo. A prova
// (texto exato, sha, termos, login, IP, navegador, hora) fica em
// `client_acceptances`, que não se altera nem se apaga.

import { NextRequest, NextResponse } from 'next/server'
import { getAuth, serviceDb } from '@/lib/api-auth'
import { criarSessaoDoPlano, stripeClient } from '@/lib/plan-checkout'
import { dataDaFirma } from '@/lib/dia-da-firma'
import { quandoCobra } from '@/lib/contrato-unico'
import { ativarContratoPorFatura } from '@/lib/contrato-ativacao'
import { decidirAceite, ipDe, navegadorDe, KINDS_DO_ACEITE } from '@/lib/aceite-por-clique'
import { VERSAO_CONTRATO, ROTULOS, idiomaDoAceite, type Idioma } from '@/lib/texto-de-aceite'
import {
  FaltaMigracaoDoAceite, carregarContrato, itensDoContrato, contratoParaAceite, autorizacaoPara,
  aceitesDoCliente, marcasDaTrilha, estadoDoAceite, registrarAceite, enviarCopiaDoAceite, criarSessaoDoCartao,
} from '@/lib/aceite-servidor'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/** O que o cliente lê de volta, no idioma dele. */
const FRASES: Record<Idioma, Record<string, string>> = {
  pt: {
    indisponivel: 'O aceite online ainda não está disponível. Fale conosco: (833) 732-2327.',
    recarregar: 'O contrato foi atualizado desde que você abriu esta página. Leia a versão nova antes de aceitar.',
    marcar: 'Marque que leu e aceita o contrato.',
    naoEspera: 'Este contrato não está mais esperando o seu aceite. Atualize a página.',
    ativo: 'Contrato aceito e ativo. A primeira fatura chega por e-mail na data combinada.',
    ativoHoje: 'Contrato aceito e ativo. A primeira fatura já foi emitida e chega por e-mail.',
    equipe: 'Contrato aceito. Nossa equipe vai concluir a ativação e avisar você.',
    stripeFora: 'Contrato aceito. O cadastro online do pagamento está indisponível agora — use "Cadastrar débito automático" abaixo daqui a pouco, ou fale conosco: (833) 732-2327.',
    cartaoFora: 'Contrato aceito e ativo. O cadastro do cartão não abriu agora — tente em "Cartão para serviços avulsos", abaixo.',
  },
  es: {
    indisponivel: 'La aceptación en línea aún no está disponible. Contáctenos: (833) 732-2327.',
    recarregar: 'El contrato fue actualizado desde que abrió esta página. Lea la versión nueva antes de aceptar.',
    marcar: 'Marque que leyó y acepta el contrato.',
    naoEspera: 'Este contrato ya no espera su aceptación. Actualice la página.',
    ativo: 'Contrato aceptado y activo. La primera factura llega por correo en la fecha acordada.',
    ativoHoje: 'Contrato aceptado y activo. La primera factura ya fue emitida y llega por correo.',
    equipe: 'Contrato aceptado. Nuestro equipo concluirá la activación y le avisará.',
    stripeFora: 'Contrato aceptado. El registro del pago en línea no está disponible ahora — use "Registrar débito automático" abajo en un momento, o contáctenos: (833) 732-2327.',
    cartaoFora: 'Contrato aceptado y activo. El registro de la tarjeta no abrió ahora — intente en "Tarjeta para servicios adicionales", abajo.',
  },
  en: {
    indisponivel: 'Online acceptance is not available yet. Contact us: (833) 732-2327.',
    recarregar: 'The agreement was updated since you opened this page. Please read the new version before accepting.',
    marcar: 'Check the box to confirm you read and accept the agreement.',
    naoEspera: 'This agreement is no longer awaiting your acceptance. Please refresh the page.',
    ativo: 'Agreement accepted and active. The first invoice will arrive by e-mail on the agreed date.',
    ativoHoje: 'Agreement accepted and active. The first invoice has been issued and is on its way by e-mail.',
    equipe: 'Agreement accepted. Our team will finish the activation and let you know.',
    stripeFora: 'Agreement accepted. Online payment setup is unavailable right now — use "Set up automatic payment" below in a moment, or contact us: (833) 732-2327.',
    cartaoFora: 'Agreement accepted and active. Card setup did not open right now — try "Card for additional services" below.',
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
    const lang = idiomaDoAceite(c.language)
    const { data: planos, error } = await db.from('payment_plans')
      .select('*, clients(id, name, email, business_name, type, language, user_id)')
      .eq('client_id', c.id).in('kind', KINDS_DO_ACEITE as unknown as string[]).in('status', ['draft', 'awaiting_setup'])
      .order('created_at', { ascending: true })
    if (error) throw new Error(`Contratos: ${error.message}`)
    const ids = (planos || []).map((p: any) => p.id)
    let aceites: any[] = []
    try {
      aceites = await aceitesDoCliente(db, c.id)
    } catch (e) {
      if (e instanceof FaltaMigracaoDoAceite) return NextResponse.json({ disponivel: false, contratos: [] })
      throw e
    }
    const marcas = await marcasDaTrilha(db, ids)
    const contratos = []
    for (const p of planos || []) {
      const itens = await itensDoContrato(db, p.id)
      const est = estadoDoAceite(p, itens, aceites.filter(a => a.plan_id === p.id), marcas)
      if (est.situacao !== 'aceitar') continue
      const ct = contratoParaAceite(p, itens)
      contratos.push({
        id: p.id, descricao: p.description, forma: p.collection_method,
        valor: Number(p.monthly_amount), quando: quandoCobra(p, lang),
        html: ct.html, sha: ct.sha, refazer: est.velho,
      })
    }
    const aut = autorizacaoPara(c)
    return NextResponse.json({
      disponivel: true, contratos,
      autorizacao: { texto: aut.texto, sha: aut.sha },
      rotulos: ROTULOS[lang],
    })
  } catch (e) {
    console.error('portal aceite GET:', (e as Error).message)
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  const auth = await getAuth()
  if (!auth) return NextResponse.json({ error: 'Não autenticado' }, { status: 401 })
  if (auth.isStaff) return NextResponse.json({ error: 'Rota do cliente' }, { status: 403 })
  const b = await req.json().catch(() => ({} as any))
  if (!b.planId) return NextResponse.json({ error: 'planId obrigatório' }, { status: 400 })

  const db = serviceDb()
  let c: any, plano: any, itens: any[], est: any
  try {
    c = await clienteDoLogin(db, auth.userId)
    if (!c) return NextResponse.json({ error: 'Cadastro não encontrado' }, { status: 404 })
    plano = await carregarContrato(db, String(b.planId))
    // O contrato de OUTRO cliente não existe para este login.
    if (!plano || plano.client_id !== c.id) return NextResponse.json({ error: 'Contrato não encontrado' }, { status: 404 })
    itens = await itensDoContrato(db, plano.id)
    est = estadoDoAceite(plano, itens, (await aceitesDoCliente(db, c.id)).filter(a => a.plan_id === plano.id), await marcasDaTrilha(db, [plano.id]))
  } catch (e) {
    const lang = idiomaDoAceite(c?.language)
    if (e instanceof FaltaMigracaoDoAceite) return NextResponse.json({ error: FRASES[lang].indisponivel }, { status: 409 })
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
  const lang = idiomaDoAceite(c.language)
  const F = FRASES[lang]
  const ct = contratoParaAceite(plano, itens)
  const aut = b.avulso === true ? autorizacaoPara(c) : null
  const d = decidirAceite({
    plano, situacao: est.situacao, origem: 'portal',
    marcouContrato: b.aceito, shaVisto: b.sha, shaAtual: ct.sha,
    marcouAvulso: b.avulso, shaAvulsoVisto: b.shaAvulso, shaAvulsoAtual: aut?.sha || null,
  })
  if (d.ok === false) {
    // A tela traduz o caso; o texto da regra fica para o registro.
    const recarregar = d.status === 409 && /mudou/.test(d.motivo)
    const frase = recarregar ? F.recarregar : d.status === 400 ? F.marcar : d.status === 409 ? F.naoEspera : d.motivo
    return NextResponse.json({ error: frase, recarregar }, { status: d.status })
  }

  const ip = ipDe(n => req.headers.get(n))
  const navegador = navegadorDe(n => req.headers.get(n))
  let aceite: { id: string; criadoEm: string }
  let avulsoId: string | null = null
  try {
    aceite = await registrarAceite(db, {
      clientId: c.id, planId: plano.id, documento: 'contrato', versao: VERSAO_CONTRATO,
      texto: ct.html, origem: 'portal', userId: auth.userId, ip, navegador, termos: ct.termos,
    })
    if (aut) {
      avulsoId = (await registrarAceite(db, {
        clientId: c.id, planId: plano.id, documento: 'cobranca_avulsa', versao: aut.versao,
        texto: aut.texto, origem: 'portal', userId: auth.userId, ip, navegador,
      })).id
    }
  } catch (e) {
    console.error('portal aceite: o aceite não foi gravado', plano.id, (e as Error).message)
    return NextResponse.json({ error: e instanceof FaltaMigracaoDoAceite ? F.indisponivel : (e as Error).message }, { status: 500 })
  }

  const copia = await enviarCopiaDoAceite({
    cliente: c, quando: aceite.criadoEm, origem: 'portal', nome: String(c.name || c.business_name || ''), ip,
    contrato: { html: ct.html, sha: ct.sha }, autorizacao: aut ? { texto: aut.texto, sha: aut.sha } : null,
  })
  await db.from('plan_audit').insert({
    plan_id: plano.id, action: 'contract_accepted', performed_by: auth.userId,
    snapshot: { aceiteId: aceite.id, avulsoId, origem: 'portal', copia },
  }).then(() => null, () => null)

  if (d.depois === 'stripe') {
    if (!process.env.STRIPE_SECRET_KEY) return NextResponse.json({ ok: true, message: F.stripeFora })
    try {
      const { url } = await criarSessaoDoPlano(db, stripeClient(), plano, { origem: 'cliente', performedBy: auth.userId, aceiteAvulsoId: avulsoId })
      return NextResponse.json({ ok: true, url })
    } catch (e) {
      console.error('portal aceite: o cadastro do débito não abriu', plano.id, e)
      await alertar(db, plano, `aceitou o contrato, mas o cadastro do débito não abriu: ${String((e as any)?.raw?.message || (e as Error).message).slice(0, 300)}`)
      return NextResponse.json({ ok: true, message: F.stripeFora })
    }
  }

  // Por fatura: o aceite ativa (decisão do sócio) e, se a primeira cobrança é
  // hoje, a fatura sai já.
  const r = await ativarContratoPorFatura(db, plano, itens, {
    hoje: dataDaFirma(), performedBy: auth.userId, origem: 'aceite_portal', aceiteId: aceite.id,
  })
  if (r.ok === false) {
    await alertar(db, plano, `aceitou o contrato, mas a ativação falhou: ${r.erro}`)
    return NextResponse.json({ ok: true, message: F.equipe })
  }
  const mensagem = r.emitida ? F.ativoHoje : F.ativo
  if (!avulsoId) return NextResponse.json({ ok: true, message: mensagem })
  if (!process.env.STRIPE_SECRET_KEY) return NextResponse.json({ ok: true, message: F.cartaoFora })
  try {
    const s = await criarSessaoDoCartao(db, stripeClient(), { cliente: c, aceiteId: avulsoId, origem: 'portal', voltarPara: '/portal/payments' })
    return NextResponse.json({ ok: true, url: s.url, message: mensagem })
  } catch (e) {
    console.error('portal aceite: o cadastro do cartão não abriu', plano.id, e)
    return NextResponse.json({ ok: true, message: F.cartaoFora })
  }
}

/** O cliente fez a parte dele e algo travou depois: a equipe precisa saber. */
async function alertar(db: any, plano: any, oQue: string) {
  await db.from('plan_alerts').insert({
    plan_id: plano.id, client_id: plano.client_id, type: 'aceite_sem_continuacao',
    message: `⚠️ ${plano.clients?.business_name || plano.clients?.name || 'O cliente'} ${oQue.trim().replace(/\.+$/, '')}. Abra Financeiro → Contratos.`,
  }).then(() => null, () => null)
}
