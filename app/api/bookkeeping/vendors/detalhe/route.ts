// GET /api/bookkeeping/vendors/detalhe?clientId=…&from=YYYY-MM-DD&to=YYYY-MM-DD&report=vendors|1099&linha=…
//   report=vendors  linha=fornecedor&payee=…  as saídas pagas àquele payee
//                   linha=cliente&payee=…     as entradas daquele cliente (money in)
//                   linha=sem-payee           as saídas sem payee
//   report=1099     linha=prestador&formulario=NEC|MISC&prestador=…   o que soma a linha do prestador
//                   linha=sem-prestador       saídas pela conta bancária, nas contas do 1099, sem prestador
//                   linha=cartao              o pago no cartão nas contas do 1099 (fora: Form 1099-K)
//
// O detalhe de UMA linha do relatório de fornecedores ou do 1099 (decisão do
// sócio, 12/2026: "todos os relatórios clicáveis"). Mesmo acesso do relatório:
// a equipe com acesso ao cliente (canAccessClient) ou o próprio cliente
// business, pelo portal. Lê pelo MESMO leitor do relatório
// (lib/relatorio-fornecedores-servidor.ts) e escolhe os lançamentos pela MESMA
// função que agrupou; a linha é recalculada no relatório inteiro e no
// subconjunto, e o detalhe só sai se os dois baterem.

