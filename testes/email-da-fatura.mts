// testes/email-da-fatura.mts — a fatura vai ao cliente por e-mail SEMPRE
//
// Decisão do sócio (12/2026): "os clientes estão reclamando que não estão
// recebendo o invoice por e-mail. Quero que seja enviado por e-mail sempre."
// Cada tentativa fica na trilha da fatura; a lista mostra se saiu; a rotina
// diária tenta de novo o que falhou e avisa a equipe quando o conserto é de
// gente. Aqui: a regra (lib/email-da-fatura.ts) e a rotina inteira
// (lib/email-da-fatura-rotina.ts) contra um banco falso.

import {
  situacaoDoEmail, decidirNovaTentativa, rotuloDoEmail, donoDaFalha, falhaDoServidor,
  ehTentativaDeEmail, tomDaLinha, diaDoEnvio, impedimentoAgora,
  ACOES_DO_EMAIL, ACAO_ALERTA, LIMITE_DE_TENTATIVAS, JANELA_DIAS,
  type LinhaDaTrilha,
} from '../lib/email-da-fatura.ts'
import {
  tentarDeNovoOsEmails, textoDoAlerta, textoDoAlertaGeral, resumoDaRotina,
  ALERTA_DA_FATURA, ALERTA_GERAL, INTERVALO_MS,
} from '../lib/email-da-fatura-rotina.ts'
import { porqueNaoTenta } from '../lib/email-motivo.ts'

let passou = 0, falhou = 0
const eq = (n: string, a: any, b: any) => {
  JSON.stringify(a) === JSON.stringify(b) ? passou++
    : (falhou++, console.log('FALHOU:', n, '\n  obtido:', JSON.stringify(a), '\n  esperado:', JSON.stringify(b)))
}
const ok = (n: string, c: any) => c ? passou++ : (falhou++, console.log('FALHOU:', n))
const contem = (n: string, txt: any, pedaco: string) =>
  String(txt || '').includes(pedaco) ? passou++
    : (falhou++, console.log('FALHOU:', n, '\n  obtido:', JSON.stringify(txt), '\n  devia conter:', pedaco))

// Os textos REAIS de quem escreve o motivo. `porqueNaoTenta` vem do módulo;
// os do Resend são os formatos de `enviarEmail` (lib/avisos.ts), que a
// auditoria confere que continuam iguais.
const SEM_CHAVE = porqueNaoTenta(false, 'a@b.com')!
const SEM_EMAIL = porqueNaoTenta(true, '')!
const INVALIDO = porqueNaoTenta(true, 'joao.silva')!
const resend = (status: number, corpo = '{"message":"x"}') => `o Resend recusou (${status}) usando noreply@peaceontax.com: ${corpo}`
const DOMINIO = resend(403, '{"statusCode":403,"message":"The peaceontax.com domain is not verified."}')
const CHAVE_INVALIDA = resend(401, '{"statusCode":401,"message":"API key is invalid"}')
const ENDERECO = resend(422, '{"statusCode":422,"message":"Invalid `to` field."}')
const LIMITE = resend(429, '{"message":"Too many requests"}')
const FORA = resend(500)
const PRAZO = 'o Resend não respondeu em 10 s'
const REDE = 'falha de rede ao falar com o Resend: fetch failed'

const L = (action: string, created_at: string, next?: any): LinhaDaTrilha => ({ action, created_at, next })
const T0 = '2026-12-10T15:00:00.000Z'
const dia = (n: number, h = 15) => new Date(Date.UTC(2026, 11, 10 + n, h)).toISOString()

// ── De quem é a falha: decide se tenta de novo, se gasta tentativa e quem é avisado ──
eq('sem chave é do servidor', donoDaFalha(SEM_CHAVE), 'servidor')
eq('domínio não verificado (403) é do servidor', donoDaFalha(DOMINIO), 'servidor')
eq('chave inválida (401) é do servidor', donoDaFalha(CHAVE_INVALIDA), 'servidor')
eq('cadastro sem e-mail é do cadastro', donoDaFalha(SEM_EMAIL), 'cadastro')
eq('e-mail inválido é do cadastro', donoDaFalha(INVALIDO), 'cadastro')
eq('cliente não encontrado é do cadastro', donoDaFalha('cliente não encontrado'), 'cadastro')
eq('cadastro com o portal falhando junto ainda é do cadastro',
  donoDaFalha(`${SEM_EMAIL} · e o aviso no portal também falhou: x`), 'cadastro')
eq('endereço recusado (422) é do envio', donoDaFalha(ENDERECO), 'envio')
eq('limite (429) é do envio', donoDaFalha(LIMITE), 'envio')
eq('Resend fora (500) é do envio', donoDaFalha(FORA), 'envio')
eq('sem resposta é do envio', donoDaFalha(PRAZO), 'envio')
eq('rede é do envio', donoDaFalha(REDE), 'envio')
eq('exceção é do envio', donoDaFalha('o aviso falhou: boom'), 'envio')
eq('sem motivo é do envio', donoDaFalha(null), 'envio')
ok('falhaDoServidor: domínio', falhaDoServidor(DOMINIO))
ok('falhaDoServidor: nulo não', !falhaDoServidor(null))
ok('falhaDoServidor: cadastro não', !falhaDoServidor(SEM_EMAIL))
eq('impedimentoAgora é a regra de sempre', impedimentoAgora(true, ''), porqueNaoTenta(true, ''))

