// /api/bookkeeping/w9 — o W-9 de UM prestador de um cliente (a tela que a
// coluna "W-9" do 1099 abre)
//
// GET  ?clientId&prestador
//        → o W-9 que vale (sem o número inteiro), o histórico, o quadro do
//          solicitante para o formulário e o que quem chama pode fazer —
//          inclusive se o DONO já imprime o W-9 dele completo
//          (`imprimirInteiro`, pela mesma conta do impresso)
// POST { acao: 'salvar', clientId, prestador, dados, papelAssinado, dataDoPapel }
//        → grava o W-9 que o pagador preencheu no modelo do IRS: a equipe
//          (origem 'equipe') ou o cliente empresa pelo portal ('cliente');
//          quem salvou vem da sessão, nunca do corpo
// POST { acao: 'revelar', id, senha, motivo }
//        → o número inteiro na tela: sócio e gerente, com a PRÓPRIA senha e o
//          motivo (princípio 3); a trilha (payee_w9_views) vem antes
// POST { acao: 'anular', id, senha, motivo } → sócio e gerente, com a PRÓPRIA senha e o
//        motivo; nunca apaga (o anterior volta a valer)
//
// QUEM: lib/w9-acesso.ts — a equipe com `canAccessClient` (o escopo por tipo
// vale aqui: o W-9 é da empresa) e o CLIENTE empresa, pelo portal, só no
// próprio cadastro. O número inteiro nunca vai à TELA do portal: o dono o
// tem na cópia impressa (/api/bookkeeping/w9/impresso), com a própria senha.

import { NextRequest, NextResponse } from 'next/server'
import { getAuth, serviceDb } from '@/lib/api-auth'
import { getUser } from '@/lib/supabase-server'
import { conferirSenhaDaPessoa } from '@/lib/senha-da-pessoa'
import { dataDaFirma } from '@/lib/dia-da-firma'
import { ipDe, navegadorDe } from '@/lib/aceite-por-clique'
import {
  validarW9, w9Atual, resumoDoW9, tinMascarado, dataDoW9, podeRevelarW9, assinadoPeloPrestador,
  chaveDoPrestadorW9, ROTULO_DA_CLASSIFICACAO, ehCorporacao, TELA_W9, impressaoInteira,
} from '@/lib/w9'
import { problemaDaChaveDoW9, SemChaveDoW9 } from '@/lib/w9-cripto'
import { linhasDoSolicitante } from '@/lib/w9-impresso'
import { acessoAoW9, recusouW9, type QuemAbreOW9 } from '@/lib/w9-acesso'
import {
  historicoDoPrestador, gravarW9, revelarTin, anularW9, clienteDoW9, salvarW9Disponivel, porQueNaoImprimeInteiro,
  FaltaMigracaoDoW9, FaltaMigracaoDoW9Portal, MIGRACAO_W9,
} from '@/lib/w9-servidor'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
const json = (corpo: any, status = 200) => NextResponse.json(corpo, { status })

/** QUEM chama e se pode abrir ESTE cliente (a regra mora em lib/w9-acesso.ts). */
async function quemChama(clientId: unknown): Promise<QuemAbreOW9 | NextResponse> {
  const a = await acessoAoW9(clientId, await getAuth(), getUser)
  return recusouW9(a) ? json({ error: a.erro }, a.status) : a
}

/**
 * A recusa, para quem chama: a equipe lê o motivo técnico (qual migração, a
 * chave); o cliente lê que salvar ainda não está disponível — o nome de um
 * arquivo SQL não diz nada a ele.
 */
const falha = (e: any, quem?: QuemAbreOW9) => {
  const tecnico = e instanceof FaltaMigracaoDoW9 || e instanceof FaltaMigracaoDoW9Portal || e instanceof SemChaveDoW9
  if (tecnico) return json({ error: quem?.tipo === 'cliente' ? TELA_W9[quem.idioma].semSalvar : String(e.message) }, 409)
  return json({ error: String(e?.message || e) }, 500)
}

/**
 * Por que não dá para salvar agora (null = dá): a chave (o número nunca vai
 * em claro) e as duas migrações. A MESMA conta no GET (o botão) e no POST (a
 * trava) — a tela não esconde o que a rota aceitaria, nem oferece o que ela
 * recusa.
 */
