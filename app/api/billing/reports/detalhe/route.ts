// GET /api/billing/reports/detalhe?report=<id>&from=YYYY-MM-DD&to=YYYY-MM-DD&<chave>
//   faturamento  mes=YYYY-MM       as faturas emitidas e o que entrou no mês
//   recebimentos forma=… | cliente=…  os pagamentos daquela forma ou daquele cliente
//   aberto       cliente=…          as faturas em aberto do cliente, com o atraso
//   recorrente   contrato=<id>      as faturas que o contrato gerou
//   servicos     servico=…          os itens daquele serviço, com a fatura de cada um
//
// O detalhe de UMA linha de um relatório do Financeiro (decisão do sócio,
// 12/2026: "todos os relatórios clicáveis"). Exclusivo do sócio, como os
// relatórios (verRelatorios). Lê pelo MESMO leitor do relatório
// (lib/relatorios-financeiro-servidor.ts) e calcula pela MESMA agregação, no
// subconjunto da linha (lib/relatorios-financeiro.ts): a linha do relatório e
// o detalhe são recalculados aqui e precisam bater — detalhe que não confere
// não sai. Cada fatura listada abre a impressão.

import { NextRequest, NextResponse } from 'next/server'
import { getAuth, serviceDb } from '@/lib/api-auth'
import { permissoesFinanceiro, RECUSA } from '@/lib/billing-perms'
import { janelaDaFirma, dataDaFirma } from '@/lib/dia-da-firma'
import { rotuloDoIntervalo } from '@/lib/contrato-recorrente'
import {
  RELATORIOS, agregarFaturamento, agregarRecebimentos, agregarAberto, agregarServicos,
  detalheDoMes, detalheDosRecebimentos, detalheDoAberto, detalheDoServico, pedidoDoDetalhe,
  renderRelatorio, money, fmtUS, rotuloMes, nomeCliente, rotuloForma, diaDoRecebimento, saldoDaFatura, FAIXAS,
  hrefDaFatura, hrefDoRelatorio, round2, type Secao,
} from '@/lib/relatorios-financeiro'
import { valorMensalEquivalente, quandoCobra } from '@/lib/contrato-unico'
import { lerFaturamento, lerRecebimentos, lerAberto, lerRecorrente, lerFaturasDoContrato, lerServicos } from '@/lib/relatorios-financeiro-servidor'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const html = (s: string, status = 200) => new NextResponse(s, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })

/** "No relatório" e "soma do detalhe", lado a lado: quem abre vê que confere. */
const conferencia = (noRelatorio: number, soma: number) => [
  { rotulo: 'No relatório', valor: money(noRelatorio) },
  { rotulo: 'Soma do detalhe', valor: `${money(soma)}${round2(noRelatorio) === round2(soma) ? ' ✓' : ' ✗'}` },
]

