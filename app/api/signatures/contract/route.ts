// /api/signatures/contract
//
// GET  ?planId=...&preview=1  → mostra o contrato preenchido, SEM enviar
// POST { planId, signerTitle?, viaEmail? } → envia via DocuSign
//
// Padrão: o cliente assina NO PORTAL (assinatura embutida do DocuSign) e,
// ao terminar, cai direto no cadastro do débito automático no Stripe. Ele
// recebe e-mail da firma e aviso no portal com o caminho. A firma assina
// depois, pelo e-mail do DocuSign. Com viaEmail: true, o DocuSign manda o
// e-mail ao cliente e a assinatura acontece lá (fluxo antigo).
//
// Enviar o contrato libera o plano para o cliente (draft → awaiting_*):
// ele só consegue cadastrar o débito depois de assinar.
//
// Os dois usam lib/contract-html.ts: o que você confere na prévia é
// exatamente o que o cliente recebe para assinar.
// Só manager/owner.
//
// CONTRATO RECORRENTE (decisão do sócio, 12/2026): sai do DocuSign — é aceito
// por clique (Financeiro → Contratos → Enviar p/ aceite, ou o aceite no
// balcão; lib/aceite-por-clique.ts). A prévia mostra o texto do aceite e o
// envio recusa. O DocuSign fica para o parcelamento e o Form 8879. Antes da
// migração do aceite (sem onde gravar a prova), o contrato recorrente segue
// pelo DocuSign, como antes.

import { NextRequest, NextResponse } from 'next/server'
import { getAuth, serviceDb, canAccessClient } from '@/lib/api-auth'
import { getStaffLevel } from '@/lib/staff-perms'
import { sendEnvelope, exigirProducao, ambienteDocusign } from '@/lib/docusign'
import { montarContratoHtml, FIRM } from '@/lib/contract-html'
import { enviarEmail, avisarNoPortal, emailComMarca, APP_URL } from '@/lib/avisos'
import { ehContratoRecorrente } from '@/lib/aceite-por-clique'
import { aceiteDisponivel } from '@/lib/aceite-servidor'

export const dynamic = 'force-dynamic'

async function carregarPlano(planId: string) {
  const db = serviceDb()
  const { data: plan } = await db
    .from('payment_plans')
    .select('*, clients(id, name, email, business_name, type, language)')
    .eq('id', planId)
    .single()
  return plan
}

/**
 * As linhas do contrato recorrente, para o texto dizer de que se compõe o
 * valor. Consulta que falha NÃO vira "contrato sem linhas": o cliente
 * assinaria um texto diferente do acordo — recusa e diz.
 */
async function linhasDoPlano(plan: any): Promise<{ itens: any[]; erro: string | null }> {
  if (plan.kind === 'installment') return { itens: [], erro: null }
  const { data, error } = await serviceDb().from('payment_plan_items')
    .select('description, quantity, unit_price, sort_order').eq('plan_id', plan.id).order('sort_order')
  if (error) {
    // Antes da migração a tabela não existe: o contrato sai como sempre saiu (uma linha só).
    if (/payment_plan_items/.test(error.message) && /exist|find/i.test(error.message)) return { itens: [], erro: null }
    return { itens: [], erro: `Não foi possível ler as linhas do contrato: ${error.message}` }
  }
  return { itens: data || [], erro: null }
}

