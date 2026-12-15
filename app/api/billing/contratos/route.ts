// /api/billing/contratos — o contrato recorrente num lugar só (payment_plans)
//
// GET                                → contratos + clientes + serviços + podeContrato
//                                         (+ o aceite de cada contrato)
// GET   ?aceite=<id>                 → o texto para o aceite no balcão (html, sha,
//                                         autorização do cartão, rótulos)
// POST  { clientId, kind?, forma, interval, dayOfMonth, startDate, dueDays,
//         itens, desconto, includedTransactions?, overageRate? }   → cria (rascunho)
// PATCH { id, action }
//   'editar'   { itens, desconto, dueDays?, motivo, password } → vale da PRÓXIMA cobrança
//   'ativar'   {}                                  → fatura: ativa e, se a 1ª é hoje, emite já
//   'link'     {}                                  → débito: o link do cadastro no Stripe
//   'enviar_aceite' {}                             → o cliente recebe o LINK pessoal por
//                                                    e-mail e aceita sem login (o portal
//                                                    só sem a migração ou sem e-mail)
//   'aceite_balcao' { aceito, sha, nome, avulso?, shaAvulso? }
//                                                  → o cliente aceita na mesa: QR do Stripe
//   'pausar' | 'retomar'  { motivo? }
//   'encerrar' { motivo, password }                → não volta
//
// ACEITE POR CLIQUE (decisão do sócio, 12/2026): o contrato recorrente não
// passa mais pelo DocuSign. O cliente aceita pelo link pessoal que vai por
// e-mail (sem login — "pelo e-mail, como eu tinha pedido"), pelo portal, ou
// no balcão com a equipe (nome digitado + quem da equipe estava junto), e vai
// direto ao Stripe; no contrato por fatura o aceite ativa. A prova (texto exato,
// sha256, termos, quem, quando, IP) fica em `client_acceptances`
// (lib/aceite-por-clique.ts, lib/aceite-servidor.ts). A equipe também ativa
// sem o aceite (decisão do sócio) — e a lista mostra que não houve aceite.
//
// Decisão do sócio: os PLANOS (ficha do cliente) e os CONTRATOS RECORRENTES
// (Financeiro) eram dois cadastros do mesmo acordo — os planos cobravam e
// eram um valor só; os contratos tinham a regra certa e nunca cobraram. O
// motor que fica é o dos planos (as assinaturas ativas vivem nele, e elas
// continuam cobrando); a regra que fica é a dos contratos
// (lib/contrato-recorrente.ts e lib/contrato-unico.ts).
//
// Mexer em contrato é de SÓCIO OU GERENTE, por nível (decisão do sócio): a
// concessão individual de `receber` não basta — com ela, um assistente
// passava a definir quanto a carteira paga todo mês. Editar e encerrar pedem
// SENHA e MOTIVO (princípio 3), e a trilha (`plan_audit`) é gravada ANTES:
// se ela falhar, a alteração não acontece (princípio 2). Mudar o intervalo ou
// a forma de cobrar não existe: é encerrar e criar outro (decisão do sócio).
//
// O ESCOPO POR TIPO vale em todo verbo: `isStaff` diz QUEM chama, e
// `canAccessClient` diz QUAL cliente. As rotas antigas dos planos
// (/api/plans/pause e /checkout) não conferiam — bastava o id.

import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getAuth, serviceDb, canAccessClient, clientesOcultos } from '@/lib/api-auth'
import { getStaffLevel } from '@/lib/staff-perms'
import { colunaAusente } from '@/lib/caixa-firma'
import { dataDaFirma, instante } from '@/lib/dia-da-firma'
import { FILTRO_ATIVO } from '@/lib/catalogo-precos'
import { criarSessaoDoPlano, stripeClient } from '@/lib/plan-checkout'
import {
  ehIntervalo, diaValido, prazoValido, vencimentoDaCobranca, montarContrato,
  type Intervalo,
} from '@/lib/contrato-recorrente'
import {
  ehFormaDeCobranca, cobrancaAPartirDe, decidirEdicao, valorMensalEquivalente,
  recorrenciaDoStripe, dataComDiaDaSemana,
} from '@/lib/contrato-unico'
import { retratoDoContrato as retrato, trilhaDoContrato as trilha, ativarContratoPorFatura } from '@/lib/contrato-ativacao'
import {
  MIGRACAO_ACEITE, FaltaMigracaoDoAceite, aceitesDosPlanos, aceitesDoCliente, marcasDaTrilha, estadoDoAceite,
  carregarContrato, itensDoContrato, contratoParaAceite, autorizacaoPara, registrarAceite,
  enviarCopiaDoAceite, criarSessaoDoCartao, qrDe,
} from '@/lib/aceite-servidor'
import { decidirAceite, aceiteValido, autorizacaoDoContrato, ipDe, navegadorDe } from '@/lib/aceite-por-clique'
import { VERSAO_CONTRATO, ROTULOS, idiomaDoAceite } from '@/lib/texto-de-aceite'
import { APP_URL, avisarNoPortal, enviarEmail, emailComMarca } from '@/lib/avisos'
import { canalDoPedido, urlDoLink, emailDoLink, VALIDADE_DO_LINK_DIAS } from '@/lib/aceite-por-link'
import { linkDisponivel, criarLinkDoAceite, linksAbertos } from '@/lib/aceite-link-servidor'
import { fmtUS } from '@/lib/format'
import { escaparHtml } from '@/lib/relatorio-barra'

export const dynamic = 'force-dynamic'

const MIGRACAO = 'Falta rodar sql/contrato-unico-v1.sql e sql/contrato-unico-funcao-v1.sql no Supabase.'
// O semanal e o quinzenal precisam do CHECK novo (sql/contrato-semanal-v1.sql).
// Entre a publicação e a migração, o banco recusa o intervalo: a recusa crua
// ("violates check constraint") não diz o que fazer, esta diz.
const MIGRACAO_SEMANAL = 'Falta rodar sql/contrato-semanal-v1.sql no Supabase: o banco ainda não aceita cobrança semanal ou quinzenal.'
const intervaloRecusadoPeloBanco = (e: any) =>
  String(e?.code || '') === '23514' && /billing_interval/.test(String(e?.message || ''))
// Uma linha só, de propósito: concatenada com `+`, a string perde o tipo literal
// e o supabase-js não consegue mais ler as colunas do `select` (ParserError).
const COLUNAS = 'id, client_id, kind, status, description, monthly_amount, discount, due_days, billing_interval, collection_method, due_day, start_date, end_date, next_charge_date, stripe_subscription_id, stripe_schedule_id, stripe_session_id, included_transactions, overage_rate, migrated_from, created_by, created_at'
const KINDS = ['bookkeeping', 'monthly']
const VIVOS = ['draft', 'awaiting_setup', 'awaiting_entry', 'active', 'paused', 'payment_failed']

