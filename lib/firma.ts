// lib/firma.ts — os dados da firma que saem nos documentos e relatórios.
//
// Módulo puro, sem import: os relatórios do Financeiro (lib/relatorios-
// financeiro.ts) o importam por caminho relativo e ficam testáveis pelo
// runner; lib/contract-html.ts o reexporta para quem já o lia de lá.

export const FIRM = {
  name: 'Peace on Tax Corp',
  address: '75 Pleasant St Suite 119, Malden, MA 02148',
  phone: '(833) 732-2327',
  email: 'info@peaceontax.com',
}
