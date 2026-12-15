// /api/billing/invoices
//
// GET    ?doc=&status=&clientId=   → lista + clientes + suas permissões
// POST   { clientId, docType, dueDate, paymentPlan, expectedMethod, discount, notes, items[] }
// PATCH  { id, action: 'send' | 'resend' | 'cancel' | 'duplicate' | 'edit' | 'converter' }
//          converter → o ORÇAMENTO aprovado vira FATURA (uma só): mesmos
//                   itens, desconto e observações, o vencimento do orçamento
//                   (ou hoje, se ele já passou), `converted_from` apontando
//                   para o orçamento
//          resend → repete o AVISO da fatura ao cliente (e-mail + portal), sem
//                   mexer no status; serve à fatura que nasceu enviada pelo Stripe
//          remind → LEMBRETE DE COBRANÇA: outro texto, sabe se está vencida
// DELETE ?id=
//
// Permissões (lib/billing-perms):
//   assistente → SÓ cria (nasce rascunho), e a LISTA mostra apenas as
//                faturas que ele mesmo emitiu HOJE — no dia seguinte zera.
//                Quem emite não precisa da carteira inteira à vista.
//   gerente    → envia, reenvia, recebe, duplica, cancela, apaga
//   sócio      → tudo + relatórios
//
// O corte do dia é o do ESCRITÓRIO (lib/dia-da-firma.ts), não o do servidor:
// às 20h de Malden já é o dia seguinte em UTC, e a lista zeraria no meio do
// expediente da temporada. Soltar a lista inteira para alguém é autorização
// individual (`verTodasFaturas`), sem promover de nível.

import { FILTRO_ATIVO } from '@/lib/catalogo-precos'
import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getAuth, serviceDb, canAccessClient, clientesOcultos } from '@/lib/api-auth'
import { permissoesFinanceiro, RECUSA } from '@/lib/billing-perms'
import { enviarAoCliente } from '@/lib/aviso-da-fatura'
import { ACOES_DO_EMAIL, ACAO_ALERTA, situacaoDoEmail, rotuloDoEmail, type LinhaDaTrilha } from '@/lib/email-da-fatura'
import Stripe from 'stripe'
import { parcelamentoVivo, encerrarParcelamento } from '@/lib/parcelamento'
import { achEmTransito, diasEmTransito } from '@/lib/ach-transito'
import { corteDeHoje, dataDaFirma } from '@/lib/dia-da-firma'
import { decidirConsulta, podeAbrirFatura, statusDaSituacao, ehSituacao, type NivelFinanceiro } from '@/lib/escopo-faturas'
import { quemConsulta } from '@/lib/escopo-faturas-servidor'

export const dynamic = 'force-dynamic'

const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100

