// /api/w9/link — o PRESTADOR preenche e assina o Form W-9 pelo link pessoal
//
// POST { token, acao: 'ver', lang? }
//        → quem pede (o cliente da firma), o nome do prestador no livro, o
//          prazo do link, os textos que se assinam e o sha256 deles
// POST { token, acao: 'enviar', lang?, sha, dados }
//        → confere o texto (sha256), valida (lib/w9.ts, a MESMA conta da
//          página), cifra o número e grava; o link se encerra
//
// ROTA PÚBLICA (API_PUBLIC no middleware): quem chama não tem login. Quem
// identifica é o LINK — `linkDoW9` (lib/w9-servidor.ts): forma, impressão
// digital, cliente do link, já usado, encerrado, vencido. Só POST: o token
// vem no CORPO, nunca na URL (log da Vercel, Referer, histórico).
//
// Decisão do sócio (12/2026): "na tabela de 1099, um link para preencher uma
// W-9 que também será gravada para futuros lançamentos". A assinatura segue o
// Announcement 2026-20 do IRS: o nome digitado é a ÚLTIMA entrada, a pessoa
// confirma que é a da linha 1 (ou que pode assinar por ela), e o W-9
// guardado leva o carimbo (nome, data e hora, IP, a declaração de assinatura
// eletrônica). O número nunca é gravado em claro: sem a chave da Vercel
// (W9_CHAVE), a rota recusa.

import { NextRequest, NextResponse } from 'next/server'
import { serviceDb } from '@/lib/api-auth'
import { ipDe, navegadorDe } from '@/lib/aceite-por-clique'
import {
  validarW9, idiomaDoW9, REVISAO_DO_W9, VERSAO_DO_TEXTO_W9, CERTIFICACAO_W9, INSTRUCOES_DA_CERTIFICACAO,
  DEFINICAO_DE_PESSOA_DOS_EUA, DECLARACAO_ELETRONICA, type Idioma,
} from '@/lib/w9'
import { shaDoTextoW9 } from '@/lib/w9-prova'
import { chaveDoW9Configurada, SemChaveDoW9 } from '@/lib/w9-cripto'
import { linkDoW9, gravarW9, FaltaMigracaoDoW9, W9JaRecebido } from '@/lib/w9-servidor'

export const dynamic = 'force-dynamic'

const TEL = '(833) 732-2327'
const FRASES: Record<Idioma, Record<string, string>> = {
  pt: {
    indisponivel: `O formulário online ainda não está disponível. Fale conosco: ${TEL}.`,
    inexistente: `Este link não é válido. Confira se abriu o link inteiro do e-mail, ou peça um novo a quem pediu o W-9.`,
    encerrado: 'Este link foi substituído por um mais novo. Use o e-mail mais recente, ou peça outro a quem pediu o W-9.',
    expirado: 'Este link venceu. Peça um novo a quem pediu o W-9.',
    recebido: 'Este W-9 já foi enviado por este link. Para corrigir alguma informação, peça um link novo a quem pediu o W-9.',
    recarregar: 'O texto do formulário foi atualizado desde que você abriu a página. Leia de novo antes de assinar.',
    obrigado: 'Pronto: o seu W-9 foi assinado e enviado. Não é preciso fazer mais nada.',
    erro: `Não foi possível concluir agora. Tente de novo daqui a pouco, ou fale conosco: ${TEL}.`,
  },
  es: {
    indisponivel: `El formulario en línea aún no está disponible. Contáctenos: ${TEL}.`,
    inexistente: 'Este enlace no es válido. Verifique que abrió el enlace completo del correo, o pida uno nuevo a quien le pidió el W-9.',
    encerrado: 'Este enlace fue reemplazado por uno más nuevo. Use el correo más reciente, o pida otro a quien le pidió el W-9.',
    expirado: 'Este enlace venció. Pida uno nuevo a quien le pidió el W-9.',
    recebido: 'Este W-9 ya fue enviado con este enlace. Para corregir algún dato, pida un enlace nuevo a quien le pidió el W-9.',
    recarregar: 'El texto del formulario fue actualizado desde que abrió la página. Léalo de nuevo antes de firmar.',
    obrigado: 'Listo: su W-9 fue firmado y enviado. No tiene que hacer nada más.',
    erro: `No se pudo completar ahora. Intente de nuevo en un momento, o contáctenos: ${TEL}.`,
  },
  en: {
    indisponivel: `The online form is not available yet. Contact us: ${TEL}.`,
    inexistente: 'This link is not valid. Make sure you opened the full link from the e-mail, or ask the requester for a new one.',
    encerrado: 'This link was replaced by a newer one. Please use the most recent e-mail, or ask the requester for another.',
    expirado: 'This link has expired. Please ask the requester for a new one.',
    recebido: 'This W-9 was already submitted through this link. To correct anything, ask the requester for a new link.',
    recarregar: 'The form text was updated since you opened this page. Please read it again before signing.',
    obrigado: 'Done: your W-9 was signed and submitted. There is nothing else to do.',
    erro: `Could not complete right now. Please try again in a moment, or contact us: ${TEL}.`,
  },
}

