// lib/final-da-conta.ts
//
// O FINAL de uma conta — os últimos 4 dígitos, como o banco escreve
// ("...2493", "(2493)", "- 2493 - 1") — e o que a importação faz com ele:
//   · sugerir a conta que o NOME DO ARQUIVO cita ("Discover-Statement-…-2493.pdf");
//   · segurar a CONTA NOVA que repete o final de uma existente;
//   · apontar as contas cadastradas em dobro (o aviso do Banking).
//
// Por que existe: a Activation Church ficou com TRÊS cartões 2493 ("Discover
// ...2493", "Discover IT Card ...2493" e o do Plaid, "Capital One Discover it
// ...2493") e duas contas 8301. Os importadores criavam conta sozinhos — o PDF
// pelo nome que a IA lia, o CSV e o QuickBooks com a opção "conta nova" já
// escolhida — e a única trava era o nome IDÊNTICO, que nomes diferentes da
// mesma conta passam.
//
// Não é o motor. O motor (`digitosDaConta` em lib/apply-rules.ts e no
// categorize) pergunta "quais contas esta DESCRIÇÃO cita?" e usa TODOS os
// grupos de 4 dígitos do nome. Aqui a pergunta é a IDENTIDADE da conta: um
// final só, o último grupo de EXATAMENTE 4 dígitos ("12M ...5412" dá 5412; a
// data "20251226" de um arquivo não é final de conta nenhuma).
//
// Puro, sem import: a rota e a tela chamam as mesmas funções, e o teste
// importa daqui. Sem lookbehind na expressão: navegador antigo não o conhece e
// a tela inteira deixaria de carregar.

/** Os grupos de EXATAMENTE 4 dígitos do texto, na ordem. */
function gruposDeQuatro(texto: unknown): string[] {
  const s = String(texto ?? '')
  const achados: string[] = []
  const re = /(?:^|\D)(\d{4})(?=\D|$)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(s)) !== null) {
    achados.push(m[1])
    re.lastIndex = m.index + m[0].length   // a próxima busca começa no separador seguinte
  }
  return achados
}

/** O final da conta: o último grupo de exatamente 4 dígitos do nome. Sem ele, null. */
export function finalDaConta(nome: unknown): string | null {
  const gs = gruposDeQuatro(nome)
  return gs.length ? gs[gs.length - 1] : null
}

export interface ContaComNome {
  id: string
  name: string
  type?: string | null
  /** Ausente conta como ativa. */
  active?: boolean | null
}

const ativa = (c: ContaComNome) => c.active !== false

/** As contas ATIVAS com o mesmo final de `nome` — a conta nova que se quer criar. */
export function contasComOMesmoFinal<T extends ContaComNome>(nome: unknown, contas: readonly T[]): T[] {
  const f = finalDaConta(nome)
  if (!f) return []
  return contas.filter(c => ativa(c) && finalDaConta(c.name) === f)
}

/** Contas ATIVAS que repetem o final (duas ou mais): a mesma conta cadastrada duas vezes, quase sempre. */
export function gruposComOMesmoFinal<T extends ContaComNome>(contas: readonly T[]): { final: string; contas: T[] }[] {
  const m = new Map<string, T[]>()
  for (const c of contas) {
    if (!ativa(c)) continue
    const f = finalDaConta(c.name)
    if (!f) continue
    const lista = m.get(f)
    if (lista) lista.push(c)
    else m.set(f, [c])
  }
  return Array.from(m.entries())
    .filter(([, l]) => l.length > 1)
    .map(([final, l]) => ({ final, contas: l }))
    .sort((a, b) => (a.final < b.final ? -1 : a.final > b.final ? 1 : 0))
}

/**
 * A conta que o NOME DO ARQUIVO cita pelo final — só quando é UMA e só uma.
 * "Discover-Statement-20251226-2493.pdf" cita 2493; "…-20250126.pdf" não cita
 * nada (a data tem 8 dígitos). Duas contas com o mesmo final, ou dois finais
 * citados que batem com contas diferentes: não sugere — escolher no escuro é
 * pior que pedir.
 */
export function contaPeloArquivo<T extends ContaComNome>(arquivo: unknown, contas: readonly T[]): { conta: T; final: string } | null {
  const citados = new Set(gruposDeQuatro(arquivo))
  if (!citados.size) return null
  const achadas = contas.filter(c => {
    const f = finalDaConta(c.name)
    return ativa(c) && !!f && citados.has(f)
  })
  return achadas.length === 1 ? { conta: achadas[0], final: finalDaConta(achadas[0].name) as string } : null
}

const chaveDoNome = (s: unknown) => String(s ?? '').toLowerCase().replace(/\s+/g, ' ').trim()

export type DecisaoDaContaNova =
  | { ok: true }
  | { ok: false; motivo: 'nome_repetido' | 'mesmo_final'; mensagem: string; contas: { id: string; name: string }[] }

/**
 * Pode nascer uma conta com este nome? A mesma regra na rota (que trava) e na
 * tela (que avisa antes):
 *   · nome igual a uma existente, ativa ou não (sem diferença de maiúscula e de
 *     espaço): recusa — é a mesma conta, e o banco só admite um nome por cliente;
 *   · mesmo FINAL de uma conta ativa: recusa, apontando a existente — a não ser
 *     que quem importa confirme que é OUTRA conta (dois bancos podem dar o mesmo
 *     final; é raro, e por isso pede um ato, não um padrão).
 */
export function decidirContaNova(nome: string, existentes: readonly ContaComNome[], outraConfirmada: boolean): DecisaoDaContaNova {
  const igual = existentes.find(c => chaveDoNome(c.name) === chaveDoNome(nome))
  if (igual) {
    return {
      ok: false, motivo: 'nome_repetido', contas: [{ id: igual.id, name: igual.name }],
      mensagem: igual.active === false
        ? `Já existe a conta "${igual.name}" neste cliente, desativada (foi juntada a outra). Escolha na lista a conta em que ela foi juntada, ou dê outro nome.`
        : `Já existe a conta "${igual.name}" neste cliente — escolha-a na lista em vez de criar outra.`,
    }
  }
  if (outraConfirmada) return { ok: true }
  const iguais = contasComOMesmoFinal(nome, existentes)
  if (!iguais.length) return { ok: true }
  return {
    ok: false, motivo: 'mesmo_final', contas: iguais.map(c => ({ id: c.id, name: c.name })),
    mensagem: avisoDeMesmoFinal(nome, iguais),
  }
}

/** O texto do mesmo final — a tela mostra o MESMO que a rota recusaria. */
export function avisoDeMesmoFinal(nome: string, iguais: readonly ContaComNome[]): string {
  const f = finalDaConta(nome)
  const lista = iguais.map(c => `"${c.name}"`).join(', ')
  return `Já existe ${iguais.length === 1 ? 'a conta' : 'as contas'} ${lista} com o final ${f}. `
    + 'Conta nova com o mesmo final é, quase sempre, a mesma conta cadastrada duas vezes: escolha a existente na lista. '
    + 'Se for mesmo outra conta, marque "É outra conta, com o mesmo final".'
}
