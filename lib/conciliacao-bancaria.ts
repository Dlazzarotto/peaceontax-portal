// lib/conciliacao-bancaria.ts — a conta da conciliação bancária, num lugar só.
//
// A tela e a rota calculavam a diferença cada uma do seu jeito. A tela somava
// a lista que tinha carregado. A rota pedia ao banco os marcados PELOS IDS, numa
// URL só — e com um ano de conta corrente de empresa (965 lançamentos, cada id
// com 36 caracteres) o pedido passava do tamanho que o Supabase aceita, a
// consulta falhava, o erro era ignorado e a soma virava ZERO. A tela mostrava
// "diferença ✓ 0.00" e a rota recusava "Ainda há diferença de $3635.15" — que
// era só saldo inicial menos saldo final.
//
// Agora as duas chamam `apurarConciliacao`, e a rota lê os elegíveis pelo
// FILTRO (conta, data, situação), paginado, sem lista de ids na URL. Marcado
// que não está entre os elegíveis (apagado, devolvido à fila, já numa
// conciliação fechada) não é somado em silêncio nem ignorado: vem em
// `naoElegiveis`, e a rota recusa dizendo para carregar de novo.
//
// Tudo em CENTAVOS: são centenas de valores somados, e `fecha` compara com
// zero exato, não com uma tolerância em dólar.

import { ehCartao } from './tipo-de-conta.ts'

export interface LancamentoDaConciliacao { id: string; amount: number | string | null }

export interface ApuracaoDaConciliacao {
  /** Soma das entradas marcadas (positiva), em dólar. */
  entradas: number
  /** Soma das saídas marcadas (negativa), em dólar. */
  saidas: number
  qtdEntradas: number
  qtdSaidas: number
  /** entradas + saídas: o que os marcados movem no saldo. */
  total: number
  /** saldo inicial + total. */
  saldoCalculado: number
  /** saldo inicial + total − saldo final. Zero fecha. */
  diferenca: number
  fecha: boolean
  /** Ids marcados que não estão entre os elegíveis. */
  naoElegiveis: string[]
}

const centavos = (v: unknown): number => {
  const n = Math.round(Number(v) * 100)
  return Number.isFinite(n) ? n : 0
}
const dolares = (c: number) => c / 100

export function apurarConciliacao(p: {
  saldoInicial: unknown
  saldoFinal: unknown
  elegiveis: LancamentoDaConciliacao[]
  marcados: Iterable<string>
}): ApuracaoDaConciliacao {
  const porId = new Map<string, LancamentoDaConciliacao>()
  for (const t of p.elegiveis || []) porId.set(String(t.id), t)

  let entradas = 0, saidas = 0, qtdEntradas = 0, qtdSaidas = 0
  const vistos = new Set<string>()
  const naoElegiveis: string[] = []
  for (const bruto of Array.from(p.marcados || [])) {
    const id = String(bruto)
    if (vistos.has(id)) continue          // o mesmo id duas vezes conta uma
    vistos.add(id)
    const t = porId.get(id)
    if (!t) { naoElegiveis.push(id); continue }
    const c = centavos(t.amount)
    if (c > 0) { entradas += c; qtdEntradas++ }
    else if (c < 0) { saidas += c; qtdSaidas++ }
  }

  const total = entradas + saidas
  const saldoCalculado = centavos(p.saldoInicial) + total
  const diferenca = saldoCalculado - centavos(p.saldoFinal)
  return {
    entradas: dolares(entradas), saidas: dolares(saidas), qtdEntradas, qtdSaidas,
    total: dolares(total), saldoCalculado: dolares(saldoCalculado),
    diferenca: dolares(diferenca), fecha: diferenca === 0,
    naoElegiveis,
  }
}

/**
 * Lotes para gravar a marca nos lançamentos. O `update ... in (ids)` vai na
 * URL; 100 ids de 36 caracteres dão ~3,8 KB, longe do limite do gateway — o
 * lote de 500 da primeira versão passava de 18 KB.
 */