// ───────────────────────── PRÉVIA ─────────────────────────
export async function GET(req: NextRequest) {
  const auth = await getAuth()
  if (!auth?.isStaff) return new NextResponse('Acesso restrito', { status: 403 })
  const level = await getStaffLevel(auth.userId)
  if (level !== 'owner' && level !== 'manager') {
    return new NextResponse('Somente gerente ou sócio visualizam contratos', { status: 403 })
  }

  const planId = req.nextUrl.searchParams.get('planId')
  if (!planId) return new NextResponse('planId obrigatório', { status: 400 })

  const plan = await carregarPlano(planId)
  if (!plan) return new NextResponse('Plano não encontrado', { status: 404 })
  // isStaff diz QUEM chama; o cliente do contrato passa pelo escopo por tipo.
  if (!(await canAccessClient(auth, plan.client_id))) return new NextResponse('Sem acesso a este cliente', { status: 403 })
  const { itens, erro: errItens } = await linhasDoPlano(plan)
  if (errItens) return new NextResponse(errItens, { status: 500 })

  const client = (plan as any).clients || {}
  // O recorrente mostra o texto que o cliente ACEITA (sem as linhas do DocuSign).
  let porClique = false
  try { porClique = ehContratoRecorrente(plan.kind) && await aceiteDisponivel(serviceDb()) }
  catch (e) { return new NextResponse((e as Error).message, { status: 500 }) }
  const html = montarContratoHtml({
    plan,
    client,
    signerTitle: req.nextUrl.searchParams.get('title'),
    previa: true,
    itens,
    modo: porClique ? 'clique' : 'docusign',
  })

  return new NextResponse(html, {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  })
}