// ── Qual linha da trilha é o e-mail DA FATURA ──
for (const a of ACOES_DO_EMAIL) ok(`${a} com email booleano é tentativa`, ehTentativaDeEmail(L(a, T0, { email: false })))
ok('parcelamento criado NÃO é o e-mail da fatura', !ehTentativaDeEmail(L('installment_plan_created', T0, { email: false })))
ok('contrato enviado NÃO é o e-mail da fatura', !ehTentativaDeEmail(L('contract_sent', T0, { email: true })))
ok('sent sem resultado (antes de 12/2026) não diz nada', !ehTentativaDeEmail(L('sent', T0)))
ok('email em texto não vale', !ehTentativaDeEmail(L('sent', T0, { email: 'false' })))
ok('o alerta não é tentativa', !ehTentativaDeEmail(L(ACAO_ALERTA, T0, { motivo: 'x' })))
ok('linha nula', !ehTentativaDeEmail(null))
eq('tom gravado vale', tomDaLinha(L('emailed', T0, { tom: 'debito' })), 'debito')
eq('lembrete antigo pela ação', tomDaLinha(L('reminded', T0, { email: false })), 'lembrete')
eq('o resto é envio', tomDaLinha(L('recurring_invoiced', T0, { email: false })), 'envio')
eq('tom inventado vira o da ação', tomDaLinha(L('sent', T0, { tom: 'xpto' })), 'envio')

// ── A situação: a ÚLTIMA tentativa manda ──
eq('sem tentativa: não se sabe (não é "não saiu")', situacaoDoEmail([L('sent', T0)]), null)
eq('trilha vazia', situacaoDoEmail([]), null)
eq('trilha nula', situacaoDoEmail(null as any), null)
{
  const s = situacaoDoEmail([L('sent', dia(0), { email: false, motivo: FORA }), L('email_retry', dia(1), { email: true })])!
  eq('falhou e depois saiu: enviado', s.situacao, 'enviado')
  eq('saiu: sem motivo', s.motivo, null)
  eq('saiu: zero falhas seguidas', s.falhasSeguidas, 0)
}
{
  const s = situacaoDoEmail([L('email_retry', dia(2), { email: false, motivo: FORA }), L('sent', dia(0), { email: true }),
    L('email_retry', dia(3), { email: false, motivo: PRAZO })])!
  eq('fora de ordem: a mais recente manda', s.situacao, 'falhou')
  eq('motivo da última', s.motivo, PRAZO)
  eq('falhas desde o último que saiu', s.falhasSeguidas, 2)
  eq('as duas contam', s.falhasQueContam, 2)
  eq('quando foi a última', s.em, dia(3))
}
{
  const s = situacaoDoEmail([L('sent', dia(0), { email: false, motivo: SEM_CHAVE }),
    L('email_retry', dia(1), { email: false, motivo: DOMINIO }), L('email_retry', dia(2), { email: false, motivo: SEM_EMAIL }),
    L('email_retry', dia(3), { email: false, motivo: FORA })])!
  eq('servidor e cadastro: seguidas contam tudo', s.falhasSeguidas, 4)
  eq('servidor e cadastro NÃO gastam tentativa', s.falhasQueContam, 1)
}
{
  const s = situacaoDoEmail([L('emailed', dia(0), { email: false, motivo: FORA, tom: 'debito', debitoEm: '2026-12-15T00:00:00Z', referencia: 'Dez 2026' })])!
  eq('extras da última tentativa (a data cortada no dia)', s.extras, { debitoEm: '2026-12-15', referencia: 'Dez 2026' })
  eq('tom da última', s.tom, 'debito')
}
eq('sem extras: nulos', situacaoDoEmail([L('sent', T0, { email: false })])!.extras, { debitoEm: null, referencia: null })
{
  const alertaAntes = [L('sent', dia(0), { email: false, motivo: SEM_EMAIL }), L(ACAO_ALERTA, dia(1), { motivo: SEM_EMAIL }),
    L('resent', dia(2), { email: true }), L('reminded', dia(3), { email: false, motivo: SEM_EMAIL })]
  eq('alerta ANTES do último que saiu não conta', situacaoDoEmail(alertaAntes)!.alertado, false)
  eq('alerta depois da falha conta', situacaoDoEmail([...alertaAntes, L(ACAO_ALERTA, dia(4), { motivo: SEM_EMAIL })])!.alertado, true)
  eq('alerta sem nenhum sucesso conta', situacaoDoEmail([L('sent', dia(0), { email: false }), L(ACAO_ALERTA, dia(1), {})])!.alertado, true)
}
eq('outras linhas da trilha não mudam nada',
  situacaoDoEmail([L('sent', dia(0), { email: true }), L('installment_plan_created', dia(1), { email: false, emailMotivo: 'x' }),
    L('edited', dia(2), { email: false })])!.situacao, 'enviado')

