// /api/aceite/link — o CLIENTE aceita o contrato recorrente pelo link do e-mail
//
// POST { token, acao: 'ver' }
//        → o contrato esperando o aceite (o texto e o sha256 dele), a
//          autorização do cartão para serviços avulsos e os rótulos; ou o
//          estado: aceito e ativo, falta cadastrar o débito, encerrado
// POST { token, acao: 'aceitar', aceito: true, sha, avulso?: true, shaAvulso? }
//        débito → grava o aceite e devolve o link do cadastro no Stripe
//        fatura → grava o aceite e ativa o contrato; se ele autorizou os
//                 avulsos, devolve o link do cadastro do cartão
// POST { token, acao: 'continuar' }
//        → débito já aceito e sem o cadastro (o cliente fechou o Stripe):
//          o link do cadastro de novo
//
// ROTA PÚBLICA (API_PUBLIC no middleware): quem chama não tem login. Quem
// identifica é o LINK — `linkDoAceite` (lib/aceite-link-servidor.ts): forma,
// impressão digital, contrato do mesmo cliente, link aberto, dentro do prazo
// e para o e-mail que o cadastro tem hoje. É a conferência do DocuSign no
// padrão: quem abriu tinha acesso à caixa de e-mail. Só POST: o token vem no
// CORPO, nunca na URL (log da Vercel, Referer, histórico do navegador).
//
// Decisão do sócio (12/2026): "o cliente aceita pelo e-mail, como eu tinha
// pedido". O que vale como aceite é o MESMO do portal (`decidirAceite`, com a
// origem 'email'): só contrato que a equipe enviou, o texto que a tela mostrou
// tem de ser o de agora (sha256), e a prova (texto, sha, termos, link,
// e-mail de destino, IP, navegador, hora) fica em `client_acceptances`.

import { NextRequest, NextResponse } from 'next/server'
import { serviceDb } from '@/lib/api-auth'
import { criarSessaoDoPlano, stripeClient } from '@/lib/plan-checkout'
import { dataDaFirma } from '@/lib/dia-da-firma'
import { quandoCobra } from '@/lib/contrato-unico'
import { ativarContratoPorFatura } from '@/lib/contrato-ativacao'
import { decidirAceite, ipDe, navegadorDe, autorizacaoDoContrato } from '@/lib/aceite-por-clique'
import { VERSAO_CONTRATO, ROTULOS, idiomaDoAceite, type Idioma } from '@/lib/texto-de-aceite'
import {
  FaltaMigracaoDoAceite, itensDoContrato, contratoParaAceite, autorizacaoPara,
  aceitesDoCliente, marcasDaTrilha, estadoDoAceite, registrarAceite, enviarCopiaDoAceite, criarSessaoDoCartao,
} from '@/lib/aceite-servidor'
import { linkDoAceite, FaltaMigracaoDoLink } from '@/lib/aceite-link-servidor'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

