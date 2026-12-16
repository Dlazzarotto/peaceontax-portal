// lib/alertas-servidor.ts — a leitura ÚNICA dos alertas de cobrança
//
// A central de bookkeeping (/api/bookkeeping/overview, a tela que se usa) e a
// rota de alertas (/api/bookkeeping/alerts) liam `plan_alerts` cada uma do seu
// jeito: `.limit(20)` dos mais novos e nada mais. Só a rota de alertas tirava
// os clientes que a pessoa não pode abrir — a central mostrava o nome das
// empresas (o alerta leva o nome do cliente) a quem atende o balcão. Agora as
// duas leem por `alertasDaEquipe`, que:
//   1. lê TODOS os alertas em aberto (em páginas: o PostgREST corta em mil, e
//      o `.limit(20)` deixava o mais antigo que ainda vale atrás de vinte que
//      já não valiam);
//   2. lê o estado de que a regra precisa (planos, parcelas, faturas, débitos
//      em conta a caminho) e
//      decide pelo módulo puro (lib/alertas-de-cobranca.ts) o que ainda vale;
//   3. GRAVA a resolução do que não vale mais — com o motivo e a hora —, para
//      a tabela não acumular para sempre; é idempotente e só toca em linha
//      ainda aberta (`resolved = false`), então duas leituras ao mesmo tempo
//      não brigam e não desfazem uma resolução à mão;
//   4. tira os clientes que a pessoa não pode abrir (`clientesOcultos`).
//
// SEM A MIGRAÇÃO (sql/alertas-de-cobranca-v1.sql) a coluna da cobrança e as da
// resolução não existem. A regra continua valendo na LEITURA (o aviso que não
// vale mais não aparece), mas nada se grava — resolver sem guardar quando e
// por quê seria apagar sem rastro (princípio 2) — e o botão "Resolvido" fica
// desligado. Estado que não se lê não decide nada: a lista mostra tudo o que
// está em aberto e diz por quê.

import { colunaAusente } from '@/lib/caixa-firma'
import { todasAsLinhas } from '@/lib/paginar'
import {
  decidirAlertas, diaDoAlerta, podeResolverAlertas, estadoVazio,
  type AlertaLido, type EstadoDasCobrancas,
} from '@/lib/alertas-de-cobranca'
import { instante } from '@/lib/dia-da-firma'

export const MIGRACAO_DOS_ALERTAS = 'sql/alertas-de-cobranca-v1.sql'

const COLUNAS = 'id, plan_id, client_id, type, message, created_at'

/** A coluna que só existe depois da migração: é ela que diz se a migração rodou. */
function faltaACobranca(e: any): boolean {
  const col = colunaAusente(e)
  return col === 'stripe_invoice' || col === '?'
}

function emLotes<T>(xs: T[], n: number): T[][] {
  const lotes: T[][] = []
  for (let i = 0; i < xs.length; i += n) lotes.push(xs.slice(i, i + n))
  return lotes
}

/** Todos os alertas em aberto. Leitura que falha é erro, não lista vazia. */
async function lerAbertos(db: any): Promise<{ data: AlertaLido[]; erro: string | null; comMigracao: boolean }> {
  const com = await todasAsLinhas<AlertaLido>(() =>
    db.from('plan_alerts').select(`${COLUNAS}, stripe_invoice`).eq('resolved', false))
  if (!com.error) return { data: com.data, erro: null, comMigracao: true }
  if (!faltaACobranca(com.error)) return { data: [], erro: com.error.message, comMigracao: true }
  const sem = await todasAsLinhas<AlertaLido>(() =>
    db.from('plan_alerts').select(COLUNAS).eq('resolved', false))
  return { data: sem.data, erro: sem.error ? sem.error.message : null, comMigracao: false }
}