const podeMexerEmContrato = (nivel: string) => nivel === 'owner' || nivel === 'manager'
const round2 = (n: number) => Math.round((Number(n) || 0) * 100) / 100

/** Situação para a tela, em uma palavra que a equipe entende. */
function situacao(status: string): string {
  switch (status) {
    case 'draft': return 'rascunho'
    case 'awaiting_setup': case 'awaiting_entry': return 'aguardando o cliente'
    case 'active': return 'ativo'
    case 'paused': return 'pausado'
    case 'payment_failed': return 'débito falhou'
    case 'completed': return 'concluído'
    case 'cancelled': return 'encerrado'
    default: return status
  }
}

/** As linhas de vários contratos — uma consulta, e o erro viaja. */
async function itensDosPlanos(db: any, ids: string[]) {
  const porPlano = new Map<string, any[]>()
  if (!ids.length) return { porPlano, erro: null as string | null }
  for (let k = 0; k < ids.length; k += 100) {
    const { data, error } = await db.from('payment_plan_items')
      .select('id, plan_id, service_id, description, quantity, unit_price, sort_order')
      .in('plan_id', ids.slice(k, k + 100)).order('sort_order').order('created_at')
    // Consulta que falha não vira "contrato sem itens": salvar dali apagaria o acordo.
    if (error) return { porPlano, erro: /payment_plan_items/.test(error.message) && /exist|find/i.test(error.message) ? MIGRACAO : `Itens dos contratos: ${error.message}` }
    for (const i of data || []) {
      const lista = porPlano.get(i.plan_id)
      if (lista) lista.push(i); else porPlano.set(i.plan_id, [i])
    }
  }
  return { porPlano, erro: null }
}

/** Trocar as linhas é UMA operação, no banco, que recalcula o valor (salvar_itens_do_plano). */
async function gravarItens(db: any, planId: string, montado: { itens: any[]; desconto: number }, servicos: (string | null)[] = []) {
  const { data, error } = await db.rpc('salvar_itens_do_plano', {
    p_plan_id: planId,
    p_itens: montado.itens.map((i, ord) => ({
      service_id: servicos[ord] || null, description: i.description, quantity: i.quantity, unit_price: i.unit_price, ord,
    })),
    p_discount: montado.desconto,
  })
  if (error) {
    const m = error.message || ''
    if (/desconto_maior_que_itens/.test(m)) return 'O desconto é maior ou igual à soma dos itens.'
    if (/salvar_itens_do_plano/.test(m) && /does not exist|not find/i.test(m)) return MIGRACAO
    return `Não foi possível gravar os itens: ${m}`
  }
  if (data && data.ok === false) {
    return data.erro === 'sem_itens' ? 'O contrato precisa de pelo menos um item.'
      : data.erro === 'nao_e_contrato' ? 'Parcelamento não se edita aqui.'
      : `Não foi possível gravar os itens: ${data.erro}`
  }
  return null
}

/** Senha da PRÓPRIA pessoa: o padrão da casa para ação sensível. */
async function conferirSenha(db: any, userId: string, senha: unknown) {
  const { data: quem } = await db.auth.admin.getUserById(userId)
  const email = quem?.user?.email
  if (!email) return 'Não foi possível identificar seu login.'
  const sbAuth = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!)
  const { error } = await sbAuth.auth.signInWithPassword({ email, password: String(senha || '').trim() })
  if (!error) return null
  if (/rate|too many|429/i.test(error.message || '')) return 'Muitas tentativas. Aguarde 1 minuto.'
  return `Senha não confere para ${email}.`
}

export async function GET(req: NextRequest) {
  const auth = await getAuth()
  if (!auth?.isStaff) return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 })
  const nivel = await getStaffLevel(auth.userId)

  const db = serviceDb()
  const paraAceite = req.nextUrl.searchParams.get('aceite')
  if (paraAceite) return textoParaOBalcao(db, auth, nivel, paraAceite)

  const [{ data: planos, error }, { data: clients, error: errClientes }, { data: servicos, error: errServicos }, escopo] =
    await Promise.all([
      db.from('payment_plans').select(`${COLUNAS}, clients(business_name, name, user_id, email)`)
        .in('kind', KINDS).order('created_at', { ascending: false }),
      db.from('clients').select('id, business_name, name, type').eq('active', true).order('name'),
      db.from('pricing_items').select('id, label, amount, kind').or(FILTRO_ATIVO).order('sort').order('label'),
      clientesOcultos(auth),
    ])
  if (error) {
    return NextResponse.json({ error: colunaAusente(error) ? MIGRACAO : error.message }, { status: colunaAusente(error) ? 409 : 500 })
  }
  if (errClientes) return NextResponse.json({ error: `Clientes: ${errClientes.message}` }, { status: 500 })
  if (errServicos) return NextResponse.json({ error: `Catálogo de serviços: ${errServicos.message}` }, { status: 500 })
  if (escopo.erro) return NextResponse.json({ error: escopo.erro }, { status: 500 })

  const hoje = dataDaFirma()
  // O contrato de uma empresa que o escopo esconde não aparece aqui.
  const visiveis = (planos || []).filter((p: any) => !escopo.ocultos.has(p.client_id))
  const { porPlano, erro: errItens } = await itensDosPlanos(db, visiveis.map((p: any) => p.id))
  if (errItens) return NextResponse.json({ error: errItens }, { status: errItens === MIGRACAO ? 409 : 500 })

  // O aceite de cada contrato. Antes da migração do aceite, a lista segue sem
  // ele e diz por quê — nunca "sem aceite", que mandaria aceitar de novo.
  let aceiteIndisponivel: string | null = null
  let aceites = new Map<string, any[]>()
  let marcas = { pedidoEm: new Map<string, string>(), assinadoNoDocusign: new Set<string>() }
  try {
    const ids = visiveis.map((p: any) => p.id)
    ;[aceites, marcas] = await Promise.all([aceitesDosPlanos(db, ids), marcasDaTrilha(db, ids)])
  } catch (e) {
    if (e instanceof FaltaMigracaoDoAceite) aceiteIndisponivel = MIGRACAO_ACEITE
    else return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
  // O link aberto de cada contrato (até quando vale). `null` = a migração do
  // link não rodou: a lista diz isso, e o botão segue pelo portal.
  let links: Map<string, { expiraEm: string; email: string; clientId: string }> | null = null
  if (!aceiteIndisponivel) {
    try { links = await linksAbertos(db) } catch (e) { return NextResponse.json({ error: (e as Error).message }, { status: 500 }) }
  }
  const agora = Date.now()

  return NextResponse.json({
    aceiteIndisponivel,
    // Sem a migração do link, "Enviar p/ aceite" vai pelo portal (e exige login).
    linkIndisponivel: !aceiteIndisponivel && links === null,
    // Os ids do Stripe ficam no servidor: a tela recebe a resposta pronta
    // (temAssinatura), como na aba de Parcelamentos.
    contratos: visiveis.map(({ stripe_subscription_id, stripe_schedule_id, stripe_session_id, ...p }: any) => ({
      ...p,
      temAssinatura: !!(stripe_subscription_id || stripe_schedule_id),
      linkPendente: !!stripe_session_id,
      cliente: p.clients?.business_name || p.clients?.name || '—',
      itens: porPlano.get(p.id) || [],
      situacao: situacao(p.status),
      mensalEquivalente: valorMensalEquivalente(p.monthly_amount, p.billing_interval),
      // Por fatura: emite no dia e vence N dias depois (em DIAS, não em dia do mês).
      vencimento: p.collection_method === 'fatura' && p.next_charge_date
        ? vencimentoDaCobranca(String(p.next_charge_date).slice(0, 10), p.due_days) : null,
      // A data passou com o contrato ATIVO por fatura: a rotina diária não
      // rodou (ou recusou). Sinal honesto, sem adivinhar.
      atrasado: p.collection_method === 'fatura' && p.status === 'active'
        && !!p.next_charge_date && String(p.next_charge_date).slice(0, 10) < hoje,
      // O cliente tem login no portal (e um e-mail que serve: é por ele que vai
      // o link do aceite). Sem e-mail e sem login, só o balcão.
      temPortal: !!p.clients?.user_id,
      temEmail: !!emailDoLink(p.clients?.email),
      aceite: aceiteIndisponivel ? null : (() => {
        const e = estadoDoAceite(p, porPlano.get(p.id) || [], aceites.get(p.id) || [], marcas)
        return {
          valido: !!e.aceite, legado: e.legado, velho: e.velho, pedidoEm: e.pedidoEm,
          em: e.aceite?.criado_em || null, origem: e.aceite?.origem || null,
          nome: e.aceite?.nome_digitado || null,
          // O link aberto: até quando vale, e se já venceu (vencido, o cliente
          // abre e lê "peça um novo" — a equipe precisa ver isso aqui). Link de
          // outro cliente não abre o contrato (linkDoAceite): não conta.
          link: (() => {
            const l = links?.get(p.id)
            if (!l || l.clientId !== p.client_id) return null
            return { expiraEm: l.expiraEm, vencido: !(instante(l.expiraEm) > agora) }
          })(),
        }
      })(),
    })),
    // O tipo vai junto: o contrato de empresa pede o cargo de quem assina.
    clients: (clients || []).filter((c: any) => !escopo.ocultos.has(c.id))
      .map((c: any) => ({ id: c.id, nome: c.business_name || c.name, tipo: c.type })),
    services: (servicos || []).map((x: any) => ({ id: x.id, nome: x.label, preco: Number(x.amount) || 0, kind: x.kind })),
    hoje,
    // A tela não decide: recebe pronto, da MESMA função que trava as escritas.
    podeContrato: podeMexerEmContrato(nivel),
  })
}

