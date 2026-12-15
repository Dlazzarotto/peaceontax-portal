// lib/cartao-salvo.ts — quando e por quanto a equipe cobra o cartão guardado.
//
// Decisão do sócio (12/2026): o cliente autoriza uma vez, o cartão fica
// guardado no Stripe e a equipe cobra, ao clicar em Receber, os serviços
// que ele pedir. Só no CARTÃO: a cobrança avulsa em conta bancária (ACH)
// pede a aprovação do cliente a cada vez (regra do débito em conta de
// consumidor: valor que varia pede aviso antes, e o mandato do Stripe cobre
// o combinado, não o avulso).
//
// O que a autorização promete ao cliente (lib/texto-de-aceite.ts) é o que
// estas regras exigem: só fatura dele, só depois de a fatura ter ido por
// e-mail, pelo valor da fatura. E o que o resto do sistema já sabe vale aqui
// também: rascunho e orçamento não se cobram, fatura do débito automático o
// Stripe já cobra, fatura parcelada é do parcelamento, ACH a caminho espera
// o banco, e o valor passa pela MESMA regra do botão "Cobrar no cartão"
// (`decidirValorDaCobranca`).
//
// Puro e sem node: a tela do Receber importa e mostra o mesmo que a rota decide.

import { decidirValorDaCobranca, ehPagavel, saldoDaFatura } from './cobranca-balcao.ts'
import { maisNovoPrimeiro } from './dia-da-firma.ts'

export interface FormaSalva {
  id: string
  criado_em: string
  tipo: 'card' | 'us_bank_account' | string
  marca?: string | null
  final?: string | null
  validade_mes?: number | null
  validade_ano?: number | null
  stripe_customer?: string
  stripe_payment_method?: string
  aceite_id?: string
  removido_em?: string | null
}

/** A forma que vale: a mais recente que não foi removida. */
export function formaAtiva(linhas: FormaSalva[] | null | undefined): FormaSalva | null {
  return [...(linhas || [])]
    .filter(f => !f.removido_em)
    .sort(maisNovoPrimeiro)[0] || null
}

const MARCAS: Record<string, string> = {
  visa: 'Visa', mastercard: 'Mastercard', amex: 'American Express', discover: 'Discover',
  diners: 'Diners', jcb: 'JCB', unionpay: 'UnionPay',
}

/** "Visa •••• 4242 (vence 12/2027)" — o que a equipe e o cliente veem. */
export function rotuloDaForma(f: FormaSalva | null | undefined): string {
  if (!f) return ''
  const final = f.final ? ` •••• ${f.final}` : ''
  if (f.tipo === 'us_bank_account') return `Conta bancária${f.marca ? ` ${f.marca}` : ''}${final}`
  const marca = MARCAS[String(f.marca || '').toLowerCase()] || (f.marca ? String(f.marca) : 'Cartão')
  const validade = f.validade_mes && f.validade_ano
    ? ` (vence ${String(f.validade_mes).padStart(2, '0')}/${f.validade_ano})` : ''
  return `${marca}${final}${validade}`
}

/** Cartão vencido: a validade é o fim do mês dela, no dia do escritório. */
export function cartaoVencido(f: FormaSalva | null | undefined, hoje: string): boolean {
  if (!f || f.tipo !== 'card' || !f.validade_mes || !f.validade_ano) return false
  const [ano, mes] = [Number(hoje.slice(0, 4)), Number(hoje.slice(5, 7))]
  return f.validade_ano < ano || (f.validade_ano === ano && f.validade_mes < mes)
}

export type AcaoDaRecusa = 'cadastrar' | 'reenviar' | 'pedir_aprovacao' | 'nenhuma'

export type DecisaoDaCobrancaSalva =
  | { ok: true; valor: number; parcial: boolean }
  | { ok: false; motivo: string; acao: AcaoDaRecusa }

/**
 * Pode cobrar o cartão guardado nesta fatura, e por quanto? A ORDEM das
 * perguntas é a das respostas úteis: primeiro o que falta do cliente
 * (cartão), depois o que é da fatura, por fim o valor.
 *
 * `emailSaiu` é a situação do e-mail da fatura (lib/email-da-fatura.ts):
 * `true` só quando a última tentativa registrada saiu. Sem registro é
 * "não se sabe", e a autorização promete a fatura por e-mail ANTES da
 * cobrança — então não cobra: reenviar registra e libera.
 */