async function porQueNaoSalva(db: any): Promise<string | null> {
  const problema = problemaDaChaveDoW9()
  if (problema) return problema
  const s = await salvarW9Disponivel(db)
  return s.ok === false ? s.motivo : null
}

/** O W-9 para a tela: tudo, menos o número inteiro. */
function paraATela(r: any, atualId: string | null) {
  return {
    id: r.id, atual: r.id === atualId, origem: r.origem, criadoEm: r.criado_em, data: dataDoW9(r),
    nome: r.nome, nomeEmpresa: r.nome_empresa, classificacao: r.classificacao, llcTipo: r.llc_tipo,
    outraClassificacao: r.outra_classificacao,
    rotuloClassificacao: `${ROTULO_DA_CLASSIFICACAO[r.classificacao as keyof typeof ROTULO_DA_CLASSIFICACAO] || r.classificacao}${r.llc_tipo ? ` (${r.llc_tipo})` : ''}${r.outra_classificacao ? ` — ${r.outra_classificacao}` : ''}`,
    corporacao: ehCorporacao(r.classificacao, r.llc_tipo),
    endereco: r.endereco, cidadeEstadoCep: r.cidade_estado_cep, numerosConta: r.numeros_conta,
    codigoIsencao: r.codigo_isencao, codigoFatca: r.codigo_fatca, sociosEstrangeiros: r.socios_estrangeiros,
    tin: tinMascarado(r.tin_tipo, r.tin_final), tinTipo: r.tin_tipo, retencaoBackup: r.retencao_backup,
    assinado: assinadoPeloPrestador(r),
    anulado: r.anulado_em ? { em: r.anulado_em, motivo: r.motivo_anulacao } : null,
  }
}

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams
  const clientId = sp.get('clientId') || ''
  const quem = await quemChama(clientId)
  if (quem instanceof NextResponse) return quem
  const prestador = String(sp.get('prestador') || '').replace(/\s+/g, ' ').trim()
  if (!chaveDoPrestadorW9(prestador)) return json({ error: 'Informe o prestador (o nome como está no livro).' }, 400)

  const db = serviceDb()
  const { data: cliente, error: eCli } = await db.from('clients')
    .select('name, business_name, address_line1, address_line2, city, state, zip').eq('id', clientId).maybeSingle()
  if (eCli) return json({ error: `Cliente não lido: ${eCli.message}` }, 500)
  let hist: Awaited<ReturnType<typeof historicoDoPrestador>>
  try { hist = await historicoDoPrestador(db, clientId, prestador) } catch (e) { return falha(e, quem) }
  const equipe = quem.tipo === 'equipe'
  const T = TELA_W9[quem.idioma]
  const base = {
    modo: quem.tipo, idioma: quem.idioma, prestador,
    cliente: { id: clientId, nome: (cliente as any)?.business_name || (cliente as any)?.name || '', solicitante: linhasDoSolicitante(cliente as any) },
  }
  if (!hist) {
    return json({ ...base, disponivel: false, aviso: equipe ? MIGRACAO_W9 : T.indisponivel, historico: [], atual: null, pode: {} })
  }

  // Sem a chave ou sem as migrações, dá para preencher e imprimir — e a tela
  // diz por que não salva.
  let semSalvar: string | null
  try { semSalvar = await porQueNaoSalva(db) } catch (e) { return falha(e, quem) }
  // O DONO imprime o W-9 dele completo (impressaoInteira): a chave e a v3. Só
  // se pergunta por ele — a equipe vê o número pelo `revelar`.
  const dono = impressaoInteira(quem) === 'dono'
  let semImprimirInteiro: string | null = null
  if (dono) {
    try { semImprimirInteiro = await porQueNaoImprimeInteiro(db) } catch (e) { return falha(e, quem) }
  }

  const atual = w9Atual(hist.registros)
  return json({
    ...base, disponivel: true,
    resumo: resumoDoW9({ atual }),
    atual: atual ? paraATela(atual, atual.id) : null,
    historico: hist.registros.map((r: any) => paraATela(r, atual?.id || null)),
    semSalvar: semSalvar ? (equipe ? semSalvar : T.semSalvar) : null,
    // O nome de um arquivo SQL não diz nada ao cliente: ele lê que ainda não está disponível.
    semImprimirInteiro: dono && semImprimirInteiro ? T.inteiroIndisponivel : null,
    pode: {
      salvar: !semSalvar,
      imprimir: true,
      imprimirInteiro: dono && !semImprimirInteiro,
      revelar: equipe && podeRevelarW9((quem as any).nivel),
      anular: equipe && podeRevelarW9((quem as any).nivel),
    },
  })
}

