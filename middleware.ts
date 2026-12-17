import { NextRequest, NextResponse } from 'next/server'
import { createServerClient } from '@supabase/ssr'
import { papelDoLogin } from '@/lib/papeis'

// '/aceite': a página do link pessoal do aceite do contrato, mandado por
// e-mail — quem abre não tem login (é o link que identifica).
// '/w9': a página do link pessoal do W-9 do prestador do cliente — o mesmo
// desenho: quem abre não tem login, o link é que identifica.
const PUBLIC = ['/login', '/invite', '/reset-password', '/auth/callback', '/api/invite', '/agendar', '/privacy', '/terms', '/privacidade', '/staff-setup', '/aceite', '/w9']

// APIs públicas: sem sessão necessária
const API_PUBLIC = [
  '/api/invite',
  '/api/agenda/slots',
  '/api/agenda/bookings',
  '/api/agenda/tipos',  // a lista de reuniões da página pública /agendar
  '/api/stripe/webhook',
  '/api/sms/webhook',  // Twilio: STOP/START e mensagens recebidas — validado por X-Twilio-Signature
  '/api/cron',         // rotinas agendadas da Vercel — validado por CRON_SECRET (Authorization: Bearer)
  '/api/firm/setup',   // aceite de convite — quem aceita ainda nao tem login
  // Volta do DocuSign: se a sessão expirou durante a assinatura, o middleware
  // devolveria JSON cru. A rota confere a sessão e o dono, e manda ao login.
  '/api/portal/contract-return',
  // O aceite do contrato pelo link do e-mail: quem chama não tem login. A rota
  // confere o LINK (linkDoAceite: impressão digital, prazo, e-mail do cadastro).
  '/api/aceite/link',
  // O W-9 do prestador pelo link pessoal: quem chama não tem login. A rota
  // confere o LINK (linkDoW9: impressão digital, prazo, um envio por link).
  '/api/w9/link',
]

const FIRM_ONLY   = ['/dashboard', '/clients', '/invitations', '/bookkeeping', '/reports', '/settings']
const CLIENT_ONLY = ['/portal', '/organizer', '/messages', '/payments']

export async function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl
  const response = NextResponse.next({ request })

  if (PUBLIC.some(p => pathname === p || pathname.startsWith(p + '/'))) return response
  if (pathname.startsWith('/_next/') || pathname.includes('.')) return response

  const sb = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll: () => request.cookies.getAll(),
        setAll: (pairs) => pairs.forEach(({ name, value, options }) => {
          request.cookies.set(name, value)
          response.cookies.set(name, value, options)
        }),
      },
    }
  )

  // APIs: públicas explícitas passam; demais exigem sessão
  if (pathname.startsWith('/api/')) {
    if (API_PUBLIC.some(p => pathname === p || pathname.startsWith(p + '/'))) return response
    const { data: { user } } = await sb.auth.getUser()
    if (!user) return NextResponse.json({ error: 'Não autenticado' }, { status: 401 })
    return response
  }

  const { data: { user } } = await sb.auth.getUser()
  if (!user) {
    const url = new URL('/login', request.url)
    url.searchParams.set('redirectTo', pathname)
    return NextResponse.redirect(url)
  }

  // Firma x cliente vem de lib/papeis.ts, a fonte unica. Aqui lia-se
  // role === 'firm', e quem era convidado como staff/manager/admin caia
  // no portal do cliente.
  const role = papelDoLogin(user)

  if (FIRM_ONLY.some(p => pathname.startsWith(p)) && role === 'client')
    return NextResponse.redirect(new URL('/portal', request.url))

  if (CLIENT_ONLY.some(p => pathname.startsWith(p)) && role === 'firm')
    return NextResponse.redirect(new URL('/dashboard', request.url))

  if (pathname === '/')
    return NextResponse.redirect(new URL(role === 'firm' ? '/dashboard' : '/portal', request.url))

  return response
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)'],
}