// ── A decisão da rotina ──
const sit = (linhas: LinhaDaTrilha[]) => situacaoDoEmail(linhas)
const decide = (linhas: LinhaDaTrilha[], o: any = {}) => decidirNovaTentativa({
  status: 'sent', situacao: sit(linhas), agora: dia(1), hoje: '2026-12-11', impedeAgora: null, ...o,
})
const falha1 = [L('sent', dia(0), { email: false, motivo: FORA })]
eq('sem tentativa registrada: nada', decide([L('sent', dia(0))]).acao, 'nada')
eq('já saiu: nada', decide([L('sent', dia(0), { email: true })]).acao, 'nada')
eq('falhou, fatura em aberto: tenta', decide(falha1), { acao: 'tentar', tom: 'envio' })
for (const st of ['partial', 'overdue']) eq(`${st} é em aberto`, decide(falha1, { status: st }).acao, 'tentar')
for (const st of ['draft', 'paid', 'void', 'accepted', '']) eq(`${st || 'vazio'} não se reenvia`, decide(falha1, { status: st }).acao, 'nada')
eq('ACH a caminho: nada (convidaria a pagar duas vezes)', decide(falha1, { achEmTransito: true }).acao, 'nada')
eq(`dentro de ${JANELA_DIAS} dias: tenta`, decide(falha1, { agora: dia(JANELA_DIAS) }).acao, 'tentar')
eq(`passou de ${JANELA_DIAS} dias: nada`, decide(falha1, { agora: dia(JANELA_DIAS + 1) }).acao, 'nada')
contem('passou: aponta Reenviar', (decide(falha1, { agora: dia(JANELA_DIAS + 1) }) as any).motivo, 'Reenviar')
eq('data impossível não vira "tenta"', decide([L('sent', 'xx', { email: false })]).acao, 'nada')
{
  const deb = [L('emailed', dia(0), { email: false, motivo: FORA, tom: 'debito', debitoEm: '2026-12-15' })]
  eq('débito ainda por vir: tenta com o tom do débito', decide(deb, { hoje: '2026-12-14' }), { acao: 'tentar', tom: 'debito' })
  eq('débito hoje: ainda tenta', decide(deb, { hoje: '2026-12-15' }).acao, 'tentar')
  eq('débito que já passou: o aviso perdeu a hora', decide(deb, { hoje: '2026-12-16' }).acao, 'nada')
  contem('perdeu a hora: diz a data', (decide(deb, { hoje: '2026-12-16' }) as any).motivo, '12/15/2026')
  eq('envio comum não tem hora', decide(falha1, { hoje: '2027-01-01', agora: dia(5) }).acao, 'tentar')
}
eq('sem chave HOJE: servidor (nem tenta, aviso único)', decide(falha1, { impedeAgora: SEM_CHAVE }), { acao: 'servidor', motivo: SEM_CHAVE })
eq('cadastro sem e-mail HOJE: alerta', decide(falha1, { impedeAgora: SEM_EMAIL }), { acao: 'alertar', motivo: SEM_EMAIL })
eq('cadastro: já alertado, nada', decide([...falha1, L(ACAO_ALERTA, dia(0, 16), {})], { impedeAgora: SEM_EMAIL }).acao, 'nada')
{
  const corrigido = [L('sent', dia(0), { email: false, motivo: SEM_EMAIL }), L(ACAO_ALERTA, dia(0, 16), {}),
    L('email_retry', dia(1), { email: false, motivo: SEM_EMAIL }), L('email_retry', dia(2), { email: false, motivo: SEM_EMAIL }),
    L('email_retry', dia(3), { email: false, motivo: SEM_EMAIL }), L('email_retry', dia(4), { email: false, motivo: SEM_EMAIL })]
  eq('cadastro corrigido depois de dias: tenta (não gastou tentativa)', decide(corrigido, { agora: dia(5) }).acao, 'tentar')
}
const falhas = (n: number, motivo = FORA) => Array.from({ length: n }, (_, k) =>
  L(k ? 'email_retry' : 'sent', dia(k), { email: false, motivo }))
eq(`${LIMITE_DE_TENTATIVAS + 1} falhas (a 1ª + ${LIMITE_DE_TENTATIVAS}): ainda... não, esgotou`,
  decide(falhas(LIMITE_DE_TENTATIVAS + 1), { agora: dia(LIMITE_DE_TENTATIVAS + 1) }).acao, 'alertar')