export async function POST(req: NextRequest) {
  const b = await req.json().catch(() => ({} as any))
  const acao = String(b?.acao || '')
  const db = serviceDb()

  // Revelar e anular chegam pelo id do W-9: o cliente dele decide o acesso.
  if (acao === 'revelar' || acao === 'anular') {
    const id = String(b?.id || '')
    if (!UUID.test(id)) return json({ error: 'id inválido' }, 400)
    let clientId: string | null
    try { clientId = await clienteDoW9(db, id) } catch (e) { return falha(e) }
    if (!clientId) return json({ error: 'W-9 não encontrado.' }, 404)
    const quem = await quemChama(clientId)
    if (quem instanceof NextResponse) return quem
    if (quem.tipo !== 'equipe' || !podeRevelarW9(quem.nivel)) return json({ error: 'Só o sócio e o gerente veem o número inteiro e anulam um W-9.' }, 403)
    const motivo = String(b?.motivo || '').trim()
    if (motivo.length < 3) return json({ error: 'Diga o motivo.' }, 400)
    // Os dois atos pedem a PRÓPRIA senha (princípio 3): ver o número inteiro e
    // anular — anular muda qual W-9 vale no 1099 e não se desfaz.
    const senha = await conferirSenhaDaPessoa(quem.userId, b?.senha, acao === 'anular'
      ? 'anular muda qual W-9 vale no 1099, e não se desfaz.'
      : 'o número fiscal inteiro é o dado mais sensível do sistema.')
    if (senha.ok === false) return json({ error: senha.erro }, senha.status)
    if (acao === 'anular') {
      try { await anularW9(db, { id, por: quem.userId, motivo }) } catch (e) { return falha(e, quem) }
      return json({ ok: true, message: 'W-9 anulado. O que vale passa a ser o anterior, se houver.' })
    }
    try {
      const r = await revelarTin(db, { id, acao: 'revelar', autor: { origem: 'equipe', staffId: quem.userId, motivo } })
      return json({ ok: true, tin: r.tin, tipo: r.tipo, message: 'Número mostrado. A consulta ficou registrada (quem, quando e o motivo).' })
    } catch (e) { return falha(e, quem) }
  }

  if (acao !== 'salvar') return json({ error: 'acao inválida' }, 400)
  const clientId = String(b?.clientId || '')
  const quem = await quemChama(clientId)
  if (quem instanceof NextResponse) return quem
  const prestador = String(b?.prestador || '').replace(/\s+/g, ' ').trim()
  if (!chaveDoPrestadorW9(prestador)) return json({ error: 'Informe o prestador (o nome como está no livro).' }, 400)

  const v = validarW9({ ...(b?.dados || {}), papelAssinado: b?.papelAssinado === true, dataDoPapel: b?.dataDoPapel },
    { lang: quem.idioma, hoje: dataDaFirma() })
  if (v.ok === false) return json({ error: v.erros.map(x => x.texto).join(' '), erros: v.erros }, 400)
  // A mesma conta do botão, ANTES de gravar: sem a chave o número iria em claro.
  let semSalvar: string | null
  try { semSalvar = await porQueNaoSalva(db) } catch (e) { return falha(e, quem) }
  if (semSalvar) return json({ error: quem.tipo === 'cliente' ? TELA_W9[quem.idioma].semSalvar : semSalvar }, 409)
  const get = (n: string) => req.headers.get(n)
  try {
    await gravarW9(db, {
      clientId, prestador, dados: v.dados, papelAssinado: v.papelAssinado, dataDoPapel: v.dataDoPapel,
      origem: quem.tipo === 'equipe' ? 'equipe' : 'cliente',
      staffId: quem.tipo === 'equipe' ? quem.userId : null,
      userId: quem.tipo === 'cliente' ? quem.userId : null,
      ip: ipDe(get), navegador: navegadorDe(get),
    })
  } catch (e) { return falha(e, quem) }
  return json({ ok: true, avisos: v.avisos, message: TELA_W9[quem.idioma].salvo })
}