/** O que o cliente lê de volta, no idioma dele. */
const FRASES: Record<Idioma, Record<string, string>> = {
  pt: {
    indisponivel: 'O aceite online ainda não está disponível. Fale conosco: (833) 732-2327.',
    inexistente: 'Este link não é válido. Confira se abriu o link inteiro do e-mail, ou peça um novo: (833) 732-2327.',
    encerrado: 'Este link foi substituído por um mais novo. Use o e-mail mais recente, ou peça outro: (833) 732-2327.',
    expirado: 'Este link venceu. Peça um novo à nossa equipe: (833) 732-2327.',
    email_mudou: 'Este link foi enviado para um e-mail que não é mais o do seu cadastro. Peça um novo à nossa equipe: (833) 732-2327.',
    recarregar: 'O contrato foi atualizado desde que você abriu esta página. Leia a versão nova antes de aceitar.',
    marcar: 'Marque que leu e aceita o contrato.',
    naoEspera: 'Este contrato não está mais esperando o seu aceite.',
    ativo: 'Contrato aceito e ativo. A primeira fatura chega por e-mail na data combinada.',
    ativoHoje: 'Contrato aceito e ativo. A primeira fatura já foi emitida e chega por e-mail.',
    jaAtivo: 'Este contrato já está ativo: não há mais nada a fazer por este link. Dúvidas: (833) 732-2327.',
    equipe: 'Contrato aceito. Nossa equipe vai concluir a ativação e avisar você.',
    stripeFora: 'Contrato aceito. O cadastro do pagamento não abriu agora — abra este mesmo link daqui a pouco para cadastrar, ou fale conosco: (833) 732-2327.',
    cartaoFora: 'Contrato aceito e ativo. O cadastro do cartão não abriu agora — fale conosco para cadastrá-lo: (833) 732-2327.',
    erro: 'Não foi possível concluir agora. Tente de novo daqui a pouco, ou fale conosco: (833) 732-2327.',
  },
  es: {
    indisponivel: 'La aceptación en línea aún no está disponible. Contáctenos: (833) 732-2327.',
    inexistente: 'Este enlace no es válido. Verifique que abrió el enlace completo del correo, o pida uno nuevo: (833) 732-2327.',
    encerrado: 'Este enlace fue reemplazado por uno más nuevo. Use el correo más reciente, o pida otro: (833) 732-2327.',
    expirado: 'Este enlace venció. Pida uno nuevo a nuestro equipo: (833) 732-2327.',
    email_mudou: 'Este enlace fue enviado a un correo que ya no es el de su registro. Pida uno nuevo a nuestro equipo: (833) 732-2327.',
    recarregar: 'El contrato fue actualizado desde que abrió esta página. Lea la versión nueva antes de aceptar.',
    marcar: 'Marque que leyó y acepta el contrato.',
    naoEspera: 'Este contrato ya no espera su aceptación.',
    ativo: 'Contrato aceptado y activo. La primera factura llega por correo en la fecha acordada.',
    ativoHoje: 'Contrato aceptado y activo. La primera factura ya fue emitida y llega por correo.',
    jaAtivo: 'Este contrato ya está activo: no hay nada más que hacer con este enlace. Dudas: (833) 732-2327.',
    equipe: 'Contrato aceptado. Nuestro equipo concluirá la activación y le avisará.',
    stripeFora: 'Contrato aceptado. El registro del pago no abrió ahora — abra este mismo enlace en un momento para registrarlo, o contáctenos: (833) 732-2327.',
    cartaoFora: 'Contrato aceptado y activo. El registro de la tarjeta no abrió ahora — contáctenos para registrarla: (833) 732-2327.',
    erro: 'No se pudo completar ahora. Intente de nuevo en un momento, o contáctenos: (833) 732-2327.',
  },
  en: {
    indisponivel: 'Online acceptance is not available yet. Contact us: (833) 732-2327.',
    inexistente: 'This link is not valid. Make sure you opened the full link from the e-mail, or ask for a new one: (833) 732-2327.',
    encerrado: 'This link was replaced by a newer one. Please use the most recent e-mail, or ask for another: (833) 732-2327.',
    expirado: 'This link has expired. Please ask our team for a new one: (833) 732-2327.',
    email_mudou: 'This link was sent to an e-mail address that is no longer the one on file. Please ask our team for a new one: (833) 732-2327.',
    recarregar: 'The agreement was updated since you opened this page. Please read the new version before accepting.',
    marcar: 'Check the box to confirm you read and accept the agreement.',
    naoEspera: 'This agreement is no longer awaiting your acceptance.',
    ativo: 'Agreement accepted and active. The first invoice will arrive by e-mail on the agreed date.',
    ativoHoje: 'Agreement accepted and active. The first invoice has been issued and is on its way by e-mail.',
    jaAtivo: 'This agreement is already active: there is nothing else to do with this link. Questions: (833) 732-2327.',
    equipe: 'Agreement accepted. Our team will finish the activation and let you know.',
    stripeFora: 'Agreement accepted. Payment setup did not open right now — open this same link again in a moment to set it up, or contact us: (833) 732-2327.',
    cartaoFora: 'Agreement accepted and active. Card setup did not open right now — please contact us to set it up: (833) 732-2327.',
    erro: 'Could not complete right now. Please try again in a moment, or contact us: (833) 732-2327.',
  },
}

/** Para onde o Stripe devolve quem aceitou pelo link: uma página que não pede login. */
const voltaDoLink = (lang: Idioma) => `/aceite/concluido?lang=${lang}`