eq(`${LIMITE_DE_TENTATIVAS} falhas: mais uma tentativa`, decide(falhas(LIMITE_DE_TENTATIVAS), { agora: dia(LIMITE_DE_TENTATIVAS) }).acao, 'tentar')
contem('esgotou: o alerta diz quantas e o motivo', (decide(falhas(4), { agora: dia(4) }) as any).motivo, '4 tentativas sem sucesso')
contem('esgotou: o alerta traz o texto do Resend', (decide(falhas(4), { agora: dia(4) }) as any).motivo, '(500)')
eq('esgotou e já alertou: nada', decide([...falhas(4), L(ACAO_ALERTA, dia(4), {})], { agora: dia(4, 18) }).acao, 'nada')
eq('falhas do SERVIDOR não esgotam: tenta depois do conserto',
  decide(falhas(10, DOMINIO), { agora: dia(10) }).acao, 'tentar')
eq('o servidor voltou a recusar: a rotina descobre tentando', decide(falhas(2, DOMINIO), { agora: dia(2) }).acao, 'tentar')

// ── O rótulo da lista ──
eq('sem tentativa: sem selo', rotuloDoEmail(null), null)
{
  // 02:00 UTC de 16/12 é 21:00 de 15/12 em Malden: o dia é o do escritório.
  const r = rotuloDoEmail(situacaoDoEmail([L('sent', '2026-12-16T02:00:00Z', { email: true })]))!
  eq('saiu: verde com o dia do escritório', r, { ok: true, texto: '✉️ 12/15/2026', titulo: 'E-mail enviado em 12/15/2026' })
}
{
  const r = rotuloDoEmail(situacaoDoEmail([L('sent', dia(0), { email: false, motivo: SEM_EMAIL })]))!
  eq('não saiu: vermelho', [r.ok, r.texto], [false, '⚠️ e-mail não saiu'])
  contem('não saiu: o motivo no title', r.titulo, 'cliente sem e-mail no cadastro')
  contem('uma tentativa: só o dia', r.titulo, '(12/10/2026)')
}
contem('várias tentativas: quantas', rotuloDoEmail(situacaoDoEmail(falhas(3)))!.titulo, '3 tentativas, a última em 12/12/2026')
eq('falha sem motivo gravado', rotuloDoEmail(situacaoDoEmail([L('sent', dia(0), { email: false })]))!.titulo,
  'O e-mail não saiu (12/10/2026): sem motivo registrado')
eq('dia de data impossível', diaDoEnvio('xx'), '')

// ── Varredura: 3.000 trilhas aleatórias, as regras que não podem quebrar ──
{
  let semente = 42
  const rnd = () => (semente = (semente * 1103515245 + 12345) % 2147483648) / 2147483648
  const MOTIVOS = [SEM_CHAVE, SEM_EMAIL, INVALIDO, DOMINIO, CHAVE_INVALIDA, ENDERECO, LIMITE, FORA, PRAZO, REDE, null]
  const ACOES = [...ACOES_DO_EMAIL, ACAO_ALERTA, 'installment_plan_created', 'edited']
  let quebras = 0, tentou = 0, alertou = 0
  for (let k = 0; k < 3000; k++) {
    const n = Math.floor(rnd() * 9)
    const linhas: LinhaDaTrilha[] = []
    for (let i = 0; i < n; i++) {
      const a = ACOES[Math.floor(rnd() * ACOES.length)]
      const saiu = rnd() < 0.3
      linhas.push(L(a, dia(Math.floor(rnd() * 40), Math.floor(rnd() * 24)),
        a === ACAO_ALERTA ? { motivo: 'x' } : { email: saiu, motivo: saiu ? null : MOTIVOS[Math.floor(rnd() * MOTIVOS.length)] }))
    }
    const s = situacaoDoEmail(linhas)
    const impede = [null, null, null, SEM_CHAVE, SEM_EMAIL][Math.floor(rnd() * 5)]
    const d = decidirNovaTentativa({ status: ['sent', 'partial', 'overdue', 'paid', 'draft'][Math.floor(rnd() * 5)],
      situacao: s, agora: dia(Math.floor(rnd() * 45)), hoje: '2026-12-20', impedeAgora: impede })
    const r = rotuloDoEmail(s)
    const ultimaTentativa = [...linhas].filter(ehTentativaDeEmail).sort((a, b) => a.created_at.localeCompare(b.created_at)).pop()
    if (d.acao === 'tentar') tentou++
    if (d.acao === 'alertar') alertou++
    if (!s && r !== null) quebras++                                                   // sem tentativa, sem selo
    if (s && (r!.ok !== (s.situacao === 'enviado'))) quebras++                         // o selo diz o que a situação diz
    if (s && ultimaTentativa && (s.situacao === 'enviado') !== ultimaTentativa.next.email) quebras++ // a última manda
    if (s?.situacao === 'enviado' && d.acao !== 'nada') quebras++                      // o que saiu não se reenvia
    if (d.acao === 'tentar' && (s!.falhasQueContam > LIMITE_DE_TENTATIVAS || impede)) quebras++
    if (d.acao === 'alertar' && s!.alertado) quebras++                                 // nunca dois alertas da mesma falha
    if (d.acao === 'servidor' && impede !== SEM_CHAVE) quebras++
    if (s && s.falhasQueContam > s.falhasSeguidas) quebras++
  }
  eq('varredura: nenhuma regra quebrada em 3.000 trilhas', quebras, 0)
  ok('varredura exercitou "tentar"', tentou > 50)
  ok('varredura exercitou "alertar"', alertou > 50)
}

