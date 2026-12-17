// GET /api/bookkeeping/bens/relatorio?clientId=…[&ate=YYYY-MM-DD]
//   O cadastro de bens (Fixed Asset Register) numa data, para imprimir:
//   custo, depreciação acumulada NO LIVRO, valor contábil e a depreciação do
//   ano até a data, por categoria; os baixados até a data à parte. Equipe com
//   acesso ao cliente.
//
// Lê pela MESMA leitura da tela e do lançamento (lib/bens-servidor.ts) e
// calcula pelas MESMAS funções (lib/depreciacao.ts): o impresso não tem conta
// própria. Na tela vai junto a conferência com o Balanço (as contas dos bens:
// o saldo do demonstrativo contra o que o cadastro explica) e a depreciação
// ainda não lançada — as duas em `.so-tela`, fora da impressão.

import { NextRequest, NextResponse } from 'next/server'
import { getAuth, canAccessClient, serviceDb } from '@/lib/api-auth'
import { barraDoRelatorio, META_RELATORIO, voltarParaAbaDoLivro } from '@/lib/relatorio-barra'
import { idDaFirma } from '@/lib/caixa-firma'
import { dataDaFirma } from '@/lib/dia-da-firma'
import { carimboDoRodape } from '@/lib/demonstrativo'
import { dataValida, situacaoNaData, conferirComOLivro } from '@/lib/depreciacao'
import { lerBens, saldosNoBalanco } from '@/lib/bens-servidor'
import { MIGRACAO_RAZAO } from '@/lib/razao-servidor'
import { htmlDoCadastroDeBens, CSS_DOS_IMPRESSOS, TIMBRE_DA_FIRMA, rodapeDoImpresso } from '@/lib/razao-impresso'
import { escaparHtml } from '@/lib/relatorio-barra'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
const html = (corpo: string, status = 200) =>
  new NextResponse(corpo, { status, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store, max-age=0' } })
const erro = (msg: string, status: number) =>
  html(`<!doctype html><html><head><meta charset="utf-8">${META_RELATORIO}<title>Fixed Asset Register</title></head>
  <body style="font-family:Georgia,serif;max-width:700px;margin:40px auto;padding:0 20px">
  <h2 style="color:#b02020">Cadastro de bens não gerado</h2><p style="font-size:14px">${escaparHtml(msg)}</p></body></html>`, status)

export async function GET(req: NextRequest) {
  const auth = await getAuth()
  if (!auth?.isStaff) return NextResponse.json({ error: 'Acesso restrito' }, { status: 403 })
  const sp = req.nextUrl.searchParams
  const clientId = sp.get('clientId') || ''
  if (!UUID.test(clientId)) return NextResponse.json({ error: 'clientId inválido' }, { status: 400 })
  if (!(await canAccessClient(auth, clientId))) return NextResponse.json({ error: 'Sem acesso' }, { status: 403 })
  const ate = sp.get('ate') || dataDaFirma()
  if (!dataValida(ate)) return NextResponse.json({ error: 'Data inválida.' }, { status: 400 })

  const db = serviceDb()
  const [{ data: cliente, error: errCliente }, lidos] = await Promise.all([
    db.from('clients').select('name, business_name').eq('id', clientId).maybeSingle(),
    lerBens(db, clientId),
  ])
  if (errCliente) return erro(`falhou ao ler o cliente: ${errCliente.message}`, 500)
  if ('erro' in lidos) return erro(lidos.erro, 500)
  if (!lidos.disponivel) return erro(MIGRACAO_RAZAO, 409)

  // A conferência lê o livro inteiro; se falhar, o cadastro sai e diz que ela não foi feita
  const saldos = await saldosNoBalanco(db, clientId, ate)
  const conferencia = 'erro' in saldos ? null
    : conferirComOLivro({ bens: lidos.bens, linhasPorBem: lidos.linhasPorBem, data: ate, saldoNoLivro: saldos.saldo })

  const firmaId = await idDaFirma(db)
  const barra = barraDoRelatorio({ voltarPara: voltarParaAbaDoLivro({ clientId, ehFirma: firmaId === clientId, vista: 'bens' }) })
  const nome = (cliente as any)?.business_name || (cliente as any)?.name || 'Client'
  const miolo = htmlDoCadastroDeBens({
    cliente: nome, data: ate,
    bens: lidos.bens.map(b => ({ ...b, situacaoNaData: situacaoNaData(b, lidos.linhasPorBem.get(b.id) || [], ate) })),
    conferencia, erroDaConferencia: 'erro' in saldos ? saldos.erro : null,
  })
  return html(`<!doctype html><html><head><meta charset="utf-8">${META_RELATORIO}
  <title>Fixed Asset Register — ${escaparHtml(nome)}</title>
  <style>${CSS_DOS_IMPRESSOS}${barra.css}</style></head><body>
  ${barra.html}
  ${TIMBRE_DA_FIRMA}
  ${miolo}
  ${rodapeDoImpresso(carimboDoRodape(new Date()))}
  </body></html>`)
}
