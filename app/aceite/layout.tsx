// app/aceite/layout.tsx — a moldura das páginas públicas do aceite pelo link.
//
// Sem login (middleware: PUBLIC). Leva a marca (princípio 5: logo, endereço
// e contato), não entra em buscador e não manda Referer: o link do aceite
// é uma chave, e a página não deve repassá-la a ninguém.

import Image from 'next/image'
import type { Metadata } from 'next'
import { FIRM } from '@/lib/firma'

export const metadata: Metadata = {
  title: 'Peace on Tax — Agreement',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
}

export default function AceiteLayout({ children }: { children: React.ReactNode }) {
  return (
    <div style={{ minHeight: '100vh', background: '#f4f6fb', fontFamily: 'system-ui, -apple-system, Segoe UI, sans-serif' }}>
      <header style={{ background: '#fff', borderBottom: '1px solid #e2e8f4', padding: '14px 16px' }}>
        <div style={{ maxWidth: 760, margin: '0 auto' }}>
          {/* next/image e não <img>: o logo.png tem 3500×1925 (897 KB) e esta
              página o cliente abre pelo celular, vindo do e-mail — o Next entrega
              a versão do tamanho que aparece. */}
          <Image src="/logo.png" alt={FIRM.name} width={62} height={34} priority style={{ height: 34, width: 'auto', display: 'block' }} />
        </div>
      </header>
      <main style={{ maxWidth: 760, margin: '0 auto', padding: '20px 16px 32px' }}>{children}</main>
      <footer style={{ maxWidth: 760, margin: '0 auto', padding: '0 16px 28px', fontSize: 12, color: '#6a7a9a', lineHeight: 1.6 }}>
        {FIRM.name} · {FIRM.address} · {FIRM.phone} · {FIRM.email}
      </footer>
    </div>
  )
}
