'use client'
// BookkeepingTab — Fase 5.1
// Extrai transações dos extratos PDF (contas fechadas) e lista com resumo.
// Categorização automática (regras + IA) chega no módulo 5.2.

import { useState, useEffect, useRef, useCallback } from 'react'
import { posicionarLista, type PosicaoDaLista } from '@/lib/lista-flutuante'
import { historicoDoPayee, avisoDeVariacao, type HistoricoDoPayee } from '@/lib/payee-contas'
import { sugerirTexto } from '@/lib/regra-texto'
import ReconcileTab from '@/components/ReconcileTab'
import BensDoCliente from '@/components/BensDoCliente'
import DiarioDoCliente from '@/components/DiarioDoCliente'
import SeletorPeriodo from '@/components/SeletorPeriodo'
import { periodoDoPreset, periodoValido, anoDe, type Periodo } from '@/lib/periodo-relatorio'
import { dataDaFirma } from '@/lib/dia-da-firma'
import { avisoDaLista, contaNaLinha, type Grupo } from '@/lib/lista-de-lancamentos'
import { mensagemDaSincronizacao } from '@/lib/plaid-paginacao'
import { lerDaUrl, gravarNaUrl } from '@/lib/url-da-tela'
import { ehCartao } from '@/lib/tipo-de-conta'
import { avisoAntesDeJuntar } from '@/lib/juntar-contas'
import { contaPeloArquivo, contasComOMesmoFinal, gruposComOMesmoFinal, avisoDeMesmoFinal } from '@/lib/final-da-conta'

// "Conta nova" nos seletores de conta da importação (PDF, CSV e QuickBooks):
// um valor que não é id de conta nenhuma. O vazio é "ainda não escolhida" —
// criar conta é um ATO, nunca o padrão (era o padrão no CSV e no QuickBooks,
// e a cada importação nascia mais um cartão).
const NOVA_CONTA = '__nova__'

// As abas do livro. A aba vai para a URL (`vista`): é por ela que o Voltar de
// um relatório devolve à aba Relatórios em vez da inicial (lib/url-da-tela.ts).
// 'bens' e 'diario': o razão geral (lib/razao.ts) — lançamentos sem banco e a depreciação.
const VISTAS = ['banking', 'register', 'statements', 'payees', 'rules', 'reports', 'reconcile', 'bens', 'diario'] as const
type Vista = (typeof VISTAS)[number]
const ehVista = (v: unknown): v is Vista => typeof v === 'string' && (VISTAS as readonly string[]).includes(v)

/**
 * Pede e lê a resposta como TEXTO antes de JSON (o mesmo cuidado da
 * conciliação). O quadro "Criar regra" da transação fazia `.then(x => x.json())`:
 * quando a função estourava o tempo, a Vercel devolvia uma PÁGINA de erro, o
 * `json()` estourava e o clique não dava em nada — nem mensagem, nem quadro
 * fechado. E a regra já podia estar gravada.
 */
async function pedirJson(url: string, init?: RequestInit): Promise<any> {
  let r: Response, bruto: string
  try { r = await fetch(url, init); bruto = await r.text() }
  catch (e) { return { ok: false, error: `Sem resposta do servidor (${(e as Error).message}). Confira a conexão e tente de novo.` } }
  try { return JSON.parse(bruto) }
  catch {
    if (r.status === 504) return { ok: false, error: 'O servidor demorou demais para responder (HTTP 504). A regra pode ter sido gravada — confira em ⚙️ Regras antes de criar de novo.' }
    return { ok: false, error: `O servidor respondeu HTTP ${r.status} sem dados legíveis. Tente de novo em instantes.` }
  }
}

// Datas sempre no padrão dos EUA (MM/DD/YYYY) — o livro é americano
const fmtDate = (d: string | null | undefined) => {
  if (!d) return '—'
  const [y, m, day] = String(d).slice(0, 10).split('-')
  return (y && m && day) ? `${m}/${day}/${y}` : String(d)
}

// ── Célula de Payee com autocomplete do cadastro (Vendors/Customers) ──
function PayeeCell({ value, amount, registry, onSave }: {
  value: string
  amount: number
  registry: { name: string; type: string }[]
  onSave: (name: string, type: 'vendor' | 'customer') => void
}) {
  const [txt, setTxt]   = useState(value || '')
  const [open, setOpen] = useState(false)
  const [hi, setHi]     = useState(0)
  const [pos, setPos]   = useState<PosicaoDaLista | null>(null)
  const ref = useRef<HTMLInputElement>(null)

  useEffect(() => { setTxt(value || '') }, [value])

  const q = txt.trim().toLowerCase()
  const matches = registry
    .filter(p => !q || p.name.toLowerCase().includes(q))
    .sort((a, b) => a.name.localeCompare(b.name))
    .slice(0, 8)
  const exact = registry.some(p => p.name.toLowerCase() === q)
  const defaultType: 'vendor' | 'customer' = Number(amount) > 0 ? 'customer' : 'vendor'
  const showNew = q.length > 1 && !exact

  // A conta mora em lib/lista-flutuante.ts, pura e com teste: a lista era
  // SEMPRE posta abaixo do campo e, na última linha da tabela, nascia fora da
  // janela — e `fixed` não rola, então não havia como alcançá-la.
  const place = useCallback(() => {
    const r = ref.current?.getBoundingClientRect()
    if (r) setPos(posicionarLista(r, { largura: window.innerWidth, altura: window.innerHeight }))
  }, [])

  // `fixed` fica preso à JANELA, não ao campo: sem isto a lista continua
  // parada enquanto a tabela rola por baixo e se descola da linha. O
  // `capture` é o que pega a rolagem de um container interno, não só a da
  // página.
  useEffect(() => {
    if (!open) return
    const refazer = () => place()
    window.addEventListener('scroll', refazer, true)
    window.addEventListener('resize', refazer)
    return () => {
      window.removeEventListener('scroll', refazer, true)
      window.removeEventListener('resize', refazer)
    }
  }, [open, place])

  const choose = (name: string, type?: string) => {
    setTxt(name); setOpen(false)
    if (name !== (value || '')) onSave(name, (type as 'vendor' | 'customer') || defaultType)
  }

  const commitFree = () => {
    const v = txt.trim()
    if (v !== (value || '')) onSave(v, defaultType)
  }

  const total = matches.length + (showNew ? 1 : 0)

  return (
    <>
      <input ref={ref} value={txt} placeholder="—"
        onChange={e => { setTxt(e.target.value); place(); setOpen(true); setHi(0) }}
        onFocus={() => { place(); setOpen(true); setHi(0) }}
        onBlur={() => setTimeout(() => { setOpen(false); commitFree() }, 160)}
        onKeyDown={e => {
          if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { place(); setOpen(true); return }
          if (e.key === 'ArrowDown') { e.preventDefault(); setHi(h => Math.min(h + 1, total - 1)) }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setHi(h => Math.max(h - 1, 0)) }
          else if (e.key === 'Enter') {
            e.preventDefault()
            if (open && hi < matches.length) choose(matches[hi].name, matches[hi].type)
            else { setOpen(false); commitFree() }
            ;(e.target as HTMLInputElement).blur()
          } else if (e.key === 'Escape') { setOpen(false); setTxt(value || '') }
        }}
        style={{ width:120, padding:'4px 8px', border:'1.5px solid #e2e8f4', borderRadius:7,
          fontSize:11.5, fontWeight:600, color:'#2D3278', outline:'none' }} />

      {open && pos && total > 0 && (
        <div style={{ position:'fixed', top:pos.top, left:pos.left, width:pos.width, zIndex:200,
          background:'#fff', border:'1.5px solid #e2e8f4', borderRadius:10,
          boxShadow:'0 14px 40px rgba(15,35,64,0.18)',
          maxHeight:pos.maxHeight, overflowY:'auto' as const }}>
          {matches.map((p2, i) => (
            <div key={p2.name}
              onMouseDown={e => { e.preventDefault(); choose(p2.name, p2.type) }}
              onMouseEnter={() => setHi(i)}
              style={{ padding:'9px 12px', fontSize:13, fontWeight:600, cursor:'pointer',
                display:'flex', alignItems:'center', gap:8,
                background: hi === i ? '#f0f4ff' : 'transparent',
                color:'#0f2340', borderBottom:'1px solid #f4f7fb' }}>
              <span>{p2.type === 'customer' ? '💰' : '🏪'}</span>
              <span style={{ flex:1 }}>{p2.name}</span>
              <span style={{ fontSize:10.5, color:'#9aaab0' }}>{p2.type === 'customer' ? 'Customer' : 'Vendor'}</span>
            </div>
          ))}
          {showNew && (
            <div onMouseDown={e => { e.preventDefault(); choose(txt.trim()) }}
              onMouseEnter={() => setHi(matches.length)}
              style={{ padding:'9px 12px', fontSize:12.5, fontWeight:700, cursor:'pointer',
                background: hi === matches.length ? '#e8f5ee' : '#fafcff', color:'#1a6b4a' }}>
              ➕ Usar &quot;{txt.trim()}&quot; como novo {defaultType === 'customer' ? 'Customer' : 'Vendor'}
            </div>
          )}
        </div>
      )}
    </>
  )
}

interface Tx {
  id: string; tx_date: string; description: string; amount: number
  balance: number|null; category: string|null; status: string
  category_confidence: number|null; categorized_by: string|null; payee: string|null
  account_hint: string|null; statement_document_id: string|null; fiscal_year: number
  account_id?: string|null; transfer_match_id?: string|null; counterparty_account_id?: string|null
}
interface Doc { id: string; file_name: string; category: string; tax_year: number }

interface Props { clientId: string; clientName: string }

const STATUS_LABEL: Record<string,string> = {
  pending:'⏳ Em aberto', auto:'🤖 Auto', reviewed:'✅ Revisada', excluded:'🚫 Excluída',
}

