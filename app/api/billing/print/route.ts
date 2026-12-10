// /api/billing/print?id=...[&volta=parcelamentos] — fatura ou orçamento em formato de impressão
//
// Mesmo padrão dos relatórios contábeis: preto e branco, Georgia,
// timbre com a logo, pronto para imprimir ou salvar em PDF pelo navegador.
//
// QUEM PODE: a equipe, com acesso ao cliente (`canAccessClient`: o escopo por
// tipo e o caixa da firma) e ao alcance desta fatura (`podeAbrirFatura`: o
// sócio sempre; os outros, a que emitiram, `verTodasFaturas` ou a janela de
// consulta viva) — a MESMA regra da rota de faturas e da aba Parcelamentos.
// Antes bastava ser da equipe: com o id, imprimia-se qualquer fatura da
// carteira, inclusive a de empresa que o assistente não pode abrir.
//
// TUDO o que vem do banco é escapado: o nome do cliente é digitado por ele no
// convite, e um nome com <script> rodaria na sessão de quem imprime.

import { NextRequest, NextResponse } from 'next/server'
import { getAuth, canAccessClient, serviceDb } from '@/lib/api-auth'
import { permissoesFinanceiro } from '@/lib/billing-perms'
import { barraDoRelatorio, escaparHtml, META_RELATORIO } from '@/lib/relatorio-barra'
import { podeAbrirFatura } from '@/lib/escopo-faturas'
import { quemConsulta } from '@/lib/escopo-faturas-servidor'

export const dynamic = 'force-dynamic'

const FIRM = {
  name: 'Peace on Tax Corp',
  address: '75 Pleasant St Suite 119, Malden, MA 02148',
  phone: '(833) 732-2327',
  email: 'info@peaceontax.com',
  site: 'peaceontax.com',
  logo: 'https://peaceontax-portal.vercel.app/logo.png',
}

const money = (v: any) =>
  `$${Number(v || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

// Escapada aqui dentro: a data vem do banco como texto.
const dataUS = (d: string | null) => {
  if (!d) return '—'
  const [y, m, dia] = String(d).slice(0, 10).split('-')
  return escaparHtml(`${m}/${dia}/${y}`)
}

// Situação da parcela no impresso. O plano cancelado marca as que sobraram como
// `canceled` — antes elas saíam como "a vencer", e o cliente esperava um débito
// que não vinha mais.
const SITUACAO_DA_PARCELA: Record<string, string> = {
  paid: 'paga', failed: 'recusada', canceled: 'cancelada', scheduled: 'a vencer',
}
const ABERTAS = ['scheduled', 'failed']

const FORMAS: Record<string, string> = {
  card: 'Cartão', ach: 'Débito em conta (ACH)', zelle: 'Zelle', venmo: 'Venmo',
  cash: 'Dinheiro', check: 'Cheque', wire: 'Wire', external: 'Financiadora', other: 'Outro',
}

export async function GET(req: NextRequest) {
  const auth = await getAuth()
  if (!auth?.isStaff) return new NextResponse('Acesso restrito', { status: 403 })
  const perms = await permissoesFinanceiro(auth.userId)

  const id = req.nextUrl.searchParams.get('id')
  if (!id) return new NextResponse('id obrigatório', { status: 400 })

  // Aberta da aba Parcelamentos, a volta sem histórico cai nela. Destino FIXO:
  // o parâmetro escolhe entre dois caminhos nossos, nunca vira URL.
  const barra = barraDoRelatorio({
    voltarPara: req.nextUrl.searchParams.get('volta') === 'parcelamentos' ? '/dashboard/billing?aba=parcelamentos' : '/dashboard/billing',
    rotuloImprimir: 'Imprimir / Salvar PDF',
  })
  // A recusa abre numa aba: uma página, não um texto cru.
  const recusa = (status: number, titulo: string, texto: string) => new NextResponse(
    `<!DOCTYPE html><html><head><meta charset="utf-8">${META_RELATORIO}<title>${escaparHtml(titulo)}</title>
