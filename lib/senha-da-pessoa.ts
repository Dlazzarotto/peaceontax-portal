// lib/senha-da-pessoa.ts — confere a senha da PRÓPRIA pessoa logada
// (princípio 3: ação sensível pede senha e motivo).
//
// É o mesmo padrão que o lançamento manual e o plano de contas já usam:
// o e-mail do login vem do Auth (pela service role), e a senha é conferida
// com `signInWithPassword` num cliente avulso — a sessão que isso abre é
// descartada, não substitui a de quem está na tela. Num lugar só para o
// razão e os bens: cada rota repetindo o bloco é cópia que diverge.
//
// O limite de tentativas do Supabase por IP vira 429 com o recado de
// esperar; senha errada é 401 e diz para qual login (quem está na máquina de
// outra pessoa percebe na hora).

import { createClient } from '@supabase/supabase-js'
import { serviceDb } from '@/lib/service-db'

export type ConferenciaDaSenha =
  | { ok: true; email: string }
  | { ok: false; status: number; erro: string }

/**
 * `porque`: o recado quando a senha nem veio ("Confirme com a sua senha:
 * <porque>"), para quem lê saber o que está confirmando.
 */
export async function conferirSenhaDaPessoa(userId: string, senha: unknown, porque: string): Promise<ConferenciaDaSenha> {
  const s = String(senha ?? '').trim()
  if (!s) return { ok: false, status: 400, erro: `Confirme com a sua senha: ${porque}` }
  const { data: quem, error } = await serviceDb().auth.admin.getUserById(userId)
  const email = quem?.user?.email
  if (error || !email) return { ok: false, status: 400, erro: 'Não foi possível identificar o seu login para conferir a senha.' }
  const avulso = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const { error: errSenha } = await avulso.auth.signInWithPassword({ email, password: s })
  if (errSenha) {
    if (/rate|too many|429/i.test(errSenha.message || '')) return { ok: false, status: 429, erro: 'Muitas tentativas. Aguarde 1 minuto.' }
    return { ok: false, status: 401, erro: `Senha não confere para ${email}.` }
  }
  return { ok: true, email }
}
