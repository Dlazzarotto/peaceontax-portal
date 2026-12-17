// lib/alertas-de-cobranca.ts — quando um alerta de cobrança deixa de valer
//
// O DEFEITO (12/2026, "esse aviso já passou, o cliente já pagou e continua
// aparecendo"): NADA no sistema marcava um alerta como resolvido. A tabela
// `plan_alerts` tem a coluna `resolved`, as telas leem `resolved = false`, e
// nenhum código jamais gravou `true` — todo alerta desde o primeiro dia
// continuava "em aberto". E o débito que falha gera um alerta POR TENTATIVA
// (o Stripe tenta até oito vezes): a central mostrava quatro avisos do mesmo
// débito de $374.68, um por tentativa, depois de o cliente ter pago.
//
// O QUE DECIDE AQUI
// 1. O ESTADO decide se o aviso de débito ainda vale — não um gancho em cada
//    caminho do dinheiro. A parcela é paga pelo webhook, pelo "Receber
//    parcela", pela cobrança de novo, pela baixa manual; pendurar "resolver o
//    alerta" em cada um seriam cinco pontos para manter em pé (a mesma lição
//    da conta de passagem do caixa). Aqui se pergunta o que importa: a
//    cobrança que falhou continua sem pagar?
//      . aviso com a cobrança do Stripe (`stripe_invoice`, gravada a partir
//        desta versão): a parcela amarrada a ela, ou a fatura do mês dela;
//      . aviso antigo, sem a cobrança: o plano — parcelamento com alguma
//        parcela em falha, mensalidade com o débito em falha ou parado.
//    Não se sabe (plano ou cobrança que não se acha) = o aviso FICA. Errar
//    para o lado de mostrar custa um clique; errar para o lado de esconder é
//    o cliente sem pagar e ninguém sabendo.
// 2. O aviso NOVO do mesmo assunto substitui o anterior, nos tipos que contam
//    a mesma situação de novo (`TIPOS_QUE_SE_SUBSTITUEM`): cada tentativa do
//    Stripe, cada dia da rotina. Lista FECHADA — dois avisos de "cobrança a
//    mais" no mesmo plano são duas devoluções, e juntar apagaria uma.
// 3. Boa notícia ("o parcelamento foi concluído", "a cobrança voltou a
//    funcionar") avisa e sai sozinha depois de `DIAS_DO_INFORMATIVO`.
// 4. O resto sai à mão ("✓ Resolvido"), por quem tem a chave `receber` — a
//    de quem cuida da cobrança. Nada se apaga: o aviso fica, marcado, com
//    quem, quando e por quê.
//
// Módulo puro: a central e a rota de alertas chamam as mesmas funções, e o
// teste também.

import { instante, dataDaFirma } from './dia-da-firma.ts'

/** Por quantos dias a boa notícia fica na lista. */
export const DIAS_DO_INFORMATIVO = 7

/** Boas notícias: avisam uma vez e saem sozinhas depois de alguns dias. */
export const TIPOS_INFORMATIVOS: readonly string[] = ['completed', 'resumed_by_stripe']

/**
 * Tipos em que o aviso NOVO do mesmo assunto substitui o anterior. Lista
 * FECHADA: tipo que não está aqui nunca é substituído (cada aviso dele é um
 * caso). Quem entra conta a MESMA situação outra vez:
 *   payment_failed        — uma linha por tentativa do Stripe;
 *   unpaid/paused_by_stripe — o Stripe parou de cobrar o plano;
 *   plano_parado          — a rotina diária, um por plano por dia;
 *   contrato_nao_emitido  — a rotina diária, um por contrato por dia;
 *   email_fora_do_ar      — um por dia enquanto nenhum e-mail sai;
 *   ach_parado            — a rotina diária, um por fatura por dia, enquanto
 *                           o débito em conta não se confirma (pelo CLIENTE:
 *                           o aviso não guarda a fatura);
 *   checkout_falhou       — um por clique do cliente no cadastro do débito;
 *   stripe_forma_inativa  — idem, com a forma que a conta do Stripe recusou.
 */
export const TIPOS_QUE_SE_SUBSTITUEM: readonly string[] = [
  'payment_failed', 'unpaid_by_stripe', 'paused_by_stripe',
  'plano_parado', 'contrato_nao_emitido', 'email_fora_do_ar',
  'ach_parado', 'checkout_falhou', 'stripe_forma_inativa',
]

/** Tipos cujo assunto é o mundo todo, não um plano: um aviso aberto só. */
const ASSUNTO_GERAL: readonly string[] = ['email_fora_do_ar']

/** Plano encerrado: não há mais cobrança a esperar dele. */
export const PLANO_ENCERRADO: readonly string[] = ['cancelled', 'completed']