<style>body { font-family: Georgia, "Times New Roman", serif; max-width: 680px; margin: 90px auto; padding: 0 20px; }
h2 { font-size: 18px; } p { font-size: 14px; line-height: 1.6; } ${barra.css}</style></head><body>
${barra.html}<h2>${escaparHtml(titulo)}</h2><p>${escaparHtml(texto)}</p></body></html>`,
    { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })

  const db = serviceDb()

  // Busca sem enumerar colunas do cliente: assim a impressão não quebra
  // se a tabela não tiver algum campo de endereço.
  const { data: inv, error: errInv } = await db.from('invoices')
    .select('*').eq('id', id).maybeSingle()

  if (errInv) {
    return new NextResponse(`Erro ao buscar o documento: ${errInv.message}`, { status: 500 })
  }
  if (!inv) return new NextResponse('Documento não encontrado', { status: 404 })

  // O escopo por tipo e o alcance da fatura, ANTES de ler o resto.
  if (!(await canAccessClient(auth, inv.client_id))) {
    return recusa(403, 'Sem acesso a este cliente', 'Esta fatura é de um cliente que o seu acesso não alcança.')
  }
  const quem = await quemConsulta(db, auth.userId, perms)
  if ('erro' in quem) return recusa(500, 'Não foi possível conferir o acesso', quem.erro)
  if (!podeAbrirFatura(quem, inv)) {
    return recusa(403, 'Fatura de outra pessoa',
      'Abrir fatura de outro emissor precisa de autorização de consulta de gerente ou sócio, com motivo. '
      + 'Peça em Financeiro → Faturas, ao buscar outro período ou emissor; liberada, ela vale 30 minutos.')
  }

  // Cada consulta responde pelo proprio erro. Sem isto, a consulta que
  // falhasse virava lista vazia e o IMPRESSO saia errado: sem itens mas com o
  // total, ou sem os pagamentos ja feitos -- entregue a um cliente que pagou.
  // Documento que sai do predio nao pode sair incompleto em silencio.
  const [
    { data: cli, error: errCli },
    { data: itens, error: errItens },
    { data: pagos, error: errPagos },
    { data: parcelas, error: errParcelas },
  ] = await Promise.all([
    db.from('clients').select('*').eq('id', inv.client_id).maybeSingle(),
    db.from('invoice_items').select('*').eq('invoice_id', id).order('sort'),
    db.from('invoice_payments').select('amount, method, reference, received_at, financier')
      .eq('invoice_id', id).order('received_at'),
    db.from('invoice_installments').select('seq, due_date, amount, status')
      .eq('invoice_id', id).order('seq'),
  ])

  for (const [oque, err] of [['o cliente', errCli], ['os itens', errItens],
                             ['os pagamentos', errPagos], ['as parcelas', errParcelas]] as const) {
    if (err) return new NextResponse(
      `Nao foi possivel imprimir: falhou ao buscar ${oque} (${err.message}). ` +
      `O documento nao foi gerado -- imprimir incompleto seria pior.`, { status: 500 })
  }

  const c: any = cli || {}
  const nome = c.business_name || c.name || '—'
  const ehOrcamento = inv.doc_type === 'estimate'
  const saldo = Number(inv.total) - Number(inv.paid_total)

  // Colunas reais da tabela: address_line1, address_line2, city, state, zip
  const endereco = [
    c.address_line1,
    c.address_line2,
    [[c.city, c.state].filter(Boolean).join(', '), c.zip].filter(Boolean).join(' '),
  ].filter(Boolean).map(escaparHtml).join('<br>')
  const contato = escaparHtml([c.email, c.phone].filter(Boolean).join(' · '))

  const linhasItens = (itens || []).map((i: any) => `
    <tr>
      <td>${escaparHtml(i.description)}</td>
      <td class="num">${Number(i.qty)}</td>
      <td class="num">${money(i.unit_price)}</td>
      <td class="num">${money(i.amount)}</td>
    </tr>`).join('')

  // O que falta pagar é o SALDO da fatura (total menos o recebido): é a dívida
  // de verdade, e inclui a entrada ainda não paga, que não é linha do
  // cronograma. Na fatura cancelada não há o que pagar.
  const abertas = (parcelas || []).filter((p: any) => ABERTAS.includes(String(p.status))).length
  const blocoParcelas = (parcelas || []).length ? `
    <h3>Parcelamento</h3>
    <table class="lista">
      <thead><tr><th>Parcela</th><th>Vencimento</th><th class="num">Valor</th><th>Situação</th></tr></thead>
      <tbody>
        ${(parcelas || []).map((p: any) => `
          <tr>
            <td>${Number(p.seq)}ª</td>
            <td>${dataUS(p.due_date)}</td>
            <td class="num">${money(p.amount)}</td>
            <td>${SITUACAO_DA_PARCELA[String(p.status)] || 'a vencer'}</td>
          </tr>`).join('')}
      </tbody>
      ${!ehOrcamento && inv.status !== 'void' ? `<tfoot><tr class="falta">
        <td colspan="2">Falta pagar</td>
        <td class="num">${money(Math.max(saldo, 0))}</td>
        <td>${abertas ? `${abertas} parcela${abertas > 1 ? 's' : ''} em aberto` : ''}</td>
      </tr></tfoot>` : ''}
    </table>` : ''

  const blocoPagamentos = (pagos || []).length ? `
    <h3>Pagamentos recebidos</h3>
    <table class="lista">
      <thead><tr><th>Data</th><th>Forma</th><th>Referência</th><th class="num">Valor</th></tr></thead>
      <tbody>
        ${(pagos || []).map((p: any) => `
          <tr>
            <td>${dataUS(String(p.received_at).slice(0, 10))}</td>
            <td>${escaparHtml([FORMAS[p.method] || p.method, p.financier].filter(Boolean).join(' — '))}</td>
            <td>${escaparHtml(p.reference || '—')}</td>
            <td class="num">${money(p.amount)}</td>
          </tr>`).join('')}
      </tbody>
    </table>` : ''

  // Carimbo PAID: só em FATURA quitada, nunca em orçamento nem em fatura
  // cancelada. O cliente que paga no balcão sai com o comprovante na mão, e
  // quem recebe por e-mail vê na primeira olhada que não deve nada.
  // A data é a do ÚLTIMO recebimento (é quando a dívida acabou), não a de hoje:
  // reimprimir o documento meses depois não pode mudar o que ele atesta.
  const quitada = !ehOrcamento && inv.status !== 'void'
    && Number(inv.total) > 0 && saldo <= 0.005
  const ultimoPag = (pagos || []).length ? (pagos as any[])[(pagos as any[]).length - 1] : null
  const formasUsadas = Array.from(new Set((pagos || []).map((p: any) => FORMAS[p.method] || p.method)))
  const carimbo = quitada ? `
  <div class="carimbo" aria-label="Fatura paga">
    <div class="carimbo-palavra">PAID</div>
    <div class="carimbo-linha">${dataUS(ultimoPag?.received_at || inv.updated_at)}</div>
    ${formasUsadas.length ? `<div class="carimbo-linha">${escaparHtml(formasUsadas.join(' + '))}</div>` : ''}
  </div>` : ''

  const html = `<!DOCTYPE html><html><head><meta charset="utf-8">${META_RELATORIO}
