// GET /api/billing/reports?report=<id>&from=YYYY-MM-DD&to=YYYY-MM-DD[&format=json]
//
// Relatórios do faturamento — EXCLUSIVOS DO SÓCIO (verRelatorios em
// lib/billing-perms.ts; gerente e assistente recebem 403). A checagem é
// no servidor: esconder o botão na tela não é controle de acesso.
//
//   faturamento   emitido/recebido/em aberto por mês de emissão
//   recebimentos  pagamentos do período por forma e por cliente
//   aberto        contas a receber hoje, por cliente, com aging
//   recorrente    contratos mensais (MRR) e parcelamentos em andamento
//   servicos      faturamento por item do catálogo
//   estornos      pagamentos estornados e faturas canceladas no período
//
// Devolve HTML impresso (barra Voltar/Imprimir) ou JSON com format=json.
// Orçamentos nunca entram: só doc_type 'invoice', e rascunho/cancelada ficam
// de fora do faturamento.

import { janelaDaFirma, dataDaFirma } from '@/lib/dia-da-firma'
import { rotuloDoIntervalo } from '@/lib/contrato-recorrente'
import { quandoCobra } from '@/lib/contrato-unico'
import { NextRequest, NextResponse } from 'next/server'
import { getAuth, serviceDb } from '@/lib/api-auth'
import { permissoesFinanceiro, RECUSA } from '@/lib/billing-perms'
import {
  RELATORIOS, ehRelatorio, agregarFaturamento, agregarRecebimentos, agregarAberto, agregarRecorrente,
  agregarServicos, renderRelatorio, money, fmtUS, rotuloMes, nomeCliente, rotuloForma, diaDoRecebimento, FAIXAS, FORMA,
  hrefDoDetalhe, hrefDaFatura, type Secao,
} from '@/lib/relatorios-financeiro'
import { lerFaturamento, lerRecebimentos, lerAberto, lerRecorrente, lerServicos, lerEstornos } from '@/lib/relatorios-financeiro-servidor'
import { voltarDosRelatoriosDoFinanceiro } from '@/lib/relatorio-barra'

export const dynamic = 'force-dynamic'
// Lê tudo do período, em páginas de mil.
export const maxDuration = 60

const html = (s: string, status = 200) => new NextResponse(s, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })

