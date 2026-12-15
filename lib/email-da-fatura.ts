// lib/email-da-fatura.ts — o e-mail de cada fatura: se saiu, e quando tentar de novo.
//
// Decisão do sócio (12/2026): "os clientes estão reclamando que não estão
// recebendo o invoice por e-mail. Quero que seja enviado por e-mail sempre."
//
// O que havia: o e-mail SAÍA em todo envio, mas o resultado só aparecia na
// mensagem rápida da tela de quem clicou Enviar — e se perdia. Enviar e
// "Criar e enviar" gravavam `sent` na trilha SEM dizer se o e-mail foi; a
// recusa do Resend, o cadastro sem e-mail, a falha de rede: nada ficava. Uma
// semana depois, ninguém sabia quais clientes tinham recebido. E a fatura do
// mês do contrato por débito nunca ia por e-mail — só aviso no portal.
//
// Daqui em diante cada TENTATIVA de e-mail é uma linha da trilha da fatura
// (`invoice_audit`) com `next.email` booleano. A trilha é append-only, então
// a situação é a da ÚLTIMA tentativa — estado e histórico não podem
// discordar, como em `staff_grants_atual`. Sem coluna nova: nada a migrar, e
// o que já vinha gravado (Reenviar, Cobrar, a rotina dos contratos, que já
// punham `email` em `next`) entra na conta sem conversão.
//
// Módulo PURO: a lista de faturas, a rotina diária e o diagnóstico chamam a
// MESMA regra.

import { porqueNaoTenta } from './email-motivo.ts'
import { dataDaFirma } from './dia-da-firma.ts'
import { fmtUS } from './format.ts'

/** O que interessa de uma linha de `invoice_audit`. */
export interface LinhaDaTrilha {
  action: string
  created_at: string
  next?: any
}

/** O tom do texto: envio, lembrete de cobrança ou fatura que será debitada. */
export type TomDoEmail = 'envio' | 'lembrete' | 'debito'

export interface SituacaoDoEmail {
  situacao: 'enviado' | 'falhou'
  /** Quando foi a última tentativa (ISO). */
  em: string
  /** O motivo da falha, como `enviarEmail` disse. */
  motivo: string | null
  /** O tom da última tentativa — a nova tentativa repete o mesmo texto. */
  tom: TomDoEmail
  /** O que o texto do débito precisa (data do débito, período), da última tentativa. */
  extras: { debitoEm: string | null; referencia: string | null }
  /** Falhas desde o último e-mail que saiu (a primeira tentativa conta). */
  falhasSeguidas: number
  /**
   * Das falhas seguidas, as que contam para o limite: as que tentaram
   * mandar a ESTE cliente e não conseguiram. Falha do servidor (sem chave,
   * Resend recusando a conta) e cadastro sem e-mail não gastam tentativa —
   * a fatura não é o problema, e depois do conserto ela tem de sair.
   */
  falhasQueContam: number
  /** A equipe já foi avisada desta falha (depois do último que saiu). */
  alertado: boolean
}

/** Ação que grava o alerta à equipe — não é tentativa de e-mail. */
export const ACAO_ALERTA = 'email_alerted'

/** Tentativas automáticas DEPOIS da primeira: quatro e-mails no total, um por dia. */
export const LIMITE_DE_TENTATIVAS = 3

/**
 * Só se tenta de novo a falha dos últimos 30 dias. Fatura em aberto é dívida
 * do cliente: mandá-la com duas semanas de atraso (o domínio do e-mail ficou
 * fora do ar, por exemplo) é melhor que nunca — é a reclamação que originou
 * isto. Mais antiga que isso, quem decide é gente (Reenviar).
 */
export const JANELA_DIAS = 30

/** Situações em que a fatura ainda está diante do cliente para pagar. */
export const STATUS_EM_ABERTO = ['sent', 'partial', 'overdue'] as const

/**
 * As ações da trilha que são o e-mail DA FATURA. Lista FECHADA: outros
 * e-mails também gravam `next.email` na trilha da fatura — o do parcelamento
 * criado, por exemplo, que leva um link de cadastro que expira em 24 h — e
 * eles não são a fatura. Contá-los faria o selo dizer "✉️ enviado" de uma
 * fatura que nunca foi, e a nova tentativa mandaria o texto da fatura no
 * lugar de outro e-mail.
 *   sent · resent · reminded — a tela (Enviar, Criar e enviar, Reenviar, Cobrar)
 *   recurring_invoiced       — a rotina dos contratos por fatura
 *   emailed                  — a fatura do mês do contrato por débito (webhook)
 *   email_retry              — a nova tentativa da rotina diária
 */
