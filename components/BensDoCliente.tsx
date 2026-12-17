'use client'
// BensDoCliente — a aba Bens do livro: o cadastro de bens (móveis,
// equipamentos, veículos, máquinas…), a depreciação mês a mês e a baixa.
//
// A tela não faz conta própria: a prévia do cadastro chama
// `pedidoDoFormulario`, `validarBem` e `cronograma`, e a da baixa,
// `linhasDaBaixa` — as MESMAS funções da rota. A depreciação a lançar vem
// pronta do servidor (`previa`), e o lançamento manda o total que a tela
// mostrou: se o servidor, relendo tudo, chegar a outro número, recusa em vez
// de lançar o que ninguém viu. Quem pode gravar vem pronto (`podeLancar`).

import { Fragment, useCallback, useEffect, useMemo, useState } from 'react'
import ConfirmarComSenha, { pedirJson } from '@/components/ConfirmarComSenha'
import { valorEmDolar, type ContaNoPlano } from '@/lib/razao'
import {
  cronograma, validarBem, linhasDaBaixa, type LinhaLancadaDoBem, type SituacaoNaData, type Cronograma, type BemDoCadastro,
} from '@/lib/depreciacao'
import { pedidoDoFormulario, formularioDoBem, type FormularioDoBem } from '@/lib/bens-formulario'

interface BemDaTela extends BemDoCadastro {
  atualizadoEm: string; compraTxId: string | null; aberturaId: string | null
  linhas: LinhaLancadaDoBem[]; situacaoNaData: SituacaoNaData; cronograma: Cronograma; ultimoLancamento: string | null
  travas: { custoEDatas: boolean; contas: boolean; podeExcluir: boolean }
}
interface Dados {
  disponivel: boolean; migracao?: string; hoje: string; ate: string; ultimoNumero: number; podeLancar: boolean
  bens: BemDaTela[]
  previa: { mes: string; rotulo: string; ate: string; total: number; porBem: { id: string; descricao: string; alvo: number; lancado: number; diferenca: number }[]; pulados: { id: string; descricao: string; motivo: string }[] }
  categorias: Record<string, { rotulo: string; vidaMeses: number }>
  contas: { ativo: string[]; despesa: string[]; resultado: string[] }
  sugestoes: { acumulada: string; despesa: string; resultado: string }
  contasDoSistema: string[]; motivoMinimo: number
}
interface Compra { id: string; data: string; descricao: string; valor: number; conta: string; status: string }
interface Conferencia { conta: string; papeis: string[]; livro: number; cadastro: number; diferenca: number; bens: number }

const fmtDate = (d: string | null | undefined) => (d && /^\d{4}-\d{2}-\d{2}/.test(d) ? `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}` : '—')
const vazio = (sug: Dados['sugestoes']): FormularioDoBem => ({
  descricao: '', categoria: '', emUsoDesde: '', custo: '', residual: '', vidaMeses: '',
  contaDoBem: '', contaAcumulada: sug.acumulada, contaDespesa: sug.despesa,
  acumuladaAnterior: '', anteriorAte: '', valoresDeclarados: [],
})