export const LOTE_DA_MARCACAO = 100

export function emLotes<T>(itens: T[], tamanho = LOTE_DA_MARCACAO): T[][] {
  const lotes: T[][] = []
  for (let i = 0; i < itens.length; i += tamanho) lotes.push(itens.slice(i, i + tamanho))
  return lotes
}

// ── O que a rota devolve à tela ─────────────────────────────────────────────
//
// Depois do PR que passou a ler TODOS os elegíveis, a tela parou de carregar.
// Duas causas, as duas reproduzidas, e nenhuma delas dava para ver de fora:
//
// 1. `bank_reconciliations` nasceu no PAINEL do Supabase, não num `.sql`. O
//    histórico pedia colunas por nome (`completed_at`, `cleared_count`…), e a
//    versão antiga IGNORAVA o erro — se faltasse uma, o histórico vinha vazio
//    e os lançamentos apareciam do mesmo jeito. A nova passou a conferir o erro
//    (certo) ANTES de ler os lançamentos (errado): uma coluna que o painel não
//    criou derrubava a tela inteira. Agora o histórico é `select('*')`, que não
//    depende de coluna nenhuma, e `normalizarConciliacao` lê o que vier.
//
// 2. O volume. O `.limit(5000)` antigo parava em mil (o teto do PostgREST) e a
//    resposta era pequena por acidente. Lendo tudo, uma conta com anos de
//    extrato devolve megabytes — e a Vercel recusa resposta acima de 4,5 MB
//    com uma PÁGINA de erro, que a tela tentava ler como JSON. Agora: o filtro
//    "ainda não conciliado" vai na CONSULTA (antes vinha tudo e se filtrava
//    aqui), só as colunas que a tela mostra, e um teto com mensagem que diz o
//    que fazer, no lugar de uma falha que ninguém entende.

/** 'YYYY-MM-DD' do que o banco devolveu (`date` ou `timestamptz`), ou null. */
export function dataISO(v: unknown): string | null {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(v ?? ''))
  return m ? m[1] : null
}

export interface ConciliacaoDaConta {
  id: string
  statement_date: string | null
  beginning_balance: number | null
  ending_balance: number | null
  cleared_count: number | null
  status: string
  completed_at: string | null
}