/** Mensalidade cuja cobrança no Stripe está com problema (falhando ou parada). */
const PLANO_COM_DEBITO_PARADO: readonly string[] = ['payment_failed', 'paused']

/** Plano esperando o cliente (entrada ou cadastro do débito). */
const PLANO_ESPERANDO: readonly string[] = ['awaiting_entry', 'awaiting_setup']

/** O motivo da substituição é FIXO (sem data): as resoluções se gravam em lote, por motivo. */
export const MOTIVO_SUBSTITUIDO = 'substituído por um aviso mais novo do mesmo assunto'

export interface AlertaLido {
  id: string | number
  plan_id: string | null
  client_id: string | null
  type: string
  message: string
  created_at: string
  /** A cobrança do Stripe (`in_…`) de que o aviso fala; nulo no aviso antigo. */
  stripe_invoice?: string | null
}

export interface PlanoDoAlerta {
  kind: string | null
  status: string | null
  invoice_id: string | null
}

export interface EstadoDasCobrancas {
  planos: Map<string, PlanoDoAlerta>
  /** Cobrança do Stripe → situação da parcela amarrada a ela. */
  parcelaDaCobranca: Map<string, string>
  /** Cobrança do Stripe → situação da nossa fatura do mês. */
  faturaDaCobranca: Map<string, string>
  /** Clientes com algum débito em conta (ACH) ainda a caminho (`invoices.ach_desde`). */
  clientesComAchNoCaminho: Set<string>
  /** Faturas de parcelamento com alguma parcela em falha. */
  faturasComFalha: Set<string>
}

export function estadoVazio(): EstadoDasCobrancas {
  return {
    planos: new Map(), parcelaDaCobranca: new Map(), faturaDaCobranca: new Map(),
    faturasComFalha: new Set(), clientesComAchNoCaminho: new Set(),
  }
}

const DIA_MS = 86_400_000

/** Por que o aviso de débito que falhou não vale mais — ou null, se vale. */
function porqueODebitoNaoFalhaMais(a: AlertaLido, plano: PlanoDoAlerta | undefined, e: EstadoDasCobrancas): string | null {
  const encerrado = !!plano && PLANO_ENCERRADO.includes(String(plano.status))
  const ref = a.stripe_invoice ? String(a.stripe_invoice) : ''
  if (ref) {
    const parcela = e.parcelaDaCobranca.get(ref)
    if (parcela !== undefined) {
      if (parcela === 'failed') return null
      if (parcela === 'paid') return 'a parcela foi paga'
      if (parcela === 'canceled') return 'a parcela foi cancelada'
      // 'scheduled': a cobrança foi paga e um estorno reabriu a parcela — a
      // falha ficou para trás; o estorno tem a trilha dele.
      return 'a parcela não está mais com falha'
    }
    const fatura = e.faturaDaCobranca.get(ref)
    if (fatura !== undefined) {
      if (fatura === 'paid') return 'a fatura foi paga'
      if (fatura === 'void') return 'a fatura foi cancelada'
      // A fatura do mês segue em aberto: o débito não entrou. Com o contrato
      // encerrado o Stripe não tenta mais — a fatura aberta continua na lista
      // do Financeiro, e o aviso "o Stripe tenta de novo" ficou falso.
      return encerrado ? 'o contrato foi encerrado' : null
    }
  }
  // Sem a cobrança (aviso antigo, ou a cobrança não se acha): pelo PLANO.
  if (!plano) return null
  if (encerrado) return 'o plano foi encerrado'
  if (plano.kind === 'installment' && plano.invoice_id) {
    return e.faturasComFalha.has(String(plano.invoice_id)) ? null : 'nenhuma parcela está com falha'
  }
  return PLANO_COM_DEBITO_PARADO.includes(String(plano.status)) ? null : 'o débito voltou a passar'
}

/**
 * Por que o alerta deixou de valer — ou null, se ainda vale. Tipo sem regra
 * aqui vale até alguém marcar "resolvido".
 */