export default function BookkeepingTab({ clientId, clientName }: Props) {
  const [txs, setTxs] = useState<Tx[]>([])
  // Contas que o payee escolhido já usou, por linha. É SUGESTÃO: nada é
  // gravado até alguém clicar. Some quando a linha ganha conta.
  const [sugestoes, setSugestoes] = useState<Record<string, {
    contas: { category: string; vezes: number; ultima: string | null }[]
    sugerida: string | null
    variado: boolean
    origem: 'tela' | 'historico' | 'regra'
    aviso: string | null
  }>>({})
  const [summary, setSummary] = useState<any>(null)
  // Os números da tela vêm do SERVIDOR, contados sobre tudo — não da lista
  // carregada, que é de UMA aba e tem teto (lib/lista-de-lancamentos.ts).
  const [contagens, setContagens] = useState<Record<Grupo, number> & { total: number } | null>(null)
  const [anosDoBanco, setAnosDoBanco] = useState<number[]>([])
  const [extratosImportados, setExtratosImportados] = useState<string[] | null>(null)
  const [listaInfo, setListaInfo] = useState<{ mostrando: number; total: number; maisAntiga: string | null } | null>(null)
  // Falha ao CARREGAR tem faixa própria: some no carregamento seguinte que dá
  // certo, e não se mistura com a mensagem da última ação.
  const [erroDeCarga, setErroDeCarga] = useState('')
  const [statements, setStatements] = useState<Doc[]>([])
  const [loading, setLoading] = useState(true)
  const [extracting, setExtracting] = useState<string|null>(null)
  // Importar PDF: a CONTA é escolhida aqui. O nome que a IA lia no PDF criava
  // outra conta quando não batia com o cadastrado (a 8301 em dobro) e decidia
  // o tipo por regex ("Discover ...2493" virava conta corrente).
  const [pdfAlvo, setPdfAlvo] = useState<{ id: string; nome: string } | null>(null)
  const [pdfConta, setPdfConta] = useState('')
  const [pdfNovaNome, setPdfNovaNome] = useState('')
  const [pdfNovaTipo, setPdfNovaTipo] = useState('checking')
  const [pdfDe, setPdfDe] = useState(''); const [pdfAte, setPdfAte] = useState('')
  const [pdfSugerida, setPdfSugerida] = useState<{ id: string; final: string } | null>(null)
  const [pdfOutraConta, setPdfOutraConta] = useState(false)
  const [msg, setMsg] = useState('')
  const [year, setYear] = useState<number | 'all'>(new Date().getFullYear())
  const [statusFilter, setStatusFilter] = useState<string>('all')
  const [accounts, setAccounts] = useState<any[]>([])
  const [plaidItems, setPlaidItems] = useState<any[]>([])
  const [plaidBusy, setPlaidBusy] = useState(false)
  const [accountFilter, setAccountFilter] = useState<string>('all')
  const [view, setView] = useState<Vista>('banking')
  const raiz = useRef<HTMLDivElement>(null)
  const [tab, setTab] = useState<'recognized'|'unrecognized'|'excluded'>('recognized')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [sortField, setSortField] = useState<'tx_date'|'description'|'amount'>('tx_date')
  const [sortDir, setSortDir] = useState<'asc'|'desc'>('desc')

  const toggleSort = (f: 'tx_date'|'description'|'amount') => {
    if (sortField === f) setSortDir(d => d === 'asc' ? 'desc' : 'asc')
    else { setSortField(f); setSortDir(f === 'description' ? 'asc' : 'desc') }
  }
  const [categorizing, setCategorizing] = useState(false)
  const [categories, setCategories] = useState<{name:string; kind:string}[]>([])
  const [newCatOpen, setNewCatOpen] = useState(false)
  const [newCatName, setNewCatName] = useState('')
  const [newCatKind, setNewCatKind] = useState('expense')
  const [newCatParent, setNewCatParent] = useState('')
  const [newCatIsSub, setNewCatIsSub] = useState(false)
  const [newCatRow, setNewCatRow] = useState<string | null>(null)   // id da transação com o form inline aberto
  // Lançamento manual (sócio/gerente, com senha)
  const [manualOpen, setManualOpen] = useState(false)
  const [manData, setManData] = useState(new Date().toISOString().slice(0, 10))
  const [manDesc, setManDesc] = useState(''); const [manValor, setManValor] = useState('')
  const [manSentido, setManSentido] = useState('out'); const [manConta, setManConta] = useState('')
  const [manBanco, setManBanco] = useState(''); const [manPayee, setManPayee] = useState('')
  const [manSenha, setManSenha] = useState(''); const [manBusy, setManBusy] = useState(false)
  // Edição de conta bancária (sócio/gerente, com senha e motivo)
  const [editAcc, setEditAcc] = useState<any | null>(null)
  const [eaName, setEaName] = useState(''); const [eaType, setEaType] = useState('checking')
  const [eaMoveTo, setEaMoveTo] = useState(''); const [eaPass, setEaPass] = useState('')
  const [eaReason, setEaReason] = useState(''); const [eaBusy, setEaBusy] = useState(false)
  const [eaErr, setEaErr] = useState('')

  // Painel de regras (estilo QuickBooks)
  const [rules, setRules] = useState<any[]>([])
  const [rName, setRName] = useState('')
  const [rDirection, setRDirection] = useState('out')
  const [rPattern, setRPattern] = useState('')
  const [rMatchType, setRMatchType] = useState('contains')
  const [rAmountOp, setRAmountOp] = useState('')
  const [rAmountVal, setRAmountVal] = useState('')
  const [rPayee, setRPayee] = useState('')
  const [rCategory, setRCategory] = useState('')
  const [rScope, setRScope] = useState('client')
  const [rAccount, setRAccount] = useState('')   // conta/fundo da regra ('' = todas)
  const [businessKind, setBusinessKind] = useState<'regular'|'nonprofit'>('regular')
  const [editRuleId, setEditRuleId] = useState<string|null>(null)
  const [ruleSearch, setRuleSearch] = useState('')
  const [payeeSearch, setPayeeSearch] = useState('')
  // Importação de CSV do banco (bancos fora do Plaid)
  const [csvFile, setCsvFile]     = useState<File | null>(null)
  const [csvPrev, setCsvPrev]     = useState<any>(null)
  const [csvAcc, setCsvAcc]       = useState('')
  const [csvNewAcc, setCsvNewAcc] = useState('')
  const [csvNewTipo, setCsvNewTipo] = useState('checking')
  const [csvBusy, setCsvBusy]     = useState(false)
  // A conta escolhida pelo final citado no nome do arquivo, e a confirmação de
  // que a conta nova com o mesmo final de uma existente é mesmo OUTRA conta.
  const [csvSugerida, setCsvSugerida] = useState<{ id: string; final: string } | null>(null)
  const [csvOutraConta, setCsvOutraConta] = useState(false)
  // Importação do histórico do QuickBooks (relatório exportado)
  const [qbFile, setQbFile]     = useState<File | null>(null)
  const [qbPrev, setQbPrev]     = useState<any>(null)
  const [qbBusy, setQbBusy]     = useState(false)
  const [qbContas, setQbContas] = useState<Record<string, { importar: boolean; accountId: string; tipo: string; inverter: boolean; outraConta: boolean; sugerida: string }>>({})
  const [qbMap, setQbMap]       = useState<Record<string, string>>({})
  const [qbFrom, setQbFrom]     = useState('')
  const [qbTo, setQbTo]         = useState('')
  // Conciliação de transferências entre contas
  const [matchTx, setMatchTx]   = useState<Tx | null>(null)
  const [matchAcc, setMatchAcc] = useState('')
  const [matchCand, setMatchCand] = useState<any[] | null>(null)
  const [matchBusy, setMatchBusy] = useState(false)
  const [csvFrom, setCsvFrom]     = useState('')
  const [csvTo, setCsvTo]         = useState('')
  const [reclassOn, setReclassOn] = useState(false)
  const [reclassPwd, setReclassPwd] = useState('')
  const [reclassReason, setReclassReason] = useState('')

  // Variações como LINHAS (estilo QuickBooks) — internamente viram texto separado por |
  const linesOf = (v: string) => v === '' ? [''] : v.split('|').map(x => x.replace(/^ +| +$/g, ''))
  const setLineIn = (v: string, i: number, val: string) => {
    const arr = linesOf(v); arr[i] = val; return arr.join('|')
  }
  const addLineTo = (v: string) => (v === '' ? '|' : v + '|')
  const removeLineFrom = (v: string, i: number) => {
    const arr = linesOf(v); arr.splice(i, 1); return arr.join('|')
  }
  const [rPayeeType, setRPayeeType] = useState('vendor')
  const [payeeRegistry, setPayeeRegistry] = useState<any[]>([])

  // Modal QuickBooks: aplicar só ao lançamento ou criar regra
  const [catDecision, setCatDecision] = useState<{ tx: Tx; category: string }|null>(null)
  // O quadro trava os botões enquanto grava: dois cliques criavam a regra e
  // o segundo voltava com "já existe uma regra com este texto".
  const [salvandoRegra, setSalvandoRegra] = useState(false)
  const [mPattern, setMPattern] = useState('')
  const [mPayee, setMPayee] = useState('')
  const [mPayeeType, setMPayeeType] = useState('vendor')
  const [mScope, setMScope] = useState('client')
  const [mErr, setMErr] = useState('')
  // Período dos relatórios: nasce em "ano passado" (o exercício que se
  // declara), pelo dia do ESCRITÓRIO — o mesmo seletor do portal e do
  // Financeiro (lib/periodo-relatorio.ts). O 1099 e a contagem do contrato
  // são por ano-calendário: usam o ano do FIM do período.
  const [periodo, setPeriodo] = useState<Periodo>(() => periodoDoPreset('ano_passado', dataDaFirma(new Date())))
  const periodoOk = periodoValido(periodo.de, periodo.ate)
  const anoDoPeriodo = anoDe(periodo.ate)
  const [ovData, setOvData] = useState<any>(null)
  const [ovBusy, setOvBusy] = useState(false)

  const csvPreviewFile = async (f: File) => {
    setCsvBusy(true); setMsg(''); setCsvPrev(null)
    const fd = new FormData()
    fd.append('file', f); fd.append('clientId', clientId); fd.append('preview', 'true')
    let r: any
    try {
      const resp = await fetch('/api/bookkeeping/import-csv', { method:'POST', body: fd })
      r = await resp.json()
    } catch (e) { r = { error: (e as Error).message } }
    setCsvBusy(false)
    if (!r?.ok) { setMsg(`Erro ao ler o CSV: ${r?.error || 'formato não reconhecido'}`); return }
    setCsvFile(f); setCsvPrev(r)
    // A conta que o NOME do arquivo cita pelo final, quando é uma só, vem
    // escolhida (com o aviso para conferir). Sem ela, "— escolher a conta —".
    const sugCsv = contaPeloArquivo(f.name, accounts)
    setCsvAcc(sugCsv ? sugCsv.conta.id : ''); setCsvSugerida(sugCsv ? { id: sugCsv.conta.id, final: sugCsv.final } : null)
    setCsvNewAcc(''); setCsvOutraConta(false)
    setCsvFrom(''); setCsvTo('')   // por padrão importa tudo; o recorte é decisão sua
  }

  // A prévia depende da CONTA: no cartão, o sinal vai para o do livro. Trocar a
  // conta, ou o tipo da conta nova, refaz a prévia — senão ela mostraria
  // "entradas/saídas" diferentes do que vai entrar.
  useEffect(() => {
    if (!csvFile) return
    let vivo = true
    const fd = new FormData()
    fd.append('file', csvFile); fd.append('clientId', clientId); fd.append('preview', 'true')
    if (csvAcc && csvAcc !== NOVA_CONTA) fd.append('accountId', csvAcc)
    else if (csvAcc === NOVA_CONTA) fd.append('accountType', csvNewTipo)
    fetch('/api/bookkeeping/import-csv', { method: 'POST', body: fd })
      .then(r => r.json())
      .catch(e => ({ error: (e as Error).message }))
      .then(r => {
        if (!vivo) return
        if (r?.ok) setCsvPrev(r)
        else setMsg(`Erro ao refazer a prévia para esta conta: ${r?.error || 'sem resposta'}`)
      })
    return () => { vivo = false }
  }, [csvFile, csvAcc, csvNewTipo, clientId])

  const qbPreviewFile = async (f: File) => {
    setQbBusy(true); setMsg(''); setQbPrev(null)
    const fd = new FormData()
    fd.append('file', f); fd.append('clientId', clientId); fd.append('preview', 'true')
    let r: any
    try {
      const resp = await fetch('/api/bookkeeping/import-quickbooks', { method:'POST', body: fd })
      r = await resp.json()
    } catch (e) { r = { error: (e as Error).message } }
    setQbBusy(false)
    if (!r?.ok) { setMsg(`Erro ao ler o relatório: ${r?.error || 'formato não reconhecido'}`); return }
    setQbFile(f); setQbPrev(r); setQbFrom(''); setQbTo('')
    // Cada conta do QuickBooks vem LIGADA à conta do sistema que é ela: a ativa
    // de mesmo nome, ou a única ativa com o mesmo final ("DISCOVER IT CARD
    // (2493)" → "Capital One Discover it ...2493"). Sem nenhuma, "— escolher a
    // conta —": criar é um ato. O padrão era CRIAR, e a cada importação nascia
    // mais um cartão. O nome diz se é cartão, para o tipo da conta nova.
    const ativas = (r.contasCliente || []).filter((a: any) => a.active !== false)
    const escolhas: Record<string, any> = {}
    for (const c of r.contas || []) {
      const cartao = /amex|visa|mastercard|master card|credit|cartao|cartão|card/i.test(c.nome)
      const mesmoNome = ativas.find((a: any) => a.name === c.nome)
      const iguais = contasComOMesmoFinal(c.nome, ativas)
      const sugerida = mesmoNome ? mesmoNome.id : iguais.length === 1 ? iguais[0].id : ''
      escolhas[c.nome] = { importar: true, accountId: sugerida, tipo: cartao ? 'credit' : 'checking', inverter: false, outraConta: false, sugerida }
    }
    setQbContas(escolhas); setQbMap({})
  }

  const qbImport = async () => {
    if (!qbFile || !qbPrev) return
    setQbBusy(true); setMsg('')
    const fd = new FormData()
    fd.append('file', qbFile); fd.append('clientId', clientId); fd.append('preview', 'false')
    if (qbFrom) fd.append('from', qbFrom)
    if (qbTo) fd.append('to', qbTo)
    fd.append('contas', JSON.stringify(Object.entries(qbContas).map(([nome, e]) => ({
      nome, importar: e.importar, accountId: e.accountId && e.accountId !== NOVA_CONTA ? e.accountId : null,
      tipo: e.tipo, inverter: e.inverter, outraConta: e.outraConta }))))
    fd.append('mapeamento', JSON.stringify(qbMap))
    let r: any
    try {
      const resp = await fetch('/api/bookkeeping/import-quickbooks', { method:'POST', body: fd })
      r = await resp.json()
    } catch (e) { r = { error: (e as Error).message } }
    setQbBusy(false)
    if (!r?.ok) { setMsg(`Erro na importação: ${r?.error}`); return }
    setMsg(`✓ QuickBooks importado: ${r.inseridas} lançamento(s) novo(s)`
      + (r.duplicadas > 0 ? ` · ${r.duplicadas} já existiam` : '')
      + (r.semCategoria > 0 ? ` · ${r.semCategoria} sem categoria (pendentes${r.classificadasPorRegra ? `, ${r.classificadasPorRegra} classificados por regra` : ''})` : ''))
    setQbPrev(null); setQbFile(null); load()   // load() tambem recarrega as contas
  }

  const csvImport = async () => {
    if (!csvFile) return
    setCsvBusy(true); setMsg('')
    const fd = new FormData()
    fd.append('file', csvFile); fd.append('clientId', clientId); fd.append('preview', 'false')
    if (csvAcc && csvAcc !== NOVA_CONTA) fd.append('accountId', csvAcc)
    else if (csvAcc === NOVA_CONTA && csvNewAcc.trim()) {
      fd.append('accountName', csvNewAcc.trim()); fd.append('accountType', csvNewTipo)
      if (csvOutraConta) fd.append('outraContaComMesmoFinal', 'true')
    }
    if (csvFrom) fd.append('from', csvFrom)
    if (csvTo) fd.append('to', csvTo)
    let r: any
    try {
      const resp = await fetch('/api/bookkeeping/import-csv', { method:'POST', body: fd })
      r = await resp.json()
    } catch (e) { r = { error: (e as Error).message } }
    setCsvBusy(false)
    if (!r?.ok) { setMsg(`Erro na importação: ${r?.error}`); return }
    setMsg(`✓ CSV importado: ${r.inseridas} lançamento(s) novo(s)`
      + (r.duplicadas ? ` · ${r.duplicadas} já existiam (não duplicou)` : '')
      + (r.duplicadas ? '' : '')
      + (r.foraDoPeriodo ? ` · ${r.foraDoPeriodo} fora do período escolhido (não importados)` : '')
      + (r.ruled ? ` · ${r.ruled} reconhecido(s) pelas suas regras` : '')
      + (r.sinais?.resumo ? ` · ${r.sinais.resumo}` : ''))
    setCsvPrev(null); setCsvFile(null); setCsvAcc(''); setCsvNewAcc(''); setCsvNewTipo('checking'); setCsvFrom(''); setCsvTo('')
    setCsvSugerida(null); setCsvOutraConta(false)
    load()
  }

  // Escolheu a outra conta no dropdown: procura o lançamento espelho e vincula.
  // Achou um só → concilia na hora. Vários → abre a escolha. Nenhum → avisa.
  const transferirPara = async (tx: Tx, accountId: string) => {
    setMsg('Procurando a outra ponta…')
    let r: any
    try {
      r = await fetch(`/api/bookkeeping/transfer-match?txId=${tx.id}&accountId=${accountId}`).then(x => x.json())
    } catch (e) { r = { error: (e as Error).message } }
    if (!r?.ok) { setMsg(`Erro: ${r?.error}`); return }

    const cands = r.candidatos || []
    if (cands.length === 1) {
      await ligarMatch(cands[0].id, tx)
      return
    }
    if (cands.length > 1) {
      setMatchTx(tx); setMatchAcc(accountId); setMatchCand(cands)
      setMsg('')
      return
    }
    // Sem espelho: classifica assim mesmo, com a conta que VOCÊ escolheu.
    let r2: any
    try {
      r2 = await fetch('/api/bookkeeping/transfer-match', {
        method:'POST', headers:{'content-type':'application/json'},
        body: JSON.stringify({ txId: tx.id, accountId }),
      }).then(x => x.json())
    } catch (e) { r2 = { error: (e as Error).message } }
    if (!r2?.ok) { setMsg(`Erro: ${r2?.error}`); return }
    setMsg(`✓ ${r2.message} Quando ela for importada, use 🔗 para conciliar as duas pontas.`)
    load()
  }

  const abrirMatch = (tx: Tx) => {
    setMatchTx(tx); setMatchAcc(''); setMatchCand(null)
  }

  const buscarMatch = async (accountId: string) => {
    if (!matchTx || !accountId) return
    setMatchAcc(accountId); setMatchBusy(true); setMatchCand(null)
    let r: any
    try {
      r = await fetch(`/api/bookkeeping/transfer-match?txId=${matchTx.id}&accountId=${accountId}`).then(x => x.json())
    } catch (e) { r = { error: (e as Error).message } }
    setMatchBusy(false)
    if (!r?.ok) { setMsg(`Erro: ${r?.error}`); return }
    setMatchCand(r.candidatos || [])
    // uma única correspondência: concilia direto
    if ((r.candidatos || []).length === 1) ligarMatch(r.candidatos[0].id)
  }

  const ligarMatch = async (matchId: string, txArg?: Tx) => {
    const alvo = txArg || matchTx
    if (!alvo) return
    setMatchBusy(true)
    const cat = alvo.category === 'Credit Card Payment' ? 'Credit Card Payment' : 'Transfer'
    let r: any
    try {
      r = await fetch('/api/bookkeeping/transfer-match', {
        method:'POST', headers:{'content-type':'application/json'},
        body: JSON.stringify({ txId: alvo.id, matchId, category: cat }),
      }).then(x => x.json())
    } catch (e) { r = { error: (e as Error).message } }
    setMatchBusy(false)
    if (!r?.ok) { setMsg(`Erro ao conciliar: ${r?.error}`); return }
    setMsg(`🔗 Transferência conciliada: as duas pontas foram marcadas como "${r.category}" e estão em 🔵 Reconhecidas.`)
    setMatchTx(null); setMatchCand(null); load()
  }

  const desfazerMatch = async (tx: Tx) => {
    if (!confirm('Desfazer a conciliação desta transferência? As duas pontas voltam a ficar livres.')) return
    const r = await fetch(`/api/bookkeeping/transfer-match?txId=${tx.id}`, { method:'DELETE' })
      .then(x => x.json()).catch(e => ({ error: String(e) }))
    if (!r?.ok) { setMsg(`Erro: ${r?.error}`); return }
    setMsg('Conciliação desfeita.')
    load()
  }

  const salvarConta = async () => {
    if (!editAcc) return
    setEaErr('')
    if (eaReason.trim().length < 5) { setEaErr('Descreva o motivo (mínimo 5 caracteres).'); return }
    if (!eaPass) { setEaErr('Confirme com a sua senha.'); return }
    // Juntar é a mesma função do banco que a rota chama: o texto daqui é o de
    // lib/juntar-contas.ts, o mesmo do aviso embaixo da escolha do destino.
    const destinoDaJuncao = accounts.find(a => a.id === eaMoveTo)?.name || 'a outra conta'
    if (eaMoveTo && !confirm(
      `Juntar "${editAcc.name}" em "${destinoDaJuncao}"?\n\n`
      + avisoAntesDeJuntar(editAcc.name, destinoDaJuncao, editAcc.forReview + editAcc.inRegister))) return

    setEaBusy(true)
    let r: any
    try {
      const resp = await fetch('/api/bookkeeping/accounts', {
        method: 'PATCH', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          accountId: editAcc.id,
          ...(eaMoveTo ? { moveToAccountId: eaMoveTo } : { name: eaName, type: eaType }),
          password: eaPass, reason: eaReason,
        }),
      })
      const bruto = await resp.text()
      try { r = JSON.parse(bruto) } catch { r = { error: `servidor respondeu ${resp.status}` } }
    } catch (e) { r = { error: (e as Error).message } }
    setEaBusy(false)
    if (!r?.ok) { setEaErr(r?.error || 'Não foi possível salvar.'); return }
    setMsg(`✓ ${r.message}`)
    setEditAcc(null); setEaPass(''); setEaReason(''); setEaMoveTo('')
    load()
  }

  const payeeAcao = async (body: any, aviso: string) => {
    setMsg('')
    const d = await fetch('/api/bookkeeping/payees', {
      method: 'PATCH', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ clientId, ...body }),
    }).then(r => r.json()).catch(e => ({ error: String(e) }))
    if (!d?.ok) { setMsg(`Erro: ${d?.error}`); return }
    setMsg(`✓ ${aviso}${d.message ? ` — ${d.message}` : ''}`)
    loadPayees(); load()
  }

  const payeeApagar = async (p2: any) => {
    const usos = p2.total || 0
    if (usos > 0) {
      if (!confirm(`"${p2.name}" está em ${usos} lançamento(s).\n\n`
        + 'Apagar do cadastro E remover o nome dos lançamentos em aberto?\n'
        + 'Os já aprovados mantêm o nome.')) return
    } else if (!confirm(`Apagar "${p2.name}" do cadastro?`)) return

    const url = `/api/bookkeeping/payees?clientId=${clientId}&name=${encodeURIComponent(p2.name)}`
      + (usos > 0 ? '&limpar=1' : '')
    const d = await fetch(url, { method: 'DELETE' }).then(r => r.json()).catch(e => ({ error: String(e) }))
    if (!d?.ok) { setMsg(`Erro: ${d?.error}`); return }
    setMsg(`✓ ${d.message}`)
    loadPayees(); load()
  }

  const lancarManual = async () => {
    if (!manBanco) { setMsg('Escolha a conta bancária.'); return }
    if (!manData || !manDesc.trim() || !Number(manValor) || !manConta) {
      setMsg('Preencha data, descrição, valor e conta contábil.'); return
    }
    if (!manSenha) { setMsg('Confirme com a sua senha.'); return }
    setManBusy(true); setMsg('')
    let d: any
    try {
      const resp = await fetch('/api/bookkeeping/manual-entry', {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          clientId, accountId: manBanco, date: manData, description: manDesc,
          amount: Number(manValor), direction: manSentido, category: manConta,
          payee: manPayee, password: manSenha,
        }),
      })
      const bruto = await resp.text()
      try { d = JSON.parse(bruto) } catch { d = { error: `servidor respondeu ${resp.status}` } }
    } catch (e) { d = { error: (e as Error).message } }
    setManBusy(false)
    if (!d?.ok) { setMsg(`Erro: ${d?.error}`); return }
    setMsg(`✓ ${d.message}${d.aviso ? ` — ${d.aviso}` : ''}`)
    setManDesc(''); setManValor(''); setManPayee(''); setManSenha(''); setManualOpen(false)
    load()
  }

  // A lista carregada é a da ABA (o grupo de status dela): o Registro tem a
  // sua, e as outras visões (extratos, payees, regras…) ficam com a da aba de
  // revisão, sem recarregar ao trocar para elas.
  const grupo: Grupo = view === 'register' ? 'register' : tab

  // Lê como texto antes de JSON: erro do servidor que não é JSON vira frase,
  // e erro nunca vira lista vazia — "nada nesta aba" seria uma afirmação falsa.
  const lerJson = async (url: string): Promise<any> => {
    try {
      const r = await fetch(url)
      const bruto = await r.text()
      try { return JSON.parse(bruto) } catch { return { error: `o servidor respondeu ${r.status} sem dados` } }
    } catch (e) { return { error: (e as Error).message } }
  }

  const load = async () => {
    setLoading(true)
    const params = new URLSearchParams({ clientId, grupo })
    if (year !== 'all') params.set('year', String(year))
    if (accountFilter !== 'all') params.set('accountId', accountFilter)

    const [t, st] = await Promise.all([
      lerJson(`/api/bookkeeping/transactions?${params}`),
      // rota dedicada: lê os extratos direto da tabela de documentos
      lerJson(`/api/bookkeeping/statements?clientId=${clientId}`),
    ])
    const erros: string[] = []
    if (t?.error || !Array.isArray(t?.transactions)) {
      erros.push(`as transações: ${t?.error || 'resposta sem a lista'}`)
    } else {
      setTxs(t.transactions)
      setSummary(t.summary || null)
      setAccounts(t.accounts || [])
      setContagens(t.contagens || null)
      setAnosDoBanco(Array.isArray(t.anos) ? t.anos : [])
      setExtratosImportados(Array.isArray(t.extratosImportados) ? t.extratosImportados : null)
      setListaInfo(t.lista || null)
    }
    setSelected(new Set())
    if (st?.error || !Array.isArray(st?.statements)) erros.push(`os extratos: ${st?.error || 'resposta sem a lista'}`)
    else setStatements(st.statements)
    setErroDeCarga(erros.length ? `Não foi possível carregar ${erros.join(' · ')}` : '')
    setLoading(false)
  }
  useEffect(() => { load() }, [clientId, year, accountFilter, grupo])
  useEffect(() => {
    fetch(`/api/plaid/items?clientId=${clientId}`).then(r => r.json())
      .then(d => setPlaidItems(d.items || [])).catch(() => null)
    loadPayees()   // cadastro de Vendors/Customers alimenta o autocomplete da coluna Payee
  }, [clientId])

  const syncPlaid = async () => {
    setPlaidBusy(true); setMsg('')
    try {
      const resp = await fetch('/api/plaid/sync', {
        method:'POST', headers:{'content-type':'application/json'},
        body: JSON.stringify({ clientId }),
      })
      // Resposta pode não ser JSON (tempo esgotado / erro do servidor):
      // ler como texto primeiro evita o erro genérico do navegador.
      const bruto = await resp.text()
      let r: any = null
      try { r = JSON.parse(bruto) } catch { /* veio HTML */ }

      if (!r) {
        setMsg(resp.status === 504 || resp.status === 502
          ? 'O banco demorou demais para responder. As transações podem chegar em partes — aguarde 1 minuto e sincronize de novo.'
          : `O servidor respondeu ${resp.status} sem dados. Tente novamente; se repetir, avise a equipe técnica.`)
        setPlaidBusy(false); load(); return
      }

      // A mesma frase do Caixa da firma: diz o que entrou, o que falta baixar
      // e o que o banco recusou (lib/plaid-paginacao.ts).
      setMsg(mensagemDaSincronizacao(r))
      if (r.ok) load()
    } catch (e) { setMsg(`Erro de rede: ${(e as Error).message}`) }
    setPlaidBusy(false)
  }

  useEffect(() => {
    fetch('/api/bookkeeping/categories').then(r => r.json())
      .then(d => setCategories(d.categories || []))
      .catch(() => null)
  }, [])

  const GROUP_LABEL: Record<string,string> = {
    income:'💰 Income', cogs:'📦 Cost of Goods', expense:'💸 Expenses',
    other_income:'➕ Other Income', other_expense:'➖ Other Expenses',
    liability:'🏦 Liability', asset:'🏗️ Assets', non_pnl:'👤 Sócio / Fora do P&L',
  }
  const GROUP_ORDER = ['income','cogs','expense','other_income','other_expense','liability','asset','non_pnl']

  const createCategory = async () => {
    if (newCatName.trim().length < 2) { setMsg('Nome da categoria muito curto.'); return }
    if (newCatIsSub && !newCatParent) { setMsg('Escolha a conta mãe da sub-account.'); return }
    const r = await fetch('/api/bookkeeping/categories', {
      method:'POST', headers:{'content-type':'application/json'},
      body: JSON.stringify({ name: newCatName.trim(), kind: newCatKind, parent: newCatParent || undefined }),
    })
    const d = await r.json()
    if (d.ok) {
      const fullName = newCatParent ? `${newCatParent}: ${newCatName.trim()}` : newCatName.trim()
      setCategories(c => [...c, { name: fullName, kind: newCatKind }])
      // Criada a partir de uma linha: já aplica nela e fecha ali mesmo,
      // sem tirar você do lugar onde estava na lista.
      const linha = newCatRow ? txs.find(t => t.id === newCatRow) : null
      setMsg(linha
        ? `✓ Categoria "${fullName}" criada e aplicada a este lançamento.`
        : `✓ Categoria "${fullName}" criada.`)
      setNewCatOpen(false); setNewCatName(''); setNewCatParent(''); setNewCatIsSub(false)
      setNewCatRow(null)
      if (linha) setTxCategory(linha, fullName)
    } else setMsg(`Erro: ${d.error}`)
  }

  // Auto-extração: processa extratos pendentes ao abrir a aba (um por vez)

  const abrirImportacaoDoPdf = (id: string, nome: string) => {
    // A conta que o nome do arquivo cita pelo final ("…-2493.pdf"), quando é
    // uma só, já vem escolhida — com o aviso para conferir. Sem ela, quem
    // importa escolhe; conta nova é um ato.
    const sug = contaPeloArquivo(nome, accounts)
    setPdfAlvo({ id, nome }); setPdfConta(sug ? sug.conta.id : ''); setPdfSugerida(sug ? { id: sug.conta.id, final: sug.final } : null)
    setPdfOutraConta(false); setPdfNovaNome(''); setPdfNovaTipo('checking'); setPdfDe(''); setPdfAte('')
  }
  const extract = async () => {
    if (!pdfAlvo) return
    const { id: documentId, nome: fileName } = pdfAlvo
    if (!pdfConta || (pdfConta === NOVA_CONTA && !pdfNovaNome.trim())) {
      setMsg('Escolha em qual conta importar este extrato (ou dê nome e tipo à conta nova).'); return
    }
    if (plaidItems.length > 0 && !pdfDe && !pdfAte && !confirm(
      `Importar as transações de "${fileName}" sem recorte de período?\n\n⚠️ Este cliente tem banco conectado via Plaid. Se este extrato cobre dias que o Plaid já trouxe, use o período ("até" a véspera do primeiro lançamento do Plaid) — a descrição do PDF e a do Plaid são diferentes e as transações duplicariam.`
    )) return
    setExtracting(documentId); setMsg('')
    const corpo: Record<string, unknown> = { documentId }
    if (pdfConta === NOVA_CONTA) corpo.novaConta = { name: pdfNovaNome.trim(), type: pdfNovaTipo }
    if (pdfConta === NOVA_CONTA && pdfOutraConta) corpo.outraContaComMesmoFinal = true
    else corpo.accountId = pdfConta
    if (pdfDe) corpo.from = pdfDe
    if (pdfAte) corpo.to = pdfAte
    // Texto antes de JSON: um extrato longo pode estourar o tempo da função, e
    // a Vercel devolve uma PÁGINA de erro — r.json() morreria calado.
    let d: any
    try {
      const r = await fetch('/api/bookkeeping/extract', {
        method:'POST', headers:{'content-type':'application/json'}, body: JSON.stringify(corpo),
      })
      const bruto = await r.text()
      try { d = JSON.parse(bruto) } catch { d = { error: `o servidor respondeu ${r.status} sem dados` } }
    } catch (e) { d = { error: (e as Error).message } }
    if (d?.ok) {
      setMsg(`✓ ${fileName}: ${d.inserted} transações em "${d.conta}"`
        + (d.duplicates > 0 ? ` (${d.duplicates} duplicadas ignoradas)` : '')
        + (d.foraDoPeriodo > 0 ? ` · ${d.foraDoPeriodo} fora do período escolhido (não importadas)` : '')
        + (d.sinais?.resumo ? ` · ${d.sinais.resumo}` : ''))
      setPdfAlvo(null)
    } else setMsg(`${fileName}: ${d?.error || 'falhou sem resposta'}`)
    setExtracting(null); load()
  }

  const categorize = async (mode: 'rules' | 'ai' = 'rules') => {
    setCategorizing(true); setMsg('')
    const r = await fetch('/api/bookkeeping/categorize', {
      method:'POST', headers:{'content-type':'application/json'},
      body: JSON.stringify({ clientId, year: year === 'all' ? undefined : year, mode }),
    })
    const d = await r.json()
    if (d.ok) setMsg(mode === 'ai'
      ? `✓ ${d.ruled} por regra · ${d.ai} sugeridas pela IA (≥95%) · ${d.review} sem sugestão`
      : `✓ ${d.ruled} lançamento(s) reconhecido(s) por regra`
        + (d.transfers ? ` · ${d.transfers} ponta(s) de transferência conciliada(s)` : '')
        + ` · ${(d.review ?? 0) + (d.ai ?? 0)} sem regra (para sua decisão)`
        + (d.contasDeFora?.length
            ? ` · ⚠️ lançamentos citam a(s) conta(s) ${d.contasDeFora.join(', ')}, que não estão cadastradas neste cliente — se forem dele, cadastre; se não, isso é dinheiro de fora (receita), não transferência.`
            : '')
        + (d.alerta ? ` · ⚠️ ${d.alerta}` : ''))
    else setMsg(`Erro: ${d.error}`)
    setCategorizing(false); load()
  }

  const loadPayees = async () => {
    const r = await fetch(`/api/bookkeeping/payees?clientId=${clientId}`).then(x => x.json())
    setPayeeRegistry(r.payees || [])
  }

  // Trocar de aba (e, na de Relatórios, de período) fica na URL: o Voltar de
  // um relatório que não consegue fechar a própria aba navega para esse
  // endereço — e a tela reabre ali, não na aba inicial.
  const mudarVista = (k: Vista) => {
    setView(k)
    if (k === 'rules' || k === 'payees') { loadRules(); loadPayees() }
    gravarNaUrl({ vista: k === 'banking' ? null : k, de: k === 'reports' ? periodo.de : null, ate: k === 'reports' ? periodo.ate : null })
  }
  const mudarPeriodo = (p: Periodo) => {
    setPeriodo(p)
    if (view === 'reports') gravarNaUrl({ de: p.de, ate: p.ate })
  }

  const loadRules = async () => {
    const r = await pedirJson(`/api/bookkeeping/rules?clientId=${clientId}`)
    // Leitura que falha não vira "nenhuma regra": a lista some inteira — e a
    // regra recém-criada parece não ter sido criada. Fica a lista anterior.
    if (!Array.isArray(r?.rules)) { setMsg(`⚠️ Não foi possível carregar as regras: ${r?.error || 'resposta inesperada do servidor'}`); return }
    setRules(r.rules)
    if (r.businessKind) {
      setBusinessKind(r.businessKind)
      // Non-profit: regra é sempre da própria entidade
      if (r.businessKind === 'nonprofit') setRScope('client')
    }
  }

  // Aberta por um endereço com a aba e o período (o Voltar de um relatório,
  // um recarregar), a tela reabre ali — lib/relatorio-barra.ts monta o endereço.
  useEffect(() => {
    const de = lerDaUrl('de'), ate = lerDaUrl('ate')
    if (de && ate && periodoValido(de, ate)) setPeriodo({ de, ate })
    const v = lerDaUrl('vista')
    if (!ehVista(v) || v === 'banking') return
    setView(v)
    if (v === 'rules' || v === 'payees') { loadRules(); loadPayees() }
    // No caixa da firma o livro fica no FIM da página: sem rolar até ele, quem
    // volta do relatório vê o fluxo de caixa e acha que caiu em outra tela.
    // Espera os quadros de cima crescerem, senão a rolagem para no meio.
    const t = setTimeout(() => {
      const el = raiz.current
      if (el && el.getBoundingClientRect().top > window.innerHeight * 0.5) el.scrollIntoView({ block: 'start' })
    }, 600)
    return () => clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const createRule = async () => {
    if (!rName.trim() || !rCategory) { setMsg('Regra precisa de nome e categoria.'); return }
    if (!rPattern.trim() && !rAmountOp) { setMsg('Defina ao menos uma condição (descrição ou valor).'); return }
    if (!rPayee.trim()) { setMsg('⚠️ Payee é obrigatório — informe o favorecido (Vendor/Customer) da regra.'); return }

    // Duplicata: mesmo texto (variações) e direção compatível
    if (!editRuleId && rPattern.trim()) {
      const norm = (x: string) => x.split('|').map(v => v.trim().toLowerCase()).filter(Boolean).sort().join('|')
      const dup = rules.find(r =>
        (r.direction === rDirection || r.direction === 'both' || rDirection === 'both') &&
        norm(r.pattern || '') === norm(rPattern))
      if (dup) {
        setMsg(`⚠️ Já existe uma regra com este texto: "${dup.name || dup.pattern}". Use ✏️ Editar nela em vez de criar outra.`)
        return
      }
    }

    const payload: any = {
      clientId, scope: rScope, accountId: rAccount || null,
      name: rName.trim(), direction: rDirection,
      pattern: rPattern.trim(), matchType: rMatchType,
      amountOp: rAmountOp || '', amountValue: rAmountVal ? Number(rAmountVal) : undefined,
      payee: rPayee.trim(), category: rCategory,
    }
    if (editRuleId) payload.id = editRuleId
    if (editRuleId && reclassOn) {
      if (!reclassPwd) { setMsg('🔒 Digite sua senha para reclassificar o registro.'); return }
      if (reclassReason.trim().length < 5) { setMsg('🔒 Informe o motivo da reclassificação (mín. 5 caracteres).'); return }
      payload.applyToRegister = true
      payload.password = reclassPwd
      payload.reason = reclassReason.trim()
    }
    let r: any
    try {
      const resp = await fetch('/api/bookkeeping/rules', {
        method: editRuleId ? 'PATCH' : 'POST',
        headers:{'content-type':'application/json'},
        body: JSON.stringify(payload),
      })
      try { r = await resp.json() }
      catch { r = { ok: false, error: `Servidor respondeu ${resp.status} sem JSON — veja o log do Vercel` } }
    } catch (err) {
      setMsg(`Erro de rede ao salvar: ${(err as Error).message}`)
      return
    }
    if (r.ok) {
      if (rPayee.trim()) {
        await fetch('/api/bookkeeping/payees', {
          method:'POST', headers:{'content-type':'application/json'},
          body: JSON.stringify({ clientId, name: rPayee.trim(), type: rPayeeType }),
        })
      }
      // A mensagem antiga escondia o caso que mais confunde: pediu-se a
      // reclassificação do registro, ela rodou e mudou ZERO — `r.registerChanged
      // ? …` omitia o trecho inteiro, então a tela dizia só "aplicada a N
      // transações" e parecia que tinha dado certo. Zero é informação.
      const partes = [`✓ Regra "${rName.trim()}" ${editRuleId ? 'atualizada' : 'gravada'} e aplicada a ${r.applied ?? 0} transações`]
      if (reclassOn) {
        partes.push(r.registerChanged
          ? `🔒 ${r.registerChanged} do REGISTRO reclassificadas (${r.escopoDoRegistro})`
          : `🔒 nenhuma do REGISTRO mudou — ${r.registerCasou ? `${r.registerCasou} casaram mas o banco recusou` : 'nenhuma aprovada casou com o texto da regra'}`)
      }
      if (r.registerFalhou) partes.push(`⚠️ ${r.registerFalhou} recusadas pelo banco${r.falhaExemplo ? `: ${r.falhaExemplo}` : ''}`)
      if (r.filaFalhou) partes.push(`⚠️ ${r.filaFalhou} da fila recusadas pelo banco`)
      setMsg(`${partes.join(' · ')}.${r.aviso ? ` ${r.aviso}` : ''}`)
      setReclassOn(false); setReclassPwd(''); setReclassReason('')
      mudarVista('banking')
      setRName(''); setRPattern(''); setRAmountOp(''); setRAmountVal(''); setRPayee(''); setRAccount(''); setEditRuleId(null)
      loadRules(); loadPayees(); load()
    } else setMsg(`Erro: ${r.error}`)
  }

  const deleteRule = async (id: string) => {
    await fetch(`/api/bookkeeping/rules?id=${id}`, { method:'DELETE' })
    loadRules()
  }

  const bulkAction = async (ids: string[], action: 'approve'|'unmatch'|'exclude'|'restore'|'reopen') => {
    if (ids.length === 0) return
    // O servidor aceita até 1000 por chamada — enviamos em lotes de 400
    const LOTE = 400
    const lotes: string[][] = []
    for (let i = 0; i < ids.length; i += LOTE) lotes.push(ids.slice(i, i + LOTE))

    let afetadas = 0
    for (let i = 0; i < lotes.length; i++) {
      if (lotes.length > 1) setMsg(`Processando… lote ${i + 1} de ${lotes.length} (${afetadas} de ${ids.length})`)
      let r: any
      try {
        const resp = await fetch('/api/bookkeeping/transactions', {
          method:'POST', headers:{'content-type':'application/json'},
          body: JSON.stringify({ ids: lotes[i], action }),
        })
        try { r = await resp.json() }
        catch { r = { ok: false, error: `servidor respondeu ${resp.status}` } }
      } catch (e) {
        r = { ok: false, error: (e as Error).message }
      }
      if (!r.ok) {
        setMsg(`Erro no lote ${i + 1} de ${lotes.length} (${afetadas} já processadas): ${r.error}`)
        setSelected(new Set()); load()
        return
      }
      afetadas += r.affected ?? lotes[i].length
    }

    const verb = action === 'approve' ? 'aprovadas → registro'
      : action === 'exclude' ? 'excluídas'
      : action === 'unmatch' ? 'devolvidas para revisão'
      : action === 'reopen' ? 'reabertas para revisão'
      : 'restauradas'
    setMsg(`✓ ${afetadas} transação(ões) ${verb}.`)
    setSelected(new Set())
    load()
  }

  const toggleSel = (id: string) => setSelected(prev => {
    const n = new Set(prev); n.has(id) ? n.delete(id) : n.add(id); return n
  })

  // Sugestão sem o jargão do banco: "PURCHASE AUTHORIZED ON 09/12 BJS WHOLESALE"
  // vira "bjs wholesale", não "purchase authorized on" (que casava com tudo).
  const suggestPattern = (desc: string) => sugerirTexto(desc)

  // Última conta usada para este payee NESTE cliente (histórico) — ou a regra dele
  /**
   * Histórico local do payee, com a MESMA contagem do servidor
   * (lib/payee-contas.ts). Serve para a sugestão aparecer na hora, antes da
   * resposta da rota — que depois substitui, porque enxerga todo o histórico
   * do cliente e não só o que está carregado na tela.
   */
  const historicoLocal = (payee: string): HistoricoDoPayee => {
    const key = payee.trim().toLowerCase()
    if (!key) return { contas: [], sugerida: null, variado: false }
    const h = historicoDoPayee(
      txs.filter(t => (t.payee || '').trim().toLowerCase() === key)
         .map(t => ({ category: t.category, tx_date: t.tx_date })),
    )
    if (h.contas.length) return h
    // Sem lançamento: a regra que aponta o payee vale como sugestão única.
    const rule = rules.find(r => String(r.payee || '').trim().toLowerCase() === key && r.category)
    return rule
      ? { contas: [{ category: rule.category as string, vezes: 0, ultima: null }],
          sugerida: rule.category as string, variado: false }
      : { contas: [], sugerida: null, variado: false }
  }

  /**
   * Escolher o payee NÃO grava mais a conta.
   *
   * Gravava: pegava a conta do último lançamento do payee e aplicava sozinha.
   * Funciona para o fornecedor que sempre cai na mesma conta, e erra sempre
   * para o que não cai — há cliente com o mesmo payee em contas diferentes.
   * Pior, a última sozinha ESCONDE que existem outras.
   *
   * Agora sugere: mostra as contas que esse payee já usou, com quantas vezes
   * cada uma, e quem lança decide num clique. É o caminho manual — o do
   * cheque, em que só vêm número e valor. O automático (regra e IA na
   * importação) não passa por aqui e continua indo para 🔵 Reconhecidas.
   */
  const setTxPayee = async (id: string, payee: string, type: 'vendor' | 'customer' = 'vendor') => {
    const clean = payee.trim()
    await fetch('/api/bookkeeping/transactions', {
      method:'PATCH', headers:{'content-type':'application/json'},
      body: JSON.stringify({ id, payee: clean }),
    })
    setTxs(prev => prev.map(t => t.id === id ? { ...t, payee: clean } : t))

    // Só sugere em linha SEM conta — nunca questiona o que você já definiu.
    const row = txs.find(t => t.id === id)
    if (clean && row && !row.category) {
      const local = historicoLocal(clean)
      if (local.contas.length) {
        setSugestoes(prev => ({ ...prev, [id]: { ...local, origem: 'tela', aviso: avisoDeVariacao(local) } }))
      }
      try {
        const r = await fetch(
          `/api/bookkeeping/payee-category?clientId=${clientId}&payee=${encodeURIComponent(clean)}`
        ).then(x => x.json())
        if (r?.error) setMsg(`⚠️ ${r.error}`)
        else if (Array.isArray(r?.contas) && r.contas.length) {
          setSugestoes(prev => ({ ...prev, [id]: {
            contas: r.contas, sugerida: r.category, variado: !!r.variado,
            origem: r.source === 'regra' ? 'regra' : 'historico', aviso: r.aviso || null,
          } }))
        }
      } catch { /* sem sugestão — a pessoa escolhe na lista, como sempre */ }
    }

    // Novo nome entra no cadastro de Payees para virar sugestão nas próximas
    if (clean && !payeeRegistry.some(p2 => p2.name.toLowerCase() === clean.toLowerCase())) {
      await fetch('/api/bookkeeping/payees', {
        method:'POST', headers:{'content-type':'application/json'},
        body: JSON.stringify({ clientId, name: clean, type }),
      }).catch(() => null)
      loadPayees()
    }
  }

  /** Aceitar uma das contas sugeridas: um clique, sem abrir a janela de regra. */
  const aplicarSugestao = async (id: string, category: string) => {
    await fetch('/api/bookkeeping/transactions', {
      method:'PATCH', headers:{'content-type':'application/json'},
      // status 'auto' = 🔵 Reconhecidas, aguardando aprovação. Sem isso o
      // servidor marcaria 'reviewed' e o lançamento iria direto ao registro.
      body: JSON.stringify({ id, category, status: 'auto' }),
    })
    setTxs(prev => prev.map(t => t.id === id
      ? { ...t, category, categorized_by: 'staff', status: 'auto' } : t))
    setSugestoes(prev => { const n = { ...prev }; delete n[id]; return n })
    setMsg(`✓ Conta "${category}" aplicada — o lançamento foi para 🔵 Reconhecidas, aguardando sua aprovação.`)
  }

  const setTxCategory = (tx: Tx, category: string) => {
    setCatDecision({ tx, category }); setMErr('')
    setMPattern(suggestPattern(tx.description))
    setMPayee(tx.payee || '')
    setMPayeeType(Number(tx.amount) > 0 ? 'customer' : 'vendor')
    setMScope('client')
  }

  const applyOnlyThis = async () => {
    if (!catDecision || salvandoRegra) return
    setSalvandoRegra(true)
    try {
      // Dizia "✓ Categorizada" sem olhar a resposta — inclusive quando a
      // gravação falhava.
      const t = await pedirJson('/api/bookkeeping/transactions', {
        method:'PATCH', headers:{'content-type':'application/json'},
        body: JSON.stringify({ id: catDecision.tx.id, category: catDecision.category, payee: mPayee || undefined }),
      })
      if (!t?.ok) { setMErr(`Não foi possível categorizar: ${t?.error || 'resposta inesperada do servidor'}`); return }
      setMsg('✓ Categorizada — somente este lançamento.')
      setCatDecision(null); load()
    } finally { setSalvandoRegra(false) }
  }

  const applyAsRule = async () => {
    if (!catDecision || salvandoRegra) return
    setMErr('')
    if (!mPattern.trim()) { setMErr('Defina o texto da regra.'); return }
    if (!mPayee.trim()) { setMErr('Payee é obrigatório para criar a regra — informe o favorecido.'); return }

    setSalvandoRegra(true)
    try {
      // 1. Cria a regra — a rota já a aplica à fila INTEIRA do cliente
      //    (pending + auto), em páginas e em lotes (lib/aplicar-na-fila.ts).
      const r = await pedirJson('/api/bookkeeping/rules', {
        method:'POST', headers:{'content-type':'application/json'},
        body: JSON.stringify({
          clientId, scope: 'client',
          name: mPattern.trim().slice(0, 40),
          direction: Number(catDecision.tx.amount) > 0 ? 'in' : 'out',
          pattern: mPattern.replace(/ \/ /g, '|').trim(), matchType: 'contains',
          payee: mPayee.trim(),
          category: catDecision.category,
        }),
      })
      if (!r?.ok) {
        setMErr(`Não foi possível criar a regra: ${r?.error || 'resposta inesperada do servidor'}`)   // fica no quadro, visível
        return
      }

      // 2. Este lançamento: revisado com a categoria + payee
      const t = await pedirJson('/api/bookkeeping/transactions', {
        method:'PATCH', headers:{'content-type':'application/json'},
        body: JSON.stringify({ id: catDecision.tx.id, category: catDecision.category, payee: mPayee.trim() }),
      })
      // 3. Payee no cadastro com o tipo escolhido (a regra já o cadastra; aqui vale o TIPO)
      await pedirJson('/api/bookkeeping/payees', {
        method:'POST', headers:{'content-type':'application/json'},
        body: JSON.stringify({ clientId, name: mPayee.trim(), type: mPayeeType }),
      })

      // O "+1" contava este lançamento duas vezes quando ele estava na fila
      // (a regra já o tinha reconhecido). Agora cada número diz uma coisa só.
      const partes = [`✓ Regra criada — reconheceu ${r.applied ?? 0} lançamento(s) da fila (aguardando aprovação)`]
      partes.push(t?.ok ? 'este lançamento foi categorizado' : `⚠️ este lançamento não foi categorizado: ${t?.error || 'resposta inesperada'}`)
      if (r.filaFalhou) partes.push(`⚠️ ${r.filaFalhou} recusado(s) pelo banco${r.falhaExemplo ? `: ${r.falhaExemplo}` : ''}`)
      setMsg(`${partes.join(' · ')}.${r.aviso ? ` ${r.aviso}` : ''}`)
      setCatDecision(null); setMErr(''); load(); loadRules()
    } finally { setSalvandoRegra(false) }
  }

  const openPnl = () => {
    if (!periodoOk) return
    const params = new URLSearchParams({ clientId, from: periodo.de, to: periodo.ate })
    window.open(`/api/bookkeeping/pnl?${params}`, '_blank')
  }

  // Contador de transações × franquia do contrato. SÓ conta: cobrar excedente
  // é faturamento (ver app/api/bookkeeping/overage/route.ts).
  // Falha ao contar não some calada: sem isto o quadro ficava em "—" e
  // parecia que não havia o que mostrar.
  const loadCounter = async () => {
    setOvBusy(true)
    try {
      const r = await fetch(`/api/bookkeeping/overage?clientId=${clientId}&year=${anoDoPeriodo}`)
      const d = await r.json()
      setOvData(d.error ? { erro: d.error } : d)
    } catch (e: any) {
      setOvData({ erro: `Não foi possível contar: ${e?.message || e}` })
    }
    setOvBusy(false)
  }
  useEffect(() => { loadCounter() }, [clientId, anoDoPeriodo])

  const TAB_FILTER: Record<string, (t: Tx) => boolean> = {
    recognized:   t => t.status === 'auto',
    unrecognized: t => t.status === 'pending',
    register:     t => t.status === 'approved' || t.status === 'reviewed',
    excluded:     t => t.status === 'excluded',
  }
  const tabTxs = txs.filter(view === 'register' ? TAB_FILTER.register : TAB_FILTER[tab])
    .sort((a, b) => {
      let cmp = 0
      if (sortField === 'tx_date') cmp = String(a.tx_date).localeCompare(String(b.tx_date))
      else if (sortField === 'description') cmp = String(a.description).localeCompare(String(b.description), undefined, { sensitivity: 'base' })
      else cmp = Number(a.amount) - Number(b.amount)
      return sortDir === 'asc' ? cmp : -cmp
    })
  // Do servidor, contadas sobre tudo: a lista carregada é de UMA aba e tem teto.
  const counts = contagens ? {
    recognized: contagens.recognized, unrecognized: contagens.unrecognized,
    register: contagens.register, excluded: contagens.excluded,
  } : {
    recognized: txs.filter(TAB_FILTER.recognized).length,
    unrecognized: txs.filter(TAB_FILTER.unrecognized).length,
    register: txs.filter(TAB_FILTER.register).length,
    excluded: txs.filter(TAB_FILTER.excluded).length,
  }
  const avisoDaAba = listaInfo
    ? avisoDaLista({ mostrando: listaInfo.mostrando, total: listaInfo.total, maisAntiga: listaInfo.maisAntiga, anoEscolhido: year !== 'all' })
    : null

  // Do servidor (todos os anos): da lista carregada, o extrato cujas linhas
  // ficavam fora dela aparecia como "Importar transações" de novo.
  const extractedDocIds = new Set(extratosImportados ?? txs.map(t => t.statement_document_id).filter(Boolean))
  // Anos disponíveis: das transações E dos extratos em PDF (cliente sem transações
  // importadas precisa poder escolher o ano dos extratos que enviou)
  // Os anos que EXISTEM no banco (anosDoBanco): vindos da lista carregada, o
  // ano que ficava todo depois do corte não aparecia para ser escolhido.
  // E o ano ESCOLHIDO, sempre: a tela abre no ano corrente, e cliente sem
  // lançamento nele não tinha esse ano na lista — o navegador mostrava a
  // primeira opção, "Todos os anos", enquanto a tela filtrava pelo ano
  // corrente. Lista vazia com o seletor dizendo o contrário (todo janeiro,
  // para quase todo cliente).
  const years = (Array.from(new Set([
    ...anosDoBanco,
    ...txs.map(t => t.fiscal_year),
    ...statements.map(st => st.tax_year),
    ...(year === 'all' ? [] : [year]),
  ].filter(Boolean).map(Number))) as number[]).sort((a, b) => b - a)
  const money = (n: number) => `${n < 0 ? '−' : ''}$${Math.abs(n).toFixed(2)}`

  const card = { background:'#fff', borderRadius:14, padding:18, border:'1px solid #e2e8f4', marginBottom:14 }
  const btn = (bg: string, disabled = false) => ({
    padding:'7px 14px', background: disabled ? '#e2e8f4' : bg,
    color: disabled ? '#9aaab0' : '#fff', border:'none', borderRadius:8,
    fontSize:12.5, fontWeight:700, cursor: disabled ? 'not-allowed' : 'pointer',
  })

  // A conta nova com o MESMO FINAL de uma existente (lib/final-da-conta.ts): a
  // tela avisa com o MESMO texto que a rota devolveria. "Usar" escolhe a
  // existente; a caixa diz que é mesmo outra conta (dois bancos podem dar o
  // mesmo final — raro, e por isso é um ato).
  const avisoDoMesmoFinal = (nome: string, iguais: { id: string; name: string }[], usar: (id: string) => void,
                             outra: boolean, setOutra: (v: boolean) => void) => (
    <div style={{ margin:'0 0 10px', padding:'9px 12px', borderRadius:9, background:'#fff7e6', border:'1px solid #f0d9a8', fontSize:12, color:'#6a4a00', lineHeight:1.5 }}>
      ⚠️ {avisoDeMesmoFinal(nome, iguais)}
      <div style={{ display:'flex', gap:8, flexWrap:'wrap', alignItems:'center', marginTop:6 }}>
        {iguais.map(c => (
          <button key={c.id} type="button" onClick={() => usar(c.id)} style={btn('#2D3278')}>Usar "{c.name}"</button>
        ))}
        <label style={{ display:'flex', gap:5, alignItems:'center', cursor:'pointer', fontWeight:700 }}>
          <input type="checkbox" checked={outra} onChange={e => setOutra(e.target.checked)} /> É outra conta, com o mesmo final
        </label>
      </div>
    </div>
  )
  const iguaisCsv = csvAcc === NOVA_CONTA ? contasComOMesmoFinal(csvNewAcc, accounts) : []
  const csvPronto = !!csvAcc && (csvAcc !== NOVA_CONTA || (!!csvNewAcc.trim() && (!iguaisCsv.length || csvOutraConta)))
  // Conta do QuickBooks marcada sem conta escolhida, ou "criar" repetindo o
  // final de uma existente sem a confirmação: o botão espera.
  const qbAtivas = ((qbPrev?.contasCliente || []) as any[]).filter(a => a.active !== false)
  const qbFaltaDecidir = Object.entries(qbContas).some(([nome, e]) => e.importar && (
    !e.accountId || (e.accountId === NOVA_CONTA && !e.outraConta && contasComOMesmoFinal(nome, qbAtivas).length > 0)))
  // Contas ativas com o mesmo final: quase sempre a mesma conta cadastrada duas vezes.
  const gruposDobrados = gruposComOMesmoFinal(accounts)
  const sel = { padding:'7px 11px', border:'1.5px solid #e2e8f4', borderRadius:8, fontSize:13, fontWeight:700, color:'#0f2340', outline:'none', cursor:'pointer' }

  const MENU: [typeof view, string][] = [
    ['banking', '🏦 Banking'],
    ['register', '📖 Registro'],
    ['statements', '📄 Extratos'],
    ['payees', '🏪 Payees'],
    ['rules', '⚙️ Regras'],
    ['reconcile', '✅ Conciliação'],
    ['bens', '🏗️ Bens'],
    ['diario', '📓 Diário'],
    ['reports', '📑 Relatórios'],
  ]

  return (
    <div ref={raiz}>
      {/* Menu por tema (estilo QuickBooks Desktop) */}
      <div style={{ display:'flex', gap:4, marginBottom:16, background:'#fff', borderRadius:12, padding:6, border:'1px solid #e2e8f4', flexWrap:'wrap' }}>
        {MENU.map(([k, label]) => (
          <button key={k} onClick={() => mudarVista(k)}
            style={{ padding:'10px 16px', background: view === k ? '#2D3278' : 'transparent',
              color: view === k ? '#fff' : '#4a5a70', border:'none', borderRadius:9,
              fontSize:13.5, fontWeight:700, cursor:'pointer' }}>
            {label}
          </button>
        ))}
        <select value={year} onChange={e => setYear(e.target.value === 'all' ? 'all' : Number(e.target.value))}
          style={{ marginLeft:'auto', padding:'7px 11px', border:'1.5px solid #e2e8f4', borderRadius:8, fontSize:13, fontWeight:700, color:'#0f2340', outline:'none', cursor:'pointer' }}>
          <option value="all">Todos os anos</option>
          {years.map(y => <option key={y} value={y}>{y}</option>)}
        </select>
      </div>

      {erroDeCarga && (
        <div style={{ marginBottom:14, padding:'11px 16px', borderRadius:10, fontSize:13.5, fontWeight:700, background:'#fee2e2', color:'#b02020' }}>
          ⚠️ {erroDeCarga} — o que aparece abaixo pode estar incompleto. Recarregue a página; se repetir, avise a equipe técnica.
        </div>
      )}
      {msg && (
        <div style={{ marginBottom:14, padding:'11px 16px', borderRadius:10, fontSize:13.5, fontWeight:700,
          background: msg.startsWith('✓') ? '#e8f5ee' : msg.startsWith('🧹') ? '#f0f4ff' : '#fee2e2',
          color: msg.startsWith('✓') ? '#1a6b4a' : msg.startsWith('🧹') ? '#2D3278' : '#b02020',
          border: `1px solid ${msg.startsWith('✓') ? '#1a6b4a30' : msg.startsWith('🧹') ? '#2D327830' : '#b0202030'}` }}>
          {msg}
          <button onClick={() => setMsg('')} style={{ float:'right', background:'none', border:'none', cursor:'pointer', fontSize:14, color:'inherit', fontWeight:800 }}>✕</button>
        </div>
      )}

      {view === 'statements' && (<>

      {/* Importar CSV do banco (bancos sem conexão automática) */}
      <div style={{ ...card, marginBottom:14 }}>
        <h3 style={{ fontFamily:'Georgia,serif', fontSize:15, color:'#0f2340', margin:'0 0 4px' }}>
          📥 Importar CSV do banco
        </h3>
        <p style={{ fontSize:12.5, color:'#6a7a9a', margin:'0 0 12px', lineHeight:1.5 }}>
          Para bancos sem conexão automática: o cliente baixa o CSV no site do banco e você importa aqui.
          Enviar o mesmo arquivo duas vezes <b>não duplica</b> nada.
        </p>

        {!csvPrev && (
          <input type="file" accept=".csv,text/csv" disabled={csvBusy}
            onChange={e => { const f = e.target.files?.[0]; if (f) csvPreviewFile(f); e.currentTarget.value = '' }}
            style={{ fontSize:13 }} />
        )}
        {csvBusy && <p style={{ fontSize:13, color:'#6a7a9a', margin:'8px 0 0' }}>Processando…</p>}

        {csvPrev && (
          <div style={{ background:'#f8fafc', border:'1px solid #e2e8f4', borderRadius:12, padding:'14px 16px' }}>
            <div style={{ fontSize:13.5, fontWeight:700, color:'#0f2340', marginBottom:8 }}>
              {csvFile?.name}
            </div>
            <div style={{ fontSize:13, color:'#4a5a70', lineHeight:1.7, marginBottom:10 }}>
              <b>{csvPrev.resumo.total}</b> lançamentos · {fmtDate(csvPrev.resumo.de)} a {fmtDate(csvPrev.resumo.ate)}<br />
              {csvPrev.resumo.entradas} entradas · {csvPrev.resumo.saidas} saídas
              {csvPrev.resumo.ignoradas > 0 && <> · <span style={{ color:'#b02020' }}>{csvPrev.resumo.ignoradas} linha(s) ignorada(s)</span></>}
              {csvPrev.sinais?.resumo && (
                <span style={{ display:'block', margin:'6px 0', padding:'6px 10px', borderRadius:8, background: csvPrev.sinais.conferir ? '#fff7e0' : '#eef2ff',
                  border: `1px solid ${csvPrev.sinais.conferir ? '#e0c060' : '#c8d4ec'}`, color:'#2D3278', fontSize:12.5 }}>
                  {csvPrev.sinais.resumo}
                </span>
              )}
              <br />
              <span style={{ fontSize:11.5, color:'#8a9ab0' }}>
                Colunas: {csvPrev.resumo.colunas.data} · {(csvPrev.resumo.colunas.descricao || []).join(' + ')} · {(csvPrev.resumo.colunas.valor || []).join(' / ')}
                {csvPrev.resumo.colunas.cheque ? ` · ${csvPrev.resumo.colunas.cheque}` : ''}
              </span>
            </div>

            <table style={{ width:'100%', borderCollapse:'collapse' as const, fontSize:12, marginBottom:12 }}>
              <tbody>
                {(csvPrev.amostra || []).map((a: any, i: number) => (
                  <tr key={i} style={{ borderBottom:'1px solid #eef1f6' }}>
                    <td style={{ padding:'5px 6px', whiteSpace:'nowrap' as const, color:'#6a7a9a' }}>{fmtDate(a.date)}</td>
                    <td style={{ padding:'5px 6px' }}>{String(a.description).slice(0, 60)}</td>
                    <td style={{ padding:'5px 6px', textAlign:'right' as const, fontWeight:700,
                      color: a.amount < 0 ? '#b02020' : '#1a6b4a' }}>
                      {a.amount < 0 ? '−' : ''}${Math.abs(a.amount).toFixed(2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {csvPrev.existentes?.total > 0 && (
              <div style={{ background:'#fff7e0', border:'1px solid #e0c060', borderRadius:10, padding:'11px 14px', marginBottom:12 }}>
                <div style={{ fontSize:13, fontWeight:700, color:'#6a5a10', marginBottom:6 }}>
                  ⚠️ Este cliente já tem {csvPrev.existentes.total} lançamentos no período do arquivo
                </div>
                <div style={{ fontSize:12.5, color:'#6a5a10', lineHeight:1.6 }}>
                  {(csvPrev.existentes.contas || []).map((c: any) => (
                    <div key={c.accountId} style={{ marginBottom:4 }}>
                      • <b>{c.nome}</b>: {c.total} lançamentos (até {fmtDate(c.ultimaData)}) —{' '}
                      {Object.entries(c.fontes || {}).map(([k, v]: any) => `${v} via ${k}`).join(', ')}
                      {c.accountId === csvAcc && (
                        <button onClick={() => { const d = new Date(c.ultimaData); d.setDate(d.getDate() + 1); setCsvFrom(d.toISOString().slice(0,10)); setCsvTo('') }}
                          style={{ marginLeft:8, background:'#fff', border:'1px solid #e0c060', borderRadius:7, padding:'2px 8px', fontSize:11.5, fontWeight:700, color:'#6a5a10', cursor:'pointer' }}>
                          importar só o que falta desta conta
                        </button>
                      )}
                    </div>
                  ))}
                  <div style={{ marginTop:6 }}>
                    Se este CSV é de uma conta <b>diferente</b> das listadas acima, pode importar tudo — não há risco de duplicar.
                    Se for a <b>mesma</b> conta, use o recorte de período (o CSV descreve os lançamentos de forma diferente do PDF,
                    então o mesmo lançamento entraria duas vezes).
                  </div>
                </div>
              </div>
            )}

            <div style={{ fontSize:11.5, fontWeight:700, color:'#6a7a9a', marginBottom:5 }}>Período a importar (deixe em branco para tudo)</div>
            <div style={{ display:'flex', gap:8, flexWrap:'wrap', marginBottom:12, alignItems:'center' }}>
              <input type="date" value={csvFrom} onChange={e => setCsvFrom(e.target.value)} style={sel} />
              <span style={{ fontSize:12.5, color:'#6a7a9a' }}>até</span>
              <input type="date" value={csvTo} onChange={e => setCsvTo(e.target.value)} style={sel} />
              {(csvFrom || csvTo) && (
                <button onClick={() => { setCsvFrom(''); setCsvTo('') }}
                  style={{ background:'none', border:'none', color:'#2D3278', fontSize:12, fontWeight:700, cursor:'pointer' }}>
                  limpar período
                </button>
              )}
            </div>

            <div style={{ fontSize:11.5, fontWeight:700, color:'#6a7a9a', marginBottom:5 }}>Em qual conta entram estes lançamentos?</div>
            <div style={{ display:'flex', gap:8, flexWrap:'wrap', marginBottom:8 }}>
              <select value={csvAcc} onChange={e => { setCsvAcc(e.target.value); setCsvOutraConta(false) }} style={sel}>
                <option value="">— escolher a conta —</option>
                {accounts.map(a => <option key={a.id} value={a.id}>{ehCartao(a.type) ? '💳' : '🏦'} {a.name}</option>)}
                <option value={NOVA_CONTA}>➕ Conta nova…</option>
              </select>
              {csvAcc === NOVA_CONTA && (<>
                <input value={csvNewAcc} onChange={e => { setCsvNewAcc(e.target.value); setCsvOutraConta(false) }}
                  placeholder="Nome da conta (ex.: Cambridge Savings ...1234)"
                  style={{ flex:'1 1 240px', padding:'8px 11px', border:'1.5px solid #e2e8f4', borderRadius:8, fontSize:13, outline:'none' }} />
                <select value={csvNewTipo} onChange={e => setCsvNewTipo(e.target.value)} style={sel}>
                  <option value="checking">Conta corrente</option>
                  <option value="savings">Poupança</option>
                  <option value="credit_card">Cartão de crédito</option>
                </select>
              </>)}
            </div>
            {csvSugerida && csvAcc === csvSugerida.id && (
              <p style={{ fontSize:12, color:'#2D3278', margin:'0 0 8px' }}>
                🔎 Escolhida pelo final <b>{csvSugerida.final}</b> no nome do arquivo — confira antes de importar.
              </p>
            )}
            {iguaisCsv.length > 0 && avisoDoMesmoFinal(csvNewAcc, iguaisCsv, id => { setCsvAcc(id); setCsvOutraConta(false) }, csvOutraConta, setCsvOutraConta)}

            <div style={{ display:'flex', gap:8, flexWrap:'wrap', marginTop:4 }}>
              <button onClick={csvImport} disabled={csvBusy || !csvPronto} style={btn('#1a6b4a', csvBusy || !csvPronto)}>
                {csvBusy ? 'Importando…' : `⬇️ Importar ${csvPrev.resumo.total} lançamentos`}
              </button>
              <button onClick={() => { setCsvPrev(null); setCsvFile(null); setCsvAcc(''); setCsvNewAcc(''); setCsvNewTipo('checking'); setCsvSugerida(null); setCsvOutraConta(false) }}
                style={btn('#6a7a9a')}>Cancelar</button>
            </div>
          </div>
        )}
      </div>

      {/* Importar histórico do QuickBooks (relatório exportado) */}
      <div style={{ ...card, marginBottom:14 }}>
        <h3 style={{ fontFamily:'Georgia,serif', fontSize:15, color:'#0f2340', margin:'0 0 4px' }}>
          📗 Importar histórico do QuickBooks
        </h3>
        <p style={{ fontSize:12.5, color:'#6a7a9a', margin:'0 0 12px', lineHeight:1.5 }}>
          No QuickBooks Online: Relatórios → <b>Transaction List by Date</b> (ou <b>Transaction Detail by Account</b>) → período desejado → Exportar para Excel → salvar como CSV.
          A categoria vem do Split do QuickBooks; o que não casar com as categorias do sistema fica pendente. Reenviar o arquivo <b>não duplica</b>.
        </p>

        {!qbPrev && (
          <input type="file" accept=".csv,.txt,.tsv,text/csv,text/plain" disabled={qbBusy}
            onChange={e => { const f = e.target.files?.[0]; if (f) qbPreviewFile(f); e.currentTarget.value = '' }}
            style={{ fontSize:13 }} />
        )}
        {qbBusy && <p style={{ fontSize:13, color:'#6a7a9a', margin:'8px 0 0' }}>Processando…</p>}

        {qbPrev && (
          <div style={{ background:'#f8fafc', border:'1px solid #e2e8f4', borderRadius:12, padding:'14px 16px' }}>
            <div style={{ fontSize:13.5, fontWeight:700, color:'#0f2340', marginBottom:8 }}>{qbFile?.name}</div>
            <div style={{ fontSize:13, color:'#4a5a70', lineHeight:1.7, marginBottom:10 }}>
              <b>{qbPrev.resumo.total}</b> lançamentos · {fmtDate(qbPrev.resumo.de)} a {fmtDate(qbPrev.resumo.ate)} · formato {qbPrev.formato === 'detalhe' ? 'Detail by Account' : 'List by Date'}
              {qbPrev.resumo.ignoradas > 0 && <> · <span style={{ color:'#b02020' }}>{qbPrev.resumo.ignoradas} linha(s) ignorada(s)</span></>}
              <br />
              <span style={{ fontSize:11.5, color:'#8a9ab0' }}>
                Tipos: {(qbPrev.tipos || []).map((t: any) => `${t.tipo} (${t.total})`).join(' · ')}
              </span>
            </div>

            <table style={{ width:'100%', borderCollapse:'collapse' as const, fontSize:12, marginBottom:12 }}>
              <tbody>
                {(qbPrev.amostra || []).map((a: any, i: number) => (
                  <tr key={i} style={{ borderBottom:'1px solid #eef1f6' }}>
                    <td style={{ padding:'5px 6px', whiteSpace:'nowrap' as const, color:'#6a7a9a' }}>{fmtDate(a.date)}</td>
                    <td style={{ padding:'5px 6px' }}>{String(a.description).slice(0, 50)}</td>
                    <td style={{ padding:'5px 6px', color:'#6a7a9a' }}>{a.split || '—'}</td>
                    <td style={{ padding:'5px 6px', textAlign:'right' as const, fontWeight:700, color: a.amount < 0 ? '#b02020' : '#1a6b4a' }}>
                      {a.amount < 0 ? '−' : ''}${Math.abs(a.amount).toFixed(2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>

            {/* Contas do QuickBooks → contas do sistema */}
            <div style={{ fontSize:11.5, fontWeight:700, color:'#6a7a9a', marginBottom:5 }}>Contas encontradas no relatório</div>
            <div style={{ display:'flex', flexDirection:'column', gap:6, marginBottom:12 }}>
              {(qbPrev.contas || []).map((c: any) => {
                const e = qbContas[c.nome] || { importar: true, accountId: '', tipo: 'checking', inverter: false, outraConta: false, sugerida: '' }
                const set = (patch: any) => setQbContas(p => ({ ...p, [c.nome]: { ...e, ...patch } }))
                return (
                  <div key={c.nome} style={{ display:'flex', gap:8, flexWrap:'wrap', alignItems:'center', fontSize:12.5, background:'#fff', border:'1px solid #e2e8f4', borderRadius:8, padding:'8px 10px' }}>
                    <label style={{ display:'flex', gap:6, alignItems:'center', minWidth:220, cursor:'pointer' }}>
                      <input type="checkbox" checked={e.importar} onChange={ev => set({ importar: ev.target.checked })} />
                      <b>{c.nome}</b>
                    </label>
                    <span style={{ color:'#6a7a9a' }}>{c.total} lanç. · {c.entradas} entradas · {c.saidas} saídas</span>
                    <select value={e.accountId} onChange={ev => set({ accountId: ev.target.value, outraConta: false })} style={sel}>
                      <option value="">— escolher a conta —</option>
                      {qbAtivas.map((a: any) => <option key={a.id} value={a.id}>{ehCartao(a.type) ? '💳' : '🏦'} {a.name}</option>)}
                      <option value={NOVA_CONTA}>➕ criar conta "{c.nome}"</option>
                    </select>
                    {e.accountId === NOVA_CONTA && (
                      <select value={e.tipo} onChange={ev => set({ tipo: ev.target.value })} style={sel}>
                        <option value="checking">conta corrente/poupança</option>
                        <option value="credit">cartão de crédito</option>
                      </select>
                    )}
                    <label style={{ display:'flex', gap:5, alignItems:'center', cursor:'pointer', color:'#6a5a10' }} title="Use se o relatório mostrar as compras como valor positivo (comum em cartão de crédito)">
                      <input type="checkbox" checked={e.inverter} onChange={ev => set({ inverter: ev.target.checked })} /> inverter sinal
                    </label>
                    {e.sugerida && e.accountId === e.sugerida && (
                      <span style={{ fontSize:11.5, color:'#2D3278' }}>🔎 ligada pelo nome ou pelo final — confira</span>
                    )}
                    {e.accountId === NOVA_CONTA && contasComOMesmoFinal(c.nome, qbAtivas).length > 0 && (
                      <div style={{ flexBasis:'100%' }}>
                        {avisoDoMesmoFinal(c.nome, contasComOMesmoFinal(c.nome, qbAtivas), id => set({ accountId: id, outraConta: false }),
                          e.outraConta, v => set({ outraConta: v }))}
                      </div>
                    )}
                  </div>
                )
              })}
            </div>

            {/* Categorias (Split) sem correspondência */}
            {(qbPrev.categorias || []).some((c: any) => !c.categoria) && (
              <div style={{ background:'#fff7e0', border:'1px solid #e0c060', borderRadius:10, padding:'11px 14px', marginBottom:12 }}>
                <div style={{ fontSize:13, fontWeight:700, color:'#6a5a10', marginBottom:6 }}>
                  Categorias do QuickBooks sem correspondência no sistema — escolha para onde vão (ou deixe pendente)
                </div>
                <div style={{ display:'flex', flexDirection:'column', gap:5 }}>
                  {(qbPrev.categorias || []).filter((c: any) => !c.categoria).map((c: any) => (
                    <div key={c.split} style={{ display:'flex', gap:8, alignItems:'center', flexWrap:'wrap', fontSize:12.5 }}>
                      <span style={{ minWidth:220 }}><b>{c.split}</b> <span style={{ color:'#8a9ab0' }}>({c.total})</span></span>
                      {c.split === '-Split-' ? (
                        <span style={{ color:'#6a5a10' }}>várias categorias no QuickBooks — fica pendente para classificar aqui</span>
                      ) : (
                        <select value={qbMap[c.split] || ''} onChange={ev => setQbMap(m => ({ ...m, [c.split]: ev.target.value }))} style={sel}>
                          <option value="">— deixar pendente —</option>
                          {categories.map(cat => <option key={cat.name} value={cat.name}>{cat.name}</option>)}
                        </select>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            )}
            {(qbPrev.categorias || []).filter((c: any) => c.categoria).length > 0 && (
              <p style={{ fontSize:12, color:'#1a6b4a', margin:'0 0 12px' }}>
                ✓ {(qbPrev.categorias || []).filter((c: any) => c.categoria).length} categoria(s) do QuickBooks casam com as do sistema e entram já classificadas.
              </p>
            )}

            {qbPrev.existentes?.total > 0 && (
              <div style={{ background:'#fff7e0', border:'1px solid #e0c060', borderRadius:10, padding:'11px 14px', marginBottom:12, fontSize:12.5, color:'#6a5a10', lineHeight:1.6 }}>
                ⚠️ Este cliente já tem {qbPrev.existentes.total} lançamentos no período do relatório
                ({(qbPrev.existentes.contas || []).map((c: any) => `${c.nome}: ${c.total}`).join(' · ')}).
                O QuickBooks descreve o lançamento de forma diferente do banco, então o mesmo lançamento pode entrar duas vezes — use o recorte de período para importar só o que veio antes do que já existe.
              </div>
            )}

            <div style={{ fontSize:11.5, fontWeight:700, color:'#6a7a9a', marginBottom:5 }}>Período a importar (deixe em branco para tudo)</div>
            <div style={{ display:'flex', gap:8, flexWrap:'wrap', marginBottom:12, alignItems:'center' }}>
              <input type="date" value={qbFrom} onChange={e => setQbFrom(e.target.value)} style={sel} />
              <span style={{ fontSize:12.5, color:'#6a7a9a' }}>até</span>
              <input type="date" value={qbTo} onChange={e => setQbTo(e.target.value)} style={sel} />
            </div>

            <div style={{ display:'flex', gap:8, flexWrap:'wrap' }}>
              {qbFaltaDecidir && (
                <span style={{ fontSize:12, color:'#8a5a00', alignSelf:'center' }}>Escolha a conta de cada conta marcada (ou crie) para importar.</span>
              )}
              <button onClick={qbImport} disabled={qbBusy || !Object.values(qbContas).some(e => e.importar) || qbFaltaDecidir}
                style={btn('#1a6b4a', qbBusy || qbFaltaDecidir)}>
                {qbBusy ? 'Importando…' : '⬇️ Importar do QuickBooks'}
              </button>
              <button onClick={() => { setQbPrev(null); setQbFile(null) }} style={btn('#6a7a9a')}>Cancelar</button>
            </div>
          </div>
        )}
      </div>

      {/* Extratos disponíveis */}
      <div style={card}>
        <h3 style={{ fontFamily:'Georgia,serif', fontSize:15, color:'#0f2340', margin:'0 0 4px' }}>
          📄 Extratos bancários (PDF)
        </h3>
        <p style={{ fontSize:12.5, color:'#6a7a9a', margin:'0 0 12px' }}>
          Os PDFs ficam sempre arquivados como <b>documentos de verificação</b> (cheques, descrições incompletas,
          reconciliação). Use <b>⬇️ Importar</b> apenas nos extratos de períodos que o Plaid não cobre.
        </p>
        {statements.filter(st => year === 'all' || String(st.tax_year) === String(year)).length === 0 ? (
          <p style={{ fontSize:13, color:'#9aaab0' }}>Nenhum extrato de {year === 'all' ? 'nenhum ano' : year}. PDFs de outros anos aparecem ao trocar o ano no seletor.</p>
        ) : (
          <div style={{ display:'flex', flexDirection:'column', gap:8 }}>
            {statements.filter(st => year === 'all' || String(st.tax_year) === String(year)).map(s => (
              <div key={s.id}>
              <div style={{ display:'flex', alignItems:'center', gap:10, padding:'8px 12px', background:'#f8faff', borderRadius:9, flexWrap:'wrap' }}>
                <span style={{ fontSize:13, fontWeight:600, color:'#1a2a3a', flex:1, minWidth:180 }}>📄 {s.file_name}</span>
                <span style={{ fontSize:11, color:'#6a7a9a' }}>{s.tax_year}</span>
                <span style={{ fontSize:11.5, color:'#8a9ab0' }}>📎 verificação</span>
                {extractedDocIds.has(s.id) ? (
                  <span style={{ fontSize:12, color:'#1a6b4a', fontWeight:700 }}>✓ Importado</span>
                ) : (
                  <button onClick={() => abrirImportacaoDoPdf(s.id, s.file_name)} disabled={!!extracting}
                    style={btn('#2D3278', !!extracting)}>
                    {extracting === s.id ? '🤖 Lendo o PDF…' : '⬇️ Importar transações'}
                  </button>
                )}
              </div>
              {pdfAlvo?.id === s.id && !extractedDocIds.has(s.id) && (() => {
                const escolhida = accounts.find(a => a.id === pdfConta)
                const cartao = pdfConta === NOVA_CONTA ? ehCartao(pdfNovaTipo) : ehCartao(escolhida?.type)
                const iguaisPdf = pdfConta === NOVA_CONTA ? contasComOMesmoFinal(pdfNovaNome, accounts) : []
                const pronto = !!pdfConta && (pdfConta !== NOVA_CONTA || (!!pdfNovaNome.trim() && (!iguaisPdf.length || pdfOutraConta)))
                return (
                  <div style={{ margin:'6px 0 4px 12px', padding:'10px 12px', border:'1.5px solid #c8d4ec', borderRadius:9, background:'#fff' }}>
                    <div style={{ fontSize:12, fontWeight:700, color:'#0f2340', marginBottom:6 }}>Em qual conta entram as transações deste extrato?</div>
                    <div style={{ display:'flex', gap:8, flexWrap:'wrap', marginBottom:8 }}>
                      <select value={pdfConta} onChange={e => { setPdfConta(e.target.value); setPdfOutraConta(false) }} style={sel}>
                        <option value="">— escolher a conta —</option>
                        {accounts.map(a => <option key={a.id} value={a.id}>{ehCartao(a.type) ? '💳' : '🏦'} {a.name}</option>)}
                        <option value={NOVA_CONTA}>➕ Conta nova…</option>
                      </select>
                      {pdfConta === NOVA_CONTA && (<>
                        <input value={pdfNovaNome} onChange={e => { setPdfNovaNome(e.target.value); setPdfOutraConta(false) }} placeholder="Nome da conta (ex.: Discover ...2493)"
                          style={{ flex:'1 1 200px', padding:'8px 11px', border:'1.5px solid #e2e8f4', borderRadius:8, fontSize:13, outline:'none' }} />
                        <select value={pdfNovaTipo} onChange={e => setPdfNovaTipo(e.target.value)} style={sel}>
                          <option value="checking">Conta corrente</option>
                          <option value="savings">Poupança</option>
                          <option value="credit_card">Cartão de crédito</option>
                        </select>
                      </>)}
                    </div>
                    {pdfSugerida && pdfConta === pdfSugerida.id && (
                      <p style={{ fontSize:12, color:'#2D3278', margin:'0 0 8px' }}>
                        🔎 Escolhida pelo final <b>{pdfSugerida.final}</b> no nome do arquivo — confira antes de importar.
                      </p>
                    )}
                    {iguaisPdf.length > 0 && avisoDoMesmoFinal(pdfNovaNome, iguaisPdf, id => { setPdfConta(id); setPdfOutraConta(false) }, pdfOutraConta, setPdfOutraConta)}
                    <div style={{ display:'flex', gap:8, alignItems:'center', flexWrap:'wrap', fontSize:12, color:'#4a5a70', marginBottom:8 }}>
                      Período (opcional): de <input type="date" value={pdfDe} onChange={e => setPdfDe(e.target.value)} style={sel} />
                      até <input type="date" value={pdfAte} onChange={e => setPdfAte(e.target.value)} style={sel} />
                    </div>
                    {cartao && (
                      <p style={{ fontSize:12, color:'#2D3278', margin:'0 0 8px', lineHeight:1.5 }}>
                        💳 Fatura de cartão: no livro a compra <b>sai</b> e o pagamento <b>entra</b>. O sinal é acertado na importação,
                        qualquer que seja o padrão do emissor (a Discover, por exemplo, imprime o pagamento negativo).
                      </p>
                    )}
                    <div style={{ display:'flex', gap:8 }}>
                      <button onClick={extract} disabled={!pronto || !!extracting} style={btn('#1a6b4a', !pronto || !!extracting)}>
                        {extracting === s.id ? '🤖 Lendo o PDF…' : '⬇️ Importar'}
                      </button>
                      <button onClick={() => setPdfAlvo(null)} disabled={!!extracting} style={btn('#6a7a9a', !!extracting)}>Cancelar</button>
                    </div>
                  </div>
                )
              })()}
              </div>
            ))}
          </div>
        )}
      </div>

      </>)}

      {view === 'banking' && (<>
      {/* Resumo */}
      {summary && summary.total > 0 && (
        <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(140px, 1fr))', gap:10, marginBottom:14 }}>
          {[
            ['Transações', String(summary.total), '#2D3278'],
            ['Em aberto', String(summary.pending), summary.pending > 0 ? '#c06010' : '#1a6b4a'],
            ['Entradas', money(summary.credits), '#1a6b4a'],
            ['Saídas', money(summary.debits), '#b02020'],
          ].map(([label, value, color]) => (
            <div key={label} style={{ background:'#fff', borderRadius:12, padding:'12px 16px', border:'1px solid #e2e8f4' }}>
              <div style={{ fontSize:11, fontWeight:700, color:'#6a7a9a', textTransform:'uppercase' as const }}>{label}</div>
              <div style={{ fontSize:20, fontWeight:800, color: color as string, marginTop:2 }}>{value}</div>
            </div>
          ))}
        </div>
      )}

      {/* Contas bancárias (estilo QuickBooks) */}
      {accounts.length > 0 && (<>
        {gruposDobrados.length > 0 && (
          <div style={{ marginBottom:12, padding:'10px 14px', borderRadius:10, background:'#fff7e6', border:'1px solid #f0d9a8', fontSize:12.5, color:'#6a4a00', lineHeight:1.55 }}>
            ⚠️ <b>Contas com o mesmo final</b> — quase sempre é a mesma conta cadastrada duas vezes, e o Balanço soma as duas.
            Junte a que veio de extrato na que vem do banco: ✏️ Editar conta → &quot;Ou juntar com outra conta&quot; (no sentido errado, o sistema recusa e diz o certo).
            {gruposDobrados.map(g => (
              <div key={g.final} style={{ marginTop:4 }}>Final <b>{g.final}</b>: {g.contas.map(c => c.name).join(' · ')}</div>
            ))}
          </div>
        )}
        <div style={{ display:'flex', gap:12, marginBottom:14, flexWrap:'wrap' }}>
          <div onClick={() => setAccountFilter('all')}
            style={{ cursor:'pointer', background: accountFilter==='all' ? '#2D3278' : '#fff', color: accountFilter==='all' ? '#fff' : '#0f2340',
              borderRadius:12, padding:'12px 16px', border:'1.5px solid #2D3278', minWidth:140 }}>
            <div style={{ fontSize:13, fontWeight:800 }}>Todas as contas</div>
            <div style={{ fontSize:11, opacity:0.8, marginTop:2 }}>{contagens ? contagens.total : txs.length} transações</div>
          </div>
          {accounts.map(a => (
            <div key={a.id} onClick={() => setAccountFilter(a.id)}
              style={{ cursor:'pointer', background: accountFilter===a.id ? '#2D3278' : '#fff', color: accountFilter===a.id ? '#fff' : '#0f2340',
                borderRadius:12, padding:'12px 16px', border:'1.5px solid #e2e8f4', minWidth:190 }}>
              <div style={{ fontSize:12.5, fontWeight:800 }}>{a.type === 'credit_card' ? '💳' : '🏦'} {a.name}</div>
              <div style={{ fontSize:11, opacity:0.85, marginTop:4, lineHeight:1.6 }}>
                {a.lastBalance != null && <>{a.type === 'credit_card' ? 'Saldo devedor' : 'Saldo'} (último extrato): <b>${Number(a.lastBalance).toFixed(2)}</b><br/></>}
                Para revisar: <b style={{ color: accountFilter===a.id ? '#ffd9b0' : '#c06010' }}>{a.forReview}</b> · No registro: <b>{a.inRegister}</b>
              </div>
              <button onClick={e => {
                  e.stopPropagation()
                  setEditAcc(a); setEaName(a.name); setEaType(a.type || 'checking')
                  setEaMoveTo(''); setEaPass(''); setEaReason(''); setEaErr('')
                }}
                style={{ marginTop:6, background:'none', border:'none', padding:0, cursor:'pointer',
                  fontSize:11, fontWeight:800, color: accountFilter===a.id ? '#ffd9b0' : '#2D3278' }}>
                ✏️ Editar conta
              </button>
            </div>
          ))}
        </div>
      </>)}

      </>)}

      {view === 'reports' && (<>
      {/* P&L + Excedente */}
      <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(300px, 1fr))', gap:12, marginBottom:14 }}>
        <div style={{ background:'#fff', borderRadius:12, padding:'14px 16px', border:'1px solid #e2e8f4' }}>
          <div style={{ fontSize:13, fontWeight:700, color:'#0f2340', marginBottom:8 }}>📑 Relatórios</div>
          <div style={{ marginBottom:8 }}>
            {/* O mesmo seletor do portal e do Financeiro (lib/periodo-relatorio.ts) */}
            <SeletorPeriodo valor={periodo} onChange={mudarPeriodo} compacto />
          </div>
          <div style={{ display:'flex', gap:8, flexWrap:'wrap' }}>
            <button onClick={openPnl} disabled={!periodoOk} style={btn('#2D3278', !periodoOk)}>📈 P&L</button>
            <button onClick={() => window.open(`/api/bookkeeping/balance-sheet?clientId=${clientId}&asOf=${periodo.ate}&from=${periodo.de}`, '_blank')}
              disabled={!periodoOk} style={btn('#0a6a8a', !periodoOk)}>🏦 Balance Sheet</button>
            <button onClick={() => window.open(`/api/bookkeeping/vendors?clientId=${clientId}&from=${periodo.de}&to=${periodo.ate}&report=vendors`, '_blank')}
              disabled={!periodoOk} style={btn('#5a1a8a', !periodoOk)}>🏪 Fornecedores</button>
            {/* from/to e não year: o 1099 sai do ano do FIM do mesmo jeito, e o
                Voltar do relatório volta a este período (não ao ano inteiro) */}
            <button onClick={() => window.open(`/api/bookkeeping/vendors?clientId=${clientId}&from=${periodo.de}&to=${periodo.ate}&report=1099`, '_blank')}
              disabled={!periodoOk} style={btn('#8a4a0a', !periodoOk)}>📋 1099 · {anoDoPeriodo}</button>
          </div>
          <div style={{ fontSize:11.5, color:'#6a7a9a', marginTop:8 }}>
            Balance Sheet em {fmtDate(periodo.ate)} · 1099 e contagem do contrato por ano-calendário ({anoDoPeriodo})
          </div>
        </div>
        <div style={{ background:'#fff', borderRadius:12, padding:'14px 16px', border:'1px solid #e2e8f4' }}>
          <div style={{ fontSize:13, fontWeight:700, color:'#0f2340', marginBottom:8 }}>
            🧮 Total de transações do ano — {anoDoPeriodo} (todos os bancos)
          </div>
          {!ovData ? (
            <span style={{ fontSize:12.5, color:'#9aaab0' }}>{ovBusy ? 'Contando…' : '—'}</span>
          ) : ovData.erro ? (
            <span style={{ fontSize:12.5, color:'#b42318', fontWeight:600 }}>⚠ {ovData.erro}</span>
          ) : (
            <div style={{ display:'flex', gap:10, flexWrap:'wrap', alignItems:'center' }}>
              <span style={{ fontSize:22, fontWeight:800, color:'#2D3278' }}>{ovData.totalDoAno}</span>
              {ovData.franquia != null ? (
                <span style={{ fontSize:12.5, fontWeight:600, color: ovData.excedente > 0 ? '#c06010' : '#1a6b4a' }}>
                  lançamentos no ano
                  <span style={{ color:'#8a9ab0', fontWeight:400 }}>
                    {' · '}contrato: {ovData.incluidasPorMes}/mês × {ovData.meses} {ovData.meses === 1 ? 'mês' : 'meses'} = {ovData.franquia}
                    {ovData.desde ? ` (vigência desde ${fmtDate(ovData.desde)}: ${ovData.total} lançamentos)` : ''}
                    {ovData.excedente > 0
                      ? ` · ${ovData.excedente} acima da franquia ≈ $${Number(ovData.valor).toFixed(2)}`
                      : ' ✓ dentro da franquia'}
                    {ovData.parcial ? ' · ano em curso, número parcial' : ''}
                  </span>
                  {ovData.excedente > 0 && (
                    <div style={{ fontSize:11.5, color:'#8a6a3a', fontWeight:400, marginTop:4 }}>
                      Cobrar excedente é pelo Financeiro, com uma fatura — não há cobrança automática daqui.
                    </div>
                  )}
                </span>
              ) : (
                <span style={{ fontSize:12, color:'#9aaab0' }}>
                  {ovData.hasPlan
                    ? 'transações no ano (o contrato não limita transações — só contagem)'
                    : 'transações no ano (sem contrato de bookkeeping ativo — só contagem)'}
                </span>
              )}
            </div>
          )}
        </div>
      </div>

      </>)}

      {/* Painel de regras */}
      {view === 'rules' && (
        <div style={{ background:'#fff', borderRadius:14, padding:20, border:'2px solid #1a6b4a', marginBottom:14 }}>
          <div style={{ display:'flex', alignItems:'center', gap:12, flexWrap:'wrap' }}>
            <h3 style={{ fontFamily:'Georgia,serif', fontSize:15, color:'#0f2340', margin:'0 0 4px' }}>⚙️ Regras de categorização</h3>
            {rules.some(r => !r.payee || !String(r.payee).trim()) && (
              <button onClick={async () => {
                const n = rules.filter(r => !r.payee || !String(r.payee).trim()).length
                if (!confirm(`Excluir de uma vez as ${n} regra(s) sem payee? Elas serão removidas — as transações já processadas não mudam; recategorize com regras novas (com payee).`)) return
                const r2 = await fetch(`/api/bookkeeping/rules?mode=no_payee&clientId=${clientId}`, { method:'DELETE' }).then(x => x.json())
                setMsg(r2.ok ? `🧹 ${r2.deleted} regra(s) sem payee excluída(s).` : `Erro: ${r2.error}`)
                loadRules()
              }}
                style={{ marginLeft:'auto', padding:'7px 14px', background:'#fee2e2', color:'#b02020', border:'none', borderRadius:8, fontSize:12.5, fontWeight:700, cursor:'pointer' }}>
                🧹 Excluir todas sem payee ({rules.filter(r => !r.payee || !String(r.payee).trim()).length})
              </button>
            )}
          </div>
          <p style={{ fontSize:12, color:'#6a7a9a', margin:'0 0 14px' }}>
            Regras têm prioridade sobre a IA. Formato QuickBooks: nome + direção + condições (descrição e/ou valor) + payee + categoria.
          </p>

          {/* Form nova regra */}
          <div style={{ background:'#f8faff', borderRadius:10, padding:14, marginBottom:14 }}>
            <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(150px, 1fr))', gap:10, marginBottom:10 }}>
              <div>
                <label style={{ display:'block', fontSize:11, fontWeight:700, color:'#6a7a9a', marginBottom:3 }}>Nome da regra *</label>
                <input value={rName} onChange={e => setRName(e.target.value)} placeholder="Ex.: Pagamentos Paulo"
                  style={{ width:'100%', padding:'7px 10px', border:'1.5px solid #e2e8f4', borderRadius:8, fontSize:13, outline:'none' }} />
              </div>
              <div>
                <label style={{ display:'block', fontSize:11, fontWeight:700, color:'#6a7a9a', marginBottom:3 }}>Aplica a</label>
                <select value={rDirection} onChange={e => setRDirection(e.target.value)} style={{ ...sel, width:'100%' }}>
                  <option value="out">💸 Money Out (saídas)</option>
                  <option value="in">💰 Money In (entradas)</option>
                  <option value="both">↔️ Ambos</option>
                </select>
              </div>
              <div>
                <label style={{ display:'block', fontSize:11, fontWeight:700, color:'#6a7a9a', marginBottom:3 }}>Escopo</label>
                <select value={rScope} onChange={e => { setRScope(e.target.value); if (e.target.value === 'global') setRAccount('') }}
                  disabled={businessKind === 'nonprofit'} style={{ ...sel, width:'100%' }}>
                  <option value="client">Só este cliente</option>
                  {businessKind !== 'nonprofit' && <option value="global">Todos os clientes</option>}
                </select>
                {businessKind === 'nonprofit' && (
                  <div style={{ fontSize:10.5, color:'#5a1a8a', marginTop:3, fontWeight:700 }}>
                    Organização sem fins lucrativos — regras valem só para ela.
                  </div>
                )}
              </div>
              <div>
                <label style={{ display:'block', fontSize:11, fontWeight:700, color:'#6a7a9a', marginBottom:3 }}>
                  Conta / fundo
                </label>
                <select value={rAccount} onChange={e => setRAccount(e.target.value)}
                  disabled={rScope === 'global'} style={{ ...sel, width:'100%' }}>
                  <option value="">Todas as contas deste cliente</option>
                  {accounts.map(a => <option key={a.id} value={a.id}>{a.name}</option>)}
                </select>
                {rAccount && (
                  <div style={{ fontSize:10.5, color:'#1a6b4a', marginTop:3, fontWeight:700 }}>
                    Vale só nesta conta — a mesma loja pode ter outra categoria em outro fundo.
                  </div>
                )}
              </div>
            </div>
            <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(150px, 1fr))', gap:10, marginBottom:10 }}>
              <div>
                <label style={{ display:'block', fontSize:11, fontWeight:700, color:'#6a7a9a', marginBottom:3 }}>Se descrição…</label>
                <select value={rMatchType} onChange={e => setRMatchType(e.target.value)} style={{ ...sel, width:'100%' }}>
                  <option value="contains">contém</option>
                  <option value="starts_with">começa com</option>
                </select>
              </div>
              <div>
                <label style={{ display:'block', fontSize:11, fontWeight:700, color:'#6a7a9a', marginBottom:3 }}>Se a descrição contém… (qualquer linha ativa a regra)</label>
                {linesOf(rPattern).map((ln, i) => (
                  <div key={i} style={{ display:'flex', gap:6, marginBottom:6 }}>
                    <input value={ln} onChange={e => setRPattern(setLineIn(rPattern, i, e.target.value))}
                      placeholder={i === 0 ? 'ex.: amazon' : 'ex.: amzn'}
                      style={{ flex:1, padding:'7px 10px', border:'1.5px solid #e2e8f4', borderRadius:8, fontSize:13, outline:'none' }} />
                    {linesOf(rPattern).length > 1 && (
                      <button onClick={() => setRPattern(removeLineFrom(rPattern, i))}
                        style={{ background:'#fee2e2', color:'#b02020', border:'none', borderRadius:8, padding:'0 10px', fontSize:14, fontWeight:800, cursor:'pointer' }}>✕</button>
                    )}
                  </div>
                ))}
                <button onClick={() => setRPattern(addLineTo(rPattern))}
                  style={{ background:'#f0f4ff', color:'#2D3278', border:'1.5px dashed #2D327850', borderRadius:8, padding:'6px 12px', fontSize:12, fontWeight:700, cursor:'pointer' }}>
                  ➕ Adicionar linha
                </button>
              </div>
              <div>
                <label style={{ display:'block', fontSize:11, fontWeight:700, color:'#6a7a9a', marginBottom:3 }}>E valor… (opcional)</label>
                <select value={rAmountOp} onChange={e => setRAmountOp(e.target.value)} style={{ ...sel, width:'100%' }}>
                  <option value="">— sem condição —</option>
                  <option value="gt">maior que</option>
                  <option value="lt">menor que</option>
                  <option value="eq">igual a</option>
                </select>
              </div>
              <div>
                <label style={{ display:'block', fontSize:11, fontWeight:700, color:'#6a7a9a', marginBottom:3 }}>Valor ($)</label>
                <input type="number" value={rAmountVal} onChange={e => setRAmountVal(e.target.value)} disabled={!rAmountOp}
                  style={{ width:'100%', padding:'7px 10px', border:'1.5px solid #e2e8f4', borderRadius:8, fontSize:13, outline:'none', background: rAmountOp ? '#fff' : '#f0f4fa' }} />
              </div>
            </div>
            <div style={{ display:'grid', gridTemplateColumns:'repeat(auto-fit, minmax(170px, 1fr))', gap:10, marginBottom:12 }}>
              <div>
                <label style={{ display:'block', fontSize:11, fontWeight:700, color:'#6a7a9a', marginBottom:3 }}>Então: Payee *</label>
                <input value={rPayee} onChange={e => setRPayee(e.target.value)} list="payee-list" placeholder="Escolher ou criar"
                  style={{ width:'100%', padding:'7px 10px', border:'1.5px solid #e2e8f4', borderRadius:8, fontSize:13, outline:'none' }} />
                <datalist id="payee-list">
                  {payeeRegistry.map(p2 => <option key={p2.name} value={p2.name}>{p2.type === 'customer' ? '💰 Customer' : '🏪 Vendor'}</option>)}
                  {Array.from(new Set(txs.map(t => t.payee).filter(Boolean)))
                    .filter(n => !payeeRegistry.some(p2 => p2.name === n))
                    .map(p2 => <option key={p2 as string} value={p2 as string} />)}
                </datalist>
              </div>
              <div>
                <label style={{ display:'block', fontSize:11, fontWeight:700, color:'#6a7a9a', marginBottom:3 }}>Tipo do payee</label>
                <select value={rPayeeType} onChange={e => setRPayeeType(e.target.value)} style={{ ...sel, width:'100%' }}>
                  <option value="vendor">🏪 Vendor (fornecedor)</option>
                  <option value="customer">💰 Customer (cliente)</option>
                </select>
              </div>
              <div>
                <label style={{ display:'block', fontSize:11, fontWeight:700, color:'#6a7a9a', marginBottom:3 }}>Categoria *</label>
                <select value={rCategory}
                  onChange={e => { if (e.target.value === '__new__') { setNewCatOpen(true); return } setRCategory(e.target.value) }}
                  style={{ ...sel, width:'100%' }}>
                  <option value="">— escolher —</option>
                  {GROUP_ORDER.filter(g => categories.some(c => c.kind === g)).map(g => (
                    <optgroup key={g} label={GROUP_LABEL[g]}>
                      {categories.filter(c => c.kind === g)
                        .sort((a, b) => a.name.localeCompare(b.name))
                        .map(c =>
                        <option key={c.name} value={c.name}>{c.name.includes(':') ? `\u00A0\u00A0\u21B3 ${c.name.split(': ')[1]}` : c.name}</option>)}
                    </optgroup>
                  ))}
                  <option value="__new__">➕ Criar nova categoria…</option>
                </select>
              </div>
              {editRuleId && (
                <div style={{ width:'100%', background:'#fff7e0', border:'1px solid #e0c060', borderRadius:10, padding:'10px 12px', margin:'8px 0' }}>
                  <label style={{ display:'flex', alignItems:'center', gap:8, fontSize:13, fontWeight:700, color:'#6a5a10', cursor:'pointer' }}>
                    <input type="checkbox" checked={reclassOn} onChange={e => setReclassOn(e.target.checked)}
                      style={{ width:17, height:17, cursor:'pointer' }} />
                    🔒 Reclassificar também o REGISTRO (lançamentos já aprovados)
                  </label>
                  {reclassOn && (
                    <div style={{ display:'flex', gap:8, flexWrap:'wrap', marginTop:8 }}>
                      <input type="password" value={reclassPwd} onChange={e => setReclassPwd(e.target.value)}
                        placeholder="Sua senha" autoComplete="current-password"
                        style={{ flex:'1 1 140px', padding:'8px 10px', border:'1.5px solid #e0c060', borderRadius:8, fontSize:13, outline:'none' }} />
                      <input value={reclassReason} onChange={e => setReclassReason(e.target.value)}
                        placeholder="Motivo (fica registrado em auditoria)"
                        style={{ flex:'2 1 220px', padding:'8px 10px', border:'1.5px solid #e0c060', borderRadius:8, fontSize:13, outline:'none' }} />
                    </div>
                  )}
                </div>
              )}
              <div style={{ display:'flex', alignItems:'flex-end', gap:8 }}>
                <button onClick={createRule} style={btn(editRuleId ? '#2D3278' : '#1a6b4a')}>
                  {editRuleId ? '💾 Salvar alterações' : '✓ Criar regra'}
                </button>
                {editRuleId && (
                  <button onClick={() => { setEditRuleId(null); setRName(''); setRPattern(''); setRAmountOp(''); setRAmountVal(''); setRPayee(''); setRCategory(''); setRAccount('') }}
                    style={{ padding:'9px 14px', background:'#fff', color:'#6a7a9a', border:'1.5px solid #e2e8f4', borderRadius:8, fontSize:13, fontWeight:700, cursor:'pointer' }}>
                    Cancelar edição
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Busca de regras */}
          <input value={ruleSearch} onChange={e => setRuleSearch(e.target.value)}
            placeholder="🔍 Buscar regra por nome, texto, payee ou categoria…"
            style={{ width:'100%', padding:'10px 14px', border:'1.5px solid #e2e8f4', borderRadius:10, fontSize:14, outline:'none', marginBottom:10 }} />

          {/* Lista de regras */}
          <div style={{ display:'flex', flexDirection:'column', gap:6, maxHeight:340, overflow:'auto' }}>
            {rules.filter(r => {
              const q2 = ruleSearch.trim().toLowerCase()
              if (!q2) return true
              return [r.name, r.pattern, r.payee, r.category].some(f => f && String(f).toLowerCase().includes(q2))
            }).map(r => (
              <div key={r.id} style={{ display:'flex', alignItems:'center', gap:10, padding:'8px 12px', background:'#f8faff', borderRadius:8, fontSize:12.5, flexWrap:'wrap' }}>
                <span style={{ fontWeight:700, color:'#0f2340' }}>{r.name || r.pattern}</span>
                <span style={{ color:'#6a7a9a' }}>
                  {r.direction === 'in' ? '💰 In' : r.direction === 'out' ? '💸 Out' : '↔️'}
                  {r.pattern && ` · "${r.pattern}"`}
                  {r.amount_op && ` · ${r.amount_op === 'gt' ? '>' : r.amount_op === 'lt' ? '<' : '='} $${Number(r.amount_value).toFixed(2)}`}
                  {r.payee && ` · → ${r.payee}`}
                  {` · ${r.category}`}
                </span>
                <span style={{ fontSize:10.5, padding:'1px 8px', borderRadius:12, background: r.client_id ? '#2D327815' : '#5a1a8a15', color: r.client_id ? '#2D3278' : '#5a1a8a', fontWeight:700 }}>
                  {r.client_id ? 'Cliente' : 'Global'}
                </span>
                {r.generica && (
                  <span title="O texto é só jargão do banco e casa com quase todo lançamento. Edite e use o nome do comerciante."
                    style={{ fontSize:10.5, padding:'1px 8px', borderRadius:12, background:'#fee2e2', color:'#b02020', fontWeight:700 }}>
                    ⚠️ texto genérico — casa com tudo
                  </span>
                )}
                <button onClick={() => {
                    setEditRuleId(r.id)
                    setRName(r.name || ''); setRDirection(r.direction || 'both')
                    setRPattern(r.pattern || ''); setRMatchType(r.match_type || 'contains')
                    setRAmountOp(r.amount_op || ''); setRAmountVal(r.amount_value != null ? String(r.amount_value) : '')
                    setRPayee(r.payee || ''); setRCategory(r.category || '')
                    setRScope(r.client_id ? 'client' : 'global')
    setRAccount(r.account_id || '')
                  }}
                  style={{ marginLeft:'auto', background:'none', border:'none', color:'#2D3278', cursor:'pointer', fontSize:13, fontWeight:700 }}>✏️ Editar</button>
                <button onClick={() => deleteRule(r.id)}
                  style={{ background:'none', border:'none', color:'#b02020', cursor:'pointer', fontSize:13, fontWeight:700 }}>✕</button>
              </div>
            ))}
            {rules.length === 0 && <p style={{ fontSize:12.5, color:'#9aaab0' }}>Nenhuma regra ainda.</p>}
            {rules.length > 0 && ruleSearch.trim() && rules.filter(r => {
              const q2 = ruleSearch.trim().toLowerCase()
              return [r.name, r.pattern, r.payee, r.category].some(f => f && String(f).toLowerCase().includes(q2))
            }).length === 0 && <p style={{ fontSize:12.5, color:'#9aaab0' }}>Nenhuma regra corresponde a "{ruleSearch}".</p>}
          </div>
        </div>
      )}

      {view === 'reconcile' && (
        <ReconcileTab clientId={clientId} accounts={accounts} />
      )}

      {view === 'bens' && <BensDoCliente clientId={clientId} clientName={clientName} />}
      {view === 'diario' && <DiarioDoCliente clientId={clientId} clientName={clientName} />}

      {/* Modal: editar conta bancária */}
      {editAcc && (
        <div onClick={() => setEditAcc(null)}
          style={{ position:'fixed', inset:0, background:'rgba(15,35,64,0.55)', zIndex:320, display:'flex', alignItems:'center', justifyContent:'center', padding:16 }}>
          <div onClick={e => e.stopPropagation()}
            style={{ background:'#fff', borderRadius:16, padding:'22px 24px', maxWidth:520, width:'100%', maxHeight:'88vh', overflowY:'auto' as const }}>
            <h3 style={{ fontFamily:'Georgia,serif', fontSize:17, color:'#0f2340', margin:'0 0 4px' }}>
              ✏️ Editar conta bancária
            </h3>
            <p style={{ fontSize:12.5, color:'#6a7a9a', margin:'0 0 14px', lineHeight:1.5 }}>
              Alteração restrita a sócio e gerente. Fica registrada com seu nome, o motivo e a data.
            </p>

            <label style={{ display:'block', fontSize:11, fontWeight:800, color:'#6a7a9a', marginBottom:3 }}>Nome da conta</label>
            <input value={eaName} onChange={e => setEaName(e.target.value)} disabled={!!eaMoveTo}
              style={{ width:'100%', padding:'10px 12px', border:'1.5px solid #e2e8f4', borderRadius:9, fontSize:14, marginBottom:4, outline:'none', boxSizing:'border-box' as const }} />
            <p style={{ fontSize:11, color:'#6a7a9a', margin:'0 0 10px' }}>
              Inclua os 4 últimos dígitos (ex.: <b>Cambridge Savings ...1234</b>) — é assim que o sistema
              reconhece "transfer to/from CHK 1234".
            </p>

            <label style={{ display:'block', fontSize:11, fontWeight:800, color:'#6a7a9a', marginBottom:3 }}>Tipo</label>
            <select value={eaType} onChange={e => setEaType(e.target.value)} disabled={!!eaMoveTo}
              style={{ ...sel, width:'100%', marginBottom:12 }}>
              <option value="checking">Conta corrente</option>
              <option value="savings">Poupança</option>
              <option value="credit_card">Cartão de crédito</option>
            </select>

            <div style={{ borderTop:'1px solid #eef1f6', paddingTop:12, marginBottom:12 }}>
              <label style={{ display:'block', fontSize:11, fontWeight:800, color:'#6a7a9a', marginBottom:3 }}>
                Ou juntar com outra conta (a mesma conta cadastrada duas vezes)
              </label>
              <select value={eaMoveTo} onChange={e => setEaMoveTo(e.target.value)} style={{ ...sel, width:'100%' }}>
                <option value="">— não mover —</option>
                {accounts.filter(a => a.id !== editAcc.id).map(a =>
                  <option key={a.id} value={a.id}>{a.name}</option>)}
              </select>
              {eaMoveTo && (
                <p style={{ fontSize:12, color:'#b02020', margin:'6px 0 0', fontWeight:700, lineHeight:1.45 }}>
                  ⚠️ {avisoAntesDeJuntar(editAcc.name, accounts.find(a => a.id === eaMoveTo)?.name || 'a outra conta',
                    editAcc.forReview + editAcc.inRegister)}
                </p>
              )}
            </div>

            <label style={{ display:'block', fontSize:11, fontWeight:800, color:'#6a7a9a', marginBottom:3 }}>Motivo</label>
            <input value={eaReason} onChange={e => setEaReason(e.target.value)}
              placeholder="Ex.: número da conta digitado errado na importação"
              style={{ width:'100%', padding:'10px 12px', border:'1.5px solid #e2e8f4', borderRadius:9, fontSize:14, marginBottom:10, outline:'none', boxSizing:'border-box' as const }} />

            <label style={{ display:'block', fontSize:11, fontWeight:800, color:'#6a7a9a', marginBottom:3 }}>Sua senha</label>
            <input type="password" value={eaPass} onChange={e => setEaPass(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter') salvarConta() }}
              style={{ width:'100%', padding:'10px 12px', border:'1.5px solid #e2e8f4', borderRadius:9, fontSize:14, marginBottom:12, outline:'none', boxSizing:'border-box' as const }} />

            {eaErr && (
              <p style={{ background:'#fee2e2', color:'#b02020', padding:'9px 12px', borderRadius:9, fontSize:12.5, fontWeight:700, margin:'0 0 12px' }}>
                ⚠️ {eaErr}
              </p>
            )}

            <div style={{ display:'flex', gap:8, justifyContent:'flex-end' }}>
              <button onClick={() => setEditAcc(null)} style={btn('#6a7a9a')}>Cancelar</button>
              <button onClick={salvarConta} disabled={eaBusy} style={btn(eaMoveTo ? '#b02020' : '#1a6b4a', eaBusy)}>
                {eaBusy ? 'Salvando…' : eaMoveTo ? 'Juntar e desativar esta' : 'Salvar alterações'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: conciliar transferência entre contas */}
      {matchTx && (
        <div onClick={() => setMatchTx(null)}
          style={{ position:'fixed', inset:0, background:'rgba(15,35,64,0.55)', zIndex:300, display:'flex', alignItems:'center', justifyContent:'center', padding:16 }}>
          <div onClick={e => e.stopPropagation()}
            style={{ background:'#fff', borderRadius:16, padding:'22px 24px', maxWidth:560, width:'100%', maxHeight:'86vh', overflowY:'auto' as const }}>
            <h3 style={{ fontFamily:'Georgia,serif', fontSize:17, color:'#0f2340', margin:'0 0 6px' }}>
              🔗 Conciliar {matchTx.category === 'Credit Card Payment' ? 'pagamento de cartão' : 'transferência'}
            </h3>
            <p style={{ fontSize:13, color:'#4a5a70', margin:'0 0 14px', lineHeight:1.5 }}>
              {fmtDate(matchTx.tx_date)} · <b>{Number(matchTx.amount) < 0 ? '−' : ''}${Math.abs(Number(matchTx.amount)).toFixed(2)}</b>
              {' '}· {String(matchTx.description).slice(0, 60)}
              <br />
              Escolha a conta da outra ponta — o sistema procura o lançamento espelho (mesmo valor, sinal oposto, até 7 dias de diferença).
            </p>

            <select value={matchAcc} onChange={e => buscarMatch(e.target.value)} disabled={matchBusy}
              style={{ ...sel, width:'100%', marginBottom:12 }}>
              <option value="">— escolher a conta —</option>
              {accounts.filter(a => a.id !== (matchTx as any).account_id).map(a =>
                <option key={a.id} value={a.id}>{a.name}</option>)}
            </select>

            {matchBusy && <p style={{ fontSize:13, color:'#6a7a9a' }}>Procurando…</p>}

            {matchCand && matchCand.length === 0 && (
              <div style={{ background:'#fff7e0', border:'1px solid #e0c060', borderRadius:10, padding:'11px 14px', fontSize:12.5, color:'#6a5a10', lineHeight:1.5 }}>
                Nenhum lançamento correspondente nessa conta. Pode ser que os lançamentos dela ainda não tenham sido
                importados, ou que a data esteja fora da janela de 7 dias.
              </div>
            )}

            {matchCand && matchCand.length > 1 && (
              <>
                <div style={{ fontSize:12, fontWeight:700, color:'#6a7a9a', marginBottom:6 }}>
                  {matchCand.length} candidatos — escolha o correto:
                </div>
                {matchCand.map(c => (
                  <div key={c.id} style={{ display:'flex', alignItems:'center', gap:10, padding:'9px 11px', border:'1px solid #e2e8f4', borderRadius:10, marginBottom:6 }}>
                    <div style={{ flex:1, fontSize:12.5 }}>
                      <b>{fmtDate(c.tx_date)}</b> ({c.dias === 0 ? 'mesmo dia' : `${c.dias} dia(s)`})<br />
                      <span style={{ color:'#6a7a9a' }}>{String(c.description).slice(0, 50)}</span>
                    </div>
                    <div style={{ fontWeight:700, fontSize:13, color: Number(c.amount) < 0 ? '#b02020' : '#1a6b4a' }}>
                      {Number(c.amount) < 0 ? '−' : ''}${Math.abs(Number(c.amount)).toFixed(2)}
                    </div>
                    <button onClick={() => ligarMatch(c.id)} disabled={matchBusy} style={btn('#1a6b4a', matchBusy)}>Vincular</button>
                  </div>
                ))}
              </>
            )}

            <div style={{ marginTop:14, textAlign:'right' as const }}>
              <button onClick={() => setMatchTx(null)} style={btn('#6a7a9a')}>Fechar</button>
            </div>
          </div>
        </div>
      )}

      {/* Modal QuickBooks: só este lançamento ou regra */}
      {catDecision && (
        <div style={{ position:'fixed', inset:0, background:'rgba(15,35,64,0.5)', display:'flex',
          alignItems:'center', justifyContent:'center', zIndex:2000 }}>
          <div style={{ background:'#fff', borderRadius:16, padding:24, width:480, maxWidth:'94vw' }}>
            <h3 style={{ fontFamily:'Georgia,serif', fontSize:16, color:'#0f2340', margin:'0 0 4px' }}>
              Categorizar como "{catDecision.category}"
            </h3>
            <p style={{ fontSize:12, color:'#6a7a9a', margin:'0 0 14px' }}>
              {catDecision.tx.description.slice(0, 90)}
            </p>

            <div style={{ display:'grid', gridTemplateColumns:'1fr 1fr', gap:10, marginBottom:12 }}>
              <div>
                <label style={{ display:'block', fontSize:11, fontWeight:700, color:'#6a7a9a', marginBottom:3 }}>Payee (Vendor/Customer) *</label>
                {/* Dizia "Opcional" e a regra o exige: quem deixava em branco
                    só descobria no clique. Para "Só este lançamento" segue livre. */}
                <input value={mPayee} onChange={e => setMPayee(e.target.value)} list="payee-list" placeholder="Obrigatório para criar regra"
                  style={{ width:'100%', padding:'7px 10px', border:'1.5px solid #e2e8f4', borderRadius:8, fontSize:13, outline:'none' }} />
              </div>
              <div>
                <label style={{ display:'block', fontSize:11, fontWeight:700, color:'#6a7a9a', marginBottom:3 }}>Tipo</label>
                <select value={mPayeeType} onChange={e => setMPayeeType(e.target.value)} style={{ ...sel, width:'100%' }}>
                  <option value="vendor">🏪 Vendor</option>
                  <option value="customer">💰 Customer</option>
                </select>
              </div>
            </div>

            <div style={{ background:'#f0f9f4', border:'1.5px solid #1a6b4a40', borderRadius:10, padding:12, marginBottom:14 }}>
              <div style={{ fontSize:12.5, fontWeight:700, color:'#1a6b4a', marginBottom:6 }}>
                📐 Se criar regra: aplica a TODOS cuja descrição contém… (qualquer linha)
              </div>
              {linesOf(mPattern).map((ln, i) => (
                <div key={i} style={{ display:'flex', gap:6, marginBottom:6 }}>
                  <input value={ln} onChange={e => setMPattern(setLineIn(mPattern, i, e.target.value))}
                    placeholder={i === 0 ? 'ex.: ford credit' : 'outra variação'}
                    style={{ flex:1, padding:'7px 10px', border:'1.5px solid #e2e8f4', borderRadius:8, fontSize:13, outline:'none' }} />
                  {linesOf(mPattern).length > 1 && (
                    <button onClick={() => setMPattern(removeLineFrom(mPattern, i))}
                      style={{ background:'#fee2e2', color:'#b02020', border:'none', borderRadius:8, padding:'0 10px', fontSize:14, fontWeight:800, cursor:'pointer' }}>✕</button>
                  )}
                </div>
              ))}
              <button onClick={() => setMPattern(addLineTo(mPattern))}
                style={{ background:'#fff', color:'#1a6b4a', border:'1.5px dashed #1a6b4a70', borderRadius:8, padding:'6px 12px', fontSize:12, fontWeight:700, cursor:'pointer', marginBottom:8 }}>
                ➕ Adicionar linha
              </button>
              <div style={{ fontSize:11.5, color:'#4a5a70', background:'#f0f4ff', border:'1px solid #2D327825',
                borderRadius:8, padding:'8px 11px', lineHeight:1.45 }}>
                🔒 A regra vale <b>somente para este cliente</b>. Regras que valem para todos são
                mantidas em <b>Plano de contas → Regras gerais</b>.
              </div>
            </div>

            {mErr && (
              <p style={{ fontSize:13, fontWeight:700, color:'#b02020', background:'#fee2e2', borderRadius:8, padding:'9px 12px', margin:'0 0 12px' }}>
                ⚠️ {mErr}
              </p>
            )}
            <div style={{ display:'flex', gap:8, justifyContent:'flex-end', flexWrap:'wrap' }}>
              <button onClick={() => setCatDecision(null)}
                style={{ padding:'9px 14px', background:'#fff', color:'#6a7a9a', border:'1.5px solid #e2e8f4', borderRadius:8, fontSize:13, fontWeight:700, cursor:'pointer' }}>
                Cancelar
              </button>
              <button onClick={applyOnlyThis} disabled={salvandoRegra} style={btn('#6a7a9a', salvandoRegra)}>
                Só este lançamento
              </button>
              <button onClick={applyAsRule} disabled={salvandoRegra} style={btn('#1a6b4a', salvandoRegra)}>
                {salvandoRegra ? '⏳ Gravando…' : '📐 Criar regra (aplica a todos)'}
              </button>
            </div>
          </div>
        </div>
      )}

      {newCatOpen && (
          <span style={{ display:'inline-flex', gap:6, alignItems:'center' }}>
            <input value={newCatName} onChange={e => setNewCatName(e.target.value)} placeholder="Nome da categoria"
              style={{ padding:'7px 11px', border:'1.5px solid #e2e8f4', borderRadius:8, fontSize:13, outline:'none', width:170 }} />
            <select value={newCatKind} onChange={e => setNewCatKind(e.target.value)} style={sel}>
              <option value="income">Income</option>
              <option value="cogs">Cost of Goods</option>
              <option value="expense">Expense</option>
              <option value="other_income">Other Income</option>
              <option value="other_expense">Other Expense</option>
              <option value="liability">Liability</option>
              <option value="asset">Asset</option>
              <option value="non_pnl">Fora do P&L</option>
            </select>
            <label style={{ display:'flex', alignItems:'center', gap:6, fontSize:13, fontWeight:600, color:'#0f2340', cursor:'pointer', whiteSpace:'nowrap' as const }}>
              <input type="checkbox" checked={newCatIsSub}
                onChange={e => { setNewCatIsSub(e.target.checked); if (!e.target.checked) setNewCatParent('') }}
                style={{ width:17, height:17, cursor:'pointer' }} />
              Sub-account
            </label>
            {newCatIsSub && (
              <select value={newCatParent} onChange={e => setNewCatParent(e.target.value)} style={sel}>
                <option value="">— escolher a conta mãe —</option>
                {categories.filter(c => c.kind === newCatKind && !c.name.includes(':')).map(c =>
                  <option key={c.name} value={c.name}>{c.name}</option>)}
              </select>
            )}
            <button onClick={createCategory} style={btn('#1a6b4a')}>✓ Criar</button>
          </span>
        )}

      {(view === 'banking' || view === 'register') && (<>
      {/* Filtros */}
      <div style={{ display:'flex', gap:10, marginBottom:12, flexWrap:'wrap' }}>
        <button onClick={() => categorize('rules')} disabled={categorizing} style={btn('#2D3278', categorizing)}>
          {categorizing ? 'Aplicando…' : '📐 Aplicar regras'}
        </button>
        <button onClick={() => { if (confirm('Pedir sugestões da IA para os lançamentos SEM regra? As sugestões ficam nas Reconhecidas aguardando sua aprovação — nada entra no registro sozinho.')) categorize('ai') }}
          disabled={categorizing} style={btn('#5a6a7a', categorizing)}>
          🤖 Sugerir com IA (opcional)
        </button>
        <button onClick={() => setNewCatOpen(o => !o)} style={btn('#6a7a9a')}>
          + Nova categoria
        </button>
        <button onClick={() => setManualOpen(o => !o)} style={btn('#c06010')}>
          ✍️ Inserir manualmente
        </button>
        {plaidItems.length > 0 && (
          <button onClick={syncPlaid} disabled={plaidBusy} style={btn('#0a6a8a', plaidBusy)}>
            {plaidBusy ? 'Sincronizando…' : `🔄 Sincronizar Plaid (${plaidItems.length})`}
          </button>
        )}

      </div>

      {manualOpen && (
        <div style={{ background:'#fff', border:'1.5px solid #c06010', borderRadius:14, padding:'16px 18px', marginBottom:14 }}>
          <div style={{ fontSize:13.5, fontWeight:800, color:'#c06010', marginBottom:4 }}>
            ✍️ Inserir lançamento manualmente
          </div>
          <p style={{ fontSize:12.5, color:'#6a7a9a', margin:'0 0 12px', lineHeight:1.5 }}>
            Para o que existe de verdade mas não veio no extrato — cheque não compensado, dinheiro em
            espécie, ajuste de conciliação. Entra <b>direto no registro</b>, marcado como manual.
            Permitido a sócio e gerente, com confirmação de senha.
          </p>
          <div style={{ display:'flex', gap:9, flexWrap:'wrap', alignItems:'center' }}>
            <select value={manBanco} onChange={e => setManBanco(e.target.value)} style={{ ...sel, minWidth:190, cursor:'pointer' }}>
              <option value="">— conta bancária —</option>
              {accounts.map(a2 => <option key={a2.id} value={a2.id}>{a2.name}</option>)}
            </select>
            <input type="date" value={manData} onChange={e => setManData(e.target.value)}
              style={{ padding:'9px 11px', border:'1.5px solid #e2e8f4', borderRadius:9, fontSize:13.5, outline:'none' }} />
            <input value={manDesc} onChange={e => setManDesc(e.target.value)} placeholder="Descrição"
              style={{ padding:'9px 11px', border:'1.5px solid #e2e8f4', borderRadius:9, fontSize:13.5, outline:'none', flex:'2 1 200px' }} />
            <select value={manSentido} onChange={e => setManSentido(e.target.value)} style={{ ...sel, cursor:'pointer' }}>
              <option value="out">Saída</option>
              <option value="in">Entrada</option>
            </select>
            <input type="number" step="0.01" value={manValor} onChange={e => setManValor(e.target.value)}
              placeholder="0.00"
              style={{ padding:'9px 11px', border:'1.5px solid #e2e8f4', borderRadius:9, fontSize:13.5, outline:'none', width:120 }} />
            <select value={manConta} onChange={e => setManConta(e.target.value)} style={{ ...sel, minWidth:190, cursor:'pointer' }}>
              <option value="">— conta contábil —</option>
              {categories.map(c => <option key={c.name} value={c.name}>{c.name}</option>)}
            </select>
            <input value={manPayee} onChange={e => setManPayee(e.target.value)} placeholder="Payee (opcional)"
              style={{ padding:'9px 11px', border:'1.5px solid #e2e8f4', borderRadius:9, fontSize:13.5, outline:'none', flex:'1 1 140px' }} />
            <input type="password" value={manSenha} onChange={e => setManSenha(e.target.value)} placeholder="Sua senha"
              onKeyDown={e => { if (e.key === 'Enter') lancarManual() }}
              style={{ padding:'9px 11px', border:'1.5px solid #c06010', borderRadius:9, fontSize:13.5, outline:'none', width:150 }} />
            <button onClick={lancarManual} disabled={manBusy} style={btn('#1a6b4a', manBusy)}>
              {manBusy ? 'Lançando…' : 'Lançar'}
            </button>
            <button onClick={() => setManualOpen(false)} style={btn('#6a7a9a')}>Cancelar</button>
          </div>
        </div>
      )}

      {/* Abas de revisão (Banking) / cabeçalho do Registro */}
      {view === 'register' && (
        <div style={{ padding:'12px 4px', fontSize:13.5, color:'#4a5a70' }}>
          📖 <b>Bank Register</b> — lançamentos aprovados nos livros ({counts.register}). Aqui você pode
          <b> editar categoria/payee</b> (vira "revisado"), <b>↩️ reabrir</b> para a revisão do Banking, ou <b>🚫 anular</b>.
        </div>
      )}
      {view === 'banking' && (
      <div style={{ display:'flex', gap:4, marginBottom:0, borderBottom:'2px solid #e2e8f4', flexWrap:'wrap' }}>
        {([
          ['recognized', `🔵 Reconhecidas (${counts.recognized})`],
          ['unrecognized', `🟠 Não reconhecidas (${counts.unrecognized})`],
          ['excluded', `🚫 Excluídas (${counts.excluded})`],
        ] as const).map(([k, label]) => (
          <button key={k} onClick={() => { setTab(k); setSelected(new Set()) }}
            style={{ padding:'10px 16px', background:'none', border:'none', cursor:'pointer',
              fontSize:13, fontWeight:700, color: tab===k ? '#2D3278' : '#8a9ab0',
              borderBottom: tab===k ? '3px solid #F47B20' : '3px solid transparent', marginBottom:-2 }}>
            {label}
          </button>
        ))}
      </div>
      )}

      {/* Ações em massa */}
      {selected.size > 0 && (
        <div style={{ display:'flex', gap:8, alignItems:'center', padding:'10px 14px', background:'#f0f4ff', borderRadius:'0 0 10px 10px', marginBottom:10, flexWrap:'wrap' }}>
          <span style={{ fontSize:13, fontWeight:700, color:'#2D3278' }}>{selected.size} selecionada(s):</span>
          {view === 'banking' && (tab === 'recognized' || tab === 'unrecognized') && (
            <button onClick={() => bulkAction(Array.from(selected), 'approve')} style={btn('#1a6b4a')}>✓ Aprovar → registro</button>
          )}
          {view === 'banking' && tab === 'recognized' && (
            <button onClick={() => bulkAction(Array.from(selected), 'unmatch')} style={btn('#c06010')}>↩️ Não aceitar</button>
          )}
          {view === 'register' && (
            <button onClick={() => bulkAction(Array.from(selected), 'reopen')} style={btn('#c06010')}>↩️ Reabrir p/ revisão</button>
          )}
          {(view === 'register' || tab !== 'excluded') && (
            <button onClick={() => bulkAction(Array.from(selected), 'exclude')} style={btn('#b02020')}>🚫 {view === 'register' ? 'Anular (void)' : 'Excluir'}</button>
          )}
          {view === 'banking' && tab === 'excluded' && (
            <button onClick={() => bulkAction(Array.from(selected), 'restore')} style={btn('#6a7a9a')}>♻️ Restaurar</button>
          )}
        </div>
      )}

      {/* A aba tem mais do que a lista traz: dizer, nunca esconder. */}
      {!loading && avisoDaAba && (view === 'banking' || view === 'register') && (
        <div style={{ margin:'10px 0', padding:'10px 14px', borderRadius:10, background:'#fff7e0', border:'1px solid #e0c060',
          color:'#6a5a10', fontSize:12.5, lineHeight:1.5 }}>
          ⚠️ {avisoDaAba}
        </div>
      )}

      {/* Lista */}
      {loading ? <p style={{ color:'#6a7a9a', fontSize:13 }}>Carregando…</p> :
       tabTxs.length === 0 ? (
        <div style={{ background:'#fff', borderRadius:14, padding:40, border:'1px solid #e2e8f4', textAlign:'center', color:'#9aaab0' }}>
          <div style={{ fontSize:32, marginBottom:8 }}>📊</div>
          <div style={{ fontSize:13 }}>Nada nesta aba.</div>
        </div>
      ) : (
        <div style={{ background:'#fff', borderRadius:14, border:'1px solid #e2e8f4', overflow:'auto' }}>
          <table style={{ width:'100%', borderCollapse:'collapse', minWidth:760 }}>
            <thead><tr style={{ background:'#f8faff' }}>
              <th style={{ padding:'9px 8px', borderBottom:'1px solid #e2e8f4', width:34 }}>
                <input type="checkbox"
                  checked={tabTxs.length > 0 && tabTxs.every(t => selected.has(t.id))}
                  onChange={e => setSelected(e.target.checked ? new Set(tabTxs.map(t => t.id)) : new Set())}
                  style={{ width:17, height:17, cursor:'pointer' }} />
              </th>
              {([['Data','tx_date'],['Descrição','description'],['Payee',''],['Valor','amount'],['Categoria',''],['Ação','']] as const).map(([h, f]) =>
                <th key={h}
                  onClick={f ? () => toggleSort(f as any) : undefined}
                  style={{ padding:'9px 14px', textAlign:'left', fontSize:11, fontWeight:700,
                    color: f && sortField === f ? '#2D3278' : '#6a7a9a',
                    textTransform:'uppercase' as const, borderBottom:'1px solid #e2e8f4',
                    cursor: f ? 'pointer' : 'default', userSelect:'none' as const, whiteSpace:'nowrap' as const }}>
                  {h}{f && sortField === f ? (sortDir === 'asc' ? ' ▲' : ' ▼') : ''}
                </th>)}
            </tr></thead>
            <tbody>
              {tabTxs.map(t => (
                <tr key={t.id} style={{ borderBottom:'1px solid #f0f4fa', background: selected.has(t.id) ? '#f0f4ff' : undefined }}>
                  <td style={{ verticalAlign:'top' as const, padding:'8px 8px' }}>
                    <input type="checkbox" checked={selected.has(t.id)} onChange={() => toggleSel(t.id)}
                      style={{ width:17, height:17, cursor:'pointer' }} />
                  </td>
                  <td style={{ verticalAlign:'top' as const, padding:'8px 14px', fontSize:12.5, color:'#3a4a5a', whiteSpace:'nowrap' as const }}>
                    {fmtDate(t.tx_date)}
                  </td>
                  <td style={{ verticalAlign:'top' as const, padding:'8px 14px', fontSize:12.5, color:'#1a2a3a', maxWidth:320 }}>
                    {t.description}
                    {(() => {
                      // A conta de HOJE, nunca o rótulo gravado na importação, que não
                      // acompanha renomear nem juntar (contaNaLinha, lib/lista-de-lancamentos.ts).
                      const conta = contaNaLinha(t, accounts, accountFilter)
                      return conta ? <div style={{ fontSize:10.5, color:'#9aaab0' }}>{conta}</div> : null
                    })()}
                  </td>
                  <td style={{ verticalAlign:'top' as const, padding:'8px 10px' }}>
                    <PayeeCell value={t.payee || ''} amount={Number(t.amount)}
                      registry={payeeRegistry}
                      onSave={(name, type) => setTxPayee(t.id, name, type)} />
                  </td>
                  <td style={{ verticalAlign:'top' as const, padding:'8px 14px', fontSize:13, fontWeight:700, whiteSpace:'nowrap' as const,
                    color: t.amount < 0 ? '#b02020' : '#1a6b4a' }}>
                    {money(Number(t.amount))}
                  </td>
                  <td style={{ verticalAlign:'top' as const, padding:'8px 14px', fontSize:12 }}>
                    <select value={t.category || ''}
                      onChange={e => {
                        if (e.target.value === '__new__') {
                          setNewCatRow(t.id); setNewCatName(''); setNewCatParent('')
                          setNewCatIsSub(false); setNewCatKind(Number(t.amount) > 0 ? 'income' : 'expense')
                          return
                        }
                        if (e.target.value.startsWith('__acct__:')) {
                          transferirPara(t, e.target.value.slice(9)); return
                        }
                        // Escolheu na lista: a sugestão cumpriu o papel.
                        setSugestoes(prev => { const n = { ...prev }; delete n[t.id]; return n })
                        setTxCategory(t, e.target.value)
                      }}
                      style={{ padding:'4px 8px', border:'1.5px solid #e2e8f4', borderRadius:7, fontSize:11.5,
                        fontWeight:600, color: t.category ? '#2D3278' : '#9aaab0', outline:'none', cursor:'pointer',
                        background: t.status === 'pending' && t.category ? '#fff7e0' : '#fff', maxWidth:180 }}>
                      <option value="" disabled>— escolher —</option>
                      {GROUP_ORDER.filter(g => categories.some(c => c.kind === g)).map(g => (
                        <optgroup key={g} label={GROUP_LABEL[g]}>
                          {categories.filter(c => c.kind === g)
                            .sort((a, b) => a.name.localeCompare(b.name))
                            .map(c =>
                            <option key={c.name} value={c.name}>{c.name.includes(':') ? `\u00A0\u00A0\u21B3 ${c.name.split(': ')[1]}` : c.name}</option>)}
                        </optgroup>
                      ))}
                      {accounts.filter(a => a.id !== (t as any).account_id).length > 0 && (
                        <optgroup label="🔁 Transferência entre contas">
                          {accounts.filter(a => a.id !== (t as any).account_id).map(a => (
                            <option key={a.id} value={`__acct__:${a.id}`}>
                              {Number(t.amount) < 0 ? 'Para: ' : 'De: '}{a.name}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      <option value="__new__">➕ Criar nova categoria…</option>
                    </select>
                    {/* Sugestão do payee: as contas que ele já usou. NADA foi
                        gravado — antes a última era aplicada sozinha, e para o
                        payee com contas variadas isso errava sempre.

                        A sugestão é uma FAIXA, não um painel. O campo da conta
                        é o <select> acima, que tem TODAS as contas e o "➕ Criar
                        nova categoria…". A primeira versão desenhava um quadro
                        de 250×260 dentro da célula: a linha passava de 40 para
                        330px de altura e o select, centralizado nessa altura,
                        subia para junto da linha DE CIMA — quem lança perdia de
                        vista onde se escolhe a conta e via só o quadro. Por
                        isso as células desta linha são verticalAlign top: o
                        campo fica onde sempre esteve, a sugestão vem abaixo. */}
                    {!t.category && sugestoes[t.id]?.contas?.length > 0 && (
                      <div style={{ marginTop:5, padding:'6px 8px', borderRadius:8,
                        background: sugestoes[t.id].variado ? '#fff8e8' : '#f3f8ff',
                        border: `1px solid ${sugestoes[t.id].variado ? '#f0d8a0' : '#c8d4f0'}`,
                        maxWidth:250 }}>
                        <div style={{ display:'flex', alignItems:'center', gap:6, marginBottom:4 }}>
                          <span title={sugestoes[t.id].aviso || undefined}
                            style={{ flex:1, fontSize:10, fontWeight:800, letterSpacing:0.2,
                              color: sugestoes[t.id].variado ? '#7a5a10' : '#2D3278' }}>
                            {sugestoes[t.id].variado
                              ? `⚠️ ${sugestoes[t.id].contas.length} contas já usadas — confira`
                              : sugestoes[t.id].origem === 'regra' ? 'REGRA DESTE PAYEE' : 'JÁ USADA ANTES'}
                          </span>
                          {/* Fechar: a sugestão sai da frente e sobra o campo. */}
                          <button onClick={() => setSugestoes(prev => { const n = { ...prev }; delete n[t.id]; return n })}
                            title="Fechar a sugestão — a lista de contas acima continua valendo"
                            style={{ background:'none', border:'none', cursor:'pointer', color:'#8a9ab0',
                              fontSize:12, lineHeight:1, padding:0 }}>✕</button>
                        </div>
                        <div style={{ display:'flex', flexWrap:'wrap' as const, gap:4 }}>
                          {sugestoes[t.id].contas.slice(0, 6).map(c => (
                            <button key={c.category} onClick={() => aplicarSugestao(t.id, c.category)}
                              title={c.vezes > 0
                                ? `${c.vezes} lançamento(s)${c.ultima ? ` · última ${fmtDate(c.ultima)}` : ''}`
                                : 'pela regra do payee'}
                              style={{ background:'#fff', cursor:'pointer', border:'1px solid #d8e0ee',
                                borderRadius:20, padding:'3px 8px', fontSize:10.5, fontWeight:700,
                                color:'#0f2340', maxWidth:'100%', overflow:'hidden',
                                textOverflow:'ellipsis', whiteSpace:'nowrap' as const }}>
                              {c.category}{c.vezes > 0 ? ` · ${c.vezes}×` : ''}
                            </button>
                          ))}
                        </div>
                        {sugestoes[t.id].contas.length > 6 && (
                          <div style={{ fontSize:9.5, color:'#8a9ab0', marginTop:4 }}>
                            +{sugestoes[t.id].contas.length - 6} outras — estão na lista acima
                          </div>
                        )}
                      </div>
                    )}

                    {newCatRow === t.id && (
                      <div style={{ marginTop:6, padding:'10px 11px', background:'#f8fafc',
                        border:'1.5px solid #2D327840', borderRadius:10, minWidth:250 }}>
                        <div style={{ fontSize:11, fontWeight:800, color:'#2D3278', marginBottom:6 }}>
                          ➕ Nova conta contábil
                        </div>
                        <input autoFocus value={newCatName} onChange={e => setNewCatName(e.target.value)}
                          placeholder="Nome da conta"
                          onKeyDown={e => { if (e.key === 'Enter') createCategory(); if (e.key === 'Escape') setNewCatRow(null) }}
                          style={{ width:'100%', padding:'7px 9px', border:'1.5px solid #e2e8f4', borderRadius:7,
                            fontSize:12.5, marginBottom:6, outline:'none', boxSizing:'border-box' as const }} />
                        <select value={newCatKind} onChange={e => { setNewCatKind(e.target.value); setNewCatParent('') }}
                          style={{ width:'100%', padding:'6px 9px', border:'1.5px solid #e2e8f4', borderRadius:7,
                            fontSize:12, marginBottom:6, outline:'none', cursor:'pointer' }}>
                          {GROUP_ORDER.map(g => <option key={g} value={g}>{GROUP_LABEL[g]}</option>)}
                        </select>
                        <label style={{ display:'flex', alignItems:'center', gap:6, fontSize:11.5, color:'#4a5a70', marginBottom:6, cursor:'pointer' }}>
                          <input type="checkbox" checked={newCatIsSub}
                            onChange={e => { setNewCatIsSub(e.target.checked); if (!e.target.checked) setNewCatParent('') }} />
                          Sub-conta de outra
                        </label>
                        {newCatIsSub && (
                          <select value={newCatParent} onChange={e => setNewCatParent(e.target.value)}
                            style={{ width:'100%', padding:'6px 9px', border:'1.5px solid #e2e8f4', borderRadius:7,
                              fontSize:12, marginBottom:6, outline:'none', cursor:'pointer' }}>
                            <option value="">— conta mãe —</option>
                            {categories.filter(c => c.kind === newCatKind && !c.name.includes(':'))
                              .sort((a, b) => a.name.localeCompare(b.name))
                              .map(c => <option key={c.name} value={c.name}>{c.name}</option>)}
                          </select>
                        )}
                        <div style={{ display:'flex', gap:6 }}>
                          <button onClick={createCategory}
                            style={{ flex:1, padding:'7px', background:'#1a6b4a', color:'#fff', border:'none',
                              borderRadius:7, fontSize:12, fontWeight:800, cursor:'pointer' }}>
                            Criar e usar
                          </button>
                          <button onClick={() => setNewCatRow(null)}
                            style={{ padding:'7px 11px', background:'#e2e8f4', color:'#4a5a70', border:'none',
                              borderRadius:7, fontSize:12, fontWeight:700, cursor:'pointer' }}>
                            Cancelar
                          </button>
                        </div>
                      </div>
                    )}
                    {t.category_confidence != null && t.categorized_by !== 'staff' && (
                      <div style={{ fontSize:10, color: Number(t.category_confidence) >= 95 ? '#1a6b4a' : '#c06010', marginTop:2 }}>
                        {t.categorized_by === 'rule' ? 'regra' : `IA ${Number(t.category_confidence).toFixed(0)}%`}
                      </div>
                    )}
                    {(t.category === 'Transfer' || t.category === 'Credit Card Payment' || (t as any).transfer_match_id) && (
                      <>
                        {/* Qual é a outra conta — a informação que faltava */}
                        {(t as any).counterparty_account_id ? (
                          <div style={{ fontSize:11, color:'#2D3278', marginTop:3, fontWeight:800 }}>
                            {Number(t.amount) < 0 ? '→ para ' : '← de '}
                            {accounts.find(a2 => a2.id === (t as any).counterparty_account_id)?.name || 'conta não cadastrada'}
                          </div>
                        ) : (
                          <div style={{ fontSize:10.5, color:'#c06010', marginTop:3, fontWeight:700 }}>
                            ⚠️ sem conta de contrapartida
                          </div>
                        )}
                        {t.transfer_match_id ? (
                          <div style={{ fontSize:10.5, color:'#1a6b4a', marginTop:2, fontWeight:700 }}>
                            🔗 conciliada
                            <button onClick={() => desfazerMatch(t)}
                              style={{ marginLeft:6, background:'none', border:'none', color:'#8a9ab0', fontSize:10.5, cursor:'pointer', textDecoration:'underline' }}>
                              desfazer
                            </button>
                          </div>
                        ) : (
                          <button onClick={() => abrirMatch(t)}
                            style={{ marginTop:3, background:'#f0f4ff', color:'#2D3278', border:'1px solid #2D327830', borderRadius:7, padding:'3px 8px', fontSize:10.5, fontWeight:700, cursor:'pointer' }}>
                            🔗 {(t as any).counterparty_account_id ? 'trocar a conta' : 'escolher a outra conta'}
                          </button>
                        )}
                      </>
                    )}
                  </td>
                  <td style={{ verticalAlign:'top' as const, padding:'8px 10px', whiteSpace:'nowrap' as const }}>
                    {(t.status === 'auto' || t.status === 'pending') && (
                      <button onClick={() => bulkAction([t.id], 'approve')} title="Aprovar → registro"
                        style={{ background:'#e8f5ee', color:'#1a6b4a', border:'none', borderRadius:7, padding:'5px 9px', fontSize:12, fontWeight:800, cursor:'pointer', marginRight:4 }}>✓</button>
                    )}
                    {(t.status === 'approved' || t.status === 'reviewed') && (
                      <button onClick={() => bulkAction([t.id], 'reopen')} title="Reabrir para revisão (Banking)"
                        style={{ background:'#fff7e0', color:'#c06010', border:'none', borderRadius:7, padding:'5px 9px', fontSize:12, fontWeight:800, cursor:'pointer', marginRight:4 }}>↩</button>
                    )}
                    {t.status === 'auto' && (
                      <button onClick={() => bulkAction([t.id], 'unmatch')} title="Não aceitar (volta p/ não reconhecidas)"
                        style={{ background:'#fff7e0', color:'#c06010', border:'none', borderRadius:7, padding:'5px 9px', fontSize:12, fontWeight:800, cursor:'pointer', marginRight:4 }}>↩</button>
                    )}
                    {t.status !== 'excluded' ? (
                      <button onClick={() => bulkAction([t.id], 'exclude')} title="Excluir dos livros"
                        style={{ background:'#fee2e2', color:'#b02020', border:'none', borderRadius:7, padding:'5px 9px', fontSize:12, fontWeight:800, cursor:'pointer' }}>🚫</button>
                    ) : (
                      <button onClick={() => bulkAction([t.id], 'restore')} title="Restaurar"
                        style={{ background:'#f0f4fa', color:'#6a7a9a', border:'none', borderRadius:7, padding:'5px 9px', fontSize:12, fontWeight:800, cursor:'pointer' }}>♻️</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      </>)}

      {/* View Payees */}
      {view === 'payees' && (
        <div style={{ background:'#fff', borderRadius:14, padding:20, border:'1px solid #e2e8f4' }}>
          <h3 style={{ fontFamily:'Georgia,serif', fontSize:15, color:'#0f2340', margin:'0 0 4px' }}>
            🏪 Fornecedores e clientes
          </h3>
          <p style={{ fontSize:12.5, color:'#6a7a9a', margin:'0 0 12px', lineHeight:1.5 }}>
            Troque a conta contábil de todos os lançamentos de um fornecedor de uma vez, renomeie ou apague.
            Lançamentos já no registro não são alterados aqui — use a reclassificação com senha.
          </p>

          <input value={payeeSearch} onChange={e => setPayeeSearch(e.target.value)}
            placeholder="Buscar fornecedor"
            style={{ width:'100%', maxWidth:320, padding:'9px 12px', border:'1.5px solid #e2e8f4',
              borderRadius:9, fontSize:13.5, marginBottom:14, outline:'none' }} />

          {payeeRegistry.length === 0 ? (
            <p style={{ fontSize:13, color:'#9aaab0' }}>
              Nenhum fornecedor ainda — eles nascem quando você preenche a coluna Payee ou cria uma regra.
            </p>
          ) : (
            <div style={{ overflowX:'auto' as const }}>
            <table style={{ width:'100%', borderCollapse:'collapse' as const, minWidth:760 }}>
              <thead><tr>
                {['Nome','Tipo','Lançamentos','Total','Conta contábil','']. map(h => (
                  <th key={h} style={{ textAlign:'left', padding:'8px 10px', fontSize:11, fontWeight:700,
                    color:'#6a7a9a', textTransform:'uppercase' as const, borderBottom:'1px solid #e2e8f4', whiteSpace:'nowrap' as const }}>{h}</th>
                ))}
              </tr></thead>
              <tbody>
                {payeeRegistry
                  .filter((p2: any) => !payeeSearch.trim() ||
                    p2.name.toLowerCase().includes(payeeSearch.trim().toLowerCase()))
                  .map((p2: any) => (
                  <tr key={p2.name} style={{ borderBottom:'1px solid #f0f4fa' }}>
                    <td style={{ padding:'9px 10px', fontSize:13.5, fontWeight:600, color:'#0f2340' }}>
                      {p2.name}
                      {p2.contasDiferentes > 1 && (
                        <div style={{ fontSize:10.5, color:'#c06010', fontWeight:700 }}>
                          em {p2.contasDiferentes} contas diferentes
                        </div>
                      )}
                    </td>
                    <td style={{ padding:'9px 10px' }}>
                      <select value={p2.type}
                        onChange={e => payeeAcao({ name: p2.name, type: e.target.value }, 'Tipo atualizado')}
                        style={{ padding:'5px 9px', border:'1.5px solid #e2e8f4', borderRadius:8, fontSize:12, fontWeight:700, outline:'none', cursor:'pointer' }}>
                        <option value="vendor">🏪 Vendor</option>
                        <option value="customer">💰 Customer</option>
                      </select>
                    </td>
                    <td style={{ padding:'9px 10px', fontSize:13 }}>
                      {p2.total ?? 0}
                      {(p2.aprovados ?? 0) > 0 && (
                        <span style={{ fontSize:10.5, color:'#6a7a9a' }}> ({p2.aprovados} no registro)</span>
                      )}
                    </td>
                    <td style={{ padding:'9px 10px', fontSize:13, fontWeight:700, whiteSpace:'nowrap' as const,
                      color: Number(p2.soma) < 0 ? '#b02020' : '#1a6b4a' }}>
                      {Number(p2.soma) < 0 ? '−' : ''}${Math.abs(Number(p2.soma) || 0).toFixed(2)}
                    </td>
                    <td style={{ padding:'9px 10px' }}>
                      <select value={p2.contaMaisUsada || ''}
                        onChange={e => {
                          if (!e.target.value) return
                          if (!confirm(`Mover TODOS os lançamentos em aberto de "${p2.name}" para "${e.target.value}"?`)) return
                          payeeAcao({ name: p2.name, category: e.target.value }, 'Conta aplicada')
                        }}
                        style={{ padding:'5px 9px', border:'1.5px solid #e2e8f4', borderRadius:8, fontSize:12, outline:'none', cursor:'pointer', maxWidth:210 }}>
                        <option value="">— sem conta —</option>
                        {categories.map(c => <option key={c.name} value={c.name}>{c.name}</option>)}
                      </select>
                    </td>
                    <td style={{ padding:'9px 10px', whiteSpace:'nowrap' as const }}>
                      <button onClick={() => {
                          const novo = window.prompt('Novo nome do fornecedor:', p2.name)
                          if (novo && novo.trim() && novo.trim() !== p2.name) {
                            payeeAcao({ name: p2.name, newName: novo.trim() }, 'Fornecedor renomeado')
                          }
                        }}
                        style={{ background:'none', border:'none', color:'#2D3278', fontSize:12.5, fontWeight:700, cursor:'pointer' }}>
                        Renomear
                      </button>
                      <button onClick={() => payeeApagar(p2)}
                        style={{ background:'none', border:'none', color:'#b02020', fontSize:12.5, fontWeight:700, cursor:'pointer', marginLeft:8 }}>
                        Apagar
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