/** O estado que a regra pergunta. Qualquer leitura que falha devolve o erro — e a regra não decide nada. */
async function lerEstado(db: any, alertas: AlertaLido[]): Promise<{ estado: EstadoDasCobrancas; erro: string | null }> {
  const e = estadoVazio()

  const planos = Array.from(new Set(alertas.map(a => a.plan_id).filter(Boolean).map(String)))
  for (const lote of emLotes(planos, 100)) {
    const { data, error } = await db.from('payment_plans').select('id, kind, status, invoice_id').in('id', lote)
    if (error) return { estado: e, erro: `planos: ${error.message}` }
    for (const p of data || []) {
      e.planos.set(String(p.id), { kind: p.kind ?? null, status: p.status ?? null, invoice_id: p.invoice_id ?? null })
    }
  }

  const debitos = alertas.filter(a => a.type === 'payment_failed')
  const cobrancas = Array.from(new Set(debitos.map(a => a.stripe_invoice).filter(Boolean).map(String)))
  for (const lote of emLotes(cobrancas, 100)) {
    const { data: parcelas, error: errParcelas } = await db.from('invoice_installments')
      .select('stripe_invoice, status').in('stripe_invoice', lote)
    if (errParcelas) return { estado: e, erro: `parcelas: ${errParcelas.message}` }
    const { data: faturas, error: errFaturas } = await db.from('invoices')
      .select('stripe_invoice, status').in('stripe_invoice', lote)
    if (errFaturas) return { estado: e, erro: `faturas: ${errFaturas.message}` }
    for (const p of parcelas || []) if (p.stripe_invoice) e.parcelaDaCobranca.set(String(p.stripe_invoice), String(p.status))
    for (const f of faturas || []) if (f.stripe_invoice) e.faturaDaCobranca.set(String(f.stripe_invoice), String(f.status))
  }

  // Aviso antigo de parcelamento: alguma parcela da fatura está em falha? Lotes
  // de 25 faturas: até 36 parcelas cada, abaixo das mil linhas do PostgREST.
  const faturasDeParcelamento = Array.from(new Set(debitos
    .map(a => (a.plan_id ? e.planos.get(String(a.plan_id)) : undefined))
    .filter(p => !!p && p.kind === 'installment' && !!p.invoice_id)
    .map(p => String(p!.invoice_id))))
  for (const lote of emLotes(faturasDeParcelamento, 25)) {
    const { data, error } = await db.from('invoice_installments')
      .select('invoice_id').in('invoice_id', lote).eq('status', 'failed')
    if (error) return { estado: e, erro: `parcelas em falha: ${error.message}` }
    for (const p of data || []) e.faturasComFalha.add(String(p.invoice_id))
  }

  // Débito em conta parado: o cliente ainda tem algum a caminho? Em páginas —
  // quantos há por cliente não é limite que o banco garanta.
  const clientesAch = Array.from(new Set(alertas
    .filter(a => a.type === 'ach_parado' && a.client_id).map(a => String(a.client_id))))
  for (const lote of emLotes(clientesAch, 100)) {
    const { data, error } = await todasAsLinhas<{ client_id: string }>(() => db.from('invoices')
      .select('client_id').in('client_id', lote).not('ach_desde', 'is', null))
    if (error) return { estado: e, erro: `débitos em conta: ${error.message}` }
    for (const f of data) if (f.client_id) e.clientesComAchNoCaminho.add(String(f.client_id))
  }
  return { estado: e, erro: null }
}

/**
 * Grava a resolução automática, em lotes por motivo. Só toca em linha ainda
 * aberta: a resolução à mão que chegou antes não é reescrita.
 */
async function gravarResolucoes(db: any, resolver: { id: AlertaLido['id']; motivo: string }[], agora: Date): Promise<string | null> {
  const porMotivo = new Map<string, AlertaLido['id'][]>()
  for (const r of resolver) {
    const lista = porMotivo.get(r.motivo)
    if (lista) lista.push(r.id); else porMotivo.set(r.motivo, [r.id])
  }
  for (const [motivo, ids] of Array.from(porMotivo.entries())) {
    for (const lote of emLotes(ids, 100)) {
      const { error } = await db.from('plan_alerts')
        .update({ resolved: true, resolved_at: agora.toISOString(), resolved_by: null, resolution: `automático: ${motivo}` })
        .in('id', lote).eq('resolved', false)
      if (error) return error.message
    }
  }
  return null
}

