// lib/email-da-fatura-rotina.ts — a rotina diária do e-mail das faturas.
//
// Decisão do sócio (12/2026): a fatura vai ao cliente por e-mail SEMPRE. O
// e-mail sai na hora do envio (a tela, a rotina dos contratos, o webhook da
// mensalidade) e cada tentativa fica na trilha da fatura
// (lib/email-da-fatura.ts). Esta rotina pega o que FALHOU e:
//   • tenta de novo, um por dia, até o limite (`LIMITE_DE_TENTATIVAS`), com
//     o MESMO texto da tentativa que falhou;
//   • avisa a equipe (plan_alerts, o quadro do painel) quando o conserto é
//     de gente: cadastro sem e-mail ou inválido, ou tentativas esgotadas —
//     uma vez por falha, nunca todo dia;
//   • quando nenhum e-mail sai para NINGUÉM (sem chave no Vercel, o Resend
//     recusando a conta), para de tentar na hora e avisa UMA vez por dia,
//     não fatura por fatura: o conserto é um só, e essas falhas não gastam
//     as tentativas da fatura — depois do conserto, ela sai sozinha.
//
// Quem chama: /api/cron/billing-reminders (14:00 UTC), com `enviar` =
// `enviarAoCliente` de lib/aviso-da-fatura.ts. O envio vem por parâmetro —
// como em lib/emissao-contratos.ts — para o teste rodar com banco falso, sem
// carregar o e-mail. Imports relativos pelo mesmo motivo.
//
// Leitura que falha LANÇA: "não achei falha nenhuma" porque a consulta caiu
// seria a mesma mentira da lista vazia, e a rota registra o erro.

import {
  ACOES_DO_EMAIL, ACAO_ALERTA, JANELA_DIAS, LIMITE_DE_TENTATIVAS,
  situacaoDoEmail, decidirNovaTentativa, donoDaFalha, impedimentoAgora,
  type LinhaDaTrilha, type SituacaoDoEmail, type TomDoEmail,
} from './email-da-fatura.ts'
import { dataDaFirma } from './dia-da-firma.ts'
import { achEmTransito } from './ach-transito.ts'

/** O envio de verdade (`enviarAoCliente`), recebido por parâmetro. */
export type EnviarFatura = (db: any, inv: any, o: {
  acao: string; tom?: TomDoEmail; extras?: { debitoEm?: string | null; referencia?: string | null }
  origem: string; soEmail?: boolean; next?: Record<string, unknown>
}) => Promise<{ email: boolean; motivo?: string; trilha?: boolean }>

export interface ResultadoDaRotina {
  /** Faturas com falha de e-mail na janela. */
  candidatas: number
  tentadas: { numero: string; ok: boolean; motivo: string | null }[]
  alertadas: { numero: string; motivo: string }[]
  /** Nada sai para ninguém: o motivo, e se o aviso à equipe foi gravado. */
  parouPor: string | null
  avisoGeral: 'gravado' | 'ja_havia' | 'falhou' | null
  /** Ficaram para amanhã: o prazo da rodada acabou. */
  adiadas: number
  /** Simulação: o que seria feito com cada uma. */
  decisoes?: { numero: string; acao: string; motivo?: string }[]
}

/** Tipo do alerta da fatura sem e-mail, e o do e-mail fora do ar. */
export const ALERTA_DA_FATURA = 'email_nao_saiu'
export const ALERTA_GERAL = 'email_fora_do_ar'

const BLOCO = 100            // ids por `.in()` — a lista vai na URL
const PAGINA = 1000          // o teto do PostgREST
/** Entre um envio e outro: o Resend limita a 2 por segundo no plano padrão. */
export const INTERVALO_MS = 600

/**
 * Lê todas as linhas de uma consulta da trilha. `invoice_audit` nasceu no
 * painel e não se sabe se tem `id`: a ordem é (created_at, invoice_id) e a
 * contagem diz quando acabou. Contagem que não fecha LANÇA.
 */
async function lerTudo(monta: () => any, oQue: string): Promise<any[]> {
  const linhas: any[] = []
  for (let de = 0; ; de += PAGINA) {
    const { data, error, count } = await monta()
      .order('created_at', { ascending: true }).order('invoice_id', { ascending: true })
      .range(de, de + PAGINA - 1)
    if (error) throw new Error(`${oQue}: ${error.message}`)
    linhas.push(...(data || []))
    if (!data || data.length < PAGINA) {
      if (typeof count === 'number' && linhas.length < count) {
        throw new Error(`${oQue}: vieram ${linhas.length} de ${count} linhas`)
      }
      return linhas
    }
  }
}

function emBlocos<T>(xs: T[], n = BLOCO): T[][] {
  const out: T[][] = []
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n))
  return out
}