/**
 * O texto para o aceite no balcão: o MESMO html que o portal mostra, o
 * sha256 dele, a autorização do cartão e os rótulos das caixas, no idioma do
 * cliente (é ele quem lê e marca). A equipe mostra a tela a ele.
 */
async function textoParaOBalcao(db: any, auth: any, nivel: string, planId: string) {
  if (!podeMexerEmContrato(nivel)) return NextResponse.json({ error: 'Aceite no balcão é de gerente ou sócio.' }, { status: 403 })
  let plano: any
  try { plano = await carregarContrato(db, planId) } catch (e) { return NextResponse.json({ error: (e as Error).message }, { status: 500 }) }
  if (!plano || !KINDS.includes(plano.kind)) return NextResponse.json({ error: 'Contrato não encontrado.' }, { status: 404 })
  if (!(await canAccessClient(auth, plano.client_id))) return NextResponse.json({ error: 'Sem acesso a este cliente' }, { status: 403 })
  const fatura = plano.collection_method === 'fatura'
  if (!(fatura ? plano.status === 'draft' : ['draft', 'awaiting_setup'].includes(plano.status))) {
    return NextResponse.json({ error: `Contrato ${situacao(plano.status)}: só se aceita o que ainda não começou a cobrar.` }, { status: 409 })
  }
  try {
    const itens = await itensDoContrato(db, plano.id)
    const c = contratoParaAceite(plano, itens)
    // Antes da migração não há onde gravar o aceite: recusa já, não na hora de aceitar.
    const jaAceito = aceiteValido(await aceitesDoCliente(db, plano.client_id), plano.id, c.termos)
    const aut = autorizacaoPara(plano.clients)
    const lang = idiomaDoAceite(plano.clients?.language)
    return NextResponse.json({
      html: c.html, sha: c.sha,
      autorizacao: { texto: aut.texto, sha: aut.sha },
      rotulos: ROTULOS[lang],
      forma: plano.collection_method,
      cliente: plano.clients?.business_name || plano.clients?.name || '—',
      jaAceito: jaAceito ? { em: jaAceito.criado_em, origem: jaAceito.origem } : null,
    })
  } catch (e) {
    if (e instanceof FaltaMigracaoDoAceite) return NextResponse.json({ error: MIGRACAO_ACEITE }, { status: 409 })
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  const auth = await getAuth()
  if (!auth?.isStaff) return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 })
  if (!podeMexerEmContrato(await getStaffLevel(auth.userId))) {
    return NextResponse.json({ error: 'Criar contrato é de gerente ou sócio.' }, { status: 403 })
  }

  const b = await req.json().catch(() => ({} as any))
  if (!b.clientId) return NextResponse.json({ error: 'Escolha o cliente.' }, { status: 400 })
  if (!(await canAccessClient(auth, b.clientId))) return NextResponse.json({ error: 'Sem acesso a este cliente' }, { status: 403 })

  const kind = b.kind === 'bookkeeping' ? 'bookkeeping' : 'monthly'
  if (!ehFormaDeCobranca(b.forma)) return NextResponse.json({ error: 'Escolha como cobrar: débito automático ou fatura.' }, { status: 400 })
  // Intervalo que o servidor não conhece é RECUSADO, não vira mensal: virar
  // mensal calado criaria um acordo diferente do que a pessoa escolheu.
  if (b.interval !== undefined && !ehIntervalo(b.interval)) {
    return NextResponse.json({ error: 'Intervalo de cobrança desconhecido.' }, { status: 400 })
  }
  const intervalo: Intervalo = ehIntervalo(b.interval) ? b.interval : 'monthly'
  // A franquia do bookkeeping é MENSAL (lib/excedente-transacoes.ts): num
  // trimestral, o excedente não teria com o que comparar.
  if (kind === 'bookkeeping' && intervalo !== 'monthly') {
    return NextResponse.json({ error: 'Bookkeeping é mensal: a franquia de transações é por mês.' }, { status: 400 })
  }
  let incluidas: number | null = null
  if (kind === 'bookkeeping') {
    incluidas = Number(b.includedTransactions)
    if (!incluidas || incluidas < 1 || incluidas > 100000) {
      return NextResponse.json({ error: 'Informe quantas transações por mês estão incluídas no contrato.' }, { status: 400 })
    }
  }

  const montado = montarContrato({ itens: b.itens, desconto: b.desconto })
  if ('erro' in montado) return NextResponse.json({ error: montado.erro }, { status: 400 })
  const servicos = (Array.isArray(b.itens) ? b.itens : [])
    .filter((l: any) => String(l?.description ?? '').trim())
    .map((l: any) => (l?.serviceId ? String(l.serviceId) : null))

  const dia = diaValido(b.dayOfMonth)
  const inicio = String(b.startDate || '').slice(0, 10) || dataDaFirma()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(inicio)) return NextResponse.json({ error: 'Data de início inválida.' }, { status: 400 })
  const excedente = kind === 'bookkeeping' ? Number(b.overageRate ?? 1.25) : null
  if (excedente !== null && !(Number.isFinite(excedente) && excedente >= 0 && excedente <= 1000)) {
    return NextResponse.json({ error: 'Valor do excedente por transação inválido.' }, { status: 400 })
  }
  const db = serviceDb()

  // O mesmo acordo duas vezes é a mesma cobrança duas vezes.
  const { data: iguais, error: errIguais } = await db.from('payment_plans')
    .select('id, description').eq('client_id', b.clientId).in('kind', KINDS).in('status', VIVOS)
  if (errIguais) return NextResponse.json({ error: errIguais.message }, { status: 500 })
  const jaTem = (iguais || []).find((x: any) => String(x.description || '').trim().toLowerCase() === montado.resumo.trim().toLowerCase())
  if (jaTem) {
    return NextResponse.json({ error: `Este cliente já tem um contrato de "${montado.resumo}". Encerre o existente ou mude os itens.` }, { status: 409 })
  }

  const { data: criado, error } = await db.from('payment_plans').insert({
    client_id: b.clientId, kind, status: 'draft',
    description: montado.resumo, monthly_amount: montado.total, discount: montado.desconto,
    due_days: b.forma === 'fatura' ? prazoValido(b.dueDays) : 0,
    billing_interval: intervalo, collection_method: b.forma,
    due_day: dia, start_date: inicio,
    included_transactions: incluidas,
    overage_rate: excedente,
    created_by: auth.userId,
  }).select('id').maybeSingle()
  if (error && intervaloRecusadoPeloBanco(error)) return NextResponse.json({ error: MIGRACAO_SEMANAL }, { status: 409 })
  if (error) return NextResponse.json({ error: colunaAusente(error) ? MIGRACAO : error.message }, { status: colunaAusente(error) ? 409 : 400 })
  if (!criado?.id) return NextResponse.json({ error: 'O contrato não foi criado.' }, { status: 500 })

  const erroItens = await gravarItens(db, criado.id, montado, servicos)
  if (erroItens) {
    // Contrato sem linha é um acordo vazio: desfaz em vez de deixar pela metade.
    await db.from('payment_plans').delete().eq('id', criado.id)
    return NextResponse.json({ error: erroItens }, { status: erroItens === MIGRACAO ? 409 : 500 })
  }
  await db.from('plan_audit').insert({
    plan_id: criado.id, action: 'created', performed_by: auth.userId,
    snapshot: { itens: montado.itens, desconto: montado.desconto, total: montado.total, forma: b.forma, intervalo, dia, inicio },
  }).then(() => null, () => null)

  const primeira = cobrancaAPartirDe(dia, inicio, intervalo, dataDaFirma())
  return NextResponse.json({
    ok: true, id: criado.id,
    message: b.forma === 'fatura'
      ? `Contrato criado em rascunho. Envie para aceite (o aceite ativa) ou ative: a primeira fatura sairia em ${dataComDiaDaSemana(primeira)}.`
      : 'Contrato criado em rascunho. Envie para aceite (o cliente recebe um link por e-mail, aceita sem senha e cadastra o débito) ou faça o aceite no balcão.',
  })
}