export const ACOES_DO_EMAIL = ['sent', 'resent', 'reminded', 'recurring_invoiced', 'emailed', 'email_retry'] as const

/** A linha diz o resultado do e-mail da fatura? (as outras linhas da trilha não dizem nada sobre isso) */
export function ehTentativaDeEmail(l: LinhaDaTrilha | null | undefined): boolean {
  return !!l && (ACOES_DO_EMAIL as readonly string[]).includes(l.action) && typeof l.next?.email === 'boolean'
}

/** O tom de uma tentativa: o gravado, ou o que a ação diz (linhas de antes desta versão). */
export function tomDaLinha(l: LinhaDaTrilha): TomDoEmail {
  const t = l?.next?.tom
  if (t === 'envio' || t === 'lembrete' || t === 'debito') return t
  return l?.action === 'reminded' ? 'lembrete' : 'envio'
}

const porInstante = (a: LinhaDaTrilha, b: LinhaDaTrilha) =>
  String(a.created_at ?? '').localeCompare(String(b.created_at ?? ''))

/**
 * A situação do e-mail de UMA fatura, pelas linhas da trilha dela (em
 * qualquer ordem). `null` = nenhuma tentativa registrada: a fatura nunca foi
 * ao cliente, ou foi antes de a trilha passar a gravar o e-mail. Não é
 * "não saiu" — é "não se sabe", e a tela não pode dizer outra coisa.
 */
export function situacaoDoEmail(linhas: LinhaDaTrilha[]): SituacaoDoEmail | null {
  const ordenadas = [...(linhas || [])].filter(Boolean).sort(porInstante)
  const tentativas = ordenadas.filter(ehTentativaDeEmail)
  if (!tentativas.length) return null
  const ultima = tentativas[tentativas.length - 1]

  let falhasSeguidas = 0, falhasQueContam = 0
  for (let i = tentativas.length - 1; i >= 0 && tentativas[i].next.email === false; i--) {
    falhasSeguidas++
    if (donoDaFalha(tentativas[i].next.motivo) === 'envio') falhasQueContam++
  }

  // Alerta conta só se veio DEPOIS do último e-mail que saiu: a fatura que
  // falhou, saiu e voltou a falhar merece um alerta novo.
  const ultimaQueSaiu = [...tentativas].reverse().find(l => l.next.email === true)
  const alertado = ordenadas.some(l => l.action === ACAO_ALERTA
    && (!ultimaQueSaiu || porInstante(l, ultimaQueSaiu) > 0))

  return {
    situacao: ultima.next.email ? 'enviado' : 'falhou',
    em: ultima.created_at,
    motivo: ultima.next.email ? null : (ultima.next.motivo ? String(ultima.next.motivo) : null),
    tom: tomDaLinha(ultima),
    extras: {
      debitoEm: ultima.next.debitoEm ? String(ultima.next.debitoEm).slice(0, 10) : null,
      referencia: ultima.next.referencia ? String(ultima.next.referencia) : null,
    },
    falhasSeguidas,
    falhasQueContam,
    alertado,
  }
}

/**
 * De quem é a falha. A regra que decide se vale tentar de novo, se gasta
 * tentativa e quem é avisado.
 *   servidor — nenhum e-mail sai para NINGUÉM: sem chave no Vercel, ou o
 *              Resend recusando a conta (401: chave inválida; 403: domínio
 *              não verificado). O conserto é UM, do sócio.
 *   cadastro — este cliente: sem e-mail, e-mail inválido. O conserto é na ficha.
 *   envio    — o resto (Resend fora do ar, limite de envio, rede, endereço
 *              recusado): tenta-se de novo, até o limite.
 * Lê o texto que `enviarEmail` e `porqueNaoTenta` escrevem — mudou o texto
 * lá, muda aqui (os testes usam os textos reais).
 */
export type DonoDaFalha = 'servidor' | 'cadastro' | 'envio'

export function donoDaFalha(motivo: string | null | undefined): DonoDaFalha {
  const m = String(motivo || '')
  if (/falta RESEND_API_KEY|o Resend recusou \((401|403)\)/.test(m)) return 'servidor'
  if (/^(cliente sem e-mail no cadastro|e-mail do cadastro é inválido|cliente não encontrado)/.test(m)) return 'cadastro'
  return 'envio'
}

/** O servidor não manda e-mail para ninguém (o conserto é um só, do sócio). */
export function falhaDoServidor(motivo: string | null | undefined): boolean {
  return !!motivo && donoDaFalha(motivo) === 'servidor'
}

export type DecisaoDeNovaTentativa =
  | { acao: 'tentar'; tom: TomDoEmail }
  /** A equipe precisa agir (corrigir o cadastro, ou ver o que o Resend recusa). */
  | { acao: 'alertar'; motivo: string }
  /** Nada sai para ninguém: a rotina para e avisa UMA vez, não fatura por fatura. */
  | { acao: 'servidor'; motivo: string }
  | { acao: 'nada'; motivo: string }