<title>${escaparHtml(inv.number)} — ${FIRM.name}</title><style>
  body { font-family: Georgia, "Times New Roman", serif; font-size: 12.5px; color:#000;
         margin: 34px 44px; line-height: 1.6; }
  .timbre { display:flex; align-items:center; gap:14px; border-bottom:2px solid #000;
            padding-bottom:12px; margin-bottom:18px; }
  .timbre img { height:44px; }
  .marca { font-size:19px; font-weight:700; }
  .contato { font-size:10.5px; line-height:1.5; }
  .topo { display:flex; justify-content:space-between; gap:30px; margin-bottom:18px; }
  .titulo { font-size:22px; font-weight:700; letter-spacing:1px; text-align:right; }
  .numero { font-size:13px; text-align:right; }
  .para { border:1px solid #000; padding:10px 13px; font-size:12px; min-width:270px; }
  .rotulo { font-size:9.5px; letter-spacing:0.6px; color:#444; text-transform:uppercase; }
  table { width:100%; border-collapse:collapse; margin:14px 0; font-size:12px; }
  th { text-align:left; font-size:10px; letter-spacing:0.6px; text-transform:uppercase;
       border-bottom:1.5px solid #000; padding:7px 8px; }
  td { padding:7px 8px; border-bottom:1px solid #ccc; }
  .num { text-align:right; font-variant-numeric: tabular-nums; white-space:nowrap; }
  .totais { width:290px; margin-left:auto; margin-top:6px; }
  .totais td { border:none; padding:4px 8px; }
  .totais .destaque td { border-top:1.5px solid #000; border-bottom:3px double #000;
                         font-weight:700; font-size:14px; }
  h3 { font-size:12px; text-transform:uppercase; letter-spacing:0.8px;
       border-bottom:1px solid #000; padding-bottom:3px; margin:22px 0 4px; }
  .obs { border-left:3px solid #000; padding-left:10px; font-size:11.5px; margin-top:16px; }
  .lista tfoot tr.falta td { font-weight:700; border-top:1.5px solid #000; border-bottom:none; }
  .rodape { margin-top:26px; border-top:1px solid #000; padding-top:8px;
            font-size:10px; text-align:center; }
  /* Carimbo de quitação, inclinado como um carimbo de borracha. Fica AO LADO
     dos totais, no fluxo — a primeira versão era posicionada por cima e
     cobria Total, Recebido e Quitada, justamente os números que importam.
     No fluxo, também não depende de quantos itens a fatura tem. */
  .fecho { display:flex; align-items:center; gap:24px; margin-top:6px; }
  .fecho .totais { margin-left:auto; margin-top:0; }
  .carimbo {
    flex:0 0 auto; transform:rotate(-8deg); margin-left:8px;
    border:4px double #1A6B4A; border-radius:10px; padding:6px 22px 8px;
    text-align:center; color:#1A6B4A;
  }
  .carimbo-palavra {
    font-family:Georgia,serif; font-size:40px; font-weight:700;
    letter-spacing:6px; line-height:1.05;
  }
  .carimbo-linha { font-size:11px; letter-spacing:1.4px; text-transform:uppercase; }
  @media (max-width:640px) {
    .fecho { flex-direction:column-reverse; align-items:stretch; gap:14px; }
    .carimbo { align-self:flex-start; margin-left:0; }
    .carimbo-palavra { font-size:32px; }
  }
  ${barra.css}
  @media print {
    body { margin:0; }
    /* Sem isto o navegador imprime o carimbo desbotado ou some com a cor */
    .carimbo { -webkit-print-color-adjust:exact; print-color-adjust:exact; }
  }
</style></head><body>
  ${barra.html}

  <div class="timbre">
    <img src="${FIRM.logo}" alt="${FIRM.name}" />
    <div>
      <div class="marca">${FIRM.name}</div>
      <div class="contato">${FIRM.address}<br>${FIRM.phone} · ${FIRM.email} · ${FIRM.site}</div>
    </div>
  </div>

  <div class="topo">
    <div class="para">
      <div class="rotulo">${ehOrcamento ? 'Orçamento para' : 'Fatura para'}</div>
      <b>${escaparHtml(nome)}</b><br>
      ${endereco ? endereco + '<br>' : ''}
      ${contato}
    </div>
    <div>
      <div class="titulo">${ehOrcamento ? 'ORÇAMENTO' : 'FATURA'}</div>
      <div class="numero">
        <b>${escaparHtml(inv.number)}</b><br>
        Emissão: ${dataUS(inv.issue_date)}<br>
        ${inv.due_date ? `Vencimento: ${dataUS(inv.due_date)}` : ''}
      </div>
    </div>
  </div>

  <table>
    <thead>
      <tr><th>Descrição</th><th class="num">Qtd</th><th class="num">Preço</th><th class="num">Valor</th></tr>
    </thead>
    <tbody>${linhasItens || '<tr><td colspan="4">Sem itens.</td></tr>'}</tbody>
  </table>

  <div class="fecho">
    ${carimbo}
    <table class="totais">
      <tr><td>Subtotal</td><td class="num">${money(inv.subtotal)}</td></tr>
      ${Number(inv.discount) > 0 ? `<tr><td>Desconto</td><td class="num">- ${money(inv.discount)}</td></tr>` : ''}
      <tr class="destaque"><td>Total</td><td class="num">${money(inv.total)}</td></tr>
      ${Number(inv.paid_total) > 0 ? `
        <tr><td>Recebido</td><td class="num">- ${money(inv.paid_total)}</td></tr>
        <tr class="destaque"><td>${saldo > 0 ? 'Saldo devedor' : 'Quitada'}</td>
            <td class="num">${money(Math.max(saldo, 0))}</td></tr>` : ''}
    </table>
  </div>

  ${blocoParcelas}
  ${blocoPagamentos}

  ${inv.notes ? `<div class="obs"><b>Observações:</b> ${escaparHtml(inv.notes)}</div>` : ''}

  ${ehOrcamento
    ? `<div class="obs">Este orçamento é válido por 30 dias a partir da data de emissão.</div>`
    : saldo > 0
      // Parcelada com parcela em aberto: o vencimento gravado é o da 1ª
      // parcela, e "Pagamento até" ele dizia ao cliente que a fatura inteira
      // vencia ali. Plano cancelado (nenhuma em aberto) volta ao vencimento.
      ? abertas > 0
        ? `<div class="obs">Pagamento conforme o parcelamento acima. Dúvidas: ${FIRM.phone}.</div>`
        : `<div class="obs">Pagamento até ${dataUS(inv.due_date)}. Dúvidas: ${FIRM.phone}.</div>`
      : `<div class="obs">Documento quitado. Obrigado pela preferência.</div>`}

  <div class="rodape">${FIRM.name} — ${FIRM.address} — ${FIRM.phone} — ${FIRM.site}</div>
</body></html>`

  return new NextResponse(html, {
    headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
  })
}