export async function PATCH(req: NextRequest) {
  const auth = await getAuth()
  if (!auth?.isStaff) return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 })
  if (!podeMexerEmContrato(await getStaffLevel(auth.userId))) {
    return NextResponse.json({ error: 'Alterar contrato é de gerente ou sócio.' }, { status: 403 })
  }

  const b = await req.json().catch(() => ({} as any))
  if (!b.id) return NextResponse.json({ error: 'id obrigatório' }, { status: 400 })
  const acao = String(b.action || '')
  if (!['editar', 'ativar', 'link', 'enviar_aceite', 'aceite_balcao', 'pausar', 'retomar', 'encerrar'].includes(acao)) {
    return NextResponse.json({ error: 'Ação desconhecida.' }, { status: 400 })
  }

  const db = serviceDb()
  const { data: plano, error: errPlano } = await db.from('payment_plans')
    .select(`${COLUNAS}, clients(name, email, language, user_id)`).eq('id', b.id).maybeSingle()
  if (errPlano) return NextResponse.json({ error: colunaAusente(errPlano) ? MIGRACAO : `Não foi possível ler o contrato: ${errPlano.message}` }, { status: 500 })
  if (!plano || !KINDS.includes(plano.kind)) return NextResponse.json({ error: 'Contrato não encontrado.' }, { status: 404 })
  if (!(await canAccessClient(auth, plano.client_id))) return NextResponse.json({ error: 'Sem acesso a este cliente' }, { status: 403 })
  if (['cancelled', 'completed'].includes(plano.status)) {
    return NextResponse.json({ error: 'Contrato encerrado não volta — crie um novo.' }, { status: 409 })
  }

  const hoje = dataDaFirma()
  const { porPlano, erro: errItens } = await itensDosPlanos(db, [plano.id])
  if (errItens) return NextResponse.json({ error: errItens }, { status: 500 })
  const itensAntes = porPlano.get(plano.id) || []
  const motivo = String(b.motivo || '').trim()

  // ── Débito: o link do cadastro no Stripe ──
  if (acao === 'link') {
    if (plano.collection_method !== 'debito') return NextResponse.json({ error: 'Contrato por fatura não tem cadastro de débito.' }, { status: 400 })
    if (!['draft', 'awaiting_setup'].includes(plano.status)) {
      return NextResponse.json({ error: `Contrato ${situacao(plano.status)} não gera link novo.` }, { status: 409 })
    }
    // A equipe pode gerar o link sem o aceite (decisão do sócio: a equipe
    // também ativa) — mas não calada: a mensagem diz, e a lista mostra.
    let semAceite = false
    let aceiteAvulsoId: string | null = null
    try {
      const aceites = await aceitesDoCliente(db, plano.client_id)
      const est = estadoDoAceite(plano, itensAntes, aceites.filter(a => a.plan_id === plano.id), await marcasDaTrilha(db, [plano.id]))
      semAceite = !est.aceite && !est.legado
      // A autorização de avulsos dada no aceite segue para o cadastro: o
      // cartão que o cliente cadastrar é o autorizado.
      aceiteAvulsoId = autorizacaoDoContrato(aceites, plano.id)?.id || null
    } catch (e) {
      if (!(e instanceof FaltaMigracaoDoAceite)) return NextResponse.json({ error: (e as Error).message }, { status: 500 })
    }
    try {
      const { url } = await criarSessaoDoPlano(db, stripeClient(), plano, { origem: 'equipe', performedBy: auth.userId, aceiteAvulsoId })
      return NextResponse.json({
        ok: true, url,
        message: 'Link do débito gerado — vale 24 horas. Copie e envie ao cliente.'
          + (semAceite ? ' Atenção: o cliente ainda NÃO aceitou o contrato — prefira "Enviar p/ aceite" ou o aceite no balcão.' : ''),
      })
    } catch (e) {
      return NextResponse.json({ error: `Stripe: ${(e as Error).message}` }, { status: 500 })
    }
  }

  // ── Enviar para aceite: o link pessoal por e-mail (o portal só na falta dele) ──
  if (acao === 'enviar_aceite') return enviarParaAceite(db, auth, plano, itensAntes)

  // ── Aceite no balcão: o cliente na mesa, a equipe junto ──
  if (acao === 'aceite_balcao') return aceiteNoBalcao(req, db, auth, plano, b, hoje)

  // ── Fatura: ativar (a rotina diária passa a emitir) ──
  if (acao === 'ativar') {
    const r = await ativarContratoPorFatura(db, plano, itensAntes, { hoje, performedBy: auth.userId, origem: 'equipe', motivo: motivo || null })
    if (r.ok === false) return NextResponse.json({ error: r.status === 409 ? `Contrato ${situacao(plano.status)}: ${r.erro}` : r.erro }, { status: r.status })
    return NextResponse.json({ ok: true, message: mensagemDaAtivacao(r) })
  }

  // ── Pausar / retomar ──
  if (acao === 'pausar' || acao === 'retomar') {
    const pausar = acao === 'pausar'
    if (pausar && !['active', 'payment_failed'].includes(plano.status)) {
      return NextResponse.json({ error: `Contrato ${situacao(plano.status)} não se pausa.` }, { status: 409 })
    }
    if (!pausar && plano.status !== 'paused') return NextResponse.json({ error: 'O contrato não está pausado.' }, { status: 409 })
    const upd: Record<string, unknown> = { status: pausar ? 'paused' : 'active', updated_at: new Date().toISOString() }
    // Retomar refaz a régua a partir de HOJE: o período parado não se cobra.
    if (!pausar && plano.collection_method === 'fatura') {
      upd.next_charge_date = cobrancaAPartirDe(plano.due_day, plano.start_date || hoje, plano.billing_interval, hoje)
    }
    const errT = await trilha(db, plano, pausar ? 'paused' : 'resumed', auth.userId,
      motivo || (pausar ? 'pausado pela tela' : 'retomado pela tela'), { antes: retrato(plano, itensAntes), depois: upd })
    if (errT) return NextResponse.json({ error: errT }, { status: 500 })
    if (plano.collection_method === 'debito') {
      if (!plano.stripe_subscription_id) return NextResponse.json({ error: 'O débito ainda não foi cadastrado no Stripe.' }, { status: 409 })
      try {
        // 'void': o que o Stripe gerar durante a pausa é anulado — nada é cobrado
        await stripeClient().subscriptions.update(plano.stripe_subscription_id, {
          pause_collection: pausar ? { behavior: 'void' } : (null as any),
        })
      } catch (e) {
        return NextResponse.json({ error: `Stripe: ${(e as Error).message}` }, { status: 500 })
      }
    }
    const { error } = await db.from('payment_plans').update(upd).eq('id', plano.id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true, message: pausar ? 'Contrato pausado — não cobra até retomar.' : `Contrato retomado${upd.next_charge_date ? `: próxima cobrança em ${upd.next_charge_date}` : ''}.` })
  }

  // ── Editar e encerrar: senha e motivo ──
  if (motivo.length < 5) {
    return NextResponse.json({
      error: acao === 'encerrar'
        ? 'Descreva por que o contrato está sendo encerrado (mínimo 5 caracteres). Fica na trilha.'
        : 'Descreva o que está mudando e por quê (mínimo 5 caracteres). Fica na trilha.',
    }, { status: 400 })
  }
  if (!b.password) return NextResponse.json({ error: 'Confirme com a sua senha.' }, { status: 400 })

  if (acao === 'encerrar') {
    const erroSenha = await conferirSenha(db, auth.userId, b.password)
    if (erroSenha) return NextResponse.json({ error: erroSenha }, { status: /Muitas/.test(erroSenha) ? 429 : 401 })
    const errT = await trilha(db, plano, 'cancelled', auth.userId, motivo, { antes: retrato(plano, itensAntes), fim: hoje })
    if (errT) return NextResponse.json({ error: errT }, { status: 500 })
    if (plano.collection_method === 'debito') {
      const stripe = stripeClient()
      try {
        // Encerrar aqui e o Stripe seguir debitando é o pior dos mundos — a
        // rota antiga engolia este erro. Já cancelada no Stripe, segue.
        // Sem crédito proporcional: o padrão do cancelamento de agendamento
        // credita a parte não usada do período no saldo do cliente no Stripe,
        // que abate sozinho a próxima cobrança dele (lib/parcelamento.ts).
        // Devolver parte do mês, se for o caso, é um ato da equipe, com rastro.
        if (plano.stripe_schedule_id) await stripe.subscriptionSchedules.cancel(plano.stripe_schedule_id, { invoice_now: false, prorate: false })
        else if (plano.stripe_subscription_id) await stripe.subscriptions.cancel(plano.stripe_subscription_id)
      } catch (e) {
        const m = (e as Error).message || ''
        if (!/canceled|cancelled|No such/i.test(m)) {
          return NextResponse.json({ error: `O Stripe não cancelou a assinatura — o contrato continua ativo. ${m}` }, { status: 500 })
        }
      }
      // O link de cadastro que ficou com o cliente deixa de valer.
      if (plano.stripe_session_id && plano.status === 'awaiting_setup') {
        await stripe.checkout.sessions.expire(plano.stripe_session_id).catch(() => null)
      }
    }
    const { error } = await db.from('payment_plans').update({
      status: 'cancelled', end_date: hoje, cancel_reason: motivo, updated_at: new Date().toISOString(),
    }).eq('id', plano.id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ ok: true, message: `Contrato encerrado em ${hoje}.` })
  }

  // ── Editar: itens, desconto e prazo, valendo da PRÓXIMA cobrança ──
  const pode = decidirEdicao(plano)
  if (pode.ok === false) return NextResponse.json({ error: pode.erro }, { status: pode.status })
  if (b.interval !== undefined || b.forma !== undefined || b.dayOfMonth !== undefined) {
    return NextResponse.json({ error: 'Intervalo, dia e forma de cobrar não mudam: encerre e crie outro contrato.' }, { status: 400 })
  }
  const montado = montarContrato({ itens: b.itens, desconto: b.desconto ?? plano.discount })
  if ('erro' in montado) return NextResponse.json({ error: montado.erro }, { status: 400 })
  const servicos = (Array.isArray(b.itens) ? b.itens : [])
    .filter((l: any) => String(l?.description ?? '').trim())
    .map((l: any) => (l?.serviceId || l?.service_id ? String(l.serviceId || l.service_id) : null))

  const mudouLinhas = JSON.stringify(itensAntes.map((i: any) => [String(i.description), Number(i.quantity), Number(i.unit_price)]))
    !== JSON.stringify(montado.itens.map(i => [i.description, i.quantity, i.unit_price]))
  const mudouDesconto = Math.round(Number(plano.discount || 0) * 100) !== Math.round(montado.desconto * 100)
  const prazo = b.dueDays !== undefined && plano.collection_method === 'fatura' ? prazoValido(b.dueDays) : Number(plano.due_days || 0)
  const mudouPrazo = prazo !== Number(plano.due_days || 0)
  if (!mudouLinhas && !mudouDesconto && !mudouPrazo) {
    return NextResponse.json({ error: 'Nada mudou — os valores enviados são os que já estão gravados.' }, { status: 400 })
  }
  const erroSenha = await conferirSenha(db, auth.userId, b.password)
  if (erroSenha) return NextResponse.json({ error: erroSenha }, { status: /Muitas/.test(erroSenha) ? 429 : 401 })

  const valorAntes = round2(plano.monthly_amount)
  const mudaValor = Math.round(montado.total * 100) !== Math.round(valorAntes * 100)
  const errT = await trilha(db, plano, 'edited', auth.userId, motivo, {
    antes: retrato(plano, itensAntes),
    depois: { itens: montado.itens.map(i => ({ d: i.description, q: i.quantity, p: i.unit_price })), desconto: montado.desconto, valor: montado.total, prazo },
  })
  if (errT) return NextResponse.json({ error: errT }, { status: 500 })

  // Débito ATIVO: o preço da assinatura muda no Stripe ANTES de gravar as
  // linhas — se o Stripe recusar, nada muda aqui. Sem proporcional: vale da
  // próxima cobrança (decisão do sócio). Se gravar falhar depois, o Stripe
  // volta ao valor antigo.
  const stripe = pode.mudaStripe && mudaValor ? stripeClient() : null
  let precoAntigo: { item: string; produto: string } | null = null
  if (stripe) {
    try {
      const sub = await stripe.subscriptions.retrieve(plano.stripe_subscription_id)
      const item = sub.items.data[0]
      const produto = typeof item?.price?.product === 'string' ? item.price.product : (item?.price?.product as any)?.id
      if (!item || !produto) return NextResponse.json({ error: 'A assinatura no Stripe não tem o item do preço — confira no painel do Stripe.' }, { status: 409 })
      await stripe.subscriptions.update(sub.id, {
        items: [{ id: item.id, price_data: { currency: 'usd', product: produto, unit_amount: Math.round(montado.total * 100), recurring: recorrenciaDoStripe(plano.billing_interval) } }],
        proration_behavior: 'none',
      })
      precoAntigo = { item: item.id, produto }
    } catch (e) {
      return NextResponse.json({ error: `O Stripe não aceitou o valor novo — nada mudou. ${(e as Error).message}` }, { status: 500 })
    }
  }

  const erroGravar = mudouLinhas || mudouDesconto ? await gravarItens(db, plano.id, montado, servicos) : null
  if (erroGravar) {
    if (stripe && precoAntigo) {
      await stripe.subscriptions.update(plano.stripe_subscription_id, {
        items: [{ id: precoAntigo.item, price_data: { currency: 'usd', product: precoAntigo.produto, unit_amount: Math.round(valorAntes * 100), recurring: recorrenciaDoStripe(plano.billing_interval) } }],
        proration_behavior: 'none',
      }).catch(() => null)
    }
    return NextResponse.json({ error: erroGravar }, { status: 400 })
  }

  const upd: Record<string, unknown> = { updated_at: new Date().toISOString() }
  if (mudouPrazo) upd.due_days = prazo
  // O cliente com o link do cadastro na mão autorizaria o valor VELHO: o
  // link deixa de valer, e a equipe gera outro.
  if (pode.refazLink) {
    upd.status = 'draft'
    upd.stripe_session_id = null
    if (plano.stripe_session_id) await stripeClient().checkout.sessions.expire(plano.stripe_session_id).catch(() => null)
  }
  const { error } = await db.from('payment_plans').update(upd).eq('id', plano.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 400 })

  const quando = plano.next_charge_date ? ` a partir da próxima cobrança (${String(plano.next_charge_date).slice(0, 10)})` : ''
  return NextResponse.json({
    ok: true, total: montado.total,
    message: `Contrato atualizado${mudaValor ? `: ${valorAntes.toFixed(2)} → ${montado.total.toFixed(2)}` : ''}${quando}.`
      + (pode.refazLink ? ' O link de cadastro anterior deixou de valer — gere outro.' : '')
      + (stripe ? ' O preço da assinatura no Stripe mudou, sem cobrança proporcional.' : ''),
  })
}