export interface AlertaDaTela {
  id: AlertaLido['id']
  type: string
  message: string
  created_at: string
  /** O dia do aviso no escritório, 'YYYY-MM-DD'. */
  dia: string
  client_id: string | null
}

export interface AlertasDaEquipe {
  alertas: AlertaDaTela[]
  /** A mesma função que trava a rota: a tela não decide. */
  podeResolver: boolean
  /** O que a pessoa precisa saber sobre a lista (migração, conferência que falhou). */
  aviso: string | null
  /** A leitura dos alertas falhou: a rota responde 500, nunca uma lista vazia. */
  erro: string | null
}

export async function alertasDaEquipe(
  db: any,
  opts: { ocultos: Set<string>; perms: { receber?: boolean } | null; agora?: Date },
): Promise<AlertasDaEquipe> {
  const agora = opts.agora || new Date()
  const pode = podeResolverAlertas(opts.perms)
  const lidos = await lerAbertos(db)
  if (lidos.erro) return { alertas: [], podeResolver: false, aviso: null, erro: lidos.erro }

  const avisos: string[] = []
  let valem = lidos.data
  const { estado, erro: errEstado } = await lerEstado(db, lidos.data)
  if (errEstado) {
    avisos.push(`Não deu para conferir se os alertas ainda valem (${errEstado}): a lista mostra todos os que estão em aberto.`)
  } else {
    const d = decidirAlertas(lidos.data, estado, agora)
    valem = d.abertos
    if (d.resolver.length && lidos.comMigracao) {
      const errGravar = await gravarResolucoes(db, d.resolver, agora)
      if (errGravar) avisos.push(`Os alertas que já não valem saíram da lista, mas não deu para gravar isso (${errGravar}).`)
    }
  }
  // O aviso da migração é para quem resolve (gerente e sócio), não para o balcão.
  if (!lidos.comMigracao && pode) {
    avisos.push(`Falta rodar ${MIGRACAO_DOS_ALERTAS}: até lá o alerta que já não vale sai da lista, mas isso não fica gravado, e o botão "Resolvido" fica desligado.`)
  }

  const alertas = valem
    .filter(a => !a.client_id || !opts.ocultos.has(String(a.client_id)))
    .sort((x, y) => {
      const a = instante(x.created_at), b = instante(y.created_at)
      return a === b ? 0 : (b > a ? 1 : -1)
    })
    .map(a => ({
      id: a.id, type: a.type, message: a.message, created_at: a.created_at,
      dia: diaDoAlerta(a.created_at), client_id: a.client_id ?? null,
    }))
  return { alertas, podeResolver: pode && lidos.comMigracao, aviso: avisos.join(' ') || null, erro: null }
}

/**
 * Grava um alerta com a cobrança do Stripe de que ele fala. Antes da migração
 * a coluna não existe e o PostgREST recusaria a linha INTEIRA (PGRST204): o
 * aviso do débito que falhou sumiria em silêncio. Sem a coluna, grava sem ela
 * — o aviso entra e a regra o lê pelo plano.
 */
export async function gravarAlertaDeCobranca(db: any, linha: {
  plan_id: string | null; client_id: string | null; type: string; message: string; stripe_invoice: string | null
}): Promise<string | null> {
  const { error } = await db.from('plan_alerts').insert(linha)
  if (!error) return null
  if (!faltaACobranca(error)) return error.message
  const { stripe_invoice: _semColuna, ...semCobranca } = linha
  const { error: errSem } = await db.from('plan_alerts').insert(semCobranca)
  return errSem ? errSem.message : null
}

/** Formato do id do alerta: uuid ou número (a tabela nasceu no painel). */
export function idDeAlertaValido(id: unknown): id is string | number {
  if (typeof id === 'number') return Number.isInteger(id) && id > 0
  if (typeof id !== 'string') return false
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) || /^[1-9]\d{0,18}$/.test(id)
}
