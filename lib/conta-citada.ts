// lib/conta-citada.ts — quais contas a DESCRIÇÃO de uma transferência cita.
//
// Puro e sem import: o teste o carrega direto. O motor de classificação vive
// em dois arquivos (lib/apply-rules.ts e app/api/bookkeeping/categorize/route.ts),
// e cada um traz a MESMA expressão escrita no próprio corpo — a auditoria
// confere que o texto é idêntico ao daqui, como faz com PAGAMENTO_NO_CARTAO.
// Unificar o motor num módulo é dívida aceita, não decisão tomada.
//
// O extrato diz a outra ponta pelos 4 últimos dígitos, depois de uma
// indicação de conta: "CHK 7495", "SAV 9814", "Checking XXXXXX1741",
// "account ending in 3089", "...1741". O Cambridge Savings Bank escreve com
// UM X colado aos dígitos ("Transfer from Excelled Group Holding, Inc X2401"),
// e o motor exigia dois ou mais (XX1741): nenhuma transferência entre contas
// desse banco era reconhecida, e a conta de fora que ele cita também não
// entrava no aviso de "conta não cadastrada neste cliente".
//
// O que continua NÃO sendo conta: 4 dígitos seguidos de outro dígito (número
// de confirmação, "XXXXX32635"); e o X sozinho separado dos dígitos ("Inc X
// 2401") ou com letra ou dígito colado antes ("BOX1234", "TX1234", "1X2345"):
// ali ele é o fim de uma palavra, não a máscara do banco. A expressão só é
// consultada em descrição que diz "transfer to/from" (ou pagamento de
// cartão), e é isso que impede um "X1234" qualquer de virar transferência.
export const CONTA_CITADA = /(?:(?:chk|sav|checking|savings|acct|account|card|ending(?:\s+in)?|[x*•]{2,}|\.{3})\s*#?\s*|(?:^|[^a-z0-9])x)(\d{4})(?!\d)/gi

/** Os 4 dígitos de cada conta citada no texto, na ordem em que aparecem. */
export function contasCitadas(texto: unknown): string[] {
  // Expressão nova a cada chamada: com a bandeira g, a constante guardaria o
  // lastIndex entre chamadas, e a leitura seguinte começaria do meio.
  const re = new RegExp(CONTA_CITADA.source, CONTA_CITADA.flags)
  const t = String(texto ?? '')
  const achados: string[] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(t)) !== null) achados.push(m[1])
  return achados
}
