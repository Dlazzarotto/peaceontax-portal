// /api/bookkeeping/w9 — o W-9 de UM prestador de um cliente (a tela que o 1099 abre)
//
// GET  ?clientId&prestador
//        → o W-9 que vale (sem o número inteiro), o histórico, o link aberto
//          e o que quem chama pode fazer
// POST { acao: 'pedir', clientId, prestador, email?, lang? }
//        → o link pessoal (e o e-mail, se veio endereço); devolve o endereço
//          para copiar (WhatsApp, SMS) — o token só existe nesta resposta
// POST { acao: 'encerrar_link', clientId, prestador }
// POST { acao: 'registrar', clientId, prestador, dados, dataDoPapel, papelAssinado }
//        → a equipe digita o W-9 que veio em PAPEL
// POST { acao: 'revelar', id, senha, motivo }
//        → o número inteiro na tela: sócio e gerente, com a PRÓPRIA senha e o
//          motivo (princípio 3); a trilha (payee_w9_views) vem antes
// POST { acao: 'anular', id, motivo } → sócio e gerente; nunca apaga
//
// QUEM: a equipe com `canAccessClient` (o escopo por tipo vale aqui: o W-9
// é da empresa); e o CLIENTE empresa, pelo portal, só no próprio cadastro —
// a mesma regra do 1099 do portal —, e só ver, pedir e encerrar o pedido.
// O número inteiro nunca vai ao portal.

import { NextRequest, NextResponse } from 'next/server'
import { getAuth, canAccessClient, serviceDb } from '@/lib/api-auth'
import { getUser } from '@/lib/supabase-server'
import { getStaffLevel } from '@/lib/staff-perms'
import { conferirSenhaDaPessoa } from '@/lib/senha-da-pessoa'
import { dataDaFirma } from '@/lib/dia-da-firma'
import { emailDoLink } from '@/lib/aceite-por-link'
import { APP_URL, enviarEmail, emailComMarca } from '@/lib/avisos'
import { escaparHtml } from '@/lib/relatorio-barra'
import {
  validarW9, w9Atual, resumoDoW9, tinMascarado, dataDoW9, urlDoW9, textoDoPedidoW9, idiomaDoW9, podeRevelarW9,
  chaveDoPrestadorW9, ROTULO_DA_CLASSIFICACAO, ehCorporacao,
} from '@/lib/w9'
import { chaveDoW9Configurada, problemaDaChaveDoW9, SemChaveDoW9 } from '@/lib/w9-cripto'
import {
  historicoDoPrestador, criarLinkDoW9, encerrarLinkDoW9, gravarW9, revelarTin, anularW9, clienteDoW9,
  w9Disponivel, FaltaMigracaoDoW9, MIGRACAO_W9,
} from '@/lib/w9-servidor'

export const dynamic = 'force-dynamic'

const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/
const json = (corpo: any, status = 200) => NextResponse.json(corpo, { status })

type Quem = { tipo: 'equipe'; userId: string; nivel: string } | { tipo: 'cliente'; userId: string }

/** QUEM chama e se pode abrir ESTE cliente: a equipe pelo funil; o cliente, só o próprio cadastro de empresa. */
async function quemChama(clientId: string): Promise<Quem | NextResponse> {
  if (!UUID.test(String(clientId || ''))) return json({ error: 'clientId inválido' }, 400)
  const auth = await getAuth()
  if (auth?.isStaff) {
    if (!(await canAccessClient(auth, clientId))) return json({ error: 'Sem acesso' }, 403)
    return { tipo: 'equipe', userId: auth.userId, nivel: String(await getStaffLevel(auth.userId)) }
  }
  const user = await getUser()
  if (!user) return json({ error: 'Acesso restrito' }, 403)
  const { data: own, error } = await serviceDb().from('clients').select('id, type').eq('user_id', user.id)
  if (error) return json({ error: `Cadastro não lido: ${error.message}` }, 500)
  const mine = (own || []).find((c: any) => c.id === clientId)
  if (!mine || mine.type !== 'business') return json({ error: 'Acesso restrito' }, 403)
  return { tipo: 'cliente', userId: user.id }
}