// ══════════════════ A rotina, contra um banco falso ══════════════════

type Linha = Record<string, any>
function bancoFalso(tabelas: Record<string, Linha[]>, quebra: {
  leitura?: string; contagem?: boolean; alerta?: boolean; consultaDoAlerta?: boolean
} = {}) {
  const t: Record<string, Linha[]> = {}
  for (const [k, v] of Object.entries(tabelas)) t[k] = v.map(x => ({ ...x }))
  t.plan_alerts ||= []; t.invoice_audit ||= []
  const valorDe = (l: Linha, col: string) => {
    const m = col.match(/^(\w+)->>(\w+)$/)
    if (!m) return l[col]
    const v = l[m[1]]?.[m[2]]
    return v === undefined || v === null ? null : String(v)
  }
  const db: any = {
    t,
    from(nome: string) {
      const filtros: ((l: Linha) => boolean)[] = []
      let contar = false, ini = 0, fim = Infinity, lim = Infinity, inserir: Linha | null = null
      const ordens: string[] = []
      const q: any = {
        select(_c: string, o?: any) { contar = !!o?.count; return q },
        in(c: string, vs: any[]) { filtros.push(l => vs.includes(valorDe(l, c))); return q },
        eq(c: string, v: any) { filtros.push(l => String(valorDe(l, c)) === String(v)); return q },
        gte(c: string, v: any) { filtros.push(l => String(valorDe(l, c)) >= String(v)); return q },
        order(c: string) { ordens.push(c); return q },
        range(a: number, b: number) { ini = a; fim = b; return q },
        limit(n: number) { lim = n; return q },
        insert(l: Linha) { inserir = l; return q },
        then(res: any, rej: any) {
          return Promise.resolve().then(() => {
            if (inserir) {
              if (nome === 'plan_alerts' && quebra.alerta) return { error: { message: 'insert recusado' } }
              ;(t[nome] ||= []).push({ created_at: new Date().toISOString(), resolved: false, ...inserir })
              return { error: null }
            }
            if (quebra.leitura === nome) return { data: null, error: { message: `${nome} caiu` }, count: null }
            if (nome === 'plan_alerts' && quebra.consultaDoAlerta) return { data: null, error: { message: 'consulta caiu' } }
            let linhas = (t[nome] || []).filter(l => filtros.every(f => f(l)))
            const total = linhas.length
            for (const c of [...ordens].reverse()) linhas = [...linhas].sort((a, b) => String(a[c] ?? '').localeCompare(String(b[c] ?? '')))
            // O teto do PostgREST: mil por resposta, diga o range o que disser.
            linhas = linhas.slice(ini, Math.min(fim + 1, ini + 1000)).slice(0, lim)
            return { data: linhas, error: null, count: contar ? (quebra.contagem ? total + 5 : total) : null }
          }).then(res, rej)
        },
      }
      return q
    },
  }
  return db
}

const AGORA = new Date('2026-12-15T14:00:00Z')
const fatura = (id: string, o: Linha = {}) => ({ id, number: `INV-${id}`, status: 'sent', client_id: `c-${id}`, plan_id: null,
  total: 350, paid_total: 0, due_date: '2026-12-30', doc_type: 'invoice', payment_plan: 'full', ach_desde: null, ...o })
const cliente = (id: string, email: string | null = `${id}@exemplo.com`) => ({ id: `c-${id}`, email, name: `Cliente ${id}`, business_name: null })
const trilhaFalha = (id: string, quando: string, next: Linha = {}) =>
  ({ invoice_id: id, action: 'sent', created_at: quando, next: { email: false, motivo: FORA, tom: 'envio', ...next } })

// O envio falso faz o que `enviarAoCliente` faz: manda e grava a tentativa.
function envioFalso(respostas: Record<string, { email: boolean; motivo?: string }> = {}) {
  const chamadas: any[] = []
  const enviar = async (db: any, inv: any, o: any) => {
    chamadas.push({ numero: inv.number, ...o })
    const r = respostas[inv.number] || { email: true }
    await db.from('invoice_audit').insert({ invoice_id: inv.id, action: o.acao,
      next: { ...(o.next || {}), email: r.email, motivo: r.motivo || null, tom: o.tom, origem: o.origem,
        ...(o.extras?.debitoEm ? { debitoEm: o.extras.debitoEm } : {}) } })
    return { ...r, trilha: true }
  }
  return { enviar, chamadas }
}
const semEspera = { esperas: 0 }
const esperar = async (ms: number) => { if (ms === INTERVALO_MS) semEspera.esperas++ }