/**
 * Tentar de novo o e-mail de uma fatura? A rotina diária chama isto para
 * cada fatura com falha recente.
 *
 * `impedeAgora` é `porqueNaoTenta(temChave, emailDoCadastroHOJE)`: o
 * cadastro pode ter sido corrigido desde a falha — aí vale tentar — ou
 * continuar sem e-mail, e aí tentar de novo só encheria a trilha.
 * `hoje` é o dia do ESCRITÓRIO (YYYY-MM-DD).
 */
export function decidirNovaTentativa(e: {
  status: string
  situacao: SituacaoDoEmail | null
  agora: string
  hoje: string
  impedeAgora: string | null
  /** Débito em conta (ACH) a caminho: um "pague em Pagamentos" agora convida a pagar duas vezes. */
  achEmTransito?: boolean
}): DecisaoDeNovaTentativa {
  const s = e.situacao
  if (!s) return { acao: 'nada', motivo: 'nenhuma tentativa de e-mail registrada' }
  if (s.situacao === 'enviado') return { acao: 'nada', motivo: 'o e-mail já saiu' }
  if (!(STATUS_EM_ABERTO as readonly string[]).includes(e.status)) {
    return { acao: 'nada', motivo: 'a fatura não está em aberto' }
  }
  if (e.achEmTransito) return { acao: 'nada', motivo: 'débito em conta (ACH) a caminho' }
  const idadeMs = Date.parse(e.agora) - Date.parse(s.em)
  if (!(idadeMs <= JANELA_DIAS * 86_400_000)) {
    return { acao: 'nada', motivo: `a falha tem mais de ${JANELA_DIAS} dias — use Reenviar` }
  }
  // "Será debitado em 12/05 — não é preciso fazer nada", mandado em 12/09 com
  // a fatura ainda em aberto, é falso: o débito já foi tentado e não quitou.
  // Esse aviso perdeu a hora; o da falha é outro.
  if (s.tom === 'debito' && s.extras.debitoEm && s.extras.debitoEm < e.hoje) {
    return { acao: 'nada', motivo: `o aviso do débito de ${fmtUS(s.extras.debitoEm)} perdeu a hora` }
  }
  // Sem chave no servidor, nenhum e-mail sai: tentar só enche a trilha, e
  // avisar fatura por fatura esconderia que o conserto é UM (no Vercel).
  if (e.impedeAgora && donoDaFalha(e.impedeAgora) === 'servidor') return { acao: 'servidor', motivo: e.impedeAgora }
  if (e.impedeAgora) {
    return s.alertado ? { acao: 'nada', motivo: `equipe já avisada: ${e.impedeAgora}` }
      : { acao: 'alertar', motivo: e.impedeAgora }
  }
  if (s.falhasQueContam > LIMITE_DE_TENTATIVAS) {
    return s.alertado ? { acao: 'nada', motivo: 'tentativas esgotadas; equipe já avisada' }
      : { acao: 'alertar', motivo: `${s.falhasQueContam} tentativas sem sucesso: ${s.motivo || 'sem motivo registrado'}` }
  }
  return { acao: 'tentar', tom: s.tom }
}

/** O que impede tentar AGORA, com o cadastro de hoje. Reexporta a regra de sempre. */
export function impedimentoAgora(temChave: boolean, emailDoCadastro: string | null | undefined): string | null {
  return porqueNaoTenta(temChave, emailDoCadastro)
}

/** O dia do ESCRITÓRIO de um instante, em MM/DD/YYYY (às 21h de Malden, em UTC, já é amanhã). */
export function diaDoEnvio(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? '' : fmtUS(dataDaFirma(d))
}

/**
 * O que a lista de faturas mostra. O servidor manda pronto; a tela não
 * recalcula. `null` = não se sabe (não é "não saiu").
 */
export function rotuloDoEmail(s: SituacaoDoEmail | null): { ok: boolean; texto: string; titulo: string } | null {
  if (!s) return null
  const dia = diaDoEnvio(s.em)
  if (s.situacao === 'enviado') {
    return { ok: true, texto: `✉️ ${dia}`, titulo: `E-mail enviado em ${dia}` }
  }
  const tent = s.falhasSeguidas > 1 ? ` (${s.falhasSeguidas} tentativas, a última em ${dia})` : ` (${dia})`
  return {
    ok: false,
    texto: '⚠️ e-mail não saiu',
    titulo: `O e-mail não saiu${tent}: ${s.motivo || 'sem motivo registrado'}`,
  }
}