export async function GET(req: NextRequest) {
  const auth = await getAuth()
  if (!auth?.isStaff) return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 })
  const perms = await permissoesFinanceiro(auth.userId)

  const sp = req.nextUrl.searchParams
  const db = serviceDb()

  // Quem consulta: o nível, a concessão e a janela de consulta ampliada viva
  // (/api/billing/consulta). A leitura é a de lib/escopo-faturas-servidor.ts,
  // a MESMA da impressão e da aba Parcelamentos. Consulta que falha NÃO vira
  // "sem janela", senão quem acabou de ser autorizado seria trancado.
  const quem = await quemConsulta(db, auth.userId, perms)
  if ('erro' in quem) return NextResponse.json({ error: quem.erro }, { status: 500 })
  const autorizado = quem.autorizado
  // O SÓCIO é o único sem limite — é a regra, e ela vale literalmente.
  const semLimite = perms.nivel === 'owner'

  // Uma fatura específica, com itens — usado pela tela de edição
  const umId = sp.get('id')
  if (umId) {
    const [{ data: doc, error: errDoc }, { data: itens, error: errItens }] = await Promise.all([
      db.from('invoices').select('*').eq('id', umId).single(),
      db.from('invoice_items').select('*').eq('invoice_id', umId).order('sort'),
    ])
    // `single()` devolve erro quando nao acha, entao 'nao encontrado' e o caso
    // esperado; qualquer OUTRO erro e falha de leitura e precisa aparecer.
    if (errDoc && errDoc.code !== 'PGRST116') {
      return NextResponse.json({ error: `Fatura: ${errDoc.message}` }, { status: 500 })
    }
    if (!doc) return NextResponse.json({ error: 'Documento não encontrado' }, { status: 404 })
    // Sem os itens, a tela de edicao abriria a fatura VAZIA -- e salvar dali
    // apagaria o que estava nela.
    if (errItens) return NextResponse.json({ error: `Itens da fatura: ${errItens.message}` }, { status: 500 })
    // Filtrar a lista e deixar ?id= aberto seria fechar a porta e esquecer a
    // janela: bastaria o id para ver qualquer fatura da carteira. O escopo
    // aqui é o MESMO da lista — sem isso, a tela nova pediria autorização e
    // o id continuaria entregando a fatura de qualquer um.
    // A regra é UMA (lib/escopo-faturas.ts), a mesma da impressão.
    if (!podeAbrirFatura(quem, doc)) {
      return NextResponse.json({
        error: 'Esta fatura é de outra pessoa. Ver fatura de outro emissor precisa de autorização de gerente ou sócio, com motivo.',
        precisaAutorizacaoDeConsulta: true,
      }, { status: 403 })
    }
    return NextResponse.json({ invoice: doc, items: itens || [], perms })
  }

  // ── O ESCOPO DA CONSULTA ─────────────────────────────────────────────
  // A lista é do DIA e é de QUEM EMITIU. Olhar dia anterior ou fatura de
  // outra pessoa é um ATO: pede autorização de gerente ou sócio, com motivo
  // (/api/billing/consulta). **Só o sócio tem acesso ilimitado.**
  //
  // A REGRA MORA EM `decidirConsulta`, e a tela chama a MESMA função. A
  // trava é daqui, não da tela — a rota responde a quem a chamar direto.
  const hoje = dataDaFirma()

  const pedido = {
    de: sp.get('de'), ate: sp.get('ate'),
    situacao: sp.get('situacao') || 'todas',
    // `emissor=eu` é o atalho da tela para "as minhas"; ausente é QUALQUER,
    // e qualquer é amplo.
    emissor: sp.get('emissor') === 'eu' ? auth.userId : sp.get('emissor'),
    busca: sp.get('busca') || '',
  }
  const decisao = decidirConsulta(pedido, {
    nivel: perms.nivel as NivelFinanceiro,
    userId: auth.userId,
    verTodas: !!perms.verTodasFaturas,
    autorizado,
  }, hoje)

  // RECUSA, em vez de devolver calado o que a pessoa já podia ver: lista
  // curta sem explicação é uma afirmação falsa ("não há fatura"), e quem
  // olha conclui que o sistema perdeu o documento.
  if (decisao.precisaAutorizacao) {
    return NextResponse.json({
      error: decisao.motivo,
      precisaAutorizacaoDeConsulta: true,
      hoje,
    }, { status: 403 })
  }

  let q = db.from('invoices')
    .select('id, client_id, doc_type, number, status, issue_date, due_date, total, paid_total, payment_plan, expected_method, financier, notes, ach_desde, ach_valor, created_by, clients(business_name, name)')
    .order('issue_date', { ascending: false })
    .order('number', { ascending: false })
    .limit(400)

  if (decisao.filtro.createdBy) q = q.eq('created_by', decisao.filtro.createdBy)
  // O corte do dia é o do ESCRITÓRIO: às 20h de Malden já é o dia seguinte
  // em UTC e a lista zerava no meio do expediente da temporada.
  if (decisao.filtro.de === hoje && decisao.filtro.ate === hoje && !decisao.amplo) {
    q = q.gte('created_at', corteDeHoje())
  } else {
    if (decisao.filtro.de) q = q.gte('issue_date', decisao.filtro.de)
    if (decisao.filtro.ate) q = q.lte('issue_date', decisao.filtro.ate)
  }
  if (decisao.filtro.status) q = q.in('status', decisao.filtro.status)

  if (sp.get('doc')) q = q.eq('doc_type', sp.get('doc'))
  if (sp.get('clientId')) q = q.eq('client_id', sp.get('clientId'))

  const [
    { data: invoices, error },
    { data: clients, error: errClientes },
    { data: services, error: errServicos },
    escopo,
  ] = await Promise.all([
    q,
    db.from('clients').select('id, business_name, name, type').eq('active', true).order('name'),
    // Nulo conta como ATIVO (lib/catalogo-precos.ts): desativar e um ato, e
    // ele grava false. O item que nascia com a coluna nula sumia daqui.
    db.from('pricing_items').select('id, code, label, amount, kind')
      .or(FILTRO_ATIVO).order('sort').order('label'),
    clientesOcultos(auth),
  ])
  // Cada consulta responde pelo proprio erro. Antes so a das faturas era
  // conferida: se a do catalogo falhasse, a tela dizia que nao ha servico
  // nenhum -- e quem cadastrou concluia que o cadastro nao pegou.
  if (error)       return NextResponse.json({ error: error.message }, { status: 500 })
  if (errClientes) return NextResponse.json({ error: `Clientes: ${errClientes.message}` }, { status: 500 })
  if (errServicos) return NextResponse.json({ error: `Catalogo de servicos: ${errServicos.message}` }, { status: 500 })
  if (escopo.erro)  return NextResponse.json({ error: escopo.erro }, { status: 500 })

  // A lista de DOCUMENTOS obedece ao mesmo escopo da lista de clientes. O
  // seletor escondia o cliente (empresa para quem não tem `verEmpresas`, o
  // caixa da firma para quem não é sócio) e a lista mostrava as faturas dele.
  const visiveis = (invoices || []).filter((i: any) => !escopo.ocultos.has(i.client_id))

  // Orçamento que já virou fatura: a tela mostra qual, em vez de oferecer
  // "Virar fatura" de novo. Em blocos — 400 ids numa URL só passam do limite.
  const idsOrc = visiveis.filter((i: any) => i.doc_type === 'estimate').map((i: any) => i.id)
  const viraram: Record<string, string> = {}
  for (let k = 0; k < idsOrc.length; k += 100) {
    const { data: filhas, error: errFilhas } = await db.from('invoices')
      .select('number, converted_from')
      .in('converted_from', idsOrc.slice(k, k + 100))
      .eq('doc_type', 'invoice').neq('status', 'void')
    if (errFilhas) return NextResponse.json({ error: `Orçamentos convertidos: ${errFilhas.message}` }, { status: 500 })
    for (const f of filhas || []) viraram[f.converted_from] = f.number
  }

  // O e-mail de cada fatura: saiu? (lib/email-da-fatura.ts — a MESMA conta
  // da rotina diária e do diagnóstico; a tela só mostra o rótulo pronto).
  // Rascunho nunca foi ao cliente e fica de fora. Leitura que falha NÃO
  // derruba a lista nem vira "não saiu": o selo some e a tela diz que não
  // deu para ler — "não se sabe" não é "não saiu".
  const trilhaDoEmail = new Map<string, LinhaDaTrilha[]>()
  let emailIndisponivel: string | null = null
  const idsEnviados = visiveis.filter((i: any) => i.status !== 'draft').map((i: any) => i.id)
  const semLeitura = new Set<string>()
  for (let k = 0; k < idsEnviados.length && !emailIndisponivel; k += 100) {
    const bloco = idsEnviados.slice(k, k + 100)
    const { data: linhas, error: errEmail, count } = await db.from('invoice_audit')
      .select('invoice_id, action, created_at, next', { count: 'exact' })
      .in('invoice_id', bloco).in('action', [...ACOES_DO_EMAIL, ACAO_ALERTA])
    if (errEmail) { emailIndisponivel = errEmail.message; break }
    // Veio menos que o contado (o teto do PostgREST): neste bloco, não se sabe.
    if (typeof count === 'number' && (linhas || []).length < count) { bloco.forEach(id => semLeitura.add(id)); continue }
    for (const l of linhas || []) {
      if (!trilhaDoEmail.has(l.invoice_id)) trilhaDoEmail.set(l.invoice_id, [])
      trilhaDoEmail.get(l.invoice_id)!.push(l)
    }
  }
  const seloDoEmail = (i: any) => emailIndisponivel || semLeitura.has(i.id) || i.status === 'draft' ? null
    : rotuloDoEmail(situacaoDoEmail(trilhaDoEmail.get(i.id) || []))

  return NextResponse.json({
    invoices: visiveis.map((i: any) => ({
      ...i,
      cliente: i.clients?.business_name || i.clients?.name || '—',
      saldo: round2(Number(i.total) - Number(i.paid_total)),
      convertidoEm: i.doc_type === 'estimate' ? (viraram[i.id] || null) : null,
      email: seloDoEmail(i),
    })),
    emailIndisponivel,
    // A lista de clientes da fatura obedece ao mesmo escopo do POST: sem
    // `verEmpresas`, empresa nao entra. Mostrar o nome e recusar no salvar
    // seria oferecer o que nao se pode fazer -- e a lista de empresas e
    // justamente o que o escopo esconde.
    clients: (clients || [])
      .filter((c: any) => !escopo.ocultos.has(c.id))
      // O tipo vai junto: o cálculo da declaração pelos documentos é só de
      // pessoa física, e a tela não oferece o botão para empresa.
      .map((c: any) => ({ id: c.id, nome: c.business_name || c.name, tipo: c.type })),
    // Catálogo de preços (tela Preços) — fonte única para os itens da fatura
    services: (services || []).map((x: any) => ({
      id: x.id, nome: x.label, preco: Number(x.amount) || 0, code: x.code, kind: x.kind,
    })),
    perms,
    // A tela precisa dizer POR QUE a lista está curta, senão parece defeito —
    // e precisa saber o que PODE pedir sem levar 403. O servidor manda a
    // resposta pronta; a tela não recalcula a regra.
    escopo: {
      hoje,
      amplo: decisao.amplo,
      semLimite,
      autorizado,
      verTodas: !!perms.verTodasFaturas,
      // Sem nada disso, o que se enxerga é o próprio dia.
      apenasMinhas: !decisao.amplo,
    },
  })
}

