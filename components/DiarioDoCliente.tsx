'use client'
// DiarioDoCliente — a aba Diário do livro: os lançamentos SEM banco
// (depreciação, abertura e baixa de bem, ajuste manual), o lançamento manual
// e o estorno. Quem pode lançar vem PRONTO do servidor (`podeLancar`, pela
// mesma função que trava a rota); a prévia do formulário chama
// `validarLancamento`, a MESMA da rota, para a mensagem que se lê aqui ser a
// que o servidor daria. O banco confere tudo de novo.

import { useCallback, useEffect, useMemo, useState } from 'react'
import ConfirmarComSenha, { pedirJson } from '@/components/ConfirmarComSenha'
import SeletorPeriodo from '@/components/SeletorPeriodo'
import { periodoDoPreset, periodoValido, type Periodo } from '@/lib/periodo-relatorio'
import { dataDaFirma } from '@/lib/dia-da-firma'
import { validarLancamento, centavosDoTexto, valorEmDolar, type ContaNoPlano } from '@/lib/razao'

interface Linha { ordem: number; conta: string; debito: number; credito: number; memo: string | null; papel: string | null }
interface Lancamento {
  id: string; numero: number; data: string; tipo: string; rotulo: string; memo: string; motivo: string
  quem: string | null; criado_em: string; vivo: boolean; numeroDoOriginal: number | null; numeroDoEstorno: number | null
  linhas: Linha[]; total: number
}
interface Dados {
  disponivel: boolean; migracao?: string; lancamentos: Lancamento[]; ultimoNumero: number; podeLancar: boolean
  dataMaxima: string; contas: { nome: string; grupo: string }[]; motivoMinimo: number
}
interface LinhaDoFormulario { conta: string; debito: string; credito: string; memo: string }

const fmtDate = (d: string) => (/^\d{4}-\d{2}-\d{2}/.test(d) ? `${d.slice(5, 7)}/${d.slice(8, 10)}/${d.slice(0, 4)}` : d)
const linhaVazia = (): LinhaDoFormulario => ({ conta: '', debito: '', credito: '', memo: '' })
const GRUPOS: Record<string, string> = {
  income: 'Receita', cogs: 'Custo', expense: 'Despesa', other_income: 'Outras receitas', other_expense: 'Outras despesas',
  asset: 'Ativo', liability: 'Passivo', non_pnl: 'Patrimônio',
}