export function porqueNaoVale(a: AlertaLido, e: EstadoDasCobrancas, agora: Date): string | null {
  const tipo = String(a.type || '')
  if (TIPOS_INFORMATIVOS.includes(tipo)) {
    return agora.getTime() - instante(a.created_at) > DIAS_DO_INFORMATIVO * DIA_MS
      ? `aviso informativo de mais de ${DIAS_DO_INFORMATIVO} dias` : null
  }
  const plano = a.plan_id ? e.planos.get(String(a.plan_id)) : undefined
  const encerrado = !!plano && PLANO_ENCERRADO.includes(String(plano.status))
  switch (tipo) {
    case 'payment_failed':
      return porqueODebitoNaoFalhaMais(a, plano, e)
    case 'unpaid_by_stripe':
    case 'paused_by_stripe':
      if (!plano) return null
      if (encerrado) return 'o plano foi encerrado'
      return PLANO_COM_DEBITO_PARADO.includes(String(plano.status)) ? null : 'o Stripe voltou a cobrar'
    // O plano esperando o cliente, e o cadastro do débito que falhou no clique
    // dele: deixou de esperar (concluiu, voltou a rascunho), o aviso passou.
    case 'plano_parado':
    case 'checkout_falhou':
      if (!plano) return null
      if (encerrado) return 'o plano foi encerrado'
      return PLANO_ESPERANDO.includes(String(plano.status)) ? null : 'o plano saiu da espera do cliente'
    // O débito em conta parado: o aviso não guarda a fatura, então vale
    // enquanto o CLIENTE tiver algum débito em conta a caminho. Confirmado,
    // devolvido ou expirado, cada desfecho tem a trilha e o aviso dele.
    case 'ach_parado':
      if (!a.client_id) return null
      return e.clientesComAchNoCaminho.has(String(a.client_id)) ? null : 'nenhum débito em conta do cliente está mais a caminho'
    case 'contrato_nao_emitido':
      return encerrado ? 'o contrato foi encerrado' : null
  }
  return null
}

/** De que o aviso fala, para a substituição — null quando não se junta a nenhum outro. */
export function assuntoDoAlerta(a: AlertaLido): string | null {
  const tipo = String(a.type || '')
  if (!TIPOS_QUE_SE_SUBSTITUEM.includes(tipo)) return null
  if (ASSUNTO_GERAL.includes(tipo)) return 'geral'
  // O débito: a COBRANÇA, quando se sabe qual. O aviso antigo, sem ela, se
  // junta pelo plano — e nunca a um aviso que sabe a cobrança (são dois
  // assuntos diferentes: o antigo pode ser de outra parcela).
  if (tipo === 'payment_failed' && a.stripe_invoice) return `cobranca:${a.stripe_invoice}`
  // O débito em conta parado é da FATURA, e o aviso não a guarda (nem plano
  // tem): junta-se pelo cliente — a regra o mantém enquanto houver algum a caminho.
  if (tipo === 'ach_parado') return a.client_id ? `cliente:${a.client_id}` : null
  return a.plan_id ? `plano:${a.plan_id}` : null
}

export interface DecisaoDosAlertas {
  /** Os que valem, do mais novo para o mais antigo. */
  abertos: AlertaLido[]
  /** Os que saem, e por quê. */
  resolver: { id: AlertaLido['id']; motivo: string }[]
}

/**
 * O que fica na lista e o que sai. Primeiro o estado (o que não vale mais
 * sai pelo motivo dele); depois, entre os que valem, a substituição — o mais
 * novo de cada assunto fica. "Mais novo" é pelo INSTANTE, nunca pelo texto
 * (lib/dia-da-firma.ts); no empate fica o que veio primeiro.
 */
export function decidirAlertas(alertas: AlertaLido[], e: EstadoDasCobrancas, agora: Date): DecisaoDosAlertas {
  const resolver: DecisaoDosAlertas['resolver'] = []
  const vivos: AlertaLido[] = []
  for (const a of alertas) {
    const motivo = porqueNaoVale(a, e, agora)
    if (motivo) resolver.push({ id: a.id, motivo })
    else vivos.push(a)
  }

  const maisNovo = new Map<string, AlertaLido>()
  for (const a of vivos) {
    const assunto = assuntoDoAlerta(a)
    if (!assunto) continue
    const chave = `${a.type}|${assunto}`
    const atual = maisNovo.get(chave)
    if (!atual || instante(a.created_at) > instante(atual.created_at)) maisNovo.set(chave, a)
  }

  const abertos: AlertaLido[] = []
  for (const a of vivos) {
    const assunto = assuntoDoAlerta(a)
    if (assunto && maisNovo.get(`${a.type}|${assunto}`) !== a) {
      resolver.push({ id: a.id, motivo: MOTIVO_SUBSTITUIDO })
      continue
    }
    abertos.push(a)
  }
  abertos.sort((x, y) => {
    const a = instante(x.created_at), b = instante(y.created_at)
    return a === b ? 0 : (b > a ? 1 : -1)
  })
  return { abertos, resolver }
}

/**
 * Quem pode marcar um alerta como resolvido: quem tem a chave `receber` — a
 * de quem cuida da cobrança (gerente e sócio por nível; o sócio pode
 * conceder a outra pessoa). A tela não decide: o servidor manda pronto, pela
 * mesma função que trava a rota.
 */
export function podeResolverAlertas(perms: { receber?: boolean } | null | undefined): boolean {
  return !!perms?.receber
}

/** O dia do aviso no escritório, 'YYYY-MM-DD' — vazio quando a data não se lê. */
export function diaDoAlerta(criadoEm: string | null | undefined): string {
  const t = instante(criadoEm)
  return Number.isFinite(t) ? dataDaFirma(new Date(t)) : ''
}
