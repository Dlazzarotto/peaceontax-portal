// GET /api/bookkeeping/vendors?clientId=...&from=YYYY-MM-DD&to=YYYY-MM-DD[&report=vendors|1099]
//   (ou year=YYYY, como sempre aceitou — lib/periodo-relatorio.ts converte)
// Relatório por fornecedor (payee): total pago, nº de transações, categorias.
// Com report=1099, a lista do 1099: TODA despesa paga nas contas que o sócio
// marcou no plano de contas (botão do 1099, `bookkeeping_categories.form_1099`),
// por prestador e por formulário, contra o limite DO ANO. Quem decide é
// lib/relatorio-1099.ts: limite 600 até 2025 e 2000 a partir de 2026; o que
// saiu da conta bancária entra, inclusive PayPal/Venmo/Cash App (decisão do
// sócio: a transferência pessoal não tem 1099-K), e o cartão de crédito fica
// fora (vai no 1099-K); grafias do mesmo prestador somadas juntas. A linha
// mostra o que veio por plataforma, porque o pagamento a perfil de negócio
// ("goods & services") vai no 1099-K e o extrato não diz qual foi.
// O 1099 é por ANO-CALENDÁRIO: período livre vira o ano do fim dele, e o
// relatório diz qual.
//
// Todo texto que vem do banco sai escapado: o payee nasce da descrição do
// extrato e o nome do cliente é digitado por ele no aceite do convite.
//
// CADA LINHA ABRE O QUE A COMPÕE (decisão do sócio, 12/2026: "todos os
// relatórios clicáveis"): o payee, o cliente, o prestador do 1099 e os avisos
// com valor (sem payee, cartão) levam a /api/bookkeeping/vendors/detalhe. A
// conta é de lib/relatorio-fornecedores.ts (e do 1099, lib/relatorio-1099.ts),
// e a leitura de lib/relatorio-fornecedores-servidor.ts — o detalhe lê e conta
// pelos mesmos, então a soma dele é o número da linha.