export async function POST(req: NextRequest) {
  const b = await req.json().catch(() => ({} as any))
  const lang = idiomaDoW9(b?.lang)
  const F = FRASES[lang]
  const db = serviceDb()

  // QUEM CHAMA: o link. Antes de qualquer outra leitura.
  let r: Awaited<ReturnType<typeof linkDoW9>>
  try {
    r = await linkDoW9(db, b?.token)
  } catch (e) {
    if (e instanceof FaltaMigracaoDoW9) return NextResponse.json({ error: F.indisponivel }, { status: 409 })
    console.error('W-9 pelo link: o link não foi lido', (e as Error).message)
    return NextResponse.json({ error: F.erro }, { status: 500 })
  }
  if (r.situacao !== 'valido') {
    // Inexistente é 404; o que existiu e não vale mais é 410. Nada do cliente sai daqui.
    return NextResponse.json({ error: F[r.situacao], situacao: r.situacao }, { status: r.situacao === 'inexistente' ? 404 : 410 })
  }
  const { link, cliente } = r
  // Sem a chave na Vercel o número não pode ser gravado: dizer ANTES de a
  // pessoa preencher, e não depois.
  if (!chaveDoW9Configurada()) return NextResponse.json({ error: F.indisponivel }, { status: 409 })

  const acao = String(b?.acao || '')
  if (acao === 'ver') {
    return NextResponse.json({
      situacao: 'valido',
      solicitante: String(cliente.business_name || cliente.name || ''),
      prestador: link.prestador,
      expiraEm: link.expira_em,
      revisao: REVISAO_DO_W9,
      versao: VERSAO_DO_TEXTO_W9,
      texto: { certificacao: CERTIFICACAO_W9, instrucoes: INSTRUCOES_DA_CERTIFICACAO, definicao: DEFINICAO_DE_PESSOA_DOS_EUA, declaracao: DECLARACAO_ELETRONICA },
      sha: shaDoTextoW9(),
    })
  }
  if (acao !== 'enviar') return NextResponse.json({ error: 'acao inválida' }, { status: 400 })

  // O texto que a página mostrou tem de ser o de agora.
  if (String(b?.sha || '') !== shaDoTextoW9()) return NextResponse.json({ error: F.recarregar, recarregar: true }, { status: 409 })
  const v = validarW9(b?.dados, { origem: 'link', lang })
  if (v.ok === false) return NextResponse.json({ error: v.erros.map(x => x.texto).join(' '), erros: v.erros }, { status: 400 })

  const get = (n: string) => req.headers.get(n)
  try {
    await gravarW9(db, {
      clientId: link.client_id, prestador: link.prestador, origem: 'link', linkId: link.id,
      dados: v.dados, assinatura: v.assinatura, ip: ipDe(get), navegador: navegadorDe(get),
    })
  } catch (e) {
    if (e instanceof W9JaRecebido) return NextResponse.json({ error: F.recebido, situacao: 'recebido' }, { status: 410 })
    if (e instanceof SemChaveDoW9 || e instanceof FaltaMigracaoDoW9) return NextResponse.json({ error: F.indisponivel }, { status: 409 })
    // A mensagem do banco nunca traz o número em claro: ele já foi cifrado.
    console.error('W-9 pelo link: não gravou', link.id, (e as Error).message)
    return NextResponse.json({ error: F.erro }, { status: 500 })
  }
  return NextResponse.json({ ok: true, message: F.obrigado })
}