async function rotinas() {
  // 1. A falha de ontem sai hoje, com o mesmo tom, os mesmos extras e SÓ o e-mail.
  {
    const db = bancoFalso({
      invoices: [fatura('1')], clients: [cliente('1')],
      invoice_audit: [trilhaFalha('1', '2026-12-14T15:00:00Z', { tom: 'debito', debitoEm: '2026-12-16', referencia: 'Dez 2026' })],
    })
    const { enviar, chamadas } = envioFalso()
    const r = await tentarDeNovoOsEmails(db, { enviar, temChave: true, agora: AGORA, esperar })
    eq('reenvio: uma candidata', r.candidatas, 1)
    eq('reenvio: uma tentada, saiu', r.tentadas, [{ numero: 'INV-1', ok: true, motivo: null }])
    eq('reenvio: ação e origem', [chamadas[0].acao, chamadas[0].origem, chamadas[0].soEmail], ['email_retry', 'nova_tentativa', true])
    eq('reenvio: o mesmo tom', chamadas[0].tom, 'debito')
    eq('reenvio: os mesmos extras', chamadas[0].extras, { debitoEm: '2026-12-16', referencia: 'Dez 2026' })
    eq('reenvio: a tentativa número 2', chamadas[0].next, { tentativa: 2 })
    eq('reenvio: nenhum alerta', db.t.plan_alerts.length, 0)
    const r2 = await tentarDeNovoOsEmails(db, { enviar, temChave: true, agora: AGORA, esperar })
    eq('rodada seguinte: já saiu, nada a fazer', [r2.candidatas, r2.tentadas.length], [1, 0])
    contem('resumo para o log', resumoDaRotina(r), 'reenviadas 1/1')
  }

  // 2. O Resend recusa a CONTA (domínio): para na primeira, UM aviso, o resto fica.
  {
    const ids = ['1', '2', '3', '4']
    const db = bancoFalso({
      invoices: ids.map(i => fatura(i)), clients: ids.map(i => cliente(i)),
      invoice_audit: ids.map((i, k) => trilhaFalha(i, `2026-12-1${k}T15:00:00Z`)),
    })
    const { enviar, chamadas } = envioFalso(Object.fromEntries(ids.map(i => [`INV-${i}`, { email: false, motivo: DOMINIO }])))
    const r = await tentarDeNovoOsEmails(db, { enviar, temChave: true, agora: AGORA, esperar })
    eq('conta recusada: só UMA tentativa', chamadas.length, 1)
    eq('conta recusada: a falha mais antiga vai primeiro', chamadas[0].numero, 'INV-1')
    eq('conta recusada: as outras ficam para depois', r.adiadas, 3)
    eq('conta recusada: o motivo', r.parouPor, DOMINIO)
    eq('conta recusada: um aviso geral', db.t.plan_alerts.map((a: any) => a.type), [ALERTA_GERAL])
    contem('aviso geral: diz que é para TODOS', db.t.plan_alerts[0].message, 'NENHUM cliente')
    contem('aviso geral: aponta o diagnóstico', db.t.plan_alerts[0].message, '/api/avisos/diag')
    eq('conta recusada: nenhum alerta por fatura', db.t.plan_alerts.filter((a: any) => a.type === ALERTA_DA_FATURA).length, 0)
    const r2 = await tentarDeNovoOsEmails(db, { enviar, temChave: true, agora: new Date(AGORA.getTime() + 3600_000), esperar })
    eq('mesmo dia: o aviso geral não se repete', [r2.avisoGeral, db.t.plan_alerts.length], ['ja_havia', 1])
    // Dez dias de Resend recusando a conta não esgotam ninguém: consertado, sai.
    let ultimo: any = r2
    for (let d = 1; d <= 10; d++) ultimo = await tentarDeNovoOsEmails(db, { enviar, temChave: true, agora: new Date(AGORA.getTime() + d * 86_400_000), esperar })
    eq('dez dias de conta recusada: ninguém foi alertado por fatura', db.t.plan_alerts.filter((a: any) => a.type === ALERTA_DA_FATURA).length, 0)
    const ok2 = envioFalso()
    const r3 = await tentarDeNovoOsEmails(db, { enviar: ok2.enviar, temChave: true, agora: new Date(AGORA.getTime() + 11 * 86_400_000), esperar })
    eq('consertado: as quatro saem', r3.tentadas.map(x => x.ok), [true, true, true, true])
    ok('consertado: rodada sem aviso geral', r3.parouPor === null && ultimo.parouPor === DOMINIO)
  }

  // 3. Sem chave no servidor: nem tenta, um aviso.
  {
    const db = bancoFalso({ invoices: [fatura('1'), fatura('2')], clients: [cliente('1'), cliente('2')],
      invoice_audit: [trilhaFalha('1', '2026-12-14T15:00:00Z'), trilhaFalha('2', '2026-12-14T16:00:00Z')] })
    const { enviar, chamadas } = envioFalso()
    const r = await tentarDeNovoOsEmails(db, { enviar, temChave: false, agora: AGORA, esperar })
    eq('sem chave: nenhum envio', chamadas.length, 0)
    eq('sem chave: o motivo', r.parouPor, SEM_CHAVE)
    eq('sem chave: um aviso geral gravado', [r.avisoGeral, db.t.plan_alerts.length], ['gravado', 1])
    contem('sem chave: o aviso diz a variável', db.t.plan_alerts[0].message, 'RESEND_API_KEY')
  }

  // 4. Cadastro sem e-mail: alerta UMA vez, com a marca na trilha; corrigido, sai.
  {
    const db = bancoFalso({ invoices: [fatura('1', { plan_id: 'p1' })], clients: [cliente('1', null)],
      invoice_audit: [trilhaFalha('1', '2026-12-14T15:00:00Z', { motivo: SEM_EMAIL })] })
    const { enviar, chamadas } = envioFalso()
    const r = await tentarDeNovoOsEmails(db, { enviar, temChave: true, agora: AGORA, esperar })
    eq('sem e-mail: não tenta', chamadas.length, 0)
    eq('sem e-mail: alertou', r.alertadas.map(a => a.numero), ['INV-1'])
    eq('alerta: tipo, plano e cliente', [db.t.plan_alerts[0].type, db.t.plan_alerts[0].plan_id, db.t.plan_alerts[0].client_id],
      [ALERTA_DA_FATURA, 'p1', 'c-1'])
    contem('alerta: o nome do cliente', db.t.plan_alerts[0].message, 'Cliente 1')
    contem('alerta: o que fazer', db.t.plan_alerts[0].message, 'Corrija o e-mail na ficha')
    eq('alerta: a marca na trilha', db.t.invoice_audit.filter((l: any) => l.action === ACAO_ALERTA).length, 1)
    await tentarDeNovoOsEmails(db, { enviar, temChave: true, agora: new Date(AGORA.getTime() + 86_400_000), esperar })
    eq('dia seguinte: não alerta de novo', db.t.plan_alerts.length, 1)
    db.t.clients[0].email = 'corrigido@exemplo.com'
    const r3 = await tentarDeNovoOsEmails(db, { enviar, temChave: true, agora: new Date(AGORA.getTime() + 2 * 86_400_000), esperar })
    eq('ficha corrigida: sai sozinho', r3.tentadas, [{ numero: 'INV-1', ok: true, motivo: null }])
  }

  // 5. O alerta que não entra NÃO deixa a marca: amanhã tenta alertar de novo.
  {
    const db = bancoFalso({ invoices: [fatura('1')], clients: [cliente('1', '')],
      invoice_audit: [trilhaFalha('1', '2026-12-14T15:00:00Z', { motivo: SEM_EMAIL })] }, { alerta: true })
    const r = await tentarDeNovoOsEmails(db, { enviar: envioFalso().enviar, temChave: true, agora: AGORA, esperar })
    eq('alerta recusado: não conta como alertado', r.alertadas.length, 0)
    eq('alerta recusado: sem marca na trilha', db.t.invoice_audit.filter((l: any) => l.action === ACAO_ALERTA).length, 0)
  }

  // 6. Tentativas esgotadas: alerta com o texto do Resend.
  {
    const trilha = [0, 1, 2, 3].map(k => ({ invoice_id: '1', action: k ? 'email_retry' : 'sent',
      created_at: `2026-12-1${k}T15:00:00Z`, next: { email: false, motivo: ENDERECO } }))
    const db = bancoFalso({ invoices: [fatura('1')], clients: [cliente('1')], invoice_audit: trilha })
    const { enviar, chamadas } = envioFalso()
    const r = await tentarDeNovoOsEmails(db, { enviar, temChave: true, agora: AGORA, esperar })
    eq('esgotou: não tenta a quinta', chamadas.length, 0)
    eq('esgotou: alertou', r.alertadas.length, 1)
    contem('esgotou: o alerta traz a recusa', db.t.plan_alerts[0].message, 'Invalid `to` field')
    contem('esgotou: o que fazer', db.t.plan_alerts[0].message, 'Confira o endereço')
  }

  // 7. O que mudou desde a falha manda: paga, cancelada, ACH a caminho.
  {
    const db = bancoFalso({
      invoices: [fatura('1', { status: 'paid' }), fatura('2', { status: 'void' }), fatura('3', { ach_desde: '2026-12-14' }), fatura('4', { status: 'overdue' })],
      clients: ['1', '2', '3', '4'].map(i => cliente(i)),
      invoice_audit: ['1', '2', '3', '4'].map(i => trilhaFalha(i, '2026-12-14T15:00:00Z')),
    })
    const { enviar, chamadas } = envioFalso()
    await tentarDeNovoOsEmails(db, { enviar, temChave: true, agora: AGORA, esperar })
    eq('paga, cancelada e ACH a caminho ficam; a vencida sai', chamadas.map(c => c.numero), ['INV-4'])
  }

  // 8. Simulação: diz o que faria e não grava nada.
  {
    const db = bancoFalso({ invoices: [fatura('1'), fatura('2')], clients: [cliente('1'), cliente('2', null)],
      invoice_audit: [trilhaFalha('1', '2026-12-14T15:00:00Z'), trilhaFalha('2', '2026-12-14T16:00:00Z', { motivo: SEM_EMAIL })] })
    const { enviar, chamadas } = envioFalso()
    const antes = db.t.invoice_audit.length
    const r = await tentarDeNovoOsEmails(db, { enviar, temChave: true, agora: AGORA, esperar, dry: true })
    eq('simulação: as decisões', r.decisoes!.map(d => [d.numero, d.acao]), [['INV-1', 'tentar'], ['INV-2', 'alertar']])
    eq('simulação: nada enviado nem gravado', [chamadas.length, db.t.invoice_audit.length, db.t.plan_alerts.length], [0, antes, 0])
  }

  // 9. Leitura que falha LANÇA — "nenhuma falha" seria mentira.
  for (const tabela of ['invoice_audit', 'invoices', 'clients']) {
    const db = bancoFalso({ invoices: [fatura('1')], clients: [cliente('1')], invoice_audit: [trilhaFalha('1', '2026-12-14T15:00:00Z')] },
      { leitura: tabela })
    let erro = ''
    try { await tentarDeNovoOsEmails(db, { enviar: envioFalso().enviar, temChave: true, agora: AGORA, esperar }) }
    catch (e) { erro = (e as Error).message }
    contem(`${tabela} que cai: lança`, erro, 'caiu')
  }
  {
    const db = bancoFalso({ invoices: [fatura('1')], clients: [cliente('1')], invoice_audit: [trilhaFalha('1', '2026-12-14T15:00:00Z')] },
      { contagem: true })
    let erro = ''
    try { await tentarDeNovoOsEmails(db, { enviar: envioFalso().enviar, temChave: true, agora: AGORA, esperar }) }
    catch (e) { erro = (e as Error).message }
    contem('contagem que não fecha: lança', erro, 'vieram 1 de 6')
  }

  // 10. Mais de mil falhas: a leitura pagina e ninguém fica de fora.
  {
    const n = 1250
    const ids = Array.from({ length: n }, (_, k) => String(k + 1))
    const db = bancoFalso({
      invoices: ids.map(i => fatura(i)), clients: ids.map(i => cliente(i)),
      invoice_audit: ids.map((i, k) => trilhaFalha(i, new Date(Date.UTC(2026, 11, 14, 0, 0, k)).toISOString())),
    })
    const { enviar } = envioFalso()
    const r = await tentarDeNovoOsEmails(db, { enviar, temChave: true, agora: AGORA, esperar, prazoMs: 60_000 })
    eq('1.250 falhas: todas lidas', r.candidatas, n)
    eq('1.250 falhas: todas tentadas', r.tentadas.length, n)
  }

  // 11. Intervalo entre envios e prazo da rodada.
  {
    semEspera.esperas = 0
    const ids = ['1', '2', '3']
    const db = bancoFalso({ invoices: ids.map(i => fatura(i)), clients: ids.map(i => cliente(i)),
      invoice_audit: ids.map(i => trilhaFalha(i, '2026-12-14T15:00:00Z')) })
    await tentarDeNovoOsEmails(db, { enviar: envioFalso().enviar, temChave: true, agora: AGORA, esperar })
    eq('três envios: duas esperas entre eles', semEspera.esperas, 2)
    const db2 = bancoFalso({ invoices: ids.map(i => fatura(i)), clients: ids.map(i => cliente(i)),
      invoice_audit: ids.map(i => trilhaFalha(i, '2026-12-14T15:00:00Z')) })
    const r = await tentarDeNovoOsEmails(db2, { enviar: envioFalso().enviar, temChave: true, agora: AGORA, esperar, prazoMs: -1 })
    eq('prazo acabado: ficam para amanhã', [r.tentadas.length, r.adiadas], [0, 3])
  }

  // 12. A consulta do aviso geral que falha: grava assim mesmo.
  {
    const db = bancoFalso({ invoices: [fatura('1')], clients: [cliente('1')],
      invoice_audit: [trilhaFalha('1', '2026-12-14T15:00:00Z')] }, { consultaDoAlerta: true })
    const r = await tentarDeNovoOsEmails(db, { enviar: envioFalso().enviar, temChave: false, agora: AGORA, esperar })
    eq('consulta do aviso caiu: grava o aviso mesmo assim', [r.avisoGeral, db.t.plan_alerts.length], ['gravado', 1])
  }

  // 13. Os textos dos alertas.
  contem('alerta de cadastro', textoDoAlerta('INV-9', 'Maria', SEM_EMAIL), 'Corrija o e-mail na ficha')
  contem('alerta de envio', textoDoAlerta('INV-9', 'Maria', FORA), 'Confira o endereço')
  contem('alerta diz a fatura e o cliente', textoDoAlerta('INV-9', 'Maria', FORA), 'INV-9 de Maria')
  contem('aviso geral diz a janela', textoDoAlertaGeral(DOMINIO), `${JANELA_DIAS} dias`)
}

await rotinas()
console.log(`email-da-fatura: ${passou} passaram, ${falhou} falharam`)
process.exit(falhou ? 1 : 0)
