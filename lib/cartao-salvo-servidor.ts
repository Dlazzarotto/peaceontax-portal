// lib/cartao-salvo-servidor.ts — o cartão guardado diante de UMA fatura.
//
// A tela do Receber mostra o botão "Cobrar no cartão salvo" (ou o motivo de
// não poder) e a rota de cobrança age — as duas leem por AQUI e decidem pela
// MESMA função pura (`decidirCobrancaSalva`, lib/cartao-salvo.ts). Tela e
// trava não podem discordar: o botão que aparece é o que a rota aceita.

import { decidirCobrancaSalva, rotuloDaForma, cartaoVencido, type DecisaoDaCobrancaSalva, type FormaSalva } from '@/lib/cartao-salvo'
import { formaDoCliente, FaltaMigracaoDoAceite, MIGRACAO_ACEITE } from '@/lib/aceite-servidor'
import { ACOES_DO_EMAIL, ACAO_ALERTA, situacaoDoEmail } from '@/lib/email-da-fatura'
import { achEmTransito } from '@/lib/ach-transito'
import { parcelamentoVivo } from '@/lib/parcelamento'
import { dataDaFirma } from '@/lib/dia-da-firma'

export const ACAO_PEDIDO = 'saved_card_charge_requested'
export const ACAO_FALHA = 'saved_card_charge_failed'

export interface CartaoNaFatura {
  /** a migração do aceite rodou (as tabelas existem) */
  disponivel: boolean
  aviso: string | null
  inv: any | null
  forma: FormaSalva | null
  decisao: DecisaoDaCobrancaSalva
  falhasAntes: number
}

/**
 * Tudo o que decide a cobrança do cartão guardado nesta fatura. Leitura que
 * falha LANÇA: "o e-mail não saiu" ou "sem cartão" ditos por uma consulta que
 * falhou seriam afirmações falsas — e "sem falhas antes" mudaria a chave de
 * idempotência da cobrança.
 */
export async function cartaoNaFatura(db: any, invoiceId: string, pedido?: unknown): Promise<CartaoNaFatura> {
  const [{ data: inv, error: errInv }, plano, { data: trilha, error: errTrilha }, { count: falhas, error: errFalhas }] = await Promise.all([
    db.from('invoices').select('id, number, client_id, doc_type, status, total, paid_total, stripe_invoice, ach_desde, ach_valor')
      .eq('id', invoiceId).maybeSingle(),
    parcelamentoVivo(db, invoiceId),
    db.from('invoice_audit').select('action, created_at, next')
      .eq('invoice_id', invoiceId).in('action', [...ACOES_DO_EMAIL, ACAO_ALERTA])
      .order('created_at', { ascending: false }).limit(200),
    db.from('invoice_audit').select('id', { count: 'exact', head: true })
      .eq('invoice_id', invoiceId).eq('action', ACAO_FALHA),
  ])
  if (errInv) throw new Error(`Fatura: ${errInv.message}`)
  if (errTrilha) throw new Error(`Trilha do e-mail da fatura: ${errTrilha.message}`)
  if (errFalhas) throw new Error(`Trilha das cobranças: ${errFalhas.message}`)
  const semCartao: DecisaoDaCobrancaSalva = { ok: false, motivo: 'Fatura não encontrada.', acao: 'nenhuma' }
  if (!inv) return { disponivel: true, aviso: null, inv: null, forma: null, decisao: semCartao, falhasAntes: 0 }

  let forma: FormaSalva | null = null
  try {
    forma = await formaDoCliente(db, inv.client_id)
  } catch (e) {
    if (e instanceof FaltaMigracaoDoAceite) {
      return { disponivel: false, aviso: MIGRACAO_ACEITE, inv, forma: null, decisao: { ok: false, motivo: MIGRACAO_ACEITE, acao: 'nenhuma' }, falhasAntes: 0 }
    }
    throw e
  }
  const s = situacaoDoEmail(trilha || [])
  const decisao = decidirCobrancaSalva({
    fatura: inv, forma,
    emailSaiu: s ? s.situacao === 'enviado' : null,
    achEmTransito: !!achEmTransito(inv),
    parcelamentoVivo: !!plano,
    pedido,
    hoje: dataDaFirma(),
  })
  return { disponivel: true, aviso: null, inv, forma, decisao, falhasAntes: falhas ?? 0 }
}

/** O que a tela do Receber recebe pronto: nada de id do Stripe. */
export function cartaoParaATela(c: CartaoNaFatura) {
  return {
    disponivel: c.disponivel,
    aviso: c.aviso,
    forma: c.forma ? {
      rotulo: rotuloDaForma(c.forma), tipo: c.forma.tipo,
      vencido: cartaoVencido(c.forma, dataDaFirma()), desde: c.forma.criado_em,
    } : null,
    decisao: c.decisao.ok === true
      ? { ok: true, valor: c.decisao.valor }
      : { ok: false, motivo: c.decisao.motivo, acao: c.decisao.acao },
  }
}