export async function GET(req: NextRequest) {
  const auth = await getAuth()
  if (!auth?.isStaff) return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 })
  const perms = await permissoesFinanceiro(auth.userId)
  if (!perms.verRelatorios) return NextResponse.json({ error: RECUSA.relatorios }, { status: 403 })

  const sp = req.nextUrl.searchParams
  const chave = pedidoDoDetalhe(k => sp.get(k))
  if (!chave) return NextResponse.json({ error: 'Detalhe pedido sem a linha (abra pelo relatório).' }, { status: 400 })
  const hoje = dataDaFirma()
  const ano = hoje.slice(0, 4)
  const from = /^\d{4}-\d{2}-\d{2}$/.test(sp.get('from') || '') ? sp.get('from')! : `${ano}-01-01`
  const to = /^\d{4}-\d{2}-\d{2}$/.test(sp.get('to') || '') ? sp.get('to')! : `${ano}-12-31`
  if (from > to) return NextResponse.json({ error: 'Período inválido' }, { status: 400 })
  const janela = janelaDaFirma(from, to)
  const per = { from, to }
  const meta = RELATORIOS.find(r => r.id === chave.report)!
  const voltarPara = hrefDoRelatorio(chave.report, per)
  const periodo = `${fmtUS(from)} a ${fmtUS(to)}`
  const db = serviceDb()
  const pagina = (titulo: string, sub: string, resumo: { rotulo: string; valor: string }[], secoes: Secao[]) =>
    html(renderRelatorio({ titulo: `${meta.titulo} — ${titulo}`, periodo: sub, resumo, secoes, voltarPara }))
  const naoConfere = () => html(renderRelatorio({ titulo: 'Detalhe não confere com o relatório', periodo: '', voltarPara, secoes: [],
    resumo: [{ rotulo: 'O que houve', valor: 'A soma do detalhe não bate com a linha do relatório. É defeito do cálculo, não dos dados — avise a equipe técnica.' }] }), 500)
  const naoHa = (o: string) => html(renderRelatorio({ titulo: 'Linha não encontrada', periodo: '', voltarPara, secoes: [],
    resumo: [{ rotulo: 'O que houve', valor: `${o} não aparece neste relatório no período — ele pode ter mudado desde que você o abriu. Volte e abra de novo.` }] }), 404)

  try {
    if (chave.report === 'faturamento') {
      const { faturas, pagamentos } = await lerFaturamento(db, from, to, janela)
      const rel = agregarFaturamento(faturas, pagamentos).linhas.find(l => l.mes === chave.mes)
      const d = detalheDoMes(faturas, pagamentos, chave.mes)
      if (!rel || !d.linha) return naoHa(rotuloMes(chave.mes))
      const confere = (['qtd', 'emitido', 'recebidoDessas', 'aberto', 'recebidoNoMes'] as const).every(k => rel[k] === d.linha![k])
      if (!confere) return naoConfere()
      return pagina(rotuloMes(chave.mes), periodo, [
        ...conferencia(rel.emitido, round2(d.faturas.reduce((s, f) => s + Number(f.total), 0))),
        { rotulo: 'Entrou no mês', valor: money(rel.recebidoNoMes) },
      ], [
        { titulo: `Faturas emitidas em ${rotuloMes(chave.mes)}`,
          colunas: [{ titulo: 'Fatura' }, { titulo: 'Cliente' }, { titulo: 'Emissão' }, { titulo: 'Total', direita: true }, { titulo: 'Recebido', direita: true }, { titulo: 'Em aberto', direita: true }],
          linhas: d.faturas.map((f: any) => [{ valor: f.number || '—', href: hrefDaFatura(f.id) }, nomeCliente(f.clients), fmtUS(f.issue_date),
            Number(f.total), Number(f.paid_total || 0), Math.max(0, saldoDaFatura(f))]),
          total: ['Total', '', '', rel.emitido, rel.recebidoDessas, rel.aberto] },
        { titulo: `O que entrou em ${rotuloMes(chave.mes)} (de qualquer fatura)`,
          colunas: [{ titulo: 'Data' }, { titulo: 'Cliente' }, { titulo: 'Fatura' }, { titulo: 'Forma' }, { titulo: 'Valor', direita: true }],
          linhas: d.pagamentos.map((p: any) => [fmtUS(diaDoRecebimento(p)), nomeCliente(p.clients), { valor: p.invoices?.number || '—', href: hrefDaFatura(p.invoice_id) },
            rotuloForma(p), Number(p.amount)]),
          total: ['Total', '', '', '', rel.recebidoNoMes] },
      ])
    }

    if (chave.report === 'recebimentos') {
      const pagamentos = await lerRecebimentos(db, janela)
      const a = agregarRecebimentos(pagamentos)
      const porForma = 'forma' in chave
      const rel = porForma ? a.porForma.find(l => l.nome === chave.forma) : a.porCliente.find(l => l.nome === (chave as { cliente: string }).cliente)
      const d = detalheDosRecebimentos(pagamentos, porForma ? { forma: chave.forma } : { cliente: (chave as { cliente: string }).cliente })
      const nome = porForma ? chave.forma : (chave as { cliente: string }).cliente
      if (!rel) return naoHa(nome)
      if (rel.total !== d.total || rel.qtd !== d.qtd) return naoConfere()
      return pagina(nome, periodo, conferencia(rel.total, d.total), [{
        titulo: porForma ? `Pagamentos por ${nome}` : `Pagamentos de ${nome}`,
        colunas: [{ titulo: 'Data' }, { titulo: 'Cliente' }, { titulo: 'Fatura' }, { titulo: 'Forma' }, { titulo: 'Referência' }, { titulo: 'Valor', direita: true }],
        linhas: d.pagamentos.map((p: any) => [fmtUS(diaDoRecebimento(p)), nomeCliente(p.clients), { valor: p.invoices?.number || '—', href: hrefDaFatura(p.invoice_id) },
          rotuloForma(p), p.reference || '—', Number(p.amount)]),
        total: ['Total', '', '', '', String(d.qtd), d.total],
      }])
    }

    if (chave.report === 'aberto') {
      const faturas = await lerAberto(db)
      const rel = agregarAberto(faturas, hoje).linhas.find(l => l.nome === chave.cliente)
      const d = detalheDoAberto(faturas, hoje, chave.cliente)
      if (!rel || !d.linha) return naoHa(chave.cliente)
      if (rel.total !== d.linha.total || rel.faixas.some((v, i) => v !== d.linha!.faixas[i])) return naoConfere()
      return pagina(chave.cliente, `Posição em ${fmtUS(hoje)}`, conferencia(rel.total, round2(d.faturas.reduce((s, f) => s + f.saldo, 0))), [{
        titulo: `Faturas em aberto de ${chave.cliente}`,
        colunas: [{ titulo: 'Fatura' }, { titulo: 'Emissão' }, { titulo: 'Vencimento' }, { titulo: 'Atraso' }, { titulo: 'Total', direita: true }, { titulo: 'Em aberto', direita: true }],
        linhas: d.faturas.map((f: any) => [{ valor: f.number || '—', href: hrefDaFatura(f.id) }, fmtUS(f.issue_date), fmtUS(f.due_date) || '—', FAIXAS[f.faixa],
          Number(f.total), f.saldo]),
        total: ['Total', '', '', '', '', rel.total],
      }])
    }

    if (chave.report === 'recorrente') {
      const planos = await lerRecorrente(db)
      const plano: any = planos.find((p: any) => String(p.id) === chave.contrato && p.kind !== 'installment')
      if (!plano) return naoHa('Este contrato')
      const faturas = await lerFaturasDoContrato(db, plano.id)
      const emitido = round2(faturas.reduce((s, f) => s + Number(f.total), 0))
      return pagina(nomeCliente(plano.clients), `Posição em ${fmtUS(hoje)}`, [
        { rotulo: 'Serviço', valor: plano.description || (plano.kind === 'bookkeeping' ? 'Bookkeeping' : 'Serviço recorrente') },
        { rotulo: 'Cobrança', valor: `${rotuloDoIntervalo(plano.billing_interval)} · ${plano.collection_method === 'fatura' ? 'fatura' : 'débito'}` },
        { rotulo: 'Quando', valor: quandoCobra(plano) },
        { rotulo: 'Por cobrança', valor: money(Number(plano.monthly_amount || 0)) },
        { rotulo: 'Mensal (no relatório)', valor: money(valorMensalEquivalente(plano.monthly_amount, plano.billing_interval)) },
        { rotulo: 'Faturas geradas', valor: `${faturas.length} · ${money(emitido)}` },
      ], [{
        titulo: 'Faturas que o contrato gerou',
        colunas: [{ titulo: 'Fatura' }, { titulo: 'Emissão' }, { titulo: 'Vencimento' }, { titulo: 'Situação' }, { titulo: 'Total', direita: true }, { titulo: 'Recebido', direita: true }],
        linhas: faturas.map((f: any) => [{ valor: f.number || '—', href: hrefDaFatura(f.id) }, fmtUS(f.issue_date), fmtUS(f.due_date) || '—',
          ({ sent: 'enviada', partial: 'parcial', overdue: 'vencida', paid: 'paga', void: 'cancelada', draft: 'rascunho' } as Record<string, string>)[f.status] || f.status,
          Number(f.total), Number(f.paid_total || 0)]),
        total: ['Total', '', '', '', emitido, round2(faturas.reduce((s, f) => s + Number(f.paid_total || 0), 0))],
        nota: 'O contrato por débito gera a fatura do período no pagamento; o por fatura, na rotina diária. O "Mensal" do relatório é o valor de cada cobrança trazido para o mês (num trimestral, ÷ 3; num semanal, × 52 ÷ 12).',
      }])
    }

    if (chave.report === 'servicos') {
      const itens = await lerServicos(db, from, to)
      const rel = agregarServicos(itens).linhas.find(l => l.nome === chave.servico)
      const d = detalheDoServico(itens, chave.servico)
      if (!rel || !d.linha) return naoHa(chave.servico)
      if (rel.total !== d.linha.total || rel.qtd !== d.linha.qtd || rel.faturas !== d.linha.faturas) return naoConfere()
      return pagina(chave.servico, periodo, conferencia(rel.total, round2(d.itens.reduce((s, it) => s + Number(it.amount || 0), 0))), [{
        titulo: `Itens faturados: ${chave.servico}`,
        colunas: [{ titulo: 'Fatura' }, { titulo: 'Emissão' }, { titulo: 'Cliente' }, { titulo: 'Descrição na fatura' }, { titulo: 'Qtd', direita: true }, { titulo: 'Valor', direita: true }],
        linhas: d.itens.map((it: any) => [{ valor: it.invoices?.number || '—', href: hrefDaFatura(it.invoice_id) }, fmtUS(it.invoices?.issue_date),
          nomeCliente(it.invoices?.clients), it.description || '—', String(Number(it.qty || 1)), Number(it.amount || 0)]),
        total: ['Total', '', '', `${rel.faturas} fatura(s)`, String(rel.qtd), rel.total],
      }])
    }

    return NextResponse.json({ error: 'Detalhe não disponível para este relatório.' }, { status: 400 })
  } catch (e) {
    console.error('billing/reports/detalhe:', e)
    return html(renderRelatorio({ titulo: 'Detalhe não gerado', periodo: '', voltarPara, secoes: [],
      resumo: [{ rotulo: 'O que houve', valor: (e as Error).message }] }), 500)
  }
}