// ───────────────────────── ENVIO ─────────────────────────
export async function POST(req: NextRequest) {
  const auth = await getAuth()
  if (!auth?.isStaff) return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 })
  const level = await getStaffLevel(auth.userId)
  if (level !== 'owner' && level !== 'manager') {
    return NextResponse.json({ error: 'Somente manager/owner enviam contratos' }, { status: 403 })
  }

  // Sandbox não assina de verdade. Recusar aqui é melhor que entregar ao
  // cliente (e ao IRS) um documento com a tarja "for demonstration purposes
  // only" — o pior dos dois mundos é parecer que a autorização existe.
  const ambiente = exigirProducao()
  if (ambiente) return NextResponse.json({ error: ambiente.erro, docusignDemo: true }, { status: 409 })

  const { planId, signerTitle, viaEmail } = await req.json()
  if (!planId) return NextResponse.json({ error: 'planId obrigatório' }, { status: 400 })
  const noPortal = !viaEmail

  const db = serviceDb()
  const plan = await carregarPlano(planId)
  if (!plan) return NextResponse.json({ error: 'Plano não encontrado' }, { status: 404 })
  if (!(await canAccessClient(auth, plan.client_id))) return NextResponse.json({ error: 'Sem acesso a este cliente' }, { status: 403 })
  if (['cancelled', 'completed'].includes(plan.status)) {
    return NextResponse.json({ error: 'Contrato encerrado não se manda para assinatura.' }, { status: 409 })
  }
  // O recorrente é aceito por clique: mandar ao DocuSign criaria um segundo
  // caminho de assinatura para o mesmo contrato.
  try {
    if (ehContratoRecorrente(plan.kind) && await aceiteDisponivel(db)) {
      return NextResponse.json({ error: 'O contrato recorrente agora é aceito por clique: use "Enviar p/ aceite" (o cliente recebe um link por e-mail e aceita sem senha) ou o aceite no balcão.' }, { status: 409 })
    }
  } catch (e) {
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
  const { itens, erro: errItens } = await linhasDoPlano(plan)
  if (errItens) return NextResponse.json({ error: errItens }, { status: 500 })
  // Contrato por fatura não tem débito: depois de assinar, nada a cadastrar.
  const porFatura = plan.kind !== 'installment' && plan.collection_method === 'fatura'

  const client = (plan as any).clients
  if (!client?.email || !client.email.includes('@')) {
    return NextResponse.json({ error: 'Cliente sem e-mail válido — corrija no Profile antes de enviar' }, { status: 400 })
  }
  if (client.type === 'business' && !signerTitle?.trim()) {
    return NextResponse.json({ error: 'Cliente business: informe o cargo do assinante (ex.: President, Member)' }, { status: 400 })
  }

  const { data: existing } = await db.from('signature_requests')
    .select('id, status').eq('plan_id', planId)
    .in('status', ['sent', 'delivered', 'completed']).maybeSingle()
  if (existing) {
    return NextResponse.json({
      error: `Já existe contrato ${existing.status === 'completed' ? 'assinado' : 'enviado'} para este plano`,
    }, { status: 409 })
  }

  const lang = client.language === 'pt' ? 'pt' : 'en'
  const html = montarContratoHtml({ plan, client, signerTitle, previa: false, itens })

  try {
    const { envelopeId } = await sendEnvelope({
      doc: {
        name: lang === 'pt' ? 'Contrato-Peace-on-Tax.html' : 'Agreement-Peace-on-Tax.html',
        base64: Buffer.from(html, 'utf-8').toString('base64'),
        fileExtension: 'html',
      },
      signers: [
        // Embutido: o DocuSign não manda e-mail ao cliente; a tela abre no portal
        { name: client.name, email: client.email, title: signerTitle || undefined, ...(noPortal ? { clientUserId: client.id } : {}) },
        { name: 'David Lazzarotto', email: 'david@peaceontax.com' },
      ],
      emailSubject: lang === 'pt'
        ? `Contrato de serviços — ${FIRM.name}`
        : `Service agreement — ${FIRM.name}`,
      emailBody: lang === 'pt'
        ? 'Por favor, revise e assine o contrato. Qualquer dúvida: (833) 732-2327.'
        : 'Please review and sign the agreement. Questions: (833) 732-2327.',
      anchorMode: true,
    })

    const { data: sig } = await db.from('signature_requests').insert({
      client_id: client.id, plan_id: planId, kind: 'contract',
      envelope_id: envelopeId,
      signers: [
        { name: client.name, email: client.email, title: signerTitle || null, embedded: noPortal },
        { name: 'David Lazzarotto', email: 'david@peaceontax.com' },
      ],
      created_by: auth.userId,
    }).select('id').single()

    // Libera o plano para o cliente: depois de assinar, ele cadastra o débito.
    // Por fatura, não: o contrato fica em rascunho até a equipe ATIVAR (é a
    // ativação que põe a rotina diária a emitir) — e "aguardando cadastro"
    // ofereceria ao cliente um débito que este contrato não tem.
    if (['draft'].includes(plan.status) && !porFatura) {
      await db.from('payment_plans').update({
        status: plan.kind === 'installment' && Number(plan.entry_amount || 0) > 0 ? 'awaiting_entry' : 'awaiting_setup',
        updated_at: new Date().toISOString(),
      }).eq('id', planId)
    }

    await db.from('plan_audit').insert({
      plan_id: planId, action: 'contract_sent', performed_by: auth.userId,
      snapshot: { envelopeId, signatureRequestId: sig?.id, noPortal },
    })

    // O cliente fica sabendo pela firma (princípio 4), com o caminho do portal
    let emailContrato: { ok: boolean; motivo?: string } = { ok: false, motivo: 'aviso por e-mail nao se aplica a este envio' }
    if (noPortal) {
      const texto = porFatura
        ? (lang === 'pt'
            ? `✍️ Seu contrato de serviços está pronto para assinatura. Em Pagamentos, clique em "Assinar contrato". As faturas chegam pelo portal e por e-mail a cada período.`
            : `✍️ Your service agreement is ready to sign. Under Payments, click "Sign agreement". Invoices will arrive through the portal and by e-mail each period.`)
        : (lang === 'pt'
            ? `✍️ Seu contrato de serviços está pronto para assinatura. Em Pagamentos, clique em "Assinar contrato": depois de assinar, você cadastra o débito automático na mesma tela.`
            : `✍️ Your service agreement is ready to sign. Under Payments, click "Sign agreement": after signing, you will set up the automatic debit on the same screen.`)
      await avisarNoPortal(db, client.id, texto)
      // Guardado, nao descartado: contrato que o cliente nunca recebeu e
      // assinatura que nao acontece, e ninguem sabe por que.
      emailContrato = await enviarEmail(client.email,
        lang === 'pt' ? `Contrato de serviços para assinatura — ${FIRM.name}` : `Service agreement ready to sign — ${FIRM.name}`,
        emailComMarca({ lang, nome: client.name, corpoHtml: `<p>${texto.replace(/^✍️ /, '')}</p>`,
          botao: { texto: lang === 'pt' ? 'Assinar contrato' : 'Sign agreement', url: `${APP_URL}/portal/payments` } }))
    }

    return NextResponse.json({ ok: true, envelopeId, noPortal,
      email: emailContrato.ok, emailMotivo: emailContrato.motivo || null })
  } catch (e) {
    console.error('Contract send error:', e)
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