/** O que a ativação fez, dito à equipe: a fatura de hoje saiu ou quando sai a primeira. */
function mensagemDaAtivacao(r: { proxima: string; vencimento: string; emitida: { numero: string; email: boolean } | null; avisoEmissao: string | null }): string {
  if (r.emitida) {
    return `Contrato ativo: a fatura de hoje (${r.emitida.numero}) já saiu, com vencimento ${dataComDiaDaSemana(r.vencimento)}`
      + (r.emitida.email ? ', e foi por e-mail ao cliente.' : ' — o e-mail NÃO saiu (veja o selo na lista de faturas).')
  }
  return `Contrato ativo: a primeira fatura sai em ${dataComDiaDaSemana(r.proxima)}, com vencimento ${dataComDiaDaSemana(r.vencimento)}.`
    + (r.avisoEmissao ? ` ${r.avisoEmissao}` : '')
}

const TEXTO_DO_PEDIDO = {
  pt: {
    assunto: 'Seu contrato está pronto para aceite — Peace on Tax',
    corpoLink: 'Seu contrato com a Peace on Tax está pronto. Clique no botão abaixo para ler e aceitar — é um clique, sem senha.',
    validade: `Este link é pessoal: não o encaminhe. Ele vale por ${VALIDADE_DO_LINK_DIAS} dias.`,
    corpo: 'Seu contrato com a Peace on Tax está pronto. Leia e aceite em Pagamentos, no portal do cliente — é um clique.',
    portal: '📄 Seu contrato está pronto para aceite. Leia e aceite em Pagamentos.',
    botao: 'Ler e aceitar o contrato',
  },
  es: {
    assunto: 'Su contrato está listo para aceptar — Peace on Tax',
    corpoLink: 'Su contrato con Peace on Tax está listo. Haga clic en el botón de abajo para leerlo y aceptarlo — es un clic, sin contraseña.',
    validade: `Este enlace es personal: no lo reenvíe. Vale por ${VALIDADE_DO_LINK_DIAS} días.`,
    corpo: 'Su contrato con Peace on Tax está listo. Léalo y acéptelo en Pagos, en el portal del cliente — es un clic.',
    portal: '📄 Su contrato está listo para aceptar. Léalo y acéptelo en Pagos.',
    botao: 'Leer y aceptar el contrato',
  },
  en: {
    assunto: 'Your agreement is ready for acceptance — Peace on Tax',
    corpoLink: 'Your agreement with Peace on Tax is ready. Click the button below to read and accept it — one click, no password.',
    validade: `This link is personal: please do not forward it. It is valid for ${VALIDADE_DO_LINK_DIAS} days.`,
    corpo: 'Your agreement with Peace on Tax is ready. Read and accept it under Payments in the client portal — it takes one click.',
    portal: '📄 Your agreement is ready for acceptance. Read and accept it under Payments.',
    botao: 'Read and accept the agreement',
  },
}