export async function GET(req: NextRequest) {
  const auth = await getAuth()
  if (!auth?.isStaff) return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 })
  const perms = await permissoesFinanceiro(auth.userId)
  if (!perms.verRelatorios) return NextResponse.json({ error: RECUSA.relatorios }, { status: 403 })

  const sp = req.nextUrl.searchParams
  const report = sp.get('report')
  if (!ehRelatorio(report)) return NextResponse.json({ error: 'report inválido' }, { status: 400 })
  // O dia do ESCRITÓRIO: em UTC, às 20h de Malden a posição já saía com amanhã.
  const hoje = dataDaFirma()
  const ano = hoje.slice(0, 4)
  const from = /^\d{4}-\d{2}-\d{2}$/.test(sp.get('from') || '') ? sp.get('from')! : `${ano}-01-01`
  const to = /^\d{4}-\d{2}-\d{2}$/.test(sp.get('to') || '') ? sp.get('to')! : `${ano}-12-31`

  // A janela e do dia do ESCRITORIO, nao do servidor. Comparar com
  // `${to}T23:59:59Z` jogava o recebimento das 20h do ultimo dia do mes para
  // o mes seguinte -- e o faturamento do mes e onde o socio decide.
  // O fim e EXCLUSIVO: nenhum instante fica de fora nem conta duas vezes.
  const janela = janelaDaFirma(from, to)
  if (from > to) return NextResponse.json({ error: 'Período inválido' }, { status: 400 })
  const periodo = `${fmtUS(from)} a ${fmtUS(to)}`
  const json = sp.get('format') === 'json'
  const db = serviceDb()
  const meta = RELATORIOS.find(r => r.id === report)!
  // Cada linha abre o que a compõe (lib/relatorios-financeiro.ts): o detalhe é
  // a MESMA agregação no subconjunto da linha, lida pelo MESMO leitor.
  const per = { from, to }

  try {
    let dados: any
    let secoes: Secao[] = []
    let resumo: { rotulo: string; valor: string }[] = []
    let tituloPeriodo = periodo

    if (report === 'faturamento') {
      // Relatorio com consulta falha mostra faturamento MENOR do que foi -- e
      // o socio decide em cima disso. Os leitores lançam; o catch responde.
      const { faturas, pagamentos } = await lerFaturamento(db, from, to, janela)
      dados = agregarFaturamento(faturas, pagamentos)
      resumo = [
        { rotulo: 'Faturas emitidas', valor: String(dados.total.qtd) },
        { rotulo: 'Emitido no período', valor: money(dados.total.emitido) },
        { rotulo: 'Recebido no período (todas as faturas)', valor: money(dados.total.recebidoNoMes) },
        { rotulo: 'Em aberto das faturas do período', valor: money(dados.total.aberto) },
      ]
      secoes = [{
        colunas: [{ titulo: 'Mês' }, { titulo: 'Faturas', direita: true }, { titulo: 'Emitido', direita: true }, { titulo: 'Recebido (dessas)', direita: true }, { titulo: 'Em aberto', direita: true }, { titulo: 'Entrou no mês', direita: true }],
        linhas: dados.linhas.map((l: any) => [{ valor: rotuloMes(l.mes), href: hrefDoDetalhe(per, { report: 'faturamento', mes: l.mes }) },
          String(l.qtd), l.emitido, l.recebidoDessas, l.aberto, l.recebidoNoMes]),
        total: ['Total', String(dados.total.qtd), dados.total.emitido, dados.total.recebidoDessas, dados.total.aberto, dados.total.recebidoNoMes],
        nota: '"Recebido (dessas)" é o que já entrou das faturas emitidas no mês, em qualquer data. "Entrou no mês" é tudo que foi recebido naquele mês, de qualquer fatura, pelo dia do escritório. Rascunhos e faturas canceladas não entram.',
      }]
    }

    if (report === 'recebimentos') {
      const pagamentos = await lerRecebimentos(db, janela)
      dados = agregarRecebimentos(pagamentos)
      resumo = [{ rotulo: 'Pagamentos', valor: String(dados.qtd) }, { rotulo: 'Total recebido', valor: money(dados.total) }]
      secoes = [
        { titulo: 'Por forma de pagamento', colunas: [{ titulo: 'Forma' }, { titulo: 'Qtd', direita: true }, { titulo: 'Total', direita: true }],
          linhas: dados.porForma.map((l: any) => [{ valor: l.nome, href: hrefDoDetalhe(per, { report: 'recebimentos', forma: l.nome }) }, String(l.qtd), l.total]),
          total: ['Total', String(dados.qtd), dados.total] },
        { titulo: 'Por cliente', colunas: [{ titulo: 'Cliente' }, { titulo: 'Qtd', direita: true }, { titulo: 'Total', direita: true }],
          linhas: dados.porCliente.map((l: any) => [{ valor: l.nome, href: hrefDoDetalhe(per, { report: 'recebimentos', cliente: l.nome }) }, String(l.qtd), l.total]),
          total: ['Total', String(dados.qtd), dados.total] },
        { titulo: 'Lançamentos', colunas: [{ titulo: 'Data' }, { titulo: 'Cliente' }, { titulo: 'Fatura' }, { titulo: 'Forma' }, { titulo: 'Valor', direita: true }],
          linhas: pagamentos.map((p: any) => [fmtUS(diaDoRecebimento(p)), nomeCliente(p.clients),
            { valor: p.invoices?.number || '—', href: hrefDaFatura(p.invoice_id) }, rotuloForma(p), Number(p.amount)]) },
      ]
    }

    if (report === 'aberto') {
      tituloPeriodo = `Posição em ${fmtUS(hoje)}`
      const faturas = await lerAberto(db)
      dados = agregarAberto(faturas, hoje)
      resumo = [{ rotulo: 'Total a receber', valor: money(dados.total) }, { rotulo: 'Vencido', valor: money(dados.total - dados.totalFaixas[0]) }]
      secoes = [{
        colunas: [{ titulo: 'Cliente' }, { titulo: 'Faturas', direita: true }, ...FAIXAS.map(f => ({ titulo: f, direita: true })), { titulo: 'Total', direita: true }],
        linhas: dados.linhas.map((l: any) => [{ valor: l.nome, href: hrefDoDetalhe(per, { report: 'aberto', cliente: l.nome }) }, String(l.faturas), ...l.faixas, l.total]),
        total: ['Total', String(dados.linhas.reduce((s: number, l: any) => s + l.faturas, 0)), ...dados.totalFaixas, dados.total],
        nota: 'Atraso contado a partir do vencimento da fatura. Fatura parcelada vence na primeira parcela.',
      }]
    }

    if (report === 'recorrente') {
      tituloPeriodo = `Posição em ${fmtUS(hoje)}`
      const planos = await lerRecorrente(db)
      dados = agregarRecorrente(planos)
      const ST: Record<string, string> = { active: 'Ativo', paused: 'Pausado', payment_failed: 'Débito falhou', awaiting_entry: 'Aguardando entrada', awaiting_setup: 'Aguardando cadastro' }
      resumo = [
        { rotulo: 'Receita recorrente mensal (contratos ativos)', valor: money(dados.mrr) },
        { rotulo: 'Contratos recorrentes ativos', valor: String(dados.ativosMensais) },
        { rotulo: 'Parcelas a receber', valor: money(dados.aReceber) },
      ]
      secoes = [
        { titulo: 'Contratos recorrentes', colunas: [{ titulo: 'Cliente' }, { titulo: 'Serviço' }, { titulo: 'Situação' }, { titulo: 'Cobrança' }, { titulo: 'Quando' }, { titulo: 'Por cobrança', direita: true }, { titulo: 'Mensal', direita: true }],
          linhas: dados.mensais.map((p: any) => [{ valor: p.cliente, href: hrefDoDetalhe(per, { report: 'recorrente', contrato: p.id }) },
            p.description || (p.kind === 'bookkeeping' ? 'Bookkeeping' : 'Serviço recorrente'), ST[p.status] || p.status,
            `${rotuloDoIntervalo(p.billing_interval)} · ${p.collection_method === 'fatura' ? 'fatura' : 'débito'}`,
            quandoCobra(p), Number(p.monthly_amount || 0), p.mensal]),
          total: ['Total ativos', '', '', '', '', '', dados.mrr],
          nota: '"Mensal" é o valor de cada cobrança trazido para o mês: num trimestral, o do trimestre dividido por 3; num semanal, × 52 ÷ 12; num quinzenal, × 26 ÷ 12 (um mês não tem 4 semanas exatas). É ele que soma a receita recorrente. O cliente abre as faturas que o contrato gerou.' },
        { titulo: 'Parcelamentos', colunas: [{ titulo: 'Cliente' }, { titulo: 'Descrição' }, { titulo: 'Situação' }, { titulo: 'Parcelas', direita: true }, { titulo: 'Próxima', direita: true }, { titulo: 'A receber', direita: true }],
          linhas: dados.parcelados.map((p: any) => [{ valor: p.cliente, href: hrefDaFatura(p.invoice_id) }, p.description || '—', ST[p.status] || p.status,
            `${p.paid_installments || 0}/${p.installments}`, fmtUS(p.next_charge_date) || '—', p.restante]),
          total: ['Total', '', '', '', '', dados.aReceber],
          nota: '"A receber" é o saldo da fatura parcelada (total menos o recebido, com a entrada ainda não paga dentro) — o mesmo "Falta pagar" da aba Parcelamentos. O cliente abre a fatura.' },
      ]
    }

    if (report === 'servicos') {
      const itens = await lerServicos(db, from, to)
      dados = agregarServicos(itens)
      resumo = [{ rotulo: 'Faturado no período', valor: money(dados.total) }]
      secoes = [{
        colunas: [{ titulo: 'Serviço' }, { titulo: 'Faturas', direita: true }, { titulo: 'Qtd', direita: true }, { titulo: 'Total', direita: true }],
        linhas: dados.linhas.map((l: any) => [{ valor: l.nome, href: hrefDoDetalhe(per, { report: 'servicos', servico: l.nome }) }, String(l.faturas), String(l.qtd), l.total]),
        total: ['Total', '', '', dados.total],
        nota: 'Itens do catálogo pelo nome atual; item digitado livremente aparece pela descrição da fatura. Descontos são linhas negativas.',
      }]
    }

    if (report === 'estornos') {
      const { estornos, cancelamentos: cancel } = await lerEstornos(db, janela)
      const totalEst = estornos.reduce((s: number, e: any) => s + Number(e.amount), 0)
      const totalCan = cancel.reduce((s: number, c: any) => s + Number(c.invoices?.total || 0), 0)
      dados = { estornos, cancelamentos: cancel, totalEst, totalCan }
      resumo = [{ rotulo: 'Estornado', valor: money(totalEst) }, { rotulo: 'Cancelado (valor das faturas)', valor: money(totalCan) }]
      secoes = [
        { titulo: 'Pagamentos estornados', colunas: [{ titulo: 'Data' }, { titulo: 'Cliente' }, { titulo: 'Fatura' }, { titulo: 'Forma' }, { titulo: 'Motivo' }, { titulo: 'Valor', direita: true }],
          linhas: estornos.map((e: any) => [fmtUS(diaDoRecebimento({ received_at: e.created_at })), nomeCliente(e.invoices?.clients),
            { valor: e.invoices?.number || '—', href: hrefDaFatura(e.invoice_id) }, FORMA[e.method] || e.method, e.reason || '—', Number(e.amount)]),
          total: ['Total', '', '', '', '', totalEst] },
        { titulo: 'Faturas canceladas', colunas: [{ titulo: 'Data' }, { titulo: 'Cliente' }, { titulo: 'Fatura' }, { titulo: 'Motivo' }, { titulo: 'Valor', direita: true }],
          linhas: cancel.map((c: any) => [fmtUS(diaDoRecebimento({ received_at: c.created_at })), nomeCliente(c.invoices?.clients),
            { valor: c.invoices?.number || '—', href: hrefDaFatura(c.invoice_id) }, c.reason || '—', Number(c.invoices?.total || 0)]),
          total: ['Total', '', '', '', totalCan] },
      ]
    }

    if (json) return NextResponse.json({ ok: true, report, from, to, resumo, dados })
    // Voltar sem histórico nem aba para fechar: o Financeiro com o quadro de
    // relatórios aberto e o mesmo período — não a tela inicial do Financeiro.
    return html(renderRelatorio({ titulo: meta.titulo, periodo: tituloPeriodo, resumo, secoes,
      voltarPara: voltarDosRelatoriosDoFinanceiro(from, to),
      dica: 'Clique numa linha para ver o que a compõe; o número da fatura abre a fatura.' }))
  } catch (e) {
    console.error('billing/reports:', e)
    return NextResponse.json({ error: (e as Error).message }, { status: 500 })
  }
}
