// lib/contrato-ativacao.ts — ativar o contrato POR FATURA, num lugar só.
//
// Duas portas ativam: a equipe (Financeiro → Contratos → Ativar) e o
// próprio cliente, ao aceitar o contrato por clique (decisão do sócio,
// 12/2026: "a equipe também pode ativar e já começar a cobrar"). As duas
// fazem a MESMA coisa, por esta função:
//   1. a trilha ANTES (princípio 2): falhou, não ativa;
//   2. o contrato passa a 'active', com a primeira cobrança da régua a
//      partir de hoje (`cobrancaAPartirDe` — nunca janeiro a setembro de uma
//      vez num contrato trazido);
//   3. "já começar a cobrar": se a primeira cobrança é HOJE, a fatura sai
//      agora, pela rotina dos contratos com o alvo de um só — mesma regra,
//      mesmas travas (uma fatura por período), em vez de esperar a rodada
//      de amanhã cedo.
//
// O débito não passa por aqui: ele ativa quando o cliente cadastra o
// pagamento no Stripe (webhook).

import { cobrancaAPartirDe } from '@/lib/contrato-unico'
import { vencimentoDaCobranca } from '@/lib/contrato-recorrente'
import { emitirFaturasDosContratos } from '@/lib/emissao-contratos'
import { avisarClienteDaFatura } from '@/lib/aviso-da-fatura'

/** O acordo inteiro, itens inclusive — sem as linhas, a trilha diria que o valor mudou e não por quê. */
export const retratoDoContrato = (p: any, itens: any[]) => ({
  description: p.description, valor: Number(p.monthly_amount), desconto: Number(p.discount || 0),
  prazo: Number(p.due_days || 0), intervalo: p.billing_interval, forma: p.collection_method,
  dia: p.due_day, inicio: p.start_date, fim: p.end_date, status: p.status, proxima: p.next_charge_date,
  itens: (itens || []).map((i: any) => ({ d: i.description, q: Number(i.quantity), p: Number(i.unit_price) })),
})

/** A trilha ANTES da mudança; devolve o erro — e quem chama recusa. */
export async function trilhaDoContrato(db: any, plano: any, acao: string, userId: string | null, motivo: string | null, snapshot: unknown) {
  const { error } = await db.from('plan_audit').insert({
    plan_id: plano.id, action: acao, performed_by: userId, reason: motivo, snapshot,
  })
  return error ? `A alteração NÃO foi feita: não deu para gravar a trilha (${error.message}).` : null
}

export type ResultadoDaAtivacao =
  | { ok: true; proxima: string; vencimento: string; emitida: { numero: string; email: boolean } | null; avisoEmissao: string | null }
  | { ok: false; erro: string; status: number }

export async function ativarContratoPorFatura(db: any, plano: any, itens: any[], p: {
  hoje: string
  performedBy: string | null
  /** quem ativou: a equipe, ou o cliente pelo aceite — vai para a trilha */
  origem: 'equipe' | 'aceite_portal' | 'aceite_balcao' | 'aceite_email'
  motivo?: string | null
  aceiteId?: string | null
}): Promise<ResultadoDaAtivacao> {
  if (plano.collection_method !== 'fatura') {
    return { ok: false, erro: 'No débito, o contrato ativa quando o cliente cadastra o débito pelo link.', status: 400 }
  }
  if (plano.status !== 'draft') {
    return { ok: false, erro: 'Ative só o rascunho (pausado se retoma).', status: 409 }
  }
  const inicio = String(plano.start_date || p.hoje).slice(0, 10)
  const proxima = cobrancaAPartirDe(plano.due_day, inicio, plano.billing_interval, p.hoje)
  const errT = await trilhaDoContrato(db, plano, 'activated', p.performedBy, p.motivo || null, {
    antes: retratoDoContrato(plano, itens), proxima, origem: p.origem, ...(p.aceiteId ? { aceiteId: p.aceiteId } : {}),
  })
  if (errT) return { ok: false, erro: errT, status: 500 }
  const { error } = await db.from('payment_plans').update({
    status: 'active', start_date: inicio, next_charge_date: proxima,
    // O contrato trazido do módulo antigo pode não ter autor: a fatura leva
    // quem ativou — se foi a equipe. O cliente que aceita não vira autor de fatura.
    created_by: plano.created_by || (p.origem === 'equipe' ? p.performedBy : null),
    updated_at: new Date().toISOString(),
  }).eq('id', plano.id).eq('status', 'draft')
  if (error) return { ok: false, erro: error.message, status: 500 }

  const vencimento = vencimentoDaCobranca(proxima, plano.due_days)
  if (proxima > p.hoje) return { ok: true, proxima, vencimento, emitida: null, avisoEmissao: null }

  // A primeira cobrança é hoje: a fatura sai agora. Falhar aqui NÃO desfaz a
  // ativação — a rotina de amanhã cedo tenta de novo (e a trava do período
  // impede a segunda) —, mas quem ativou fica sabendo.
  try {
    const r = await emitirFaturasDosContratos(db, {
      hoje: p.hoje, soPlano: plano.id,
      avisar: (d: any, inv: any) => avisarClienteDaFatura(d, inv, 'envio'),
      origem: 'ativacao',
    })
    const feita = r.emitidas[0]
    if (feita) return { ok: true, proxima, vencimento, emitida: { numero: feita.numero, email: !!feita.email }, avisoEmissao: null }
    const motivo = r.falhas[0]?.motivo || r.recusados[0]?.motivo
      || (r.jaEmitidas.length ? 'a fatura deste período já existia' : null)
    return { ok: true, proxima, vencimento, emitida: null, avisoEmissao: motivo ? `A fatura de hoje não saiu agora (${motivo}); a rotina de amanhã cedo tenta de novo.` : null }
  } catch (e) {
    return { ok: true, proxima, vencimento, emitida: null, avisoEmissao: `A fatura de hoje não saiu agora (${(e as Error).message}); a rotina de amanhã cedo tenta de novo.` }
  }
}