export async function POST(req: NextRequest) {
  const auth = await getAuth()
  if (!auth?.isStaff) return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 })
  const perms = await permissoesFinanceiro(auth.userId)

  const b = await req.json()
  const itens = Array.isArray(b.items) ? b.items.filter((i: any) => String(i.description || '').trim()) : []
  if (!b.clientId) return NextResponse.json({ error: 'Escolha o cliente.' }, { status: 400 })
  // Escopo por TIPO: o assistente fica em pessoa fisica. Esta rota ficou
  // fora do funil canAccessClient quando o escopo foi criado.
  if (!(await canAccessClient(auth, b.clientId)))
    return NextResponse.json({ error: 'Sem acesso a este cliente' }, { status: 403 })
  if (itens.length === 0) return NextResponse.json({ error: 'Inclua ao menos um item.' }, { status: 400 })

  const docType = b.docType === 'estimate' ? 'estimate' : 'invoice'
  const desconto = perms.darDesconto ? round2(b.discount) : 0
  if (!perms.darDesconto && Number(b.discount) > 0) {
    return NextResponse.json({ error: RECUSA.desconto }, { status: 403 })
  }

  const subtotal = round2(itens.reduce((s: number, i: any) =>
    s + (Number(i.qty) || 1) * (Number(i.unitPrice) || 0), 0))
  const total = round2(subtotal - desconto)
  if (total < 0) return NextResponse.json({ error: 'O desconto é maior que o valor dos itens.' }, { status: 400 })

  const db = serviceDb()
  const { data: num, error: numErr } = await db.rpc('next_invoice_number', { p_kind: docType })
  if (numErr) return NextResponse.json({ error: `Numeração: ${numErr.message}` }, { status: 500 })

  const { data: inv, error } = await db.from('invoices').insert({
    client_id: b.clientId,
    doc_type: docType,
    number: num,
    status: 'draft',                       // nasce rascunho, sempre
    due_date: b.dueDate || null,
    subtotal, discount: desconto, total,
    payment_plan: b.paymentPlan || 'full',
    expected_method: b.expectedMethod || null,
    financier: b.financier || null,
    notes: b.notes || null,
    created_by: auth.userId,
  }).select('id, number').single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  // O item guarda descrição e preço praticados. A referência ao catálogo é
  // apenas informativa — se o id não existir mais, gravamos sem ela em vez
  // de derrubar a fatura inteira por integridade referencial.
  const idsPedidos = itens.map((i: any) => i.serviceId).filter(Boolean)
  let idsValidos = new Set<string>()
  if (idsPedidos.length) {
    const { data: cat } = await db.from('pricing_items').select('id').in('id', idsPedidos)
    idsValidos = new Set((cat || []).map((c: any) => c.id))
  }

  const linhas = itens.map((i: any, idx: number) => ({
    invoice_id: inv.id,
    service_id: i.serviceId && idsValidos.has(i.serviceId) ? i.serviceId : null,
    description: String(i.description).trim(),
    qty: Number(i.qty) || 1,
    unit_price: round2(i.unitPrice),
    amount: round2((Number(i.qty) || 1) * (Number(i.unitPrice) || 0)),
    sort: idx,
  }))
  const { error: itErr } = await db.from('invoice_items').insert(linhas)
  if (itErr) {
    // Sem itens a fatura não serve para nada: desfaz para não sobrar documento vazio
    await db.from('invoices').delete().eq('id', inv.id)
    return NextResponse.json({ error: `Itens: ${itErr.message}` }, { status: 500 })
  }

  // ── Parcelamento: gera o cronograma ──
  let parcelas = 0
  if (b.paymentPlan === 'installments') {
    const n = Math.max(2, Math.min(36, Number(b.installments) || 0))
    if (!b.firstDueDate) {
      return NextResponse.json({ error: 'Informe o vencimento da primeira parcela.' }, { status: 400 })
    }
    if (!['card', 'ach'].includes(String(b.expectedMethod || ''))) {
      return NextResponse.json({
        error: 'Parcelamento exige cartão ou débito em conta (ACH). Dinheiro, Zelle e Venmo são à vista.',
      }, { status: 400 })
    }

    const base = Math.floor((total / n) * 100) / 100
    const linhas: any[] = []
    for (let i = 0; i < n; i++) {
      const d = new Date(`${b.firstDueDate}T12:00:00Z`)
      d.setMonth(d.getMonth() + i)
      linhas.push({
        invoice_id: inv.id,
        seq: i + 1,
        due_date: d.toISOString().slice(0, 10),
        // a última parcela absorve o centavo da divisão
        amount: i === n - 1 ? round2(total - base * (n - 1)) : base,
      })
    }
    const { error: pErr } = await db.from('invoice_installments').insert(linhas)
    if (pErr) return NextResponse.json({ error: `Parcelas: ${pErr.message}` }, { status: 500 })
    parcelas = n
    await db.from('invoices').update({ due_date: linhas[0].due_date }).eq('id', inv.id)
  }

  await db.from('invoice_audit').insert({
    invoice_id: inv.id, action: 'created', performed_by: auth.userId,
    staff_level: perms.nivel, next: { number: inv.number, total },
  }).then(() => null, () => null)

  // ── Criar e enviar num passo ──
  // O documento continua NASCENDO rascunho: o assistente preenche e alguém
  // confere antes de o cliente ver. Mas para quem já pode enviar, obrigar a
  // criar, achar na lista e clicar Enviar são três passos no balcão com fila.
  // Quem não pode enviar não perde o trabalho: o rascunho fica salvo.
  const { envio, aviso } = b.enviarAgora
    ? await enviarJa(db, inv.id, auth.userId, perms)
    : { envio: '', aviso: null }

  const doc = docType === 'estimate' ? 'Orçamento' : 'Fatura'
  const partes = [
    `${doc} ${inv.number} ${envio ? `criado${envio}` : 'criado como rascunho'}`,
    parcelas ? `${parcelas} parcelas geradas` : '',
  ].filter(Boolean)

  return NextResponse.json({
    ok: true, id: inv.id, number: inv.number, enviado: !!envio,
    message: partes.join(' · ') + '.',
    // Rascunho salvo mas sem permissão para enviar: o trabalho não se perde,
    // e a tela diz o que fazer em vez de fingir que deu tudo certo.
    aviso,
  })
}