export async function POST(req: NextRequest) {
  const b = await req.json().catch(() => ({} as any))
  const db = serviceDb()

  // QUEM CHAMA: o link. Antes de qualquer outra leitura.
  let r: Awaited<ReturnType<typeof linkDoAceite>>
  try {
    r = await linkDoAceite(db, b?.token)
  } catch (e) {
    if (e instanceof FaltaMigracaoDoLink || e instanceof FaltaMigracaoDoAceite) {
      return NextResponse.json({ error: FRASES.en.indisponivel }, { status: 409 })
    }
    console.error('aceite por link: o link não foi lido', (e as Error).message)
    return NextResponse.json({ error: FRASES.en.erro }, { status: 500 })
  }
  const lang = idiomaDoAceite(r.plano?.clients?.language)
  const F = FRASES[lang]
  if (r.situacao !== 'valido') {
    // Inexistente é 404; o que existiu e não vale mais é 410. A frase diz o
    // que fazer — e nada do contrato sai daqui.
    return NextResponse.json({ error: F[r.situacao], situacao: r.situacao, lang }, { status: r.situacao === 'inexistente' ? 404 : 410 })
  }
  const { link, plano } = r
  const acao = String(b?.acao || '')
  if (!['ver', 'aceitar', 'continuar'].includes(acao)) return NextResponse.json({ error: 'acao inválida' }, { status: 400 })

  let itens: any[], aceites: any[], est: any
  try {
    itens = await itensDoContrato(db, plano.id)
    aceites = await aceitesDoCliente(db, plano.client_id)
    est = estadoDoAceite(plano, itens, aceites.filter(a => a.plan_id === plano.id), await marcasDaTrilha(db, [plano.id]))
  } catch (e) {
    if (e instanceof FaltaMigracaoDoAceite) return NextResponse.json({ error: F.indisponivel }, { status: 409 })
    console.error('aceite por link: o contrato não foi lido', plano.id, (e as Error).message)
    return NextResponse.json({ error: F.erro }, { status: 500 })
  }
  const cliente = plano.clients || {}

  if (acao === 'ver') {
    const base = {
      lang, nome: String(cliente.business_name || cliente.name || ''),
      descricao: plano.description, forma: plano.collection_method,
      valor: Number(plano.monthly_amount), quando: quandoCobra(plano, lang),
    }
    if (est.situacao === 'aceitar') {
      const ct = contratoParaAceite(plano, itens)
      const aut = autorizacaoPara(cliente)
      return NextResponse.json({
        ...base, estado: 'aceitar', html: ct.html, sha: ct.sha, refazer: est.velho,
        autorizacao: { texto: aut.texto, sha: aut.sha }, rotulos: ROTULOS[lang],
      })
    }
    if (est.situacao === 'cadastrar_debito') return NextResponse.json({ ...base, estado: 'cadastrar_debito', rotulos: ROTULOS[lang] })
    if (est.situacao === 'falta_ativar') return NextResponse.json({ ...base, estado: 'equipe', message: F.equipe })
    if (['cancelled', 'completed'].includes(plano.status)) return NextResponse.json({ ...base, estado: 'encerrado', message: F.naoEspera })
    // Ativo não quer dizer aceito: a equipe também ativa sem o aceite (decisão
    // do sócio). "Contrato aceito" aqui seria falso — a frase só diz o que é.
    if (['active', 'paused'].includes(plano.status)) return NextResponse.json({ ...base, estado: 'ativo', message: F.jaAtivo })
    return NextResponse.json({ ...base, estado: 'nada', message: F.naoEspera })
  }

  if (acao === 'continuar') {
    if (est.situacao !== 'cadastrar_debito') return NextResponse.json({ error: F.naoEspera }, { status: 409 })
    if (!process.env.STRIPE_SECRET_KEY) return NextResponse.json({ ok: true, message: F.stripeFora })
    try {
      const avulso = autorizacaoDoContrato(aceites, plano.id)
      const { url } = await criarSessaoDoPlano(db, stripeClient(), plano, {
        origem: 'cliente', performedBy: null, aceiteAvulsoId: avulso?.id || null, voltarPara: voltaDoLink(lang),
      })
      return NextResponse.json({ ok: true, url })
    } catch (e) {
      console.error('aceite por link: o cadastro do débito não abriu', plano.id, e)
      await alertar(db, plano, `aceitou o contrato pelo link do e-mail, mas o cadastro do débito não abriu: ${String((e as any)?.raw?.message || (e as Error).message).slice(0, 300)}`)
      return NextResponse.json({ ok: true, message: F.stripeFora })
    }
  }

  // acao === 'aceitar'
  const ct = contratoParaAceite(plano, itens)
  const aut = b.avulso === true ? autorizacaoPara(cliente) : null
  const d = decidirAceite({
    plano, situacao: est.situacao, origem: 'email',
    marcouContrato: b.aceito, shaVisto: b.sha, shaAtual: ct.sha,
    marcouAvulso: b.avulso, shaAvulsoVisto: b.shaAvulso, shaAvulsoAtual: aut?.sha || null,
  })
  if (d.ok === false) {
    const recarregar = d.status === 409 && /mudou/.test(d.motivo)
    const frase = recarregar ? F.recarregar : d.status === 400 ? F.marcar : d.status === 409 ? F.naoEspera : d.motivo
    return NextResponse.json({ error: frase, recarregar }, { status: d.status })
  }

  const ip = ipDe(n => req.headers.get(n))
  const navegador = navegadorDe(n => req.headers.get(n))
  const prova = { origem: 'email' as const, linkId: link.id, emailDestino: link.email, ip, navegador }
  let aceite: { id: string; criadoEm: string }
  let avulsoId: string | null = null
  try {
    aceite = await registrarAceite(db, {
      clientId: plano.client_id, planId: plano.id, documento: 'contrato', versao: VERSAO_CONTRATO,
      texto: ct.html, termos: ct.termos, ...prova,
    })
    if (aut) {
      avulsoId = (await registrarAceite(db, {
        clientId: plano.client_id, planId: plano.id, documento: 'cobranca_avulsa', versao: aut.versao,
        texto: aut.texto, ...prova,
      })).id
    }
  } catch (e) {
    console.error('aceite por link: o aceite não foi gravado', plano.id, (e as Error).message)
    return NextResponse.json({ error: e instanceof FaltaMigracaoDoAceite ? F.indisponivel : F.erro }, { status: 500 })
  }

  const copia = await enviarCopiaDoAceite({
    cliente, quando: aceite.criadoEm, origem: 'email', nome: String(cliente.name || cliente.business_name || ''),
    emailDestino: link.email, ip,
    contrato: { html: ct.html, sha: ct.sha }, autorizacao: aut ? { texto: aut.texto, sha: aut.sha } : null,
  })
  await db.from('plan_audit').insert({
    plan_id: plano.id, action: 'contract_accepted', performed_by: null,
    snapshot: { aceiteId: aceite.id, avulsoId, origem: 'email', linkId: link.id, copia },
  }).then(() => null, () => null)

  if (d.depois === 'stripe') {
    if (!process.env.STRIPE_SECRET_KEY) return NextResponse.json({ ok: true, message: F.stripeFora })
    try {
      const { url } = await criarSessaoDoPlano(db, stripeClient(), plano, {
        origem: 'cliente', performedBy: null, aceiteAvulsoId: avulsoId, voltarPara: voltaDoLink(lang),
      })
      return NextResponse.json({ ok: true, url })
    } catch (e) {
      console.error('aceite por link: o cadastro do débito não abriu', plano.id, e)
      await alertar(db, plano, `aceitou o contrato pelo link do e-mail, mas o cadastro do débito não abriu: ${String((e as any)?.raw?.message || (e as Error).message).slice(0, 300)}`)
      return NextResponse.json({ ok: true, message: F.stripeFora })
    }
  }

  // Por fatura: o aceite ativa (decisão do sócio) e, se a primeira cobrança é
  // hoje, a fatura sai já.
  const ativ = await ativarContratoPorFatura(db, plano, itens, {
    hoje: dataDaFirma(), performedBy: null, origem: 'aceite_email', aceiteId: aceite.id,
  })
  if (ativ.ok === false) {
    await alertar(db, plano, `aceitou o contrato pelo link do e-mail, mas a ativação falhou: ${ativ.erro}`)
    return NextResponse.json({ ok: true, message: F.equipe })
  }
  const mensagem = ativ.emitida ? F.ativoHoje : F.ativo
  if (!avulsoId) return NextResponse.json({ ok: true, message: mensagem })
  if (!process.env.STRIPE_SECRET_KEY) return NextResponse.json({ ok: true, message: F.cartaoFora })
  try {
    const s = await criarSessaoDoCartao(db, stripeClient(), { cliente, aceiteId: avulsoId, origem: 'email', voltarPara: voltaDoLink(lang) })
    return NextResponse.json({ ok: true, url: s.url, message: mensagem })
  } catch (e) {
    console.error('aceite por link: o cadastro do cartão não abriu', plano.id, e)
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
