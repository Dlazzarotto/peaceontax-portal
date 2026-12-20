// app/portal/w9/page.tsx — o W-9 de um prestador, pelo cliente empresa (a coluna "W-9" do 1099 do portal abre aqui).
// O cliente digita o número no formulário; depois de SALVO, o número inteiro não volta ao
// portal: a rota manda só a situação e os 4 últimos dígitos, e a reimpressão sai mascarada.
import W9DoPrestador from '@/components/W9DoPrestador'

export default function W9DoCliente() {
  return <W9DoPrestador modo="cliente" />
}