export async function PATCH(req: NextRequest) {
  const auth = await getAuth()
  if (!auth?.isStaff) return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 })
  const perms = await permissoesFinanceiro(auth.userId)

  // Ler o corpo UMA vez: depois de consumido não dá para clonar
  const corpo = (await req.json()) as any
  const { id, action } = corpo
  if (!id || !action) return NextResponse.json({ error: 'id e action obrigatórios' }, { status: 400 })

  const db = serviceDb()
  const { data: inv } = await db.from('invoices').select('*').eq('id', id).single()
  if (!inv) return NextResponse.json({ error: 'Documento não encontrado' }, { status: 404 })
  // Quem chama não é QUAL cliente: o POST conferia o escopo e o PATCH não.
  // Quem tivesse `enviar` ou `cancelar` por autorização, sem `verEmpresas`,
  // agia pelo id na fatura de uma empresa — e o gerente, no caixa da firma.
  if (!(await canAccessClient(auth, inv.client_id))) {
    return NextResponse.json({ error: 'Sem acesso a este cliente' }, { status: 403 })
  }

  if (action === 'send') {
    // Estava preso a `perms.cancelar`. Dava no mesmo enquanto tudo era por
    // nível; com autorização individual, soltar cancelar soltava o envio
    // junto, e retirar cancelar tirava o envio sem ninguém entender por quê.
    if (!perms.enviar) return NextResponse.json({ error: RECUSA.enviar }, { status: 403 })
    if (inv.status !== 'draft') return NextResponse.json({ error: 'Só rascunho pode ser enviado.' }, { status: 400 })
    await db.from('invoices').update({ status: 'sent', updated_at: new Date().toISOString() }).eq('id', id)

    // O cliente recebe na hora: aviso no portal e e-mail com o caminho para pagar.
    // Em Pagamentos ele escolhe cartão, débito em conta ou Klarna num link só.
    // A linha `sent` da trilha leva o resultado do e-mail: sem ele, a recusa
    // do Resend ficava só na mensagem rápida de quem clicou.
    const aviso = await enviarAoCliente(db, inv, {
      acao: 'sent', origem: 'tela', ator: auth.userId, nivel: perms.nivel,
    })
    return NextResponse.json({
      ok: true, email: aviso.email, motivoEmail: aviso.motivo || null,
      message: `${inv.number} enviado ao cliente${aviso.email ? ' (e-mail e portal)' : aviso.motivo ? ` (portal; e-mail não enviado: ${aviso.motivo})` : ' (portal)'}.`,
    })
  }

  // Reenviar ao cliente: e-mail perdido, caixa de spam, cliente trocou de
  // e-mail, ou a fatura nasceu já enviada (mensalidade vinda do Stripe, que
  // nunca passa por rascunho e por isso nunca teve o botão Enviar).
  // NÃO mexe no status nem em valor: só repete o aviso.
  if (action === 'resend' || action === 'remind') {
    const lembrete = action === 'remind'
    // Reenviar e cobrar sao atos de ENVIAR, nao de cancelar. Estavam
    // pendurados em `cancelar` -- o mesmo acoplamento que ja tinha sido
    // desfeito na criacao e que ficou aqui. Por nivel nada muda (as duas
    // chaves sao de gerente/socio); o que muda e a autorizacao POR PESSOA:
    // soltar `enviar` a quem emite passa a soltar tambem o reenvio, e soltar
    // `cancelar` deixa de soltar o envio junto.
    if (!perms.enviar) {
      return NextResponse.json({ error: `${lembrete ? 'Cobrar' : 'Reenviar'} ao cliente é de quem pode enviar documento.` }, { status: 403 })
    }
    if (inv.status === 'draft') {
      return NextResponse.json({ error: 'Ainda é rascunho — use Enviar.' }, { status: 400 })
    }
    if (inv.status === 'void') {
      return NextResponse.json({ error: 'Fatura cancelada não vai ao cliente.' }, { status: 409 })
    }
    // Orçamento não se cobra: ninguém deve nada por ele. Reenviar, sim.
    if (inv.doc_type === 'estimate' && lembrete) {
      return NextResponse.json({ error: 'Orçamento não se cobra — use Reenviar, ou Virar fatura quando o cliente aprovar.' }, { status: 400 })
    }
    const saldoAberto = Math.round((Number(inv.total) - Number(inv.paid_total || 0)) * 100) / 100
    if (saldoAberto <= 0) {
      return NextResponse.json({
        error: 'Fatura quitada: não há o que cobrar. Para mandar o documento ao cliente, use Imprimir.',
      }, { status: 409 })
    }

    // Débito em conta a caminho: cobrar quem já mandou o dinheiro é o tipo de
    // mensagem que custa cliente. Reenviar o documento continua liberado.
    const transito = achEmTransito(inv)
    if (lembrete && transito) {
      const dias = diasEmTransito(transito.desde)
      return NextResponse.json({
        error: `${inv.number} tem um débito em conta de $${transito.valor.toFixed(2)} a caminho há ${dias} dia(s)`
          + ' — o cliente já pagou e o banco ainda não confirmou. Cobrar agora seria cobrar duas vezes.'
          + ' Use Reenviar se ele só quer o documento.',
      }, { status: 409 })
    }

    // Quantas vezes o cliente já foi avisado desta fatura — a equipe vê o
    // número antes de insistir de novo.
    const { count: jaAvisado } = await db.from('invoice_audit')
      .select('id', { count: 'exact', head: true })
      .eq('invoice_id', id).in('action', ['sent', 'resent', 'reminded'])

    const aviso = await enviarAoCliente(db, inv, {
      acao: lembrete ? 'reminded' : 'resent', tom: lembrete ? 'lembrete' : 'envio',
      origem: 'tela', ator: auth.userId, nivel: perms.nivel,
      next: { avisoNumero: (jaAvisado ?? 0) + 1 },
    })

    return NextResponse.json({
      ok: true, email: aviso.email, motivoEmail: aviso.motivo || null,
      message: `${inv.number}: ${lembrete ? 'lembrete de cobrança enviado' : 'reenviado'} ao cliente`
        + (aviso.email ? ' (e-mail e portal)' : aviso.motivo ? ` (portal; e-mail não enviado: ${aviso.motivo})` : ' (portal)')
        + ` · ${(jaAvisado ?? 0) + 1}º aviso desta fatura`,
    })
  }

  if (action === 'cancel') {
    if (!perms.cancelar) return NextResponse.json({ error: RECUSA.cancelar }, { status: 403 })
    if (Number(inv.paid_total) > 0) {
      return NextResponse.json({ error: 'Já há pagamento registrado. Estorne o pagamento antes de cancelar.' }, { status: 409 })
    }

    // A fatura pode ter parcelamento com débito automático vivo no Stripe.
    // Cancelar só o documento deixava o débito correndo: o cliente seguia
    // sendo cobrado mês a mês por uma fatura anulada, e não havia saída pela
    // tela — receber é recusado em fatura cancelada, e parcelamento em
    // andamento não se cancela. Aqui os dois terminam juntos.
    const plano = await parcelamentoVivo(db, id)
    let notaPlano = ''
    if (plano) {
      if (Number(plano.paid_installments || 0) > 0) {
        return NextResponse.json({
          error: `Este parcelamento já teve ${plano.paid_installments} parcela(s) paga(s). Fatura com dinheiro recebido não se cancela: quite o saldo restante (quitação antecipada) ou estorne os pagamentos antes.`,
        }, { status: 409 })
      }
      const stripe = new Stripe(process.env.STRIPE_SECRET_KEY!, { apiVersion: '2026-06-24.dahlia' as Stripe.LatestApiVersion })
      const r = await encerrarParcelamento(db, stripe, plano, id,
        { motivo: 'fatura_cancelada', performedBy: auth.userId })
      notaPlano = r.nota
    }

    await db.from('invoices').update({
      status: 'void', payment_plan: 'full', updated_at: new Date().toISOString(),
    }).eq('id', id)
    await db.from('invoice_audit').insert({
      invoice_id: id, action: 'canceled', performed_by: auth.userId, staff_level: perms.nivel,
      previous: { status: inv.status },
      next: plano ? { parcelamento_encerrado: plano.id } : null,
    }).then(() => null, () => null)
    return NextResponse.json({ ok: true, message: `${inv.number} cancelado (permanece no histórico)${notaPlano}.` })
  }

  if (action === 'edit') {
    if (!perms.editar) return NextResponse.json({ error: RECUSA.editar }, { status: 403 })
    if (Number(inv.paid_total) > 0) {
      return NextResponse.json({
        error: 'Fatura com pagamento registrado não pode ser editada. Estorne o pagamento ou emita nota de ajuste.',
      }, { status: 409 })
    }
    if (inv.status === 'void') {
      return NextResponse.json({ error: 'Fatura cancelada não pode ser editada.' }, { status: 409 })
    }

    const b2 = corpo
    const motivo = String(b2.reason || '').trim()

    // Gerente confirma com senha e justifica; sócio edita direto
    if (perms.senhaNaEdicao) {
      if (motivo.length < 5) {
        return NextResponse.json({ error: 'Descreva o motivo da alteração (mínimo 5 caracteres).' }, { status: 400 })
      }
      if (!b2.password) return NextResponse.json({ error: 'Confirme com a sua senha.' }, { status: 400 })

      const { data: quem } = await db.auth.admin.getUserById(auth.userId)
      const email = quem?.user?.email
      if (!email) return NextResponse.json({ error: 'Não foi possível identificar seu login.' }, { status: 400 })

      const sbAuth = createClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL!,
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!
      )
      const { error: pwErr } = await sbAuth.auth.signInWithPassword({
        email, password: String(b2.password).trim(),
      })
      if (pwErr) {
        const m = pwErr.message || ''
        if (/rate|too many|429/i.test(m)) {
          return NextResponse.json({ error: 'Muitas tentativas. Aguarde 1 minuto.' }, { status: 429 })
        }
        return NextResponse.json({ error: `Senha não confere para ${email}.` }, { status: 401 })
      }
    }

    const itens2 = Array.isArray(b2.items)
      ? b2.items.filter((i: any) => String(i.description || '').trim()) : []
    if (itens2.length === 0) return NextResponse.json({ error: 'A fatura precisa de ao menos um item.' }, { status: 400 })

    const desconto2 = perms.darDesconto ? round2(b2.discount) : Number(inv.discount)
    const subtotal2 = round2(itens2.reduce((s2: number, i: any) =>
      s2 + (Number(i.qty) || 1) * (Number(i.unitPrice) || 0), 0))
    const total2 = round2(subtotal2 - desconto2)
    if (total2 < 0) return NextResponse.json({ error: 'O desconto é maior que o valor dos itens.' }, { status: 400 })

    const anterior = { total: Number(inv.total), discount: Number(inv.discount), due_date: inv.due_date, notes: inv.notes }

    const { error: upErr } = await db.from('invoices').update({
      due_date: b2.dueDate || null,
      subtotal: subtotal2, discount: desconto2, total: total2,
      expected_method: b2.expectedMethod || null,
      notes: b2.notes ?? inv.notes,
      updated_at: new Date().toISOString(),
    }).eq('id', id)
    if (upErr) return NextResponse.json({ error: upErr.message }, { status: 500 })

    // Itens são reescritos: mais simples e sem risco de sobra
    await db.from('invoice_items').delete().eq('invoice_id', id)
    const idsPedidos2 = itens2.map((i: any) => i.serviceId).filter(Boolean)
    let validos2 = new Set<string>()
    if (idsPedidos2.length) {
      const { data: cat } = await db.from('pricing_items').select('id').in('id', idsPedidos2)
      validos2 = new Set((cat || []).map((c: any) => c.id))
    }
    await db.from('invoice_items').insert(itens2.map((i: any, idx: number) => ({
      invoice_id: id,
      service_id: i.serviceId && validos2.has(i.serviceId) ? i.serviceId : null,
      description: String(i.description).trim(),
      qty: Number(i.qty) || 1,
      unit_price: round2(i.unitPrice),
      amount: round2((Number(i.qty) || 1) * (Number(i.unitPrice) || 0)),
      sort: idx,
    })))

    await db.from('invoice_audit').insert({
      invoice_id: id, action: 'edited', performed_by: auth.userId,
      staff_level: perms.nivel, reason: motivo || null,
      previous: anterior, next: { total: total2, discount: desconto2, due_date: b2.dueDate || null },
    }).then(() => null, () => null)

    return NextResponse.json({ ok: true, message: `${inv.number} atualizada (${total2.toFixed(2)}).` })
  }

  // ── Orçamento aprovado vira FATURA ──
  // Era o que o módulo Quotes fazia pelo atalho errado: o link de pagamento
  // saía da própria cotação, e o dinheiro entrava numa tabela fora do livro
  // (sem `invoice_payments`, sem conta de passagem, sem conciliação com o
  // repasse do Stripe). Aqui o orçamento vira uma fatura de verdade, e a
  // fatura é que se paga, parcela e concilia.
  if (action === 'converter') {
    if (!perms.criar) return NextResponse.json({ error: 'Emitir fatura exige autorização.' }, { status: 403 })
    if (inv.doc_type !== 'estimate') return NextResponse.json({ error: 'Só orçamento vira fatura.' }, { status: 400 })
    if (inv.status === 'void') return NextResponse.json({ error: 'Orçamento cancelado não vira fatura.' }, { status: 409 })

    // Um orçamento, UMA fatura. Duas seriam a mesma cobrança duas vezes.
    const { data: ja, error: errJa } = await db.from('invoices').select('number')
      .eq('converted_from', inv.id).eq('doc_type', 'invoice').neq('status', 'void').limit(1)
    if (errJa) return NextResponse.json({ error: `Não foi possível conferir a conversão: ${errJa.message}` }, { status: 500 })
    if (ja?.length) return NextResponse.json({ error: `Este orçamento já virou a fatura ${ja[0].number}.` }, { status: 409 })

    const { data: linhasOrc, error: errLinhas } = await db.from('invoice_items')
      .select('service_id, description, qty, unit_price, amount, sort').eq('invoice_id', inv.id).order('sort')
    if (errLinhas) return NextResponse.json({ error: `Itens do orçamento: ${errLinhas.message}` }, { status: 500 })
    if (!linhasOrc?.length) return NextResponse.json({ error: 'O orçamento não tem itens.' }, { status: 409 })

    const { data: num, error: numErr } = await db.rpc('next_invoice_number', { p_kind: 'invoice' })
    if (numErr) return NextResponse.json({ error: `Numeração: ${numErr.message}` }, { status: 500 })

    // Parcelamento não se copia: o cronograma nasce na fatura, com as regras
    // dela (Parcelar). Copiar só o rótulo deixaria uma fatura "parcelada" sem
    // parcela nenhuma.
    const parcelado = inv.payment_plan === 'installments'
    // O vencimento que a equipe pôs no orçamento vale para a fatura; se ele
    // já passou (ou não havia), vence hoje, no dia do ESCRITÓRIO — fatura
    // nascendo vencida apareceria como "Cobrar" no primeiro minuto.
    const hojeFirma = dataDaFirma()
    const venc = inv.due_date && String(inv.due_date).slice(0, 10) >= hojeFirma
      ? String(inv.due_date).slice(0, 10) : hojeFirma
    const { data: nova, error: errNova } = await db.from('invoices').insert({
      client_id: inv.client_id, doc_type: 'invoice', number: num, status: 'draft',
      due_date: venc,
      subtotal: inv.subtotal, discount: inv.discount, total: inv.total,
      payment_plan: parcelado ? 'full' : (inv.payment_plan || 'full'),
      expected_method: inv.expected_method, financier: inv.financier, notes: inv.notes,
      converted_from: inv.id, created_by: auth.userId,
    }).select('id, number').single()
    if (errNova) return NextResponse.json({ error: errNova.message }, { status: 500 })

    const { error: errItens } = await db.from('invoice_items').insert(linhasOrc.map((i: any) => ({
      invoice_id: nova.id, service_id: i.service_id, description: i.description,
      qty: i.qty, unit_price: i.unit_price, amount: i.amount, sort: i.sort,
    })))
    if (errItens) {
      // Fatura sem itens não serve para nada: desfaz, como no POST.
      await db.from('invoices').delete().eq('id', nova.id)
      return NextResponse.json({ error: `Itens: ${errItens.message}` }, { status: 500 })
    }

    await db.from('invoice_audit').insert({
      invoice_id: nova.id, action: 'created', performed_by: auth.userId, staff_level: perms.nivel,
      next: { number: nova.number, total: inv.total, doOrcamento: inv.number },
    }).then(() => null, () => null)

    // O orçamento passa a "Aceito" quando o banco conhece esse status (o CHECK
    // nasceu no painel). Se recusar, o vínculo de verdade continua sendo
    // `converted_from` — é por ele que a lista mostra "virou INV-…". O erro é
    // lido de propósito e descartado: recusa de CHECK (23514) é esperada.
    const { error: errAceito } = await db.from('invoices')
      .update({ status: 'accepted', updated_at: new Date().toISOString() }).eq('id', inv.id)
    if (errAceito && errAceito.code !== '23514') console.error('orcamento aceito:', errAceito.message)

    const { envio, aviso } = corpo.enviarAgora
      ? await enviarJa(db, nova.id, auth.userId, perms)
      : { envio: '', aviso: null }

    return NextResponse.json({
      ok: true, id: nova.id, number: nova.number, aviso,
      message: `Orçamento ${inv.number} virou a fatura ${nova.number}`
        + (envio ? `,${envio.replace(/^ e/, '')}` : ' (rascunho)')
        + (parcelado ? ' · era parcelado: use Parcelar na fatura' : '') + '.',
    })
  }

  if (action === 'duplicate') {
    if (!perms.duplicar) return NextResponse.json({ error: RECUSA.duplicar }, { status: 403 })
    const { data: num } = await db.rpc('next_invoice_number', { p_kind: inv.doc_type })
    const { data: novo, error } = await db.from('invoices').insert({
      client_id: inv.client_id, doc_type: inv.doc_type, number: num, status: 'draft',
      due_date: null, subtotal: inv.subtotal, discount: inv.discount, total: inv.total,
      payment_plan: inv.payment_plan, expected_method: inv.expected_method,
      financier: inv.financier, notes: inv.notes, converted_from: inv.id, created_by: auth.userId,
    }).select('id, number').single()
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })

    const { data: itens } = await db.from('invoice_items').select('*').eq('invoice_id', id)
    if (itens && itens.length) {
      await db.from('invoice_items').insert(itens.map((i: any) => ({
        invoice_id: novo.id, service_id: i.service_id, description: i.description,
        qty: i.qty, unit_price: i.unit_price, amount: i.amount, sort: i.sort,
      })))
    }
    return NextResponse.json({ ok: true, message: `Cópia criada: ${novo.number} (rascunho).` })
  }

  return NextResponse.json({ error: 'Ação desconhecida' }, { status: 400 })
}