const falha = (e: any) => {
  if (e instanceof FaltaMigracaoDoW9) return json({ error: MIGRACAO_W9 }, 409)
  if (e instanceof SemChaveDoW9) return json({ error: e.message }, 409)
  return json({ error: String(e?.message || e) }, 500)
}

/** O W-9 para a tela: tudo, menos o número inteiro. */
function paraATela(r: any, atualId: string | null) {
  return {
    id: r.id, atual: r.id === atualId, origem: r.origem, criadoEm: r.criado_em, data: dataDoW9(r),
    nome: r.nome, nomeEmpresa: r.nome_empresa, classificacao: r.classificacao, llcTipo: r.llc_tipo,
    rotuloClassificacao: `${ROTULO_DA_CLASSIFICACAO[r.classificacao as keyof typeof ROTULO_DA_CLASSIFICACAO] || r.classificacao}${r.llc_tipo ? ` (${r.llc_tipo})` : ''}${r.outra_classificacao ? ` — ${r.outra_classificacao}` : ''}`,
    corporacao: ehCorporacao(r.classificacao, r.llc_tipo),
    endereco: r.endereco, cidadeEstadoCep: r.cidade_estado_cep, numerosConta: r.numeros_conta,
    codigoIsencao: r.codigo_isencao, codigoFatca: r.codigo_fatca, sociosEstrangeiros: r.socios_estrangeiros,
    tin: tinMascarado(r.tin_tipo, r.tin_final), tinTipo: r.tin_tipo, retencaoBackup: r.retencao_backup,
    assinatura: r.assinatura, papelAssinado: r.papel_assinado,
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
  const { data: cliente, error: eCli } = await db.from('clients').select('name, business_name').eq('id', clientId).maybeSingle()
  if (eCli) return json({ error: `Cliente não lido: ${eCli.message}` }, 500)
  let hist: Awaited<ReturnType<typeof historicoDoPrestador>>
  try { hist = await historicoDoPrestador(db, clientId, prestador) } catch (e) { return falha(e) }
  const equipe = quem.tipo === 'equipe'
  const nivel = equipe ? (quem as any).nivel : null
  const base = {
    modo: quem.tipo, cliente: { id: clientId, nome: (cliente as any)?.business_name || (cliente as any)?.name || '' },
    prestador, chaveConfigurada: chaveDoW9Configurada(),
    // Só a equipe lê o porquê (o cliente vê que o pedido não está disponível).
    chaveAviso: equipe ? problemaDaChaveDoW9() : null,
  }
  if (!hist) return json({ ...base, disponivel: false, aviso: MIGRACAO_W9, historico: [], atual: null, linkAberto: null, pode: {} })

  const atual = w9Atual(hist.registros)
  const aberto = hist.links.find((l: any) => !l.encerrado_em) || null
  const resumo = resumoDoW9({ atual, link: aberto ? { criado_em: aberto.criado_em, expira_em: aberto.expira_em } : null, agora: new Date() })
  return json({
    ...base, disponivel: true,
    resumo,
    atual: atual ? paraATela(atual, atual.id) : null,
    historico: hist.registros.map((r: any) => paraATela(r, atual?.id || null)),
    linkAberto: aberto ? { criadoEm: aberto.criado_em, expiraEm: aberto.expira_em, email: aberto.email } : null,
    // Sem a chave, pedir e registrar só levariam a um formulário que não grava.
    pode: {
      pedir: base.chaveConfigurada,
      registrar: equipe && base.chaveConfigurada,
      imprimir: equipe,
      revelar: equipe && podeRevelarW9(nivel),
      anular: equipe && podeRevelarW9(nivel),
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
    if (acao === 'anular') {
      try { await anularW9(db, { id, por: quem.userId, motivo }) } catch (e) { return falha(e) }
      return json({ ok: true, message: 'W-9 anulado. O que vale passa a ser o anterior, se houver.' })
    }
    const senha = await conferirSenhaDaPessoa(quem.userId, b?.senha, 'o número fiscal inteiro é o dado mais sensível do sistema.')
    if (senha.ok === false) return json({ error: senha.erro }, senha.status)
    try {
      const r = await revelarTin(db, { id, staffId: quem.userId, motivo, acao: 'revelar' })
      return json({ ok: true, tin: r.tin, tipo: r.tipo, message: 'Número mostrado. A consulta ficou registrada (quem, quando e o motivo).' })
    } catch (e) { return falha(e) }
  }

  const clientId = String(b?.clientId || '')
  const quem = await quemChama(clientId)
  if (quem instanceof NextResponse) return quem
  const prestador = String(b?.prestador || '').replace(/\s+/g, ' ').trim()
  if (!chaveDoPrestadorW9(prestador)) return json({ error: 'Informe o prestador (o nome como está no livro).' }, 400)

  if (acao === 'pedir') {
    // Sem a chave, o prestador preencheria um formulário que não pode ser gravado.
    const problema = problemaDaChaveDoW9()
    if (problema) return json({ error: problema }, 409)
    try { if (!(await w9Disponivel(db))) return json({ error: MIGRACAO_W9 }, 409) } catch (e) { return falha(e) }
    const bruto = String(b?.email ?? '').trim()
    const email = bruto ? emailDoLink(bruto) : null
    if (bruto && !email) return json({ error: `E-mail inválido: ${bruto}` }, 400)
    const lang = idiomaDoW9(b?.lang)
    // O nome de quem pede vai no e-mail ("<cliente> pediu o seu W-9"): lido
    // ANTES de criar o link — sem ele, o prestador não saberia quem pede.
    const { data: cliente, error: eCli } = await db.from('clients').select('name, business_name').eq('id', clientId).maybeSingle()
    if (eCli || !cliente) return json({ error: `Cliente não lido: ${eCli?.message || 'não encontrado'}` }, 500)
    let link: Awaited<ReturnType<typeof criarLinkDoW9>>
    try { link = await criarLinkDoW9(db, { clientId, prestador, email, por: quem.userId }) } catch (e) { return falha(e) }
    const url = urlDoW9(APP_URL, link.token, lang)
    let envio: { ok: boolean; motivo?: string } | null = null
    if (email) {
      const t = textoDoPedidoW9(lang, (cliente as any).business_name || (cliente as any).name || '')
      // O nome do cliente é digitado por ele no convite: escapado.
      envio = await enviarEmail(email, t.assunto, emailComMarca({
        lang, corpoHtml: t.paragrafos.map(p => `<p>${escaparHtml(p)}</p>`).join(''), botao: { texto: t.botao, url },
      }))
    }
    return json({
      ok: true, url, expiraEm: link.expiraEm, email: envio,
      message: email
        ? (envio?.ok ? `Link enviado para ${email}. Vale até ${dataDoW9({ criado_em: link.expiraEm })}.` : `O link foi criado, mas o e-mail NÃO saiu (${envio?.motivo || 'sem motivo'}). Copie o link e mande por outro canal.`)
        : `Link criado. Copie e mande ao prestador; vale até ${dataDoW9({ criado_em: link.expiraEm })}.`,
    })
  }

  if (acao === 'encerrar_link') {
    try {
      const n = await encerrarLinkDoW9(db, { clientId, prestador, motivo: 'encerrado por quem pediu' })
      return json({ ok: true, message: n ? 'Pedido encerrado: o link deixou de valer.' : 'Não havia pedido aberto.' })
    } catch (e) { return falha(e) }
  }

  if (acao === 'registrar') {
    if (quem.tipo !== 'equipe') return json({ error: 'Só a equipe registra um W-9 de papel.' }, 403)
    const v = validarW9({ ...(b?.dados || {}), dataDoPapel: b?.dataDoPapel }, { origem: 'equipe', lang: 'pt', hoje: dataDaFirma() })
    if (v.ok === false) return json({ error: v.erros.map(x => x.texto).join(' '), erros: v.erros }, 400)
    try {
      await gravarW9(db, {
        clientId, prestador, origem: 'equipe', staffId: quem.userId, dados: v.dados,
        dataDoPapel: v.dataDoPapel, papelAssinado: b?.papelAssinado === true ? true : b?.papelAssinado === false ? false : null,
      })
    } catch (e) { return falha(e) }
    return json({ ok: true, avisos: v.avisos, message: 'W-9 registrado.' })
  }

  return json({ error: 'acao inválida' }, 400)
}