import { NextRequest, NextResponse } from 'next/server'
import { barraDoRelatorio, escaparHtml, META_RELATORIO, voltarDosRelatoriosContabeis } from '@/lib/relatorio-barra'
import { idDaFirma } from '@/lib/caixa-firma'
import { apurar1099, FORMULARIOS_1099, type Formulario1099, type Linha1099 } from '@/lib/relatorio-1099'
import { periodoDosParametros, anoDe, rotuloDoPeriodo } from '@/lib/periodo-relatorio'
import { agruparFornecedores, periodoDoRelatorio, hrefDoDetalheDeFornecedor, dinheiro, type AlvoDoDetalhe } from '@/lib/relatorio-fornecedores'
import { lerLancamentosDoRelatorio, lerBaseDo1099 } from '@/lib/relatorio-fornecedores-servidor'
import { getAuth, canAccessClient, serviceDb } from '@/lib/api-auth'
import { getUser } from '@/lib/supabase-server'
import { FIRM } from '@/lib/firma'
import { chaveDoPrestadorW9, resumoDoW9, MIGRACAO_DO_W9, type SituacaoDoPrestador } from '@/lib/w9'
import { situacaoDosW9 } from '@/lib/w9-servidor'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const auth = await getAuth()

  const sp = req.nextUrl.searchParams
  const clientId = sp.get('clientId')
  const report = sp.get('report') === '1099' ? '1099' : 'vendors'
  const pedido = periodoDosParametros(k => sp.get(k))
  if (!clientId || !pedido) return NextResponse.json({ error: 'clientId e período (from/to ou year) obrigatórios' }, { status: 400 })
  // 1099 é por ano-calendário (lei): o período livre vira o ano do FIM dele
  const { de, ate } = periodoDoRelatorio(report, pedido)
  const rotulo = rotuloDoPeriodo(de, ate)
  // Acesso: equipe (com permissão neste cliente) OU o próprio cliente business, pelo portal
  let isClient = false
  if (auth?.isStaff) {
    if (!(await canAccessClient(auth, clientId))) return NextResponse.json({ error: 'Sem acesso' }, { status: 403 })
  } else {
    const user = await getUser()
    if (!user) return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 })
    const { data: own } = await serviceDb().from('clients').select('id, type').eq('user_id', user.id)
    const mine = (own || []).find(c => c.id === clientId)
    if (!mine || mine.type !== 'business') return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 })
    isClient = true
  }

  const db = serviceDb()
  const { data: client } = await db.from('clients')
    .select('name, business_name').eq('id', clientId).single()

  // Pelo leitor comum (o detalhe lê por ele): por DATA e em páginas de 1000.
  const { data: txs, error: errTxs } = await lerLancamentosDoRelatorio(db, clientId, de, ate)
  // Consulta que falha não vira "No categorized payments" — isso é uma afirmação.
  if (errTxs) return NextResponse.json({ error: `Relatório não gerado — falhou ao ler os lançamentos: ${errTxs.message}` }, { status: 500 })

  // Saídas por fornecedor, entradas por cliente, saídas sem payee à parte —
  // a mesma conta que o detalhe de cada linha refaz (lib/relatorio-fornecedores.ts).
  const { fornecedores: vendors, clientes: customers, semPayee } = agruparFornecedores(txs)
  const noPayeeTotal = semPayee.total, noPayeeCount = semPayee.count

  // ── 1099: as contas marcadas no plano e quais contas do cliente são cartão
  let apuracao: ReturnType<typeof apurar1099> | null = null
  let contas1099: { name: string; form: Formulario1099 }[] = []
  if (report === '1099') {
    const base = await lerBaseDo1099(db, clientId)
    if ('erro' in base) return NextResponse.json({ error: base.erro }, { status: base.status })
    contas1099 = base.contas1099
    apuracao = apurar1099({
      lancamentos: txs, formularioDaConta: base.formularioDaConta, ano: anoDe(ate),
      contasDeCartao: base.contasDeCartao,
    })
  }

  // ── W-9 de cada prestador (lib/w9-servidor.ts), pela MESMA chave do 1099
  // (`chaveDoNome`: as grafias do mesmo prestador dão um W-9 só). A leitura
  // que falha NÃO vira "No W-9 on file": isso é uma afirmação, e mandaria pedir
  // de novo o W-9 que já está guardado — a célula diz que não se leu. Sem a
  // migração, não há coluna (a equipe vê qual arquivo falta).
  let w9: Awaited<ReturnType<typeof situacaoDosW9>> = null
  let w9Falhou = ''
  if (report === '1099') {
    try { w9 = await situacaoDosW9(db, clientId) } catch (e: any) { w9Falhou = String(e?.message || e) || 'erro desconhecido' }
  }
  const comW9 = !!w9 || !!w9Falhou
  const situacaoW9 = (prestador: string) => {
    if (!w9) return null
    const chave = chaveDoPrestadorW9(prestador)
    return resumoDoW9({ atual: w9.atuais.get(chave) || null })
  }

  // O detalhe de cada linha: o período PEDIDO vai na URL (o 1099 converte de
  // novo no servidor), para a volta cair no mesmo relatório.
  const daLinha = (alvo: AlvoDoDetalhe) => escaparHtml(hrefDoDetalheDeFornecedor({ clientId, de: pedido.de, ate: pedido.ate }, alvo))
  const link = (alvo: AlvoDoDetalhe, texto: string) => `<a class="det" href="${daLinha(alvo)}">${texto}</a>`

  const displayName = client?.business_name || client?.name || ''
  // O MESMO formato do detalhe que cada valor abre ($14,000.00): com "$14000.00"
  // aqui e "$14,000.00" lá, quem confere a linha compara dois textos diferentes.
  const money = dinheiro
  const dinheiroInteiro = (n: number) => `$${n.toLocaleString('en-US')}`
  const esc = escaparHtml
  // O que a linha precisa dizer para quem prepara decidir: quanto do total
  // veio por plataforma (pagamento a perfil de negócio sai do NEC), se o
  // prestador só passa do limite com isso, e o que foi no cartão (fora).
  const notaDaLinha = (l: Linha1099) => {
    const partes: string[] = []
    if (l.porPlataforma > 0) partes.push(`${l.dependeDaPlataforma ? '⚠️ ' : ''}incl. ${money(l.porPlataforma)} via PayPal/Venmo/Cash App${
      l.dependeDaPlataforma ? ' — reaches the threshold only with these: confirm they were personal transfers' : ''}`)
    if (l.porCartao > 0) partes.push(`${money(l.porCartao)} by credit card not included (Form 1099-K)`)
    return partes.length ? `<div class="nota">${partes.join(' · ')}</div>` : ''
  }
  // A célula "W-9": um link para a tela do prestador, onde o W-9 se preenche
  // no modelo do IRS, se imprime e se salva (o portal abre a dele; o número
  // inteiro de um W-9 guardado nunca vai ao portal). O convite a preencher só
  // aparece na tela: no papel do 1099 ele não diz nada.
  const telaDoW9 = isClient ? '/portal/w9' : '/dashboard/w9'
  const celulaW9 = (l: Linha1099) => {
    if (!comW9) return ''
    const href = esc(`${telaDoW9}?${new URLSearchParams({ cliente: clientId, prestador: l.prestador })}`)
    const r = situacaoW9(l.prestador)
    if (!r) return `<td class="w9"><a class="det" href="${href}">? not read</a><div class="nota">the W-9 list could not be read</div></td>`
    // O detalhe traz o nome digitado no W-9: escapado.
    return `<td class="w9 w9-${r.situacao}"><a class="det" href="${href}">${esc(r.curto)}</a>${r.detalhe ? `<div class="nota${r.situacao === 'falta' ? ' so-tela' : ''}">${esc(r.detalhe)}</div>` : ''}${
      r.notas.map(n => `<div class="nota">⚠️ ${esc(n)}</div>`).join('')}</td>`
  }
  const linhas1099 = (lista: Linha1099[], destaque: boolean) => lista.map(l => `<tr${destaque ? ' class="k1099"' : ''}>
      <td><b><a class="det" href="${daLinha({ report: '1099', linha: { tipo: 'prestador', formulario: l.formulario, prestador: l.prestador } })}">${esc(l.prestador)}</a>${destaque ? '' : ` · ${l.formulario}`}</b>${notaDaLinha(l)}</td>
      <td>${l.contas.map(c => `<span class="badge">${esc(c)}</span>`).join('')}</td>
      <td class="r" style="font-weight:400">${money(l.pago)}</td>
      <td class="r" style="font-weight:400">${l.devolvido ? `-${money(l.devolvido)}` : '—'}</td>
      <td class="r">${money(l.total)}</td>
      <td class="r" style="font-weight:400">${l.pagamentos}</td>${celulaW9(l)}
    </tr>`).join('')
  const cabecalho1099 = `<tr><th>Payee</th><th>1099 accounts</th><th style="text-align:right">Paid</th><th style="text-align:right">Refunds</th><th style="text-align:right">Total</th><th style="text-align:right">Payments</th>${comW9 ? '<th>W-9</th>' : ''}</tr>`
  // O aviso do fim conta os prestadores (um só, se ele é candidato no NEC e no MISC).
  const avisoDoW9 = (() => {
    if (!apuracao?.candidatos.length) return ''
    const excecao = 'Corporations are generally exempt, except for attorney fees and medical payments. Verify amounts before filing.'
    if (!w9) {
      const motivo = !w9Falhou ? ''
        : isClient ? ' The W-9 list could not be read right now.' : ` The W-9 list could not be read (${esc(w9Falhou)}): the W-9 column shows “?”.`
      const falta = !w9Falhou && !isClient
        ? `<div class="warn so-tela">A coluna W-9 (o W-9 do prestador, no modelo do IRS, guardado no sistema) aparece depois de rodar a migração <b>${esc(MIGRACAO_DO_W9)}</b>.</div>` : ''
      return `<div class="warn">Collect Form W-9 from these payees and confirm the entity type.${motivo} ${excecao}</div>${falta}`
    }
    const conta: Record<SituacaoDoPrestador, number> = { assinado: 0, sem_assinatura: 0, falta: 0 }
    const vistos = new Set<string>()
    for (const l of apuracao.candidatos) {
      const chave = chaveDoPrestadorW9(l.prestador)
      if (vistos.has(chave)) continue
      vistos.add(chave)
      const r = situacaoW9(l.prestador)
      if (r) conta[r.situacao]++
    }
    const n = vistos.size
    const partes = [`${conta.assinado + conta.sem_assinatura} of ${n} payee${n === 1 ? '' : 's'} on file`]
    if (conta.sem_assinatura) partes.push(`${conta.sem_assinatura} not signed by the payee`)
    if (conta.falta) partes.push(`${conta.falta} missing`)
    const assinar = conta.sem_assinatura ? ' A W-9 the payee has not signed is not certified: have the payee sign the printed form and keep it.' : ''
    const preencher = conta.falta
      ? '<span class="so-tela"> Open the W-9 column to fill in the payee’s W-9 on the IRS form, print it for the payee to sign, and save it: it stays on file for the next years.</span>' : ''
    return `<div class="warn">Form W-9: ${partes.join(' · ')}.${assinar}${preencher} Confirm the entity type on each W-9. ${excecao}</div>`
  })()
  const secao1099 = !apuracao ? '' : `
  <h3>1099 — calendar year ${apuracao.ano} · threshold ${dinheiroInteiro(apuracao.limite)} per payee and form</h3>
  <p style="font-size:12.5px; margin:0 0 6px">Accounts marked for 1099 in the chart of accounts: ${contas1099.length
    ? contas1099.map(c => `<span class="badge">${esc(c.name)} · ${c.form}</span>`).join('')
    : '<b>none</b>. Mark the expense accounts in Chart of accounts (Plano de contas) and open this report again.'}</p>
  ${FORMULARIOS_1099.map(f => {
    const lista = apuracao!.candidatos.filter(l => l.formulario === f)
    return lista.length ? `
  <h3>⚠️ Form 1099-${f} candidates</h3>
  <div class="rolagem"><table>${cabecalho1099}${linhas1099(lista, true)}</table></div>` : ''
  }).join('')}
  ${apuracao.candidatos.length ? '' : `<p style="color:#6a7a9a; font-size:13px; margin-top:10px">No payee reached ${dinheiroInteiro(apuracao.limite)} in the accounts marked for 1099.</p>`}
  ${apuracao.abaixoDoLimite.length ? `
  <h3>Below the threshold (no 1099 required)</h3>
  <div class="rolagem"><table>${cabecalho1099}${linhas1099(apuracao.abaixoDoLimite, false)}</table></div>` : ''}
  ${apuracao.foraDoFormulario.cartao > 0 ? `<div class="warn">💳 ${link({ report: '1099', linha: { tipo: 'cartao' } }, money(apuracao.foraDoFormulario.cartao))} was paid by credit card in the 1099 accounts. Card payments are not reported on 1099-NEC/MISC: the card processor reports them on Form 1099-K.</div>` : ''}
  ${apuracao.plataformaNoTotal > 0 ? `<div class="warn">📱 ${money(apuracao.plataformaNoTotal)} of the totals above was paid through PayPal, Venmo or Cash App from a bank account, and it is included. A personal transfer (friends &amp; family) gets no Form 1099-K from the platform, so the 1099 is the payer's to file. The exception is a payment to a business profile or marked “goods &amp; services”: the platform reports it on Form 1099-K, and it must not go on the 1099-NEC/MISC. The bank statement does not show which one it was — check the payment type in the app and take those out before filing.</div>` : ''}
  ${apuracao.semPrestador.lancamentos > 0 ? `<div class="warn">📌 ${apuracao.semPrestador.lancamentos} payment(s) totaling ${link({ report: '1099', linha: { tipo: 'sem-prestador' } }, money(apuracao.semPrestador.total))} in the 1099 accounts have no payee identified${
    apuracao.semPrestador.viaPlataforma ? ` (${apuracao.semPrestador.viaPlataforma} through PayPal, Venmo or Cash App: the bank statement does not name who received the transfer)` : ''}. Identify the payee, or a 1099 may be missed.</div>` : ''}
  ${avisoDoW9}`

  // Voltar sem histórico nem aba para fechar: a tela de relatórios de onde ele
  // saiu, no período PEDIDO (no 1099 o cálculo usa o ano inteiro do fim dele).
  const firmaId = isClient ? null : await idDaFirma(db)
  const barra = barraDoRelatorio({
    voltarPara: voltarDosRelatoriosContabeis({ isClient, clientId, ehFirma: firmaId === clientId, de: pedido.de, ate: pedido.ate }),
    painelPara: isClient ? '/portal' : '/dashboard',
  })
  const html = `<!DOCTYPE html><html><head><meta charset="utf-8">${META_RELATORIO}