const numeroOuNulo = (v: unknown): number | null => {
  if (v === null || v === undefined || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/**
 * Uma linha de `bank_reconciliations` lida com `select('*')`, no formato da
 * tela. Coluna que o banco não tem vira null — nunca derruba a leitura. A
 * data vem cortada em 'YYYY-MM-DD': se o painel criou a coluna como
 * `timestamptz`, o valor chegava '2026-10-31T00:00:00+00:00', o campo de data
 * da tela ficava em branco e a rota recusava a data.
 */
export function normalizarConciliacao(r: any): ConciliacaoDaConta {
  return {
    id: String(r?.id ?? ''),
    statement_date: dataISO(r?.statement_date),
    beginning_balance: numeroOuNulo(r?.beginning_balance),
    ending_balance: numeroOuNulo(r?.ending_balance),
    cleared_count: numeroOuNulo(r?.cleared_count),
    status: String(r?.status ?? ''),
    completed_at: r?.completed_at ? String(r.completed_at) : null,
  }
}

/**
 * Os livres e os da conciliação em andamento, numa lista só: sem repetir id e
 * na ordem da tela (data, depois id — a mesma do banco, para a lista não mudar
 * de ordem entre um carregamento e outro).
 */
export function juntarElegiveis<T extends { id: unknown; tx_date?: unknown }>(...listas: (T[] | null | undefined)[]): T[] {
  const porId = new Map<string, T>()
  for (const lista of listas) for (const t of lista || []) {
    const id = String(t.id)
    if (!porId.has(id)) porId.set(id, t)
  }
  return Array.from(porId.values()).sort((a, b) => {
    const da = String(a.tx_date ?? ''), db = String(b.tx_date ?? '')
    if (da !== db) return da < db ? -1 : 1
    const ia = String(a.id), ib = String(b.id)
    return ia < ib ? -1 : ia > ib ? 1 : 0
  })
}

/**
 * Quanto da descrição vai para a tela. Ela mostra 70 caracteres; a descrição
 * do extrato de banco chega a 300 ("ORIG CO NAME:… TRACE#:… IND ID:…") e era
 * o que mais pesava na resposta. A descrição inteira continua no Banking.
 */
export const DESCRICAO_NA_TELA = 100

/** A linha como vai para a tela: a descrição cortada, o resto como veio. */
export function linhaParaATela<T extends { description?: unknown }>(t: T): T {
  const d = t.description == null ? t.description : String(t.description)
  return typeof d === 'string' && d.length > DESCRICAO_NA_TELA ? { ...t, description: d.slice(0, DESCRICAO_NA_TELA) } : t
}

/**
 * Teto do corpo da resposta, em bytes. A Vercel recusa acima de 4,5 MB
 * (FUNCTION_PAYLOAD_TOO_LARGE); a folga é para o que não é lançamento.
 */
export const TETO_DA_RESPOSTA = 4_000_000

/**
 * Acima disto nem se lê: seriam dezenas de idas ao banco para recusar no fim.
 * Medido na tela, em produção: 12 mil linhas aparecem em ~3 s; o teto de bytes
 * acima é quem segura de verdade (descrição comprida pesa mais).
 */
export const TETO_DE_LANCAMENTOS = 15_000

const fmtData = (iso: string) => {
  const [y, m, d] = String(iso).slice(0, 10).split('-')
  return y && m && d ? `${m}/${d}/${y}` : String(iso)
}

/**
 * A recusa por volume diz quantos são e o que fazer. Conciliar é por EXTRATO:
 * escolher como data final a do primeiro extrato ainda não conciliado traz só
 * o que vai até ele, e cada conciliação fechada tira os seus da lista.
 */
export function mensagemDeExcesso(total: number, statementDate: string): string {
  const qtd = Number.isFinite(total) && total > 0 ? total.toLocaleString('pt-BR') : 'muitos'
  return `Esta conta tem ${qtd} lançamentos aprovados e ainda não conciliados até ${fmtData(statementDate)} — `
    + 'mais do que dá para trazer de uma vez. Concilie por partes: use como data final a do primeiro extrato '
    + 'que ainda não foi conciliado, feche essa conciliação e siga para o extrato seguinte.'
}

// ── Gravar sem as colunas que o painel não criou ───────────────────────────
//
// A tabela nasceu no painel, e o que a rota grava (`completed_at`, `difference`,
// `created_by`…) pode não estar lá. Sem isto, "Concluir" falhava por causa de
// uma coluna informativa. Só se dispensa coluna OPCIONAL: sem as essenciais a
// conciliação não existe, e aí é erro mesmo. Quem chama recebe a lista do que
// ficou de fora e AVISA (rodar sql/conciliacao-bancaria-v1.sql) — tolerar não é
// esconder.

/** Sem estes campos a conciliação não existe: faltar um é erro, não "sem a coluna". */
export const CAMPOS_ESSENCIAIS = ['client_id', 'account_id', 'statement_date', 'beginning_balance', 'ending_balance', 'status']

export async function gravarSemColunasAusentes<R>(
  campos: Record<string, unknown>,
  grava: (c: Record<string, unknown>) => PromiseLike<{ data: R | null; error: any }>,
  colunaAusente: (e: any) => string | null,
  essenciais: string[] = CAMPOS_ESSENCIAIS,
): Promise<{ data: R | null; error: any; semColuna: string[] }> {
  let atuais: Record<string, unknown> = { ...campos }
  const semColuna: string[] = []
  // Cada volta tira UMA coluna; mais voltas do que campos seria laço sem fim.
  for (let volta = 0; volta <= Object.keys(campos).length; volta++) {
    // Sobrou nada para gravar (o único campo era opcional e o banco não o
    // tem): não há escrita a fazer — gravar `{}` seria pedir erro.
    if (!Object.keys(atuais).length) return { data: null, error: null, semColuna }
    const { data, error } = await grava(atuais)
    if (!error) return { data, error: null, semColuna }
    const col = colunaAusente(error)
    if (!col || !(col in atuais) || essenciais.includes(col)) return { data: null, error, semColuna }
    semColuna.push(col)
    const resto = { ...atuais }
    delete resto[col]
    atuais = resto
  }
  return { data: null, error: { message: 'colunas demais faltando em bank_reconciliations' }, semColuna }
}

/** O aviso que acompanha a gravação feita sem alguma coluna. */
export function avisoDeColunas(semColuna: string[]): string | null {
  if (!semColuna.length) return null
  return `Gravado sem ${semColuna.join(', ')}: o banco ainda não tem ${semColuna.length > 1 ? 'essas colunas' : 'essa coluna'}. `
    + 'Rode a migração sql/conciliacao-bancaria-v1.sql.'
}

/**
 * O sinal em que a pessoa DIGITA o saldo do extrato. Na fatura do cartão a
 * dívida aparece como número POSITIVO, mas o livro grava a compra negativa e o
 * pagamento positivo — e a conta da conciliação (saldo inicial + lançamentos =
 * saldo final) é feita no sinal do livro. Sem converter, o saldo do cartão
 * tinha de ser digitado NEGATIVO para fechar; e no cartão sem lançamento no
 * mês (a Capital One só entrega 90 dias de histórico ao Plaid) a conciliação
 * fechava com qualquer sinal — digitado como na fatura, o Balanço leria a
 * dívida invertida. A tela multiplica por este sinal na ida e na volta; o
 * banco continua gravando no sinal do livro, e o servidor não muda.
 */
export function sinalDoExtrato(tipoDaConta: unknown): 1 | -1 {
  return ehCartao(tipoDaConta) ? -1 : 1
}

/**
 * O que existe na conta até a data do extrato — para a tela dizer POR QUE a
 * lista ficou vazia. Lista vazia sem explicação é uma afirmação falsa: "Nenhum
 * lançamento aprovado nesta conta até a data informada" fez a equipe concluir
 * que não houve movimento numa conta (Activated Youth) com 80 lançamentos.
 * Conferido em produção: os 80 estavam aprovados e livres — a data final era
 * ANTERIOR ao primeiro lançamento da conta no sistema (05/27/2025: o histórico
 * pela conexão começa ali), e o extrato daquele mês tinha movimento que nunca
 * chegou. Quatro causas dão a MESMA lista vazia e pedem coisas diferentes:
 *  · não aprovados (🔵 Reconhecidas / 🟠 Não reconhecidas): a conciliação só
 *    usa o 📖 Registro — aprovar e carregar de novo;
 *  · já numa conciliação concluída — a de uma data POSTERIOR é o caso traiçoeiro:
 *    conciliar 12/2025 depois de já ter conciliado 10/2026 não acha nada, e o
 *    saldo inicial sugerido vem da de 10/2026;
 *  · excluídos (🚫 Excluídas);
 *  · nada até a data, mas a conta tem lançamentos DEPOIS dela: o histórico no
 *    sistema começa depois — o que veio antes se importa pelos extratos.
 */
export interface ComposicaoDaLista {
  /** o que a tela lista: aprovados livres e os da conciliação em andamento */
  elegiveis: number
  /** pending/auto até a data: ainda fora do Registro */
  naoAprovados: number
  /** aprovados até a data que já estão noutra conciliação */
  jaConciliados: number
  /** data (YYYY-MM-DD) da conciliação que guarda o mais recente deles */
  conciliadosEm: string | null
  /** excluídos até a data */
  excluidos: number
  /** o primeiro lançamento da conta DEPOIS da data (YYYY-MM-DD): onde o histórico no sistema começa */
  primeiroDepois: string | null
}

const mmddyyyyDe = (d: string | null | undefined): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d ?? ''))
  return m ? `${m[2]}/${m[3]}/${m[1]}` : String(d ?? '')
}