/**
 * Enviar para aceite: o cliente recebe por e-mail o LINK pessoal do aceite
 * (lib/aceite-por-link.ts) — abre, lê, aceita e vai ao Stripe, sem login. O
 * contrato também aparece em Pagamentos para quem tem portal. Por onde vai
 * é `canalDoPedido`: o link é o caminho; o portal só sobra sem a migração do
 * link ou sem e-mail que sirva, e cada caso diz por quê. No débito, o
 * rascunho passa a "aguardando o cliente"; no contrato por fatura ele segue
 * rascunho e a trilha (`acceptance_requested`) é o que o libera ao cliente —
 * rascunho que a equipe não enviou nunca aparece.
 */
async function enviarParaAceite(db: any, auth: any, plano: any, itens: any[]) {
  const fatura = plano.collection_method === 'fatura'
  if (!(fatura ? plano.status === 'draft' : ['draft', 'awaiting_setup'].includes(plano.status))) {
    return NextResponse.json({ error: `Contrato ${situacao(plano.status)}: só se envia para aceite o que ainda não começou a cobrar.` }, { status: 409 })
  }
  let est, disponivel: boolean
  try {
    est = estadoDoAceite(plano, itens, (await aceitesDoCliente(db, plano.client_id)).filter(a => a.plan_id === plano.id), await marcasDaTrilha(db, [plano.id]))
    disponivel = await linkDisponivel(db)
  } catch (e) {
    if (e instanceof FaltaMigracaoDoAceite) return NextResponse.json({ error: MIGRACAO_ACEITE }, { status: 409 })
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
  // Assinado no DocuSign (o fluxo antigo, e sem edição depois) também vale:
  // o portal não mostraria nada para aceitar, e o aviso mandaria o cliente
  // procurar o que não existe.
  if (est.aceite || est.legado) {
    return NextResponse.json({
      error: `O cliente já ${est.legado ? 'assinou este contrato no DocuSign' : 'aceitou este contrato'}${fatura ? ' — falta ativar.' : ' — falta ele cadastrar o débito (Link do débito).'}`,
    }, { status: 409 })
  }
  // Por onde vai. Decidido ANTES de mexer em qualquer coisa: a recusa (sem a
  // migração e sem login, ou sem e-mail e sem login) não deixa trilha nem
  // muda a situação do contrato.
  const cliente = plano.clients || {}
  const canal = canalDoPedido({ linkDisponivel: disponivel, email: cliente.email, temLogin: !!cliente.user_id })
  if (canal.canal === 'nenhum') return NextResponse.json({ error: canal.motivo }, { status: 409 })

  const errT = await trilha(db, plano, 'acceptance_requested', auth.userId, null, { antes: retrato(plano, itens), aceiteVelho: est.velho, canal: canal.canal })
  if (errT) return NextResponse.json({ error: errT }, { status: 500 })
  if (!fatura && plano.status === 'draft') {
    const { error } = await db.from('payment_plans').update({ status: 'awaiting_setup', updated_at: new Date().toISOString() })
      .eq('id', plano.id).eq('status', 'draft')
    if (error) return NextResponse.json({ error: `O contrato não foi liberado ao cliente: ${error.message}` }, { status: 500 })
  }

  // O link: encerra o anterior e grava a impressão digital do novo. Sem ele
  // gravado, o e-mail levaria uma chave que não abre nada — não sai.
  let link: { token: string; id: string; expiraEm: string } | null = null
  if (canal.canal === 'link') {
    try {
      link = await criarLinkDoAceite(db, { plano, email: canal.email, por: auth.userId })
    } catch (e) {
      return NextResponse.json({ error: `O link do aceite não foi criado: ${(e as Error).message}` }, { status: 500 })
    }
  }

  // O aviso, no idioma do cliente: portal e e-mail. O resultado vai para a
  // trilha e para a resposta — e-mail que não sai diz por quê.
  const lang = idiomaDoAceite(cliente.language)
  const T = TEXTO_DO_PEDIDO[lang]
  const nome = cliente.name ? escaparHtml(cliente.name) : null
  const portal = await avisarNoPortal(db, plano.client_id, T.portal)
  const email = link
    ? await enviarEmail(canal.canal === 'link' ? canal.email : '', T.assunto, emailComMarca({
        lang, nome,
        corpoHtml: `<p>${escaparHtml(T.corpoLink)}</p><p style="font-size:13px;color:#6a7a9a">${escaparHtml(T.validade)}</p>`,
        botao: { texto: T.botao, url: urlDoLink(APP_URL, link.token) },
      }))
    : await enviarEmail(cliente.email || '', T.assunto, emailComMarca({
        lang, nome, corpoHtml: `<p>${escaparHtml(T.corpo)}</p>`, botao: { texto: T.botao, url: `${APP_URL}/portal/payments` },
      }))
  await db.from('plan_audit').insert({
    plan_id: plano.id, action: 'acceptance_notified', performed_by: auth.userId,
    snapshot: {
      email: email.ok, motivo: email.ok ? null : email.motivo, portal: portal.ok, portalMotivo: portal.ok ? null : portal.motivo,
      canal: canal.canal, ...(link ? { linkId: link.id, expiraEm: link.expiraEm } : {}),
    },
  }).then(() => null, () => null)

  if (link) {
    const ate = fmtUS(dataDaFirma(new Date(link.expiraEm)))
    return NextResponse.json({
      ok: true,
      message: email.ok
        ? `Enviado para aceite: o cliente recebeu por e-mail um link pessoal (vale até ${ate}) — abre, lê e aceita sem senha.`
          + (cliente.user_id ? ' O contrato também aparece em Pagamentos, no portal.' : '')
        : `O link foi criado, mas o e-mail NÃO saiu: ${email.motivo}. Sem o e-mail o cliente não tem o link — corrija e clique em Reenviar (o link novo substitui este).`,
    })
  }
  return NextResponse.json({
    ok: true,
    message: 'Enviado para aceite pelo portal: o cliente vê o contrato em Pagamentos'
      + (email.ok ? ', e recebeu o aviso por e-mail.' : `. O e-mail NÃO saiu: ${email.motivo}.`)
      + (portal.ok ? '' : ` O aviso no portal também falhou: ${portal.motivo}.`)
      + (canal.canal === 'portal' && canal.aviso ? ` ${canal.aviso}` : ''),
  })
}

/**
 * O aceite no balcão: o cliente lê na tela da equipe, marca, digita o nome
 * e o aceite fica com quem da equipe estava junto. Débito → o QR do cadastro
 * no Stripe, para o cliente pagar pelo próprio telefone (como a cobrança do
 * balcão). Fatura → o contrato ativa (e emite já, se a primeira é hoje) e,
 * se ele autorizou os avulsos, o QR do cadastro do cartão.
 */
async function aceiteNoBalcao(req: NextRequest, db: any, auth: any, planoLido: any, b: any, hoje: string) {
  let plano: any, itens: any[], aceites: any[]
  try {
    // O MESMO texto que o balcão mostrou: lido pela mesma função (lib/aceite-servidor.ts).
    plano = await carregarContrato(db, planoLido.id)
    itens = await itensDoContrato(db, planoLido.id)
    aceites = await aceitesDoCliente(db, planoLido.client_id)
  } catch (e) {
    if (e instanceof FaltaMigracaoDoAceite) return NextResponse.json({ error: MIGRACAO_ACEITE }, { status: 409 })
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
  if (!plano) return NextResponse.json({ error: 'Contrato não encontrado.' }, { status: 404 })
  const c = contratoParaAceite(plano, itens)
  const aut = b.avulso === true ? autorizacaoPara(plano.clients) : null
  const valido = aceiteValido(aceites, plano.id, c.termos)
  const d = decidirAceite({
    plano, situacao: 'nada', origem: 'balcao',
    marcouContrato: b.aceito, shaVisto: b.sha, shaAtual: c.sha,
    marcouAvulso: b.avulso, shaAvulsoVisto: b.shaAvulso, shaAvulsoAtual: aut?.sha || null,
    nomeDigitado: b.nome,
  })
  if (d.ok === false) return NextResponse.json({ error: d.motivo }, { status: d.status })

  const nome = String(b.nome).trim()
  const ip = ipDe(n => req.headers.get(n))
  const navegador = navegadorDe(n => req.headers.get(n))
  let aceiteId: string | null = valido?.id || null
  let quando = new Date().toISOString()
  let avulsoId: string | null = null
  try {
    // Já aceito com estes termos (pelo portal, por exemplo): não grava outro.
    if (!valido) {
      const r = await registrarAceite(db, {
        clientId: plano.client_id, planId: plano.id, documento: 'contrato', versao: VERSAO_CONTRATO,
        texto: c.html, origem: 'balcao', staffId: auth.userId, nomeDigitado: nome, ip, navegador, termos: c.termos,
      })
      aceiteId = r.id
      quando = r.criadoEm
    }
    if (aut) {
      const r = await registrarAceite(db, {
        clientId: plano.client_id, planId: plano.id, documento: 'cobranca_avulsa', versao: aut.versao,
        texto: aut.texto, origem: 'balcao', staffId: auth.userId, nomeDigitado: nome, ip, navegador,
      })
      avulsoId = r.id
      quando = r.criadoEm
    }
  } catch (e) {
    if (e instanceof FaltaMigracaoDoAceite) return NextResponse.json({ error: MIGRACAO_ACEITE }, { status: 409 })
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }

  const copia = !valido || aut
    ? await enviarCopiaDoAceite({
        cliente: plano.clients || {}, quando, origem: 'balcao', nome, ip,
        contrato: valido ? null : { html: c.html, sha: c.sha },
        autorizacao: aut ? { texto: aut.texto, sha: aut.sha } : null,
      })
    : null
  await db.from('plan_audit').insert({
    plan_id: plano.id, action: 'contract_accepted', performed_by: auth.userId,
    snapshot: { aceiteId, avulsoId, origem: 'balcao', nome, jaAceito: !!valido, copia },
  }).then(() => null, () => null)
  const sobreACopia = !copia ? '' : copia.ok ? ' A cópia do aceite foi por e-mail.' : ` A cópia do aceite NÃO foi por e-mail: ${copia.motivo}.`

  if (d.depois === 'stripe') {
    try {
      const { url } = await criarSessaoDoPlano(db, stripeClient(), plano, { origem: 'equipe', performedBy: auth.userId, aceiteAvulsoId: avulsoId })
      return NextResponse.json({
        ok: true, url, qr: await qrDe(url),
        message: 'Aceite registrado. O cliente aponta o telefone para o QR e cadastra o pagamento (o link vale 24 horas).' + sobreACopia,
      })
    } catch (e) {
      return NextResponse.json({ error: `Aceite registrado, mas o Stripe não abriu o cadastro: ${(e as Error).message}. Gere o link do débito de novo.` }, { status: 500 })
    }
  }

  const r = await ativarContratoPorFatura(db, plano, itens, { hoje, performedBy: auth.userId, origem: 'aceite_balcao', aceiteId })
  if (r.ok === false) return NextResponse.json({ error: `Aceite registrado, mas o contrato não foi ativado: ${r.erro}` }, { status: r.status })
  if (!avulsoId) return NextResponse.json({ ok: true, message: `Aceite registrado. ${mensagemDaAtivacao(r)}${sobreACopia}` })
  try {
    const s = await criarSessaoDoCartao(db, stripeClient(), {
      cliente: plano.clients, aceiteId: avulsoId, origem: 'balcao', voltarPara: '/portal/payments',
    })
    return NextResponse.json({
      ok: true, url: s.url, qr: await qrDe(s.url),
      message: `Aceite registrado. ${mensagemDaAtivacao(r)} Agora o cliente cadastra o cartão pelo QR.${sobreACopia}`,
    })
  } catch (e) {
    return NextResponse.json({
      ok: true,
      message: `Aceite registrado. ${mensagemDaAtivacao(r)} O cadastro do cartão NÃO abriu (${(e as Error).message}): o cliente pode cadastrar pelo portal, ou tente no Receber.${sobreACopia}`,
    })
  }
}
