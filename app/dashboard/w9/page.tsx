// app/dashboard/w9/page.tsx — o W-9 de um prestador, pela equipe (a coluna "W-9" do 1099 abre aqui).
import W9DoPrestador from '@/components/W9DoPrestador'

export default function W9DaEquipe() {
  return <W9DoPrestador modo="equipe" />
}
