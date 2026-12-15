'use client'
// Financeiro → Faturamento
// Lista de orçamentos e faturas, criação (nasce rascunho), envio,
// recebimento, duplicação e cancelamento — cada botão conforme o nível.

import { useState, useEffect } from 'react'
import { exigeAprovacao, nomeDaForma } from '@/lib/recebimento-aprovacao'
import { decidirValorDaCobranca } from '@/lib/cobranca-balcao'
import { alocarRecebimento, emAberto } from '@/lib/recebimento-parcelado'
import SeletorPeriodo from '@/components/SeletorPeriodo'
import { periodoDoPreset, periodoValido, type Periodo } from '@/lib/periodo-relatorio'
import { gravarNaUrl } from '@/lib/url-da-tela'
import { dataDaFirma } from '@/lib/dia-da-firma'
import { rotulosDoCatalogo } from '@/lib/catalogo-precos'
import { entradaDoPedido, tetoDaEntrada } from '@/lib/entrada-parcelamento'
import ContratoItens, { LINHA_VAZIA, type LinhaDoContrato } from '@/components/ContratoItens'
import AceiteNoBalcao from '@/components/AceiteNoBalcao'
import CartaoSalvoNoReceber from '@/components/CartaoSalvoNoReceber'
import { porPeriodo, quandoCobra } from '@/lib/contrato-unico'
import { ehIntervaloEmDias, rotuloDoIntervalo, type Intervalo } from '@/lib/contrato-recorrente'
import { ROTULO_DA_SITUACAO, type SituacaoFiltro } from '@/lib/escopo-faturas'
import { formatar as formatarCodigo, formatoValido as codigoBemFormado,
         relogio, segundosRestantes, MINUTOS_DE_VIDA } from '@/lib/codigo-autorizacao'

interface Inv {
  id: string; number: string; doc_type: string; status: string; cliente: string
  issue_date: string; due_date: string | null; total: number; paid_total: number; saldo: number
  payment_plan: string; expected_method: string | null
  ach_desde?: string | null; ach_valor?: number | null
  /** Orçamento que já virou fatura: o número dela. */
  convertidoEm?: string | null
  /**
   * O e-mail da fatura saiu? Pronto do servidor (lib/email-da-fatura.ts),
   * a tela não recalcula. `null` = não se sabe (rascunho, envio de antes de
   * 12/2026, leitura que falhou) — nunca "não saiu".
   */
  email?: { ok: boolean; texto: string; titulo: string } | null
}
interface Item { description: string; qty: number; unitPrice: number; serviceId?: string }

const STATUS: Record<string, { rotulo: string; cor: string }> = {
  draft:    { rotulo: 'Rascunho',  cor: '#6A7A9A' },
  sent:     { rotulo: 'Enviada',   cor: '#2D3278' },
  accepted: { rotulo: 'Aceito',    cor: '#0A6A8A' },
  declined: { rotulo: 'Recusado',  cor: '#B02020' },
  partial:  { rotulo: 'Parcial',   cor: '#C06010' },
  paid:     { rotulo: 'Paga',      cor: '#1A6B4A' },
  overdue:  { rotulo: 'Vencida',   cor: '#B02020' },
  void:     { rotulo: 'Cancelada', cor: '#9AAAB0' },
}

const FORMAS = [
  ['card', 'Cartão'], ['ach', 'Débito em conta (ACH)'], ['zelle', 'Zelle'],
  ['venmo', 'Venmo'], ['cash', 'Dinheiro'], ['check', 'Cheque'],
  ['wire', 'Wire'], ['external', 'Financiadora'],
]