/** O dia anterior (YYYY-MM-DD), para o recorte "até" da importação. Dia torto sai como veio. */
const vesperaDe = (d: string): string => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(d)
  return m ? new Date(Date.UTC(+m[1], +m[2] - 1, +m[3] - 1)).toISOString().slice(0, 10) : d
}

/**
 * Null quando há o que listar; senão, o título, o que fazer em cada caso e se
 * a conta TEM lançamentos no sistema (a tela destaca: é o caso que parecia
 * "não houve movimento").
 */
export function explicacaoDaListaVazia(c: ComposicaoDaLista, data: string): { titulo: string; itens: string[]; comMovimento: boolean } | null {
  if (c.elegiveis > 0) return null
  const ate = mmddyyyyDe(data)
  const itens: string[] = []
  if (c.naoAprovados > 0) {
    const um = c.naoAprovados === 1
    itens.push(`${c.naoAprovados} ${um ? 'lançamento ainda não foi aprovado — está' : 'lançamentos ainda não foram aprovados — estão'} no Banking, `
      + 'em 🔵 Reconhecidas ou 🟠 Não reconhecidas. A conciliação só usa o que já está no 📖 Registro: aprove e carregue de novo.')
  }
  if (c.jaConciliados > 0) {
    const um = c.jaConciliados === 1
    const onde = c.conciliadosEm ? `na conciliação de ${mmddyyyyDe(c.conciliadosEm)}` : 'numa conciliação concluída'
    let frase = `${c.jaConciliados} ${um ? 'lançamento já está' : 'lançamentos já estão'} ${onde} (em 📚 Conciliações desta conta).`
    if (c.conciliadosEm && c.conciliadosEm > data) {
      frase += ` Para registrar o saldo de ${ate} sem desfazer aquela, digite o saldo do extrato desta data nos dois campos `
        + `e conclua; para conciliar em ordem, reabra a de ${mmddyyyyDe(c.conciliadosEm)}.`
    }
    itens.push(frase)
  }
  if (c.excluidos > 0) {
    itens.push(`${c.excluidos} ${c.excluidos === 1 ? 'lançamento foi excluído' : 'lançamentos foram excluídos'} (🚫 Excluídas) — `
      + 'não entram na conciliação nem no Balanço.')
  }
  if (!itens.length && c.primeiroDepois) {
    const primeiro = mmddyyyyDe(c.primeiroDepois)
    return {
      titulo: `Nenhum lançamento desta conta até ${ate} — o primeiro no sistema é de ${primeiro}.`,
      itens: [`O que o extrato mostra antes de ${primeiro} não chegou ao sistema: a conexão com o banco traz só parte do histórico, `
        + 'conforme o banco, ou os extratos anteriores não foram importados. Importe os extratos desses meses nesta mesma conta '
        + `— no CSV, com o recorte "até ${mmddyyyyDe(vesperaDe(c.primeiroDepois))}" — e carregue de novo.`],
      comMovimento: true,
    }
  }
  if (!itens.length) {
    return {
      titulo: `Nenhum lançamento desta conta até ${ate}.`,
      itens: ['Se o extrato mostra movimento, ele ainda não chegou ao sistema — confira a conexão do banco ou importe o extrato.'],
      comMovimento: false,
    }
  }
  return { titulo: `Nada para conciliar até ${ate} — mas a conta tem lançamentos:`, itens, comMovimento: true }
}
