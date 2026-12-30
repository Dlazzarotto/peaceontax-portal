// lib/apply-rules.ts — aplica as regras de categorização de um cliente
// às transações pending + auto (registro aprovado nunca é tocado).
// Usada automaticamente após sync do Plaid e importação de PDF,
// e pelo botão "Aplicar regras".

export async function applyRulesToClient(db: any, clientId: string): Promise<number> {
  // Non-profit: cada entidade tem projetos/fundos próprios — regras globais
  // do sistema NÃO se aplicam. Só valem as regras do próprio cliente.
  const { data: cli } = await db.from('clients')
    .select('business_kind').eq('id', clientId).maybeSingle()
  const soDoCliente = cli?.business_kind === 'nonprofit'

  let rq = db.from('bookkeeping_rules')
    .select('pattern, category, priority, client_id, direction, match_type, amount_op, amount_value, payee, account_id')
  rq = soDoCliente
    ? rq.eq('client_id', clientId)
    : rq.or(`client_id.eq.${clientId},client_id.is.null`)
  const { data: rulesRaw } = await rq.order('priority', { ascending: true })
  // Regra do próprio cliente vence a regra geral quando ambas casam
  const rules = (rulesRaw || []).slice().sort((a: any, b: any) =>
    (Number(a.priority) - Number(b.priority)) ||
    ((a.client_id ? 0 : 1) - (b.client_id ? 0 : 1)))
  if (!rules || rules.length === 0) return 0

  // Extratos de wire/ACH trazem metadados do banco que não são o comerciante:
  // "BNF BK:ITAU UNIBANCO", "ORIG BK:", "ID:XXXX", "TRN:", "PMT DET:".
  // Sem tirar isso, "BK:" casa com a regra do Burger King.
  const limparRuido = (d: string): string =>
    d.replace(/\b(bnf bk|orig bk|bnf|orig|id|trn|seq|fx|pmt det|ref|conf|confirmation)\s*[:#]\s*\S*/gi, ' ')
     .replace(/\s+/g, ' ')

  // Casamento por PALAVRA INTEIRA (não por pedaço).
  // "mobil" não pode casar dentro de "Mobilizat", nem "bk" dentro de "BKOFAMERICA".
  const escapar = (v: string) => v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const casaTexto = (desc: string, v: string, tipo: string): boolean => {
    if (!v) return false
    return tipo === 'starts_with'
      ? new RegExp('^' + escapar(v) + '([^a-z0-9]|$)', 'i').test(desc)
      : new RegExp('(^|[^a-z0-9])' + escapar(v) + '([^a-z0-9]|$)', 'i').test(desc)
  }

  const matches = (r: any, desc: string, amount: number, accountId: string | null): boolean => {
    if (r.account_id && r.account_id !== accountId) return false   // regra restrita a uma conta
    if (r.direction === 'in' && amount <= 0) return false
    if (r.direction === 'out' && amount >= 0) return false
    if (r.pattern) {
      // Fragmentos com 1-2 letras ("bk", "gp") casam com metadados do banco
      // e geram classificação errada — só valem com 3 caracteres ou mais.
      const variants = String(r.pattern).toLowerCase().split('|')
        .map((v: string) => v.trim()).filter((v: string) => v.length >= 3)
      const hit = variants.some((v: string) => casaTexto(desc, v, r.match_type))
      if (!hit) return false
    }
    if (r.amount_op) {
      const abs = Math.abs(amount), v = Number(r.amount_value)
      if (r.amount_op === 'gt' && !(abs > v)) return false
      if (r.amount_op === 'lt' && !(abs < v)) return false
      if (r.amount_op === 'eq' && Math.abs(abs - v) > 0.005) return false
    }
    return true
  }

  // Lê tudo em páginas (sem teto fixo) e em ordem estável
  const PAGINA = 1000
  const txs: any[] = []
  for (let inicio = 0; ; inicio += PAGINA) {
    const { data: pagina } = await db.from('bank_transactions')
      .select('id, description, amount, account_id, tx_date, transfer_match_id, status')
      .eq('client_id', clientId)
      .in('status', ['pending', 'auto'])
      .order('id', { ascending: true })
      .range(inicio, inicio + PAGINA - 1)
    if (!pagina || pagina.length === 0) break
    txs.push(...pagina)
    if (pagina.length < PAGINA) break
  }
  // O que se CONTA como reconhecido é quem saiu de "não reconhecida" agora. A
  // regra é reaplicada também a quem já estava reconhecido (o plano de contas
  // pode ter mudado), mas contar esses dizia "10574 reconhecidas pelas
  // regras" depois de 3.471 transações novas.
  const pendentes = new Set(txs.filter(t => t.status === 'pending').map(t => String(t.id)))

  // ── Transferências entre contas do próprio cliente ──
  // O extrato costuma dizer a conta na descrição:
  // "Online Banking transfer from CHK 7495" → a outra ponta é a conta ...7495.
  // Só conta ATIVA entra no motor. Conta inativa é conta JUNTADA a outra
  // (juntar_contas_bancarias é o único caminho que desativa): os lançamentos
  // foram todos para o destino, e ela fica só como histórico, com o nome de
  // antes, que muitas vezes era o defeito. Lida aqui, ela somava os 4 dígitos
  // e o nome de cartão dela aos da conta certa, e o motor, achando duas
  // contas com o mesmo final, não decidia: uma "... 1741" antiga juntada à
  // 3089 deixaria sem reconhecimento toda transferência para a 1741 de verdade.
  const { data: contasLidas } = await db.from('bank_accounts')
    .select('id, name, type, account_hint, active').eq('client_id', clientId)
  const contasCli = (contasLidas || []).filter((a: any) => a.active !== false)
  const tipoConta = new Map((contasCli || []).map((a: any) => [a.id, String(a.type || '').toLowerCase()]))

  // 4 dígitos só quando precedidos por indicação de conta — nunca de
  // números de confirmação (ex.: XXXXX32635 não vira conta).
  // SÓ é transferência quando o extrato diz literalmente "transfer to" ou
  // "transfer from" (ou pagamento de cartão citando um cartão cadastrado).
  // Nada de espelho por valor: valor igual em duas contas não prova nada.
  const sentidoTransferencia = (desc: string): 'to' | 'from' | 'card' | null => {
    const m = /(^|[^a-z])transfer(?:s|red)?[^a-z0-9]{1,3}(to|from)([^a-z]|$)/i.exec(desc)
    if (m) return m[2].toLowerCase() as 'to' | 'from'
    if (/(^|[^a-z])(payment|autopay|crcardpmt|pmt)([^a-z]|$)/i.test(desc)) return 'card'
    return null
  }

  const quatroDigitos = (texto: string): string[] => {
    const achados: string[] = []
    // O texto é o de CONTA_CITADA (lib/conta-citada.ts, que tem o teste), e a
    // auditoria confere: aceita o X sozinho colado aos dígitos, como o
    // Cambridge Savings Bank escreve ("Transfer from ... X1741").
    const re = /(?:(?:chk|sav|checking|savings|acct|account|card|ending(?:\s+in)?|[x*•]{2,}|\.{3})\s*#?\s*|(?:^|[^a-z0-9])x)(\d{4})(?!\d)/gi
    let m: RegExpExecArray | null
    while ((m = re.exec(texto)) !== null) achados.push(m[1])
    return achados
  }

  // TODOS os grupos de 4 dígitos do nome/apelido da conta — antes só o último
  // era considerado, então nomes com outro número depois do final da conta
  // (ano, sufixo) faziam o reconhecimento falhar.
  const digitosDaConta = new Map<string, string[]>()
  for (const a of (contasCli || []) as any[]) {
    const digs = String(`${a.name || ''} ${a.account_hint || ''}`).match(/(\d{4})(?!\d)/g)
    if (digs && digs.length) digitosDaConta.set(a.id, Array.from(new Set(digs)))
  }

  const dias = (a: string, b: string) =>
    Math.abs((new Date(a).getTime() - new Date(b).getTime()) / 86400000)

  const porValor = new Map<string, any[]>()
  for (const t of txs) {
    const k = Math.abs(Number(t.amount)).toFixed(2)
    if (!porValor.has(k)) porValor.set(k, [])
    porValor.get(k)!.push(t)
  }


  // Cartões costumam aparecer sem os 4 dígitos ("AMEX EPAYMENT ACH PMT").
  // Então casamos também pelo NOME do cartão cadastrado (Amex, Applecard...).
  const GENERICAS = new Set(['bank','america','american','credit','card','cards','visa','mastercard',
    'platinum','rewards','unlimited','cash','plus','savings','checking','union','federal','business',
    'gold','blue','preferred','signature','account','conta','cartao','cartão'])
  const nomesDeCartao = new Map<string, string[]>()
  for (const a of (contasCli || []) as any[]) {
    if (!/credit|card|cart/.test(String(a.type || '').toLowerCase())) continue
    const chaves = String(a.name || '').toLowerCase()
      .replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
      .filter((w: string) => w.length >= 4 && !GENERICAS.has(w) && !/^\d+$/.test(w))
    if (chaves.length) nomesDeCartao.set(a.id, chaves)
  }
  const cartaoCitado = (desc: string): string | null => {
    const d = desc.toLowerCase()
    const achados = Array.from(nomesDeCartao.entries())
      .filter(([, chaves]) => chaves.some((k: string) =>
        new RegExp('(^|[^a-z0-9])' + k + '([^a-z0-9]|$)', 'i').test(d)))
    return achados.length === 1 ? achados[0][0] : null
  }

  const contasDeFora = new Set<string>()
  const jaTransferencia = new Set<string>()
  let transferidas = 0
  // Conta só a ponta que era "não reconhecida". A ponta sem espelho (a outra
  // conta ainda não importada) fica sem `transfer_match_id` e é refeita a cada
  // rodada — contá-la de novo seria o mesmo inchaço, em menor escala.
  const contarSeEraPendente = (id: unknown) => { if (pendentes.has(String(id))) transferidas++ }

  // Se existe regra para a descrição (ex.: "Peace on Tax"), ela manda —
  // transferência não sobrepõe fornecedor identificado.
  const temRegra = new Set<string>()
  for (const t of txs) {
    const d = limparRuido(String(t.description).toLowerCase())
    if (rules.find((r: any) => matches(r, d, Number(t.amount), t.account_id || null))) temRegra.add(t.id)
  }

  for (const t of txs) {
    if (jaTransferencia.has(t.id) || t.transfer_match_id) continue   // cartão/conta cadastrada vence a regra
    if (!sentidoTransferencia(String(t.description))) continue
    const tokens = quatroDigitos(String(t.description))
    let conta: any = null

    if (tokens.length === 0) {
      // Sem os 4 dígitos: pagamento de cartão citando a bandeira/nome cadastrado
      const idCartao = cartaoCitado(String(t.description))
      if (!idCartao || idCartao === t.account_id) continue
      conta = (contasCli || []).find((a: any) => a.id === idCartao)
      if (!conta) continue
    } else {
      const alvos = (contasCli || []).filter((a: any) =>
        a.id !== t.account_id &&
        (digitosDaConta.get(a.id) || []).some((d: string) => tokens.includes(d)))
      if (alvos.length === 0) {
        // Cita uma conta que NÃO é deste cliente: não é movimentação interna.
        for (const d of tokens) contasDeFora.add(d)
        continue
      }
      if (alvos.length !== 1) continue
      conta = alvos[0]
    }

    const ehCartao = /credit|card|cart/.test(
      String(tipoConta.get(t.account_id) || '') + ' ' + String(tipoConta.get(conta.id) || ''))
    // "payment ..." só conta como transferência se a conta citada for um cartão
    if (sentidoTransferencia(String(t.description)) === 'card' && !ehCartao) continue
    const base = {
      category: ehCartao ? 'Credit Card Payment' : 'Transfer',
      category_confidence: 100, categorized_by: 'rule',
      status: 'auto', updated_at: new Date().toISOString(),
    }

    const espelho = (porValor.get(Math.abs(Number(t.amount)).toFixed(2)) || []).find((o: any) =>
      o.id !== t.id && !jaTransferencia.has(o.id) && !o.transfer_match_id &&
      o.account_id === conta.id &&
      Math.abs(Number(o.amount) + Number(t.amount)) < 0.005 &&
      dias(o.tx_date, t.tx_date) <= 7)

    const { error: e1 } = await db.from('bank_transactions').update({
      ...base,
      counterparty_account_id: conta.id,
      ...(espelho ? { transfer_match_id: espelho.id } : {}),
    }).eq('id', t.id)
    if (e1) continue
    jaTransferencia.add(t.id); contarSeEraPendente(t.id)

    if (espelho) {
      await db.from('bank_transactions').update({
        ...base, transfer_match_id: t.id, counterparty_account_id: t.account_id,
      }).eq('id', espelho.id)
      jaTransferencia.add(espelho.id); contarSeEraPendente(espelho.id)
    }
  }


  // ── Pagamento DENTRO do cartão de crédito ──
  // Na fatura, o pagamento recebido ("PAYMENT - THANK YOU") é quitação de
  // dívida, nunca receita. A despesa real são as COMPRAS do cartão.
  const ehPagamentoNoCartao = (desc: string, amount: number, contaId: string | null): boolean => {
    if (amount <= 0) return false
    if (!/credit|card|cart/.test(String(tipoConta.get(contaId || '') || ''))) return false
    return /(^|[^a-z])(payment|pmt|autopay|crcardpmt)([^a-z]|$)|thank you/i.test(desc)
  }

  for (const t of txs) {
    if (jaTransferencia.has(t.id) || t.transfer_match_id) continue
    if (!ehPagamentoNoCartao(String(t.description), Number(t.amount), t.account_id)) continue

    // Procura a saída correspondente na conta corrente (mesma quantia, até 7 dias)
    const espelhoCC = (porValor.get(Math.abs(Number(t.amount)).toFixed(2)) || []).find((o: any) =>
      o.id !== t.id && !jaTransferencia.has(o.id) && !o.transfer_match_id &&
      o.account_id && o.account_id !== t.account_id &&
      Math.abs(Number(o.amount) + Number(t.amount)) < 0.005 &&
      dias(o.tx_date, t.tx_date) <= 7)

    const base = {
      category: 'Credit Card Payment', category_confidence: 100,
      categorized_by: 'rule', status: 'auto', updated_at: new Date().toISOString(),
    }
    const { error: ec } = await db.from('bank_transactions').update({
      ...base,
      ...(espelhoCC ? { transfer_match_id: espelhoCC.id, counterparty_account_id: espelhoCC.account_id } : {}),
    }).eq('id', t.id)
    if (ec) continue
    jaTransferencia.add(t.id); contarSeEraPendente(t.id)

    if (espelhoCC) {
      await db.from('bank_transactions').update({
        ...base, transfer_match_id: t.id, counterparty_account_id: t.account_id,
      }).eq('id', espelhoCC.id)
      jaTransferencia.add(espelhoCC.id); contarSeEraPendente(espelhoCC.id)
    }
  }

  // Agrupa por categoria+payee e grava em lote (evita 1 UPDATE por lançamento)
  const lotes = new Map<string, { category: string; payee: string | null; ids: string[] }>()
  for (const tx of txs) {
    if (jaTransferencia.has(tx.id)) continue   // já resolvida como transferência
    const desc = limparRuido(String(tx.description).toLowerCase())
    const rule = rules.find((r: any) => matches(r, desc, Number(tx.amount), tx.account_id || null))
    if (!rule) continue
    const chave = `${rule.category}||${rule.payee || ''}`
    const grupo = lotes.get(chave) || { category: rule.category as string, payee: (rule.payee || null) as string | null, ids: [] as string[] }
    grupo.ids.push(tx.id)
    lotes.set(chave, grupo)
  }

  let applied = 0
  for (const grupo of Array.from(lotes.values())) {
    const upd: Record<string, unknown> = {
      category: grupo.category, category_confidence: 100,
      categorized_by: 'rule', status: 'auto',
      updated_at: new Date().toISOString(),
    }
    if (grupo.payee) upd.payee = grupo.payee
    // Lotes de 100: o `in (ids)` vai na URL, e 400 uuids são ~16 KB — o
    // gateway recusa por volta disso (a conciliação perdia o lote de 500), e
    // o erro aqui só deixa de contar: a regra não se aplicava, calada.
    for (let i = 0; i < grupo.ids.length; i += 100) {
      const fatia = grupo.ids.slice(i, i + 100)
      const { error } = await db.from('bank_transactions').update(upd).in('id', fatia)
      if (!error) applied += fatia.filter(id => pendentes.has(String(id))).length
    }
  }
  // Só quem era "não reconhecida": pela regra + como ponta de transferência.
  return applied + transferidas
}
