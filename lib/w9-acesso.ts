// lib/w9-acesso.ts — QUEM abre o W-9 de um cliente. A MESMA regra nas três
// rotas do W-9: a tela (/api/bookkeeping/w9), o formulário preenchido para
// imprimir (/formulario) e a cópia do guardado (/impresso). Regra copiada em
// cada rota diverge — foi assim que botão e trava já pediram coisas
// diferentes aqui.
//
// A equipe passa pelo funil (`canAccessClient`: o escopo por tipo vale, o W-9
// é da empresa); o cliente empresa, pelo portal, só no próprio cadastro — a
// mesma regra do 1099 do portal. A ROTA chama getAuth/getUser e passa o
// resultado: quem confere a sessão é a rota (e a auditoria procura ali).

import { canAccessClient, serviceDb, type AuthContext } from '@/lib/api-auth'
import { getStaffLevel } from '@/lib/staff-perms'
import { idiomaDoW9, type Idioma } from '@/lib/w9'

const UUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/

export type QuemAbreOW9 =
  | { tipo: 'equipe'; userId: string; nivel: string; idioma: Idioma }
  | { tipo: 'cliente'; userId: string; idioma: Idioma }

export type RecusaDoW9 = { erro: string; status: number }

export function recusouW9(x: QuemAbreOW9 | RecusaDoW9): x is RecusaDoW9 {
  return 'erro' in x
}

/**
 * Quem chama, e se pode abrir ESTE cliente. A equipe lê o W-9 em português;
 * o cliente, na língua do cadastro dele (a do portal: sem língua, português).
 */
export async function acessoAoW9(
  clientId: unknown,
  auth: AuthContext | null,
  usuario: () => Promise<{ id: string } | null>,
): Promise<QuemAbreOW9 | RecusaDoW9> {
  const id = String(clientId || '')
  if (!UUID.test(id)) return { erro: 'clientId inválido', status: 400 }
  if (auth?.isStaff) {
    if (!(await canAccessClient(auth, id))) return { erro: 'Sem acesso a este cliente.', status: 403 }
    return { tipo: 'equipe', userId: auth.userId, nivel: String(await getStaffLevel(auth.userId)), idioma: 'pt' }
  }
  const user = await usuario()
  if (!user) return { erro: 'Acesso restrito', status: 403 }
  const { data: proprios, error } = await serviceDb().from('clients').select('id, type, language').eq('user_id', user.id)
  if (error) return { erro: `Cadastro não lido: ${error.message}`, status: 500 }
  const meu = (proprios || []).find((c: any) => c.id === id)
  if (!meu || meu.type !== 'business') return { erro: 'Acesso restrito', status: 403 }
  return { tipo: 'cliente', userId: user.id, idioma: idiomaDoW9(meu.language || 'pt') }
}