/** O que a equipe lê no alerta da fatura — e o que fazer. */
export function textoDoAlerta(numero: string, cliente: string, motivo: string): string {
  const fazer = donoDaFalha(motivo) === 'cadastro'
    ? 'Corrija o e-mail na ficha do cliente e use Reenviar na fatura.'
    : 'Confira o endereço na ficha do cliente e use Reenviar; se a recusa continuar, o texto do Resend acima diz por quê.'
  return `📧 A fatura ${numero} de ${cliente} não chegou ao cliente por e-mail: ${motivo}. ${fazer}`
}

/** O alerta único de quando nenhum e-mail sai. */
export function textoDoAlertaGeral(motivo: string): string {
  return `📧 O e-mail das faturas não está saindo para NENHUM cliente: ${motivo}. `
    + 'O conserto é um só, do sócio: a chave (RESEND_API_KEY no Vercel) ou o domínio no Resend — '
    + 'o diagnóstico em /api/avisos/diag?teste=<seu e-mail> mostra a resposta do Resend. '
    + `Depois do conserto, as faturas que ficaram sem e-mail saem sozinhas na rotina seguinte (até ${JANELA_DIAS} dias).`
}

export async function tentarDeNovoOsEmails(db: any, opts: {
  enviar: EnviarFatura
  temChave: boolean
  agora?: Date
  dry?: boolean
  /** Quanto a rodada pode durar. */
  prazoMs?: number
  esperar?: (ms: number) => Promise<void>
}): Promise<ResultadoDaRotina> {
  const agora = opts.agora ?? new Date()
  const inicio = Date.now()
  const prazo = opts.prazoMs ?? 30_000
  const esperar = opts.esperar ?? ((ms: number) => new Promise<void>(r => setTimeout(r, ms)))
  const hoje = dataDaFirma(agora)
  const desde = new Date(agora.getTime() - JANELA_DIAS * 86_400_000).toISOString()
  const r: ResultadoDaRotina = {
    candidatas: 0, tentadas: [], alertadas: [], parouPor: null, avisoGeral: null, adiadas: 0,
    ...(opts.dry ? { decisoes: [] } : {}),
  }

  // 1. As faturas com e-mail que falhou na janela. Só o id: a situação é
  //    decidida pela trilha INTEIRA (um e-mail que saiu depois apaga a falha).
  const falhas = await lerTudo(() => db.from('invoice_audit')
    .select('invoice_id, created_at', { count: 'exact' })
    .in('action', ACOES_DO_EMAIL as unknown as string[])
    .eq('next->>email', 'false')
    .gte('created_at', desde), 'falhas de e-mail na trilha')
  const ids = [...new Set(falhas.map(f => f.invoice_id).filter(Boolean))] as string[]
  r.candidatas = ids.length
  if (!ids.length) return r

  // 2. As faturas, a trilha do e-mail de cada uma e o e-mail do cadastro HOJE.
  const faturas: any[] = []
  const trilha = new Map<string, LinhaDaTrilha[]>()
  for (const bloco of emBlocos(ids)) {
    const { data, error } = await db.from('invoices')
      .select('id, number, status, client_id, plan_id, total, paid_total, due_date, doc_type, payment_plan, ach_desde')
      .in('id', bloco)
    if (error) throw new Error(`faturas: ${error.message}`)
    faturas.push(...(data || []))
    const linhas = await lerTudo(() => db.from('invoice_audit')
      .select('invoice_id, action, created_at, next', { count: 'exact' })
      .in('invoice_id', bloco)
      .in('action', [...ACOES_DO_EMAIL, ACAO_ALERTA]), 'trilha do e-mail')
    for (const l of linhas) {
      if (!trilha.has(l.invoice_id)) trilha.set(l.invoice_id, [])
      trilha.get(l.invoice_id)!.push(l)
    }
  }
  const clientes = new Map<string, { email: string | null; name: string | null }>()
  for (const bloco of emBlocos([...new Set(faturas.map(f => f.client_id).filter(Boolean))] as string[])) {
    const { data, error } = await db.from('clients').select('id, email, name, business_name').in('id', bloco)
    if (error) throw new Error(`clientes: ${error.message}`)
    for (const c of data || []) clientes.set(c.id, { email: c.email ?? null, name: c.business_name || c.name || null })
  }

  // 3. A decisão de cada uma — a regra é a do módulo puro.
  type Caso = { inv: any; s: SituacaoDoEmail | null; d: ReturnType<typeof decidirNovaTentativa> }
  const casos: Caso[] = faturas.map(inv => {
    const s = situacaoDoEmail(trilha.get(inv.id) || [])
    const d = decidirNovaTentativa({
      status: String(inv.status || ''), situacao: s, agora: agora.toISOString(), hoje,
      impedeAgora: impedimentoAgora(opts.temChave, clientes.get(inv.client_id)?.email),
      achEmTransito: !!achEmTransito(inv),
    })
    return { inv, s, d }
  }).sort((a, b) => String(a.s?.em ?? '').localeCompare(String(b.s?.em ?? '')))   // a falha mais antiga primeiro

  if (opts.dry) {
    r.decisoes = casos.map(c => ({ numero: c.inv.number, acao: c.d.acao, ...('motivo' in c.d ? { motivo: c.d.motivo } : {}) }))
    return r
  }

  const servidor = casos.find(c => c.d.acao === 'servidor')
  if (servidor && servidor.d.acao === 'servidor') r.parouPor = servidor.d.motivo

  // 4. Alertas: o conserto é de gente. O alerta primeiro, a marca na trilha
  //    depois — a marca é o que impede alertar de novo, então ela só existe
  //    se o alerta entrou.
  for (const c of casos) {
    if (c.d.acao !== 'alertar') continue
    const nome = clientes.get(c.inv.client_id)?.name || 'cliente'
    const { error } = await db.from('plan_alerts').insert({
      plan_id: c.inv.plan_id || null, client_id: c.inv.client_id,
      type: ALERTA_DA_FATURA, message: textoDoAlerta(c.inv.number, nome, c.d.motivo),
    })
    if (error) { console.error('[email-da-fatura] alerta:', c.inv.number, error.message); continue }
    await db.from('invoice_audit').insert({
      invoice_id: c.inv.id, action: ACAO_ALERTA, next: { motivo: c.d.motivo, origem: 'nova_tentativa' },
    }).then(() => null, () => null)
    r.alertadas.push({ numero: c.inv.number, motivo: c.d.motivo })
  }

  // 5. As novas tentativas, uma por vez, com intervalo e prazo.
  if (!r.parouPor) {
    const tentar = casos.filter(c => c.d.acao === 'tentar')
    for (let i = 0; i < tentar.length; i++) {
      const c = tentar[i]
      if (Date.now() - inicio > prazo) { r.adiadas = tentar.length - i; break }
      if (i > 0) await esperar(INTERVALO_MS)
      const tom = c.d.acao === 'tentar' ? c.d.tom : 'envio'
      const res = await opts.enviar(db, c.inv, {
        acao: 'email_retry', tom, soEmail: true, origem: 'nova_tentativa',
        extras: c.s?.extras || {},
        next: { tentativa: (c.s?.falhasSeguidas ?? 0) + 1 },
      }).catch((e: any) => ({ email: false, motivo: `o aviso falhou: ${e?.message || e}` }))
      r.tentadas.push({ numero: c.inv.number, ok: !!res.email, motivo: res.email ? null : (res.motivo || null) })
      // O Resend recusou a CONTA: as próximas falhariam igual. Para aqui —
      // essa falha não gasta tentativa da fatura (donoDaFalha), e o aviso é um só.
      if (!res.email && donoDaFalha(res.motivo) === 'servidor') {
        r.parouPor = res.motivo || 'o Resend recusou a conta'
        r.adiadas = tentar.length - i - 1
        break
      }
    }
  }

  // 6. Nenhum e-mail sai para ninguém: UM aviso por dia, não um por fatura.
  if (r.parouPor) {
    const umDia = new Date(agora.getTime() - 86_400_000).toISOString()
    const { data: ja, error: errJa } = await db.from('plan_alerts')
      .select('id').eq('type', ALERTA_GERAL).eq('resolved', false).gte('created_at', umDia).limit(1)
    // Consulta que falha: grava assim mesmo — um aviso repetido custa menos
    // que o e-mail fora do ar sem ninguém saber.
    if (errJa) console.error('[email-da-fatura] aviso geral (consulta):', errJa.message)
    if (!errJa && (ja || []).length) r.avisoGeral = 'ja_havia'
    else {
      const alvo = servidor?.inv || casos[0]?.inv
      const { error } = await db.from('plan_alerts').insert({
        plan_id: null, client_id: alvo?.client_id ?? null, type: ALERTA_GERAL, message: textoDoAlertaGeral(r.parouPor),
      })
      if (error) console.error('[email-da-fatura] aviso geral:', error.message)
      r.avisoGeral = error ? 'falhou' : 'gravado'
    }
  }

  return r
}

/** Para o log: uma linha por rodada. */
export function resumoDaRotina(r: ResultadoDaRotina): string {
  const ok = r.tentadas.filter(t => t.ok).length
  return `candidatas ${r.candidatas} · reenviadas ${ok}/${r.tentadas.length} · alertadas ${r.alertadas.length}`
    + (r.adiadas ? ` · adiadas ${r.adiadas}` : '')
    + (r.parouPor ? ` · PARADO: ${r.parouPor} (aviso ${r.avisoGeral})` : '')
    + ` · limite ${LIMITE_DE_TENTATIVAS} tentativas`
}