export default function BensDoCliente({ clientId }: { clientId: string; clientName?: string }) {
  const [dados, setDados] = useState<Dados | null>(null)
  const [erro, setErro] = useState('')
  const [msg, setMsg] = useState('')
  const [mes, setMes] = useState('')
  const [ate, setAte] = useState('')
  const [aberto, setAberto] = useState<string | null>(null)
  const [conf, setConf] = useState<{ carregando: boolean; erro?: string; lista?: Conferencia[]; ate?: string }>({ carregando: false })
  // Formulário (cadastro e edição), baixa, exclusão e depreciação
  const [form, setForm] = useState<null | { modo: 'novo' } | { modo: 'editar'; bem: BemDaTela }>(null)
  const [f, setF] = useState<FormularioDoBem | null>(null)
  const [vidaMexida, setVidaMexida] = useState(false)
  const [origem, setOrigem] = useState<'' | 'compra' | 'abertura'>('')
  const [compraTxId, setCompraTxId] = useState('')
  const [compras, setCompras] = useState<{ carregando: boolean; erro?: string; lista: Compra[] }>({ carregando: false, lista: [] })
  const [baixa, setBaixa] = useState<null | { bem: BemDaTela; data: string; conta: string }>(null)
  const [excluir, setExcluir] = useState<BemDaTela | null>(null)
  const [depreciar, setDepreciar] = useState(false)

  const carregar = useCallback(async (o: { mes?: string; ate?: string } = {}) => {
    setErro('')
    const q = new URLSearchParams({ clientId })
    if (o.mes) q.set('mes', o.mes)
    if (o.ate) q.set('ate', o.ate)
    const r = await pedirJson(`/api/bookkeeping/bens?${q}`)
    if (r?.ok === false || r?.error) { setErro(r.error || 'Falhou ao carregar os bens.'); return }
    setDados(r); setMes(r.previa?.mes || ''); setAte(r.ate || '')
    if (r.disponivel) {
      setConf({ carregando: true })
      const c = await pedirJson(`/api/bookkeeping/bens?clientId=${encodeURIComponent(clientId)}&parte=conferencia&ate=${r.ate}`)
      setConf(c?.ok === false || c?.error ? { carregando: false, erro: c.error } : { carregando: false, lista: c.conferencia || [], ate: c.ate })
    }
  }, [clientId])
  useEffect(() => { carregar() }, [carregar])

  // O plano como a validação do cadastro o lê (só as contas que o formulário oferece)
  const plano = useMemo(() => {
    const m = new Map<string, ContaNoPlano>()
    for (const n of dados?.contas.ativo || []) m.set(n, { kind: 'asset', active: true })
    for (const n of dados?.contas.despesa || []) m.set(n, { kind: 'expense', active: true })
    return m
  }, [dados])

  // A prévia do cadastro: o pedido, a validação e o cronograma — as funções da rota
  const previaDoBem = useMemo(() => {
    if (!f || !dados) return null
    const p = pedidoDoFormulario(f)
    if (p.ok === false) return { erro: p.erro }
    const e = validarBem(p.pedido, plano, { hoje: dados.hoje, contasDoSistema: dados.contasDoSistema })
    if (e) return { erro: e }
    if (form?.modo === 'novo' && !origem) return { erro: 'Diga de onde vem o custo (abaixo).' }
    return { erro: '', c: cronograma({ ...p.pedido, baixadoEm: null }) }
  }, [f, dados, plano, form, origem])

  const previaDaBaixa = useMemo(() => {
    if (!baixa || !dados) return null
    return linhasDaBaixa({ bem: baixa.bem, linhas: baixa.bem.linhas, data: baixa.data, contaResultado: baixa.conta, hoje: dados.hoje })
  }, [baixa, dados])

  const abrirNovo = () => {
    if (!dados) return
    setF(vazio(dados.sugestoes)); setVidaMexida(false); setOrigem(''); setCompraTxId(''); setForm({ modo: 'novo' })
    setCompras({ carregando: true, lista: [] })
    pedirJson(`/api/bookkeeping/bens?clientId=${encodeURIComponent(clientId)}&parte=compras`).then(r =>
      setCompras(r?.ok === false || r?.error ? { carregando: false, erro: r.error, lista: [] } : { carregando: false, lista: r.compras || [] }))
  }
  const abrirEdicao = (b: BemDaTela) => {
    setF(formularioDoBem(b)); setVidaMexida(true); setOrigem(''); setCompraTxId(b.compraTxId || ''); setForm({ modo: 'editar', bem: b })
  }
  const mudar = (campo: keyof FormularioDoBem, valor: any) => setF(x => (x ? { ...x, [campo]: valor } : x))
  const mudarCategoria = (cat: string) => {
    setF(x => (x ? { ...x, categoria: cat, ...(!vidaMexida && dados?.categorias[cat] ? { vidaMeses: String(dados.categorias[cat].vidaMeses) } : {}) } : x))
  }
  const escolherCompra = (id: string) => {
    setCompraTxId(id)
    const c = compras.lista.find(x => x.id === id)
    if (c) setF(x => (x ? { ...x, contaDoBem: c.conta, custo: x.custo || (c.valor / 100).toFixed(2), emUsoDesde: x.emUsoDesde || c.data, descricao: x.descricao || c.descricao.slice(0, 120) } : x))
  }

  const gravarBem = async (motivo: string, senha: string): Promise<string | null> => {
    if (!form || !f) return 'Nada a gravar.'
    const corpo = form.modo === 'novo'
      ? { clientId, bem: f, origemDoCusto: origem, compraTxId: origem === 'compra' && compraTxId ? compraTxId : null, motivo, senha }
      : { clientId, acao: 'editar', id: form.bem.id, atualizadoEm: form.bem.atualizadoEm, bem: f, motivo, senha }
    const r = await pedirJson('/api/bookkeeping/bens', { method: form.modo === 'novo' ? 'POST' : 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(corpo) })
    if (r?.ok !== true) return r?.error || 'Recusado.'
    setMsg(`${r.message}${r.aviso ? ` ⚠ ${r.aviso}` : ''}`); setForm(null); setF(null); carregar({ mes, ate })
    return null
  }
  const acao = async (corpo: Record<string, unknown>): Promise<string | null> => {
    const r = await pedirJson('/api/bookkeeping/bens', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ clientId, ...corpo }) })
    if (r?.ok !== true) return r?.error || 'Recusado.'
    setMsg(r.message); setBaixa(null); setExcluir(null); setDepreciar(false); carregar({ mes, ate })
    return null
  }

  const caixa = { background: '#fff', borderRadius: 12, padding: '14px 16px', border: '1px solid #e2e8f4', marginBottom: 14 } as const
  const campo = { padding: '7px 9px', border: '1.5px solid #e2e8f4', borderRadius: 8, fontSize: 13, boxSizing: 'border-box' as const, width: '100%' }
  const rotulo = { display: 'block', fontSize: 12, fontWeight: 700, color: '#4a5a70', marginTop: 8 } as const
  const botao = (cor: string, off = false) => ({ padding: '8px 14px', background: off ? '#c8d0dc' : cor, color: '#fff', border: 'none', borderRadius: 9, fontSize: 13, fontWeight: 700, cursor: off ? 'default' : 'pointer' })
  const num = { textAlign: 'right' as const, whiteSpace: 'nowrap' as const, fontVariantNumeric: 'tabular-nums' as const }

  if (erro) return <div style={{ ...caixa, background: '#fee2e2', color: '#b02020', fontWeight: 700 }}>⚠ {erro} <button onClick={() => carregar()} style={{ marginLeft: 8 }}>Tentar de novo</button></div>
  if (!dados) return <div style={caixa}>Carregando os bens…</div>
  if (!dados.disponivel) return <div style={{ ...caixa, background: '#fff8e6', color: '#7a5a10' }}>⚠ {dados.migracao}</div>

  const visiveis = dados.bens.filter(b => b.situacao !== 'excluido')
  const travas = form?.modo === 'editar' ? form.bem.travas : { custoEDatas: false, contas: false, podeExcluir: true }
  const comprasDaConta = compras.lista.filter(c => !f?.contaDoBem || c.conta === f.contaDoBem)

  return (
    <div>
      {msg && (
        <div style={{ marginBottom: 12, padding: '10px 14px', borderRadius: 10, fontSize: 13.5, fontWeight: 700, background: msg.startsWith('✓') ? '#e8f5ee' : '#fff8e6', color: msg.startsWith('✓') ? '#1a6b4a' : '#7a5a10' }}>
          {msg}<button onClick={() => setMsg('')} style={{ float: 'right', background: 'none', border: 'none', cursor: 'pointer', fontWeight: 800 }}>✕</button>
        </div>
      )}

      <div style={caixa}>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ fontSize: 14, fontWeight: 800, color: '#0f2340' }}>🏗️ Bens e depreciação</div>
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <label style={{ fontSize: 12, fontWeight: 700, color: '#4a5a70' }}>Situação em{' '}
              <input type="date" value={ate} max={dados.hoje} onChange={e => { setAte(e.target.value); if (/^\d{4}-\d{2}-\d{2}$/.test(e.target.value)) carregar({ mes, ate: e.target.value }) }}
                style={{ ...campo, width: 150, display: 'inline-block' }} /></label>
            <button style={botao('#0a6a8a')} onClick={() => window.open(`/api/bookkeeping/bens/relatorio?clientId=${encodeURIComponent(clientId)}&ate=${ate || dados.ate}`, '_blank')}>🖨️ Cadastro de bens</button>
            {dados.podeLancar && <button style={botao('#2D3278')} onClick={abrirNovo}>＋ Cadastrar bem</button>}
          </div>
        </div>
        <p style={{ fontSize: 12.5, color: '#6a7a9a', margin: '8px 0 0', lineHeight: 1.5 }}>
          O bem fica no ativo pelo custo e deprecia em linha reta, mês a mês (o mês em que entrou em uso conta inteiro). A depreciação entra no
          livro pelo diário — despesa de depreciação contra depreciação acumulada — e aparece no P&amp;L e no Balanço. MACRS, Section 179 e
          depreciação bônus são da declaração: para o livro seguir a declaração num ano, informe o valor dela no cadastro do bem.
          {!dados.podeLancar && ' Cadastrar e lançar é do sócio ou do gerente.'}
        </p>
      </div>

      {/* A depreciação a lançar */}
      <div style={caixa}>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap', marginBottom: 8 }}>
          <div style={{ fontSize: 13.5, fontWeight: 800, color: '#0f2340' }}>Depreciação até</div>
          <input type="month" value={mes} max={dados.hoje.slice(0, 7)} onChange={e => { setMes(e.target.value); if (/^\d{4}-\d{2}$/.test(e.target.value)) carregar({ mes: e.target.value, ate }) }}
            style={{ ...campo, width: 160 }} />
          <span style={{ fontSize: 13, color: '#4a5a70' }}>lança no dia {fmtDate(dados.previa.ate)}</span>
          {dados.podeLancar && dados.previa.porBem.length > 0 && (
            <button style={{ ...botao('#1a6b4a'), marginLeft: 'auto' }} onClick={() => setDepreciar(true)}>
              Lançar {valorEmDolar(dados.previa.total)} até {dados.previa.rotulo}…
            </button>
          )}
        </div>
        {dados.previa.porBem.length === 0 ? (
          <p style={{ fontSize: 13, color: '#1a6b4a', margin: 0 }}>✓ Nada a lançar até {dados.previa.rotulo}: a depreciação dos bens ativos está em dia.</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5, minWidth: 480 }}>
              <thead><tr style={{ color: '#4a5a70', fontSize: 11.5, textAlign: 'left' }}><th>Bem</th><th style={num}>Deveria ter</th><th style={num}>Já lançado</th><th style={num}>A lançar</th></tr></thead>
              <tbody>{dados.previa.porBem.map(x => (
                <tr key={x.id}><td>{x.descricao}</td><td style={num}>{valorEmDolar(x.alvo)}</td><td style={num}>{valorEmDolar(x.lancado)}</td>
                  <td style={{ ...num, fontWeight: 700, color: x.diferenca < 0 ? '#b02020' : '#0f2340' }}>{valorEmDolar(x.diferenca)}</td></tr>
              ))}</tbody>
            </table>
            {dados.previa.porBem.some(x => x.diferenca < 0) && <p style={{ fontSize: 12, color: '#8a6a3a', margin: '6px 0 0' }}>Valor negativo é ajuste para baixo: o cadastro mudou depois de lançar e o livro tem depreciação a mais.</p>}
          </div>
        )}
        {dados.previa.pulados.map(p => <div key={p.id} style={{ fontSize: 12, color: '#8a6a3a', marginTop: 6 }}>⚠ {p.descricao}: {p.motivo}.</div>)}
      </div>

      {/* Os bens */}
      <div style={caixa}>
        {visiveis.length === 0 ? (
          <p style={{ fontSize: 13, color: '#9aaab0', margin: 0 }}>Nenhum bem cadastrado para este cliente.</p>
        ) : (
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, minWidth: 720 }}>
              <thead><tr style={{ color: '#4a5a70', fontSize: 11.5, textAlign: 'left', borderBottom: '1px solid #e2e8f4' }}>
                <th style={{ padding: 6 }}>Bem</th><th>Em uso desde</th><th style={num}>Custo</th><th style={num}>Acumulada (livro)</th><th style={num}>Valor contábil</th><th style={num}>Pendente</th><th style={{ paddingLeft: 14 }}>Situação</th>
              </tr></thead>
              <tbody>
                {visiveis.map(b => (
                  <Fragment key={b.id}>
                    <tr onClick={() => setAberto(aberto === b.id ? null : b.id)} style={{ cursor: 'pointer', borderBottom: '1px solid #eef1f6', opacity: b.situacao === 'ativo' ? 1 : 0.7 }}>
                      <td style={{ padding: 6 }}><b>{b.descricao}</b><div style={{ fontSize: 11.5, color: '#8a9ab0' }}>{dados.categorias[b.categoria]?.rotulo || b.categoria} · {b.vidaMeses} meses · {b.contaDoBem}</div></td>
                      <td>{fmtDate(b.emUsoDesde)}</td>
                      <td style={num}>{valorEmDolar(b.custo)}</td>
                      <td style={num}>{valorEmDolar(b.situacaoNaData.acumulada)}</td>
                      <td style={num}>{valorEmDolar(b.situacaoNaData.valorContabil)}</td>
                      <td style={{ ...num, color: b.situacaoNaData.pendente ? '#c06010' : '#1a6b4a' }}>{b.situacaoNaData.pendente ? valorEmDolar(b.situacaoNaData.pendente) : '✓'}</td>
                      <td style={{ fontSize: 12, paddingLeft: 14 }}>{b.situacao === 'baixado' ? `baixado em ${fmtDate(b.baixadoEm)}` : 'ativo'}</td>
                    </tr>
                    {aberto === b.id && (
                      <tr><td colSpan={7} style={{ padding: '6px 10px 12px', background: '#fafbfd' }}>
                        <div style={{ display: 'flex', gap: 18, flexWrap: 'wrap' }}>
                          <div style={{ minWidth: 260 }}>
                            <div style={{ fontSize: 12, fontWeight: 800, color: '#0f2340', marginBottom: 4 }}>Cronograma (linha reta{Object.keys(b.valoresDeclarados).length ? ' + valores da declaração' : ''})</div>
                            <table style={{ borderCollapse: 'collapse', fontSize: 12 }}>
                              <thead><tr style={{ color: '#4a5a70', fontSize: 11 }}><th style={{ textAlign: 'left', paddingRight: 12 }}>Ano</th><th style={num}>Meses</th><th style={{ ...num, paddingLeft: 12 }}>Depreciação</th></tr></thead>
                              <tbody>{b.cronograma.anos.map(a => (
                                <tr key={a.ano}><td style={{ paddingRight: 12 }}>{a.ano}{a.declarado ? ' (declaração)' : ''}</td><td style={num}>{a.meses}</td><td style={{ ...num, paddingLeft: 12 }}>{valorEmDolar(a.valor)}</td></tr>
                              ))}</tbody>
                            </table>
                            {b.acumuladaAnterior > 0 && <div style={{ fontSize: 11.5, color: '#6a7a9a', marginTop: 4 }}>Antes do sistema: {valorEmDolar(b.acumuladaAnterior)} até {fmtDate(b.anteriorAte)}</div>}
                          </div>
                          <div style={{ fontSize: 12, color: '#4a5a70', lineHeight: 1.7 }}>
                            <div>Acumulada: <b>{b.contaAcumulada}</b> · Despesa: <b>{b.contaDespesa}</b></div>
                            <div>Último lançamento: {b.ultimoLancamento ? fmtDate(b.ultimoLancamento) : 'nenhum'}{b.compraTxId ? ' · compra ligada ao extrato' : ''}{b.aberturaId ? ' · custo no saldo de abertura' : ''}</div>
                            {dados.podeLancar && b.situacao === 'ativo' && (
                              <div style={{ display: 'flex', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
                                <button style={botao('#2D3278')} onClick={() => abrirEdicao(b)}>✏️ Editar</button>
                                <button style={botao('#8a4a0a')} onClick={() => setBaixa({ bem: b, data: dados.hoje, conta: dados.sugestoes.resultado })}>📤 Baixar (venda, descarte)</button>
                                {b.travas.podeExcluir && <button style={botao('#b02020')} onClick={() => setExcluir(b)}>🗑 Excluir cadastro</button>}
                              </div>
                            )}
                            {b.situacao === 'baixado' && <div style={{ marginTop: 6, color: '#8a6a3a' }}>Para desfazer a baixa, estorne o lançamento dela na aba Diário.</div>}
                          </div>
                        </div>
                      </td></tr>
                    )}
                  </Fragment>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* A conferência com o Balanço */}
      <div style={caixa}>
        <div style={{ fontSize: 13.5, fontWeight: 800, color: '#0f2340', marginBottom: 6 }}>Conferência com o Balanço em {fmtDate(conf.ate || ate)}</div>
        {conf.carregando ? <p style={{ fontSize: 12.5, color: '#8a9ab0', margin: 0 }}>Conferindo com o livro…</p>
          : conf.erro ? <p style={{ fontSize: 12.5, color: '#b02020', margin: 0 }}>⚠ {conf.erro}</p>
          : !conf.lista?.length ? <p style={{ fontSize: 12.5, color: '#8a9ab0', margin: 0 }}>Sem contas de bem a conferir.</p>
          : (
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5, minWidth: 480 }}>
                <thead><tr style={{ color: '#4a5a70', fontSize: 11.5, textAlign: 'left' }}><th>Conta</th><th style={num}>Balanço</th><th style={num}>Cadastro</th><th style={num}>Diferença</th></tr></thead>
                <tbody>{conf.lista.map(c => (
                  <tr key={c.conta}><td>{c.conta}<span style={{ color: '#8a9ab0' }}> · {c.papeis.map(p => (p === 'bem' ? 'custo' : 'acumulada')).join(' + ')}</span></td>
                    <td style={num}>{valorEmDolar(c.livro)}</td><td style={num}>{valorEmDolar(c.cadastro)}</td>
                    <td style={{ ...num, fontWeight: 700, color: c.diferenca ? '#b02020' : '#1a6b4a' }}>{c.diferenca ? valorEmDolar(c.diferenca) : '✓'}</td></tr>
                ))}</tbody>
              </table>
              {conf.lista.some(c => c.diferenca) && (
                <p style={{ fontSize: 12, color: '#6a7a9a', margin: '6px 0 0', lineHeight: 1.5 }}>
                  Diferença na conta do custo: quase sempre compra classificada na conta sem cadastro de bem (nunca deprecia), ou bem cadastrado como
                  saldo de abertura com a compra também no extrato (custo em dobro). Na acumulada: lançamento manual ou do extrato nela.
                </p>
              )}
            </div>
          )}
      </div>

      {/* Cadastro e edição */}
      {form && f && (
        <ConfirmarComSenha titulo={form.modo === 'novo' ? 'Cadastrar bem' : `Editar: ${form.bem.descricao}`} botao="Salvar" motivoMinimo={dados.motivoMinimo}
          bloqueado={previaDoBem?.erro || null} onConfirmar={gravarBem} onFechar={() => { setForm(null); setF(null) }}>
          <label style={rotulo}>Descrição<input value={f.descricao} maxLength={200} onChange={e => mudar('descricao', e.target.value)} placeholder="Ex.: Ford Transit 2022 — placa 1ABC23" style={campo} /></label>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <label style={rotulo}>Categoria
              <select value={f.categoria} onChange={e => mudarCategoria(e.target.value)} style={campo}>
                <option value="">— escolher —</option>
                {Object.entries(dados.categorias).map(([k, c]) => <option key={k} value={k}>{c.rotulo}</option>)}
              </select></label>
            <label style={rotulo}>Em uso desde<input type="date" value={f.emUsoDesde} max={dados.hoje} disabled={travas.custoEDatas} onChange={e => mudar('emUsoDesde', e.target.value)} style={campo} /></label>
            <label style={rotulo}>Custo (US$)<input inputMode="decimal" value={f.custo} disabled={travas.custoEDatas} onChange={e => mudar('custo', e.target.value)} style={campo} /></label>
            <label style={rotulo}>Valor residual (US$, opcional)<input inputMode="decimal" value={f.residual} onChange={e => mudar('residual', e.target.value)} style={campo} /></label>
            <label style={rotulo}>Vida útil (meses)<input inputMode="numeric" value={String(f.vidaMeses)} onChange={e => { setVidaMexida(true); mudar('vidaMeses', e.target.value) }} style={campo} />
              <span style={{ fontSize: 11, color: '#8a9ab0', fontWeight: 400 }}>60 = 5 anos · 84 = 7 anos</span></label>
            <label style={rotulo}>Conta do bem (ativo)
              <select value={f.contaDoBem} disabled={travas.contas} onChange={e => { mudar('contaDoBem', e.target.value); setCompraTxId('') }} style={campo}>
                <option value="">— escolher —</option>
                {dados.contas.ativo.filter(n => n !== f.contaAcumulada).map(n => <option key={n} value={n}>{n}</option>)}
              </select></label>
            <label style={rotulo}>Depreciação acumulada (ativo)
              <select value={f.contaAcumulada} disabled={travas.contas} onChange={e => mudar('contaAcumulada', e.target.value)} style={campo}>
                <option value="">— escolher —</option>
                {dados.contas.ativo.map(n => <option key={n} value={n}>{n}</option>)}
              </select></label>
            <label style={rotulo}>Despesa de depreciação
              <select value={f.contaDespesa} onChange={e => mudar('contaDespesa', e.target.value)} style={campo}>
                <option value="">— escolher —</option>
                {dados.contas.despesa.map(n => <option key={n} value={n}>{n}</option>)}
              </select></label>
          </div>
          {(travas.custoEDatas || travas.contas) && (
            <p style={{ fontSize: 11.5, color: '#8a6a3a', margin: '6px 0 0' }}>
              {travas.custoEDatas ? 'Custo e datas estão no saldo de abertura lançado. ' : ''}{travas.contas ? 'As contas do bem e da acumulada já têm lançamento. ' : ''}
              Para mudar, exclua e cadastre de novo (só sem depreciação lançada).
            </p>
          )}

          {form.modo === 'novo' && (
            <div style={{ marginTop: 10, padding: '8px 10px', border: '1px solid #e2e8f4', borderRadius: 10 }}>
              <div style={{ fontSize: 12, fontWeight: 800, color: '#0f2340' }}>De onde vem o custo?</div>
              <label style={{ display: 'block', fontSize: 12.5, marginTop: 6 }}>
                <input type="radio" checked={origem === 'compra'} onChange={() => setOrigem('compra')} /> A compra está no livro (no extrato, classificada na conta do bem)
              </label>
              {origem === 'compra' && (
                <div style={{ margin: '4px 0 4px 22px' }}>
                  {compras.carregando ? <span style={{ fontSize: 12, color: '#8a9ab0' }}>Procurando as compras…</span>
                    : compras.erro ? <span style={{ fontSize: 12, color: '#b02020' }}>⚠ {compras.erro}</span>
                    : (
                      <select value={compraTxId} onChange={e => escolherCompra(e.target.value)} style={campo}>
                        <option value="">— ligar a compra (opcional, recomendado) —</option>
                        {comprasDaConta.map(c => <option key={c.id} value={c.id}>{fmtDate(c.data)} · {c.descricao.slice(0, 50)} · {valorEmDolar(c.valor)} · {c.conta}{c.status === 'approved' || c.status === 'reviewed' ? '' : ' (não aprovada)'}</option>)}
                      </select>
                    )}
                  <div style={{ fontSize: 11, color: '#8a9ab0', marginTop: 3 }}>O custo não entra de novo: ele já está no livro pela compra.</div>
                </div>
              )}
              <label style={{ display: 'block', fontSize: 12.5, marginTop: 6 }}>
                <input type="radio" checked={origem === 'abertura'} onChange={() => { setOrigem('abertura'); setCompraTxId('') }} /> O bem é anterior ao sistema (lançar o custo como saldo de abertura)
              </label>
            </div>
          )}

          <details style={{ marginTop: 10 }} open={!!(f.acumuladaAnterior || f.valoresDeclarados.length)}>
            <summary style={{ fontSize: 12.5, fontWeight: 700, color: '#2D3278', cursor: 'pointer' }}>Depreciação de antes do sistema e valores da declaração</summary>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
              <label style={rotulo}>Acumulada anterior (US$)<input inputMode="decimal" value={f.acumuladaAnterior} disabled={travas.custoEDatas} onChange={e => mudar('acumuladaAnterior', e.target.value)} style={campo} /></label>
              <label style={rotulo}>…até o fim do mês<input type="month" value={f.anteriorAte} max={dados.hoje.slice(0, 7)} disabled={travas.custoEDatas} onChange={e => mudar('anteriorAte', e.target.value)} style={campo} /></label>
            </div>
            <div style={{ fontSize: 12, fontWeight: 700, color: '#4a5a70', marginTop: 10 }}>Valor da declaração por ano (substitui a linha reta naquele ano)</div>
            {f.valoresDeclarados.map((v, i) => (
              <div key={i} style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                <input placeholder="Ano" inputMode="numeric" value={v.ano} onChange={e => mudar('valoresDeclarados', f.valoresDeclarados.map((x, j) => (j === i ? { ...x, ano: e.target.value } : x)))} style={{ ...campo, width: 90 }} />
                <input placeholder="US$" inputMode="decimal" value={v.valor} onChange={e => mudar('valoresDeclarados', f.valoresDeclarados.map((x, j) => (j === i ? { ...x, valor: e.target.value } : x)))} style={{ ...campo, width: 140 }} />
                <button onClick={() => mudar('valoresDeclarados', f.valoresDeclarados.filter((_, j) => j !== i))} style={{ background: 'none', border: 'none', color: '#b02020', cursor: 'pointer', fontWeight: 800 }}>✕</button>
              </div>
            ))}
            <button onClick={() => mudar('valoresDeclarados', [...f.valoresDeclarados, { ano: '', valor: '' }])} style={{ marginTop: 6, background: 'none', border: 'none', color: '#2D3278', cursor: 'pointer', fontWeight: 700, fontSize: 12.5 }}>＋ ano</button>
          </details>

          {previaDoBem?.c && previaDoBem.c.anos.length > 0 && (
            <div style={{ marginTop: 10, fontSize: 12, color: '#4a5a70' }}>
              <b>Cronograma:</b> {previaDoBem.c.anos.map(a => `${a.ano}: ${valorEmDolar(a.valor)}${a.declarado ? ' (decl.)' : ''}`).join(' · ')}
            </div>
          )}
          {form.modo === 'editar' && <p style={{ fontSize: 11.5, color: '#6a7a9a', margin: '8px 0 0' }}>A mudança vale do próximo lançamento de depreciação: a diferença entra como ajuste nele.</p>}
        </ConfirmarComSenha>
      )}

      {/* Baixa */}
      {baixa && (
        <ConfirmarComSenha titulo={`Baixar: ${baixa.bem.descricao}`} botao="Lançar a baixa" cor="#8a4a0a" motivoMinimo={dados.motivoMinimo}
          bloqueado={previaDaBaixa && previaDaBaixa.ok === false ? previaDaBaixa.erro : null}
          onConfirmar={(motivo, senha) => acao({ acao: 'baixar', id: baixa.bem.id, data: baixa.data, contaResultado: baixa.conta,
            valorContabil: previaDaBaixa && previaDaBaixa.ok ? previaDaBaixa.valorContabil : null, ultimoNumero: dados.ultimoNumero, motivo, senha })}
          onFechar={() => setBaixa(null)}>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
            <label style={rotulo}>Data da baixa<input type="date" value={baixa.data} max={dados.hoje} onChange={e => setBaixa({ ...baixa, data: e.target.value })} style={campo} /></label>
            <label style={rotulo}>Conta de ganho ou perda
              <select value={baixa.conta} onChange={e => setBaixa({ ...baixa, conta: e.target.value })} style={campo}>
                <option value="">— escolher —</option>
                {dados.contas.resultado.map(n => <option key={n} value={n}>{n}</option>)}
              </select></label>
          </div>
          {previaDaBaixa?.ok && (
            <div style={{ marginTop: 10, fontSize: 12.5, color: '#0f2340', lineHeight: 1.7 }}>
              {previaDaBaixa.ajuste !== 0 && <div>Depreciação até o mês anterior: {valorEmDolar(previaDaBaixa.ajuste)}</div>}
              <div>Custo que sai: {valorEmDolar(baixa.bem.custo)} · acumulada que sai: {valorEmDolar(previaDaBaixa.acumulada)}</div>
              <div><b>Valor contábil: {valorEmDolar(previaDaBaixa.valorContabil)}</b> — vai para &quot;{baixa.conta || '…'}&quot; como {previaDaBaixa.valorContabil >= 0 ? 'perda (débito)' : 'ganho (crédito)'}.</div>
              <div style={{ fontSize: 11.5, color: '#6a7a9a' }}>Se o bem foi vendido, classifique o dinheiro da venda, no Banking, nesta mesma conta: o saldo dela fica sendo o ganho ou a perda da venda.</div>
            </div>
          )}
        </ConfirmarComSenha>
      )}

      {excluir && (
        <ConfirmarComSenha titulo={`Excluir o cadastro: ${excluir.descricao}`} botao="Excluir" cor="#b02020" motivoMinimo={dados.motivoMinimo}
          descricao={`O cadastro sai das listas (fica na trilha) e o saldo de abertura, se houver, é estornado no diário. Só dá antes de qualquer depreciação lançada.`}
          onConfirmar={(motivo, senha) => acao({ acao: 'excluir', id: excluir.id, motivo, senha })} onFechar={() => setExcluir(null)} />
      )}

      {depreciar && (
        <ConfirmarComSenha titulo={`Lançar a depreciação até ${dados.previa.rotulo}`} botao={`Lançar ${valorEmDolar(dados.previa.total)}`} cor="#1a6b4a" motivoMinimo={dados.motivoMinimo}
          descricao={`Um lançamento no diário, em ${fmtDate(dados.previa.ate)}, com ${dados.previa.porBem.length} bem(ns): despesa de depreciação contra depreciação acumulada. Corrigir depois é estornar.`}
          onConfirmar={(motivo, senha) => acao({ acao: 'depreciar', mes: dados.previa.mes, total: dados.previa.total, ultimoNumero: dados.ultimoNumero, motivo, senha })}
          onFechar={() => setDepreciar(false)} />
      )}
    </div>
  )
}