export async function DELETE(req: NextRequest) {
  const auth = await getAuth()
  if (!auth?.isStaff) return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 })
  const perms = await permissoesFinanceiro(auth.userId)
  if (!perms.apagar) return NextResponse.json({ error: RECUSA.apagar }, { status: 403 })

  const id = req.nextUrl.searchParams.get('id')
  if (!id) return NextResponse.json({ error: 'id obrigatório' }, { status: 400 })

  const db = serviceDb()
  const { data: inv } = await db.from('invoices').select('number, paid_total, client_id').eq('id', id).single()
  if (!inv) return NextResponse.json({ error: 'Documento não encontrado' }, { status: 404 })
  if (!(await canAccessClient(auth, inv.client_id))) {
    return NextResponse.json({ error: 'Sem acesso a este cliente' }, { status: 403 })
  }
  if (Number(inv.paid_total) > 0) {
    return NextResponse.json({ error: 'Documento com pagamento não pode ser apagado — cancele.' }, { status: 409 })
  }

  const { error } = await db.from('invoices').delete().eq('id', id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true, message: `${inv.number} apagado.` })
}

/**
 * "Criar e enviar" num passo, para o POST e para a conversão do orçamento.
 * O documento continua NASCENDO rascunho; quem pode enviar faz os dois
 * passos num clique. Quem não pode recebe o aviso e o rascunho fica salvo.
 */
async function enviarJa(
  db: any, invId: string, userId: string, perms: Awaited<ReturnType<typeof permissoesFinanceiro>>,
): Promise<{ envio: string; aviso: string | null }> {
  if (!perms.enviar) return { envio: '', aviso: RECUSA.enviar }
  const { data: cheia } = await db.from('invoices').select('*').eq('id', invId).single()
  await db.from('invoices')
    .update({ status: 'sent', updated_at: new Date().toISOString() }).eq('id', invId)
  // A trilha `sent` leva o resultado do e-mail (lib/email-da-fatura.ts).
  const r = await enviarAoCliente(db, cheia, { acao: 'sent', origem: 'tela', ator: userId, nivel: perms.nivel })
  return {
    envio: r.email
      ? ' e enviado ao cliente (e-mail e portal)'
      : r.motivo
        ? ` e enviado (portal; e-mail não saiu: ${r.motivo})`
        : ' e enviado ao cliente (portal)',
    aviso: null,
  }
}

