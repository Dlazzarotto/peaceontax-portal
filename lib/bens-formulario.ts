// lib/bens-formulario.ts — o formulário do bem (texto, como digitado) → o
// pedido em centavos que lib/depreciacao.ts valida. Módulo puro: a tela
// chama para mostrar o cronograma antes de gravar, e a rota chama a MESMA
// para gravar — senão a prévia diria um valor e o cadastro gravaria outro.
//
// Valor em DÓLAR, nunca em centavos nem porcentagem (a entrada do
// parcelamento já custou caro pedindo 25 para dizer $250). O mês até onde
// vale a depreciação anterior se escolhe como MÊS ("2024-12") e vira o último
// dia dele — a depreciação de um mês se lança no fim dele.

import { centavosDoTexto } from './razao.ts'
import { mesDoTexto, fimDoMes, ehFimDoMes, type PedidoDoBem } from './depreciacao.ts'

export interface FormularioDoBem {
  descricao: string
  categoria: string
  emUsoDesde: string
  custo: string
  residual: string
  vidaMeses: string | number
  contaDoBem: string
  contaAcumulada: string
  contaDespesa: string
  acumuladaAnterior: string
  /** "YYYY-MM" (o mês) ou "YYYY-MM-DD" (o último dia dele). */
  anteriorAte: string
  /** O valor da declaração de cada ano, no lugar da linha reta. */
  valoresDeclarados: { ano: string; valor: string }[]
}

export type PedidoDoFormulario = { ok: true; pedido: PedidoDoBem } | { ok: false; erro: string }

const vazio = (v: unknown) => v === undefined || v === null || String(v).trim() === ''

export function pedidoDoFormulario(f: Partial<FormularioDoBem>): PedidoDoFormulario {
  const custo = centavosDoTexto(f.custo)
  if (custo === null) return { ok: false, erro: 'Custo inválido: digite o valor em dólar (ex.: 1,250.00).' }
  const residual = vazio(f.residual) ? 0 : centavosDoTexto(f.residual)
  if (residual === null) return { ok: false, erro: 'Valor residual inválido: digite em dólar, ou deixe em branco (zero).' }
  const acumuladaAnterior = vazio(f.acumuladaAnterior) ? 0 : centavosDoTexto(f.acumuladaAnterior)
  if (acumuladaAnterior === null) return { ok: false, erro: 'Depreciação anterior inválida: digite em dólar, ou deixe em branco (zero).' }
  const textoDaVida = String(f.vidaMeses ?? '').trim()
  const vidaMeses = /^\d{1,4}$/.test(textoDaVida) ? Number(textoDaVida) : NaN
  if (!Number.isInteger(vidaMeses)) return { ok: false, erro: 'Vida útil inválida: digite em meses (ex.: 60 para cinco anos).' }

  let anteriorAte: string | null = null
  const ate = String(f.anteriorAte ?? '').trim()
  if (ate) {
    const m = mesDoTexto(ate)
    if (m !== null) anteriorAte = fimDoMes(m)
    else if (ehFimDoMes(ate)) anteriorAte = ate
    else return { ok: false, erro: 'Escolha o mês até onde vale a depreciação anterior.' }
  }

  const valoresDeclarados: Record<string, number> = {}
  for (const v of f.valoresDeclarados || []) {
    const ano = String(v?.ano ?? '').trim()
    if (!ano && vazio(v?.valor)) continue
    if (!/^\d{4}$/.test(ano)) return { ok: false, erro: `Ano inválido no valor da declaração: "${ano}".` }
    const c = centavosDoTexto(v?.valor)
    if (c === null) return { ok: false, erro: `O valor da declaração de ${ano} é inválido: digite em dólar.` }
    if (Object.prototype.hasOwnProperty.call(valoresDeclarados, ano)) return { ok: false, erro: `O ano ${ano} aparece duas vezes nos valores da declaração.` }
    valoresDeclarados[ano] = c
  }

  return {
    ok: true,
    pedido: {
      descricao: String(f.descricao ?? '').trim(),
      categoria: String(f.categoria ?? ''),
      emUsoDesde: String(f.emUsoDesde ?? '').trim(),
      custo, residual, vidaMeses,
      contaDoBem: String(f.contaDoBem ?? '').trim(),
      contaAcumulada: String(f.contaAcumulada ?? '').trim(),
      contaDespesa: String(f.contaDespesa ?? '').trim(),
      acumuladaAnterior,
      anteriorAte,
      valoresDeclarados,
    },
  }
}

/** O pedido como as funções do banco recebem (cadastrar_bem e editar_bem): snake_case, centavos. */
export function bemParaOBanco(p: PedidoDoBem, compraTxId: string | null): Record<string, unknown> {
  return {
    descricao: p.descricao,
    categoria: p.categoria,
    em_uso_desde: p.emUsoDesde,
    custo: p.custo,
    residual: p.residual,
    vida_meses: p.vidaMeses,
    conta_do_bem: p.contaDoBem,
    conta_acumulada: p.contaAcumulada,
    conta_despesa: p.contaDespesa,
    acumulada_anterior: p.acumuladaAnterior,
    anterior_ate: p.anteriorAte,
    valores_declarados: p.valoresDeclarados,
    compra_tx_id: compraTxId,
  }
}

/** O bem lido → o formulário (para editar), com os valores em dólar. */
export function formularioDoBem(b: {
  descricao: string; categoria: string; emUsoDesde: string; custo: number; residual: number; vidaMeses: number
  contaDoBem: string; contaAcumulada: string; contaDespesa: string; acumuladaAnterior: number; anteriorAte: string | null
  valoresDeclarados: Readonly<Record<string, number>>
}): FormularioDoBem {
  const dolar = (c: number) => (c / 100).toFixed(2)
  return {
    descricao: b.descricao, categoria: b.categoria, emUsoDesde: b.emUsoDesde,
    custo: dolar(b.custo), residual: b.residual ? dolar(b.residual) : '', vidaMeses: String(b.vidaMeses),
    contaDoBem: b.contaDoBem, contaAcumulada: b.contaAcumulada, contaDespesa: b.contaDespesa,
    acumuladaAnterior: b.acumuladaAnterior ? dolar(b.acumuladaAnterior) : '',
    anteriorAte: b.anteriorAte ? b.anteriorAte.slice(0, 7) : '',
    valoresDeclarados: Object.keys(b.valoresDeclarados).sort().map(ano => ({ ano, valor: dolar(b.valoresDeclarados[ano]) })),
  }
}
