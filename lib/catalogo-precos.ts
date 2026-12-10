// lib/catalogo-precos.ts — quando um item do catálogo (pricing_items) conta
// como ATIVO, num lugar só.
//
// POR QUE ISTO EXISTE
// O catálogo era lido de três jeitos diferentes:
//
//   /api/pricing            (tela Preços, orçamentos)  — TODOS os itens
//   /api/billing/invoices   (a fatura)                 — só `active = true`
//   /api/plans              (contrato mensal)          — só `active = true`
//                           (hoje /api/billing/contratos, com FILTRO_ATIVO)
//
// E o POST de /api/pricing criava o item SEM gravar `active`. Quando a coluna
// não tem `default true`, o item nasce com `active` NULO: aparece na tela de
// Preços (que não filtra) e NÃO aparece na fatura (que exige `= true`). Para
// quem cadastrou, "a lista de serviços da fatura não atualiza" — o item está
// lá, só que invisível justamente onde ele seria usado.
//
// Duas coisas consertam isso e as duas estão feitas: o POST grava
// `active: true`, e quem lê trata NULO como ativo. Nulo aqui quer dizer
// "ninguém desativou", não "está desativado" — desativar é um ato, e ele
// grava `false`. A migração `sql/pricing-items-ativo-v1.sql` acerta as
// linhas que já nasceram nulas e põe o `default` na coluna.

/** Filtro PostgREST: ativo é `true` ou ainda não decidido (nulo). */
export const FILTRO_ATIVO = 'active.is.null,active.eq.true'

/** A mesma regra em memória: só `false` desativa. */
export function ehItemAtivo(active: unknown): boolean {
  return active !== false
}

// COMO O SERVIÇO APARECE NO SELETOR (decisão do sócio, 12/2026)
//
// O seletor de serviço da fatura e o do contrato mostravam o nome e o preço
// ("Declaração Empresa s/ Contrato · $750.00"). O sócio não quer o valor ali:
// o seletor mostra só o NOME. O preço não some do fluxo — escolher o serviço
// preenche o campo Preço ao lado, como antes, e é lá que ele se confere.
//
// O preço era também o que separava dois serviços de MESMO nome: o catálogo
// não exige nome único (`/api/pricing` não confere). Sem ele, as duas opções
// ficariam idênticas e escolher a certa seria sorte. Por isso o nome repetido
// ganha "(1 de 2)", "(2 de 2)" — TODOS os do grupo, não só o segundo, senão o
// primeiro parece único e ninguém desconfia. Repetido é o que o olho não
// separa: sem diferença de maiúscula, acento e espaço. O conserto de verdade
// é renomear na tela Preços; o número só impede a escolha às cegas até lá.

const nomeNoSeletor = (nome: unknown) => String(nome ?? '').replace(/\s+/g, ' ').trim() || '(sem nome)'
const chaveDoServico = (nome: string) =>
  nome.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()

/** O texto de cada serviço no seletor, na MESMA ordem e com o mesmo id: o
 *  nome, nunca o preço. A fatura e o contrato chamam esta função. */
export function rotulosDoCatalogo(servicos: readonly { id: string; nome?: unknown }[]): { id: string; rotulo: string }[] {
  const nomes = servicos.map(s => nomeNoSeletor(s?.nome))
  const quantos = new Map<string, number>()
  for (const n of nomes) quantos.set(chaveDoServico(n), (quantos.get(chaveDoServico(n)) || 0) + 1)
  const vistos = new Map<string, number>()
  return servicos.map((s, i) => {
    const chave = chaveDoServico(nomes[i])
    const total = quantos.get(chave) || 1
    if (total === 1) return { id: s.id, rotulo: nomes[i] }
    const k = (vistos.get(chave) || 0) + 1
    vistos.set(chave, k)
    return { id: s.id, rotulo: `${nomes[i]} (${k} de ${total})` }
  })
}