export default function DiarioDoCliente({ clientId, clientName }: { clientId: string; clientName?: string }) {
  const [dados, setDados] = useState<Dados | null>(null)
  const [erro, setErro] = useState('')
  const [msg, setMsg] = useState('')
  const [aberto, setAberto] = useState<string | null>(null)
  const [periodo, setPeriodo] = useState<Periodo>(() => periodoDoPreset('este_ano', dataDaFirma(new Date())))
  // Formulário do lançamento manual
  const [novo, setNovo] = useState(false)
  const [data, setData] = useState(() => dataDaFirma(new Date()))
  const [memo, setMemo] = useState('')
  const [linhas, setLinhas] = useState<LinhaDoFormulario[]>([linhaVazia(), linhaVazia()])
  const [confirmar, setConfirmar] = useState<null | { tipo: 'lancar' } | { tipo: 'estornar'; l: Lancamento }>(null)

  // A lista segue o MESMO período do impresso: o que se vê é o que se
  // imprime. Período incompleto (digitando a data) não recarrega. O último
  // número do razão (o "nada mudou") vem de todos os lançamentos, não só dos
  // do período — lançar com a lista filtrada continua seguro.
  const periodoOk = periodoValido(periodo.de, periodo.ate)
  const carregar = useCallback(async () => {
    if (!periodoOk) return
    setErro('')
    const q = new URLSearchParams({ clientId, de: periodo.de, ate: periodo.ate })
    const r = await pedirJson(`/api/bookkeeping/razao?${q}`)
    if (r?.ok === false || r?.error) { setErro(r.error || 'Falhou ao carregar o diário.'); return }
    setDados(r)
  }, [clientId, periodoOk, periodo.de, periodo.ate])
  useEffect(() => { carregar() }, [carregar])

  const plano = useMemo(() => new Map<string, ContaNoPlano>((dados?.contas || []).map(c => [c.nome, { kind: c.grupo, active: true }])), [dados])
  // A prévia: as linhas como a rota as monta, e a validação dela
  const previa = useMemo(() => {
    const ls = []
    for (let i = 0; i < linhas.length; i++) {
      const l = linhas[i]
      if (!l.conta && !l.debito.trim() && !l.credito.trim()) continue
      const d = l.debito.trim() ? centavosDoTexto(l.debito) : 0
      const k = l.credito.trim() ? centavosDoTexto(l.credito) : 0
      if (d === null || k === null) return { erro: `Linha ${i + 1}: valor inválido (use até dois decimais, sem sinal).`, debitos: 0, creditos: 0 }
      ls.push({ conta: l.conta, debito: d, credito: k, memo: l.memo || null })
    }
    const debitos = ls.reduce((s, l) => s + l.debito, 0), creditos = ls.reduce((s, l) => s + l.credito, 0)
    const v = validarLancamento({ data, memo, motivo: '', linhas: ls }, plano, { conferirMotivo: false })
    return { erro: v.ok === false ? v.erro : '', debitos, creditos, linhas: ls }
  }, [linhas, data, memo, plano])

  const mudarLinha = (i: number, campo: keyof LinhaDoFormulario, valor: string) =>
    setLinhas(ls => ls.map((l, j) => (j === i ? { ...l, [campo]: valor, ...(campo === 'debito' && valor ? { credito: '' } : campo === 'credito' && valor ? { debito: '' } : {}) } : l)))

  const lancar = async (motivo: string, senha: string): Promise<string | null> => {
    const r = await pedirJson('/api/bookkeeping/razao', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId, data, memo, motivo, senha, ultimoNumero: dados?.ultimoNumero ?? 0, linhas: linhas.filter(l => l.conta || l.debito || l.credito) }),
    })
    if (r?.ok !== true) return r?.error || 'Recusado.'
    setMsg(r.message); setConfirmar(null); setNovo(false); setMemo(''); setLinhas([linhaVazia(), linhaVazia()]); carregar()
    return null
  }
  const estornar = async (l: Lancamento, motivo: string, senha: string): Promise<string | null> => {
    const r = await pedirJson('/api/bookkeeping/razao', {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ clientId, acao: 'estornar', id: l.id, motivo, senha }),
    })
    if (r?.ok !== true) return r?.error || 'Recusado.'
    setMsg(r.message); setConfirmar(null); carregar()
    return null
  }

  const caixa = { background: '#fff', borderRadius: 12, padding: '14px 16px', border: '1px solid #e2e8f4', marginBottom: 14 } as const
  const campo = { padding: '7px 9px', border: '1.5px solid #e2e8f4', borderRadius: 8, fontSize: 13, boxSizing: 'border-box' as const, width: '100%' }
  const botao = (cor: string, off = false) => ({ padding: '8px 14px', background: off ? '#c8d0dc' : cor, color: '#fff', border: 'none', borderRadius: 9, fontSize: 13, fontWeight: 700, cursor: off ? 'default' : 'pointer' })

  if (erro) return <div style={{ ...caixa, background: '#fee2e2', color: '#b02020', fontWeight: 700 }}>⚠ {erro} <button onClick={carregar} style={{ marginLeft: 8 }}>Tentar de novo</button></div>
  if (!dados) return <div style={caixa}>Carregando o diário…</div>
  if (!dados.disponivel) return <div style={{ ...caixa, background: '#fff8e6', color: '#7a5a10' }}>⚠ {dados.migracao}</div>

  return (
    <div>
      {msg && (
        <div style={{ marginBottom: 12, padding: '10px 14px', borderRadius: 10, fontSize: 13.5, fontWeight: 700, background: '#e8f5ee', color: '#1a6b4a' }}>
          {msg}<button onClick={() => setMsg('')} style={{ float: 'right', background: 'none', border: 'none', cursor: 'pointer', fontWeight: 800 }}>✕</button>
        </div>
      )}
      <div style={caixa}>
        <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
          <div style={{ fontSize: 14, fontWeight: 800, color: '#0f2340' }}>📓 Diário — lançamentos sem banco</div>
          <div style={{ marginLeft: 'auto', display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
            <SeletorPeriodo valor={periodo} onChange={setPeriodo} compacto />
            <button disabled={!periodoValido(periodo.de, periodo.ate)} style={botao('#0a6a8a', !periodoValido(periodo.de, periodo.ate))}
              onClick={() => window.open(`/api/bookkeeping/razao/relatorio?clientId=${encodeURIComponent(clientId)}&from=${periodo.de}&to=${periodo.ate}`, '_blank')}>
              🖨️ Imprimir diário
            </button>
            {dados.podeLancar && !novo && <button style={botao('#2D3278')} onClick={() => setNovo(true)}>＋ Lançamento manual</button>}
          </div>
        </div>
        <p style={{ fontSize: 12.5, color: '#6a7a9a', margin: '8px 0 0', lineHeight: 1.5 }}>
          Débito e crédito em contas do plano, sem conta bancária — entram no P&amp;L e no Balanço{clientName ? ` de ${clientName}` : ''}.
          O que passa pelo banco é lançamento do Banking. Lançamento gravado não se apaga nem se edita: se estorna.
          {!dados.podeLancar && ' Lançar e estornar é do sócio ou do gerente.'}
        </p>
      </div>

      {novo && dados.podeLancar && (
        <div style={caixa}>
          <div style={{ fontSize: 13.5, fontWeight: 800, color: '#0f2340', marginBottom: 10 }}>Lançamento manual</div>
          <div style={{ display: 'grid', gridTemplateColumns: 'minmax(140px, 180px) 1fr', gap: 10, marginBottom: 10 }}>
            <label style={{ fontSize: 12, fontWeight: 700, color: '#4a5a70' }}>Data
              <input type="date" value={data} max={dados.dataMaxima} onChange={e => setData(e.target.value)} style={campo} /></label>
            <label style={{ fontSize: 12, fontWeight: 700, color: '#4a5a70' }}>Histórico (o que é o lançamento)
              <input value={memo} maxLength={300} onChange={e => setMemo(e.target.value)} placeholder="Ex.: Reclassificação do empréstimo do sócio" style={campo} /></label>
          </div>
          <div style={{ overflowX: 'auto' }}>
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13, minWidth: 560 }}>
              <thead><tr style={{ textAlign: 'left', color: '#4a5a70', fontSize: 11.5 }}>
                <th style={{ padding: 4 }}>Conta</th><th style={{ padding: 4, width: 120 }}>Débito</th><th style={{ padding: 4, width: 120 }}>Crédito</th><th style={{ padding: 4 }}>Memo da linha</th><th style={{ width: 30 }} />
              </tr></thead>
              <tbody>
                {linhas.map((l, i) => (
                  <tr key={i}>
                    <td style={{ padding: 4 }}>
                      <select value={l.conta} onChange={e => mudarLinha(i, 'conta', e.target.value)} style={campo}>
                        <option value="">— escolher a conta —</option>
                        {dados.contas.map(c => <option key={c.nome} value={c.nome}>{c.nome} · {GRUPOS[c.grupo] || c.grupo}</option>)}
                      </select>
                    </td>
                    <td style={{ padding: 4 }}><input inputMode="decimal" value={l.debito} onChange={e => mudarLinha(i, 'debito', e.target.value)} style={{ ...campo, textAlign: 'right' }} /></td>
                    <td style={{ padding: 4 }}><input inputMode="decimal" value={l.credito} onChange={e => mudarLinha(i, 'credito', e.target.value)} style={{ ...campo, textAlign: 'right' }} /></td>
                    <td style={{ padding: 4 }}><input value={l.memo} maxLength={300} onChange={e => mudarLinha(i, 'memo', e.target.value)} style={campo} /></td>
                    <td>{linhas.length > 2 && <button onClick={() => setLinhas(ls => ls.filter((_, j) => j !== i))} style={{ background: 'none', border: 'none', color: '#b02020', cursor: 'pointer', fontWeight: 800 }}>✕</button>}</td>
                  </tr>
                ))}
                <tr style={{ fontWeight: 800, color: '#0f2340' }}>
                  <td style={{ padding: 4 }}><button onClick={() => setLinhas(ls => [...ls, linhaVazia()])} style={{ background: 'none', border: 'none', color: '#2D3278', cursor: 'pointer', fontWeight: 700 }}>＋ linha</button></td>
                  <td style={{ padding: 4, textAlign: 'right' }}>{valorEmDolar(previa.debitos)}</td>
                  <td style={{ padding: 4, textAlign: 'right' }}>{valorEmDolar(previa.creditos)}</td>
                  <td style={{ padding: 4, fontSize: 12, color: previa.debitos === previa.creditos && previa.debitos > 0 ? '#1a6b4a' : '#b02020' }}>
                    {previa.debitos === previa.creditos ? (previa.debitos > 0 ? '✓ fecha' : '') : `diferença ${valorEmDolar(Math.abs(previa.debitos - previa.creditos))}`}
                  </td><td />
                </tr>
              </tbody>
            </table>
          </div>
          {previa.erro && <div style={{ marginTop: 8, fontSize: 12.5, color: '#b02020', fontWeight: 600 }}>⚠ {previa.erro}</div>}
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 12 }}>
            <button onClick={() => setNovo(false)} style={{ ...botao('#fff'), color: '#4a5a70', border: '1.5px solid #e2e8f4' }}>Cancelar</button>
            <button disabled={!!previa.erro} style={botao('#2D3278', !!previa.erro)} onClick={() => setConfirmar({ tipo: 'lancar' })}>Lançar…</button>
          </div>
        </div>
      )}

      <div style={caixa}>
        {dados.lancamentos.length === 0 ? (
          <p style={{ fontSize: 13, color: '#9aaab0', margin: 0 }}>Nenhum lançamento no diário de {fmtDate(periodo.de)} a {fmtDate(periodo.ate)}.</p>
        ) : dados.lancamentos.map(l => {
          const marca = l.numeroDoOriginal ? `estorno do nº ${l.numeroDoOriginal}` : l.numeroDoEstorno ? `estornado pelo nº ${l.numeroDoEstorno}` : ''
          const podeEstornar = dados.podeLancar && l.vivo && l.tipo !== 'abertura'
          return (
            <div key={l.id} style={{ borderBottom: '1px solid #eef1f6', padding: '8px 0', opacity: l.vivo ? 1 : 0.65 }}>
              <div onClick={() => setAberto(aberto === l.id ? null : l.id)} style={{ display: 'flex', gap: 10, alignItems: 'baseline', cursor: 'pointer', flexWrap: 'wrap' }}>
                <span style={{ fontSize: 12.5, color: '#4a5a70', minWidth: 78 }}>{fmtDate(l.data)}</span>
                <span style={{ fontSize: 12.5, fontWeight: 800, color: '#2D3278' }}>nº {l.numero}</span>
                <span style={{ fontSize: 11.5, padding: '1px 8px', borderRadius: 10, background: '#f0f4ff', color: '#2D3278', fontWeight: 700 }}>{l.rotulo}</span>
                <span style={{ fontSize: 13, color: '#0f2340', flex: 1, minWidth: 180 }}>{l.memo}{marca && <span style={{ color: '#8a6a3a' }}> · {marca}</span>}</span>
                <span style={{ fontSize: 13, fontWeight: 700, color: '#0f2340' }}>{valorEmDolar(l.total)}</span>
              </div>
              {aberto === l.id && (
                <div style={{ margin: '8px 0 4px 10px' }}>
                  <div style={{ overflowX: 'auto' }}>
                    <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5, minWidth: 420 }}>
                      <thead><tr style={{ color: '#4a5a70', fontSize: 11, textAlign: 'left' }}><th>Conta</th><th style={{ textAlign: 'right' }}>Débito</th><th style={{ textAlign: 'right' }}>Crédito</th></tr></thead>
                      <tbody>{l.linhas.map(x => (
                        <tr key={x.ordem}>
                          <td style={{ padding: '2px 0', paddingLeft: x.credito ? 18 : 0 }}>{x.conta}{x.memo && x.memo !== l.memo ? <span style={{ color: '#8a9ab0' }}> — {x.memo}</span> : null}</td>
                          <td style={{ textAlign: 'right' }}>{x.debito ? valorEmDolar(x.debito) : ''}</td>
                          <td style={{ textAlign: 'right' }}>{x.credito ? valorEmDolar(x.credito) : ''}</td>
                        </tr>
                      ))}</tbody>
                    </table>
                  </div>
                  <div style={{ fontSize: 11.5, color: '#8a9ab0', marginTop: 6 }}>Motivo: {l.motivo}{l.quem ? ` · por ${l.quem}` : ''}</div>
                  {podeEstornar && (
                    <button onClick={() => setConfirmar({ tipo: 'estornar', l })} style={{ ...botao('#b02020'), marginTop: 8, padding: '6px 12px' }}>↩ Estornar</button>
                  )}
                  {l.vivo && l.tipo === 'abertura' && <div style={{ fontSize: 11.5, color: '#8a6a3a', marginTop: 6 }}>O saldo de abertura sai com o cadastro do bem (aba Bens → Excluir).</div>}
                </div>
              )}
            </div>
          )
        })}
      </div>

      {confirmar?.tipo === 'lancar' && (
        <ConfirmarComSenha titulo="Lançar no diário" motivoMinimo={dados.motivoMinimo} botao="Lançar"
          descricao={`${fmtDate(data)} · ${memo} · ${valorEmDolar(previa.debitos)} a débito e a crédito. Entra no P&L e no Balanço; corrigir depois é estornar.`}
          onConfirmar={lancar} onFechar={() => setConfirmar(null)} />
      )}
      {confirmar?.tipo === 'estornar' && (
        <ConfirmarComSenha titulo={`Estornar o lançamento nº ${confirmar.l.numero}`} motivoMinimo={dados.motivoMinimo} botao="Estornar" cor="#b02020"
          descricao={`O estorno é outro lançamento, na mesma data (${fmtDate(confirmar.l.data)}), com débito e crédito trocados. O original fica, marcado como estornado.${confirmar.l.tipo === 'baixa' ? ' Estornar a baixa devolve o bem a ativo.' : ''}`}
          onConfirmar={(m, s) => estornar(confirmar.l, m, s)} onFechar={() => setConfirmar(null)} />
      )}
    </div>
  )
}