const FREQ_PT: Record<string, string> = { weekly: 'semanal', biweekly: 'quinzenal', monthly: 'mensal' }
const STATUS_PT: Record<string, string> = {
  draft: 'rascunho', awaiting_entry: 'aguardando entrada', awaiting_setup: 'aguardando autorização',
  active: 'ativo', paused: 'pausado', payment_failed: 'débito falhou',
  completed: 'quitado', cancelled: 'cancelado',
}
const COR_STATUS: Record<string, string> = {
  active: '#1A6B4A', completed: '#1A6B4A', payment_failed: '#C0392B',
  cancelled: '#9AAAB0', awaiting_entry: '#C06010', awaiting_setup: '#C06010',
}
const money = (v: number) =>
  `$${(Number(v) || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

const dataUS = (d: string | null) => {
  if (!d) return '—'
  const [y, m, dia] = String(d).slice(0, 10).split('-')
  return `${m}/${dia}/${y}`
}


// A resposta pode não ser JSON (rota ausente, build em andamento, erro 500).
// Ler como texto primeiro evita o erro críptico "Unexpected token '<'".
async function jsonSeguro(resp: Response) {
  const bruto = await resp.text()
  try { return JSON.parse(bruto) } catch {
    if (resp.status === 404) {
      return { error: 'Rota /api/billing não encontrada. O deploy ainda não terminou, ou os arquivos da API não subiram.' }
    }
    return { error: `O servidor respondeu ${resp.status} sem dados. Verifique o build no Vercel.` }
  }
}

export default function BillingPage() {
  const [dados, setDados] = useState<any>({ invoices: [], clients: [], services: [], perms: null })
  const [loading, setLoading] = useState(true)
  const [msg, setMsg] = useState('')
  const [busy, setBusy] = useState(false)
  // Cobrança no balcão: o QR fica num quadro, e a tela pergunta sozinha se
  // já caiu. Sem isso quem atende fica olhando para o telefone do cliente
  // sem saber se pode liberar.
  const [qrBalcao, setQrBalcao] = useState<any>(null)

  // Enquanto o quadro está aberto, pergunta de 3 em 3 segundos se a fatura
  // já recebeu. Quem dá a baixa é o webhook do Stripe — esta tela só OLHA;
  // ela nunca registra pagamento, senão haveria dois caminhos para o mesmo
  // dinheiro. Para de perguntar assim que cai, e some ao fechar.
  useEffect(() => {
    if (!qrBalcao || qrBalcao.pago) return
    let vivo = true
    const t = setInterval(async () => {
      try {
        const r = await fetch(`/api/billing/cobranca-balcao?invoiceId=${qrBalcao.id}`)
        const d = await r.json().catch(() => null)
        if (!vivo || !d?.ok) return
        if (d.pago) { setQrBalcao((q: any) => q && { ...q, pago: true }); load() }
      } catch { /* rede oscilando no balcão não é erro para mostrar */ }
    }, 3000)
    return () => { vivo = false; clearInterval(t) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [qrBalcao?.id, qrBalcao?.pago])
  const [filtroDoc, setFiltroDoc] = useState('')
  // A LISTA NASCE FECHADA: o padrão é o PRÓPRIO dia, das PRÓPRIAS faturas —
  // o que dá para ver sem autorização. Histórico não fica à mostra; quem
  // precisa dele busca, e buscar além disso é um ato com senha e motivo.
  const [fSituacao, setFSituacao] = useState<SituacaoFiltro>('todas')
  const [fDe, setFDe] = useState('')      // vazio = ainda não sabemos o dia da firma
  const [fAte, setFAte] = useState('')
  const [fSoMinhas, setFSoMinhas] = useState(true)
  // Autorização para ver além: o servidor recusa com 403 e a tela abre isto.
  const [autzConsulta, setAutzConsulta] = useState<any>(null)   // a janela viva
  const [pedirAutz, setPedirAutz] = useState(false)
  const [acMotivo, setAcMotivo] = useState(''); const [acEmail, setAcEmail] = useState('')
  const [acSenha, setAcSenha] = useState('')
  const [busca, setBusca] = useState('')
  const [soAbertas, setSoAbertas] = useState(false)
  const [aba, setAba] = useState<'docs' | 'contratos' | 'parcelamentos' | 'autorizacao'>('docs')
  // Aba Autorização: só sócio e gerente. O código sai AQUI, no login de quem
  // autoriza, e é ditado a quem está no balcão.
  const [autz, setAutz] = useState<any>({ vivo: null, usados: [] })
  const [autzSeg, setAutzSeg] = useState(0)
  // Relatórios do sócio (a rota recusa quem não é owner; aqui só a tela)
  const [relAberto, setRelAberto] = useState(false)
  // Período dos relatórios: nasce em "este ano", pelo dia do ESCRITÓRIO —
  // `new Date()` aqui era o relógio do navegador, e o atalho "este mês"
  // saía pela data UTC. A conta mora em lib/periodo-relatorio.ts.
  const [relPeriodo, setRelPeriodo] = useState(() => periodoDoPreset('este_ano', dataDaFirma(new Date())))
  const relDe = relPeriodo.de, relAte = relPeriodo.ate
  const abrirRelatorio = (id: string) =>
    window.open(`/api/billing/reports?report=${id}&from=${relDe}&to=${relAte}`, '_blank')
  // O quadro aberto e o período ficam na URL (`relatorios`, `de`, `ate`): o
  // Voltar de um relatório que não consegue fechar a própria aba volta para
  // cá com o quadro aberto, não para a tela inicial do Financeiro.
  const mudarRelatorios = (aberto: boolean) => {
    setRelAberto(aberto)
    gravarNaUrl({ relatorios: aberto ? '1' : null, de: aberto ? relDe : null, ate: aberto ? relAte : null })
  }
  const mudarRelPeriodo = (p: Periodo) => {
    setRelPeriodo(p)
    if (relAberto) gravarNaUrl({ de: p.de, ate: p.ate })
  }
  // Parcelamento de fatura em aberto
  const [pcDados, setPcDados] = useState<any>({ plans: [], invoices: [] })
  const [pcFatura, setPcFatura] = useState('')
  const [pcEntrada, setPcEntrada] = useState('0')
  const [pcParcelas, setPcParcelas] = useState('4')
  const [pcFreq, setPcFreq] = useState<'weekly'|'biweekly'|'monthly'>('monthly')
  const [pcPrimeira, setPcPrimeira] = useState('')
  const [fParcelas, setFParcelas] = useState('3')
  const [fPrimeiroVenc, setFPrimeiroVenc] = useState('')
  const [editandoId, setEditandoId] = useState<string | null>(null)
  const [ePass, setEPass] = useState(''); const [eMotivo, setEMotivo] = useState('')
  // contratos recorrentes — UM cadastro só (payment_plans): os Planos da
  // ficha do cliente e os Contratos do Financeiro eram o mesmo acordo em dois
  // lugares (decisão do sócio: juntar e eliminar os Planos).
  const [planos, setPlanos] = useState<any[]>([])
  const [planosDados, setPlanosDados] = useState<any>({})
  // O serviço e o valor vivem nas LINHAS do contrato; o total é derivado delas.
  const [cCliente, setCCliente] = useState(''); const [cDia, setCDia] = useState('5')
  // Como cobrar não tem padrão: débito e fatura são acordos diferentes com o
  // cliente, e um padrão errado passaria calado.
  const [cForma, setCForma] = useState<'' | 'fatura' | 'debito'>('')
  const [cKind, setCKind] = useState<'monthly' | 'bookkeeping'>('monthly')
  const [cIntervalo, setCIntervalo] = useState<Intervalo>('monthly')
  const [cInicio, setCInicio] = useState('')
  const [cTx, setCTx] = useState('100'); const [cExcedente, setCExcedente] = useState('1.25')
  // O contrato é o molde de uma fatura: linhas, desconto e prazo.
  const [cItens, setCItens] = useState<LinhaDoContrato[]>([{ ...LINHA_VAZIA }])
  const [cDesconto, setCDesconto] = useState('0'); const [cPrazo, setCPrazo] = useState('0')
  // ?aba=contratos&cliente=<id> (atalho da ficha do cliente): a lista abre só dele.
  const [fContratoCliente, setFContratoCliente] = useState('')
  // Quem pode mexer em contrato vem PRONTO do servidor (`podeContrato`): a
  // tela não recalcula a regra, senão botão e trava divergem -- foi a falha
  // de método que custou mais caro neste projeto.
  const podeContrato = !!planosDados.podeContrato
  // Editar e encerrar: UM contrato por vez. O formulário pesado (que traz o
  // catálogo de serviços) só existe para a linha aberta — a lição da tela de
  // fornecedores, onde um <select> por linha derrubava a aba.
  const [editando, setEditando] = useState<any>(null)
  const [edMotivo, setEdMotivo] = useState(''); const [edSenha, setEdSenha] = useState('')
  const [edItens, setEdItens] = useState<LinhaDoContrato[]>([{ ...LINHA_VAZIA }])
  const [edDesconto, setEdDesconto] = useState('0'); const [edPrazo, setEdPrazo] = useState('0')
  const [encerrando, setEncerrando] = useState<any>(null)
  const [encMotivo, setEncMotivo] = useState(''); const [encSenha, setEncSenha] = useState('')
  // Aceite por clique (decisão do sócio, 12/2026): o aceite no balcão abre
  // num quadro, e o QR que sai dele (cadastro do débito, ou do cartão dos
  // serviços avulsos) noutro.
  const [aceiteBalcao, setAceiteBalcao] = useState<any>(null)
  const [qrAceite, setQrAceite] = useState<{ url: string; qr: string; cliente: string } | null>(null)

  // formulário
  const [abrirNovo, setAbrirNovo] = useState(false)
  const [fCliente, setFCliente] = useState('')
  // Cadastrar cliente sem sair da emissão: antes era ir a Clientes, cadastrar,
  // voltar ao Financeiro e recomeçar a fatura.
  const [novoCli, setNovoCli] = useState<{ nome: string; email: string; tipo: string; convidar: boolean } | null>(null)
  const [fTipo, setFTipo] = useState('invoice')
  const [fVenc, setFVenc] = useState('')
  const [fPlano, setFPlano] = useState('full')
  const [fForma, setFForma] = useState('')
  const [fDesconto, setFDesconto] = useState('0')
  const [fNotas, setFNotas] = useState('')
  const [itens, setItens] = useState<Item[]>([{ description: '', qty: 1, unitPrice: 0 }])
  // Orçamento da declaração pelos documentos (pessoa física): era o "Gerar
  // cotação automática" da aba Quotes do cliente. Preenche os itens; a equipe
  // revisa e salva.
  const [anoDecl, setAnoDecl] = useState(String(new Date().getFullYear() - 1))
  const [calculo, setCalculo] = useState('')
  // Orçamentos do módulo antigo ainda abertos — a ponte para cá
  const [antigos, setAntigos] = useState<any | null>(null)
  const [verAntigos, setVerAntigos] = useState(false)

  // recebimento
  const [receber, setReceber] = useState<Inv | null>(null)
  const [cobranca, setCobranca] = useState<{
    automatica: boolean; parcelado?: boolean
    falhas: { seq: number; valor: number; motivo: string | null; tentativas: number }[]
    proxima?: { seq: number; valor: number; status: string; noStripe: boolean } | null
    parcelas?: { total: number; pagas: number } | null
    // O cronograma inteiro: a lista em que se clica na parcela que está sendo
    // paga, e a prévia pela MESMA função da rota (lib/recebimento-parcelado.ts).
    cronograma?: { seq: number; amount: number; status: string; due_date: string | null; stripe_invoice: string | null }[]
    primeiraCobranca?: number | null
    /** Parcelamento esperando a entrada: o recebimento daqui vai para as parcelas. */
    esperandoEntrada?: boolean
    podeCobrarDeNovo: boolean
  } | null>(null)
  // A parcela clicada no recebimento de uma fatura parcelada.
  const [rParcela, setRParcela] = useState<number | null>(null)
  // O cartão guardado do cliente: vem PRONTO do GET de pagamentos, pela
  // mesma função da rota que cobra (lib/cartao-salvo-servidor.ts).
  const [cartaoSalvo, setCartaoSalvo] = useState<any>(null)
  const [rValor, setRValor] = useState('')
  const [rForma, setRForma] = useState('zelle')
  const [rRef, setRRef] = useState('')
  // Cartão e Zelle a equipe registra sozinha; o resto pede senha de gerente
  // ou sócio (lib/recebimento-aprovacao.ts). Não fica em memória depois de
  // salvar: senha de terceiro não sobra em tela aberta no balcão.
  // Cancelar parcelamento: acordo que desandou. Para o debito no Stripe e
  // deixa a fatura em aberto com o saldo. Pede motivo e senha, como toda
  // acao que mexe em regua de cobranca.
  const [pcCancelar, setPcCancelar] = useState<any | null>(null)
  const [pcMotivo, setPcMotivo]     = useState('')
  const [pcSenha, setPcSenha]       = useState('')
  // Agendar as parcelas de um parcelamento que travou depois da entrada: o
  // servidor confere no Stripe o que o cliente fez antes de qualquer coisa.
  const [pcAgendar, setPcAgendar]   = useState<any | null>(null)
  const [agPrimeira, setAgPrimeira] = useState('')
  const [agMotivo, setAgMotivo]     = useState('')
  const [agSenha, setAgSenha]       = useState('')
  const [agErro, setAgErro]         = useState('')
  // Caminho preferido: o código que o gerente dita da aba Autorização, no
  // login dele. A senha fica como reserva — senha de terceiro digitada na
  // máquina do balcão é o que queríamos parar de pedir.
  const [apCodigo, setApCodigo] = useState('')
  const [apPorSenha, setApPorSenha] = useState(false)
  const [apEmail, setApEmail] = useState('')
  const [apSenha, setApSenha] = useState('')
  const [pagamentos, setPagamentos] = useState<any[]>([])
  const [estPass, setEstPass] = useState(''); const [estMotivo, setEstMotivo] = useState('')

  const perms = dados.perms

  const load = async () => {
    setLoading(true)
    try {
      const qs = new URLSearchParams()
      if (filtroDoc) qs.set('doc', filtroDoc)
      if (fSituacao && fSituacao !== 'todas') qs.set('situacao', fSituacao)
      if (fDe) qs.set('de', fDe)
      if (fAte) qs.set('ate', fAte)
      // `emissor=eu` é o atalho; ausente significa QUALQUER emissor, e
      // qualquer emissor é consulta ampla — o servidor é quem decide.
      if (fSoMinhas) qs.set('emissor', 'eu')
      const d = await jsonSeguro(await fetch(`/api/billing/invoices?${qs}`))
      // RECUSA POR FALTA DE AUTORIZAÇÃO NÃO É ERRO: é o fluxo. A tela abre o
      // pedido em vez de mostrar um aviso vermelho que ninguém sabe resolver.
      if (d?.precisaAutorizacaoDeConsulta) {
        setLoading(false); setPedirAutz(true); setAcMotivo(''); setAcSenha('')
        setMsg(''); return
      }
      if (d?.invoices) { setDados(d); setAutzConsulta(d.escopo?.autorizado ? d.escopo : null) }
      else setMsg(`⚠️ ${d?.error || 'Não foi possível carregar.'}`)
    } catch (e) { setMsg(`⚠️ ${(e as Error).message}`) }
    setLoading(false)
  }

  // Liberar a consulta: senha e motivo de um gerente ou sócio. Quem já é
  // gerente usa a PRÓPRIA senha (deixa o e-mail em branco).
  const liberarConsulta = async () => {
    setBusy(true); setMsg('')
    const d = await fetch('/api/billing/consulta', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        motivo: acMotivo, password: acSenha, email: acEmail.trim() || undefined,
        pedido: { de: fDe, ate: fAte, situacao: fSituacao, soMinhas: fSoMinhas },
      }),
    }).then(jsonSeguro).catch(e => ({ error: String(e) }))
    setBusy(false); setAcSenha('')
    if (!d?.ok) { setMsg(`⚠️ ${d?.error}`); return }
    setMsg(`✓ ${d.message}`)
    setPedirAutz(false); setAcMotivo(''); setAcEmail('')
    load()
  }
  const loadPlanos = async () => {
    const d = await jsonSeguro(await fetch('/api/billing/contratos'))
    // O erro vem PRIMEIRO: lista vazia na tela é uma afirmação ("não há
    // contrato"), e consulta que falha não pode virar afirmação.
    if (d?.error) { setMsg(`⚠️ ${d.error}`); return }
    if (d?.contratos) {
      setPlanos(d.contratos); setPlanosDados(d)
      if (!cInicio && d.hoje) setCInicio(d.hoje)
    }
    else setMsg('⚠️ Resposta inesperada ao carregar os contratos.')
  }
  // O período padrão é o dia da FIRMA, que só o servidor sabe (America/
  // New_York). Até ele chegar, a tela pede sem data e o servidor responde o
  // próprio dia — nunca a carteira inteira.
  useEffect(() => {
    if (!fDe && dados?.escopo?.hoje) { setFDe(dados.escopo.hoje); setFAte(dados.escopo.hoje) }
  }, [dados?.escopo?.hoje, fDe])
  useEffect(() => { load() }, [filtroDoc, fSituacao, fDe, fAte, fSoMinhas])
  // Atalho da ficha do cliente: ?novo=estimate&cliente=<id> abre o formulário
  // com o cliente escolhido; ?antigos=1 abre os orçamentos do módulo antigo.
  // Lido da URL no navegador: useSearchParams pediria Suspense na página toda.
  useEffect(() => {
    try {
      const sp = new URLSearchParams(window.location.search)
      const novo = sp.get('novo')
      if (novo === 'estimate' || novo === 'invoice') {
        setFTipo(novo); setAbrirNovo(true); setAba('docs')
        const cli = sp.get('cliente')
        if (cli) setFCliente(cli)
      }
      if (sp.get('antigos') === '1') setVerAntigos(true)
      // Voltando de um relatório (lib/relatorio-barra.ts): o quadro de
      // relatórios aberto, no período em que estava.
      if (sp.get('relatorios') === '1') {
        setRelAberto(true)
        const de = sp.get('de'), ate = sp.get('ate')
        if (de && ate && periodoValido(de, ate)) setRelPeriodo({ de, ate })
      }
      if (sp.get('aba') === 'parcelamentos') setAba('parcelamentos')
      if (sp.get('aba') === 'contratos') {
        setAba('contratos')
        const cli = sp.get('cliente')
        if (cli) { setFContratoCliente(cli); setCCliente(cli) }
      }
    } catch { /* sem URL legível, a tela abre como sempre */ }
  }, [])
  const loadAntigos = async () => {
    const d = await fetch('/api/billing/orcamentos-antigos').then(jsonSeguro).catch(e => ({ error: String(e) }))
    // Falha aqui vira aviso, não "não há nada": dizer que não há orçamento
    // antigo quando a consulta falhou faria alguém concluir que já foi tudo.
    if (d?.abertos) setAntigos(d)
    else setAntigos({ erro: d?.error || 'Não foi possível ler os orçamentos antigos.' })
  }
  useEffect(() => {
    if (aba === 'docs' && (perms?.nivel === 'owner' || perms?.nivel === 'manager')) loadAntigos()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [aba, perms?.nivel])
  useEffect(() => { if (aba === 'contratos') loadPlanos() }, [aba])

  const cancelarParcelamento = async () => {
    if (!pcCancelar) return
    setBusy(true); setMsg('')
    const d = await fetch('/api/billing/installment-plan', {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ planId: pcCancelar.id, action: 'cancel', motivo: pcMotivo, password: pcSenha }),
    }).then(jsonSeguro).catch(e => ({ error: String(e) }))
    setBusy(false)
    setPcSenha('')
    if (!d?.ok) { setMsg(`⚠️ ${d?.error}`); return }
    setMsg(`✓ ${d.message}`)

    // "Editar" um parcelamento que nunca começou é refazer o acordo. Em vez
    // de cancelar e deixar a pessoa remontar tudo de cabeça, o formulário
    // volta preenchido com o que estava combinado.
    if (d.nuncaComecou) {
      const pl = pcCancelar
      setPcFatura(pl.invoice_id || '')
      setPcParcelas(String(pl.installments || 2))
      setPcFreq(pl.frequency || 'monthly')
      setPcEntrada(String(Number(pl.entry_amount) || 0))
      if (pl.next_charge_date) setPcPrimeira(String(pl.next_charge_date).slice(0, 10))
      // O formulário desta aba fica sempre visível: preencher os campos já
      // deixa o acordo pronto para revisar e criar de novo.
    }

    setPcCancelar(null); setPcMotivo('')
    loadParcelamentos(); load()
  }

  const abrirAgendar = (pl: any) => {
    // A data combinada vale se ainda não passou; senão a equipe escolhe.
    const original = pl.next_charge_date ? String(pl.next_charge_date).slice(0, 10) : ''
    setAgPrimeira(original && pcDados.hoje && original > pcDados.hoje ? original : '')
    setAgMotivo(''); setAgSenha(''); setAgErro(''); setMsg('')
    setPcAgendar(pl)
  }

  const agendarParcelamento = async () => {
    if (!pcAgendar) return
    setBusy(true); setAgErro('')
    const d = await fetch('/api/billing/installment-plan', {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ planId: pcAgendar.id, action: 'agendar', primeira: agPrimeira || undefined, motivo: agMotivo, password: agSenha }),
    }).then(jsonSeguro).catch(e => ({ error: String(e) }))
    setBusy(false); setAgSenha('')
    // A recusa fica NO modal: "o cliente não pagou" ou "escolha a nova data"
    // é resposta para quem está com ele aberto, não um aviso lá em cima.
    if (!d?.ok) { setAgErro(d?.error || 'Não foi possível agendar.'); return }
    setMsg(`✓ ${d.message}`)
    setPcAgendar(null)
    loadParcelamentos(); load()
  }

  const loadParcelamentos = async () => {
    const d = await jsonSeguro(await fetch('/api/billing/installment-plan'))
    // O erro vem PRIMEIRO: `d.plans` com lista vazia é verdadeiro em JS, e
    // por isso uma consulta que falhava aparecia como "nenhum parcelamento".
    if (d?.error) { setMsg(`⚠️ ${d.error}`); return }
    if (d?.plans) setPcDados(d)
    else setMsg('⚠️ Resposta inesperada ao carregar os parcelamentos.')
  }
  useEffect(() => { if (aba === 'parcelamentos') loadParcelamentos() }, [aba])

  const loadAutorizacao = async () => {
    const d = await jsonSeguro(await fetch('/api/account/approval-code'))
    if (d?.error) { setMsg(`⚠️ ${d.error}`); return }
    setAutz(d)
  }
  const gerarAutorizacao = async () => {
    setBusy(true); setMsg('')
    const d = await jsonSeguro(await fetch('/api/account/approval-code', { method: 'POST' }))
    setBusy(false)
    if (d?.error) { setMsg(`⚠️ ${d.error}`); return }
    loadAutorizacao()
  }
  useEffect(() => { if (aba === 'autorizacao') loadAutorizacao() }, [aba])

  // O relógio precisa andar: um código sem contagem passa por válido depois
  // de vencido, e a equipe descobre pela recusa em vez de pela tela.
  useEffect(() => {
    if (aba !== 'autorizacao' || !autz?.vivo?.expira_em) { setAutzSeg(0); return }
    const tick = () => setAutzSeg(segundosRestantes(autz.vivo.expira_em))
    tick()
    const t = setInterval(tick, 1000)
    return () => clearInterval(t)
  }, [aba, autz?.vivo?.expira_em])

  // Prévia local — espelha o cronograma que o servidor vai gravar
  const pcPreview = (() => {
    const f = (pcDados.invoices || []).find((x: any) => x.id === pcFatura)
    const n = Math.max(2, Math.min(36, Number(pcParcelas) || 0))
    if (!f || !pcPrimeira || n < 2) return null
    // A conta da entrada é a MESMA da rota (lib/entrada-parcelamento.ts):
    // duas telas nunca devem calcular o mesmo número de jeitos diferentes.
    const e = entradaDoPedido({ saldo: f.saldo, entryAmount: pcEntrada })
    if ('erro' in e) return { erroEntrada: e.erro, saldo: f.saldo } as any
    const entrada = e.entrada
    const restante = e.restante
    const base = Math.floor((restante / n) * 100) / 100
    const inicio = new Date(`${pcPrimeira}T12:00:00Z`)
    const linhas = Array.from({ length: n }, (_, i) => {
      let d: Date
      if (pcFreq === 'weekly') { d = new Date(inicio); d.setUTCDate(d.getUTCDate() + 7 * i) }
      else if (pcFreq === 'biweekly') { d = new Date(inicio); d.setUTCDate(d.getUTCDate() + 14 * i) }
      else {
        const dia = inicio.getUTCDate(), ano = inicio.getUTCFullYear(), mes = inicio.getUTCMonth() + i
        const ultimo = new Date(Date.UTC(ano, mes + 1, 0)).getUTCDate()
        d = new Date(Date.UTC(ano, mes, Math.min(dia, ultimo), 12, 0, 0))
      }
      return {
        seq: i + 1, data: d.toISOString().slice(0, 10),
        valor: i === n - 1 ? Math.round((restante - base * (n - 1)) * 100) / 100 : base,
      }
    })
    return { saldo: f.saldo, entrada, pct: e.pct, restante, linhas }
  })()

  // Plano que nasceu e nunca saiu do lugar: nada cobrado, nada a parar no
  // Stripe. Desfazer isso não é desfazer uma cobrança, e a tela não deve
  // falar como se fosse.
  // Quem decide é o servidor (a rota devolve `nuncaComecou`). A tela não
  // recebe os ids do Stripe: pedi-los no select principal foi o que fez a
  // lista de parcelamentos desaparecer.
  const nuncaComecou = (pl: any) => !!pl?.nuncaComecou

  const criarParcelamento = async () => {
    if (!pcFatura || !pcPrimeira) { setMsg('⚠️ Escolha a fatura e a data da primeira parcela.'); return }
    setBusy(true)
    const d = await fetch('/api/billing/installment-plan', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        invoiceId: pcFatura, entryAmount: Number(pcEntrada) || 0,
        installments: Number(pcParcelas) || 0, frequency: pcFreq, firstDueDate: pcPrimeira,
      }),
    }).then(jsonSeguro).catch(e => ({ error: String(e) }))
    setBusy(false)
    if (d?.error) {
      setMsg(`⚠️ ${d.error}`)
      // A fatura já tem plano: em vez de mandar procurar o botão em outra
      // linha, abre o cancelamento aqui. Era aqui que a equipe travava. (Este
      // trecho morava no criarContrato, que nunca recebe esta recusa — e a
      // conferência, que só olhava o ARQUIVO, passava.)
      if (d?.planoExistente) {
        const pl = (pcDados.plans || []).find((x: any) => x.id === d.planoExistente.id)
        if (pl) { setPcCancelar(pl); setPcMotivo(''); setPcSenha('') }
      }
      return
    }
    setMsg(`✓ ${d.message}`)
    if (d.url) window.open(d.url, '_blank')
    setPcFatura(''); setPcEntrada('0'); setPcPrimeira('')
    loadParcelamentos(); load()
  }

  const criarContrato = async () => {
    if (!cCliente) { setMsg('⚠️ Escolha o cliente.'); return }
    if (!cForma) { setMsg('⚠️ Escolha como cobrar: fatura do sistema ou débito automático.'); return }
    setBusy(true); setMsg('')
    const d = await fetch('/api/billing/contratos', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        clientId: cCliente, kind: cKind, forma: cForma,
        // Bookkeeping é mensal: a franquia de transações é por mês.
        interval: cKind === 'bookkeeping' ? 'monthly' : cIntervalo,
        dayOfMonth: Number(cDia), startDate: cInicio || undefined,
        itens: cItens, desconto: Number(cDesconto) || 0,
        dueDays: cForma === 'fatura' ? Number(cPrazo) || 0 : 0,
        includedTransactions: cKind === 'bookkeeping' ? Number(cTx) : undefined,
        overageRate: cKind === 'bookkeeping' ? Number(cExcedente) : undefined,
      }),
    }).then(jsonSeguro).catch(e => ({ error: String(e) }))
    setBusy(false)
    if (!d?.ok) { setMsg(`⚠️ ${d?.error}`); return }
    setMsg(`✓ ${d.message}`)
    setCItens([{ ...LINHA_VAZIA }]); setCDesconto('0'); setCPrazo('0')
    loadPlanos()
  }

  // Ativar (fatura), link do débito, pausar e retomar: um clique, e a trilha
  // fica no plano. Editar e encerrar têm modal próprio (senha e motivo).
  const acaoNoContrato = async (pl: any, action: 'ativar' | 'link' | 'pausar' | 'retomar') => {
    setBusy(true); setMsg('')
    const d = await fetch('/api/billing/contratos', {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: pl.id, action }),
    }).then(jsonSeguro).catch(e => ({ error: String(e) }))
    setBusy(false)
    if (!d?.ok) { setMsg(`⚠️ ${d?.error}`); return }
    if (d.url) {
      // O link vale 24 horas: copiado na hora, para ir direto ao cliente.
      try { await navigator.clipboard.writeText(d.url) } catch { /* sem área de transferência, segue o aviso */ }
      window.open(d.url, '_blank')
    }
    setMsg(`✓ ${d.message}${d.url ? ' (copiado)' : ''}`)
    loadPlanos()
  }

  // Contrato para assinatura (DocuSign). Empresa exige o cargo de quem assina.
  const enviarContratoParaAssinar = async (pl: any) => {
    const cli = (planosDados.clients || []).find((c: any) => c.id === pl.client_id)
    let signerTitle: string | undefined
    if (cli?.tipo === 'business') {
      const t = prompt('Cargo de quem assina pela empresa (ex.: President, Member):')
      if (!t?.trim()) { setMsg('⚠️ Cliente empresa: o cargo de quem assina é obrigatório.'); return }
      signerTitle = t.trim()
    }
    setBusy(true); setMsg('')
    const d = await fetch('/api/signatures/contract', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ planId: pl.id, signerTitle }),
    }).then(jsonSeguro).catch(e => ({ error: String(e) }))
    setBusy(false)
    if (!d?.ok) { setMsg(`⚠️ ${d?.error}`); return }
    // O motivo do e-mail vale para as DUAS formas: entre parênteses, senão o
    // `+` liga antes do `?:` e o motivo só aparecia no débito.
    setMsg((pl.collection_method === 'fatura'
      ? '✓ Contrato enviado: o cliente assina no portal (Pagamentos); você assina pelo e-mail do DocuSign. Ativar continua sendo com você — é a ativação que põe a rotina a emitir.'
      : '✓ Contrato enviado: o cliente assina no portal (Pagamentos) e cadastra o débito em seguida; você assina pelo e-mail do DocuSign.')
      + (d.email === false && d.emailMotivo ? ` E-mail ao cliente não saiu: ${d.emailMotivo}.` : ''))
    loadPlanos()
  }

  // Aceite por clique: o cliente recebe por e-mail um link pessoal, lê,
  // marca e aceita sem senha (e, no débito, segue direto para o cadastro no
  // Stripe); o contrato também aparece em Pagamentos para quem tem portal.
  // Por onde vai decide a rota (canalDoPedido). O DocuSign fica para o 8879.
  const enviarParaAceite = async (pl: any) => {
    setBusy(true); setMsg('')
    const d = await fetch('/api/billing/contratos', {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: pl.id, action: 'enviar_aceite' }),
    }).then(jsonSeguro).catch(e => ({ error: String(e) }))
    setBusy(false)
    if (!d?.ok) { setMsg(`⚠️ ${d?.error}`); return }
    setMsg(`✓ ${d.message}`)
    loadPlanos()
  }

  // Abrir a edição é só carregar o que está gravado: o formulário começa
  // igual ao acordo atual, e a rota recusa se nada mudar.
  const abrirEdicaoContrato = (pl: any) => {
    setEditando(pl)
    setEdItens((pl.itens || []).length
      ? pl.itens.map((i: any) => ({
          description: i.description || '', quantity: Number(i.quantity) || 1,
          unit_price: Number(i.unit_price) || 0, serviceId: i.service_id || null,
        }))
      // Sem linha (não deveria acontecer depois da migração): abre com uma
      // feita do que existe, em vez de abrir vazio e apagar o acordo ao salvar.
      : [{ description: pl.description || 'Serviço', quantity: 1, unit_price: Number(pl.monthly_amount) || 0 }])
    setEdDesconto(String(Number(pl.discount) || 0))
    setEdPrazo(String(Number(pl.due_days) || 0))
    setEdMotivo(''); setEdSenha(''); setMsg('')
  }

  const salvarEdicaoContrato = async () => {
    if (!editando) return
    setBusy(true); setMsg('')
    const d = await fetch('/api/billing/contratos', {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: editando.id, action: 'editar',
        itens: edItens, desconto: Number(edDesconto) || 0,
        ...(editando.collection_method === 'fatura' ? { dueDays: Number(edPrazo) || 0 } : {}),
        motivo: edMotivo, password: edSenha,
      }),
    }).then(jsonSeguro).catch(e => ({ error: String(e) }))
    setBusy(false); setEdSenha('')
    if (!d?.ok) { setMsg(`⚠️ ${d?.error}`); return }
    setMsg(`✓ ${d.message}`)
    setEditando(null); loadPlanos()
  }

  const encerrarContrato = async () => {
    if (!encerrando) return
    setBusy(true); setMsg('')
    const d = await fetch('/api/billing/contratos', {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: encerrando.id, action: 'encerrar', motivo: encMotivo, password: encSenha }),
    }).then(jsonSeguro).catch(e => ({ error: String(e) }))
    setBusy(false); setEncSenha('')
    if (!d?.ok) { setMsg(`⚠️ ${d?.error}`); return }
    setMsg(`✓ ${d.message}`)
    setEncerrando(null); setEncMotivo(''); loadPlanos()
  }

  // Prévia das parcelas, calculada na tela antes de gravar
  const previaParcelas = () => {
    const n = Math.max(2, Math.min(36, Number(fParcelas) || 0))
    const totalDoc = itens.reduce((s2, i) => s2 + (i.qty || 1) * (i.unitPrice || 0), 0) - (Number(fDesconto) || 0)
    if (!fPrimeiroVenc || totalDoc <= 0) return []
    const base = Math.floor((totalDoc / n) * 100) / 100
    return Array.from({ length: n }, (_, i) => {
      const d = new Date(`${fPrimeiroVenc}T12:00:00Z`)
      d.setMonth(d.getMonth() + i)
      return {
        seq: i + 1,
        data: d.toISOString().slice(0, 10),
        valor: i === n - 1 ? Math.round((totalDoc - base * (n - 1)) * 100) / 100 : base,
      }
    })
  }

  // enviarAgora: o documento continua nascendo rascunho no servidor; quem já
  // pode enviar faz os dois passos num clique, em vez de criar, procurar na
  // lista e clicar Enviar com fila no balcão.
  const criar = async (enviarAgora = false) => {
    if (!fCliente) { setMsg('⚠️ Escolha o cliente.'); return }
    setBusy(true); setMsg('')
    const d = await fetch('/api/billing/invoices', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        clientId: fCliente, docType: fTipo, dueDate: fVenc || null,
        paymentPlan: fPlano, expectedMethod: fForma || null,
        discount: Number(fDesconto) || 0, notes: fNotas, items: itens,
        installments: Number(fParcelas) || 0, firstDueDate: fPrimeiroVenc || null,
        ...(enviarAgora ? { enviarAgora: true } : {}),
      }),
    }).then(jsonSeguro).catch(e => ({ error: String(e) }))
    setBusy(false)
    if (!d?.ok) { setMsg(`⚠️ ${d?.error}`); return }
    setMsg(d.aviso ? `✓ ${d.message} ⚠️ ${d.aviso}` : `✓ ${d.message}`)
    setAbrirNovo(false); setItens([{ description: '', qty: 1, unitPrice: 0 }])
    setFVenc(''); setFNotas(''); setFDesconto('0')
    load()
  }

  const tipoDoCliente = (id: string) => (dados?.clients || []).find((c: any) => c.id === id)?.tipo

  const calcularDeclaracao = async () => {
    if (!fCliente) { setMsg('⚠️ Escolha o cliente.'); return }
    if (itens.some(i => i.description.trim()) &&
        !confirm('Substituir os itens do formulário pelos calculados pelos documentos?')) return
    setBusy(true); setMsg(''); setCalculo('')
    const d = await fetch(`/api/billing/orcamento-automatico?clientId=${encodeURIComponent(fCliente)}&ano=${encodeURIComponent(anoDecl)}`)
      .then(jsonSeguro).catch(e => ({ error: String(e) }))
    setBusy(false)
    if (!d?.itens) { setMsg(`⚠️ ${d?.error || 'Não foi possível calcular.'}`); return }
    setItens(d.itens.map((i: any) => ({ serviceId: i.serviceId, description: i.description, qty: i.qty, unitPrice: i.unitPrice })))
    const p = d.perfil || {}
    const tipos1099 = Object.entries(p.por1099 || {})
      .map(([k, n]) => `${n} 1099-${k === 'nao_identificado' ? 'sem tipo' : String(k).toUpperCase()}`).join(', ')
    setCalculo(`Declaração ${anoDecl}: ${p.documentos || 0} documento(s) · ${p.w2 || 0} W-2${tipos1099 ? ` · ${tipos1099}` : ''} → ${money(d.total)}. Revise antes de salvar.${d.aviso ? ` ⚠️ ${d.aviso}` : ''}`)
  }

  const trazerAntigos = async () => {
    const n = antigos?.abertos?.length || 0
    if (!n || !confirm(`Trazer ${n} orçamento(s) do módulo antigo para o Financeiro?\n\nCada um vira um orçamento em RASCUNHO aqui, com os mesmos itens; o antigo fica no histórico, encerrado com o motivo.`)) return
    setBusy(true); setMsg('')
    const d = await fetch('/api/billing/orcamentos-antigos', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    }).then(jsonSeguro).catch(e => ({ error: String(e) }))
    setBusy(false)
    setMsg(d?.ok ? `✓ ${d.message}` : `⚠️ ${d?.message || d?.error}`)
    loadAntigos(); load()
  }

  const salvarNovoCliente = async () => {
    if (!novoCli) return
    if (!novoCli.nome.trim()) { setMsg('⚠️ Informe o nome do cliente.'); return }
    setBusy(true); setMsg('')
    const d = await fetch('/api/clients', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: novoCli.nome.trim(), email: novoCli.email.trim(), type: novoCli.tipo,
        stage: 'Onboarding', convidar: novoCli.convidar,
      }),
    }).then(jsonSeguro).catch(e => ({ error: String(e) }))
    setBusy(false)
    // E-mail repetido: a rota devolve o cliente que já existe — seleciona ele
    // em vez de obrigar a equipe a procurar na outra tela.
    if (d?.clientId) {
      setFCliente(d.clientId); setNovoCli(null)
      setMsg(`⚠️ ${d.error} Selecionei o cadastro que já existe.`)
      await load()
      return
    }
    if (!d?.client) { setMsg(`⚠️ ${d?.error || 'Não foi possível cadastrar.'}`); return }
    setNovoCli(null)
    await load()
    setFCliente(d.client.id)
    setMsg(`${d.aviso ? `⚠️ ${d.aviso} ` : '✓ '}${d.client.name} cadastrado${
      d.convite?.enviado ? ' e convidado ao portal' :
      novoCli.convidar && novoCli.email ? ` (o convite não saiu: ${d.convite?.motivo || 'falha no e-mail'})` : ''
    }. Já está selecionado nesta fatura.`)
  }

  const abrirEdicao = async (inv: Inv) => {
    setMsg('')
    const d = await jsonSeguro(await fetch(`/api/billing/invoices?id=${inv.id}`))
    if (!d?.invoice) { setMsg(`⚠️ ${d?.error || 'Não foi possível abrir a fatura.'}`); return }
    setEditandoId(inv.id)
    setFCliente(d.invoice.client_id); setFTipo(d.invoice.doc_type)
    setFVenc(d.invoice.due_date || ''); setFPlano(d.invoice.payment_plan)
    setFForma(d.invoice.expected_method || ''); setFDesconto(String(d.invoice.discount || 0))
    setFNotas(d.invoice.notes || '')
    const linhasDoc = (d.items || []).map((i: any) => ({
      description: i.description, qty: Number(i.qty), unitPrice: Number(i.unit_price),
      serviceId: i.service_id || undefined,
    }))
    setItens(linhasDoc.length ? linhasDoc : [{ description: '', qty: 1, unitPrice: 0 }])
    if (linhasDoc.length === 0) {
      setMsg('⚠️ Esta fatura ficou sem itens (falha na criação). Preencha os itens e salve para corrigi-la.')
    }
    setEPass(''); setEMotivo(''); setAbrirNovo(true); setAba('docs')
    window.scrollTo({ top: 0, behavior: 'smooth' })
  }

  const salvarEdicao = async () => {
    if (!editandoId) return
    setBusy(true); setMsg('')
    const d = await fetch('/api/billing/invoices', {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: editandoId, action: 'edit',
        dueDate: fVenc || null, expectedMethod: fForma || null,
        discount: Number(fDesconto) || 0, notes: fNotas, items: itens,
        password: ePass, reason: eMotivo,
      }),
    }).then(jsonSeguro).catch(e => ({ error: String(e) }))
    setBusy(false)
    if (!d?.ok) { setMsg(`⚠️ ${d?.error}`); return }
    setMsg(`✓ ${d.message}`)
    setEditandoId(null); setAbrirNovo(false)
    setItens([{ description: '', qty: 1, unitPrice: 0 }]); setEPass(''); setEMotivo('')
    load()
  }

  // Vencida pela data civil, sem passar por fuso — muda o rótulo do botão
  // de cobrança de "Lembrete" para "Cobrar".
  const vencida = (inv: Inv) =>
    !!inv.due_date && String(inv.due_date).slice(0, 10) < new Date().toISOString().slice(0, 10)

  const acao = async (inv: Inv, action: string, pergunta?: string) => {
    if (pergunta && !confirm(pergunta)) return
    setBusy(true); setMsg('')
    const d = await fetch('/api/billing/invoices', {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: inv.id, action }),
    }).then(jsonSeguro).catch(e => ({ error: String(e) }))
    setBusy(false)
    if (!d?.ok) { setMsg(`⚠️ ${d?.error}`); return }
    setMsg(`✓ ${d.message}`); load()
  }

  const apagar = async (inv: Inv) => {
    if (!confirm(`Apagar ${inv.number} definitivamente?\n\nSe quiser manter no histórico, use Cancelar.`)) return
    setBusy(true); setMsg('')
    const d = await fetch(`/api/billing/invoices?id=${inv.id}`, { method: 'DELETE' })
      .then(jsonSeguro).catch(e => ({ error: String(e) }))
    setBusy(false)
    if (!d?.ok) { setMsg(`⚠️ ${d?.error}`); return }
    setMsg(`✓ ${d.message}`); load()
  }

  const abrirRecebimento = async (inv: Inv) => {
    setReceber(inv); setRValor(String(inv.saldo)); setPagamentos([]); setCobranca(null); setRParcela(null); setCartaoSalvo(null)
    setEstPass(''); setEstMotivo('')
    const d = await jsonSeguro(await fetch(`/api/billing/payments?invoiceId=${inv.id}`))
    if (d?.payments) setPagamentos(d.payments)
    setCartaoSalvo(d?.cartaoSalvo || null)
    if (d?.cobranca) {
      setCobranca(d.cobranca)
      // Fatura parcelada: já abre com a próxima parcela em aberto escolhida e
      // o valor dela no campo. Quem recebe clica em outra se for o caso.
      const primeira = (d.cobranca.cronograma || []).find(emAberto)
      if (d.cobranca.parcelado && primeira) { setRParcela(primeira.seq); setRValor(String(primeira.amount)) }
    }
  }

  // Da aba Parcelamentos: o MESMO quadro de recebimento da lista de faturas,
  // aberto na fatura do parcelamento — com a lista de parcelas para clicar.
  // Quem diz se pode é o servidor (`podeReceber`); a tela não recalcula.
  const receberDoParcelamento = (pl: any) => abrirRecebimento({
    id: pl.invoice_id, number: pl.numero, doc_type: 'invoice', status: pl.invoices?.status || 'sent',
    cliente: pl.cliente, issue_date: '', due_date: null,
    total: Number(pl.invoices?.total || 0), paid_total: Number(pl.invoices?.paid_total || 0),
    saldo: Number(pl.saldo || 0), payment_plan: 'installments', expected_method: null,
  })

  const estornar = async (pg: any) => {
    if (!confirm(`Estornar ${money(pg.amount)} (${pg.method})?\n\nA fatura volta a ficar em aberto.`)) return
    setBusy(true); setMsg('')
    const d = await fetch('/api/billing/payments', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action: 'refund', paymentId: pg.id, password: estPass, reason: estMotivo }),
    }).then(jsonSeguro).catch(e => ({ error: String(e) }))
    setBusy(false)
    if (!d?.ok) { setMsg(`⚠️ ${d?.error}`); return }
    setMsg(`✓ ${d.message}`)
    setReceber(null); load(); if (aba === 'parcelamentos') loadParcelamentos()
  }

  const cobrarCartao = async (inv: Inv, forma: 'card' | 'klarna' | 'us_bank_account' = 'card',
                             confirmarQuitacao = false) => {
    // Cartão e ACH cobram o valor DIGITADO; Klarna é sempre o saldo inteiro.
    // A prévia é a MESMA regra da rota (lib/cobranca-balcao.ts); a rota
    // confere de novo com o que a tela não sabe (parcelamento vivo). Antes o
    // botão mostrava o valor digitado e a chamada não o mandava.
    const pedido = forma === 'klarna' ? '' : rValor
    const previa = decidirValorDaCobranca({ saldo: inv.saldo, pedido, forma, parcelado: false })
    if (previa.ok === false) { setMsg(`⚠️ ${previa.motivo}`); return }
    setBusy(true); setMsg('')
    const d = await fetch('/api/billing/stripe-checkout', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ invoiceId: inv.id, forma, valor: pedido, confirmarQuitacao }),
    }).then(jsonSeguro).catch(e => ({ error: String(e) }))
    setBusy(false)
    // Fatura parcelada: cobrar aqui quita tudo de uma vez e encerra o
    // parcelamento. O servidor pede confirmação antes de deixar seguir.
    if (d?.precisaConfirmar) {
      if (confirm(`${d.error}\n\nSeguir e encerrar o parcelamento?`)) return cobrarCartao(inv, forma, true)
      return
    }
    if (!d?.ok) { setMsg(`⚠️ ${d?.error}`); return }
    setMsg(`✓ ${d.message} A baixa entra sozinha quando o cliente pagar.`)
    setReceber(null)
    window.open(d.url, '_blank')
  }

  const cobrarDeNovo = async () => {
    if (!receber) return
    if (!confirm(`Pedir ao Stripe uma nova cobrança de ${receber.number}? O cliente será debitado de novo.`)) return
    setBusy(true); setMsg('')
    const d = await fetch('/api/billing/recharge', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ invoiceId: receber.id }),
    }).then(jsonSeguro).catch(e => ({ error: String(e) }))
    setBusy(false)
    if (!d?.ok) { setMsg(`⚠️ ${d?.error}`); return }
    setMsg(`✓ ${d.message}`)
    setReceber(null); load(); if (aba === 'parcelamentos') loadParcelamentos()
  }

  const salvarRecebimento = async (confirmarComAch = false) => {
    if (!receber) return
    setBusy(true); setMsg('')
    const d = await fetch('/api/billing/payments', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        invoiceId: receber.id, amount: Number(rValor), method: rForma, reference: rRef,
        ...(cobranca?.parcelado && rParcela != null ? { parcela: rParcela } : {}),
        ...(confirmarComAch ? { confirmarComAch: true } : {}),
        ...(exigeAprovacao(rForma)
          ? (apPorSenha
              ? { approverEmail: apEmail, approverPassword: apSenha }
              : { approvalCode: apCodigo })
          : {}),
      }),
    }).then(jsonSeguro).catch(e => ({ error: String(e) }))
    setBusy(false)
    // Débito em conta a caminho: a rota recusa e explica. Quem confirma assume
    // que aquele débito não vai entrar — senão a baixa sai em dobro.
    if (d?.precisaConfirmarAch) {
      if (confirm(`${d.error}\n\nRegistrar assim mesmo?`)) return salvarRecebimento(true)
      return
    }
    if (!d?.ok) {
      setMsg(`⚠️ ${d?.error}`)
      // Código queimado ou senha errada: limpa os dois. Repetir o mesmo
      // código não passa mais — cada um libera uma cobrança só.
      setApSenha(''); setApCodigo('')
      return
    }
    setMsg(`✓ ${d.message}`)
    setReceber(null); setRRef(''); setApEmail(''); setApSenha(''); setApCodigo(''); load()
    // Aberto da aba Parcelamentos: a linha precisa mostrar a parcela paga.
    if (aba === 'parcelamentos') loadParcelamentos()
  }

  // Sem a aprovação preenchida o botão não sai do lugar: melhor travar aqui
  // do que mandar a senha vazia e voltar com erro.
  // O que o Stripe vai cobrar se a equipe clicar em cartão ou ACH: a MESMA
  // regra da rota. Klarna não entra aqui — é sempre o saldo inteiro.
  const previaStripe = receber
    ? decidirValorDaCobranca({ saldo: receber.saldo, pedido: rValor, forma: 'card', parcelado: false })
    : null
  const valorStripe = previaStripe?.ok ? previaStripe.valor : null
  const parcialStripe = !!(previaStripe?.ok && previaStripe.parcial)
  // O que o recebimento faz no parcelamento, ANTES de gravar — a mesma conta
  // da rota. Recusa aqui é a mesma recusa de lá, com o mesmo texto.
  const previaParcela = receber && cobranca?.parcelado && cobranca.cronograma
    ? alocarRecebimento({ parcelas: cobranca.cronograma, valor: rValor, saldo: receber.saldo,
        escolhida: rParcela, primeiraCobranca: cobranca.primeiraCobranca ?? null })
    : null
  const faltaAprovacao = exigeAprovacao(rForma) && (apPorSenha
    ? (!apEmail.trim() || !apSenha)
    : !codigoBemFormado(apCodigo))

  const card: React.CSSProperties = { background: '#fff', border: '1px solid #E2E8F4', borderRadius: 16, padding: '18px 20px', marginBottom: 16 }
  const inp: React.CSSProperties = { padding: '10px 12px', border: '1.5px solid #E2E8F4', borderRadius: 9, fontSize: 14.5, outline: 'none' }
  const btn = (bg: string, off = false): React.CSSProperties => ({
    padding: '10px 16px', background: off ? '#E2E8F4' : bg, color: off ? '#9AAAB0' : '#fff',
    border: 'none', borderRadius: 9, fontSize: 14, fontWeight: 700, cursor: off ? 'not-allowed' : 'pointer',
  })
  const abrirQrBalcao = async (inv: any) => {
    setBusy(true); setMsg('')
    try {
      const r = await fetch('/api/billing/cobranca-balcao', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ invoiceId: inv.id }),
      })
      const d = await r.json().catch(() => ({ error: `Servidor respondeu ${r.status}` }))
      if (!r.ok || !d.ok) { setMsg(`Erro: ${d.error || 'não foi possível gerar a cobrança'}`); return }
      setQrBalcao({ ...d, id: inv.id, pago: false })
    } catch (e) {
      setMsg(`Erro de rede: ${(e as Error).message}`)
    } finally { setBusy(false) }
  }

  const acaoBtn = (cor: string): React.CSSProperties => ({
    background: 'none', border: 'none', color: cor, fontSize: 13, fontWeight: 700, cursor: 'pointer', marginRight: 10,
  })

  const q = busca.trim().toLowerCase()
  const lista: Inv[] = (dados.invoices || [])
    .filter((i: Inv) => !q || i.number.toLowerCase().includes(q) || i.cliente.toLowerCase().includes(q))
    .filter((i: Inv) => !soAbertas || (Number(i.saldo) > 0 && !['void', 'draft'].includes(i.status)))

  return (
    <div>
      <div style={{ marginBottom: 18 }}>
        <h1 style={{ fontFamily: 'Georgia,serif', fontSize: 28, color: '#0F2340', margin: '0 0 4px', fontWeight: 400 }}>
          Faturamento
        </h1>
        <p style={{ fontSize: 14.5, color: '#6A7A9A', margin: 0, lineHeight: 1.5 }}>
          Orçamentos e faturas. Documentos nascem como rascunho; enviar, receber e cancelar
          são ações de gerente ou sócio.
        </p>
      </div>

      {msg && (
        <div style={{
          marginBottom: 14, padding: '12px 16px', borderRadius: 10, fontSize: 14.5, fontWeight: 700,
          background: msg.startsWith('✓') ? '#E8F5EE' : '#FEE2E2',
          color: msg.startsWith('✓') ? '#1A6B4A' : '#B02020',
        }}>
          {msg}
          <button onClick={() => setMsg('')} style={{ float: 'right', background: 'none', border: 'none', cursor: 'pointer', fontSize: 15, color: 'inherit', fontWeight: 800 }}>✕</button>
        </div>
      )}

      {/* Fluxo do faturamento — estilo QuickBooks Desktop */}
      <section style={{ ...card, padding: '20px 22px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, flexWrap: 'wrap' }}>
          {[
            { id: 'estimate', rotulo: 'Orçamento', desc: 'Proposta ao cliente', cor: '#0A6A8A',
              icone: <><path d="M14 3v5h5" /><path d="M19 8v11a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7z" /><path d="M9 13h6M9 17h4" /></>,
              onClick: () => { setFTipo('estimate'); setAbrirNovo(true) } },
            { id: 'invoice', rotulo: 'Fatura', desc: 'Emitir cobrança', cor: '#2D3278',
              icone: <><path d="M5 3h14v18l-3-2-2 2-2-2-2 2-2-2-3 2z" /><path d="M9 8h6M9 12h6" /></>,
              onClick: () => { setFTipo('invoice'); setAbrirNovo(true) } },
            { id: 'receive', rotulo: 'Receber', desc: 'Dar baixa em pagamento', cor: '#1A6B4A',
              icone: <><circle cx="12" cy="12" r="9" /><path d="M12 7v10M9.5 9.5c0-1 1-1.5 2.5-1.5s2.5.6 2.5 1.6c0 2.2-5 1.4-5 3.8 0 1 1 1.6 2.5 1.6s2.5-.5 2.5-1.5" /></>,
              onClick: () => { setSoAbertas(true); setFiltroDoc('invoice'); setAbrirNovo(false) } },
            { id: 'reports', rotulo: 'Relatórios', desc: 'Faturamento e recebimentos', cor: '#5A1A8A',
              somenteSocio: true,
              icone: <><path d="M3 3v18h18" /><path d="M7 15v3M12 10v8M17 6v12" /></>,
              onClick: () => { mudarRelatorios(!relAberto); setAbrirNovo(false) } },
          ].filter(b => !b.somenteSocio || perms?.verRelatorios).map((b, idx, arr) => (
            <div key={b.id} style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
              <button onClick={b.onClick}
                style={{ background: '#fff', border: '1.5px solid #E2E8F4', borderRadius: 12,
                  padding: '14px 16px', minWidth: 132, cursor: 'pointer', textAlign: 'center' as const }}>
                <svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke={b.cor}
                  strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"
                  style={{ display: 'block', margin: '0 auto 8px' }}>
                  {b.icone}
                </svg>
                <div style={{ fontSize: 14.5, fontWeight: 700, color: '#0F2340' }}>{b.rotulo}</div>
                <div style={{ fontSize: 11.5, color: '#6A7A9A', marginTop: 2 }}>{b.desc}</div>
              </button>
              {idx < arr.length - 1 && (
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="#B8C4D8" strokeWidth="2"
                  strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h13M13 6l6 6-6 6" /></svg>
              )}
            </div>
          ))}
        </div>
      </section>

      {/* Relatórios — só o sócio vê o botão, e só o sócio passa na rota */}
      {relAberto && perms?.verRelatorios && (
        <section style={{ ...card, padding: '18px 22px', border: '2px solid #5A1A8A' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', marginBottom: 12 }}>
            <h3 style={{ fontFamily: 'Georgia,serif', fontSize: 15, color: '#0F2340', margin: 0 }}>📊 Relatórios do sócio</h3>
            <span style={{ fontSize: 12, color: '#6A7A9A' }}>Abrem em nova aba, prontos para imprimir ou salvar em PDF.</span>
          </div>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center', marginBottom: 14 }}>
            <span style={{ fontSize: 12, fontWeight: 700, color: '#6A7A9A' }}>Período</span>
            {/* O mesmo seletor dos relatórios contábeis e do portal. */}
            <SeletorPeriodo valor={relPeriodo} onChange={mudarRelPeriodo} compacto />
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(230px, 1fr))', gap: 10 }}>
            {[
              ['faturamento', 'Faturamento por mês', 'Emitido, recebido e em aberto, mês a mês'],
              ['recebimentos', 'Recebimentos', 'Por forma de pagamento e por cliente'],
              ['aberto', 'Contas a receber', 'Saldo em aberto por cliente e atraso (hoje)'],
              ['recorrente', 'Contratos e parcelamentos', 'Receita recorrente mensal e parcelas a receber (hoje)'],
              ['servicos', 'Faturamento por serviço', 'O que foi faturado, por item do catálogo'],
              ['estornos', 'Estornos e cancelamentos', 'Pagamentos estornados e faturas canceladas'],
            ].map(([id, titulo, desc]) => (
              <button key={id} onClick={() => abrirRelatorio(id)}
                style={{ background: '#fff', border: '1.5px solid #E2E8F4', borderRadius: 12, padding: '12px 14px', textAlign: 'left' as const, cursor: 'pointer' }}>
                <div style={{ fontSize: 14, fontWeight: 700, color: '#0F2340' }}>{titulo}</div>
                <div style={{ fontSize: 12, color: '#6A7A9A', marginTop: 3 }}>{desc}</div>
              </button>
            ))}
          </div>
        </section>
      )}

      <div style={{ display: 'flex', gap: 4, marginBottom: 16, borderBottom: '1px solid #E2E8F4' }}>
        {([
          ['docs', 'Orçamentos e faturas', false],
          ['contratos', 'Contratos recorrentes', false],
          ['parcelamentos', 'Parcelamentos', false],
          // `receber` é o que gerente e sócio têm por nível; assistente
          // autorizado a receber NÃO passa a poder autorizar os outros —
          // quem aprova é quem tem o nível, conferido de novo no servidor.
          ['autorizacao', '🔑 Autorização', true],
        ] as const).filter(([, , soAprovador]) =>
          !soAprovador || perms?.nivel === 'owner' || perms?.nivel === 'manager',
        ).map(([k, r]) => (
          <button key={k} onClick={() => setAba(k)}
            style={{ background: 'none', border: 'none', borderBottom: aba === k ? '3px solid #2D3278' : '3px solid transparent',
              padding: '10px 16px', fontSize: 14.5, fontWeight: 700, cursor: 'pointer',
              color: aba === k ? '#0F2340' : '#6A7A9A' }}>
            {r}
          </button>
        ))}
      </div>

      {aba === 'docs' && (<>
      {antigos?.erro && (
        <div style={{ ...card, background: '#FFF8E8', color: '#7A5A10', fontSize: 13.5 }}>⚠️ {antigos.erro}</div>
      )}
      {(antigos?.abertos?.length > 0 || antigos?.pagos?.length > 0 || antigos?.parcelados?.length > 0) && (
        <div style={{ ...card, border: '2px solid #0A6A8A' }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <div style={{ fontSize: 14, color: '#0F2340' }}>
              📦 <b>Orçamentos do módulo antigo</b> (a aba Quotes do cliente, que saiu):{' '}
              {antigos.abertos.length} aberto(s){antigos.pagos.length ? ` · ${antigos.pagos.length} pago(s) pelo link antigo` : ''}
              {antigos.parcelados.length ? ` · ${antigos.parcelados.length} parcelado(s)` : ''}
            </div>
            <div style={{ display: 'flex', gap: 8 }}>
              {antigos.abertos.length > 0 && (
                <button onClick={trazerAntigos} disabled={busy} style={btn('#0A6A8A', busy)}>Trazer os abertos para cá</button>
              )}
              <button onClick={() => setVerAntigos(v => !v)} style={acaoBtn('#6A7A9A')}>{verAntigos ? 'esconder' : 'ver a lista'}</button>
            </div>
          </div>
          {verAntigos && (
            <div style={{ marginTop: 12, fontSize: 13, color: '#3A4A5A', lineHeight: 1.6 }}>
              {antigos.abertos.map((q: any) => (
                <div key={q.id}>• {q.cliente} · declaração {q.ano || '—'} · {money(q.total)} · {q.status === 'sent' ? 'enviado' : 'rascunho'}</div>
              ))}
              {antigos.pagos.length > 0 && (
                <div style={{ marginTop: 10, padding: '10px 12px', background: '#FFF8E8', borderRadius: 8, color: '#7A5A10' }}>
                  <b>Pagos pelo link antigo — FORA do livro do caixa.</b> O recebimento entrou numa tabela à parte, sem
                  {' '}<code>invoice_payments</code>: não está nos relatórios nem na conciliação do repasse do Stripe.
                  Lançar é decisão do sócio (é receita da data do pagamento).
                  {antigos.pagos.map((q: any) => (
                    <div key={q.id}>
                      • {q.cliente} · {money(q.total)} · pago em {dataUS(String(q.pagoEm || '').slice(0, 10))}
                      {q.stripe ? ` · Stripe ${q.stripe}` : ''} · <a href={`/api/quotes/${q.id}/document`} target="_blank" rel="noreferrer">recibo</a>
                    </div>
                  ))}
                </div>
              )}
              {antigos.parcelados.length > 0 && (
                <div style={{ marginTop: 10, color: '#6A7A9A' }}>
                  Parcelados pelo plano antigo (não vêm para cá — o plano já cobra):
                  {antigos.parcelados.map((q: any) => <div key={q.id}>• {q.cliente} · {money(q.total)}</div>)}
                </div>
              )}
            </div>
          )}
        </div>
      )}
      <div style={{ ...card, display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
        <input value={busca} onChange={e => setBusca(e.target.value)} placeholder="Buscar número ou cliente"
          style={{ ...inp, flex: '1 1 220px' }} />
        <select value={filtroDoc} onChange={e => setFiltroDoc(e.target.value)} style={{ ...inp, cursor: 'pointer' }}>
          <option value="">Orçamentos e faturas</option>
          <option value="estimate">Só orçamentos</option>
          <option value="invoice">Só faturas</option>
        </select>
        <select value={fSituacao} onChange={e => setFSituacao(e.target.value as SituacaoFiltro)}
          style={{ ...inp, cursor: 'pointer' }}>
          {(['todas', 'aberto', 'paga', 'cancelada', 'rascunho'] as SituacaoFiltro[]).map(k => (
            <option key={k} value={k}>{ROTULO_DA_SITUACAO[k]}</option>
          ))}
        </select>
        {soAbertas && (
          <button onClick={() => setSoAbertas(false)}
            style={{ ...btn('#1A6B4A'), fontSize: 13 }}>
            Só em aberto ✕
          </button>
        )}
        <button onClick={() => setAbrirNovo(v => !v)} style={btn('#2D3278')}>
          {abrirNovo ? 'Fechar' : '➕ Novo documento'}
        </button>
      </div>

      {/* ── PERÍODO E EMISSOR ────────────────────────────────────────────
          A lista é do DIA e é de QUEM EMITIU. Mexer aqui para trás, ou tirar
          "só as minhas", é consulta AMPLA — e aí o servidor pede autorização
          de gerente ou sócio, com motivo. Só o sócio não passa por isso. */}
      <div style={{ ...card, display: 'flex', gap: 12, flexWrap: 'wrap', alignItems: 'flex-end' }}>
        <label style={{ display: 'flex', flexDirection: 'column' as const, gap: 4 }}>
          <span style={{ fontSize: 12, fontWeight: 700, color: '#6A7A9A' }}>DE</span>
          <input type="date" value={fDe} onChange={e => setFDe(e.target.value)} style={{ ...inp, width: 160 }} />
        </label>
        <label style={{ display: 'flex', flexDirection: 'column' as const, gap: 4 }}>
          <span style={{ fontSize: 12, fontWeight: 700, color: '#6A7A9A' }}>ATÉ</span>
          <input type="date" value={fAte} onChange={e => setFAte(e.target.value)} style={{ ...inp, width: 160 }} />
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 13.5,
                        color: '#4A5A70', cursor: 'pointer', paddingBottom: 9 }}>
          <input type="checkbox" checked={fSoMinhas} onChange={e => setFSoMinhas(e.target.checked)} />
          Só as que eu emiti
        </label>
        {dados?.escopo?.hoje && (
          <button onClick={() => { setFDe(dados.escopo.hoje); setFAte(dados.escopo.hoje); setFSoMinhas(true); setFSituacao('todas') }}
            style={{ padding: '9px 14px', borderRadius: 9, border: '1.5px solid #CFDAEA', background: '#fff',
                     color: '#4A5A70', fontSize: 13.5, fontWeight: 700, cursor: 'pointer' }}>
            Voltar para hoje
          </button>
        )}

        <div style={{ marginLeft: 'auto', fontSize: 12.5, color: '#6A7A9A', maxWidth: 330, textAlign: 'right' as const }}>
          {dados?.escopo?.semLimite
            ? 'Você é o sócio: consulta sem limite.'
            : autzConsulta
              ? '🔓 Consulta liberada — o período e o emissor estão abertos por alguns minutos.'
              : dados?.escopo?.verTodas
                ? 'Você tem autorização permanente para ver as faturas de todos.'
                : 'Histórico e faturas de outras pessoas pedem autorização de gerente ou sócio, com motivo.'}
        </div>
      </div>

      {abrirNovo && (
        <section style={card}>
          <h2 style={{ fontFamily: 'Georgia,serif', fontSize: 18, color: '#0F2340', margin: '0 0 12px', fontWeight: 400 }}>
            {editandoId ? 'Editar documento' : 'Novo documento'}
          </h2>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 12 }}>
            <select value={fCliente} onChange={e => setFCliente(e.target.value)} style={{ ...inp, flex: '2 1 240px', cursor: 'pointer' }}>
              <option value="">— cliente —</option>
              {(dados.clients || []).map((c: any) => <option key={c.id} value={c.id}>{c.nome}</option>)}
            </select>
            <button type="button" onClick={() => setNovoCli({ nome: '', email: '', tipo: 'individual', convidar: true })}
              title="Cadastrar um cliente novo aqui mesmo"
              style={{ ...inp, cursor: 'pointer', background: '#F0F4FF', border: '1.5px solid #2D3278',
                color: '#2D3278', fontWeight: 700, whiteSpace: 'nowrap' as const }}>
              + Novo cliente
            </button>
            <select value={fTipo} onChange={e => setFTipo(e.target.value)} style={{ ...inp, cursor: 'pointer' }}>
              <option value="invoice">Fatura</option>
              <option value="estimate">Orçamento</option>
            </select>
            <input type="date" value={fVenc} onChange={e => setFVenc(e.target.value)} style={inp} />
            <select value={fPlano} onChange={e => setFPlano(e.target.value)} style={{ ...inp, cursor: 'pointer' }}>
              <option value="full">À vista</option>
              <option value="installments">Parcelado</option>
              <option value="financed">Financiado</option>
              <option value="manual">Combinado</option>
            </select>
            <select value={fForma} onChange={e => setFForma(e.target.value)} style={{ ...inp, cursor: 'pointer' }}>
              <option value="">Forma prevista</option>
              {FORMAS.map(([k, r]) => <option key={k} value={k}>{r}</option>)}
            </select>
          </div>

          {fPlano === 'installments' && (
            <div style={{ background:'#F8FAFC', border:'1px solid #E2E8F4', borderRadius:12, padding:'14px 16px', marginBottom:12 }}>
              <div style={{ fontSize:12.5, fontWeight:800, color:'#2D3278', marginBottom:8 }}>
                PARCELAMENTO
              </div>
              <div style={{ display:'flex', gap:10, flexWrap:'wrap', alignItems:'center', marginBottom:10 }}>
                <label style={{ fontSize:13.5, color:'#4A5A70' }}>
                  Parcelas{' '}
                  <input type="number" min={2} max={36} value={fParcelas}
                    onChange={e => setFParcelas(e.target.value)} style={{ ...inp, width:90 }} />
                </label>
                <label style={{ fontSize:13.5, color:'#4A5A70' }}>
                  1º vencimento{' '}
                  <input type="date" value={fPrimeiroVenc}
                    onChange={e => setFPrimeiroVenc(e.target.value)} style={inp} />
                </label>
                <span style={{ fontSize:12.5, color:'#6A7A9A' }}>
                  mensais · exige cartão ou ACH
                </span>
              </div>
              {previaParcelas().length > 0 && (
                <div style={{ display:'flex', gap:8, flexWrap:'wrap' }}>
                  {previaParcelas().map(pp => (
                    <span key={pp.seq} style={{ fontSize:12.5, background:'#fff', border:'1px solid #E2E8F4',
                      borderRadius:8, padding:'5px 10px', fontVariantNumeric:'tabular-nums' as const }}>
                      {pp.seq}ª · {dataUS(pp.data)} · {money(pp.valor)}
                    </span>
                  ))}
                </div>
              )}
            </div>
          )}

          {itens.map((it, idx) => (
            <div key={idx} style={{ display: 'flex', gap: 8, marginBottom: 8, flexWrap: 'wrap' }}>
              <select value={it.serviceId || ''}
                onChange={e => {
                  const sv = (dados.services || []).find((x: any) => x.id === e.target.value)
                  setItens(a => a.map((x, i) => i === idx ? (sv
                    ? { ...x, serviceId: sv.id, description: sv.nome, unitPrice: sv.preco }
                    : { ...x, serviceId: undefined }) : x))
                }}
                style={{ ...inp, flex: '2 1 200px', cursor: 'pointer' }}>
                <option value="">— serviço do catálogo —</option>
                {/* Só o nome: o preço entra no campo Preço ao escolher
                    (decisão do sócio, lib/catalogo-precos.ts). */}
                {rotulosDoCatalogo(dados.services || []).map(sv => (
                  <option key={sv.id} value={sv.id}>{sv.rotulo}</option>
                ))}
              </select>
              <input value={it.description} placeholder="Descrição (ajuste se precisar)"
                onChange={e => setItens(a => a.map((x, i) => i === idx ? { ...x, description: e.target.value } : x))}
                style={{ ...inp, flex: '3 1 220px' }} />
              <input type="number" value={it.qty} min={1}
                onChange={e => setItens(a => a.map((x, i) => i === idx ? { ...x, qty: Number(e.target.value) } : x))}
                style={{ ...inp, width: 80 }} />
              <input type="number" value={it.unitPrice} step="0.01" placeholder="0.00"
                onChange={e => setItens(a => a.map((x, i) => i === idx ? { ...x, unitPrice: Number(e.target.value) } : x))}
                style={{ ...inp, width: 120 }} />
              {itens.length > 1 && (
                <button onClick={() => setItens(a => a.filter((_, i) => i !== idx))} style={acaoBtn('#B02020')}>remover</button>
              )}
            </div>
          ))}
          <button onClick={() => setItens(a => [...a, { description: '', qty: 1, unitPrice: 0 }])}
            style={{ ...acaoBtn('#2D3278'), marginBottom: 12 }}>➕ adicionar item</button>

          {/* Só orçamento de pessoa física: a declaração de empresa depende de
              avaliação, e a rota recusa. */}
          {fTipo === 'estimate' && !editandoId && fCliente && tipoDoCliente(fCliente) !== 'business' && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap', marginBottom: 12,
              padding: '10px 12px', background: '#F0F7FA', border: '1px solid #CFE3EC', borderRadius: 10 }}>
              <span style={{ fontSize: 13.5, color: '#0A6A8A', fontWeight: 700 }}>Declaração</span>
              <select value={anoDecl} onChange={e => setAnoDecl(e.target.value)} style={{ ...inp, cursor: 'pointer' }}>
                {Array.from({ length: 6 }, (_, k) => String(new Date().getFullYear() - 1 - k)).map(a => <option key={a}>{a}</option>)}
              </select>
              <button onClick={calcularDeclaracao} disabled={busy} style={acaoBtn('#0A6A8A')}>📊 Calcular pelos documentos</button>
              <span style={{ fontSize: 12, color: '#6A7A9A' }}>preenche os itens pela tabela de Preços; revise antes de salvar</span>
              {calculo && <div style={{ width: '100%', fontSize: 12.5, color: '#3A4A5A', lineHeight: 1.5 }}>{calculo}</div>}
            </div>
          )}

          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            {perms?.darDesconto && (
              <label style={{ fontSize: 13.5, color: '#4A5A70' }}>
                Desconto{' '}
                <input type="number" value={fDesconto} step="0.01"
                  onChange={e => setFDesconto(e.target.value)} style={{ ...inp, width: 110 }} />
              </label>
            )}
            {editandoId && perms?.senhaNaEdicao && (
              <>
                <input value={eMotivo} onChange={e => setEMotivo(e.target.value)}
                  placeholder="Motivo da alteração (obrigatório)"
                  style={{ ...inp, flex: '2 1 220px', borderColor: '#C06010' }} />
                <input type="password" value={ePass} onChange={e => setEPass(e.target.value)}
                  placeholder="Sua senha" style={{ ...inp, width: 160, borderColor: '#C06010' }} />
              </>
            )}
            <input value={fNotas} onChange={e => setFNotas(e.target.value)} placeholder="Observações"
              style={{ ...inp, flex: '1 1 220px' }} />
            <span style={{ fontSize: 16, fontWeight: 800, color: '#0F2340' }}>
              {money(itens.reduce((s, i) => s + (i.qty || 1) * (i.unitPrice || 0), 0) - (Number(fDesconto) || 0))}
            </span>
            {editandoId ? (
              <>
                <button onClick={salvarEdicao} disabled={busy} style={btn('#1A6B4A', busy)}>Salvar alterações</button>
                <button onClick={() => { setEditandoId(null); setAbrirNovo(false); setItens([{ description: '', qty: 1, unitPrice: 0 }]) }}
                  style={btn('#6A7A9A')}>Cancelar edição</button>
              </>
            ) : (<>
              <button onClick={() => criar(false)} disabled={busy} style={btn('#6A7A9A', busy)}>
                Salvar rascunho
              </button>
              {/* Quem não pode enviar vê só "Salvar rascunho" — e o rascunho
                  fica salvo para um gerente enviar depois. */}
              {perms?.enviar && (
                <button onClick={() => criar(true)} disabled={busy} style={btn('#1A6B4A', busy)}>
                  {fTipo === 'estimate' ? 'Criar e enviar orçamento' : 'Criar e enviar fatura'}
                </button>
              )}
            </>)}
          </div>
        </section>
      )}

      {/* O selo do e-mail sumiu porque a leitura falhou — dizer, em vez de
          deixar parecer que nenhuma fatura foi por e-mail. */}
      {dados.emailIndisponivel && (
        <div style={{ background: '#FFF7E6', border: '1px solid #F0D49A', borderRadius: 11,
          padding: '11px 14px', marginBottom: 14, fontSize: 13, color: '#7A5A10', lineHeight: 1.55 }}>
          ⚠️ Não foi possível ler se o e-mail das faturas saiu ({dados.emailIndisponivel}). A lista está
          certa; só o selo ✉️ ficou de fora.
        </div>
      )}

      {/* Lista curta não pode parecer defeito: quem vê só as próprias faturas
          do dia precisa saber que é assim de propósito. */}
      {dados.escopo?.apenasMinhas && (
        <div style={{ background: '#F0F4FF', border: '1px solid #C8D4F0', borderRadius: 11,
          padding: '11px 14px', marginBottom: 14, fontSize: 13, color: '#2D3278', lineHeight: 1.55 }}>
          👁️ Você está vendo <strong>apenas as faturas que você emitiu hoje</strong>.
          Amanhã esta lista recomeça. Precisa consultar uma fatura de outro dia
          ou de outra pessoa? Peça ao sócio ou ao gerente.
        </div>
      )}

      {loading ? <p style={{ fontSize: 15, color: '#6A7A9A' }}>Carregando…</p> : (
        <div style={{ ...card, overflowX: 'auto' as const }}>
          {lista.length === 0 ? (
            <p style={{ fontSize: 15, color: '#4A5A70', margin: 0 }}>Nenhum documento ainda.</p>
          ) : (
            <table style={{ width: '100%', borderCollapse: 'collapse' as const, minWidth: 860 }}>
              <thead><tr>
                {['Número', 'Cliente', 'Emissão', 'Vencimento', 'Total', 'Saldo', 'Situação', ''].map(h => (
                  <th key={h} style={{ textAlign: 'left', padding: '9px 10px', fontSize: 11, fontWeight: 800,
                    color: '#6A7A9A', textTransform: 'uppercase' as const, borderBottom: '1px solid #E2E8F4', whiteSpace: 'nowrap' as const }}>{h}</th>
                ))}
              </tr></thead>
              <tbody>
                {lista.map(inv => {
                  const st = STATUS[inv.status] || { rotulo: inv.status, cor: '#6A7A9A' }
                  return (
                    <tr key={inv.id} style={{ borderBottom: '1px solid #F0F4FA' }}>
                      <td style={{ padding: '10px', fontSize: 14, fontWeight: 700, color: '#0F2340', whiteSpace: 'nowrap' as const }}>
                        {inv.number}
                        <div style={{ fontSize: 11, color: '#6A7A9A', fontWeight: 500 }}>
                          {inv.doc_type === 'estimate' ? 'orçamento' : 'fatura'}
                        </div>
                      </td>
                      <td style={{ padding: '10px', fontSize: 14 }}>{inv.cliente}</td>
                      <td style={{ padding: '10px', fontSize: 13.5, whiteSpace: 'nowrap' as const }}>{dataUS(inv.issue_date)}</td>
                      <td style={{ padding: '10px', fontSize: 13.5, whiteSpace: 'nowrap' as const }}>{dataUS(inv.due_date)}</td>
                      <td style={{ padding: '10px', fontSize: 14, fontWeight: 700, whiteSpace: 'nowrap' as const }}>{money(inv.total)}</td>
                      <td style={{ padding: '10px', fontSize: 14, fontWeight: 700, whiteSpace: 'nowrap' as const,
                        color: inv.saldo > 0 ? '#B02020' : '#1A6B4A' }}>{money(inv.saldo)}</td>
                      <td style={{ padding: '10px' }}>
                        <span style={{ fontSize: 12.5, fontWeight: 800, padding: '4px 10px', borderRadius: 20,
                          color: st.cor, background: `${st.cor}14`, whiteSpace: 'nowrap' as const }}>{st.rotulo}</span>
                        {inv.convertidoEm && (
                          <div style={{ marginTop: 4, fontSize: 11.5, fontWeight: 700, color: '#0A6A8A', whiteSpace: 'nowrap' as const }}>
                            → virou {inv.convertidoEm}
                          </div>
                        )}
                        {/* Débito em conta a caminho: sem isto a fatura parecia
                            simplesmente não paga, e a equipe cobrava ou dava
                            baixa por fora em cima de dinheiro já enviado. */}
                        {inv.ach_desde && (
                          <div title={`Débito em conta iniciado em ${dataUS(inv.ach_desde)} — o banco leva alguns dias`}
                            style={{ marginTop: 4, fontSize: 11.5, fontWeight: 700, color: '#0A6A8A', whiteSpace: 'nowrap' as const }}>
                            🏦 {money(Number(inv.ach_valor || 0))} a caminho
                          </div>
                        )}
                        {/* O e-mail da fatura saiu? Os clientes diziam não ter
                            recebido, e ninguém tinha como conferir: o resultado
                            só aparecia na mensagem de quem clicou Enviar. O
                            motivo da falha fica no title (passar o mouse). */}
                        {inv.email && (
                          <div title={inv.email.titulo}
                            style={{ marginTop: 4, fontSize: 11.5, fontWeight: 700, whiteSpace: 'nowrap' as const,
                              color: inv.email.ok ? '#2A7A4A' : '#B02020', cursor: 'help' }}>
                            {inv.email.texto}
                          </div>
                        )}
                      </td>
                      <td style={{ padding: '10px', whiteSpace: 'nowrap' as const }}>
                        {/* A CHAVE E `enviar`, nao `cancelar`. A tela pedia
                            cancelar e a rota exige enviar: quem recebesse a
                            autorizacao de enviar continuava sem o botao, e a
                            fatura ficava rascunho para sempre -- sem chegar ao
                            portal do cliente e sem e-mail. */}
                        {inv.status === 'draft' && perms?.enviar && (
                          <button onClick={() => acao(inv, 'send')} disabled={busy} style={acaoBtn('#2D3278')}>Enviar</button>
                        )}
                        {/* Fatura em aberto que já saiu do rascunho — inclusive a de
                            mensalidade, que nasce enviada pelo Stripe e nunca teve
                            botão. Reenviar repete o documento; Lembrete cobra. */}
                        {/* ORÇAMENTO não se cobra nem recebe: quem paga é a fatura.
                            A tela oferecia Lembrete, QR e Receber num orçamento,
                            e o recebimento lançado nele não era de fatura nenhuma. */}
                        {inv.doc_type === 'estimate' && inv.status !== 'draft' && inv.status !== 'void' && !inv.convertidoEm && perms?.enviar && (
                          <button onClick={() => acao(inv, 'resend', `Reenviar o orçamento ${inv.number} para ${inv.cliente}?`)}
                            disabled={busy} style={acaoBtn('#2D3278')}>Reenviar</button>
                        )}
                        {inv.doc_type === 'estimate' && inv.status !== 'void' && !inv.convertidoEm && perms?.criar && (
                          <button onClick={() => acao(inv, 'converter',
                              `O cliente aprovou ${inv.number}?\n\nVira uma FATURA (rascunho) com os mesmos itens e o desconto, no vencimento do orçamento (ou hoje, se ele já passou). O orçamento fica no histórico, ligado a ela. A fatura é que se envia, parcela e recebe.`)}
                            disabled={busy} style={acaoBtn('#0A6A8A')}>Virar fatura</button>
                        )}
                        {inv.doc_type !== 'estimate' && inv.status !== 'draft' && inv.status !== 'void' && inv.saldo > 0 && perms?.enviar && (<>
                          <button onClick={() => acao(inv, 'resend',
                              `Reenviar ${inv.number} para ${inv.cliente}?\n\nMesmo aviso da emissão: "aqui está sua fatura, com o link de pagamento". Nada muda no valor nem na situação.`)}
                            disabled={busy} style={acaoBtn('#2D3278')}>Reenviar</button>
                          <button onClick={() => acao(inv, 'remind',
                              `Enviar lembrete de cobrança de ${inv.number} para ${inv.cliente}?\n\nTexto de cobrança — diz se a fatura está vencida e pede o pagamento.`)}
                            disabled={busy} style={acaoBtn(vencida(inv) ? '#B02020' : '#C06010')}>
                            {vencida(inv) ? 'Cobrar' : 'Lembrete'}
                          </button>
                          {/* Balcão: o cliente paga ali, com o próprio
                              telefone. Mesma chave das outras duas — pôr a
                              cobrança diante do cliente é ENVIAR. */}
                          <button onClick={() => abrirQrBalcao(inv)} disabled={busy}
                            style={acaoBtn('#5B3FB5')}>QR no balcão</button>
                        </>)}
                        {perms?.receber && inv.doc_type !== 'estimate' && inv.saldo > 0 && inv.status !== 'void' && inv.status !== 'draft' && (
                          <button onClick={() => abrirRecebimento(inv)} style={acaoBtn('#1A6B4A')}>Receber</button>
                        )}
                        {perms?.estornar && Number(inv.paid_total) > 0 && (
                          <button onClick={() => abrirRecebimento(inv)} style={acaoBtn('#C06010')}>
                            Pagamentos
                          </button>
                        )}

                        {perms?.editar && Number(inv.paid_total) === 0 && inv.status !== 'void' && !inv.convertidoEm && (
                          <button onClick={() => abrirEdicao(inv)} disabled={busy} style={acaoBtn('#5A1A8A')}>Editar</button>
                        )}
                        {perms?.duplicar && (
                          <button onClick={() => acao(inv, 'duplicate')} disabled={busy} style={acaoBtn('#6A7A9A')}>Duplicar</button>
                        )}
                        {perms?.cancelar && inv.status !== 'void' && (
                          <button onClick={() => acao(inv, 'cancel', `Cancelar ${inv.number}? Ela continua no histórico.`)}
                            disabled={busy} style={acaoBtn('#C06010')}>Cancelar</button>
                        )}
                        <button onClick={() => window.open(`/api/billing/print?id=${inv.id}`, '_blank')}
                          style={acaoBtn('#0F2340')}>🖨 Imprimir</button>
                        {perms?.apagar && Number(inv.paid_total) === 0 && (
                          <button onClick={() => apagar(inv)} disabled={busy} style={acaoBtn('#B02020')}>Apagar</button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          )}
        </div>
      )}

      </>)}

      {aba === 'contratos' && (
        <>
          {podeContrato && planosDados.aceiteIndisponivel && (
            <div style={{ background: '#FFF7E6', border: '1px solid #E0A860', borderRadius: 10, padding: '10px 13px', marginBottom: 12, fontSize: 12.5, color: '#5A3A00' }}>
              <b>Aceite por clique ainda indisponível.</b> {planosDados.aceiteIndisponivel} Enquanto isso, os contratos seguem pelo DocuSign.
            </div>
          )}
          {podeContrato && planosDados.linkIndisponivel && (
            <div style={{ background: '#FFF7E6', border: '1px solid #E0A860', borderRadius: 10, padding: '10px 13px', marginBottom: 12, fontSize: 12.5, color: '#5A3A00' }}>
              <b>O link do aceite por e-mail ainda não está disponível</b> (falta rodar sql/aceite-por-link-v1.sql).
              {' '}Até lá, &quot;Enviar p/ aceite&quot; leva o cliente ao portal, e quem não tem login aceita no balcão.
            </div>
          )}
          {podeContrato && (
            <section style={card}>
              <h2 style={{ fontFamily: 'Georgia,serif', fontSize: 18, color: '#0F2340', margin: '0 0 4px', fontWeight: 400 }}>
                Novo contrato
              </h2>
              <p style={{ fontSize: 13, color: '#6A7A9A', margin: '0 0 12px' }}>
                O acordo com o cliente: o quê, quanto, com que frequência, em que dia e <strong>como cobrar</strong>.
                {' '}<strong>Fatura</strong>: a rotina diária emite a fatura do período no dia, com vencimento em N dias,
                e o cliente paga pelo portal. <strong>Débito</strong>: o cliente aceita o contrato (pelo link que vai por
                e-mail, no portal ou no balcão) e cadastra o débito, e o Stripe cobra no dia. Nasce em rascunho: nada é cobrado até ativar
                (fatura — você, ou o aceite do cliente) ou o cliente cadastrar o débito. Intervalo e forma não mudam
                depois — mudar é encerrar e criar outro.
              </p>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                <select value={cCliente} onChange={e => setCCliente(e.target.value)} style={{ ...inp, flex: '2 1 220px', cursor: 'pointer' }}>
                  <option value="">— cliente —</option>
                  {(planosDados.clients || []).map((c: any) => <option key={c.id} value={c.id}>{c.nome}</option>)}
                </select>
                <select value={cForma} onChange={e => setCForma(e.target.value as any)}
                  style={{ ...inp, width: 230, cursor: 'pointer' }}>
                  <option value="">— como cobrar —</option>
                  <option value="fatura">Fatura do sistema (paga pelo portal)</option>
                  <option value="debito">Débito automático (Stripe)</option>
                </select>
                <select value={cKind} onChange={e => setCKind(e.target.value as any)}
                  style={{ ...inp, width: 190, cursor: 'pointer' }}>
                  <option value="monthly">Serviço recorrente</option>
                  <option value="bookkeeping">Bookkeeping (franquia)</option>
                </select>
              </div>
              <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center', marginTop: 10 }}>
                <select value={cKind === 'bookkeeping' ? 'monthly' : cIntervalo} disabled={cKind === 'bookkeeping'}
                  onChange={e => setCIntervalo(e.target.value as any)}
                  title={cKind === 'bookkeeping' ? 'Bookkeeping é mensal: a franquia de transações é por mês.' : ''}
                  style={{ ...inp, width: 230, cursor: 'pointer' }}>
                  <option value="weekly">semanal</option>
                  <option value="biweekly">quinzenal (a cada 2 semanas)</option>
                  <option value="monthly">mensal</option>
                  <option value="quarterly">trimestral</option>
                  <option value="annual">anual</option>
                </select>
                {/* No semanal e no quinzenal o dia do MÊS não existe: a régua é o
                    dia da semana do início (lib/contrato-recorrente.ts). Mostrar o
                    campo ali seria pedir um número que nada usa. */}
                {cKind !== 'bookkeeping' && ehIntervaloEmDias(cIntervalo) ? (
                  <span style={{ fontSize: 13.5, color: '#2D3278', fontWeight: 700 }}>
                    {quandoCobra({ billing_interval: cIntervalo, start_date: cInicio || dataDaFirma() })}
                  </span>
                ) : (
                  <label style={{ fontSize: 13.5, color: '#4A5A70' }}>
                    Dia{' '}
                    {/* Até 28 de propósito: 29, 30 e 31 não existem em todo mês. */}
                    <input type="number" min={1} max={28} value={cDia} onChange={e => setCDia(e.target.value)}
                      style={{ ...inp, width: 80 }} />
                  </label>
                )}
                <label style={{ fontSize: 13.5, color: '#4A5A70' }}>
                  Início{' '}
                  <input type="date" value={cInicio} onChange={e => setCInicio(e.target.value)}
                    style={{ ...inp, width: 170 }} />
                </label>
                {cKind === 'bookkeeping' && (
                  <>
                    <label style={{ fontSize: 13.5, color: '#4A5A70' }}>
                      Transações/mês{' '}
                      <input type="number" min={1} value={cTx} onChange={e => setCTx(e.target.value)}
                        style={{ ...inp, width: 100 }} />
                    </label>
                    <label style={{ fontSize: 13.5, color: '#4A5A70' }}>
                      Excedente ${' '}
                      <input type="number" min={0} step="0.01" value={cExcedente} onChange={e => setCExcedente(e.target.value)}
                        style={{ ...inp, width: 90 }} />
                    </label>
                  </>
                )}
              </div>
              <div style={{ fontSize: 11.5, color: '#9AAAB0', marginTop: 6 }}>
                A régua é ancorada no início: um trimestral que começa em 10/jan cobra jan · abr · jul · out;
                {' '}um semanal que começa numa sexta cobra toda sexta, e o quinzenal, sexta sim, sexta não.
              </div>

              {/* As linhas do acordo. O total é a soma menos o desconto — um
                  total digitado à parte discordaria das linhas no primeiro
                  item acrescentado. */}
              <div style={{ marginTop: 14, paddingTop: 14, borderTop: '1px solid #E2E8F4' }}>
                <ContratoItens itens={cItens} setItens={setCItens}
                  desconto={cDesconto} setDesconto={setCDesconto}
                  dueDays={cPrazo} setDueDays={setCPrazo}
                  servicos={planosDados.services || []}
                  comPrazo={cForma !== 'debito'}
                  porPeriodo={porPeriodo(cKind === 'bookkeeping' ? 'monthly' : cIntervalo)} />
              </div>

              <div style={{ marginTop: 14 }}>
                <button onClick={criarContrato} disabled={busy} style={btn('#1A6B4A', busy)}>Criar contrato (rascunho)</button>
              </div>
            </section>
          )}

          {fContratoCliente && (
            <div style={{ ...card, display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', padding: '10px 16px' }}>
              <span style={{ fontSize: 13.5, color: '#4A5A70' }}>
                Mostrando só os contratos de <strong>{(planosDados.clients || []).find((c: any) => c.id === fContratoCliente)?.nome || 'um cliente'}</strong>.
              </span>
              <button onClick={() => setFContratoCliente('')} style={acaoBtn('#2D3278')}>Ver todos</button>
            </div>
          )}

          <div style={{ ...card, overflowX: 'auto' as const }}>
            {(() => {
              const lista = fContratoCliente ? planos.filter((p: any) => p.client_id === fContratoCliente) : planos
              if (lista.length === 0) {
                return <p style={{ fontSize: 15, color: '#4A5A70', margin: 0 }}>
                  {fContratoCliente ? 'Este cliente não tem contrato.' : 'Nenhum contrato cadastrado.'}
                </p>
              }
              return (
              <table style={{ width: '100%', borderCollapse: 'collapse' as const, minWidth: 820 }}>
                <thead><tr>
                  {['Cliente', 'Serviço', 'Valor', 'Cobrança', 'Quando', 'Próxima', 'Situação', ''].map(h => (
                    <th key={h} style={{ textAlign: 'left', padding: '9px 10px', fontSize: 11, fontWeight: 800,
                      color: '#6A7A9A', textTransform: 'uppercase' as const, borderBottom: '1px solid #E2E8F4', whiteSpace: 'nowrap' as const }}>{h}</th>
                  ))}
                </tr></thead>
                <tbody>
                  {lista.map((pl: any) => {
                    const vivo = !['concluído', 'encerrado'].includes(pl.situacao)
                    return (
                    <tr key={pl.id} style={{ borderBottom: '1px solid #F0F4FA',
                      opacity: vivo ? 1 : 0.55, verticalAlign: 'top' as const }}>
                      <td style={{ padding: '10px', fontSize: 14, fontWeight: 700, color: '#0F2340' }}>
                        {pl.cliente}
                        {pl.migrated_from && pl.status === 'draft' && (
                          <div style={{ fontSize: 11, fontWeight: 600, color: '#C06010' }}>
                            trazido do cadastro antigo — confira e ative
                          </div>
                        )}
                      </td>
                      <td style={{ padding: '10px', fontSize: 14 }}>
                        {pl.description}
                        <div style={{ fontSize: 11.5, color: '#9AAAB0' }}>
                          {pl.kind === 'bookkeeping' ? `bookkeeping · ${pl.included_transactions ?? '—'} transações/mês` : ''}
                          {pl.kind === 'bookkeeping' && (pl.itens || []).length > 1 ? ' · ' : ''}
                          {(pl.itens || []).length > 1 ? `${pl.itens.length} itens` : ''}
                        </div>
                      </td>
                      <td style={{ padding: '10px', fontSize: 14, fontWeight: 700, whiteSpace: 'nowrap' as const }}>
                        {money(pl.monthly_amount)}<span style={{ fontWeight: 400, color: '#6A7A9A' }}>{porPeriodo(pl.billing_interval)}</span>
                        {Number(pl.discount) > 0 && (
                          <div style={{ fontSize: 11.5, fontWeight: 400, color: '#9AAAB0' }}>já com −{money(pl.discount)}</div>
                        )}
                        {pl.billing_interval !== 'monthly' && (
                          <div style={{ fontSize: 11.5, fontWeight: 400, color: '#9AAAB0' }}>≈ {money(pl.mensalEquivalente)}/mês</div>
                        )}
                      </td>
                      <td style={{ padding: '10px', fontSize: 13 }}>
                        {pl.collection_method === 'fatura'
                          ? <span style={{ color: '#2D3278', fontWeight: 700 }}>fatura</span>
                          : <span style={{ color: '#1A6B4A', fontWeight: 700 }}>débito</span>}
                        <div style={{ fontSize: 11.5, color: '#9AAAB0' }}>
                          {rotuloDoIntervalo(pl.billing_interval)}
                          {pl.collection_method === 'fatura' ? ` · vence em ${Number(pl.due_days) || 0} dia(s)` : ''}
                        </div>
                      </td>
                      <td style={{ padding: '10px', fontSize: 13.5 }}>{quandoCobra(pl)}</td>
                      <td style={{ padding: '10px', fontSize: 13.5, whiteSpace: 'nowrap' as const }}>
                        {pl.next_charge_date && vivo ? dataUS(pl.next_charge_date) : '—'}
                        {pl.vencimento && vivo && (
                          <div style={{ fontSize: 11, color: '#9AAAB0' }}>vence {dataUS(pl.vencimento)}</div>
                        )}
                        {/* A data passou com o contrato por fatura ATIVO: a rotina
                            diária teria andado a régua. Se não andou, nada foi
                            emitido — e isso o cliente não vê e ninguém é avisado. */}
                        {pl.atrasado && (
                          <div style={{ fontSize: 11, color: '#B02020', fontWeight: 700, marginTop: 2 }}>
                            ⚠ a data passou e nada foi emitido
                          </div>
                        )}
                      </td>
                      <td style={{ padding: '10px', fontSize: 13, fontWeight: 700, whiteSpace: 'nowrap' as const,
                        color: pl.situacao === 'ativo' ? '#1A6B4A' : !vivo ? '#B02020' : '#C06010' }}>
                        {pl.situacao}
                        {/* O aceite, pronto do servidor (estadoDoAceite). Contrato que já cobra
                            não pede aceite de novo: a edição vale da próxima cobrança, com senha
                            e motivo (decisão do sócio) — ali o aviso é só informação. */}
                        {pl.aceite && (() => {
                          const a = pl.aceite
                          const aberto = ['draft', 'awaiting_setup'].includes(pl.status)
                          const linha = (texto: string, cor: string) => (
                            <div style={{ fontSize: 11, fontWeight: 400, color: cor, marginTop: 2 }}>{texto}</div>)
                          if (a.valido) return linha(`✓ aceito em ${dataUS(a.em ? dataDaFirma(new Date(a.em)) : null)} ${a.origem === 'balcao' ? '(no balcão)' : a.origem === 'email' ? '(pelo link do e-mail)' : '(no portal)'}`, '#1A6B4A')
                          if (a.legado) return linha('✓ assinado no DocuSign', '#1A6B4A')
                          if (!aberto) return a.velho ? linha('aceite anterior à última edição', '#9AAAB0') : null
                          if (a.velho) return linha('⚠ o contrato mudou depois do aceite: aceitar de novo', '#B02020')
                          // O link aberto diz até quando vale; vencido, o cliente abre e
                          // lê "peça um novo" — então a lista avisa, e Reenviar resolve.
                          if (a.link?.vencido) return linha(`⚠ o link do aceite venceu em ${dataUS(dataDaFirma(new Date(a.link.expiraEm)))}: reenviar`, '#B02020')
                          if (a.pedidoEm) return linha(`enviado p/ aceite em ${dataUS(dataDaFirma(new Date(a.pedidoEm)))}`
                            + (a.link ? ` · link até ${dataUS(dataDaFirma(new Date(a.link.expiraEm)))}` : ''), '#C06010')
                          // Por onde o pedido iria: o link vai ao e-mail do cadastro; sem
                          // a migração do link, ao portal (que exige login).
                          if (planosDados.linkIndisponivel) return linha(pl.temPortal ? 'sem aceite' : 'sem aceite · sem login no portal', '#9AAAB0')
                          return linha(pl.temEmail ? 'sem aceite' : pl.temPortal ? 'sem aceite · sem e-mail no cadastro' : 'sem aceite · sem e-mail: só no balcão', '#9AAAB0')
                        })()}
                        {!vivo && pl.end_date && (
                          <div style={{ fontSize: 11, fontWeight: 400, color: '#9AAAB0' }}>em {dataUS(pl.end_date)}</div>
                        )}
                      </td>
                      <td style={{ padding: '10px' }}>
                        {/* Encerrado não oferece botão: reativar um acordo que as
                            duas partes desfizeram seria recriá-lo sem acordo. */}
                        {podeContrato && vivo && (
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' as const, maxWidth: 300 }}>
                            <button onClick={() => abrirEdicaoContrato(pl)} disabled={busy} style={acaoBtn('#2D3278')}>Editar</button>
                            {['draft', 'awaiting_setup'].includes(pl.status) && (
                              <>
                                <button onClick={() => window.open(`/api/signatures/contract?planId=${pl.id}&preview=1`, '_blank')}
                                  style={acaoBtn('#5A1A8A')}>Ver contrato</button>
                                {planosDados.aceiteIndisponivel ? (
                                  // Antes da migração do aceite: o fluxo antigo, pelo DocuSign.
                                  <button onClick={() => enviarContratoParaAssinar(pl)} disabled={busy} style={acaoBtn('#5A1A8A')}>
                                    Enviar p/ assinar
                                  </button>
                                ) : (
                                  <>
                                    {/* Já aceito (ou assinado no DocuSign) não se envia de novo: o
                                        link não teria nada para mostrar. Sem e-mail e sem login, a
                                        rota explica o caminho (cadastrar o e-mail ou o balcão). */}
                                    {!pl.aceite?.valido && !pl.aceite?.legado && (
                                      <button onClick={() => enviarParaAceite(pl)} disabled={busy} style={acaoBtn('#5A1A8A')}>
                                        {/* Débito aguardando o cadastro já aparece ao cliente: aqui é lembrete. */}
                                        {pl.aceite?.pedidoEm || pl.status === 'awaiting_setup' ? 'Reenviar p/ aceite' : 'Enviar p/ aceite'}
                                      </button>
                                    )}
                                    <button onClick={() => { setAceiteBalcao(pl); setMsg('') }} disabled={busy} style={acaoBtn('#5A1A8A')}>
                                      Aceite no balcão
                                    </button>
                                  </>
                                )}
                              </>
                            )}
                            {pl.status === 'draft' && pl.collection_method === 'fatura' && (
                              <button onClick={() => acaoNoContrato(pl, 'ativar')} disabled={busy} style={acaoBtn('#1A6B4A')}>Ativar</button>
                            )}
                            {['draft', 'awaiting_setup'].includes(pl.status) && pl.collection_method === 'debito' && (
                              <button onClick={() => acaoNoContrato(pl, 'link')} disabled={busy} style={acaoBtn('#F47B20')}>Link do débito</button>
                            )}
                            {['active', 'payment_failed'].includes(pl.status) && (
                              <button onClick={() => acaoNoContrato(pl, 'pausar')} disabled={busy} style={acaoBtn('#C06010')}>Pausar</button>
                            )}
                            {pl.status === 'paused' && (
                              <button onClick={() => acaoNoContrato(pl, 'retomar')} disabled={busy} style={acaoBtn('#1A6B4A')}>Retomar</button>
                            )}
                            <button onClick={() => { setEncerrando(pl); setEncMotivo(''); setEncSenha(''); setMsg('') }}
                              disabled={busy} style={acaoBtn('#B02020')}>Encerrar</button>
                          </div>
                        )}
                      </td>
                    </tr>
                    )
                  })}
                </tbody>
              </table>
              )
            })()}
          </div>
        </>
      )}

      {aba === 'parcelamentos' && (
        <>
          {perms?.receber && (
            <section style={card}>
              <h3 style={{ fontFamily: 'Georgia,serif', fontSize: 17, color: '#0F2340', margin: '0 0 4px', fontWeight: 400 }}>
                Parcelar uma fatura em aberto
              </h3>
              <p style={{ fontSize: 13.5, color: '#6A7A9A', margin: '0 0 14px' }}>
                O cliente autoriza o débito automático uma vez e o Stripe cobra as parcelas sozinho.
                Entrada zero é permitida — nesse caso nada é cobrado agora, só o mandato é colhido.
              </p>

              <div style={{ display: 'flex', flexWrap: 'wrap' as const, gap: 10, alignItems: 'flex-end' }}>
                <label style={{ display: 'flex', flexDirection: 'column' as const, gap: 4, flex: '2 1 260px' }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: '#6A7A9A' }}>FATURA</span>
                  <select value={pcFatura} onChange={e => setPcFatura(e.target.value)} style={{ ...inp, cursor: 'pointer' }}>
                    <option value="">— escolha a fatura —</option>
                    {(pcDados.invoices || []).map((f: any) => (
                      <option key={f.id} value={f.id}>{f.number} · {f.cliente} · saldo {money(f.saldo)}</option>
                    ))}
                  </select>
                </label>

                <label style={{ display: 'flex', flexDirection: 'column' as const, gap: 4 }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: '#6A7A9A' }}>ENTRADA $</span>
                  <input type="number" min={0} step="0.01" value={pcEntrada}
                    onChange={e => setPcEntrada(e.target.value)} style={{ ...inp, width: 120 }} />
                  {/* O valor é em dólar porque é assim que o cliente paga.
                      A porcentagem aparece na prévia, calculada. */}
                  <span style={{ fontSize: 11, color: '#9AAAB0' }}>
                    {pcPreview?.saldo ? `até ${money(tetoDaEntrada(pcPreview.saldo))}` : 'em dólar'}
                  </span>
                </label>

                <label style={{ display: 'flex', flexDirection: 'column' as const, gap: 4 }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: '#6A7A9A' }}>PARCELAS</span>
                  <input type="number" min={2} max={36} value={pcParcelas}
                    onChange={e => setPcParcelas(e.target.value)} style={{ ...inp, width: 100 }} />
                </label>

                <label style={{ display: 'flex', flexDirection: 'column' as const, gap: 4 }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: '#6A7A9A' }}>FREQUÊNCIA</span>
                  <select value={pcFreq} onChange={e => setPcFreq(e.target.value as any)} style={{ ...inp, cursor: 'pointer' }}>
                    <option value="monthly">Mensal</option>
                    <option value="biweekly">Quinzenal</option>
                    <option value="weekly">Semanal</option>
                  </select>
                </label>

                <label style={{ display: 'flex', flexDirection: 'column' as const, gap: 4 }}>
                  <span style={{ fontSize: 12, fontWeight: 700, color: '#6A7A9A' }}>1ª PARCELA</span>
                  <input type="date" value={pcPrimeira} onChange={e => setPcPrimeira(e.target.value)} style={inp} />
                </label>
              </div>

              {/* Entrada fora do limite: dizer aqui, antes de criar, com o
                  valor que resolve — não depois, num erro do servidor. */}
              {pcPreview?.erroEntrada && (
                <div style={{ marginTop: 14, padding: '11px 14px', background: '#FDF0F0',
                  border: '1px solid #F0C0C0', borderRadius: 10, fontSize: 13, color: '#B02020', lineHeight: 1.55 }}>
                  ⚠️ {pcPreview.erroEntrada}
                </div>
              )}

              {pcPreview && !pcPreview.erroEntrada && (
                <div style={{ marginTop: 14, padding: '12px 14px', background: '#F7F9FC', borderRadius: 10, border: '1px solid #E2E8F4' }}>
                  <div style={{ fontSize: 13.5, color: '#0F2340', fontWeight: 700, marginBottom: 8 }}>
                    Saldo {money(pcPreview.saldo)}
                    {pcPreview.entrada > 0
                      ? <> · entrada {money(pcPreview.entrada)} ({pcPreview.pct}%) · a parcelar {money(pcPreview.restante)}</>
                      : <> · sem entrada</>}
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap' as const, gap: 8 }}>
                    {pcPreview.linhas.map((l: any) => (
                      <span key={l.seq} style={{ fontSize: 13, color: '#4A5A70', background: '#fff',
                        border: '1px solid #E2E8F4', borderRadius: 8, padding: '5px 9px', whiteSpace: 'nowrap' as const }}>
                        <b>{l.seq}ª</b> {dataUS(l.data)} · {money(l.valor)}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div style={{ marginTop: 14 }}>
                <button onClick={criarParcelamento}
                  disabled={busy || !pcPreview || !!pcPreview.erroEntrada}
                  style={btn('#1A6B4A', busy || !pcPreview || !!pcPreview.erroEntrada)}>
                  Criar parcelamento e gerar link
                </button>
              </div>
            </section>
          )}

          <div style={{ ...card, overflowX: 'auto' as const }}>
            {/* A fatura de outro emissor não abre sem a autorização de consulta
                — a mesma regra da lista de faturas e da impressão. A tela diz
                como liberar, em vez de um número que não responde ao clique. */}
            {(pcDados.plans || []).some((pl: any) => pl.invoice_id && !pl.podeAbrirFatura) && (
              <p style={{ fontSize: 12.5, color: '#6A7A9A', margin: '0 0 10px', lineHeight: 1.5 }}>
                🔒 Fatura de outro emissor abre com a autorização de consulta (gerente ou sócio, com motivo):
                peça em <strong>Faturas</strong>, ao buscar outro período ou emissor. Liberada, vale 30 minutos — volte aqui e recarregue.
              </p>
            )}
            {(pcDados.plans || []).length === 0 ? (
              <p style={{ fontSize: 15, color: '#4A5A70', margin: 0 }}>Nenhum parcelamento ainda.</p>
            ) : (
              <table style={{ width: '100%', borderCollapse: 'collapse' as const, minWidth: 880 }}>
                <thead><tr>
                  {['Fatura', 'Cliente', 'Total', 'Falta pagar', 'Entrada', 'Parcelas', 'Pagas', 'Próxima', 'Situação', ''].map(h => (
                    <th key={h} style={{ textAlign: 'left', padding: '9px 10px', fontSize: 11, fontWeight: 800,
                      color: '#6A7A9A', textTransform: 'uppercase' as const, borderBottom: '1px solid #E2E8F4', whiteSpace: 'nowrap' as const }}>{h}</th>
                  ))}
                </tr></thead>
                <tbody>
                  {(pcDados.plans || []).map((pl: any) => (
                    <tr key={pl.id} style={{ borderBottom: '1px solid #F0F4FA',
                      opacity: ['cancelled', 'completed'].includes(pl.status) ? 0.55 : 1 }}>
                      <td style={{ padding: '10px', fontSize: 14, fontWeight: 700, color: '#0F2340', whiteSpace: 'nowrap' as const }}>
                        {/* Conferir ou imprimir a fatura parcelada: o link só nasce
                            quando o servidor diz que a impressão abre (podeAbrirFatura). */}
                        {pl.podeAbrirFatura ? (
                          <button onClick={() => window.open(`/api/billing/print?id=${pl.invoice_id}&volta=parcelamentos`, '_blank')}
                            title="Abrir a fatura para conferir ou imprimir"
                            style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer', fontSize: 14, fontWeight: 700,
                              color: '#2D3278', textDecoration: 'underline' }}>
                            {pl.numero} ↗
                          </button>
                        ) : (
                          <span title={pl.invoice_id ? 'Fatura de outro emissor: abre com a autorização de consulta' : undefined}>
                            {pl.numero}{pl.invoice_id ? ' 🔒' : ''}
                          </span>
                        )}
                      </td>
                      <td style={{ padding: '10px', fontSize: 14 }}>{pl.cliente}</td>
                      <td style={{ padding: '10px', fontSize: 14, fontWeight: 700, whiteSpace: 'nowrap' as const }}>{money(pl.total)}</td>
                      {/* O saldo da fatura (total menos o recebido), decidido no servidor. */}
                      <td style={{ padding: '10px', fontSize: 14, fontWeight: 700, whiteSpace: 'nowrap' as const,
                        color: pl.faltaPagar == null ? '#9AAAB0' : Number(pl.faltaPagar) > 0 ? '#B02020' : '#1A6B4A' }}>
                        {pl.faltaPagar == null ? '—' : money(pl.faltaPagar)}
                      </td>
                      <td style={{ padding: '10px', fontSize: 13.5, whiteSpace: 'nowrap' as const }}>
                        {Number(pl.entry_amount) > 0 ? `${money(pl.entry_amount)} (${pl.entry_pct}%)` : '—'}
                      </td>
                      <td style={{ padding: '10px', fontSize: 13.5, whiteSpace: 'nowrap' as const }}>
                        {pl.installments}x {money(pl.installment_amount)}
                        <span style={{ color: '#6A7A9A' }}> · {FREQ_PT[pl.frequency] || pl.frequency}</span>
                      </td>
                      <td style={{ padding: '10px', fontSize: 13.5 }}>{pl.paid_installments}/{pl.installments}</td>
                      <td style={{ padding: '10px', fontSize: 13.5, whiteSpace: 'nowrap' as const }}>{dataUS(pl.next_charge_date)}</td>
                      <td style={{ padding: '10px', fontSize: 13, fontWeight: 700, color: COR_STATUS[pl.status] || '#6A7A9A' }}>
                        {STATUS_PT[pl.status] || pl.status}
                      </td>
                      <td style={{ padding: '10px', whiteSpace: 'nowrap' as const }}>
                        {['awaiting_entry', 'awaiting_setup'].includes(pl.status) && pl.stripe_session_id && (
                          <span style={{ fontSize: 12.5, color: '#6A7A9A', marginRight: 10 }}>aguardando o cliente</span>
                        )}
                        {/* Receber a parcela paga por fora (Zelle, cheque, dinheiro) ou a
                            que o débito recusou: o mesmo quadro da lista de faturas. A
                            chave é a da rota (receber); o "pode" vem pronto do servidor. */}
                        {pl.podeReceber && pcDados.perms?.receber && (
                          <button onClick={() => receberDoParcelamento(pl)}
                            style={{ background: '#1A6B4A', border: 'none', color: '#fff', marginRight: 12, borderRadius: 7,
                              fontSize: 12.5, fontWeight: 700, cursor: 'pointer', padding: '5px 10px' }}>
                            Receber parcela
                          </button>
                        )}
                        {/* Aguardando o cliente e sem agendamento: pode ser que ele já
                            tenha pago e o agendamento tenha travado. Quem diz é o
                            Stripe — o servidor confere antes de fazer qualquer coisa. */}
                        {pl.podeAgendar && pcDados.perms?.receber && (
                          <button onClick={() => abrirAgendar(pl)}
                            style={{ background: 'none', border: 'none', color: '#1A6B4A', marginRight: 12,
                              fontSize: 12.5, fontWeight: 700, cursor: 'pointer', padding: 0 }}>
                            Conferir pagamento e agendar
                          </button>
                        )}
                        {!['cancelled', 'completed'].includes(pl.status) && pcDados.perms?.cancelar
                          // Sem fatura (módulo antigo de orçamentos): só a proposta
                          // que nunca começou se desfaz — o que já cobra segue até o
                          // fim, porque não há fatura para o saldo ficar em aberto.
                          && (!pl.semFatura || nuncaComecou(pl)) && (
                          <button onClick={() => { setPcCancelar(pl); setPcMotivo(''); setPcSenha(''); setMsg('') }}
                            style={{ background: 'none', border: 'none', color: '#B02020',
                              fontSize: 12.5, fontWeight: 700, cursor: 'pointer', padding: 0 }}>
                            {/* Plano que nunca começou: refazer o acordo é o que
                                a equipe quer, e o cancelamento devolve o
                                formulário preenchido. */}
                            {pl.semFatura ? 'Desistir da proposta' : nuncaComecou(pl) ? 'Refazer acordo' : 'Cancelar parcelamento'}
                          </button>
                        )}
                        {/* O travado (aguardando, com a entrada paga) não "segue" nada: para ele há o agendar. */}
                        {pl.semFatura && !nuncaComecou(pl) && !pl.podeAgendar && !['cancelled', 'completed'].includes(pl.status) && (
                          <span title="Parcelamento do módulo antigo de orçamentos, sem fatura: segue até o fim. Para interromper, painel do Stripe."
                            style={{ fontSize: 12, color: '#9AAAB0' }}>antigo, segue até o fim</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}

      {aba === 'autorizacao' && (
        <>
          <section style={card}>
            <h3 style={{ fontFamily: 'Georgia,serif', fontSize: 17, color: '#0F2340', margin: '0 0 4px', fontWeight: 400 }}>
              Autorizar um recebimento
            </h3>
            <p style={{ fontSize: 13.5, color: '#6A7A9A', margin: '0 0 16px', lineHeight: 1.6 }}>
              Dinheiro em espécie, cheque, wire e as outras formas fora de cartão e Zelle
              só entram com a sua autorização. Gere o número aqui e <strong>dite a quem
              está atendendo</strong> — ele vale {autz?.minutos || MINUTOS_DE_VIDA} minutos
              e <strong>uma cobrança só</strong>. Você nunca digita a sua senha no
              computador de outra pessoa.
            </p>

            {autz?.vivo && autzSeg > 0 ? (
              <div style={{ background: '#F0FBF4', border: '2px solid #1A6B4A', borderRadius: 14,
                padding: '22px 20px', textAlign: 'center' as const }}>
                <div style={{ fontSize: 11.5, fontWeight: 800, color: '#1A6B4A',
                  textTransform: 'uppercase' as const, letterSpacing: 1, marginBottom: 8 }}>
                  Dite este número
                </div>
                <div style={{ fontSize: 44, fontWeight: 800, letterSpacing: 6, color: '#0F2340',
                  fontFamily: 'monospace', lineHeight: 1.1 }}>
                  {formatarCodigo(autz.vivo.codigo)}
                </div>
                <div style={{ fontSize: 14, color: autzSeg < 60 ? '#B02020' : '#1A6B4A',
                  fontWeight: 700, marginTop: 10 }}>
                  vence em {relogio(autzSeg)}
                </div>
                <button onClick={gerarAutorizacao} disabled={busy}
                  style={{ ...btn('#6A7A9A', busy), marginTop: 14 }}>
                  Gerar outro (este deixa de valer)
                </button>
              </div>
            ) : (
              <div style={{ background: '#F8FAFC', border: '1px solid #E2E8F4', borderRadius: 14,
                padding: '26px 20px', textAlign: 'center' as const }}>
                <p style={{ fontSize: 13.5, color: '#6A7A9A', margin: '0 0 14px' }}>
                  {autz?.vivo ? 'O seu último código venceu.' : 'Nenhum código ativo.'}
                </p>
                <button onClick={gerarAutorizacao} disabled={busy} style={btn('#1A6B4A', busy)}>
                  {busy ? 'Gerando…' : 'Gerar código de autorização'}
                </button>
              </div>
            )}
          </section>

          <div style={{ ...card, overflowX: 'auto' as const }}>
            <div style={{ fontSize: 12, fontWeight: 800, color: '#6A7A9A', marginBottom: 10 }}>
              O QUE OS SEUS CÓDIGOS AUTORIZARAM
            </div>
            {(autz?.usados || []).length === 0 ? (
              <p style={{ fontSize: 14, color: '#4A5A70', margin: 0 }}>
                Nenhum código seu foi usado ainda.
              </p>
            ) : (
              <table style={{ width: '100%', borderCollapse: 'collapse' as const, minWidth: 520 }}>
                <thead><tr>
                  {['Código', 'Fatura', 'Valor', 'Forma', 'Usado em'].map(h => (
                    <th key={h} style={{ textAlign: 'left', padding: '9px 10px', fontSize: 11, fontWeight: 800,
                      color: '#6A7A9A', textTransform: 'uppercase' as const, borderBottom: '1px solid #E2E8F4' }}>{h}</th>
                  ))}
                </tr></thead>
                <tbody>
                  {(autz.usados || []).map((u: any) => (
                    <tr key={u.codigo} style={{ borderBottom: '1px solid #F0F4FA' }}>
                      <td style={{ padding: '10px', fontSize: 13.5, fontFamily: 'monospace', fontWeight: 700 }}>
                        {formatarCodigo(u.codigo)}
                      </td>
                      <td style={{ padding: '10px', fontSize: 14, fontWeight: 700, color: '#0F2340' }}>{u.fatura || '—'}</td>
                      <td style={{ padding: '10px', fontSize: 14, fontWeight: 700, whiteSpace: 'nowrap' as const }}>{money(u.valor || 0)}</td>
                      <td style={{ padding: '10px', fontSize: 13.5 }}>{(FORMAS.find(([v]) => v === u.forma)?.[1]) || u.forma || '—'}</td>
                      <td style={{ padding: '10px', fontSize: 13, color: '#6A7A9A', whiteSpace: 'nowrap' as const }}>
                        {u.usado_em ? new Date(u.usado_em).toLocaleString('en-US') : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}

      {/* Cancelar parcelamento: o acordo desandou e o cliente vai pagar de
          outro jeito. O que já foi pago FICA pago — isto para a cobrança
          futura, não desfaz recebimento (isso é estorno). */}
      {pcCancelar && (
        <div onClick={() => setPcCancelar(null)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(15,35,64,0.6)', display: 'flex',
            alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: 20 }}>
          <div onClick={e => e.stopPropagation()}
            style={{ background: '#fff', borderRadius: 16, width: '100%', maxWidth: 460, padding: '20px 22px' }}>
            <h3 style={{ fontFamily: 'Georgia,serif', fontSize: 18, color: '#0F2340', margin: '0 0 4px', fontWeight: 400 }}>
              {nuncaComecou(pcCancelar) ? 'Encerrar proposta de' : 'Cancelar parcelamento de'} {pcCancelar.numero}
            </h3>
            <p style={{ fontSize: 13, color: '#4A5A70', margin: '0 0 14px', lineHeight: 1.6 }}>
              {nuncaComecou(pcCancelar) ? (
                <>Pelo que está registrado, o cliente nunca cadastrou o débito: nada
                a parar no Stripe. O link que ele recebeu deixa de valer e a fatura
                segue em aberto — depois disso você pode criar o acordo novo.
                {Number(pcCancelar.entry_amount) > 0 && (
                  <> <strong>Antes, o sistema confere no Stripe</strong>: se a entrada
                  tiver sido paga, ela entra na fatura e o aviso ao cliente muda.</>
                )}</>
              ) : (
                <>O débito automático para de cobrar e as parcelas que faltam são
                canceladas. <strong>A fatura continua em aberto com o saldo</strong> —
                o que o cliente já pagou fica pago. Para devolver dinheiro ao
                cliente, o caminho é o estorno, não este.</>
              )}
            </p>
            <div style={{ background: '#F8FAFC', border: '1px solid #E2E8F4', borderRadius: 10,
              padding: '10px 12px', marginBottom: 14, fontSize: 13, color: '#4A5A70' }}>
              {pcCancelar.paid_installments}/{pcCancelar.installments} parcelas pagas ·
              plano de {money(pcCancelar.total)}
            </div>

            <label style={{ display: 'block', fontSize: 12, fontWeight: 800, color: '#6A7A9A', marginBottom: 3 }}>
              Motivo * (fica na trilha do plano)
            </label>
            <input value={pcMotivo} onChange={e => setPcMotivo(e.target.value)}
              placeholder="ex.: cliente vai quitar o saldo por Zelle"
              style={{ ...inp, width: '100%', marginBottom: 10, boxSizing: 'border-box' as const }} />

            <label style={{ display: 'block', fontSize: 12, fontWeight: 800, color: '#6A7A9A', marginBottom: 3 }}>
              Sua senha *
            </label>
            <input type="password" value={pcSenha} onChange={e => setPcSenha(e.target.value)}
              autoComplete="new-password"
              style={{ ...inp, width: '100%', marginBottom: 16, boxSizing: 'border-box' as const }} />

            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button onClick={() => setPcCancelar(null)} style={btn('#6A7A9A')}>Voltar</button>
              <button onClick={cancelarParcelamento}
                disabled={busy || pcMotivo.trim().length < 5 || !pcSenha}
                style={btn('#B02020', busy || pcMotivo.trim().length < 5 || !pcSenha)}>
                  {busy ? 'Cancelando…'
                  : nuncaComecou(pcCancelar) ? 'Encerrar proposta' : 'Cancelar parcelamento'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Agendar as parcelas que travaram. O servidor confere no Stripe se o
          cliente pagou a entrada (ou autorizou o débito); se pagou, lança a
          entrada na fatura com a data em que ela entrou, re-data o cronograma
          a partir da 1ª parcela escolhida e agenda. Se não pagou, diz isso. */}
      {pcAgendar && (
        <div onClick={() => !busy && setPcAgendar(null)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(15,35,64,0.6)', display: 'flex',
            alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: 20 }}>
          <div onClick={e => e.stopPropagation()}
            style={{ background: '#fff', borderRadius: 16, width: '100%', maxWidth: 480, padding: '20px 22px' }}>
            <h3 style={{ fontFamily: 'Georgia,serif', fontSize: 18, color: '#0F2340', margin: '0 0 4px', fontWeight: 400 }}>
              Conferir pagamento e agendar — {pcAgendar.numero}
            </h3>
            <p style={{ fontSize: 13, color: '#4A5A70', margin: '0 0 12px', lineHeight: 1.6 }}>
              {pcAgendar.cliente} · {pcAgendar.installments}× {money(pcAgendar.installment_amount)}
              {Number(pcAgendar.entry_amount) > 0 ? <> · entrada de {money(pcAgendar.entry_amount)}</> : null}
              <br />
              O sistema confere no Stripe o que o cliente fez. Se a entrada foi paga (ou o débito
              autorizado), ela entra na fatura com a data em que entrou, o cronograma passa a
              começar na data abaixo e o Stripe começa a cobrar. Se não foi, nada muda.
            </p>

            <label style={{ display: 'block', fontSize: 12, fontWeight: 800, color: '#6A7A9A', marginBottom: 3 }}>
              1ª parcela {pcAgendar.next_charge_date ? <>(combinada: {dataUS(pcAgendar.next_charge_date)})</> : null}
            </label>
            <input type="date" value={agPrimeira} min={pcDados.hoje || undefined}
              onChange={e => setAgPrimeira(e.target.value)}
              style={{ ...inp, width: '100%', marginBottom: 4, boxSizing: 'border-box' as const }} />
            <div style={{ fontSize: 11.5, color: '#9AAAB0', marginBottom: 10 }}>
              Hoje = a 1ª parcela é cobrada na hora; as outras seguem a frequência combinada a partir dela.
            </div>

            <label style={{ display: 'block', fontSize: 12, fontWeight: 800, color: '#6A7A9A', marginBottom: 3 }}>
              Motivo * (fica na trilha do plano)
            </label>
            <input value={agMotivo} onChange={e => setAgMotivo(e.target.value)}
              placeholder="ex.: entrada paga em 10/2026 e o agendamento não tinha sido criado"
              style={{ ...inp, width: '100%', marginBottom: 10, boxSizing: 'border-box' as const }} />

            <label style={{ display: 'block', fontSize: 12, fontWeight: 800, color: '#6A7A9A', marginBottom: 3 }}>
              Sua senha *
            </label>
            <input type="password" value={agSenha} onChange={e => setAgSenha(e.target.value)}
              autoComplete="new-password"
              style={{ ...inp, width: '100%', marginBottom: 12, boxSizing: 'border-box' as const }} />

            {agErro && (
              <div style={{ background: '#FDECEC', color: '#B02020', borderRadius: 10, padding: '10px 12px',
                fontSize: 13, fontWeight: 600, marginBottom: 12, lineHeight: 1.5 }}>⚠️ {agErro}</div>
            )}

            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button onClick={() => setPcAgendar(null)} disabled={busy} style={btn('#6A7A9A')}>Voltar</button>
              <button onClick={agendarParcelamento}
                disabled={busy || agMotivo.trim().length < 5 || !agSenha}
                style={btn('#1A6B4A', busy || agMotivo.trim().length < 5 || !agSenha)}>
                {busy ? 'Conferindo…' : 'Conferir e agendar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Cadastro rápido, sem sair da emissão. Só o essencial: o resto do
          cadastro se completa na ficha do cliente, e o convite já sai daqui. */}
      {novoCli && (
        <div onClick={() => setNovoCli(null)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(15,35,64,0.6)', display: 'flex',
            alignItems: 'center', justifyContent: 'center', zIndex: 1000, padding: 20 }}>
          <div onClick={e => e.stopPropagation()}
            style={{ background: '#fff', borderRadius: 16, width: '100%', maxWidth: 440, padding: '20px 22px' }}>
            <h3 style={{ fontFamily: 'Georgia,serif', fontSize: 18, color: '#0F2340', margin: '0 0 4px', fontWeight: 400 }}>
              Novo cliente
            </h3>
            <p style={{ fontSize: 13, color: '#6A7A9A', margin: '0 0 16px', lineHeight: 1.5 }}>
              O necessário para emitir a fatura. O cadastro completo fica na ficha do cliente.
            </p>

            <div style={{ display: 'flex', gap: 8, marginBottom: 12 }}>
              {[['individual', '👤 Pessoa física'], ['business', '🏢 Empresa']].map(([v, l]) => (
                <button key={v} type="button" onClick={() => setNovoCli({ ...novoCli, tipo: v })}
                  style={{ flex: 1, padding: '9px', borderRadius: 9, cursor: 'pointer', fontSize: 13.5, fontWeight: 700,
                    border: novoCli.tipo === v ? '2px solid #2D3278' : '1.5px solid #E2E8F4',
                    background: novoCli.tipo === v ? '#2D3278' : '#fff',
                    color: novoCli.tipo === v ? '#fff' : '#6A7A9A' }}>{l}</button>
              ))}
            </div>

            <input autoFocus value={novoCli.nome} onChange={e => setNovoCli({ ...novoCli, nome: e.target.value })}
              placeholder={novoCli.tipo === 'business' ? 'Nome da empresa' : 'Nome completo'}
              style={{ ...inp, width: '100%', boxSizing: 'border-box' as const, marginBottom: 10 }} />
            <input value={novoCli.email} onChange={e => setNovoCli({ ...novoCli, email: e.target.value })}
              placeholder="E-mail (para o acesso ao portal)" type="email"
              style={{ ...inp, width: '100%', boxSizing: 'border-box' as const, marginBottom: 10 }} />

            <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, fontSize: 13, color: '#4A5A70',
              marginBottom: 16, cursor: novoCli.email ? 'pointer' : 'not-allowed', opacity: novoCli.email ? 1 : 0.55 }}>
              <input type="checkbox" checked={novoCli.convidar && !!novoCli.email} disabled={!novoCli.email}
                onChange={e => setNovoCli({ ...novoCli, convidar: e.target.checked })} style={{ marginTop: 2 }} />
              <span>
                Enviar o convite de acesso ao portal agora
                <div style={{ fontSize: 11.5, color: '#9AAAB0' }}>
                  {novoCli.email
                    ? 'Ele recebe um e-mail para criar a senha. Vale por 7 dias.'
                    : 'Precisa de e-mail para enviar.'}
                </div>
              </span>
            </label>

            <div style={{ display: 'flex', gap: 10, justifyContent: 'flex-end' }}>
              <button type="button" onClick={() => setNovoCli(null)} disabled={busy}
                style={{ ...btn('#6A7A9A'), background: '#F0F4FA', color: '#4A5A70' }}>Cancelar</button>
              <button type="button" onClick={salvarNovoCliente} disabled={busy} style={btn('#2D3278', busy)}>
                {busy ? 'Salvando…' : 'Cadastrar e usar'}
              </button>
            </div>
          </div>
        </div>
      )}

      {receber && (
        <div onClick={() => setReceber(null)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(15,35,64,0.55)', zIndex: 300, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div onClick={e => e.stopPropagation()} style={{ background: '#fff', borderRadius: 16, padding: '22px 24px', maxWidth: 460, width: '100%' }}>
            <h3 style={{ fontFamily: 'Georgia,serif', fontSize: 18, color: '#0F2340', margin: '0 0 4px', fontWeight: 400 }}>
              {receber.saldo > 0 ? 'Receber' : 'Pagamentos de'} {receber.number}
            </h3>
            <p style={{ fontSize: 13.5, color: '#6A7A9A', margin: '0 0 14px' }}>
              {receber.cliente} · saldo {money(receber.saldo)}
            </p>

            {receber.saldo > 0 && (<>
            <label style={{ display: 'block', fontSize: 12, fontWeight: 800, color: '#6A7A9A', marginBottom: 3 }}>Valor recebido</label>
            <input type="number" step="0.01" value={rValor} onChange={e => setRValor(e.target.value)}
              style={{ ...inp, width: '100%', marginBottom: 10, boxSizing: 'border-box' as const }} />

            {/* O cartão guardado: cobrar com um clique, ou cadastrar com o cliente na mesa.
                Quem pode vem do servidor; a baixa vem do webhook, nunca desta tela. */}
            {perms?.receber && cartaoSalvo && (
              <CartaoSalvoNoReceber invoiceId={receber.id} saldo={receber.saldo} pedido={rValor} cartaoSalvo={cartaoSalvo}
                onFeito={m => { setMsg(m); setReceber(null); setTimeout(() => load(), 4000) }}
                onMsg={m => setMsg(m)} />
            )}

            <label style={{ display: 'block', fontSize: 12, fontWeight: 800, color: '#6A7A9A', marginBottom: 3 }}>Forma</label>
            <select value={rForma} onChange={e => setRForma(e.target.value)}
              style={{ ...inp, width: '100%', marginBottom: 10, cursor: 'pointer' }}>
              {FORMAS.map(([k, r]) => <option key={k} value={k}>{r}</option>)}
            </select>
            {cobranca?.automatica ? (
              <div style={{ background: '#FFF7E6', border: '1px solid #E0A860', borderRadius: 10, padding: '10px 13px', marginBottom: 10, fontSize: 12.5, color: '#5A3A00', lineHeight: 1.5 }}>
                <b>Cobrança automática pelo Stripe.</b>{' '}
                {cobranca.parcelado && cobranca.cronograma?.length ? (
                  // Parcelamento: clica-se na parcela que está sendo paga. Ela
                  // não é debitada no mês dela; o que passar abate do fim.
                  <>
                    Clique na parcela que está sendo paga. Ela não é debitada; o que passar dela abate da
                    última parcela para trás, e o que faltar fica nela — o Stripe debita só o que falta.
                    {cobranca.esperandoEntrada && (
                      <div style={{ marginTop: 8, padding: '8px 10px', background: '#FDECEC', border: '1px solid #E8B4B4', borderRadius: 8, color: '#7A1A1A', fontWeight: 700 }}>
                        A ENTRADA deste parcelamento ainda não foi paga, e ela não se recebe por aqui: o cliente a paga
                        pelo link do portal, e é esse pagamento que põe as parcelas a cobrar. O que você registrar aqui
                        vai para as parcelas.
                      </div>
                    )}
                    <div style={{ marginTop: 8, maxHeight: 190, overflowY: 'auto' as const, border: '1px solid #EAD3A8', borderRadius: 8, background: '#fff' }}>
                      {cobranca.cronograma.map(pc => {
                        const aberta = emAberto(pc)
                        const escolhida = aberta && rParcela === pc.seq
                        return (
                          <button key={pc.seq} type="button" disabled={!aberta}
                            onClick={() => { setRParcela(pc.seq); setRValor(String(pc.amount)) }}
                            style={{ display: 'flex', width: '100%', gap: 8, alignItems: 'center', padding: '7px 10px',
                              border: 'none', borderBottom: '1px solid #F3E6CC', textAlign: 'left' as const,
                              background: escolhida ? '#E8F5EE' : '#fff', cursor: aberta ? 'pointer' : 'default',
                              color: aberta ? '#3A2A00' : '#9AAAB0', fontSize: 12.5, fontWeight: escolhida ? 800 : 500 }}>
                            <span style={{ width: 16 }}>{escolhida ? '●' : aberta ? '○' : '✓'}</span>
                            <span style={{ flex: 1 }}>Parcela {pc.seq}{cobranca.parcelas ? `/${cobranca.parcelas.total}` : ''} · {dataUS(pc.due_date)}</span>
                            <span>{money(pc.amount)}</span>
                            <span style={{ width: 92, textAlign: 'right' as const, fontSize: 11.5 }}>
                              {pc.status === 'paid' ? 'paga' : pc.status === 'failed' ? 'débito falhou' : pc.stripe_invoice ? 'no Stripe' : 'em aberto'}
                            </span>
                          </button>
                        )
                      })}
                    </div>
                    {previaParcela && (
                      <div style={{ marginTop: 8, fontSize: 12.5, lineHeight: 1.5,
                        color: previaParcela.tipo === 'recusa' ? '#B02020' : '#1A4A30', fontWeight: previaParcela.tipo === 'recusa' ? 700 : 500 }}>
                        {previaParcela.tipo === 'quitacao' && <>Quita a fatura inteira: o débito automático é encerrado.</>}
                        {previaParcela.tipo === 'recusa' && <>⚠️ {previaParcela.motivo}</>}
                        {previaParcela.tipo === 'alocacao' && previaParcela.resumo.map(l => <div key={l}>• {l}</div>)}
                      </div>
                    )}
                  </>
                ) : cobranca.falhas.length > 0
                  ? <>Débito da parcela {cobranca.falhas[0].seq} falhou ({cobranca.falhas[0].motivo || 'recusado'}, {cobranca.falhas[0].tentativas} tentativa(s)). Receba por fora o valor exato da parcela ({money(cobranca.falhas[0].valor)}) ou o saldo inteiro — a fatura sai da linha de cobrança.</>
                  : <>Recebimento manual só do saldo inteiro: assim a fatura sai da linha de cobrança e o débito não acontece.</>}
                {cobranca.podeCobrarDeNovo && perms?.receber && (
                  <button onClick={cobrarDeNovo} disabled={busy}
                    style={{ display: 'block', marginTop: 8, background: '#fff', color: '#7A4A10', border: '1.5px solid #E0A860', borderRadius: 8, padding: '6px 12px', fontSize: 12.5, fontWeight: 700, cursor: 'pointer' }}>
                    🔁 Cobrar novamente pelo Stripe
                  </button>
                )}
              </div>
            ) : (
              <p style={{ fontSize: 12, color: '#6A7A9A', margin: '0 0 10px' }}>
                Pode receber em partes: o que faltar continua em aberto na fatura.
              </p>
            )}

            <label style={{ display: 'block', fontSize: 12, fontWeight: 800, color: '#6A7A9A', marginBottom: 3 }}>Referência (Conf#, nº do cheque)</label>
            <input value={rRef} onChange={e => setRRef(e.target.value)}
              style={{ ...inp, width: '100%', marginBottom: 14, boxSizing: 'border-box' as const }} />

            {exigeAprovacao(rForma) && (
              <div style={{ background: '#FFF8E8', border: '1.5px solid #F0D8A0', borderRadius: 11,
                padding: '13px 15px', marginBottom: 14 }}>
                <div style={{ fontSize: 12.5, fontWeight: 800, color: '#7A5A10', marginBottom: 4 }}>
                  🔐 {nomeDaForma(rForma)} pede aprovação
                </div>
                <p style={{ fontSize: 12, color: '#7A5A10', margin: '0 0 10px', lineHeight: 1.55 }}>
                  Um gerente ou sócio precisa autorizar este lançamento.
                  Cartão e Zelle você registra sozinho.
                </p>
                {!apPorSenha ? (
                  <>
                    <input value={apCodigo} onChange={e => setApCodigo(e.target.value.toUpperCase())}
                      placeholder="Código do gerente (ex.: ACDE-3467)" autoComplete="off"
                      maxLength={12} spellCheck={false}
                      style={{ ...inp, width: '100%', boxSizing: 'border-box' as const,
                        borderColor: '#E0C880', fontSize: 18, fontWeight: 800,
                        letterSpacing: 2, textAlign: 'center' as const, fontFamily: 'monospace' }} />
                    <p style={{ fontSize: 11.5, color: '#7A5A10', margin: '8px 0 0', lineHeight: 1.5 }}>
                      O gerente abre <strong>Financeiro → Autorização</strong> no computador dele e
                      dita o número. Vale {MINUTOS_DE_VIDA} minutos e <strong>uma cobrança</strong>.
                    </p>
                    <button type="button" onClick={() => setApPorSenha(true)}
                      style={{ background: 'none', border: 'none', color: '#7A5A10', fontSize: 11.5,
                        textDecoration: 'underline', cursor: 'pointer', padding: '8px 0 0' }}>
                      O gerente está aqui e prefere usar a senha
                    </button>
                  </>
                ) : (
                  <>
                    <input value={apEmail} onChange={e => setApEmail(e.target.value)}
                      placeholder="E-mail de quem autoriza" autoComplete="off"
                      style={{ ...inp, width: '100%', marginBottom: 8, boxSizing: 'border-box' as const,
                        borderColor: '#E0C880', fontSize: 13 }} />
                    <input type="password" value={apSenha} onChange={e => setApSenha(e.target.value)}
                      placeholder="Senha de quem autoriza" autoComplete="new-password"
                      style={{ ...inp, width: '100%', boxSizing: 'border-box' as const,
                        borderColor: '#E0C880', fontSize: 13 }} />
                    <button type="button" onClick={() => { setApPorSenha(false); setApSenha('') }}
                      style={{ background: 'none', border: 'none', color: '#7A5A10', fontSize: 11.5,
                        textDecoration: 'underline', cursor: 'pointer', padding: '8px 0 0' }}>
                      Voltar a usar o código
                    </button>
                  </>
                )}
              </div>
            )}
            </>)}

            {receber.saldo > 0 && rForma === 'card' && (
              <div style={{ background: '#F8FAFC', border: '1px solid #E2E8F4', borderRadius: 10,
                padding: '11px 13px', marginBottom: 12 }}>
                <div style={{ fontSize: 12.5, color: '#4A5A70', lineHeight: 1.5, marginBottom: 9 }}>
                  <b>Cartão:</b> pagamento à vista no crédito ou débito.<br />
                  <b>Klarna:</b> o cliente parcela com eles e <b>você recebe o valor cheio na hora</b> — a
                  inadimplência passa a ser risco da Klarna. Taxa maior (~6%).<br />
                  <b>ACH:</b> débito na conta bancária, taxa baixa, compensa em alguns dias.<br />
                  <b>Já cobrei:</b> quando o cartão passou na maquininha — informe o comprovante em Referência.<br />
                  <b>Valor:</b> cartão e ACH cobram o valor digitado acima
                  {parcialStripe && valorStripe != null
                    ? <> — <b>cobrança parcial</b>: os {money(Math.round((receber.saldo - valorStripe) * 100) / 100)} restantes seguem em aberto</>
                    : ''}. Klarna é sempre o saldo inteiro.
                </div>
                {previaStripe?.ok === false && (
                  <div style={{ color: '#B02020', fontSize: 12.5, fontWeight: 700, marginBottom: 9 }}>⚠️ {previaStripe.motivo}</div>
                )}
                <button onClick={() => cobrarCartao(receber, 'card')} disabled={busy || !previaStripe?.ok}
                  style={{ ...btn('#5A1A8A', busy || !previaStripe?.ok), width: '100%', marginBottom: 8 }}>
                  💳 Cobrar no cartão — {money(valorStripe ?? receber.saldo)}{parcialStripe ? ' (parcial)' : ''}
                </button>
                <button onClick={() => cobrarCartao(receber, 'klarna')} disabled={busy}
                  style={{ ...btn('#C06010', busy), width: '100%', marginBottom: 8 }}>
                  🧾 Parcelar com Klarna — {money(receber.saldo)}, você recebe integral
                </button>
                <button onClick={() => cobrarCartao(receber, 'us_bank_account')} disabled={busy || !previaStripe?.ok}
                  style={{ ...btn('#0A6A8A', busy || !previaStripe?.ok), width: '100%' }}>
                  🏦 Débito em conta (ACH) — {money(valorStripe ?? receber.saldo)}{parcialStripe ? ' (parcial)' : ''}
                </button>
              </div>
            )}

            {receber.saldo <= 0 && (
              <p style={{ fontSize: 13.5, color: '#1A6B4A', fontWeight: 700, margin: '0 0 12px' }}>
                Fatura quitada. Para reabri-la, estorne o pagamento abaixo.
              </p>
            )}

            {pagamentos.length > 0 && (
              <div style={{ borderTop: '1px solid #EEF1F6', paddingTop: 12, marginBottom: 12 }}>
                <div style={{ fontSize: 12, fontWeight: 800, color: '#6A7A9A', marginBottom: 8 }}>
                  JÁ RECEBIDO NESTA FATURA
                </div>
                {pagamentos.map(pg => (
                  <div key={pg.id} style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 0', fontSize: 13 }}>
                    <span style={{ fontWeight: 700 }}>{money(pg.amount)}</span>
                    <span style={{ color: '#6A7A9A' }}>{pg.method}{pg.reference ? ` · ${pg.reference}` : ''}</span>
                    {perms?.estornar && (
                      <button onClick={() => estornar(pg)} disabled={busy}
                        style={{ marginLeft: 'auto', background: 'none', border: 'none', color: '#B02020',
                          fontSize: 12.5, fontWeight: 700, cursor: 'pointer' }}>
                        Estornar
                      </button>
                    )}
                  </div>
                ))}
                {perms?.senhaNaEdicao && (
                  <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                    <input value={estMotivo} onChange={e => setEstMotivo(e.target.value)}
                      placeholder="Motivo do estorno" style={{ ...inp, flex: 1, fontSize: 13, borderColor: '#C06010' }} />
                    <input type="password" value={estPass} onChange={e => setEstPass(e.target.value)}
                      placeholder="Sua senha" style={{ ...inp, width: 130, fontSize: 13, borderColor: '#C06010' }} />
                  </div>
                )}
              </div>
            )}

            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
              <button onClick={() => setReceber(null)} style={btn('#6A7A9A')}>
                {receber.saldo > 0 ? 'Cancelar' : 'Fechar'}
              </button>
              {receber.saldo > 0 && (
                <button onClick={() => salvarRecebimento()} disabled={busy || faltaAprovacao || previaParcela?.tipo === 'recusa'}
                  style={btn('#1A6B4A', busy || faltaAprovacao || previaParcela?.tipo === 'recusa')}
                  title={faltaAprovacao ? 'Preencha o e-mail e a senha de quem autoriza'
                    : previaParcela?.tipo === 'recusa' ? previaParcela.motivo : ''}>
                  {rForma === 'card' ? 'Já cobrei — registrar'
                    : faltaAprovacao ? 'Aguardando aprovação' : 'Registrar'}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── Cobrança no balcão ──────────────────────────────────────────
          O cliente aponta o telefone, paga no Stripe e o webhook dá baixa.
          Nenhuma integração nova: é o mesmo Checkout do portal. */}
      {/* ── AUTORIZAR A CONSULTA ──────────────────────────────────────
          Não é erro: é o fluxo. O servidor recusou porque o pedido sai do
          próprio dia, e aqui se pede a autorização em vez de mostrar um
          aviso vermelho que ninguém sabe resolver. */}
      {pedirAutz && (
        <div onClick={() => !busy && setPedirAutz(false)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(15,35,64,0.6)', zIndex: 400,
                   display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div onClick={e => e.stopPropagation()}
            style={{ background: '#fff', borderRadius: 16, padding: '22px 24px', maxWidth: 460, width: '100%' }}>
            <div style={{ fontWeight: 800, color: '#0f2340', fontSize: 17 }}>Ver além do dia de hoje</div>
            <div style={{ fontSize: 13.5, color: '#4A5A70', margin: '8px 0 14px', lineHeight: 1.5 }}>
              A lista de faturamento é do dia e é de quem emitiu. Para consultar
              outro período ou faturas de outra pessoa, um <strong>gerente ou o
              sócio</strong> autoriza com a senha e um motivo. A liberação vale{' '}
              <strong>30 minutos</strong> e fica registrada.
            </div>
            <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 10 }}>
              <label style={{ display: 'flex', flexDirection: 'column' as const, gap: 4 }}>
                <span style={{ fontSize: 12, fontWeight: 700, color: '#6A7A9A' }}>POR QUE PRECISA VER</span>
                <input value={acMotivo} onChange={e => setAcMotivo(e.target.value)}
                  placeholder="cliente ligou perguntando da fatura de setembro" style={inp} />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column' as const, gap: 4 }}>
                <span style={{ fontSize: 12, fontWeight: 700, color: '#6A7A9A' }}>
                  E-MAIL DO GERENTE OU SÓCIO
                </span>
                <input value={acEmail} onChange={e => setAcEmail(e.target.value)}
                  placeholder="deixe em branco se a senha é a sua" autoComplete="off" style={inp} />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column' as const, gap: 4 }}>
                <span style={{ fontSize: 12, fontWeight: 700, color: '#6A7A9A' }}>SENHA</span>
                <input type="password" value={acSenha} onChange={e => setAcSenha(e.target.value)}
                  autoComplete="off" style={{ ...inp, maxWidth: 250 }} />
              </label>
            </div>
            <div style={{ display: 'flex', gap: 10, marginTop: 18, justifyContent: 'flex-end' }}>
              <button onClick={() => {
                  // Desistir volta para o que se pode ver sem pedir nada —
                  // em vez de deixar a tela num pedido recusado, sem lista.
                  setPedirAutz(false)
                  if (dados?.escopo?.hoje) { setFDe(dados.escopo.hoje); setFAte(dados.escopo.hoje) }
                  setFSoMinhas(true)
                }} disabled={busy}
                style={{ padding: '10px 16px', borderRadius: 9, border: '1.5px solid #CFDAEA',
                         background: '#fff', color: '#4A5A70', fontSize: 14, fontWeight: 700, cursor: 'pointer' }}>
                Voltar para hoje
              </button>
              <button onClick={liberarConsulta} disabled={busy} style={btn('#2D3278', busy)}>
                Liberar consulta
              </button>
            </div>
          </div>
        </div>
      )}

      {/* EDITAR o contrato: linhas, desconto e prazo, valendo da PRÓXIMA
          cobrança (decisão do sócio). Senha e motivo porque isto muda quanto
          o cliente paga — princípio 3. A trilha fica em plan_audit. */}
      {editando && (
        <div onClick={() => !busy && setEditando(null)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(15,35,64,0.6)', zIndex: 400,
                   display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16, overflowY: 'auto' }}>
          <div onClick={e => e.stopPropagation()}
            style={{ background: '#fff', borderRadius: 16, padding: '22px 24px', maxWidth: 560, width: '100%' }}>
            <div style={{ fontWeight: 800, color: '#0f2340', fontSize: 17 }}>Editar contrato</div>
            <div style={{ fontSize: 13.5, color: '#6A7A9A', margin: '2px 0 10px' }}>
              {editando.cliente} · {editando.collection_method === 'fatura' ? 'fatura' : 'débito'}
              {' · '}{rotuloDoIntervalo(editando.billing_interval)}
              {' · '}{quandoCobra(editando)}
            </div>
            {/* O que acontece depende de onde o contrato está: dizer ANTES de
                salvar é o que evita a surpresa depois. */}
            <div style={{ fontSize: 12.5, color: '#4A5A70', background: '#F8FAFF', border: '1px solid #E2E8F4',
                          borderRadius: 9, padding: '8px 12px', marginBottom: 12, lineHeight: 1.5 }}>
              {editando.collection_method === 'fatura'
                ? <>Vale a partir da próxima fatura{editando.next_charge_date ? <> ({dataUS(editando.next_charge_date)})</> : ''}. Faturas já emitidas não mudam.</>
                : editando.temAssinatura
                  ? <>O preço da assinatura no Stripe muda a partir da <strong>próxima cobrança</strong>, sem cobrança proporcional.</>
                  : editando.status === 'awaiting_setup'
                    ? <>O link de cadastro que o cliente tem <strong>deixa de valer</strong> (ele autorizaria o valor antigo) — gere outro depois.</>
                    : <>Ainda é rascunho: nada foi cobrado.</>}
              {' '}Intervalo, dia e forma de cobrar não mudam — isso é encerrar e criar outro.
            </div>

            <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 10 }}>
              {/* As linhas do acordo: acrescentar, trocar, apagar. O total é
                  a soma menos o desconto, calculado pela MESMA função que a
                  rota usa — e recalculado no banco na hora de gravar. */}
              <ContratoItens itens={edItens} setItens={setEdItens}
                desconto={edDesconto} setDesconto={setEdDesconto}
                dueDays={edPrazo} setDueDays={setEdPrazo}
                servicos={planosDados.services || []}
                comPrazo={editando.collection_method === 'fatura'}
                porPeriodo={porPeriodo(editando.billing_interval)}
                emissao={editando.next_charge_date ? String(editando.next_charge_date).slice(0, 10) : null} />

              <label style={{ display: 'flex', flexDirection: 'column' as const, gap: 4 }}>
                <span style={{ fontSize: 12, fontWeight: 700, color: '#6A7A9A' }}>O QUE ESTÁ MUDANDO E POR QUÊ</span>
                <input value={edMotivo} onChange={e => setEdMotivo(e.target.value)}
                  placeholder="cliente pediu Payroll junto, reajuste combinado em 09/2026" style={inp} />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column' as const, gap: 4 }}>
                <span style={{ fontSize: 12, fontWeight: 700, color: '#6A7A9A' }}>SUA SENHA</span>
                <input type="password" value={edSenha} onChange={e => setEdSenha(e.target.value)}
                  autoComplete="off" style={{ ...inp, maxWidth: 240 }} />
              </label>
            </div>

            <div style={{ display: 'flex', gap: 10, marginTop: 18, justifyContent: 'flex-end' }}>
              <button onClick={() => setEditando(null)} disabled={busy}
                style={{ padding: '10px 16px', borderRadius: 9, border: '1.5px solid #CFDAEA',
                         background: '#fff', color: '#4A5A70', fontSize: 14, fontWeight: 700, cursor: 'pointer' }}>
                Voltar
              </button>
              <button onClick={salvarEdicaoContrato} disabled={busy} style={btn('#1A6B4A', busy)}>
                Salvar alteração
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ENCERRAR preserva: grava a data do fim e desliga. Apagar seria perder
          o histórico de quanto este cliente pagou e por quê — princípio 2. */}
      {encerrando && (
        <div onClick={() => !busy && setEncerrando(null)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(15,35,64,0.6)', zIndex: 400,
                   display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div onClick={e => e.stopPropagation()}
            style={{ background: '#fff', borderRadius: 16, padding: '22px 24px', maxWidth: 440, width: '100%' }}>
            <div style={{ fontWeight: 800, color: '#B02020', fontSize: 17 }}>Encerrar contrato</div>
            <div style={{ fontSize: 13.5, color: '#4A5A70', margin: '8px 0 14px', lineHeight: 1.5 }}>
              <strong>{encerrando.cliente}</strong> — {encerrando.description} · {money(encerrando.monthly_amount)}{porPeriodo(encerrando.billing_interval)}
              <br />
              O contrato sai do ar com a data de hoje e <strong>não volta</strong>: para
              recomeçar com este cliente, crie um novo. O registro fica no histórico.
              {encerrando.collection_method === 'debito' && encerrando.temAssinatura && (
                <> A assinatura no Stripe é cancelada junto — se o Stripe recusar, nada é encerrado.</>
              )}
              {' '}Faturas já emitidas continuam valendo.
            </div>
            <div style={{ display: 'flex', flexDirection: 'column' as const, gap: 10 }}>
              <label style={{ display: 'flex', flexDirection: 'column' as const, gap: 4 }}>
                <span style={{ fontSize: 12, fontWeight: 700, color: '#6A7A9A' }}>POR QUE ESTÁ SENDO ENCERRADO</span>
                <input value={encMotivo} onChange={e => setEncMotivo(e.target.value)}
                  placeholder="cliente encerrou o bookkeeping em 09/2026" style={inp} />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column' as const, gap: 4 }}>
                <span style={{ fontSize: 12, fontWeight: 700, color: '#6A7A9A' }}>SUA SENHA</span>
                <input type="password" value={encSenha} onChange={e => setEncSenha(e.target.value)}
                  autoComplete="off" style={{ ...inp, maxWidth: 240 }} />
              </label>
            </div>
            <div style={{ display: 'flex', gap: 10, marginTop: 18, justifyContent: 'flex-end' }}>
              <button onClick={() => setEncerrando(null)} disabled={busy}
                style={{ padding: '10px 16px', borderRadius: 9, border: '1.5px solid #CFDAEA',
                         background: '#fff', color: '#4A5A70', fontSize: 14, fontWeight: 700, cursor: 'pointer' }}>
                Voltar
              </button>
              <button onClick={encerrarContrato} disabled={busy} style={btn('#B02020', busy)}>
                Encerrar contrato
              </button>
            </div>
          </div>
        </div>
      )}

      {qrBalcao && (
        <div onClick={() => setQrBalcao(null)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(15,35,64,0.6)', zIndex: 400,
                   display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div onClick={e => e.stopPropagation()}
            style={{ background: '#fff', borderRadius: 16, padding: '22px 24px', maxWidth: 420,
                     width: '100%', textAlign: 'center' }}>
            <div style={{ fontWeight: 800, color: '#0f2340', fontSize: 17 }}>
              {qrBalcao.numero} — {qrBalcao.cliente}
            </div>
            <div style={{ fontSize: 30, fontWeight: 800, color: '#1A6B4A', margin: '6px 0 2px' }}>
              {money(qrBalcao.saldo)}
            </div>

            {qrBalcao.pago ? (
              <div style={{ background: '#e8f5ee', border: '1.5px solid #1A6B4A', borderRadius: 12,
                            padding: '26px 18px', margin: '16px 0', color: '#14563b' }}>
                <div style={{ fontSize: 40 }}>✓</div>
                <div style={{ fontWeight: 800, fontSize: 16 }}>Pagamento recebido</div>
                <div style={{ fontSize: 12.5, marginTop: 4 }}>
                  A fatura já deu baixa sozinha. Nada a registrar à mão.
                </div>
              </div>
            ) : (<>
              <p style={{ fontSize: 13, color: '#6a7a9a', margin: '2px 0 12px' }}>
                Peça ao cliente para apontar a câmera do telefone. Cartão, Apple Pay,
                Google Pay ou débito em conta.
              </p>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={qrBalcao.qr} alt={`QR de pagamento da fatura ${qrBalcao.numero}`}
                style={{ width: 260, height: 260, display: 'block', margin: '0 auto' }} />
              <div style={{ fontSize: 12, color: '#6a7a9a', marginTop: 10 }}>
                Esperando o pagamento…
              </div>
              {/* Nem todo cliente consegue usar a câmera — é justamente o caso
                  comum aqui. O link vai por e-mail ou SMS pelos botões de
                  sempre; copiar serve para colar onde for preciso. */}
              <button onClick={() => { navigator.clipboard?.writeText(qrBalcao.url); setMsg('✓ Link copiado.') }}
                style={{ marginTop: 10, padding: '7px 13px', borderRadius: 9, fontSize: 12.5,
                         fontWeight: 700, border: '1.5px solid #cfdaea', background: '#fff',
                         color: '#2D3278', cursor: 'pointer' }}>
                Copiar o link
              </button>
            </>)}

            <button onClick={() => setQrBalcao(null)}
              style={{ marginTop: 14, padding: '10px 18px', borderRadius: 10, border: 'none',
                       fontSize: 14, fontWeight: 800, color: '#fff',
                       background: qrBalcao.pago ? '#1A6B4A' : '#6a7a9a', cursor: 'pointer' }}>
              {qrBalcao.pago ? 'Pronto' : 'Fechar'}
            </button>
          </div>
        </div>
      )}

      {aceiteBalcao && (
        <AceiteNoBalcao pl={aceiteBalcao} onFechar={() => setAceiteBalcao(null)}
          onFeito={(m, qr) => {
            const cliente = aceiteBalcao.cliente
            setAceiteBalcao(null); setMsg(`✓ ${m}`); loadPlanos()
            if (qr) setQrAceite({ ...qr, cliente })
          }} />
      )}

      {/* O QR que sai do aceite no balcão: o cliente cadastra o pagamento no
          PRÓPRIO telefone. Quem ativa o débito é o webhook do Stripe. */}
      {qrAceite && (
        <div onClick={() => { setQrAceite(null); loadPlanos() }}
          style={{ position: 'fixed', inset: 0, background: 'rgba(15,35,64,0.6)', zIndex: 400,
                   display: 'flex', alignItems: 'center', justifyContent: 'center', padding: 16 }}>
          <div onClick={e => e.stopPropagation()}
            style={{ background: '#fff', borderRadius: 16, padding: '22px 24px', maxWidth: 420,
                     width: '100%', textAlign: 'center' }}>
            <div style={{ fontWeight: 800, color: '#0f2340', fontSize: 17 }}>Cadastro no Stripe — {qrAceite.cliente}</div>
            <p style={{ fontSize: 13, color: '#6a7a9a', margin: '6px 0 12px' }}>
              O cliente aponta a câmera do telefone para o QR e cadastra o pagamento. O link vale 24 horas.
            </p>
            {/* QR em data URL: o otimizador de imagem do Next não tem o que fazer */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={qrAceite.qr} alt="QR do cadastro no Stripe" style={{ width: 240, height: 240 }} />
            <div style={{ display: 'flex', gap: 8, justifyContent: 'center', marginTop: 10 }}>
              <button onClick={() => { navigator.clipboard?.writeText(qrAceite.url); setMsg('✓ Link copiado.') }}
                style={{ background: '#fff', border: '1px solid #C9D3E3', borderRadius: 10, padding: '9px 14px', fontSize: 13.5, cursor: 'pointer' }}>
                Copiar o link
              </button>
              <button onClick={() => { setQrAceite(null); loadPlanos() }}
                style={{ padding: '9px 18px', borderRadius: 10, border: 'none', fontSize: 14, fontWeight: 800, color: '#fff', background: '#6a7a9a', cursor: 'pointer' }}>
                Fechar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