<title>${report === '1099' ? '1099' : 'Vendors'} ${rotulo} — ${esc(displayName)}</title>
<style>
  * { margin:0; padding:0; box-sizing:border-box; }
  body { font-family: Georgia, "Times New Roman", serif; color:#000; background:#fff; padding:24px; font-size:14px; }
    .timbre { display:flex; align-items:center; gap:13px; border-bottom:2px solid #000;
              padding-bottom:11px; margin-bottom:14px; }
    .timbre img { height:42px; }
    .timbre .marca { font-size:18px; font-weight:700; letter-spacing:0.3px; }
    .timbre .contato { font-size:10px; line-height:1.45; }
  .sheet { max-width:820px; margin:0 auto; background:#fff; padding:44px 52px; border-radius:8px;  }
  h1 { font-size:19px; font-weight:700; text-align:center; }
  h2 { font-size:14px; text-align:center; color:#5a6a7a; font-weight:400; margin:4px 0 24px; }
  h3 { font-size:14px; font-weight:700; margin:26px 0 8px; border-bottom:1px solid #000; padding-bottom:4px; }
  .firm { text-align:center; font-size:12px; color:#8a9ab0; margin-bottom:8px; }
  table { width:100%; border-collapse:collapse; }
  th { text-align:left; padding:7px 12px; font-size:11px; font-weight:700; border-bottom:1px solid #000; }
  td { padding:7px 12px; border-bottom:1px solid #eef2f8; font-size:13px; }
  td.r { text-align:right; font-variant-numeric:tabular-nums; font-weight:700; }
  .badge { display:inline-block; font-size:10.5px; border:1px solid #000; padding:1px 8px; margin-right:4px; }
  .k1099 { background:#fff7e0; }
  .nota { font-size:11px; font-weight:400; color:#5a4a10; margin-top:2px; }
  .warn { margin-top:14px; background:#fff7e0; border:1px solid #e8c46a; border-radius:8px; padding:10px 14px; font-size:12.5px; color:#7a5a10; }
  .foot { margin-top:32px; padding-top:10px; border-top:1px solid #000; text-align:center; font-size:11px; line-height:1.6; }
  a.det { color:inherit; text-decoration:none; border-bottom:1px dotted #777; }
  a.det:hover { border-bottom-style:solid; }
  td.w9 { min-width:150px; }
  td.w9-assinado a.det { color:#1a6b4a; }
  td.w9-sem_assinatura a.det, td.w9-falta a.det { color:#8a4a08; }
  .dica { font-size:11.5px; color:#555; text-align:center; margin:-14px 0 14px; }
  /* No celular a tabela larga rola sozinha; a página não vai para o lado */
  .rolagem { overflow-x:auto; -webkit-overflow-scrolling:touch; }
  @media (max-width: 600px) { body { padding:12px; } .sheet { padding:16px 0; } }
  ${barra.css}
  @media print { body { background:#fff; padding:0; } .sheet { box-shadow:none; } .rolagem { overflow:visible; } .so-tela { display:none !important; } a.det { border:none; } }
</style></head><body>
  <div class="timbre">
    <img src="https://peaceontax-portal.vercel.app/logo.png" alt="Peace on Tax Corp" />
    <div>
      <div class="marca">Peace on Tax Corp</div>
      <div class="contato">75 Pleasant St Suite 119, Malden, MA 02148<br>(833) 732-2327 &middot; info@peaceontax.com &middot; peaceontax.com</div>
    </div>
  </div>

${barra.html}
<div class="sheet">
  <h1>${esc(displayName)}</h1>
  <h2>${report === '1099' ? '1099 Report' : 'Vendor / Payee Report'} — ${rotulo} (cash basis, payments only)</h2>
  <p class="dica so-tela">Click a payee or an amount to see the entries behind it.</p>

  ${secao1099}

  ${report === 'vendors' ? `<h3>All Vendors by Total Paid</h3>
  <div class="rolagem"><table>
    <tr><th>Payee</th><th>Categories</th><th style="text-align:right">Total Paid</th><th style="text-align:right">Payments</th></tr>
    ${vendors.map(v => `<tr>
      <td>${link({ report: 'vendors', linha: { tipo: 'fornecedor', payee: v.payee } }, esc(v.payee))}</td>
      <td>${v.cats.map(c => `<span class="badge">${esc(c)}</span>`).join('')}</td>
      <td class="r">${money(v.total)}</td><td class="r" style="font-weight:400">${v.count}</td>
    </tr>`).join('') || '<tr><td colspan="4" style="color:#9aaab0">No categorized payments with payee yet.</td></tr>'}
  </table></div>

  ` : ''}

  ${report === 'vendors' && customers.length ? `
  <h3>💰 Customers by Total Received (money in)</h3>
  <div class="rolagem"><table>
    <tr><th>Customer</th><th style="text-align:right">Total Received</th><th style="text-align:right">Payments</th></tr>
    ${customers.map(c => `<tr><td>${link({ report: 'vendors', linha: { tipo: 'cliente', payee: c.payee } }, esc(c.payee))}</td><td class="r">${money(c.total)}</td><td class="r" style="font-weight:400">${c.count}</td></tr>`).join('')}
  </table></div>` : ''}

  ${report === 'vendors' && noPayeeCount > 0 ? `<div class="warn">📌 ${noPayeeCount} payment(s) totaling ${link({ report: 'vendors', linha: { tipo: 'sem-payee' } }, money(noPayeeTotal))} have no payee identified — run "Categorizar pendentes" to extract payees, or fill manually.</div>` : ''}

  <div class="foot">${FIRM.name} &middot; ${FIRM.address} &middot; ${FIRM.phone}<br>Prepared · Generated ${new Date().toLocaleDateString('en-US',{ timeZone:'America/New_York', month:'long', day:'numeric', year:'numeric' })} · Internal working document — verify before filing</div>
</div>
</body></html>`

  const output = isClient
    ? html.replace(/Internal working document[^<]*/g, 'Relatório preliminar — sujeito a revisão da nossa equipe')
    : html
  return new NextResponse(output, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store, max-age=0' } })
}