import { NextRequest, NextResponse } from 'next/server'
import { getAuth, canAccessClient, serviceDb } from '@/lib/api-auth'
import { getUser } from '@/lib/supabase-server'
import { escaparHtml } from '@/lib/relatorio-barra'
import { periodoDosParametros, anoDe, rotuloDoPeriodo } from '@/lib/periodo-relatorio'
import { apurar1099, lancamentosDo1099, valorDaLinha1099 } from '@/lib/relatorio-1099'
import {
  agruparFornecedores, lancamentosDoFornecedor, valorDaLinhaDeFornecedor, periodoDoRelatorio, pedidoDoDetalheDeFornecedor,
  hrefDoRelatorioDeFornecedores, htmlDoDetalheDeFornecedor, tituloDoDetalhe, periodoDo1099, notaDoLancamento1099, dinheiro,
} from '@/lib/relatorio-fornecedores'
import { lerLancamentosDoRelatorio, lerBaseDo1099, lerNomesDasContas } from '@/lib/relatorio-fornecedores-servidor'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const pagina = (s: string, status = 200) => new NextResponse(s, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store, max-age=0' } })
const erro = (titulo: string, texto: string, status: number) => pagina(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"></head>
  <body style="font-family:Georgia,serif;max-width:700px;margin:40px auto;padding:0 20px">
  <h2>${escaparHtml(titulo)}</h2><p style="font-size:14px">${escaparHtml(texto)}</p></body></html>`, status)

export async function GET(req: NextRequest) {
  const auth = await getAuth()

  const sp = req.nextUrl.searchParams
  const clientId = sp.get('clientId')
  const pedido = periodoDosParametros(k => sp.get(k))
  const alvo = pedidoDoDetalheDeFornecedor(k => sp.get(k))
  if (!clientId || !pedido || !alvo) return NextResponse.json({ error: 'clientId, período (from/to) e a linha são obrigatórios — abra pelo relatório.' }, { status: 400 })
  // clientId vira parte de uma URL; para equipe canAccessClient não confere o formato
  if (!/^[0-9a-fA-F-]{36}$/.test(clientId)) return NextResponse.json({ error: 'clientId inválido' }, { status: 400 })

  // Acesso: equipe (com permissão neste cliente) OU o próprio cliente business, pelo portal
  let isClient = false
  if (auth?.isStaff) {
    if (!(await canAccessClient(auth, clientId))) return NextResponse.json({ error: 'Sem acesso' }, { status: 403 })
  } else {
    const user = await getUser()
    if (!user) return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 })
    const { data: own } = await serviceDb().from('clients').select('id, type').eq('user_id', user.id)
    const mine = (own || []).find((c: any) => c.id === clientId)
    if (!mine || mine.type !== 'business') return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 })
    isClient = true
  }

  // 1099 é por ano-calendário (lei): a MESMA conversão do relatório
  const { de, ate } = periodoDoRelatorio(alvo.report, pedido)
  const voltarPara = hrefDoRelatorioDeFornecedores({ clientId, de: pedido.de, ate: pedido.ate }, alvo.report)
  const painelPara = isClient ? '/portal' : '/dashboard'
  const db = serviceDb()

  const [{ data: client, error: errCliente }, lidos] = await Promise.all([
    db.from('clients').select('name, business_name').eq('id', clientId).single(),
    lerLancamentosDoRelatorio(db, clientId, de, ate),
  ])
  if (errCliente) return erro('Detail not generated', `Falhou ao ler o cliente: ${errCliente.message}`, 500)
  if (lidos.error) return erro('Detail not generated', `Falhou ao ler os lançamentos: ${lidos.error.message}`, 500)
  const txs = lidos.data
  const cliente = (client as any)?.business_name || (client as any)?.name || 'Client'
  const naoHa = () => erro('Line not found', 'Esta linha não aparece no relatório deste período — ele pode ter mudado desde que você o abriu. Volte e abra de novo.', 404)
  const naoConfere = () => erro('Detail does not match the report', 'A soma do detalhe não bate com a linha do relatório. É defeito do cálculo, não dos dados — avise a equipe técnica.', 500)

  if (alvo.report === 'vendors') {
    const contas = await lerNomesDasContas(db, clientId)
    if ('erro' in contas) return erro('Detail not generated', `Falhou ao ler as contas bancárias: ${contas.erro}`, 500)
    const noRelatorio = valorDaLinhaDeFornecedor(agruparFornecedores(txs), alvo.linha)
    const sub = lancamentosDoFornecedor(txs, alvo.linha)
    const noDetalhe = valorDaLinhaDeFornecedor(sub.agrupado, alvo.linha)
    if (!noRelatorio) return naoHa()
    if (!noDetalhe || noDetalhe.total !== noRelatorio.total || noDetalhe.count !== noRelatorio.count) return naoConfere()
    const entrada = alvo.linha.tipo === 'cliente'
    return pagina(htmlDoDetalheDeFornecedor({
      cliente, titulo: tituloDoDetalhe(alvo), periodo: rotuloDoPeriodo(de, ate),
      resumo: [
        { rotulo: entrada ? 'Received (report)' : 'Paid (report)', valor: dinheiro(noRelatorio.total) },
        { rotulo: 'Sum of the entries below', valor: `${dinheiro(noDetalhe.total)} ✓` },
        { rotulo: entrada ? 'Payments received' : 'Payments', valor: String(noDetalhe.count) },
      ],
      lancamentos: sub.lancamentos, nomeDaConta: id => (id && contas.nomes.get(id)) || '—', comNota: false,
      totalRotulo: entrada ? 'Total received' : 'Total paid', total: entrada ? noDetalhe.total : -noDetalhe.total,
      voltarPara, painelPara, doCliente: isClient,
    }))
  }

  // ── 1099
  const base = await lerBaseDo1099(db, clientId)
  if ('erro' in base) return erro('Detail not generated', base.erro, base.status)
  const ano = anoDe(ate)
  const entrada = { lancamentos: txs, formularioDaConta: base.formularioDaConta, contasDeCartao: base.contasDeCartao, ano }
  const noRelatorio = valorDaLinha1099(apurar1099(entrada), alvo.linha)
  const sub = lancamentosDo1099(entrada, alvo.linha)
  const noDetalhe = valorDaLinha1099(sub.apuracao, alvo.linha)
  if (!noRelatorio) return naoHa()
  if (JSON.stringify(noDetalhe) !== JSON.stringify(noRelatorio)) return naoConfere()

  const resumo: { rotulo: string; valor: string }[] = []
  const avisos: string[] = []
  let total = 0, totalRotulo = 'Total'
  if (noRelatorio.tipo === 'prestador') {
    const l = noRelatorio.linha
    resumo.push(
      { rotulo: 'Paid from bank accounts', valor: dinheiro(l.pago) },
      { rotulo: 'Refunds', valor: l.devolvido ? dinheiro(-l.devolvido) : '—' },
      { rotulo: `Total for Form 1099-${l.formulario}`, valor: `${dinheiro(l.total)} ✓` },
      { rotulo: 'Threshold for the year', valor: dinheiro(sub.apuracao.limite) },
    )
    if (l.porPlataforma > 0) resumo.push({ rotulo: 'Of which via PayPal/Venmo/Cash App', valor: dinheiro(l.porPlataforma) })
    if (l.porCartao > 0) resumo.push({ rotulo: 'Paid by credit card (not included)', valor: dinheiro(l.porCartao) })
    if (l.dependeDaPlataforma) avisos.push('⚠️ This payee reaches the threshold only with the PayPal/Venmo/Cash App payments. Confirm in the app that they were personal transfers (friends & family): a payment to a business profile or marked "goods & services" goes on Form 1099-K and must not be on the 1099-NEC/MISC.')
    // A soma das linhas que ENTRAM (pago pela conta bancária e devolvido), no
    // sinal do livro, como a coluna; o cartão aparece e fica fora.
    total = -l.total; totalRotulo = `Included in Form 1099-${l.formulario} (bank payments − refunds; credit card not included)`
  } else if (noRelatorio.tipo === 'sem-prestador') {
    resumo.push({ rotulo: 'Payments without a payee', valor: String(noRelatorio.lancamentos) }, { rotulo: 'Total', valor: `${dinheiro(noRelatorio.total)} ✓` })
    avisos.push('📌 Identify who received each of these payments and fill in the payee, or a 1099 may be missed.')
    total = -noRelatorio.total; totalRotulo = 'Total paid without a payee'
  } else {
    resumo.push({ rotulo: 'Paid by credit card in the 1099 accounts', valor: `${dinheiro(noRelatorio.total)} ✓` })
    avisos.push('💳 Card payments are not reported on 1099-NEC/MISC: the card processor reports them on Form 1099-K.')
    total = -noRelatorio.total; totalRotulo = 'Total by credit card (not on the 1099)'
  }

  return pagina(htmlDoDetalheDeFornecedor({
    cliente, titulo: tituloDoDetalhe(alvo), periodo: periodoDo1099(ano), resumo, avisos,
    lancamentos: sub.lancamentos.map(t => ({ ...t, nota: notaDoLancamento1099(t.classe) })),
    nomeDaConta: id => (id && base.nomeDaConta.get(id)) || '—', comNota: true,
    totalRotulo, total, voltarPara, painelPara, doCliente: isClient,
  }))
}
