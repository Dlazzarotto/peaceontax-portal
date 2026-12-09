// GET /api/bookkeeping/balance-sheet/detalhe?clientId=&asOf=YYYY-MM-DD&linha=…[&id=][&conta=][&from=]
//   linha: banco (id = conta bancária ou cartão) · sem-conta · ativo|passivo|patrimonio (conta = do plano)
//          · lucros (Retained Earnings) · aguardando (Transactions Awaiting Review)
//
// O detalhe de UMA linha do Balance Sheet: os lançamentos que a compõem, pela
// MESMA conta do Balanço (lib/balanco.ts: `detalharLinha` sai da mesma
// preparação e da mesma `destinoNoBalanco` que `montarBalanco`), lidos pelo
// MESMO leitor (lib/balanco-servidor.ts). Antes de mostrar, confere contra o
// Balanço montado (`valorDaLinhaNoBalanco`) e a soma das partes
// (`detalheFecha`): detalhe que não fecha com a linha não sai — mostraria um
// número que o Balanço não diz.
//
// Quem pode (decisão do sócio, 11/2026): SÓ o sócio e o gerente, por nível
// (lib/balanco-detalhe.ts: `podeDetalharBalanco`), com acesso ao cliente
// (`canAccessClient`). O assistente e o cliente pelo portal são recusados aqui
// — a rota do Balanço nem desenha o link para eles, mas a trava é esta.
// Abre na mesma aba, a partir da linha do Balanço: o Voltar volta a ele.

import { NextRequest, NextResponse } from 'next/server'
import { getAuth, canAccessClient, serviceDb } from '@/lib/api-auth'
import { getStaffLevel } from '@/lib/staff-perms'
import { barraDoRelatorio, META_RELATORIO } from '@/lib/relatorio-barra'
import { dataDeCorteDosParametros } from '@/lib/periodo-relatorio'
import { lerLivroDoBalanco } from '@/lib/balanco-servidor'
import { montarBalanco, detalharLinha, detalheFecha, valorDaLinhaNoBalanco, type LinhaDoBalanco } from '@/lib/balanco'
import {
  podeDetalharBalanco, linhaDosParametros, hrefDoDetalhe, hrefDoBalanco, hrefDoResultado, htmlDoDetalhe, htmlDoErro,
  type ContaNoBanking,
} from '@/lib/balanco-detalhe'

export const dynamic = 'force-dynamic'
// Lê todos os lançamentos do cliente, como o Balanço, em páginas de mil.
export const maxDuration = 60

export async function GET(req: NextRequest) {
  // Quem chama, antes de tudo (a recusa sai mais abaixo, já com a página).
  const auth = await getAuth()
  const sp = req.nextUrl.searchParams
  const clientId = sp.get('clientId')
  const cutoff = dataDeCorteDosParametros(k => sp.get(k))
  const linha = linhaDosParametros(k => sp.get(k))
  // clientId vira parte de URL (o Voltar, os links do detalhe)
  const idValido = !!clientId && /^[0-9a-fA-F-]{36}$/.test(clientId)
  const base = { clientId: idValido ? clientId! : '', asOf: cutoff || '', from: sp.get('from') }
  const barra = barraDoRelatorio({
    voltarPara: idValido && cutoff ? hrefDoBalanco(base) : '/dashboard',
    rotuloVoltar: 'Voltar ao Balanço',
    painelPara: '/dashboard',
  })
  const pagina = (status: number, titulo: string, mensagem: string) =>
    new NextResponse(htmlDoErro(titulo, mensagem, META_RELATORIO, barra),
      { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store, max-age=0' } })

  if (!auth?.isStaff) return pagina(403, 'Acesso restrito', 'O detalhe do Balanço é da equipe — do sócio e do gerente.')
  if (!idValido || !cutoff || !linha) {
    return pagina(400, 'Pedido incompleto', 'Faltou o cliente, a data do Balanço ou a linha. Abra o detalhe clicando numa linha do Balanço.')
  }
  if (!podeDetalharBalanco(await getStaffLevel(auth.userId))) {
    return pagina(403, 'Só o sócio e o gerente', 'Abrir as linhas do Balanço é do sócio e do gerente (decisão do sócio).')
  }
  if (!(await canAccessClient(auth, clientId!))) return pagina(403, 'Sem acesso', 'Você não tem acesso a este cliente.')

  const db = serviceDb()
  const livro = await lerLivroDoBalanco(db, clientId!, { detalhe: true })
  if ('erro' in livro) return pagina(500, 'Detalhe não gerado', livro.erro)

  const entrada = { contas: livro.contas, lancamentos: livro.lancamentos, conciliacoes: livro.conciliacoes, plano: livro.plano, corte: cutoff }
  const b = montarBalanco(entrada)
  if (!b.fecha) return pagina(500, 'Detalhe não gerado', 'O Balanço desta data não fecha — o detalhe de uma linha dele também não sai.')

  const det = detalharLinha(entrada, linha)
  const noBalanco = valorDaLinhaNoBalanco(b, linha)
  if (!det || noBalanco === null) {
    return pagina(404, 'Linha não encontrada', 'Esta linha não existe no Balanço desta data (a conta é de outro cliente, ou compõe o Retained Earnings).')
  }
  // A mesma conta, por dois caminhos: se divergirem, o detalhe mostraria um
  // número que o Balanço não diz — e não sai.
  if (det.valor !== noBalanco || !detalheFecha(det)) {
    return pagina(500, 'Detalhe não confere com o Balanço',
      'A soma dos lançamentos desta linha não bate com o número do Balanço. É defeito do cálculo, não do livro — avise a equipe técnica.')
  }

  const contas = new Map<string, ContaNoBanking>(livro.contas.map(c => [String(c.id), {
    nome: String(c.name || 'Account'),
    ativa: c.active !== false,
  }]))
  const html = htmlDoDetalhe({
    empresa: livro.cliente?.business_name || livro.cliente?.name || 'Client',
    corte: cutoff,
    detalhe: det,
    contas,
    hrefDoAno: (ano: number) => hrefDoResultado(clientId!, `${ano}-01-01`, `${ano}-12-31`),
    hrefDaConta: (id: string) => hrefDoDetalhe(base, { tipo: 'banco', id } satisfies LinhaDoBalanco),
    meta: META_RELATORIO,
    barra,
    agora: new Date(),
  })
  return new NextResponse(html, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store, max-age=0' } })
}