export function decidirCobrancaSalva(p: {
  fatura: {
    status?: string | null
    doc_type?: string | null
    total?: number | string | null
    paid_total?: number | string | null
    stripe_invoice?: string | null
  }
  forma: FormaSalva | null
  emailSaiu: boolean | null
  achEmTransito: boolean
  parcelamentoVivo: boolean
  pedido: unknown
  hoje: string
}): DecisaoDaCobrancaSalva {
  const { fatura, forma } = p
  if (!forma) return { ok: false, motivo: 'O cliente não tem cartão autorizado para serviços avulsos.', acao: 'cadastrar' }
  if (forma.tipo !== 'card') {
    return {
      ok: false, acao: 'pedir_aprovacao',
      motivo: 'A forma guardada é conta bancária: a cobrança avulsa em conta pede a aprovação do cliente a cada vez. '
        + 'Mande o link de pagamento (Cobrar no cartão → Débito em conta) ou reenvie a fatura.',
    }
  }
  if (cartaoVencido(forma, p.hoje)) {
    return { ok: false, motivo: `O cartão guardado venceu em ${String(forma.validade_mes).padStart(2, '0')}/${forma.validade_ano}: o cliente precisa cadastrar outro.`, acao: 'cadastrar' }
  }
  if (fatura.doc_type && fatura.doc_type !== 'invoice') {
    return { ok: false, motivo: 'Orçamento não se cobra: converta em fatura primeiro.', acao: 'nenhuma' }
  }
  if (!ehPagavel(fatura.status)) {
    return {
      ok: false, acao: 'nenhuma',
      motivo: fatura.status === 'draft'
        ? 'Rascunho não se cobra: envie a fatura ao cliente primeiro.'
        : 'Esta fatura não está em aberto.',
    }
  }
  if (fatura.stripe_invoice) {
    return { ok: false, motivo: 'Esta fatura é do débito automático do contrato: o Stripe já a cobra.', acao: 'nenhuma' }
  }
  if (p.parcelamentoVivo) {
    return { ok: false, motivo: 'Fatura parcelada: as parcelas são cobradas pelo parcelamento.', acao: 'nenhuma' }
  }
  if (p.achEmTransito) {
    return { ok: false, motivo: 'Há um débito em conta a caminho nesta fatura: espere o banco confirmar antes de cobrar de novo.', acao: 'nenhuma' }
  }
  if (p.emailSaiu !== true) {
    return {
      ok: false, acao: 'reenviar',
      motivo: p.emailSaiu === false
        ? 'O e-mail da fatura não saiu: a autorização promete a fatura por e-mail antes da cobrança. Corrija e reenvie a fatura, depois cobre.'
        : 'Não há registro de que o e-mail da fatura saiu: clique em Reenviar e depois cobre — a autorização promete a fatura por e-mail antes da cobrança.',
    }
  }
  const valor = decidirValorDaCobranca({ saldo: saldoDaFatura(fatura as any), pedido: p.pedido, forma: 'card', parcelado: false })
  if (valor.ok === false) return { ok: false, motivo: valor.motivo, acao: 'nenhuma' }
  return valor
}

/**
 * A chave de idempotência da cobrança no Stripe.
 *
 * Não leva nada que a tela invente: dois cliques — ou duas pessoas ao mesmo
 * tempo — na mesma fatura, com o mesmo valor e o mesmo cartão, geram a MESMA
 * chave, e o Stripe devolve a mesma cobrança em vez de cobrar duas vezes.
 * O que JÁ entrou (`pagoAntes`) e as recusas anteriores (`falhasAntes`)
 * entram na chave: depois que o webhook dá a baixa, ou depois de uma
 * recusa registrada, a próxima tentativa é outra cobrança, de propósito.
 */
export function chaveDaCobrancaSalva(p: { invoiceId: string; pagoAntes: unknown; valor: number; pm: string; falhasAntes: number }): string {
  const c = (n: unknown) => Math.round((Number(n) || 0) * 100)
  return `cartao-salvo:v1:${p.invoiceId}:${c(p.pagoAntes)}:${c(p.valor)}:${p.pm}:${Math.max(0, p.falhasAntes | 0)}`
}

/** A recusa do Stripe em português, dizendo o que fazer. */
export function mensagemDaRecusaDoCartao(e: any): string {
  const code = String(e?.code || e?.raw?.code || '')
  const declinio = String(e?.decline_code || e?.raw?.decline_code || '')
  if (code === 'authentication_required' || declinio === 'authentication_required') {
    return 'O banco do cliente pediu a confirmação dele (3D Secure), e sem o cliente a cobrança não passa. '
      + 'Mande o link de pagamento (Cobrar no cartão) ou cobre com ele no balcão.'
  }
  if (code === 'expired_card' || declinio === 'expired_card') return 'O cartão guardado venceu: o cliente precisa cadastrar outro.'
  if (declinio === 'insufficient_funds') return 'Cartão recusado por saldo insuficiente. Combine com o cliente outra data ou outra forma.'
  if (declinio === 'lost_card' || declinio === 'stolen_card') return 'Cartão recusado: o banco o marcou como perdido ou roubado. Não tente de novo; fale com o cliente.'
  if (code === 'idempotency_error') return 'Esta cobrança já foi pedida ao Stripe com outros dados. Atualize a tela e confira os recebimentos antes de tentar de novo.'
  const texto = String(e?.raw?.message || e?.message || '').slice(0, 300)
  return code === 'card_declined' || declinio
    ? `Cartão recusado pelo banco${declinio ? ` (${declinio})` : ''}${texto ? `: ${texto}` : ''}.`
    : `O Stripe recusou a cobrança${texto ? `: ${texto}` : ''}.`
}
