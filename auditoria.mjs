#!/usr/bin/env node
// ============================================================
//  AUDITORIA DO PORTAL - confere se o que esta instalado
//  corresponde as decisoes tomadas na construcao.
//
//  Roda em qualquer sistema (Windows, Mac, Linux, Claude Code):
//      npm run auditoria
//
//  E a versao portavel do auditoria.ps1. Alem dos invariantes
//  originais, confere tres coisas que o fluxo de copiar arquivos
//  de ZIP introduziu no passado: texto com acentos corrompidos
//  (mojibake), BOM no inicio de arquivos e arquivos .bak versionados.
//
//  Sai com codigo 1 quando algum invariante falha - serve de trava
//  antes do push.
// ============================================================

import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { execSync } from 'node:child_process'

const raiz = process.cwd()
const cor = process.stdout.isTTY && !process.env.NO_COLOR
const pinta = (c, t) => (cor ? `\x1b[${c}m${t}\x1b[0m` : t)
const verde = t => pinta('32', t), vermelho = t => pinta('31', t)
const amarelo = t => pinta('33', t), ciano = t => pinta('36', t), cinza = t => pinta('90', t)

let falhas = 0
const titulo = t => console.log('\n' + ciano(`=== ${t} ===`))
const ok = t => console.log(verde('[  OK  ]') + `  ${t}`)
const falta = (t, porque) => { falhas++; console.log(vermelho('[FALTA ]') + `  ${t}`); if (porque) console.log(cinza(`           ${porque}`)) }
const ver = t => console.log(amarelo('[ VER  ]') + `  ${t}`)

// Invariante pela AUSENCIA: as vezes o que importa e o que o arquivo NAO faz.
function recusar(nome, arquivo, padrao, porque) {
  const caminho = join(raiz, arquivo)
  if (!existsSync(caminho)) return falta(nome, `arquivo inexistente: ${arquivo}`)
  const conteudo = readFileSync(caminho, 'utf8')
  const achou = padrao instanceof RegExp ? padrao.test(conteudo) : conteudo.includes(padrao)
  achou ? falta(nome, porque) : ok(nome)
}

function checar(nome, arquivo, padrao, porque) {
  const caminho = join(raiz, arquivo)
  if (!existsSync(caminho)) return falta(nome, `arquivo inexistente: ${arquivo}`)
  const conteudo = readFileSync(caminho, 'utf8')
  const achou = padrao instanceof RegExp ? padrao.test(conteudo) : conteudo.includes(padrao)
  achou ? ok(nome) : falta(nome, porque)
}

// Percorre o projeto ignorando o que nao e codigo-fonte
function* arquivos(dir, exts) {
  for (const nome of readdirSync(dir)) {
    if (['node_modules', '.next', '.git', 'out', 'public'].includes(nome)) continue
    const p = join(dir, nome)
    if (statSync(p).isDirectory()) yield* arquivos(p, exts)
    else if (exts.some(e => nome.endsWith(e))) yield p
  }
}
const rel = p => relative(raiz, p).split(sep).join('/')

titulo('MOTOR DE REGRAS (os tres pontos precisam do mesmo motor)')
checar('Importacao: casamento por palavra inteira', 'lib/apply-rules.ts', 'casaTexto', "sem isto 'mobil' pega 'Mobilizat'")
checar('Importacao: limpa metadados de wire', 'lib/apply-rules.ts', 'limparRuido', "sem isto 'bk' pega 'BNF BK:ITAU'")
checar('Aplicar regras: palavra inteira', 'app/api/bookkeeping/categorize/route.ts', 'casaTexto', 'motor divergente')
checar('Aplicar regras: limpa metadados', 'app/api/bookkeeping/categorize/route.ts', 'limparRuido', 'motor divergente')
checar('Criar/editar regra: palavra inteira', 'app/api/bookkeeping/rules/route.ts', 'casaTexto', 'terceiro motor esquecido')
checar('Editar regra grava o escopo (global x cliente)', 'app/api/bookkeeping/rules/route.ts', 'client_id: novoClientId', 'trocar de Global para Cliente respondia ok e nao gravava')
checar('Regra geral nao fica presa a conta de um cliente', 'app/api/bookkeeping/rules/route.ts', 'const contaFinal', 'regra de todos os clientes com conta bancaria de um so')

titulo('TRANSFERENCIAS E CARTAO')
checar("So com 'transfer to/from'", 'lib/apply-rules.ts', 'sentidoTransferencia', 'espelho por valor gerava falsos')
checar('Conta citada tem que ser do cliente', 'lib/apply-rules.ts', 'contasDeFora', 'dinheiro de fora vira transferencia')
checar('Cartao reconhecido pelo nome', 'app/api/bookkeeping/categorize/route.ts', 'cartaoCitado', 'AMEX EPAYMENT sem 4 digitos')
checar('Pagamento dentro do cartao', 'app/api/bookkeeping/categorize/route.ts', 'ehPagamentoNoCartao', 'quitacao viraria receita')

titulo('NON-PROFIT')
checar('Importacao ignora regras gerais', 'lib/apply-rules.ts', 'nonprofit', 'igreja usaria regras de empresa')
checar('Aplicar regras idem', 'app/api/bookkeeping/categorize/route.ts', 'nonprofit', 'idem')
checar('Lista de regras idem', 'app/api/bookkeeping/rules/route.ts', 'nonprofit', 'idem')

titulo('IMPORTACAO DO QUICKBOOKS')
checar('Confere acesso ao cliente', 'app/api/bookkeeping/import-quickbooks/route.ts', 'canAccessClient', 'equipe importaria em cliente errado sem trava')
checar('Mesmo dedupe do CSV/PDF', 'app/api/bookkeeping/import-quickbooks/route.ts', "onConflict: 'client_id,tx_date,description,amount'", 'reenviar o arquivo duplicaria o livro')
checar('Origem marcada como quickbooks', 'app/api/bookkeeping/import-quickbooks/route.ts', "source: 'quickbooks'", 'nao daria para saber de onde veio o lancamento')
checar('Split sem correspondencia fica pendente (nao inventa categoria)', 'app/api/bookkeeping/import-quickbooks/route.ts', "status: categoria ? 'approved' : 'pending'", 'categoria inexistente entraria no livro')

titulo('DATAS NO PADRAO DOS EUA')
checar('Bookkeeping', 'components/BookkeepingTab.tsx', 'fmtDate', 'datas apareciam como no Brasil')
checar('Conciliacao', 'components/ReconcileTab.tsx', 'fmtDate', 'idem')

titulo('FINANCEIRO: PERMISSOES EM TODAS AS ROTAS')
checar('Faturas', 'app/api/billing/invoices/route.ts', 'permissoesFinanceiro', 'rota sem controle de acesso')
checar('Pagamentos', 'app/api/billing/payments/route.ts', 'permissoesFinanceiro', 'rota sem controle de acesso')
checar('Contratos', 'app/api/billing/contratos/route.ts', 'podeMexerEmContrato', 'rota sem controle de acesso')
checar('Parcelamento', 'app/api/billing/installment-plan/route.ts', 'permissoesFinanceiro', 'rota sem controle de acesso')
checar('Impressao', 'app/api/billing/print/route.ts', 'permissoesFinanceiro', 'rota sem controle de acesso')
checar('Link Stripe', 'app/api/billing/stripe-checkout/route.ts', 'permissoesFinanceiro', 'qualquer um geraria cobranca')
checar('Estorno com senha do gerente', 'app/api/billing/payments/route.ts', 'signInWithPassword', 'estorno sem confirmacao')
checar('Fatura nao fica sem itens', 'app/api/billing/invoices/route.ts', 'desfaz para', 'documento vazio (ja aconteceu)')
checar('Catalogo unico', 'app/api/billing/invoices/route.ts', 'pricing_items', 'duas listas de preco')
// O seletor de servico mostra so o NOME (decisao do socio, 12/2026): o preco
// entra no campo Preco ao escolher. Os dois seletores -- fatura e contrato --
// passam pela MESMA funcao, e ela nao olha preco nenhum. Ancora perdida e
// FALHA: sem a funcao ou sem os seletores, nada estaria sendo conferido.
{
  const semCom = a => existsSync(join(raiz, a))
    ? readFileSync(join(raiz, a), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '') : ''
  const fat = semCom('app/dashboard/billing/page.tsx'), con = semCom('components/ContratoItens.tsx')
  const cat = semCom('lib/catalogo-precos.ts')
  const i = cat.indexOf('export function rotulosDoCatalogo')
  const corpo = i >= 0 ? cat.slice(i) : ''
  const opcao = lista => new RegExp(`rotulosDoCatalogo\\(${lista} \\|\\| \\[\\]\\)\\.map\\(sv => \\(\\s*<option key=\\{sv\\.id\\} value=\\{sv\\.id\\}>\\{sv\\.rotulo\\}<\\/option>`)
  const nome = 'Seletor de servico (fatura e contrato): so o nome, pela mesma funcao'
  if (!corpo || !fat || !con) falta(nome, 'ancora perdida: rotulosDoCatalogo ou um dos seletores sumiu -- nada esta sendo conferido')
  else if (!opcao('dados\\.services').test(fat) || !opcao('servicos').test(con))
    falta(nome, 'um seletor deixou de usar rotulosDoCatalogo -- o preco volta ao rotulo pelo caminho que nao passa por ela')
  else if (/(?<!rotulosDoCatalogo)\((dados\.services|servicos) \|\| \[\]\)\.map\(|<option key=\{sv\.id\}[^>]*>[^<]*(preco|money\()/.test(fat + con))
    falta(nome, 'o catalogo virou <option> por fora da funcao, ou com o preco no texto')
  else if (/preco|amount|price|money/.test(corpo))
    falta(nome, 'rotulosDoCatalogo passou a olhar o preco -- o socio nao quer o valor no seletor')
  else ok(nome)
}
checar('Relatorios: so o socio (verRelatorios)', 'app/api/billing/reports/route.ts', 'perms.verRelatorios', 'gerente veria os totais do negocio')
// A leitura dos relatorios mora no leitor comum (o detalhe de cada linha le
// por ele): as DUAS leituras de fatura (por mes e por servico) tiram o
// orcamento, o rascunho e a cancelada.
checar('Relatorios: orcamento e rascunho fora do faturamento', 'lib/relatorios-financeiro-servidor.ts',
       /lerFaturamento[\s\S]{0,600}?\.eq\('doc_type', 'invoice'\)\.not\('status', 'in', '\(draft,void\)'\)/, 'faturamento inflado por rascunho/cancelada')
checar('Relatorios: orcamento e rascunho fora do faturamento por servico', 'lib/relatorios-financeiro-servidor.ts',
       /lerServicos[\s\S]{0,800}?\.eq\('invoices\.doc_type', 'invoice'\)\.not\('invoices\.status', 'in', '\(draft,void\)'\)/, 'faturamento por servico inflado por rascunho/cancelada')

titulo('COBRANCA PELO STRIPE: O VALOR QUE A TELA MOSTRA E O QUE A ROTA COBRA')
// O botao "Cobrar no cartao" mostrava o valor digitado e a chamada nao o
// mandava; a rota cobrava o saldo inteiro, sempre -- o cliente que ia pagar
// uma parte via o total na pagina do Stripe. Mesma classe do botao x trava:
// cada arquivo sozinho parecia certo. Agora a tela MANDA o valor, tela e rota
// decidem pela mesma regra pura (lib/cobranca-balcao.ts) e a sessao do Stripe
// nasce pelo valor decidido -- nunca mais por `saldo` direto.
checar('A tela manda o valor digitado ao gerar a cobranca', 'app/dashboard/billing/page.tsx',
       /stripe-checkout'[\s\S]{0,400}?body:\s*JSON\.stringify\(\{[^}]*\bvalor\b/,
       'o botao mostra um valor e a rota cobra outro')
checar('A tela decide o valor pela mesma regra da rota', 'app/dashboard/billing/page.tsx',
       /decidirValorDaCobranca\(/, 'previa da tela diverge da trava')
checar('A rota decide o valor pela regra pura, com o valor pedido', 'app/api/billing/stripe-checkout/route.ts',
       /decidirValorDaCobranca\(\{[\s\S]{0,200}?pedido:\s*body\.valor/, 'rota ignora o valor pedido')
recusar('A sessao do Stripe nao nasce pelo saldo direto', 'app/api/billing/stripe-checkout/route.ts',
        /unit_amount\]':\s*String\(Math\.round\(saldo \* 100\)\)/, 'cobrar o saldo inteiro era o defeito')
checar('A sessao do Stripe nasce pelo valor decidido', 'app/api/billing/stripe-checkout/route.ts',
       /unit_amount\]':\s*String\(Math\.round\(valor \* 100\)\)/, 'o valor decidido tem de ser o cobrado')

titulo('RELATORIOS: NADA DE FORA ENTRA NO SCRIPT')
checar('Barra: destino vai em atributo, nao dentro do script', 'lib/relatorio-barra.ts', 'data-destino=', 'parametro com </script> injetaria codigo na sessao da equipe')
checar('Barra: escapa o que sai em HTML', 'lib/relatorio-barra.ts', 'export function escaparHtml', 'nome de conta da URL viraria HTML')
// O periodo (from/to ou year/month) e remontado na URL do "Voltar ao P&L":
// so entra o que periodoDosParametros validou (data que existe), nunca o
// parametro cru.
checar('Detalhe da conta: periodo validado antes de virar URL', 'app/api/bookkeeping/category-detail/route.ts', /const periodo = periodoDosParametros\(/, 'from/to crus voltariam para o link do Voltar')
recusar('Detalhe da conta: o link do Voltar nao leva parametro cru', 'app/api/bookkeeping/category-detail/route.ts', /pnlUrl[\s\S]{0,200}?sp\.get\(/, 'so data validada entra na URL do P&L')
checar('Detalhe da conta: categoria escapada', 'app/api/bookkeeping/category-detail/route.ts', 'escaparHtml(category)', 'XSS refletido pelo nome da conta')

titulo('RELATORIO CONTABIL: UM PERIODO, FILTRO POR DATA, TODAS AS LINHAS')
// P&L, Balanco, Fornecedores/1099 e o detalhe por conta liam com
// .limit(10000)/.limit(20000) -- o PostgREST corta em 1000 e NAO avisa, e o
// numero de imposto saia truncado em silencio para cliente com mais de mil
// lancamentos aprovados no ano. E cada rota lia o periodo do seu jeito (year,
// year+month, 31/12 fixo), enquanto a tela oferecia so ano e mes. Agora a
// conversao do periodo e UMA (lib/periodo-relatorio.ts: from/to ou year, e
// asOf no Balanco, que e "em tal data"), o filtro e por tx_date (fiscal_year
// nasce dela e so sabe o ano) e a leitura e paginada (lib/paginar.ts). As
// tres telas que abrem relatorio usam o mesmo seletor, senao a tela oferece
// um periodo que a rota nao entende.
{
  const ROTAS = {
    'app/api/bookkeeping/pnl/route.ts':             /periodoDosParametros\(/,
    'app/api/bookkeeping/category-detail/route.ts': /periodoDosParametros\(/,
    'app/api/bookkeeping/vendors/route.ts':         /periodoDosParametros\(/,
    'app/api/bookkeeping/vendors/detalhe/route.ts': /periodoDosParametros\(/,
    'app/api/bookkeeping/balance-sheet/route.ts':   /dataDeCorteDosParametros\(/,
    'app/api/bookkeeping/balance-sheet/detalhe/route.ts': /dataDeCorteDosParametros\(/,
  }
  for (const [arq, periodo] of Object.entries(ROTAS)) {
    const nome = arq.split('/').slice(-2)[0]
    if (!existsSync(join(raiz, arq))) { falta(`${nome}: periodo unico e leitura paginada`, `arquivo inexistente: ${arq}`); continue }
    // Sem comentarios: o comentario que explica o defeito cita `.limit(10000)`
    let codigo = readFileSync(join(raiz, arq), 'utf8').split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
    // O Balanco e o detalhe dele leem pelo leitor comum: a leitura e dele.
    if (/lerLivroDoBalanco\(/.test(codigo) && existsSync(join(raiz, 'lib/balanco-servidor.ts')))
      codigo += '\n' + readFileSync(join(raiz, 'lib/balanco-servidor.ts'), 'utf8').split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
    // Fornecedores e o 1099 (e o detalhe deles) leem pelo leitor comum
    if (/lerLancamentosDoRelatorio\(/.test(codigo) && existsSync(join(raiz, 'lib/relatorio-fornecedores-servidor.ts')))
      codigo += '\n' + readFileSync(join(raiz, 'lib/relatorio-fornecedores-servidor.ts'), 'utf8').split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
    if (!periodo.test(codigo)) falta(`${nome} le o periodo por lib/periodo-relatorio`, 'rota com conta propria de periodo diverge da tela e das irmas')
    else if (/\.limit\(\s*\d{4,}\s*\)/.test(codigo)) falta(`${nome} le todas as linhas`, '.limit(N) a partir de 1000 e truncamento silencioso: o PostgREST para em 1000')
    else if (/\.eq\(\s*'fiscal_year'/.test(codigo)) falta(`${nome} filtra por tx_date`, 'fiscal_year so sabe o ano; trimestre e mes precisam da data')
    // O generico (`todasAsLinhas<T>(`) fica entre o nome e o parentese
    else if (!/todasAsLinhas(<[\s\S]{0,200}?>)?\s*\(/.test(codigo)) falta(`${nome} le todas as linhas`, 'sem todasAsLinhas a leitura para em 1000')
    else ok(`${nome}: periodo unico, filtro por data e leitura paginada`)
  }
  for (const tela of ['components/BookkeepingTab.tsx', 'components/portal/ClientReports.tsx', 'app/dashboard/billing/page.tsx']) {
    checar(`${tela.split('/').pop()} usa o seletor de periodo da casa`, tela, /<SeletorPeriodo\b/, 'periodo calculado na tela diverge do que a rota entende')
  }
  // "Hoje" dos atalhos e o dia do ESCRITORIO, nao o relogio do navegador em UTC
  recusar('O seletor nao usa toISOString para "hoje"', 'components/SeletorPeriodo.tsx', /toISOString\(/, 'as 21h de Malden "este mes" ja era o mes seguinte')
  checar('O seletor usa o dia da firma', 'components/SeletorPeriodo.tsx', /dataDaFirma\(/, 'o atalho tem de nascer no dia do escritorio')
}

titulo('CONCILIACAO BANCARIA: A TELA E A ROTA FAZEM A MESMA CONTA')
// A tela dizia "diferenca 0.00" e a rota recusava "Ainda ha diferenca de
// $3635.15": a rota pedia os marcados ao banco pelos ids numa URL so, e com 965
// lancamentos (um ano de conta corrente) o pedido passava do tamanho aceito, a
// consulta falhava, o erro era ignorado e a soma virava zero. O "Salvar
// progresso" tambem falhava (lote de 500 ids na URL) com mensagem vazia. Agora
// a conta e lib/conciliacao-bancaria.ts, nas duas pontas; a rota le os
// elegiveis pelo FILTRO, paginado; a marcacao vai em lotes de 100.
{
  const R = 'app/api/bookkeeping/reconciliation/route.ts'
  checar('A rota apura pela funcao da conciliacao', R, /apurarConciliacao\(\{/, 'a rota voltaria a somar do seu jeito e discordar da tela')
  checar('A tela apura pela mesma funcao', 'components/ReconcileTab.tsx', /apurarConciliacao\(\{/, 'a tela voltaria a somar do seu jeito e discordar da rota')
  recusar('A soma dos marcados nao vai por lista de ids na URL', R, /\.select\('id, amount'\)[\s\S]{0,200}?\.in\('id'/, 'com centenas de ids o pedido passa do tamanho aceito, falha e a soma vira zero')
  // Paginado E filtrado NA consulta: "ainda nao conciliado" ia para o JS, e
  // cada carregamento lia tambem todos os ja conciliados para joga-los fora.
  checar('Os elegiveis sao lidos em paginas, filtrados na consulta', R,
    /const consulta = \(\) => db\s*\.from\('bank_transactions'\)[\s\S]{0,400}?todasAsLinhas<any>\(\(\) => consulta\(\)\.is\('reconciliation_id', null\)/,
    '.limit(5000) para em mil e corta os recentes; filtrar no JS le os ja conciliados a toa')
  {
    // Sem os comentarios: o cabecalho da rota CONTA a historia do `.limit(5000)`.
    const codigo = existsSync(join(raiz, R))
      ? readFileSync(join(raiz, R), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1') : null
    if (codigo === null) falta('Sem limite que o PostgREST corta', `arquivo inexistente: ${R}`)
    else /\.limit\(\s*\d{4,}\s*\)/.test(codigo)
      ? falta('Sem limite que o PostgREST corta', 'o PostgREST devolve no maximo mil linhas e nao avisa')
      : ok('Sem limite que o PostgREST corta')
  }
  checar('A marcacao vai em lotes pequenos', R, /for \(const lote of emLotes\(ids\)\)/, 'lote de 500 ids passava do tamanho da URL e o Salvar falhava')
  checar('Marcado fora do registro e recusado, nao somado calado', R, /if \(conta\.naoElegiveis\.length\)/, 'lancamento apagado depois de carregar mudaria a soma sem ninguem saber')
  checar('Fecha so depois de marcar', R, /for \(const lote of emLotes\(ids\)\)[\s\S]{0,1500}?status: 'completed'/, 'a conciliacao ficaria fechada com metade dos lancamentos se a marcacao falhasse')
}

titulo('CONCILIACAO BANCARIA: A TELA CARREGA (schema do painel, volume, resposta que nao e JSON)')
// Depois que a rota passou a conferir os erros e a ler TODOS os elegiveis, a
// tela parou de carregar. bank_reconciliations nasceu no PAINEL: o historico
// pedia `completed_at` por nome e, faltando a coluna, o erro (agora conferido)
// derrubava tudo antes dos lancamentos. E, lendo tudo, a resposta podia passar
// dos 4,5 MB da Vercel, que devolve uma PAGINA de erro -- a tela tentava ler
// como JSON. Agora: historico por select('*'), filtro na consulta, teto por
// contagem E por bytes com mensagem que diz o que fazer, gravacao que dispensa
// coluna OPCIONAL avisando (sql/conciliacao-bancaria-v1.sql), tela que le texto
// antes de JSON e linha memorizada (12 mil linhas: ~350 ms por clique -> ~50).
{
  const R = 'app/api/bookkeeping/reconciliation/route.ts'
  const T = 'components/ReconcileTab.tsx'
  const semComentarios = arq => existsSync(join(raiz, arq))
    ? readFileSync(join(raiz, arq), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1') : null
  const rota = semComentarios(R), tela = semComentarios(T)
  if (rota === null || tela === null) falta('Ancoras da conciliacao', `arquivo inexistente: ${rota === null ? R : T}`)
  else {
    // Toda leitura de bank_reconciliations: so `*`, ou colunas que TODA linha
    // tem (id, client_id). Coluna por nome e aposta no que o painel criou.
    const leituras = [...rota.matchAll(/\.from\('bank_reconciliations'\)\s*\.select\('([^']*)'\)/g)].map(m => m[1])
    const apostas = leituras.filter(sel => sel.split(',').map(c => c.trim()).some(c => !['*', 'id', 'client_id'].includes(c)))
    if (!leituras.length) falta('Leitura da conciliacao sem coluna do painel', 'nenhuma leitura de bank_reconciliations encontrada -- a conferencia nao confere nada')
    else if (apostas.length) falta('Leitura da conciliacao sem coluna do painel', `select('${apostas[0]}'): faltando uma coluna no painel, a tela nao carrega`)
    else ok('Leitura da conciliacao sem coluna do painel')

    // Toda escrita passa pela gravacao que dispensa coluna OPCIONAL ausente.
    const escritas = [...rota.matchAll(/db\.from\('bank_(?:reconciliations|transactions)'\)\.(?:update|insert)\(/g)]
    const soltas = escritas.filter(m => !/gravarSemColunasAusentes(?:<any>)?\([^]{0,160}$/.test(rota.slice(Math.max(0, m.index - 200), m.index)))
    if (!escritas.length) falta('Escrita da conciliacao tolera coluna opcional ausente', 'nenhuma escrita encontrada -- a conferencia nao confere nada')
    else if (soltas.length) falta('Escrita da conciliacao tolera coluna opcional ausente', `${soltas.length} escrita(s) fora de gravarSemColunasAusentes: Concluir falharia por causa de completed_at`)
    else ok(`Escrita da conciliacao tolera coluna opcional ausente (${escritas.length} pontos)`)

    if (/conciliacaoEmAndamento\(db, clientId, accountId\)[\s\S]*conciliacaoEmAndamento\(db, clientId, accountId\)/.test(rota)) ok('GET e POST acham a conciliacao em andamento pela mesma consulta')
    else falta('GET e POST acham a conciliacao em andamento pela mesma consulta', 'a tela mostraria os marcados de uma e a rota gravaria em outra')

    const iConta = rota.indexOf('livres.total > TETO_DE_LANCAMENTOS'), iLe = rota.indexOf('await elegiveisDaConta(db, clientId, accountId, statementDate, emAberto')
    if (iConta >= 0 && iLe > iConta) ok('Volume: conta e recusa ANTES de ler as paginas')
    else falta('Volume: conta e recusa ANTES de ler as paginas', 'leria dezenas de paginas para devolver uma resposta que a Vercel recusa')
    const iBytes = rota.indexOf('Buffer.byteLength(corpo) > TETO_DA_RESPOSTA'), iResponde = rota.indexOf('new NextResponse(corpo')
    if (iBytes >= 0 && iResponde > iBytes) ok('Volume: confere os BYTES antes de responder')
    else falta('Volume: confere os BYTES antes de responder', 'acima de 4,5 MB a Vercel troca a resposta por uma pagina de erro')
    if (/export const maxDuration = \d+/.test(rota)) ok('A rota da conciliacao declara o tempo maximo')
    else falta('A rota da conciliacao declara o tempo maximo', 'o padrao da Vercel (10-15 s) decidiria se a tela carrega')
    if (/elegiveis: elegiveis\.map\(linhaParaATela\)/.test(rota)) ok('So vai a tela o pedaco da descricao que ela mostra')
    else falta('So vai a tela o pedaco da descricao que ela mostra', 'descricao de banco de 300 caracteres e o que mais pesa na resposta')

    // A tela: nenhuma resposta lida direto como JSON, e a linha memorizada.
    if (/\.json\(\)/.test(tela)) falta('A tela da conciliacao le texto antes de JSON', 'pagina de erro da Vercel vira "Unexpected token" e a tela fica parada')
    else if (/JSON\.parse\(bruto\)/.test(tela)) ok('A tela da conciliacao le texto antes de JSON')
    else falta('A tela da conciliacao le texto antes de JSON', 'ancora perdida: JSON.parse(bruto) nao encontrado')
    if (/const Linha = memo\(/.test(tela) && /\{txs\.map\(t => <Linha /.test(tela) && /const toggle = useCallback\(/.test(tela))
      ok('Linha da conciliacao memorizada (marcar uma nao redesenha todas)')
    else falta('Linha da conciliacao memorizada (marcar uma nao redesenha todas)', 'com 12 mil lancamentos cada clique levava ~350 ms')
    if (/if \(d\?\.excesso\)/.test(tela)) ok('A tela mostra a recusa por volume como orientacao')
    else falta('A tela mostra a recusa por volume como orientacao', 'a pessoa nao saberia que e para conciliar por partes')
  }
  checar('A migracao traz o schema da conciliacao para o repositorio', 'sql/conciliacao-bancaria-v1.sql',
    /add column if not exists completed_at[\s\S]*add column if not exists reconciled_at/, 'o aviso da rota manda rodar um arquivo que nao acrescenta as colunas')
}

titulo('BOOKKEEPING: A LISTA NAO ESCONDE TRANSACOES (o teto de mil do PostgREST)')
// "O Plaid nao carrega antes de 20/05/2025" era a tela: a rota pedia
// .limit(8000), o PostgREST devolve MIL, e a tela tirava dessa lista cortada as
// abas, o total, os cartoes, os ANOS do seletor e os extratos importados. Agora
// a lista e POR ABA com teto declarado, os numeros saem de uma leitura leve e
// paginada de tudo, os anos vem do banco, e passar do teto vira aviso.
{
  const R = 'app/api/bookkeeping/transactions/route.ts'
  const T = 'components/BookkeepingTab.tsx'
  const semComentarios = arq => existsSync(join(raiz, arq))
    ? readFileSync(join(raiz, arq), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1') : null
  const rota = semComentarios(R), tela = semComentarios(T)
  if (rota === null || tela === null) falta('Ancoras da lista do bookkeeping', `arquivo inexistente: ${rota === null ? R : T}`)
  else {
    const confere = (nome, cond, porque) => cond ? ok(nome) : falta(nome, porque)
    confere('A lista nao pede mais do que o PostgREST entrega', !/\.limit\(\s*\d{4,}\s*\)/.test(rota) && /\.limit\(LIMITE_DA_LISTA\)/.test(rota),
      '.limit(8000) volta mil linhas caladas, e a tela conclui que o resto nao existe')
    confere('A lista e da ABA (grupo de status), filtrada no banco', /\.in\('status', \[\.\.\.STATUS_DO_GRUPO\[grupo\]\]\)/.test(rota),
      'a lista misturada de mil escondia a fila de revisao atras do registro')
    confere('Os numeros saem de uma leitura PAGINADA de tudo', /todasAsLinhas<LinhaLeve>\(leve\)/.test(rota) && /resumirLancamentos\(linhas\.data/.test(rota),
      'contagem sobre a lista cortada trava em 1000')
    confere('A rota devolve contagens, anos, extratos e o tamanho da aba',
      /contagens: resumo\.contagens/.test(rota) && /anos: anosEntre\(/.test(rota) && /extratosImportados:/.test(rota) && /lista: \{ mostrando: txs\.length, total/.test(rota),
      'sem isso a tela volta a contar sobre a lista que recebeu')
    confere('Consulta da lista que falha e erro, nao lista vazia', /const falhou = \(\[\['a lista', lista\.error\]/.test(rota) && /if \(falhou\) return NextResponse\.json/.test(rota),
      'contagem que falha viraria zero na tela')
    confere('A tela pede a lista da aba e recarrega ao trocar de aba', /new URLSearchParams\(\{ clientId, grupo \}\)/.test(tela) && /\[clientId, year, accountFilter, grupo\]/.test(tela),
      'a tela voltaria a carregar a lista misturada')
    confere('As abas contam pelo servidor', /const counts = contagens \? \{/.test(tela), 'contar sobre a lista carregada trava no teto')
    confere('Os anos do seletor vem do banco', /\.\.\.anosDoBanco,/.test(tela), 'o ano que fica todo depois do corte nao aparece para ser escolhido')
    confere('Extrato importado vem do servidor', /new Set\(extratosImportados \?\?/.test(tela), 'o extrato cujas linhas ficaram fora da lista aparece como "Importar" de novo')
    confere('A tela avisa quando a aba passa do teto', /avisoDaLista\(\{/.test(tela) && /\{!loading && avisoDaAba &&/.test(tela), 'passar do teto em silencio e dizer que nao ha mais nada')
  }
}

titulo('PLAID: A SINCRONIZACAO NAO MORRE NO MEIO NEM RECOMECA DO MESMO LUGAR')
// As conexoes tinham last_synced_at um segundo depois de criadas e nenhum outro:
// o botao gravava uma linha por ida ao banco (250 por pagina), o cursor so ia no
// fim, e a funcao cortada pelo tempo recomecava sempre do mesmo ponto -- as mais
// antigas nunca chegavam. Reproduzido: o codigo antigo, morto em 20 s, parava em
// ~470 linhas a cada clique; o novo traz as 3.000 num segundo.
{
  const S = 'lib/plaid-sync.ts', ROTA = 'app/api/plaid/sync/route.ts'
  const semComentarios = arq => existsSync(join(raiz, arq))
    ? readFileSync(join(raiz, arq), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1') : null
  const sync = semComentarios(S), rota = semComentarios(ROTA), pl = semComentarios('lib/plaid.ts'), regras = semComentarios('lib/apply-rules.ts')
  if ([sync, rota, pl, regras].some(x => x === null)) falta('Ancoras da sincronizacao do Plaid', 'arquivo inexistente')
  else {
    const confere = (nome, cond, porque) => cond ? ok(nome) : falta(nome, porque)
    confere('A sincronizacao pagina pelo nucleo (prazo, cursor, mutacao)', /await percorrerSync\(\{/.test(sync), 'o laco proprio parava em 20 paginas e so salvava no fim')
    confere('O cursor e salvo a cada pagina', /salvarCursor: async cursor =>[\s\S]{0,200}?sync_cursor: cursor/.test(sync), 'funcao cortada pelo tempo recomeca do mesmo lugar para sempre')
    confere('A pagina vai numa gravacao so', /\.upsert\(linhas, \{ onConflict: 'plaid_tx_id', ignoreDuplicates: true \}\)\.select\('id'\)/.test(sync)
      && /const lote = await gravar\(novas\)/.test(sync),
      'uma ida ao banco por transacao estoura o tempo da funcao com 24 meses de historico')
    confere('Sem gravar transacao uma a uma no caminho normal', !/for \(const tx of (res|pagina)\.added/.test(sync), 'o laco por linha e o que estourava o tempo')
    confere('Linha recusada pelo banco e contada, nao perdida', /if \(!um\.error\) \{ added \+= \(um\.data \|\| \[\]\)\.length; continue \}/.test(sync)
      && /\{ recusa\(um\.error\); continue \}/.test(sync) && /\n\s*iguais\+\+\n/.test(sync),
      'o cursor passa por cima dela e ela some calada')
    confere('Conexao que deu erro uma vez continua sendo sincronizada', /\.in\('status', \['active', 'error'\]\)/.test(rota), 'um tropeco tirava a conexao do botao para sempre')
    confere('O tempo da rota e dividido entre as conexoes', /prazoMs: Math\.floor\(restante \/ \(items\.length - i\)\)/.test(rota), 'uma conexao lenta mata a funcao com as outras dentro')
    confere('O erro do Plaid leva o CODIGO junto', /erro\.codigo = data\?\.error_code/.test(pl), 'sem o codigo o erro de mutacao nao e reconhecido e a paginacao nao recomeca')
    confere('As regras gravam em lotes que cabem na URL', !/i \+= 400/.test(regras) && /i \+= 100\)/.test(regras), '400 uuids na URL passam do que o gateway aceita, e o erro so deixa de contar')
    // A sincronizacao real: 3.471 novas, "10574 reconhecidas pelas regras" (a
    // fila inteira reaplicada, uma vez por banco) e 29 recusas pela trava de
    // duplicidade que derrubavam o lote inteiro para a gravacao uma a uma --
    // o que comeu o prazo e deixou o Capital One sem rodada.
    confere('As regras contam so quem SAIU de nao reconhecida', /applied \+= fatia\.filter\(id => pendentes\.has\(String\(id\)\)\)\.length/.test(regras)
      && /const pendentes = new Set\(txs\.filter\(t => t\.status === 'pending'\)/.test(regras)
      && /const contarSeEraPendente = \(id: unknown\) => \{ if \(pendentes\.has\(String\(id\)\)\) transferidas\+\+ \}/.test(regras)
      && (regras.match(/transferidas\+\+/g) || []).length === 1
      && (regras.match(/contarSeEraPendente\((t|espelho|espelhoCC)\.id\)/g) || []).length === 4,
      'contar a fila reaplicada inteira dizia "10574 reconhecidas" depois de 3.471 novas (a ponta de transferencia sem espelho e refeita a cada rodada)')
    confere('As regras rodam UMA vez por clique, depois de todos os bancos',
      /aplicarRegras: false/.test(rota) && /\}\s*\n\s*(\/\/[^\n]*\n\s*)*const ruled = totalAdded > 0 \? await applyRulesToClient\(db, clientId\)/.test(readFileSync(join(raiz, ROTA), 'utf8')),
      'por banco, a fila inteira era reaplicada e somada a cada conexao')
    confere('A trava de duplicidade nao derruba o lote para uma a uma', /else if \(ehTravaDeDuplicidade\(lote\.error\)\)[\s\S]{0,900}?separarSuspeitas\(novas, doLivro\.data\)/.test(sync),
      'cada recusa da trava mandava 500 gravacoes uma a uma e comia o prazo da rodada')
    // Sincronizar do comeco de novo: tudo ja esta no livro com o MESMO id. Sem
    // ler o plaid_tx_id do livro, tudo virava suspeita (1.512 idas, contra 25).
    const pag = semComentarios('lib/plaid-paginacao.ts') || ''
    confere('A mesma transacao do Plaid ja gravada nao vira suspeita',
      /\.select\('tx_date, description, amount, source, plaid_tx_id'\)/.test(sync)
      && /if \(e\.plaid_tx_id\) jaGravadas\.add\(String\(e\.plaid_tx_id\)\)/.test(pag)
      && /if \(l\.plaid_tx_id && jaGravadas\.has\(String\(l\.plaid_tx_id\)\)\) \{ livres\.push\(l\); continue \}/.test(pag),
      'sincronizar do comeco de novo voltava as gravacoes uma a uma (1.512 idas para 1.500 transacoes)')
    confere('Recusa da trava e classificada, nao vira "erro tecnico"', /if \(!ehTravaDeDuplicidade\(um\.error\)\) \{ recusa\(um\.error\); continue \}/.test(sync)
      && /if \(gemeaDeOutraOrigem\(origemDaGemea\(linha\)\)\) \{ jaNoLivro\+\+; continue \}/.test(sync),
      'ja estar no livro (veio de extrato) nao e falha; igual no mesmo dia precisa de conferencia com exemplo')
    confere('Quem esta ha mais tempo sem sincronizar vai primeiro', /\.order\('last_synced_at', \{ ascending: true, nullsFirst: true \}\)/.test(rota),
      'na ordem fixa o banco de historico maior comia a rodada e o ultimo ficava sempre sem vez')
    for (const tela of ['components/BookkeepingTab.tsx', 'app/dashboard/caixa/page.tsx']) {
      checar(`${tela.split('/').slice(-2).join('/')} mostra a sincronizacao pela frase da casa`, tela, /mensagemDaSincronizacao\(r\)/,
        '"0 lancamentos novos" sozinho esconde o que falta baixar e o que o banco recusou')
    }
    // Logo depois de CONECTAR o historico quase nunca esta pronto: "0 importados"
    // soava como "nao ha nada", e a primeira leitura que falhava sumia atras do ✓.
    for (const tela of ['app/dashboard/caixa/page.tsx', 'app/portal/bank/page.tsx']) {
      checar(`${tela.split('/').slice(-2).join('/')} diz a verdade logo depois de conectar`, tela, /mensagemDaConexao\(ex, (true|false)\)/,
        '"0 lancamentos importados" soa como "nao ha nada", e a falha da primeira leitura some atras do ✓')
      recusar(`${tela.split('/').slice(-2).join('/')} nao monta a frase de conexao na mao`, tela, /\$\{ex\.sync\?\.added \?\? 0\}/,
        'a frase montada na mao esconde o erro da primeira leitura')
    }
    recusar('A frase de conexao nao promete sincronizacao automatica', 'lib/plaid-paginacao.ts', /automaticamente'/,
      'nao ha sincronizacao automatica: o cliente esperaria algo que nao acontece')
  }
}

titulo('1099: A CONTA MARCADA NO PLANO DECIDE, COM O LIMITE DO ANO')
// A lista fixa no codigo (Contract Labor e Subcontractors) deixava de fora
// advogado, aluguel e toda conta nova, e ninguem fora do codigo mudava isso.
// Decisao do socio: um botao em cada conta de despesa do plano de contas
// (bookkeeping_categories.form_1099), e TODA despesa paga na conta marcada
// entra. Tres regras de lei que a lista nao tinha: o limite muda com o ano
// (600 ate 2025, 2000 a partir de 2026), o cartao de credito vai no 1099-K e
// fica fora, e grafias do mesmo prestador somam juntas. A regra mora em
// lib/relatorio-1099.ts, testada.
// PayPal, Venmo e Cash App pagos pela conta bancaria ENTRAM (decisao do socio,
// 11/2026): a transferencia pessoal nao tem 1099-K, e o 1099 e do pagador -- a
// regra anterior tirava todo Venmo e deixava formulario obrigatorio de fora. A
// excecao da lei (perfil de negocio, "goods & services", vai no 1099-K) o
// extrato nao mostra, entao a LINHA diz quanto veio por plataforma e se o
// prestador so passa do limite com isso. Sem a nota na linha, quem prepara nao
// acha o pagamento de negocio para tirar.
{
  const V = 'app/api/bookkeeping/vendors/route.ts'
  recusar('O 1099 nao usa lista fixa de contas', V, /CATS_1099/, 'a lista fixa ignora a marca que o socio poe no plano de contas')
  checar('O 1099 apura pelo modulo puro', V, /apurar1099\(\{/, 'conta de 1099 feita na rota diverge da testada')
  recusar('A rota do 1099 nao fixa o limite', V, />=\s*(600|2000)\b/, 'o limite muda com o ano: 600 ate 2025, 2000 a partir de 2026')
  checar('O limite do 1099 muda em 2026', 'lib/relatorio-1099.ts', /desde:\s*2026,\s*valor:\s*2000/, 'pagamento a partir de 2026 tem limite de US$ 2.000')
  // "O que e cartao" e UMA definicao (lib/tipo-de-conta.ts): comparar com
  // 'credit_card' deixava o cartao importado do QuickBooks ('credit') entrar
  // no total do 1099. A leitura mora no leitor comum (o detalhe le por ele).
  checar('O cartao de credito fica fora do 1099', 'lib/relatorio-fornecedores-servidor.ts',
         /contasDeCartao: contas\.filter\(a => ehCartao\(a\.type\)\)/, 'pagamento no cartao vai no 1099-K, nao no NEC/MISC')
  recusar('O 1099 nao tem definicao propria de cartao', V, /type === 'credit_card'/, 'cartao importado como credit entraria no 1099')
  recusar('O 1099 nao tira toda plataforma do total', 'lib/relatorio-1099.ts', /if \(viaPlataforma\)[^\n]*continue/,
          'transferencia pessoal por Venmo/PayPal e 1099 do pagador; tirar todas deixa formulario obrigatorio de fora')
  checar('A linha do 1099 leva a nota da plataforma', V, /\$\{esc\(l\.prestador\)\}(<\/a>)?[^\n]{0,80}?<\/b>\$\{notaDaLinha\(l\)\}/,
         'sem a nota quem prepara nao acha o pagamento a perfil de negocio (1099-K) para tirar')
  checar('A nota diz quanto veio por plataforma e quem so passa do limite com isso', V,
         /l\.porPlataforma > 0[\s\S]{0,400}?l\.dependeDaPlataforma/,
         'o prestador que so chega ao limite por Venmo depende do tipo do pagamento no app')
  // A RECUSA, nao a mencao: a funcao aparece tambem na linha que tira a marca
  // de quem muda de grupo, e a primeira versao passava com a recusa desligada.
  // A regra saiu da rota para lib/plano-de-contas.ts (a tela e a rota chamam
  // a mesma), e o banco recusa de novo na gravacao.
  checar('A marca do 1099 so vai em conta de despesa', 'lib/plano-de-contas.ts',
         /if \(f && !ehContaDeDespesa\(kind\)\) return recusa\('Só conta de despesa vai para o 1099\.'\)/,
         'receita marcada para o 1099 nao faz sentido')
  checar('O banco tambem recusa 1099 fora de despesa', 'sql/plano-de-contas-edicao-funcao-v1.sql',
         /p_form_1099 is not null and \(p_form_1099 not in \('NEC', 'MISC'\) or not v_despesa\)/,
         'a gravacao aceitaria a marca numa conta de receita')
  checar('A tela marca o 1099 pela rota', 'app/dashboard/accounts/page.tsx', /form1099:/, 'botao do 1099 sem chamada a rota')
}

titulo('PLANO DE CONTAS: EDITAR E UMA TRANSACAO, E A CONTA DO SISTEMA NAO MUDA')
// O lancamento guarda o NOME da conta, e o P&L trata nome que o plano nao tem
// como DESPESA (`kindMap[c] || 'expense'`). A rota renomeava a conta e depois,
// em idas separadas e sem olhar erro, os lancamentos, as regras e as
// sub-contas: um renomear pela metade mandava a receita da conta antiga para
// as despesas de todos os clientes, e a tela dizia "conta atualizada". Apagar
// tinha o mesmo desenho. E renomear 'Transfer' ou 'Credit Card Payment' fazia
// o motor seguir gravando o nome antigo: toda transferencia nova virava
// despesa. Agora a regra e de lib/plano-de-contas.ts (a tela e a rota chamam a
// mesma) e a gravacao e uma funcao do banco, com trilha, tudo ou nada.
{
  const R = 'app/api/bookkeeping/categories/route.ts'
  const T = 'app/dashboard/accounts/page.tsx'
  const M = 'lib/plano-de-contas.ts'
  const F = 'sql/plano-de-contas-edicao-funcao-v1.sql'
  checar('Editar passa pela regra testada', R, /planoDaEdicao\(\{/, 'regra de edicao feita na rota diverge da que a tela mostra e o teste confere')
  checar('Editar grava numa transacao do banco', R, /db\.rpc\('editar_conta_do_plano'/, 'renomear em idas separadas deixa o livro pela metade quando uma falha')
  checar('Apagar passa pela regra e pela transacao', R, /planoDaRemocao\(\{[\s\S]*?db\.rpc\('apagar_conta_do_plano'/, 'apagar com o movimento em idas separadas deixa lancamento com nome de conta que sumiu')
  checar('Desativar confere lancamento E regra, e grava pela transacao', R,
         /recusaDaDesativacao\([\s\S]{0,400}?db\.rpc\('situacao_da_conta_do_plano'/,
         'regra apontando para conta inativa segue lancando nela a cada importacao')
  // Pela AUSENCIA: a rota nao mexe em lancamento, regra, conta a pagar nem no
  // proprio plano por fora da funcao (o insert do POST e a unica escrita).
  recusar('A rota nao reescreve lancamento, regra ou conta a pagar por conta propria', R,
          /\.from\('(bank_transactions|bookkeeping_rules|firm_bills)'\)\s*\.(update|delete|insert)\(/,
          'a cascata fora da transacao e o defeito que isto conserta')
  recusar('A rota nao altera nem apaga conta por fora da transacao', R,
          /\.from\('bookkeeping_categories'\)\s*\.(update|delete)\(/,
          'conta alterada sem a cascata e sem a trilha')
  recusar('Sub-conta nao se acha por LIKE', R, /\.like\(\s*'name'/,
          'LIKE le "_" e "%" do nome como curinga: renomear Meals_Entertainment levava MealsXEntertainment junto')
  checar('A funcao acha sub-conta pelo prefixo exato', F, /left\(f\.name, char_length\(v_prefixo\)\) = v_prefixo/,
         'sem o prefixo exato a cascata pega conta de outro nome')
  {
    const sql = existsSync(join(raiz, F)) ? readFileSync(join(raiz, F), 'utf8') : ''
    const contar = re => (sql.match(re) || []).length
    contar(/for update;/g) >= 3 && contar(/'mudou_no_meio'/g) >= 3
      ? ok('As tres funcoes travam a conta e recusam se ela mudou desde a leitura')
      : falta('As tres funcoes travam a conta e recusam se ela mudou desde a leitura',
              'duas edicoes ao mesmo tempo deixariam os lancamentos com o nome de uma e a conta com o da outra')
    contar(/insert into bookkeeping_category_audit/g) >= 3
      ? ok('As tres funcoes gravam a trilha na mesma transacao')
      : falta('As tres funcoes gravam a trilha na mesma transacao', 'mudanca no plano de todos os clientes sem rastro (principio 2)')
    const motivoNasDuas = contar(/'motivo_obrigatorio'/g) >= 2
    motivoNasDuas
      ? ok('O banco recusa editar ou apagar conta em uso sem motivo')
      : falta('O banco recusa editar ou apagar conta em uso sem motivo', 'trilha de mudanca no livro nascendo sem o porque')
  }
  checar('Conta em uso mudando pede motivo', R, /if \(plano\.exigeMotivo && motivo\.length < MOTIVO_MINIMO\)/, 'a mudanca alcanca o livro de todos os clientes')
  checar('Mudar o grupo de conta em uso pede a senha', R, /if \(plano\.exigeSenha\) \{\s*const recusa = await conferirSenha\(/,
         'o grupo muda o P&L e o Balanco de anos ja declarados (principio 3)')
  checar('A senha vem do grupo que muda numa conta em uso', M, /const exigeSenha = mudouGrupo && lancamentos > 0/,
         'pedir senha onde nao precisa ensina a digitar sem ler; nao pedir onde precisa e o principio 3 quebrado')
  checar('A tela mostra a previa pela mesma regra da rota', T, /planoDaEdicao\(\{/, 'a tela que calcula por conta propria promete o que a rota recusa')
  checar('Cada conta da lista tem o Editar', T, /lista\.map\(c => \{[\s\S]*?abrirEdicao\(c\)[\s\S]{0,200}?Editar/, 'o botao de editar e por conta, na propria linha')
  // As contas que o CODIGO grava pelo nome: todo literal que os pontos que
  // escrevem `category:` usam tem de estar na lista do sistema. Pega o motor
  // ganhando uma conta nova sem a trava. Nao segue variavel (`cat`, `cat0`):
  // os literais delas sao os mesmos dois, ja na lista.
  {
    const mod = existsSync(join(raiz, M)) ? readFileSync(join(raiz, M), 'utf8') : ''
    const bloco = (/export const CONTAS_DO_SISTEMA[^{]*\{([\s\S]*?)\n\}/.exec(mod) || [])[1] || ''
    const literais = new Set([...bloco.matchAll(/^\s*'([^']+)':/gm)].map(m => m[1]))
    const constantes = new Set([...bloco.matchAll(/^\s*\[(CONTA_[A-Z_]+)\]:/gm)].map(m => m[1]))
    const usados = [], ids = []
    for (const arq of ['lib/apply-rules.ts', 'app/api/bookkeeping/categorize/route.ts', 'app/api/bookkeeping/rules/route.ts',
                       'app/api/bookkeeping/transfer-match/route.ts', 'lib/caixa-recebimentos.ts', 'lib/deposito-match.ts']) {
      if (!existsSync(join(raiz, arq))) continue
      const src = readFileSync(join(raiz, arq), 'utf8')
      for (const m of src.matchAll(/\bcategory:\s*([^,\n}]+)/g)) {
        for (const l of m[1].matchAll(/'([^']+)'/g)) usados.push({ nome: l[1], arq })
        for (const k of m[1].matchAll(/\b(CONTA_[A-Z_]+)\b/g)) ids.push({ nome: k[1], arq })
      }
    }
    if (!bloco || usados.length === 0 || ids.length === 0) {
      falta('Conta que o codigo grava pelo nome e conta do sistema',
            'ancora perdida: nao achei CONTAS_DO_SISTEMA ou nenhum `category:` com nome fixo -- a conferencia nao estaria conferindo nada')
    } else {
      const soltos = [...usados.filter(u => !literais.has(u.nome)), ...ids.filter(u => !constantes.has(u.nome))]
      soltos.length === 0
        ? ok(`Conta que o codigo grava pelo nome e conta do sistema (${new Set(usados.map(u => u.nome)).size} literais, ${new Set(ids.map(u => u.nome)).size} constantes)`)
        : falta('Conta que o codigo grava pelo nome e conta do sistema',
                `fora de CONTAS_DO_SISTEMA: ${soltos.map(s => `"${s.nome}" (${s.arq})`).join(', ')} -- renomear a conta faria o codigo gravar um nome que o plano nao tem, e o P&L o contaria como despesa`)
    }
  }
  checar('A rota recusa nome repetido sem diferenca de caixa ao criar', R, /chaveDaConta\(c\.name\) === chaveDaConta\(clean\)/,
         '"office supplies" ao lado de "Office Supplies" divide o P&L de todos os clientes em duas linhas')
}

titulo('IMPRESSO NAO PUBLICA TEXTO DO BANCO SEM ESCAPAR')
// O nome do cliente e digitado por ele no aceite do convite, o payee nasce da
// descricao do extrato e o nome da conta bancaria vem do Plaid. Os quatro
// impressos interpolavam isso cru no HTML: um nome com <script> rodava na
// sessao de quem abrisse o relatorio, inclusive a do socio.
// O padrao olha a POSICAO de texto (depois de `>`, do travessao e dos icones),
// nao qualquer interpolacao: `${g.cat}` dentro do argumento de catLink, que
// escapa, nao e saida de HTML.
{
  const CRU = /(>|— |🏦 |💳 )\s*\$\{\s*(displayName|name|[a-z]\.payee|[a-z]\.name|g\.cat|c)\s*\}/
  for (const arq of ['app/api/bookkeeping/pnl/route.ts', 'app/api/bookkeeping/balance-sheet/route.ts',
                     'app/api/bookkeeping/vendors/route.ts', 'app/api/bookkeeping/category-detail/route.ts',
                     'app/api/bookkeeping/vendors/detalhe/route.ts', 'lib/relatorio-fornecedores.ts']) {
    recusar(`${arq.split('/').slice(-2)[0]} escapa o que vem do banco`, arq, CRU,
            'nome de cliente, payee ou conta sem escaparHtml vira HTML na sessao da equipe')
  }
}

titulo('IMPRESSOS: VOLTAR E CELULAR')
checar('Barra tem destino fixo alem do Voltar', 'lib/relatorio-barra.ts', 'data-painel=', 'Voltar depende do historico; sem destino fixo nao ha volta garantida')
checar('Todo impresso declara o viewport', 'lib/relatorio-barra.ts', 'export const META_RELATORIO', 'celular renderiza a ~980px e a barra sai do alcance')
for (const imp of [
  'app/api/bookkeeping/pnl/route.ts',
  'app/api/bookkeeping/vendors/route.ts',
  'app/api/bookkeeping/balance-sheet/route.ts',
  'app/api/bookkeeping/category-detail/route.ts',
  'app/api/bookkeeping/balance-sheet/detalhe/route.ts',
  'app/api/billing/print/route.ts',
  'app/api/quotes/[id]/document/route.ts',
  'lib/relatorios-financeiro.ts',
  'lib/relatorio-fornecedores.ts',
  'lib/contract-html.ts',
]) checar(`Viewport em ${imp.split('/').pop()}`, imp, 'META_RELATORIO', 'impresso ilegivel no celular')

titulo('MENU DA FIRMA')
checar('Menu num componente so', 'components/FirmNav.tsx', 'export default function FirmNav', 'menu duplicado em quatro layouts, cada um com itens diferentes')
checar('Menu recolhe ao escolher', 'components/FirmNav.tsx', 'const fechar = ()', 'sanfona ficava aberta depois de escolher (era <details> nativo)')
for (const lay of ['app/dashboard/layout.tsx', 'app/clients/layout.tsx', 'app/invitations/layout.tsx', 'app/settings/layout.tsx'])
  checar(`Layout usa o FirmNav: ${lay.split('/')[1]}`, lay, 'FirmNav', 'layout com menu proprio volta a divergir')

titulo('TEXTO DE <style> NAO LEVA < > &')
// O React escapa o texto de <style>{...}</style> no HTML do servidor (">" vira
// "&gt;") e o navegador NAO desescapa dentro de <style>: o texto que chega e o
// que o cliente monta diferem, a hidratacao falha e o React refaz a pagina
// INTEIRA no navegador. Era assim em toda pagina da firma -- por dois
// comentarios do CSS do menu, "(>= 1100px)" e "(< 1100px)" -- e no painel, onde
// ".pnl-haste > div" ainda era seletor invalido ate o React refazer a pagina.
// Le o texto do <style> (literal ou const do mesmo arquivo, fora os ${...}).
{
  const estilos = []
  for (const p of arquivos(raiz, ['.tsx'])) {
    const src = readFileSync(p, 'utf8')
    for (const m of src.matchAll(/<style[^>]*>\{\s*(`([\s\S]*?)`|(\w+))\s*\}<\/style>/g)) {
      let css = m[2]
      if (m[3]) css = (new RegExp(`const ${m[3]}\\s*=\\s*\`([\\s\\S]*?)\``).exec(src) || [])[1]
      estilos.push({ arq: rel(p), nome: m[3] || 'literal', css })
    }
  }
  if (estilos.length === 0) {
    falta('Texto de <style> sem < > &', 'ancora perdida: nenhum <style>{...}</style> encontrado -- a conferencia nao estaria conferindo nada')
  } else {
    const ruins = []
    for (const e of estilos) {
      if (e.css == null) { ruins.push(`${e.arq}: nao consegui ler ${e.nome} (use literal ou const do mesmo arquivo)`); continue }
      const texto = e.css.replace(/\$\{[^}]*\}/g, '')
      const linha = texto.split('\n').find(l => /[<>&]/.test(l))
      if (linha) ruins.push(`${e.arq}: "${linha.trim().slice(0, 60)}"`)
    }
    ruins.length === 0
      ? ok(`Texto de <style> sem < > & (${estilos.length} blocos)`)
      : falta('Texto de <style> sem < > &', `${ruins.join(' · ')} -- o servidor escapa, a hidratacao falha e a pagina e refeita inteira no navegador`)
  }
}

titulo('CADASTRO DE CLIENTE')
checar('Corpo do pedido nao vai direto para o insert', 'app/api/clients/route.ts', 'camposDoCliente', 'qualquer campo enviado entrava na tabela, inclusive user_id')
checar('Cadastrar manda o convite de acesso', 'app/api/clients/route.ts', 'deveConvidar', 'cliente ficava cadastrado sem nunca receber o login')
checar('Convite sai so pela equipe', 'app/api/send-invite/route.ts', 'auth?.isStaff', 'cliente logado convidava em nome da firma')
checar('Emitir fatura cadastra cliente novo', 'app/dashboard/billing/page.tsx', 'salvarNovoCliente', 'era preciso sair do Financeiro e recomecar a fatura')

recusar('Importar NAO chama o convite', 'app/api/clients/import/route.ts', 'send-invite', 'quase mil convites de uma vez')
checar('Importar diz que nao convidou', 'app/api/clients/import/route.ts', 'Nenhum convite foi enviado', 'a equipe ficaria sem saber que o acesso nao saiu')
checar('Importar mostra o plano antes de gravar', 'app/api/clients/import/route.ts', 'if (!aplicar)', 'gravaria a carteira inteira sem ninguem conferir')
checar('Duplicata e nome, nao e-mail', 'lib/import-clientes.ts', 'export function chaveDoNome', 'dono e empresa dividem o e-mail e sao clientes diferentes')
checar('Importar e de gerente ou socio', 'app/api/clients/import/route.ts', "nivel !== 'owner'", 'qualquer assistente traria a carteira inteira')

checar('Clientes entram por tipo, nao num quadro so', 'app/clients/page.tsx', "params.get('tipo')", 'empresa do ano todo e temporada misturadas no mesmo quadro')
checar('Contagem dos cartoes e feita no banco', 'app/api/clients/route.ts', "resumo') === '1'", 'traria mil cadastros so para contar no navegador')
checar('Situacao da etapa num modulo puro', 'lib/clientes-grupos.ts', 'export function situacaoDaEtapa', 'duas telas contariam o mesmo indicador de jeitos diferentes')
checar('Busca de cliente escapa o curinga', 'lib/clientes-grupos.ts', 'export function buscaLiteral', 'buscar 100% casava com 1000')
checar('Convite do portal na lista de clientes', 'app/clients/page.tsx', 'const convidar =', 'importado ficaria sem caminho para receber o acesso')
checar('Aceitar convite completa o cadastro existente', 'app/api/invite/[token]/route.ts', 'invite.client_id || null', 'criava um SEGUNDO cadastro da mesma pessoa')
checar('Convite guarda de quem e', 'app/api/send-invite/route.ts', 'client_id:    clientId || null', 'o aceite nao saberia qual cadastro completar')

titulo('PAGAMENTO PELO PORTAL')
checar('Fatura: so o dono do cadastro paga', 'app/api/portal/billing/checkout/route.ts', ".eq('client_id', c.id)", 'cliente pagaria fatura de outro')
checar('Fatura: as tres formas num link so', 'lib/stripe-formas.ts', "FORMAS_DO_CLIENTE = ['card', 'us_bank_account', 'klarna']", 'cliente nao escolheria Klarna/ACH')
checar('Fatura: o portal usa a lista unica de formas', 'app/api/portal/billing/checkout/route.ts', 'FORMAS_DO_CLIENTE', 'o portal ofereceria formas diferentes do resto')
checar('Forma inativa na conta nao derruba a sessao', 'lib/stripe-formas.ts', 'sessaoComFormasDisponiveis', 'sem ACH ativo ninguem pagava nem cadastrava debito')
checar('Plano: a sessao passa pela lista de formas disponiveis', 'lib/plan-checkout.ts', 'sessaoComFormasDisponiveis', 'cadastro de debito morreria inteiro por uma forma desativada')
checar('Plaid: idioma do cliente nao bloqueia o banco', 'app/api/plaid/link-token/route.ts', 'idiomaDoPlaid', 'cliente que nao fala ingles nao conectava a conta')
checar('Contrato do fluxo antigo tambem assina no portal', 'app/api/portal/contract-sign/route.ts', 'tornarAssinanteEmbutido', 'cliente ficava sem botao e a fatura parcelada travada')
checar('Plano: so plano liberado pela equipe (awaiting_*)', 'app/api/portal/plan-checkout/route.ts', "['awaiting_entry', 'awaiting_setup']", 'rascunho apareceria para o cliente')
checar('Sessao dos planos numa lib so', 'lib/plan-checkout.ts', 'criarSessaoDoPlano', 'tres rotas montando a sessao de tres jeitos')
checar('Parcela vem da invoice, nao de contador', 'lib/parcela-stripe.ts', 'export async function parcelaDaInvoice', 'evento fora de ordem dava baixa na parcela errada')
checar('Total de parcelas e recontado, nao incrementado', 'lib/parcela-stripe.ts', 'export async function recontarParcelas', 'paid_installments divergia do cronograma')
// A cobranca do Stripe so e ANULADA quando nao representa parcela nenhuma, e
// essa resposta so sai da amarracao idempotente (lib/parcela-stripe.ts,
// testada com banco falso): o evento repetido -- o Stripe entrega pelo menos
// uma vez -- ou o invoice.paid chegando antes acham a parcela ja amarrada, e a
// leitura que falha LANCA (500, o Stripe reenvia). Na primeira versao do
// parcelamento pago por fora, o evento repetido da ULTIMA parcela, ou um
// tropeco do banco, anulava a cobranca legitima.
{
  const W = 'app/api/stripe/webhook/route.ts'
  checar('Cobranca so e anulada quando a amarracao diz sem parcela', W,
         /const destino = await amarrarCobrancaAParcela\(db, plan\.invoice_id, invoice\.id as string\)[\s\S]{0,700}?if \(destino\.acao === 'sem_parcela'\) \{[\s\S]{0,700}?await anularCobrancaSemParcela\(db, stripe, plan, invoice\)/,
         'o evento repetido da ultima parcela, ou uma leitura que falha, anulava a cobranca legitima')
  // Desde 11/2026 (amarracao POR PERIODO) a cobranca tambem se anula quando a
  // parcela do periodo esta PAGA por fora -- e so entao. Cada chamada tem de
  // estar debaixo de `sem_parcela` ou de `status === 'paid'`: anular a
  // cobranca de uma parcela que ainda deve e o cliente sem debito, sem aviso.
  {
    const texto = existsSync(join(raiz, W)) ? readFileSync(join(raiz, W), 'utf8') : ''
    const pontos = [...texto.matchAll(/await anularCobrancaSemParcela\(/g)].map(m => m.index)
    const soltas = pontos.filter(i => !/sem_parcela|status === 'paid'/.test(texto.slice(Math.max(0, i - 700), i)))
    if (!pontos.length) falta('Anular cobranca so sem parcela ou com a parcela paga', 'ancora perdida: nenhuma chamada de anularCobrancaSemParcela')
    else soltas.length
      ? falta('Anular cobranca so sem parcela ou com a parcela paga', `${soltas.length} chamada(s) sem a guarda: anularia a cobranca de parcela que ainda deve`)
      : ok('Anular cobranca so sem parcela ou com a parcela paga')
  }
  for (const [rotulo, re] of [
    ['parcelaDaInvoice lanca quando a leitura falha', /if \(erroAmarrada\) throw[\s\S]{0,800}?if \(erroLivre\) throw/],
    ['A amarracao lanca quando a leitura falha', /if \(error\) throw new Error\(`amarrarCobrancaAParcela[\s\S]{0,1600}?if \(erroAberta\) throw[\s\S]{0,1600}?if \(erroUpdate\) throw/],
    ['A amarracao confere de novo antes de dizer sem parcela', /const depois = await jaAmarrada\(\)\s*return depois != null \? \{ acao: 'ja_amarrada', seq: depois \} : \{ acao: 'sem_parcela' \}/],
    ['A amarracao so grava parcela ainda livre', /\.eq\('seq', seq\)\.is\('stripe_invoice', null\)/],
  ]) checar(rotulo, 'lib/parcela-stripe.ts', re, 'consulta que falha ou entrega repetida viraria "sem parcela" e a cobranca seria anulada')
}
const tiraComentariosP = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
// Recebimento por fora numa fatura parcelada (decisao do socio, 11/2026):
// quem recebe ESCOLHE a parcela, ela nao e debitada no mes dela, o excedente
// abate do fim e cada cobranca do Stripe sai com o que falta da parcela do
// periodo. A regra e UMA (lib/recebimento-parcelado.ts): a tela mostra antes e
// a rota grava pela mesma funcao. Os elos com o Stripe: a amarracao por
// periodo inclui a parcela PAGA (senao a cobranca do mes dela pularia para a
// seguinte, o defeito da regra antiga), o rascunho e abatido no
// invoice.created, o agendamento nasce do cronograma parcela por parcela, e o
// estorno desfaz o que o recebimento mudou.
{
  const R = 'app/api/billing/payments/route.ts'
  const W = 'app/api/stripe/webhook/route.ts'
  const T = 'app/dashboard/billing/page.tsx'
  checar('Recebimento parcelado: a rota decide pela alocacao', R, /decisao = alocarRecebimento\(\{/, 'a rota voltaria a aceitar so a parcela exata da vez')
  checar('Recebimento parcelado: a tela mostra pela mesma funcao', T, /alocarRecebimento\(\{ parcelas: cobranca\.cronograma/, 'a tela mostraria uma coisa e a rota faria outra')
  checar('Recebimento parcelado: a tela manda a parcela clicada', T, /\{ parcela: rParcela \}/, 'a rota aplicaria o valor na proxima parcela, nao na escolhida')
  checar('A amarracao por periodo inclui a parcela paga', 'lib/parcela-stripe.ts', /STATUS_AMARRAVEIS = \['scheduled', 'failed', 'paid'\]/,
         'a cobranca do mes da parcela paga por fora pularia para a seguinte e o cliente seria debitado no mesmo mes')
  checar('O rascunho da cobranca e abatido no invoice.created', W, /event\.type === 'invoice\.created'[\s\S]{0,1800}?abaterCobrancaDaParcela\(db, stripe, plan, invoice, destino\.seq\)/,
         'o Stripe debitaria a parcela inteira mesmo com parte paga por fora')
  checar('O agendamento nasce do cronograma, parcela por parcela', W, /fasesDosValores\(\{ frequencia: plan\.frequency/,
         'n parcelas iguais cobrariam errado o cronograma desigual')
  checar('Parcela paga nao vira falha no debito recusado', W, /alvo && alvo\.status === 'paid'/, 'a parcela paga por fora seria marcada como debito falhado')
  checar('O estorno desfaz o que o recebimento mudou no cronograma', R, /desfazerAlocacao\(dbR, String\(b\.paymentId\)/,
         'o estorno deixaria a parcela quitada e o Stripe sem cobrar um dinheiro que nao entrou')
  checar('O agendamento manual marca a parcela paga antes dele', 'app/api/billing/installment-plan/route.ts',
         /update\(\{ stripe_invoice: PAGA_ANTES_DO_AGENDAMENTO \}\)/, 'a primeira cobrança iria para uma parcela ja paga e a ultima nunca seria cobrada')

  // A cobranca de $0 (periodo de parcela ja paga) tambem se AMARRA, nos tres
  // eventos -- antes ela saia pelo "ignora $0" sem amarrar, e a cobranca do
  // periodo seguinte pegava a parcela dela: o cronograma inteiro escorregava,
  // o cliente era cobrado uma a menos e a ultima ficava aberta para sempre.
  {
    const texto = existsSync(join(raiz, W)) ? tiraComentariosP(readFileSync(join(raiz, W), 'utf8')) : ''
    const bloco = (ev) => {
      const ini = texto.indexOf(`event.type === '${ev}'`)
      if (ini < 0) return null
      const fim = texto.indexOf("event.type === '", ini + 20)
      return texto.slice(ini, fim < 0 ? undefined : fim)
    }
    const rot = 'A cobranca de $0 do parcelamento se amarra antes de sair'
    const fin = bloco('invoice.finalized'), pago = bloco('invoice.paid'), criado = bloco('invoice.created')
    if (!fin || !pago || !criado) falta(rot, 'ancora perdida: bloco do invoice.finalized, .paid ou .created nao encontrado')
    else {
      const problemas = []
      const iAm = fin.indexOf('amarrarCobrancaAParcela('), iZero = fin.indexOf('amount_due ?? 0) <= 0) return')
      if (iAm < 0 || iZero < 0) problemas.push('finalized: ancora perdida')
      else if (iZero < iAm) problemas.push('finalized sai no $0 antes de amarrar')
      if (!/if \(\(invoice\.amount_paid \?\? 0\) <= 0\) \{[\s\S]{0,300}?amarrarCobrancaAParcela\(/.test(pago)) problemas.push('paid sai no $0 sem amarrar')
      const iAmC = criado.indexOf('amarrarCobrancaAParcela(')
      if (iAmC < 0) problemas.push('created: ancora perdida')
      else if (/!==\s*'draft'\)\s*return/.test(criado.slice(0, iAmC))) problemas.push('created sai antes de amarrar quando nao e rascunho')
      problemas.length ? falta(rot, problemas.join('; ')) : ok(rot)
    }
  }
  checar('O abatimento le a cobranca de AGORA, nao a foto do evento', W,
         /async function abaterCobrancaDaParcela[\s\S]{0,900}?const atual = await stripe\.invoices\.retrieve\(invoice\.id as string\)\s*if \(atual\.status !== 'draft'\) return[\s\S]{0,200}?const cobranca = Number\(atual\.total[\s\S]{0,1200}?idempotencyKey: `abatimento-\$\{invoice\.id\}-\$\{cobranca\}-\$\{abatimento\}`/,
         'o evento reenviado depois de outro recebimento criaria um segundo abatimento com o valor errado')
  checar('Debito MENOR que o que falta nao quita a parcela', W,
         /debitoNaParcela\(\{ faltaCentavos[\s\S]{0,200}?if \(debito\.tipo === 'falta'\) \{\s*await debitoAbaixoDaParcela\(/,
         'a parcela ficaria paga com menos e o resto sumiria: fatura com saldo e nenhuma parcela para recebe-lo')
  checar('O debito abaixo deixa a parcela EM ABERTO com o resto', W,
         /async function debitoAbaixoDaParcela[\s\S]{0,1000}?amount: resto \/ 100, status: 'scheduled'/,
         'o resto do debito sumiria do cronograma')
  checar('Entrega repetida do debito que ja quitou a parcela nao vira cobranca a mais', W,
         /const jaAplicado = !!parcela && parcela\.stripeInvoice === invoice\.id && !!parcela\.stripeIntent[\s\S]{0,200}?if \(jaAplicado\) \{\s*await relancarDebitoDaParcela\([^)]*\)\s*\} else if \(parcela && parcela\.status !== 'paid'\)/,
         'refazer a conta leria a parcela ja mexida: a abaixo do devido viraria excesso, a quitada viraria cobranca a mais e a equipe reembolsaria parcela legitima')
  checar('O excedente do debito nao quita parcela com cobranca emitida', W,
         /async function excedenteDoDebito[\s\S]{0,900}?filter\(\(l: any\) => emAberto\(l\) && !emitida\(l\)\)/,
         'a parcela ficaria paga com a cobranca dela ainda aberta no Stripe, que tentaria de novo')
  {
    const rot = 'O estorno desfaz pela diferenca, nao pelo valor antigo'
    const texto = existsSync(join(raiz, R)) ? tiraComentariosP(readFileSync(join(raiz, R), 'utf8')) : ''
    const ini = texto.indexOf('async function desfazerAlocacao')
    const corpo = ini < 0 ? '' : texto.slice(ini, texto.indexOf('\n}\n', ini))
    if (!corpo) falta(rot, 'ancora perdida: desfazerAlocacao nao encontrada')
    else if (!/estornoNaParcela\(\{ linha, mudanca: m \}\)/.test(corpo)) falta(rot, 'desfazerAlocacao nao passa por estornoNaParcela')
    else if (/amount: Number\(m\.de\)/.test(corpo)) falta(rot, 'volta ao valor antigo: apagaria o debito ou o recebimento feito depois')
    else ok(rot)
  }
  {
    const rot = 'A primeira cobranca so se protege com agendamento no Stripe'
    const texto = existsSync(join(raiz, R)) ? readFileSync(join(raiz, R), 'utf8') : ''
    const chamadas = (texto.match(/primeiraCobrancaDo\(/g) || []).length
    const certas = (texto.match(/primeiraCobrancaDo\(cronograma, !!\(plano\.stripe_schedule_id \|\| plano\.stripe_subscription_id\)\)/g) || []).length
    if (!chamadas) falta(rot, 'ancora perdida: nenhuma chamada de primeiraCobrancaDo')
    else chamadas !== certas
      ? falta(rot, `${chamadas - certas} chamada(s) sem dizer se ha agendamento: recusaria abater a parcela 1 de quem ainda nao cadastrou o cartao`)
      : ok(rot)
  }
  // "Receber parcela" na aba Parcelamentos (o sócio não achava onde dar
  // baixa: o recebimento só existia na lista de faturas). Os três elos: a rota
  // decide pela regra pura, a tela pede a chave da rota de pagamentos e abre o
  // MESMO quadro (não uma segunda implementação), e a lista se atualiza.
  checar('Aba Parcelamentos: o servidor decide quem pode receber', 'app/api/billing/installment-plan/route.ts',
         /podeReceber: podeReceberNoParcelamento\(\{/,
         'a tela voltaria a decidir sozinha, e o botao e a trava podem divergir')
  checar('Aba Parcelamentos: o botao pede receber e obedece ao servidor', T,
         /pl\.podeReceber && pcDados\.perms\?\.receber && \([\s\S]{0,160}?receberDoParcelamento\(pl\)/,
         'quem nao pode receber veria o botao e levaria 403, ou quem pode nao o veria')
  checar('Aba Parcelamentos: abre o MESMO quadro de recebimento', T,
         /const receberDoParcelamento = \(pl: any\) => abrirRecebimento\(\{/,
         'um segundo quadro decidiria a parcela de outro jeito')
  checar('Aba Parcelamentos: a lista se atualiza depois do recebimento', T,
         /setApCodigo\(''\); load\(\)[\s\S]{0,140}?if \(aba === 'parcelamentos'\) loadParcelamentos\(\)/,
         'a linha continuaria mostrando a parcela como nao paga')
  checar('Tirar da linha nao alarma cobranca ja paga ou anulada', R,
         /async function tirarDaLinha[\s\S]{0,900}?invoices\.retrieve\(stripeInvoice\)\)\.status\s*return st === 'paid' \|\| st === 'void'/,
         'a parcela reaberta por estorno, recebida depois, daria aviso falso de que o Stripe nao foi avisado')
}

// Cancelar um AGENDAMENTO no Stripe tem `prorate` e `invoice_now` ligados por
// padrao (tipos do stripe-node 23): a parte nao usada do periodo vira credito
// no saldo do cliente no Stripe, que abate sozinho a proxima cobranca dele --
// desconto que o sistema nao ve. Toda chamada diz prorate: false.
{
  const rot = 'Encerrar agendamento no Stripe sem credito proporcional'
  const fontes = [...arquivos(join(raiz, 'app'), ['.ts', '.tsx']), ...arquivos(join(raiz, 'lib'), ['.ts', '.tsx'])]
  const soltas = []
  let total = 0
  for (const f of fontes) {
    const texto = tiraComentariosP(readFileSync(f, 'utf8'))
    for (const m of texto.matchAll(/subscriptionSchedules\.cancel\(([^)]*)\)/g)) {
      total++
      if (!/prorate:\s*false/.test(m[1])) soltas.push(rel(f))
    }
  }
  if (!total) falta(rot, 'ancora perdida: nenhuma chamada de subscriptionSchedules.cancel encontrada')
  else soltas.length ? falta(rot, `sem prorate: false em ${soltas.join(', ')}`) : ok(rot)
}
checar('Webhook usa a lib da parcela', 'app/api/stripe/webhook/route.ts', "from '@/lib/parcela-stripe'", 'webhook voltaria a contar na mao')
checar('Webhook: cobranca anulada no Stripe cancela a fatura aqui', 'app/api/stripe/webhook/route.ts', "event.type === 'invoice.voided'", 'fatura anulada la seguia no contas a receber aqui')
checar('Um plano, uma assinatura', 'app/api/stripe/webhook/route.ts', 'cancelarAssinaturaDuplicada', 'cadastro concluido duas vezes cobrava o cliente em dobro para sempre')
checar('Recobranca e idempotente', 'app/api/billing/recharge/route.ts', 'idempotencyKey', 'dois cliques cobravam duas vezes do cliente')
checar('Plano parado avisa a equipe', 'lib/planos-parados.ts', 'export async function alertarPlanosParados', 'plano esperando o cliente ficava parado para sempre sem ninguem ver')
checar('Cron roda o aviso de plano parado', 'app/api/cron/billing-reminders/route.ts', 'alertarPlanosParados', 'a rotina existiria sem ninguem chamar')
checar('Pagamento fora do Checkout da baixa', 'app/api/stripe/webhook/route.ts', "event.type === 'payment_intent.succeeded'", 'cobranca no leitor seria aprovada e a fatura nunca quitaria')
checar('Um pagamento, dois eventos, um lancamento', 'lib/recebimento-stripe.ts', 'export function filtroDeRecebimento', 'sessao e intent chegam sem ordem e lancariam o recebimento duas vezes')
checar('Os dois caminhos usam o mesmo filtro', 'app/api/stripe/webhook/route.ts', 'filtroDeRecebimento', 'cada caminho olhando so a propria chave volta a duplicar')
checar('Depois do recebimento e uma rotina so', 'app/api/stripe/webhook/route.ts', 'async function depoisDoRecebimento', 'baixa por outro caminho nao encerraria parcelamento nem sairia da linha de cobranca')
checar('Fatura quitada sai com carimbo', 'app/api/billing/print/route.ts', 'carimbo-palavra', 'cliente do balcao saia sem comprovante de quitacao')
checar('Webhook: forma real vem do PaymentIntent', 'app/api/stripe/webhook/route.ts', 'formaDoPagamento', 'cartao entraria como Klarna quando as duas sao oferecidas')
checar('ACH em transito tem estado proprio', 'lib/ach-transito.ts', 'export async function marcarAchEmTransito', 'fatura com dinheiro a caminho era igual a nao paga')
checar('Baixa manual avisa do ACH a caminho', 'app/api/billing/payments/route.ts', 'precisaConfirmarAch', 'Zelle registrado no meio do ACH virava baixa em dobro')
checar('Lembrete nao cobra quem ja pagou por ACH', 'app/api/billing/invoices/route.ts', 'achEmTransito(inv)', 'cliente recebia cobranca do que ja tinha mandado')
checar('Sessao expirada tira a fatura do limbo', 'app/api/stripe/webhook/route.ts', "event.type === 'checkout.session.expired'", 'fatura ficava esperando um ACH que nunca vem')
checar('ACH parado no caminho avisa a equipe', 'lib/ach-transito.ts', 'export async function alertarAchParado', 'debito sem confirmacao ficava invisivel')
checar('Webhook: ACH confirmado dias depois', 'app/api/stripe/webhook/route.ts', 'checkout.session.async_payment_succeeded', 'debito em conta nunca seria registrado')
checar('Webhook: entrada por ACH so ativa com dinheiro confirmado', 'app/api/stripe/webhook/route.ts', "'entry_processing'", 'parcelamento comecaria com entrada que o banco pode devolver')
checar('Webhook: forma real tambem na entrada', 'app/api/stripe/webhook/route.ts', 'metodo: metodoDoTipo(pag.tipo)', 'entrada por ACH entraria no livro como cartao')
checar('Ancora respeita as 48h do Stripe (e a regua do contrato)', 'lib/plan-checkout.ts', 'ancoraDoDebito(', 'cadastro do debito falha quando o dia acordado esta perto')
checar('Portal: fatura sabe se o plano aceita acao', 'app/api/portal/billing/route.ts', 'podeCadastrar', 'fatura parcelada ativa mostraria botao Pagar que a rota recusa')
// O aviso sai por enviarAoCliente (lib/aviso-da-fatura.ts), que manda o e-mail,
// o portal e grava o resultado na trilha -- ver "A FATURA VAI AO CLIENTE POR E-MAIL".
checar('Fatura enviada avisa o cliente', 'app/api/billing/invoices/route.ts', 'enviarAoCliente(db, ', 'cliente nao saberia que tem fatura')

titulo('CONTRATO ASSINADO NO PORTAL')
checar('Assinatura conferida pela API, nao pelo parametro de retorno', 'app/api/portal/contract-return/route.ts', 'getRecipients', 'qualquer um "assinaria" trocando a URL')
checar('Assinatura do cliente marcada na trilha', 'app/api/portal/contract-return/route.ts', "'contract_signed_by_client'", 'nao haveria prova de quando o cliente assinou')
checar('Debito so depois do contrato', 'app/api/portal/plan-checkout/route.ts', 'contratoPendenteDoPlano', 'cliente cadastraria conta antes de autorizar o debito')
checar('Tela de assinatura gerada na hora (clientUserId)', 'lib/docusign.ts', 'createRecipientView', 'sem assinatura embutida o cliente nao assina no portal')

titulo('WEBHOOKS: assinatura conferida')
checar('Stripe (constructEvent valida a assinatura)', 'app/api/stripe/webhook/route.ts', 'constructEvent', 'qualquer um marcaria faturas como pagas')
checar('Twilio WhatsApp (X-Twilio-Signature)', 'app/api/whatsapp/webhook/route.ts', /validarAssinatura|validateRequest|X-Twilio-Signature/i, 'qualquer um inseriria mensagem falsa na conversa')
checar('Twilio SMS (X-Twilio-Signature)', 'app/api/sms/webhook/route.ts', 'validarAssinaturaTwilio', 'qualquer um cancelaria o consentimento de um cliente')
checar('Webhook de SMS liberado no middleware', 'middleware.ts', '/api/sms/webhook', 'a Twilio receberia 401 e reenviaria para sempre')

titulo('COMUNICACAO: travas dentro da biblioteca')
checar('SMS: consentimento/STOP conferidos no envio', 'lib/sms.ts', /consent|opt_out|STOP/i, 'fluxo novo poderia burlar por esquecimento')
checar('SMS: consentimento do portal passa pela lib', 'app/api/portal/sms-consent/route.ts', 'registrarConsentimento', 'trilha (IP, hora, texto) ficaria incompleta')
checar('SMS: texto do consentimento versionado', 'lib/sms-consent-text.ts', 'SMS_CONSENT_VERSION', 'registro antigo nao saberia o que o cliente leu')
checar('Aviso de cobranca usa a lib de avisos (marca e erro tratados)', 'lib/billing-reminders.ts', "from '@/lib/avisos'", 'e-mail duplicado sai com rodape antigo e derruba o cron na falha de rede')
checar('Formato do cliente vem de um lugar so', 'lib/format.ts', 'export function fmtUS', 'cada tela com a sua data e a sua moeda')
checar('Volta do DocuSign alcanca a rota (senao vira JSON 401)', 'middleware.ts', '/api/portal/contract-return', 'sessao expirada devolveria JSON cru em vez do login')
checar('SMS: START sem opt-in anterior nao vira consentimento', 'app/api/sms/webhook/route.ts', "eq('action', 'opt_in')", 'um START criaria consentimento do nada')

titulo('ACESSO: APIs publicas sao lista fechada')
checar('Middleware exige sessao nas demais APIs', 'middleware.ts', 'API_PUBLIC', 'toda /api/ ficaria aberta sem login')
checar('Cron liberado no middleware', 'middleware.ts', "'/api/cron'", 'a Vercel receberia 401 e o aviso nunca sairia')
checar('Cron exige CRON_SECRET (recusa sem a variavel)', 'app/api/cron/billing-reminders/route.ts', 'CRON_SECRET', 'qualquer um dispararia avisos')

titulo('AVISO DE COBRANCA (3 dias antes do debito)')
checar('Agendado na Vercel', 'vercel.json', '/api/cron/billing-reminders', 'rota existe mas nunca roda')
checar('SMS sai pela lib (consentimento conferido)', 'lib/billing-reminders.ts', 'enviarSms', 'aviso burlaria as travas de consentimento')
checar('Idempotente (chave por plano e data)', 'lib/billing-reminders.ts', 'chaveUnica', 'cron rodando duas vezes avisaria duas vezes')
checar('Fica na trilha (plan_audit)', 'lib/billing-reminders.ts', "'reminder_sent'", 'numa contestacao nao haveria prova do aviso')
checar('Datas pelas mesmas regras do checkout', 'lib/billing-reminders.ts', 'nextBillingDayET', 'aviso em dia diferente do debito')

titulo('DEBITO QUE FALHA: A MENSAGEM SO PROMETE O QUE O STRIPE MARCOU')
// A equipe lia "O Stripe fara novas tentativas automaticas" e o cliente "Uma
// nova tentativa sera feita automaticamente" -- sem ninguem saber. No debito em
// conta (ACH) o Stripe NAO tenta de novo por padrao: o cliente esperava um
// debito que nao vinha e a parcela ficava parada. Quem diz e a invoice do
// evento (next_payment_attempt), lida em lib/aviso-de-falha.ts.
{
  const W = 'app/api/stripe/webhook/route.ts'
  recusar('O webhook nao promete nova tentativa por conta propria', W,
          /fará novas tentativas automáticas|nova tentativa será feita automaticamente/i,
          'promessa fixa: no ACH o Stripe nao tenta de novo por padrao, e o cliente fica esperando')
  checar('A mensagem da falha sai da invoice do evento', W,
         /mensagensDaFalha\(\{[\s\S]{0,400}?proximaTentativa:\s*\(invoice as any\)\.next_payment_attempt/,
         'sem a proxima tentativa marcada pelo Stripe, o texto volta a adivinhar')
  checar('Equipe e cliente recebem o texto decidido', W,
         /message:\s*aviso\.equipe,[\s\S]{0,200}?notifyClient\(db, plan\.client_id, aviso\.cliente\)/,
         'mensagem escrita a mao ao lado da regra diverge dela')
  checar('Proxima tentativa nula e "nenhuma", nao "agendada"', 'lib/aviso-de-falha.ts',
         "if (proxima === null) return { situacao: 'nenhuma', data: null }",
         'next_payment_attempt nulo e justamente o caso em que o Stripe nao vai tentar')
}

titulo('TEXTO: acentos corrompidos (mojibake) e BOM')
// Mojibake: UTF-8 lido como Latin-1 e gravado de novo em UTF-8 (o "a" com til
// vira "A" com til seguido de libra; o travessao vira "a" com circunflexo e euro).
// Em portugues, "Ã" so aparece em maiusculas (NÃO, PRESTAÇÃO) e nunca seguido
// de um caractere da faixa U+0080-U+00BF - por isso o padrao nao da falso positivo.
const mojibake = /[\u00C3\u00C2][\u0080-\u00BF]|\u00E2\u20AC/
const exts = ['.ts', '.tsx', '.sql', '.md', '.mjs', '.ps1']
let corrompidos = 0, boms = 0
for (const p of arquivos(raiz, exts)) {
  const texto = readFileSync(p, 'utf8')
  if (texto.charCodeAt(0) === 0xFEFF) { boms++; ver(`BOM no inicio de ${rel(p)}`) }
  const linhas = texto.split('\n')
  for (let i = 0; i < linhas.length; i++) {
    if (mojibake.test(linhas[i])) {
      corrompidos++
      falta(`acentos corrompidos em ${rel(p)}:${i + 1}`, linhas[i].trim().slice(0, 90))
    }
  }
}
if (!corrompidos) ok('nenhum arquivo com acentos corrompidos')
if (!boms) ok('nenhum arquivo com BOM')

titulo('FIRMA x CLIENTE SE DECIDE NUM LUGAR SO (lib/papeis.ts)')
// O convite da equipe grava role = firm|admin|manager|staff; a porta de
// entrada lia role === 'firm'. Quem entrava como staff (o padrao do
// formulario) virava CLIENTE e caia no portal. Agora todos perguntam a
// lib/papeis.ts — e nenhum outro arquivo pode repetir a comparacao.
checar('lib/papeis.ts existe', 'lib/papeis.ts', /export function ehDaFirma/, 'a fonte unica sumiu')
for (const alvo of ['middleware.ts', 'lib/supabase-server.ts', 'lib/api-auth.ts']) {
  checar(`${alvo} pergunta a lib/papeis`, alvo, /from ['"]@\/lib\/papeis['"]/, 'voltou a decidir sozinho')
}
{
  // Ler user_metadata.role e compara-lo com 'firm' e o que nao pode se
  // repetir. Comparar a variavel ja calculada por papelDoLogin e normal.
  const CRU = /(user_)?metadata[^\n]{0,40}\.role\s*===\s*['"]firm['"]/
  let repetem = []
  for (const arq of arquivos(join(raiz, 'app'), ['.ts', '.tsx']))
    if (CRU.test(readFileSync(arq, 'utf8'))) repetem.push(rel(arq))
  for (const arq of ['middleware.ts', 'lib/supabase-server.ts', 'lib/api-auth.ts'])
    if (CRU.test(readFileSync(join(raiz, arq), 'utf8'))) repetem.push(arq)
  repetem.length
    ? falta('Ninguem repete a comparacao role === "firm"', `use ehDaFirma: ${repetem.join(', ')}`)
    : ok('Ninguem repete a comparacao role === "firm"')
}

{
  // O PAPEL NAO PODE SAIR DE user_metadata.
  // user_metadata e gravavel pelo proprio dono do login: com a sessao dele e
  // a anon key do navegador, `auth.updateUser({ data: { role: 'owner' } })`
  // virava firma -- e owner, porque getStaffLevel tambem caia ali. O papel
  // mora em app_metadata, que so a service role escreve.
  // Acesso DIRETO a propriedade, sem medir distancia: medir distancia ja deu
  // falso positivo aqui (user_metadata?.full_name numa linha e .role na
  // seguinte) e ja deixou passar defeito quando a distancia mudou.
  const LE = /user_metadata\s*(\?\.|\.)\s*role\b|user_metadata\s*\[\s*['"]role['"]\s*\]/
  const ESCREVE = /user_metadata:\s*\{[^}]{0,400}?\brole:\s*['"]/s
  let leem = [], escrevem = []
  const candidatos = [...arquivos(join(raiz, 'app'), ['.ts', '.tsx']),
                      ...arquivos(join(raiz, 'lib'), ['.ts']),
                      join(raiz, 'middleware.ts')]
  for (const arq of candidatos) {
    const txt = readFileSync(arq, 'utf8')
    // comentario explicando o historico nao conta
    const codigo = txt.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
    if (LE.test(codigo)) leem.push(rel(arq))
    if (ESCREVE.test(codigo)) escrevem.push(rel(arq))
  }
  leem.length
    ? falta('Ninguem LE o papel de user_metadata', `use papelDoLogin/app_metadata: ${leem.join(', ')}`)
    : ok('Ninguem LE o papel de user_metadata')
  escrevem.length
    ? falta('Ninguem GRAVA o papel em user_metadata', `grave em app_metadata: ${escrevem.join(', ')}`)
    : ok('Ninguem GRAVA o papel em user_metadata')
  // Nos arquivos que DECIDEM acesso, user_metadata nao aparece em codigo de
  // jeito nenhum -- nem numa leitura que a janela do regex acima nao cubra.
  // (A primeira versao desta invariante nao pegou a troca de app_ por user_
  // em lib/papeis.ts: o regex media distancia, e a distancia mudou.)
  for (const arq of ['lib/papeis.ts', 'lib/api-auth.ts', 'lib/staff-perms.ts', 'middleware.ts']) {
    const txt = readFileSync(join(raiz, arq), 'utf8')
    const codigo = txt.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
    const tocaUser = /user_metadata/.test(codigo)
    if (tocaUser) falta(`${arq} nao toca em user_metadata`, 'o campo que o proprio usuario escreve nao decide acesso')
    else ok(`${arq} nao toca em user_metadata`)
  }
  checar('lib/papeis.ts le app_metadata', 'lib/papeis.ts', /app_metadata[\s\S]{0,60}\.role|\.role[\s\S]{0,60}app_metadata|app_metadata as Record/, 'o papel voltou para o campo que o usuario escreve')
}

titulo('AUDITORIA FINANCEIRA: AS TRAVAS DE DINHEIRO')
// Conferir-e-gravar em dois passos nao vale sob concorrencia. O que decide
// dinheiro tem de ser UM passo, no banco.
checar('Estorno manual e atomico no banco', 'app/api/billing/payments/route.ts',
       /rpc\('estornar_recebimento'/,
       'gravar o rastro e apagar o recebimento em dois passos perde o rastro e duplica o estorno')
recusar('Estorno nao grava rastro com erro descartado', 'app/api/billing/payments/route.ts',
        /payment_reversals'\)\.insert\([\s\S]{0,300}?then\(\(\) => null/,
        'se o rastro falhar o recebimento tem de FICAR -- principio 2')
checar('Recebimento acima do saldo e recusado pelo banco', 'sql/recebimento-seguro-v1.sql',
       /Recebimento acima do saldo/, 'a rota confere antes de gravar; a janela fica aberta')
checar('Cronograma e piso da parcela num modulo puro', 'lib/cronograma-parcelas.ts',
       /MINIMO_POR_PARCELA/, 'dinheiro com arredondamento sem teste')
recusar('A rota nao monta cronograma por conta propria', 'app/api/billing/installment-plan/route.ts',
        /function montarCronograma/, 'a conta tem de ser a mesma do modulo testado')
recusar('Relatorio nao corta o periodo em UTC', 'app/api/billing/reports/route.ts',
        /T23:59:59Z`\)/,
        'recebimento das 20h do ultimo dia caia no mes seguinte')
checar('Relatorio usa a janela do escritorio', 'app/api/billing/reports/route.ts',
       /janelaDaFirma\(/, 'o corte do periodo e o do dia da firma')

titulo('A TELA PEDE A MESMA CHAVE QUE A ROTA EXIGE')
// A FALHA DE METODO QUE ISTO FECHA
// As auditorias anteriores olhavam ARQUIVOS: quem chama a rota, qual cliente
// ela alcanca, RLS, erro engolido. Nenhuma perguntou se o BOTAO e a TRAVA
// pedem a mesma coisa -- e eles vivem em arquivos diferentes, entao conferir
// cada um sozinho nunca acha a discrepancia.
// Custou caro: o botao Enviar pedia `cancelar` e a rota exigia `enviar`, e a
// fatura ficava rascunho -- sem chegar ao cliente e sem e-mail. O botao
// Estornar pedia `estornar` e a rota barrava antes em `receber`.
//
// Duas conferencias: a AUTOMATICA, que casa `perms?.X && ... acao(_, 'Y')`
// da tela com `action === 'Y' ... !perms.Z` da rota; e a TABELA, para os
// botoes cujo destino nao da para deduzir lendo.
{
  const tela = readFileSync(join(raiz, 'app/dashboard/billing/page.tsx'), 'utf8')
  const rota = readFileSync(join(raiz, 'app/api/billing/invoices/route.ts'), 'utf8')

  // rota: qual chave cada acao exige
  const exigePorAcao = new Map()
  for (const m of rota.matchAll(/action === '(\w+)'[\s\S]{0,400}?!perms\.(\w+)/g)) {
    if (!exigePorAcao.has(m[1])) exigePorAcao.set(m[1], m[2])
  }

  // tela: qual chave libera cada acao.
  // O `perms` IMEDIATAMENTE ANTERIOR, nao "algum dentro de 400 caracteres" --
  // a primeira versao disto casou `perms?.editar` com o acao('duplicate') da
  // linha seguinte e acusou um defeito que nao existe. Medir distancia de
  // regex ja custou caro neste projeto mais de uma vez.
  const guardas = [...tela.matchAll(/perms\?\.(\w+)/g)].map(m => ({ i: m.index, chave: m[1] }))
  const pedePorAcao = new Map()
  for (const m of tela.matchAll(/acao\([^,]+,\s*'(\w+)'/g)) {
    const antes = guardas.filter(g => g.i < m.index)
    if (!antes.length) continue
    const chave = antes[antes.length - 1].chave
    if (!pedePorAcao.has(m[1])) pedePorAcao.set(m[1], chave)
  }

  let divergem = []
  for (const [acao, pede] of pedePorAcao) {
    const exige = exigePorAcao.get(acao)
    if (!exige) continue
    if (pede !== exige) divergem.push(`${acao}: tela pede ${pede}, rota exige ${exige}`)
  }
  divergem.length
    ? falta('Botao e trava pedem a mesma chave (automatico)', divergem.join(' · '))
    : ok(`Botao e trava pedem a mesma chave (${pedePorAcao.size} acoes conferidas)`)

  // Os que nao dao para deduzir: cada linha e [o que faz, tela, chave da tela, rota, chave da rota]
  const PARES = [
    ['Receber',                'app/dashboard/billing/page.tsx', 'receber',       'app/api/billing/payments/route.ts',         'receber'],
    ['Estornar',               'app/dashboard/billing/page.tsx', 'estornar',      'app/api/billing/payments/route.ts',         'estornar'],
    ['Cobrar de novo',         'app/dashboard/billing/page.tsx', 'receber',       'app/api/billing/recharge/route.ts',         'receber'],
    ['Cancelar parcelamento',  'app/dashboard/billing/page.tsx', 'cancelar',      'app/api/billing/installment-plan/route.ts', 'cancelar'],
    ['Agendar parcelas',       'app/dashboard/billing/page.tsx', 'receber',       'app/api/billing/installment-plan/route.ts', 'receber'],
    ['Relatorios',             'app/dashboard/billing/page.tsx', 'verRelatorios', 'app/api/billing/reports/route.ts',          'verRelatorios'],
  ]
  let semPar = []
  for (const [oque, arqTela, chaveTela, arqRota, chaveRota] of PARES) {
    const t = readFileSync(join(raiz, arqTela), 'utf8')
    const r = readFileSync(join(raiz, arqRota), 'utf8')
    if (!new RegExp(`perms\\??\\.${chaveTela}\\b`).test(t)) semPar.push(`${oque}: a tela nao pede ${chaveTela}`)
    if (!new RegExp(`!perms\\.${chaveRota}\\b`).test(r)) semPar.push(`${oque}: a rota nao exige ${chaveRota}`)
  }
  semPar.length
    ? falta('Botao e trava pedem a mesma chave (tabela)', semPar.join(' · '))
    : ok(`Botao e trava pedem a mesma chave (${PARES.length} pares declarados)`)

  // CONTRATO RECORRENTE: a trava e por NIVEL (socio ou gerente), nao por
  // chave de `perms` -- decisao do socio, porque `receber` tambem se concede
  // a uma pessoa, e com a concessao um assistente passava a definir quanto a
  // carteira paga todo mes.
  //
  // Casar dois textos ("a tela pede X, a rota exige X") nao serve aqui: a
  // regra e uma expressao. Entao a conferencia e mais forte -- A TELA NAO
  // DECIDE. Ela usa a resposta que o servidor mandou pronta, e e o GET que
  // liga as duas pontas. Sem esse elo, botao e trava voltam a poder divergir,
  // que e a falha de metodo que mais custou neste projeto.
  {
    const rota = readFileSync(join(raiz, 'app/api/billing/contratos/route.ts'), 'utf8')
    const tela = readFileSync(join(raiz, 'app/dashboard/billing/page.tsx'), 'utf8')
    const problemas = []

    if (!/const podeMexerEmContrato\s*=\s*\(nivel[\s\S]{0,160}?'owner'[\s\S]{0,60}?'manager'/.test(rota)) {
      problemas.push('a rota nao define podeMexerEmContrato por nivel (owner/manager)')
    }
    // As DUAS portas de escrita: criar e alterar. O nivel vem de
    // getStaffLevel (team_members), nao de `perms`: a concessao individual
    // de `receber` nao pode abrir o contrato.
    const guardas = (rota.match(/if \(!podeMexerEmContrato\(await getStaffLevel\(auth\.userId\)\)\)/g) || []).length
    if (guardas < 2) problemas.push(`so ${guardas} rota(s) de escrita travam por nivel -- esperado POST e PATCH`)
    // O elo: o GET manda a resposta pronta, calculada pela MESMA funcao.
    if (!/podeContrato:\s*podeMexerEmContrato\(nivel\)/.test(rota)) {
      problemas.push('o GET nao manda podeContrato calculado por podeMexerEmContrato')
    }
    // E a tela OBEDECE, em vez de recalcular a regra por conta propria.
    if (!/const podeContrato = !!planosDados\.podeContrato/.test(tela)) {
      problemas.push('a tela nao le podeContrato do servidor')
    }
    // Estreito de proposito: olha a ATRIBUICAO de podeContrato, nao qualquer
    // mencao a nivel na tela. A primeira versao desta conferencia acusou a
    // aba de Autorizacao, que le o nivel por motivo proprio e nao tem nada a
    // ver com contrato -- invariante que reprova codigo certo ensina a
    // cadastrar excecao.
    if (/podeContrato\s*=\s*(?!!!planosDados)[\s\S]{0,120}?nivel/.test(tela)) {
      problemas.push('a tela calcula podeContrato a partir do nivel -- ela tem de obedecer o servidor')
    }
    problemas.length
      ? falta('Contrato recorrente: a trava e por nivel e a tela obedece', problemas.join(' · '))
      : ok('Contrato recorrente: trava por nivel no POST e no PATCH, e a tela obedece o servidor')
  }

  // O estorno tem chave PROPRIA: barrar antes em `receber` torna `estornar`
  // sozinho inutil, e separar as duas coisas e o motivo de existirem duas.
  recusar('Estorno nao e barrado por `receber` antes da chave dele',
          'app/api/billing/payments/route.ts',
          /permissoesFinanceiro\(auth\.userId\)\s*\n\s*if \(!perms\.receber\)/,
          'quem recebe `estornar` sem `receber` via o botao e levava 403')
}

titulo('MANDAR DOCUMENTO AO CLIENTE PEDE A CHAVE `enviar`')
// A tela pedia `cancelar` para o botao Enviar e a rota exigia `enviar`: quem
// recebesse a autorizacao de enviar continuava sem o botao, e a fatura ficava
// rascunho para sempre -- nao chega ao portal do cliente nem sai e-mail.
// Reenviar e Cobrar tinham o mesmo acoplamento, nos dois lados.
recusar('Tela: Enviar nao depende de `cancelar`', 'app/dashboard/billing/page.tsx',
        /status === 'draft' && perms\?\.cancelar/,
        'o botao sumia para quem PODE enviar, e a fatura ficava rascunho')
checar('Tela: Enviar depende de `enviar`', 'app/dashboard/billing/page.tsx',
       /status === 'draft' && perms\?\.enviar/, 'a tela e a rota tem de pedir a mesma chave')
recusar('Rota: reenviar/cobrar nao depende de `cancelar`', 'app/api/billing/invoices/route.ts',
        /action === 'remind'[\s\S]{0,200}?!perms\.cancelar/,
        'mandar documento ao cliente e ENVIAR; soltar cancelar soltava o envio junto')

titulo('POR QUE O CLIENTE NAO RECEBEU: HA COMO PERGUNTAR')
// O caso "o cliente nao recebeu e nao ve nada no portal" ja foi diagnosticado
// errado tres vezes. As causas sao parecidas por fora e diferentes por
// dentro, e a pior nao tem erro em lugar nenhum: a fatura esta num cadastro e
// o LOGIN do cliente esta em OUTRO (duplicata da importacao). O portal procura
// pelo user_id, entao aquele cliente nunca ve aquela fatura.
checar('Ha diagnostico por fatura', 'app/api/billing/diag-envio/route.ts',
       /numero=INV/, 'sem ele, a proxima vez tambem sera por adivinhacao')
checar('O diagnostico procura cadastro duplicado', 'app/api/billing/diag-envio/route.ts',
       /chaveDoNome/, 'a causa que ninguem adivinha e a duplicata da importacao')
recusar('Aviso no portal nao falha em silencio', 'lib/avisos.ts',
        /chat_messages'\)[\s\S]{0,200}?then\(\(\) => null/,
        'quando o e-mail nao sai, o portal e o unico canal que resta')

titulo('E-MAIL AO CLIENTE: O RESULTADO NAO SE DESCARTA')
// enviarEmail devolve { ok, motivo }. Descartar isso e o que fazia "o cliente
// nao recebeu a fatura" nao ter pista nenhuma -- nem para quem enviou, nem
// depois na trilha. Tres dos cinco pontos de envio faziam `await
// enviarEmail(...)` e seguiam em frente.
{
  let descartam = []
  const candidatos = [...arquivos(join(raiz, 'app/api'), ['route.ts']),
                      ...arquivos(join(raiz, 'lib'), ['.ts'])]
  for (const arq of candidatos) {
    const txt = readFileSync(arq, 'utf8')
    if (rel(arq) === 'lib/avisos.ts') continue          // e quem define
    const codigo = txt.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
    // `await enviarEmail(` no inicio de uma expressao, sem nada recebendo
    if (/(^|[;{}]\s*)\s*await\s+enviarEmail\s*\(/m.test(codigo)) descartam.push(rel(arq))
  }
  descartam.length
    ? falta('Resultado de enviarEmail nao se descarta', `guarde o { ok, motivo }: ${descartam.join(', ')}`)
    : ok('Resultado de enviarEmail nao se descarta')
  checar('Ha diagnostico de e-mail para o socio', 'app/api/avisos/diag/route.ts',
         /porqueNaoTenta|RESEND_API_KEY/, 'sem ele "o cliente nao recebeu" nao tem por onde comecar')
  checar('O diagnostico reusa a regra do envio', 'app/api/avisos/diag/route.ts',
         /from '@\/lib\/avisos'/, 'diagnostico que calcula por conta propria mente quando o envio muda')
}

titulo('A FATURA VAI AO CLIENTE POR E-MAIL SEMPRE, E O RESULTADO FICA')
// Decisao do socio (12/2026): "os clientes estao reclamando que nao estao
// recebendo o invoice por e-mail. Quero que seja enviado por e-mail sempre."
// O e-mail saia, mas o resultado so aparecia na mensagem rapida de quem clicou
// Enviar: Enviar e "Criar e enviar" gravavam `sent` SEM dizer se o e-mail foi,
// a fatura do mes do contrato por debito ia SO para o portal (em portugues), e
// nada tentava de novo. Agora toda porta de envio passa por `enviarAoCliente`
// (grava a tentativa na trilha), a lista mostra se saiu, o diagnostico le a
// MESMA situacao e a rotina diaria tenta de novo ou avisa a equipe.
{
  const semComent = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
  const ler = a => existsSync(join(raiz, a)) ? semComent(readFileSync(join(raiz, a), 'utf8')) : ''
  const confere = (nome, cond, porque) => cond ? ok(nome) : falta(nome, porque)
  const regra = ler('lib/email-da-fatura.ts'), rotina = ler('lib/email-da-fatura-rotina.ts')
  const aviso = ler('lib/aviso-da-fatura.ts'), avisos = ler('lib/avisos.ts'), motivo = ler('lib/email-motivo.ts')
  const faturas = ler('app/api/billing/invoices/route.ts'), webhook = ler('app/api/stripe/webhook/route.ts')
  const cron = ler('app/api/cron/billing-reminders/route.ts'), diag = ler('app/api/billing/diag-envio/route.ts')
  const tela = ler('app/dashboard/billing/page.tsx'), alertas = ler('app/api/bookkeeping/alerts/route.ts')
  const lembrete = ler('lib/billing-reminders.ts'), emissao = ler('lib/emissao-contratos.ts')
  if (![regra, rotina, aviso, avisos, motivo, faturas, webhook, cron, diag, tela, alertas, lembrete, emissao].every(Boolean)) {
    falta('Ancoras do e-mail da fatura', 'arquivo inexistente -- ancora perdida e FALHA')
  } else {
    const lista = (regra.match(/export const ACOES_DO_EMAIL = \[([^\]]*)\]/) || [])[1] || ''
    const acoes = new Set([...lista.matchAll(/'(\w+)'/g)].map(m => m[1]))
    confere('A lista FECHADA das acoes do e-mail da fatura existe', acoes.size >= 6,
      'ancora perdida: sem a lista, a situacao do e-mail nao confere nada')
    // Toda porta que manda a fatura ao cliente passa por enviarAoCliente.
    const portas = []
    for (const arq of [...arquivos(join(raiz, 'app'), ['.ts', '.tsx']), ...arquivos(join(raiz, 'lib'), ['.ts'])]) {
      const c = semComent(readFileSync(arq, 'utf8'))
      // A unica chamada direta que vale e como o `avisar` da emissao dos
      // contratos: ela grava o resultado na linha `recurring_invoiced`.
      if (rel(arq) === 'lib/aviso-da-fatura.ts') continue
      const diretas = (c.match(/\bavisarClienteDaFatura\s*\(/g) || []).length
      const comoAvisar = /\bemitirFaturasDosContratos\s*\(/.test(c)
        ? (c.match(/avisar:\s*\([^)]*\)\s*=>\s*avisarClienteDaFatura\(/g) || []).length : 0
      if (diretas > comoAvisar) portas.push(rel(arq))
    }
    confere('Fatura ao cliente so por enviarAoCliente (o resultado vai para a trilha)', portas.length === 0,
      `avisarClienteDaFatura chamado direto (o e-mail sai e o resultado se perde): ${portas.join(', ')}`)
    confere('A tela: Enviar, Criar e enviar, Reenviar e Cobrar passam por enviarAoCliente',
      (faturas.match(/enviarAoCliente\(db, /g) || []).length >= 3 && !/action: 'sent', performed_by/.test(faturas),
      'a linha `sent` sem o resultado do e-mail volta a esconder quem nao recebeu')
    confere('enviarAoCliente grava a tentativa com o resultado (next.email)',
      /from\('invoice_audit'\)\.insert\(\{[\s\S]{0,400}?email: r\.email, motivo: r\.motivo \|\| null, tom, origem: o\.origem/.test(aviso),
      'sem a linha na trilha, a lista, o diagnostico e a nova tentativa ficam cegos')
    // Toda acao usada para mandar a fatura esta na lista -- senao o selo e a rotina nao a veem.
    const usadas = new Set()
    for (const m of (faturas + webhook + rotina).matchAll(/(?:enviarAoCliente\(db, [^\n]*\{|opts\.enviar\(db, c\.inv, \{)\s*\n?\s*acao: ([^,\n]+)/g))
      for (const q of m[1].matchAll(/'(\w+)'/g)) usadas.add(q[1])
    if (/action: 'recurring_invoiced',[\s\S]{0,300}?email: aviso\.email/.test(emissao)) usadas.add('recurring_invoiced')
    const fora = [...usadas].filter(a => !acoes.has(a))
    confere('Toda acao que manda a fatura esta na lista do e-mail da fatura',
      usadas.size >= 6 && fora.length === 0,
      fora.length ? `fora da lista: ${fora.join(', ')}` : `ancora perdida: so ${usadas.size} acoes achadas`)
    confere('A fatura do mes do contrato por debito vai por e-mail',
      /enviarAoCliente\(db, \{ \.\.\.inv, client_id: plan\.client_id \}, \{\s*acao: 'emailed', tom: 'debito', origem: 'mensalidade',/.test(webhook)
      && !/está disponível no portal\. O débito automático acontece/.test(webhook),
      'a mensalidade voltaria a ir so para o portal, e quem nao abre o portal nunca ve a fatura')
    confere('O texto do debito nao manda pagar (o Stripe debita sozinho)',
      /if \(tom === 'debito'\) return \(D\[lang\] \|\| D\.en\)/.test(aviso) && /não é preciso fazer nada/.test(aviso),
      '"Em Pagamentos voce paga" numa fatura que sera debitada convida a pagar duas vezes')
    confere('A rotina diaria tenta de novo o e-mail que nao saiu',
      /tentarDeNovoOsEmails\(serviceDb\(\), \{\s*enviar: enviarAoCliente, temChave: !!process\.env\.RESEND_API_KEY, dry,/.test(cron)
      && /export const maxDuration = 60/.test(cron),
      'sem a rotina, o e-mail que falhou uma vez nunca mais sai')
    confere('Nova tentativa: so o e-mail, com o tom e os extras da que falhou',
      /acao: 'email_retry', tom, soEmail: true, origem: 'nova_tentativa',\s*extras: c\.s\?\.extras \|\| \{\},/.test(rotina),
      'repetir o aviso do portal a cada dia enche a conversa do cliente; outro texto mudaria o documento')
    confere('Conta recusada (sem chave, 401/403): para na primeira e avisa UMA vez',
      /if \(!res\.email && donoDaFalha\(res\.motivo\) === 'servidor'\) \{[\s\S]{0,200}?break/.test(rotina)
      && /type: ALERTA_GERAL/.test(rotina) && /if \(!errJa && \(ja \|\| \[\]\)\.length\) r\.avisoGeral = 'ja_havia'/.test(rotina),
      'cem faturas, cem alertas e cem tentativas gastas para um conserto so (o do socio)')
    confere('O alerta entra ANTES da marca na trilha (marca sem alerta = nunca mais avisa)',
      /if \(error\) \{ console\.error\('\[email-da-fatura\] alerta:'[^\n]*continue \}\s*await db\.from\('invoice_audit'\)\.insert\(\{\s*invoice_id: c\.inv\.id, action: ACAO_ALERTA/.test(rotina),
      'a fatura ficaria marcada como avisada sem que a equipe tivesse visto nada')
    // Os textos que dizem de quem e a falha batem com quem os escreve.
    confere('De quem e a falha: os textos batem com quem os escreve',
      /o Resend recusou \(\$\{r\.status\}\) usando \$\{from\}:/.test(avisos)
      && /falta RESEND_API_KEY/.test(motivo) && /'cliente sem e-mail no cadastro'/.test(motivo) && /e-mail do cadastro é inválido/.test(motivo)
      && /motivo: 'cliente não encontrado'/.test(aviso)
      && /falta RESEND_API_KEY\|o Resend recusou \\\(\(401\|403\)\\\)/.test(regra)
      && /\^\(cliente sem e-mail no cadastro\|e-mail do cadastro é inválido\|cliente não encontrado\)/.test(regra),
      'mudou o texto num lado so: a falha do servidor passaria a gastar tentativa (ou o cadastro a nao alertar)')
    confere('O envio do e-mail tem prazo (o webhook e a rotina nao ficam presos ao Resend)',
      /signal: AbortSignal\.timeout\(PRAZO_DO_EMAIL_MS\)/.test(avisos),
      'um Resend que nao responde segurava a funcao ate o fim, e a trilha do e-mail se perdia')
    confere('A lista, o diagnostico e a rotina leem a MESMA situacao do e-mail',
      /rotuloDoEmail\(situacaoDoEmail\(trilhaDoEmail\.get\(i\.id\) \|\| \[\]\)\)/.test(faturas)
      && /const situacao = situacaoDoEmail\(trilha \|\| \[\]\)/.test(diag) && !/ultimoEnvio\?\.next\?\.email === true/.test(diag)
      && /\.in\('action', \[\.\.\.ACOES_DO_EMAIL, ACAO_ALERTA\]\)/.test(diag)
      && /const s = situacaoDoEmail\(trilha\.get\(inv\.id\) \|\| \[\]\)/.test(rotina),
      'tres leituras da mesma trilha divergem: a lista diz saiu, o diagnostico diz nao')
    confere('A leitura do selo que falha nao vira "nao saiu"',
      /if \(errEmail\) \{ emailIndisponivel = errEmail\.message; break \}/.test(faturas)
      && /\{dados\.emailIndisponivel && \(/.test(tela),
      'consulta que falha virando selo vermelho em toda fatura e uma afirmacao falsa')
    confere('A tela mostra o selo pronto do servidor (nao recalcula)',
      /\{inv\.email && \(/.test(tela) && /title=\{inv\.email\.titulo\}/.test(tela) && !/situacaoDoEmail|rotuloDoEmail/.test(tela),
      'duas contas da mesma situacao divergem na primeira mudanca')
    confere('Lembrete de debito grava o canal que DE FATO saiu',
      /if \(em\.ok\) canal = 'email'/.test(lembrete) && !/if \([^)\n]*await\s+enviarEmail\s*\(/.test(lembrete),
      '`if (await enviarEmail(...))` e sempre verdadeiro: gravava "email" com o e-mail recusado')
    const truthy = []
    for (const arq of [...arquivos(join(raiz, 'app'), ['.ts', '.tsx']), ...arquivos(join(raiz, 'lib'), ['.ts'])]) {
      const c = semComent(readFileSync(arq, 'utf8'))
      if (/\bif\s*\([^;{]*?\bawait\s+enviarEmail\s*\(|&&\s*await\s+enviarEmail\s*\(/.test(c)) truthy.push(rel(arq))
    }
    confere('Ninguem testa o resultado de enviarEmail como verdadeiro/falso', truthy.length === 0,
      `enviarEmail devolve um OBJETO (sempre verdadeiro) -- use .ok: ${truthy.join(', ')}`)
    // O filtro mora na leitura UNICA dos alertas (lib/alertas-servidor.ts), e
    // as DUAS telas passam por ela -- a central de bookkeeping, que e a que se
    // usa, mandava os alertas sem filtro nenhum.
    const servAlertas = ler('lib/alertas-servidor.ts'), central = ler('app/api/bookkeeping/overview/route.ts')
    confere('Alerta com nome de cliente obedece ao escopo por tipo (a central tambem)',
      /\.filter\(a => !a\.client_id \|\| !opts\.ocultos\.has\(String\(a\.client_id\)\)\)/.test(servAlertas)
      && [alertas, central].every(r => /clientesOcultos\(auth\)/.test(r) && /alertasDaEquipe\(db, \{ ocultos,/.test(r)),
      'o alerta "a fatura de <empresa> nao chegou" mostraria a empresa a quem nao pode abri-la')
  }
}

titulo('E-MAIL AO CLIENTE: O BOTAO TEM DE APARECER')
// O convite de cadastro chegava com o botao em BRANCO: texto branco sobre um
// fundo em gradiente, que o Gmail e o Outlook descartam -- sobrava branco
// sobre branco e o cliente nao achava o link. E o aviso padrao punha a cor no
// proprio <a>, que o Outlook do Windows ignora. O botao e um so
// (lib/email-botao.ts: cor SOLIDA na celula, bgcolor + background-color, e o
// endereco por extenso embaixo). Arquivo que monta e-mail nao usa gradiente,
// nao poe fundo em <a>, e os quatro pontos de envio com link chamam o botao.
{
  const rot = 'E-mail sem gradiente e sem fundo no proprio link'
  const tira = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
  const montaEmail = /api\.resend\.com|enviarEmail\(|sendEmail\(|emailComMarca\(|botaoDeEmail\(/
  const fontes = [...arquivos(join(raiz, 'app/api'), ['.ts']), ...arquivos(join(raiz, 'lib'), ['.ts'])]
  const deEmail = fontes.filter(f => montaEmail.test(tira(readFileSync(f, 'utf8'))))
  const ruins = []
  for (const f of deEmail) {
    const t = tira(readFileSync(f, 'utf8'))
    if (/gradient\s*\(/i.test(t)) ruins.push(`${rel(f)} (gradiente)`)
    // O proprio botao poe a cor tambem no <a>, DENTRO da celula com bgcolor:
    // e quem define, fica de fora (como lib/avisos.ts na conferencia acima).
    if (rel(f) !== 'lib/email-botao.ts' && /<a\b[^>]*style="[^"]*background/i.test(t)) ruins.push(`${rel(f)} (fundo no <a>)`)
  }
  if (deEmail.length < 4) falta(rot, `ancora perdida: so ${deEmail.length} arquivo(s) que montam e-mail encontrado(s)`)
  else ruins.length ? falta(rot, `o botao some no Gmail/Outlook: ${ruins.join(', ')} -- use botaoDeEmail`) : ok(rot)
  for (const arq of ['app/api/send-invite/route.ts', 'app/api/firm/users/route.ts', 'lib/avisos.ts', 'app/api/clients/access/route.ts']) {
    checar(`Link do e-mail pelo botao unico: ${arq}`, arq, /botaoDeEmail\(\{/,
           'o link para o cliente se cadastrar, pagar ou assinar voltaria a poder sair invisivel')
  }
  checar('O botao poe a cor na celula (bgcolor)', 'lib/email-botao.ts', /<td align="center" bgcolor="\$\{COR_DO_BOTAO\}" style="background-color:\$\{COR_DO_BOTAO\}/,
         'sem bgcolor na celula o Outlook mostra texto branco sobre branco')
}

titulo('CONSULTA LADO A LADO NAO PODE TER ERRO ENGOLIDO')
// Num Promise.all, conferir o erro de UMA consulta e ignorar o das outras faz
// a consulta que falhou virar lista vazia -- e lista vazia, na tela, e uma
// afirmacao: "nao ha servico cadastrado", "nao ha pagamento". Foi o que
// escondeu o catalogo de servicos da fatura, e no impresso teria mandado
// embora uma fatura SEM ITENS, ou sem os pagamentos ja feitos.
// Ignorar de proposito e legitimo -- entao capture o erro e nao o use, que
// ai a decisao aparece no codigo em vez de sumir na desestruturacao.
{
  const BLOCO = /const\s*\[(.*?)\]\s*=\s*await\s+Promise\.all/gs
  let engolidos = []
  for (const arq of arquivos(join(raiz, 'app/api'), ['route.ts'])) {
    const txt = readFileSync(arq, 'utf8')
    for (const m of txt.matchAll(BLOCO)) {
      const campos = m[1].match(/\{[^{}]*\}/g) || []
      const semErro = campos.filter(c => c.includes('data') && !c.includes('error'))
      // A primeira versao so acusava quando ALGUM irmao conferia o erro -- e
      // deixou passar o /api/portal/billing, onde NENHUM dos quatro conferia.
      // Era justamente o pior caso: o portal do cliente mostrando zero, que
      // na tela e uma afirmacao ("voce nao tem nada para pagar").
      if (semErro.length) {
        const linha = txt.slice(0, m.index).split('\n').length
        engolidos.push(`${rel(arq)}:${linha}`)
      }
    }
  }
  engolidos.length
    ? falta('Consulta lado a lado nao tem erro engolido', `capture o error: ${engolidos.join(', ')}`)
    : ok('Consulta lado a lado nao tem erro engolido')
}

titulo('ROTA DE EQUIPE QUE RECEBE UM CLIENTE PASSA PELO ESCOPO')
// Conferir QUEM chama (isStaff) nao e conferir QUAL CLIENTE. O escopo por
// TIPO -- assistente em pessoa fisica, empresa exige verEmpresas -- e
// canAccessClient. Nove rotas ficaram de fora quando o escopo foi criado
// (entre elas clients/profile e clients/access): bastava passar o id de uma
// empresa. Resumo que agrega a carteira usa clientesOcultos.
{
  const PEGA_CLIENTE = /(searchParams\.get\(['"]clientId|\bclientId\b\s*[,}]|clientId\s*=\s*(body|await))/
  let fora = []
  for (const arq of arquivos(join(raiz, 'app/api'), ['route.ts'])) {
    const txt = readFileSync(arq, 'utf8')
    const codigo = txt.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
    // A CHAMADA, nao o import: trocar a chamada por `true` e deixar o
    // import deixaria a invariante passar (testado -- passava).
    const semImports = codigo.split('\n').filter(l => !/^\s*import\b/.test(l)).join('\n')
    if (/\b(canAccessClient|clientesOcultos)\s*\(/.test(semImports)) continue
    if (!/isStaff/.test(codigo)) continue
    if (PEGA_CLIENTE.test(codigo)) fora.push(rel(arq))
  }
  fora.length
    ? falta('Toda rota de equipe com clientId passa pelo escopo', `sem canAccessClient: ${fora.join(', ')}`)
    : ok('Toda rota de equipe com clientId passa pelo escopo')
}

titulo('TODA ROTA DE API CONFERE QUEM CHAMA')
// /api/firm/users/[id] nao conferia e usava a service role key: qualquer
// cliente logado virava firma ou trocava a senha do socio.
{
  // Rotas abertas de proposito — a mesma lista de API_PUBLIC do middleware,
  // mais o logout (so encerra a propria sessao).
  const ABERTAS = [
    'app/api/agenda/slots/route.ts',
    'app/api/agenda/bookings/route.ts',
    'app/api/agenda/tipos/route.ts',
    'app/api/invite/[token]/route.ts',
    'app/api/firm/setup/[token]/route.ts',
    'app/api/auth/logout/route.ts',
  ]
  // getAuth() (equipe x cliente), getUser() + filtro por user_id (rotas do
  // portal), nivel da equipe (WhatsApp), CRON_SECRET, assinatura do Stripe
  // e assinatura da Twilio (o header chega em minusculo). E linkDoAceite: a
  // rota publica do aceite por e-mail nao tem sessao -- quem identifica e o
  // LINK (impressao digital, prazo, e-mail do cadastro). Vale como
  // conferencia SO porque a secao do aceite por link (abaixo) confere o que
  // ele faz, onde mora e que so a rota dele o chama. (O W-9 do prestador
  // tinha o mesmo desenho, linkDoW9; saiu em 12/2026 -- o W-9 passou a ser
  // preenchido pelo pagador, com sessao -- e a conferencia saiu com ele.)
  const CONFERE = /getAuth\(|getUser\(|autorDaRequisicao\(|CRON_SECRET|constructEvent|twilio-signature|linkDoAceite\(/i
  const soltas = []
  for (const arq of arquivos(join(raiz, 'app', 'api'), ['route.ts'])) {
    const nome = rel(arq)
    if (ABERTAS.includes(nome)) continue
    if (!CONFERE.test(readFileSync(arq, 'utf8'))) soltas.push(nome)
  }
  soltas.length
    ? falta('Nenhuma rota de API sem conferencia', `sem getAuth: ${soltas.join(', ')}`)
    : ok('Nenhuma rota de API sem conferencia')

  // VERBO POR VERBO. Conferir o ARQUIVO deixou passar /api/send-invite: o
  // POST tinha getAuth e o GET nao, e o GET entregava a lista de convites --
  // com o TOKEN que cria a conta -- a qualquer cliente logado no portal.
  // Cada GET/POST/PUT/PATCH/DELETE exportado precisa conferir quem chama no
  // proprio corpo, ou chamar uma funcao do mesmo arquivo que confere (a
  // relacao e seguida em cadeia: helper que chama helper que confere vale).
  // Comentario sai antes: o comentario que EXPLICA o getAuth nao confere nada.
  const semComentario = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
  const verbosSoltos = []
  let verbosVistos = 0
  for (const arq of arquivos(join(raiz, 'app', 'api'), ['route.ts'])) {
    const nome = rel(arq)
    if (ABERTAS.includes(nome)) continue
    const cod = semComentario(readFileSync(arq, 'utf8'))
    const funcs = [...cod.matchAll(/(?:async\s+)?function\s+(\w+)\s*\(|const\s+(\w+)\s*=\s*(?:async\s*)?\(/g)]
      .map(m => ({ nome: m[1] || m[2], i: m.index }))
    // O corpo vai ate a proxima funcao: corta CEDO, nunca tarde -- erra para
    // o lado de acusar, nunca para o de deixar passar.
    const corpo = (i) => {
      const prox = funcs.filter(f => f.i > i + 30).map(f => f.i)
      return cod.slice(i, prox.length ? Math.min(...prox) : cod.length)
    }
    const conferem = new Set()
    for (let volta = 0; volta < 4; volta++) for (const f of funcs) {
      const c = corpo(f.i)
      if (CONFERE.test(c) || [...conferem].some(n => new RegExp(`\\b${n}\\(`).test(c))) conferem.add(f.nome)
    }
    for (const v of cod.matchAll(/export\s+(?:async\s+function\s+|const\s+)(GET|POST|PUT|PATCH|DELETE)\b/g)) {
      verbosVistos++
      const c = corpo(v.index)
      const ok = CONFERE.test(c) ||
        [...conferem].some(n => n !== v[1] && new RegExp(`\\b${n}\\(`).test(c))
      if (!ok) verbosSoltos.push(`${nome} ${v[1]}`)
    }
  }
  if (verbosVistos === 0)
    falta('Cada verbo de cada rota confere quem chama', 'nenhum verbo exportado encontrado -- a conferencia perdeu a ancora')
  else if (verbosSoltos.length)
    falta('Cada verbo de cada rota confere quem chama', `sem conferencia no proprio verbo: ${verbosSoltos.join(', ')}`)
  else
    ok(`Cada verbo de cada rota confere quem chama (${verbosVistos} verbos)`)

  // As listas PUBLICAS do middleware sao FECHADAS, e quem as abre muda esta
  // conferencia junto. Uma entrada em PUBLIC ou API_PUBLIC tira a rota do
  // portao de login -- e ate o aceite por link nenhuma conferencia dizia
  // que lista era essa: o comentario de ABERTAS ("a mesma lista de
  // API_PUBLIC") era so comentario. Rota nova que precise ser publica entra
  // aqui, com o motivo.
  const mw = semComentario(existsSync(join(raiz, 'middleware.ts')) ? readFileSync(join(raiz, 'middleware.ts'), 'utf8') : '')
  const listaDoMiddleware = nome => {
    const m = new RegExp(`const ${nome}\\s*=\\s*\\[([\\s\\S]*?)\\]`).exec(mw)
    return m ? [...m[1].matchAll(/'([^']+)'/g)].map(x => x[1]).sort() : null
  }
  const PUBLICAS_ESPERADAS = {
    PUBLIC: ['/login', '/invite', '/reset-password', '/auth/callback', '/api/invite', '/agendar', '/privacy',
      '/terms', '/privacidade', '/staff-setup',
      '/aceite'], // a pagina do aceite pelo link do e-mail: o cliente nao tem login
    API_PUBLIC: ['/api/invite', '/api/agenda/slots', '/api/agenda/bookings', '/api/agenda/tipos',
      '/api/stripe/webhook', '/api/sms/webhook', '/api/cron', '/api/firm/setup', '/api/portal/contract-return',
      '/api/aceite/link'], // confere o LINK (linkDoAceite)
  }
  for (const [nome, esperada] of Object.entries(PUBLICAS_ESPERADAS)) {
    const lida = listaDoMiddleware(nome)
    const ordenada = [...esperada].sort()
    if (!lida) falta(`Lista ${nome} do middleware e a declarada`, 'lista nao encontrada no middleware -- ancora perdida e FALHA')
    else if (JSON.stringify(lida) !== JSON.stringify(ordenada)) {
      const sobra = lida.filter(x => !ordenada.includes(x)), some = ordenada.filter(x => !lida.includes(x))
      falta(`Lista ${nome} do middleware e a declarada`, `${sobra.length ? 'abertas sem declarar: ' + sobra.join(', ') : ''}${sobra.length && some.length ? ' · ' : ''}${some.length ? 'declaradas e fora do middleware: ' + some.join(', ') : ''}`)
    } else ok(`Lista ${nome} do middleware e a declarada (${lida.length})`)
  }
}

titulo('O NAVEGADOR NAO LE TABELA DIRETO')
// Quem trabalha as tabelas e o servidor, com a service role; o navegador vai
// por rota de /api. sql/rls-tabelas-expostas-v3.sql dizia ter conferido
// "zero .from() em client component" -- e havia dois: a pagina publica
// /agendar lia meeting_types com a anon key, e a agenda da equipe lia e
// gravava staff_availability com a sessao. Fechar as tabelas tiraria as duas
// telas do ar. Esta conferencia e a que faltava: todo arquivo do navegador
// ("use client", ou que cria cliente de navegador) sem consulta a tabela.
// Array.from, storage.from (arquivo, nao tabela) e Buffer.from ficam fora.
{
  const semComent = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
  const doNavegador = []
  for (const arq of [...arquivos(join(raiz, 'app'), ['.tsx', '.ts']),
                     ...arquivos(join(raiz, 'components'), ['.tsx', '.ts']),
                     ...arquivos(join(raiz, 'lib'), ['.tsx', '.ts'])]) {
    const bruto = readFileSync(arq, 'utf8'), cod = semComent(bruto)
    if (/^\s*['"]use client['"]/.test(bruto) || /createBrowserClient\(|supabaseBrowser\(/.test(cod)) doNavegador.push([arq, cod])
  }
  const diretos = []
  for (const [arq, cod] of doNavegador) {
    const achados = [...cod.matchAll(/(\w+|\))\s*\.from\(\s*['"`](\w+)/g)]
      .filter(m => !['Array', 'storage', 'Buffer'].includes(m[1]))
    if (achados.length) diretos.push(`${rel(arq)} (${[...new Set(achados.map(m => m[2]))].join(', ')})`)
  }
  if (!doNavegador.length)
    falta('O navegador nao le tabela direto', 'nenhum arquivo do navegador encontrado -- ancora perdida e FALHA')
  else if (diretos.length)
    falta('O navegador nao le tabela direto',
      `${diretos.join(' · ')} -- va por rota de /api; fechar as tabelas (rls-tabelas-expostas-v3) tiraria a tela do ar`)
  else ok(`O navegador nao le tabela direto (${doNavegador.length} arquivos do navegador)`)
}

titulo('EXCEDENTE DE TRANSACOES: SO CONTA, E COM A FRANQUIA MENSAL')
// A franquia do contrato e POR MES e era comparada com a contagem do ANO
// inteiro: 100/mes contra 590 no ano dava "$612,50 a cobrar" -- e um botao
// lancava isso na fatura do Stripe. A conta tem um lugar so
// (lib/excedente-transacoes.ts), as duas telas usam, e cobrar e faturamento.
recusar('Excedente nao cobra pelo bookkeeping (sem POST)', 'app/api/bookkeeping/overage/route.ts',
  /export\s+(async\s+function|const)\s+POST\b/, 'cobrar excedente e faturamento: alcada de quem emite e de quem da baixa')
recusar('Excedente nao chama o Stripe', 'app/api/bookkeeping/overage/route.ts',
  /from ['"]stripe['"]|new Stripe\(/, 'o contador nao pode lancar item na assinatura do cliente')
recusar('A tela do bookkeeping nao manda cobrar excedente', 'components/BookkeepingTab.tsx',
  /\/api\/bookkeeping\/overage['"`][\s\S]{0,80}method:\s*['"]POST/, 'o botao de cobrar excedente voltou')
for (const arq of ['app/api/bookkeeping/overage/route.ts', 'app/api/bookkeeping/overview/route.ts']) {
  checar(`${arq.split('/').slice(-2, -1)[0]}: franquia pelo modulo unico`, arq,
    // As DUAS chamadas no arquivo, sem medir distancia entre elas (medir
    // distancia de regex ja acusou defeito que nao existia).
    /^(?=[\s\S]*\bvigenciaNoAno\()(?=[\s\S]*\bapurarExcedente\()/,
    'duas telas calculando o mesmo numero de jeitos diferentes -- foi assim que 100/mes virou 100/ano')
}
recusar('Central nao compara franquia mensal com o ano', 'app/api/bookkeeping/overview/route.ts',
  /yearLimit:\s*plan\?\.included_transactions/, 'included_transactions e POR MES')


titulo('AUTORIZACOES POR PESSOA (nivel + concessoes)')
checar('lib/permissoes.ts existe', 'lib/permissoes.ts', /export function permissoesDe/,
       'o modulo que monta o conjunto sumiu')
checar('O financeiro monta pelo modulo puro', 'lib/billing-perms.ts',
       /from ['"]@\/lib\/permissoes['"]/,
       'billing-perms voltou a calcular a matriz sozinho — duas definicoes divergem em silencio')
checar('Concessao e lida do banco', 'lib/staff-perms.ts', /staff_grants_atual/,
       'sem ler a view, a autorizacao dada na tela nao vale nada')
checar('So o socio autoriza', 'app/api/account/grants/route.ts', /!== 'owner'/,
       'a rota de autorizacoes precisa exigir socio')
checar('Motivo e obrigatorio na autorizacao', 'app/api/account/grants/route.ts',
       /razao\.length < 3/, 'acao sensivel pede motivo — principio 3')
{
  // A lista de chaves vive em dois lugares: o modulo e o CHECK do SQL.
  // Divergir em silencio significa autorizacao que a tela oferece e o banco
  // recusa — ou pior, chave gravada que o codigo nunca le.
  const mod = readFileSync(join(raiz, 'lib/permissoes.ts'), 'utf8')
  // A lista vale a da migracao MAIS RECENTE que define o CHECK: a v2 troca
  // o da v1 inteiro. Olhar so a v1 acusaria divergencia a cada chave nova.
  const dirSqlP = join(raiz, 'sql')
  const versoes = existsSync(dirSqlP)
    ? readdirSync(dirSqlP)
        .filter(f => /^permissoes-por-pessoa-v\d+\.sql$/.test(f))
        .sort((a, b) => Number(a.match(/v(\d+)/)[1]) - Number(b.match(/v(\d+)/)[1]))
    : []
  const comCheck = versoes.filter(f =>
    /chave in \(/.test(readFileSync(join(dirSqlP, f), 'utf8')))
  const sql = comCheck.length
    ? readFileSync(join(dirSqlP, comCheck[comCheck.length - 1]), 'utf8') : ''
  const noModulo = Array.from(mod.matchAll(/chave:\s*'([a-zA-Z]+)'/g)).map(m => m[1]).sort()
  const bloco = (sql.match(/chave in \(([^)]*)\)/s) || [])[1] || ''
  const noSql = Array.from(bloco.matchAll(/'([a-zA-Z]+)'/g)).map(m => m[1]).sort()
  JSON.stringify(noModulo) === JSON.stringify(noSql) && noModulo.length
    ? ok('Chaves do modulo e do CHECK do SQL batem')
    : falta('Chaves do modulo e do CHECK do SQL batem',
            `modulo: ${noModulo.join(',')} | sql: ${noSql.join(',')}`)
}

titulo('RECEBIMENTO: CARTAO E ZELLE SOZINHO, O RESTO COM APROVACAO')
checar('A regra mora num modulo so', 'lib/recebimento-aprovacao.ts',
       /export const FORMAS_LIVRES/, 'a lista de formas livres sumiu')
checar('A rota de pagamento aplica a regra', 'app/api/billing/payments/route.ts',
       /exigeAprovacao\(method\)/,
       'sem isto o dinheiro em especie entra sem aprovacao de gerente')
checar('Senha certa nao basta: confere o nivel', 'app/api/billing/payments/route.ts',
       /podeAprovar\(await getStaffLevel/,
       'qualquer login valido aprovaria — inclusive o de um cliente')
checar('Quem aprovou fica na trilha', 'app/api/billing/payments/route.ts',
       /aprovadoPor/, 'aprovacao sem registro nao e aprovacao')
recusar('A trava nao vive so na tela', 'app/dashboard/billing/page.tsx',
        /approverPassword['"]?\s*:\s*apSenha\s*\}\s*\)\s*\}\s*$/m,
        'a conferencia tem de estar na rota, nao so no componente')

titulo('LIVRO DE MIGRACOES: A CHAVE E O CAMINHO')
// migrar.mjs consulta por `sql/<arquivo>.sql`. Registro anotado a mao com o
// nome curto vira linha orfa e --pendentes segue mandando rodar de novo.
checar('migrar.mjs monta a chave com o caminho', 'scripts/migrar.mjs',
       /const nome = `sql\/\$\{f\}`/,
       'mudou a forma da chave — o CLAUDE.md e os registros manuais precisam acompanhar')
checar('O CLAUDE.md avisa sobre a chave', 'CLAUDE.md',
       /A chave do livro é o CAMINHO/,
       'sem esse aviso, o registro manual sai com o nome curto')

titulo('ESCOPO DA LISTA DE FATURAS E PORTA UNICA DO CADASTRO')
checar('O corte do dia e o do escritorio', 'lib/dia-da-firma.ts',
       /America\/New_York/, 'sem fuso proprio a lista zera as 20h de Malden')
// A lista e do DIA e de QUEM EMITIU. Antes a trava era um `if` solto na
// rota; agora a regra mora em `decidirConsulta` (lib/escopo-faturas.ts), a
// tela chama a MESMA funcao e so o SOCIO e ilimitado. Sao quatro elos, e
// qualquer um que caia devolve a carteira inteira a quem abrir a tela.
{
  const rota = readFileSync(join(raiz, 'app/api/billing/invoices/route.ts'), 'utf8')
  const problemas = []
  if (!/decidirConsulta\(/.test(rota)) problemas.push('a rota nao chama decidirConsulta -- a regra voltou para dentro dela')
  if (!/decisao\.precisaAutorizacao[\s\S]{0,200}status: 403/.test(rota)) {
    problemas.push('a rota nao RECUSA quando falta autorizacao -- lista curta sem explicacao e afirmacao falsa')
  }
  // Dois fatos INDEPENDENTES, nao um por distancia: medir distancia de regex
  // ja acusou defeito que nao existia neste projeto, e o comentario que
  // explica o corte do dia fica justamente entre as duas linhas.
  if (!/q = q\.eq\('created_by', decisao\.filtro\.createdBy\)/.test(rota)) {
    problemas.push('a rota nao aplica o filtro de emissor que decidirConsulta devolveu')
  }
  if (!/q = q\.gte\('created_at', corteDeHoje\(\)\)/.test(rota)) {
    problemas.push('o corte do dia do ESCRITORIO sumiu -- a lista zeraria as 20h de Malden')
  }
  if (!/perms\.nivel === 'owner'/.test(rota)) problemas.push('a rota nao reserva o acesso ilimitado ao socio')
  problemas.length
    ? falta('A lista e do dia e de quem emitiu', problemas.join(' · '))
    : ok('A lista e do dia e de quem emitiu (decidirConsulta, recusa, corte do escritorio, socio ilimitado)')
}
recusar('Enviar nao pega carona em cancelar', 'app/api/billing/invoices/route.ts',
        /if \(!perms\.cancelar\) return NextResponse\.json\(\{ error: 'Enviar/,
        'soltar cancelar passaria a soltar o envio junto, calado')
checar('Enviar tem trava propria', 'app/api/billing/invoices/route.ts',
       /if \(!perms\.enviar\)/, 'a acao send precisa conferir perms.enviar')
// O "criar e enviar" e o "virar fatura e enviar" passam pela MESMA funcao,
// e ela comeca pela trava. Conferir so a primeira chamada deixaria a
// segunda furar a permissao sem ninguem ver.
{
  const inv = readFileSync(join(raiz, 'app/api/billing/invoices/route.ts'), 'utf8')
  const corpoEnviarJa = (() => {
    const i = inv.indexOf('async function enviarJa(')
    if (i < 0) return ''
    const resto = inv.slice(i)
    const j = resto.slice(1).search(/\n(export )?(async )?function /)
    return j < 0 ? resto : resto.slice(0, j + 1)
  })()
  if (!corpoEnviarJa) falta('Criar e enviar passa pela mesma trava', 'enviarJa nao encontrada -- ancora perdida e FALHA')
  else if (!(corpoEnviarJa.indexOf('if (!perms.enviar) return') >= 0
             && corpoEnviarJa.indexOf('if (!perms.enviar) return') < corpoEnviarJa.indexOf('.update(')))
    falta('Criar e enviar passa pela mesma trava', 'enviarJa tem de recusar (if (!perms.enviar) return) ANTES de mudar o status')
  else if (!/b\.enviarAgora\s*\?\s*await enviarJa\(/.test(inv) || !/corpo\.enviarAgora\s*\?\s*await enviarJa\(/.test(inv))
    falta('Criar e enviar passa pela mesma trava', 'o POST e a conversao do orcamento tem de enviar por enviarJa')
  else ok('Criar e enviar passa pela mesma trava')
}
// Fechar a lista e deixar o ?id= aberto e fechar a porta e esquecer a
// janela: bastaria o id para ver a fatura de qualquer um.
// A regra mora em podeAbrirFatura (lib/escopo-faturas.ts), a MESMA da
// impressao e da aba Parcelamentos -- conferida por inteiro na secao
// "FATURA PELO ID"; aqui, que a rota de faturas a chama no ?id= e recusa.
checar('O ?id= respeita o mesmo escopo', 'app/api/billing/invoices/route.ts',
       /if \(!podeAbrirFatura\(quem, doc\)\) \{[\s\S]{0,260}?status: 403/,
       'filtrar a lista e deixar o id aberto e fechar a porta e esquecer a janela')
// A janela de consulta e lida do ESTADO gravado, e consulta que falha NAO
// pode virar "sem janela" -- isso trancaria quem acabou de ser autorizado,
// e a pessoa concluiria que a senha nao pegou.
// A leitura mora em lib/escopo-faturas-servidor.ts (a mesma para as tres
// rotas que abrem fatura): o erro vira `erro`, e a rota de faturas responde 500.
checar('A janela de consulta nao vira "sem janela" quando a consulta falha',
       'lib/escopo-faturas-servidor.ts',
       /if \(error && !\/does not exist\|not find\/i\.test\(error\.message \|\| ''\)\) \{\s*return \{ erro:/,
       'erro de leitura engolido tranca quem acabou de ser autorizado')
checar('A rota de faturas recusa quando a janela nao pode ser lida', 'app/api/billing/invoices/route.ts',
       /if \('erro' in quem\) return NextResponse\.json\(\{ error: quem\.erro \}, \{ status: 500 \}\)/,
       'erro de leitura engolido tranca quem acabou de ser autorizado')
checar('Cadastro de cliente so muda com autorizacao', 'app/api/clients/profile/route.ts',
       /!perms\.editarCliente/, 'a rota do cadastro precisa exigir editarCliente')
checar('E com senha e motivo', 'app/api/clients/profile/route.ts',
       /signInWithPassword/, 'regra 3: acao sensivel pede senha e motivo')
recusar('A ficha nao e a segunda porta do cadastro', 'app/api/clients/[id]/route.ts',
        /camposDoCliente/,
        'PATCH da ficha aceitava nome, e-mail e telefone sem senha, motivo nem trilha')
checar('A ficha so move o fluxo', 'app/api/clients/[id]/route.ts',
       /CAMPOS_DE_FLUXO = \['stage', 'assignee', 'notes'\]/,
       'a lista de campos do fluxo mudou — confira se nao entrou dado de cadastro')

titulo('PARCELAMENTO: ENTRADA EM DOLAR E CANCELAMENTO')
checar('A conta da entrada vive num modulo so', 'lib/entrada-parcelamento.ts',
       /export function entradaDoPedido/, 'a conta da entrada sumiu')
checar('A rota usa o modulo', 'app/api/billing/installment-plan/route.ts',
       /entradaDoPedido\(\{ saldo/, 'a rota voltou a calcular a entrada sozinha')
checar('A previa da tela usa o MESMO modulo', 'app/dashboard/billing/page.tsx',
       /entradaDoPedido\(\{ saldo: f\.saldo/,
       'tela e servidor calculando a entrada separados mostram numeros diferentes')
recusar('O campo nao pede mais porcentagem', 'app/dashboard/billing/page.tsx',
        /ENTRADA %/, 'para uma entrada de $250 era preciso digitar 25')
checar('Cancelar parcelamento tem caminho proprio', 'lib/parcelamento.ts',
       /'plano_cancelado'/, 'o cancelamento do plano precisa do proprio motivo')
checar('E deixa a fatura em aberto', 'lib/parcelamento.ts',
       /plano_cancelado'\)\s*\{[\s\S]{0,120}payment_plan: 'full'/,
       'cancelar o plano sem reabrir a fatura esconde o saldo devido')
{
  // Contar caracteres entre dois trechos e frageil: o que importa e que as
  // pecas estejam DENTRO do PATCH, nao a distancia entre elas.
  const arq = 'app/api/billing/installment-plan/route.ts'
  const todo = existsSync(join(raiz, arq)) ? readFileSync(join(raiz, arq), 'utf8') : ''
  const i = todo.indexOf('export async function PATCH')
  const patch = i >= 0 ? todo.slice(i) : ''
  const exige = (nome, re, porque) =>
    re.test(patch) ? ok(nome) : falta(nome, patch ? porque : 'PATCH nao encontrado na rota')
  exige('Cancelar exige senha', /signInWithPassword/,
        'parar uma regua de cobranca e acao sensivel — principio 3')
  exige('Cancelar exige motivo', /motivo\.length < 5/, 'sem motivo a trilha nao explica nada')
  exige('Cancelar exige permissao', /!perms\.cancelar/, 'qualquer um pararia a cobranca')
  exige('Cancelar chama a rotina unica', /encerrarParcelamento\(/,
        'cancelar por fora de lib/parcelamento deixa debito orfao no Stripe')
  exige('O cliente e avisado', /avisarNoPortal\(/,
        'o cliente tinha um acordo e um debito automatico: precisa saber que acabou')
  exige('Fica na trilha da fatura', /installment_plan_cancelled/, 'sem rastro na fatura')
  exige('Plano ja encerrado nao cancela de novo', /'cancelled', 'completed'/,
        'rodaria de novo e tentaria cancelar no Stripe algo que nao existe')
  exige('O aviso ao cliente separa proposta de cobranca', /nuncaComecou\s*$/m,
        'dizer que o debito "nao sera mais cobrado" a quem nunca foi cobrado assusta sem motivo')
  checar('A recusa do POST leva o plano existente', arq, /planoExistente: \{ id: ja\.id/,
         'mandar procurar o botao em outra aba e onde a equipe travava')
  // Dentro de criarParcelamento, nao em qualquer lugar do arquivo: o trecho
  // ja morou no criarContrato, que nunca recebe esta recusa, e a conferencia
  // por arquivo passava com o caminho morto.
  {
    const tela = readFileSync(join(raiz, 'app/dashboard/billing/page.tsx'), 'utf8')
    const i = tela.indexOf('const criarParcelamento = async')
    const j = i >= 0 ? tela.indexOf('\n  const ', i + 10) : -1
    const corpo = i >= 0 ? tela.slice(i, j < 0 ? undefined : j) : ''
    if (!corpo) falta('A tela abre o cancelamento na propria recusa', 'criarParcelamento nao encontrado -- ancora perdida e FALHA')
    else if (/d\?\.planoExistente/.test(corpo) && /setPcCancelar\(pl\)/.test(corpo)) ok('A tela abre o cancelamento na propria recusa')
    else falta('A tela abre o cancelamento na propria recusa', 'a recusa tem de oferecer o caminho, nao so o texto -- e no criarParcelamento, que e quem a recebe')
  }
  // Quem decide e o SERVIDOR: a rota devolve `nuncaComecou` e a tela obedece.
  // Este invariante pedia o contrario (a tela lendo os ids do Stripe) e foi
  // justamente esse select que fez a lista de parcelamentos desaparecer.
  checar('A rota decide se o plano chegou a cobrar', arq,
         /nuncaComecou: Number\(p\.paid_installments/,
         'sem isso o modal fala de um debito que nunca existiu')
  checar('A tela obedece o servidor', 'app/dashboard/billing/page.tsx',
         /!!pl\?\.nuncaComecou/, 'a tela voltou a decidir por conta propria')
}


titulo('SCHEMA DO BANCO NAO PODE SER INVISIVEL')
// O gatilho que mantem paid_total/status vivia so no banco. Um comentario
// errado no codigo ("o banco recusa valor parcial") passou a valer como
// regra e ninguem tinha como conferir — a afirmacao era falsa.
checar('O gatilho do saldo esta versionado', 'sql/gatilho-saldo-da-fatura-v1.sql',
       /atualiza_saldo_da_fatura/, 'sem o arquivo, a regra volta a ser folclore')
recusar('Ninguem afirma que o banco recusa parcial', 'app/api/billing/payments/route.ts',
        /banco recusa valor parcial/,
        'o gatilho nao valida nada; pagamento parcial e aceito em qualquer forma')


titulo('CONSULTA QUE FALHA NAO PODE VIRAR LISTA VAZIA')
// Duas vezes o mesmo padrao custou tempo: a importacao que gravou zero e
// pintou de verde, e a aba de parcelamentos que dizia "nenhum" quando a
// consulta tinha falhado. `[]` e verdadeiro em JS; erro tem de vir primeiro.
checar('O GET dos parcelamentos confere o erro', 'app/api/billing/installment-plan/route.ts',
       /error: errPlanos/, 'erro ignorado devolve lista vazia e a tela diz "nenhum"')
checar('A tela trata o erro ANTES da lista', 'app/dashboard/billing/page.tsx',
       /if \(d\?\.error\) \{ setMsg\(`⚠️ \$\{d\.error\}`\); return \}/,
       'checar d.plans primeiro engole o erro, porque lista vazia e truthy')
recusar('A tela nao pede os ids do Stripe na lista', 'app/dashboard/billing/page.tsx',
        /pl\?\.stripe_subscription_id/,
        'pedir essas colunas no select principal foi o que fez a lista desaparecer')


titulo('STATUS DA FATURA E TIPO DO CLIENTE')
checar('O status tem UMA definicao no banco', 'sql/status-da-fatura-v2.sql',
       /create or replace function public\.recalcular_status_da_fatura/,
       'sem a funcao, gatilho e estorno voltam a calcular status separados')
checar('Vencimento vence a entrada', 'sql/status-da-fatura-v2.sql',
       /due_date < public\.data_da_firma\(\) then 'overdue'[\s\S]{0,120}soma > 0 then 'partial'/,
       'se partial vier antes, vencida com entrada sai da lista de vencidas')
checar('O vencimento usa o fuso da firma', 'sql/status-da-fatura-v2.sql',
       /America\/New_York/, 'current_date e UTC: a fatura vencia as 20h de Malden')
recusar('O estorno nao escreve status na mao', 'lib/estorno-stripe.ts',
        /status: Number\(inv\.paid_total \|\| 0\) > 0 \? 'partial' : 'sent'/,
        'era a segunda definicao de status, e com o mesmo defeito do gatilho')
checar('O estorno chama a funcao unica', 'lib/estorno-stripe.ts',
       /rpc\('recalcular_status_da_fatura'/, 'sem isto a fatura reaberta fica com status velho')
checar('Tipo do cliente e editavel', 'app/api/clients/profile/route.ts',
       /'type',/, 'a equipe erra o tipo no cadastro e nao havia como consertar')
checar('Trocar o tipo sincroniza o login', 'app/api/clients/profile/route.ts',
       /trocaDeTipo && current\.user_id/,
       'user_metadata.client_type ficaria divergente do cadastro')
checar('Trocar o tipo tem acao propria na trilha', 'app/api/clients/profile/route.ts',
       /'type_changed'/, 'trocar tipo nao e uma edicao de perfil qualquer')


titulo('CODIGO DE AUTORIZACAO: UM CODIGO, UMA COBRANCA')
checar('A regra do codigo vive num modulo so', 'lib/codigo-autorizacao.ts',
       /export const ALFABETO/, 'o modulo do codigo sumiu')
checar('O alfabeto nao tem caractere ambiguo', 'lib/codigo-autorizacao.ts',
       /ALFABETO = 'ACDEFGHJKMNPQRTUVWXY34679'/,
       'o codigo e DITADO: O x 0 e I x 1 fazem a equipe errar')
// A funcao mora em arquivo SEPARADO da tabela: o SQL Editor do Supabase
// reescreve todo script que contem `create table` e o separador dessa
// reescrita nao entende tag nomeada, partindo o corpo da funcao no meio.
checar('O consumo e atomico no banco', 'sql/codigo-de-autorizacao-funcao-v1.sql',
       /update public\.approval_codes[\s\S]{0,400}usado_em is null[\s\S]{0,200}returning/,
       'conferir antes e gravar depois deixa dois atendentes usarem o mesmo codigo')
recusar('Arquivo que cria tabela nao define funcao', 'sql/codigo-de-autorizacao-v1.sql',
        /create or replace function/i,
        'o SQL Editor do Supabase quebra o corpo da funcao quando o script cria tabela')
{
  // O SQL Editor do Supabase reescreve todo script em que ele acha "tabela
  // criada sem RLS" -- e ele conta como tabela a VARIAVEL de um
  // `select ... into <var>` de plpgsql. Ao reescrever, corta um bloco no
  // meio. Arquivo que cria tabela, portanto, nao atribui variavel por
  // consulta: subconsulta no lugar.
  let arriscados = []
  for (const d of ['.', 'sql']) {
    const dir = join(raiz, d)
    if (!existsSync(dir)) continue
    for (const nome of readdirSync(dir)) {
      if (!nome.endsWith('.sql')) continue
      const arq = join(dir, nome)
      const txt = readFileSync(arq, 'utf8')
      const codigo = txt.split('\n').filter(l => !/^\s*--/.test(l)).join('\n')
      // Excecao unica e nomeada: em whatsapp-atendimento-v1 a variavel e
      // NECESSARIA -- ela descobre qual e a coluna de telefone de clients
      // para montar SQL dinamico. Reescrever seria mudar o que a migracao
      // FAZ, e ela ja foi aplicada. Se um dia precisar rodar de novo, o
      // aviso de RLS do editor tem de ser RECUSADO.
      if (rel(arq) === 'sql/whatsapp-atendimento-v1.sql') continue
      if (!/^\s*create\s+table/im.test(codigo)) continue
      if (/\bselect\b[^;]*\binto\b/is.test(codigo)) arriscados.push(rel(arq))
    }
  }
  arriscados.length
    ? falta('Arquivo que cria tabela nao atribui variavel por consulta',
            `o editor do Supabase inventa tabela com o nome da variavel: ${arriscados.join(', ')}`)
    : ok('Arquivo que cria tabela nao atribui variavel por consulta')
}
checar('O codigo guarda O QUE autorizou', 'sql/codigo-de-autorizacao-v1.sql',
       /invoice_id[\s\S]{0,200}valor[\s\S]{0,200}forma/,
       'sem fatura, valor e forma nao ha rastro de o que foi autorizado')
checar('So gerente ou socio gera', 'app/api/account/approval-code/route.ts',
       /podeAprovar\(nivel\)/, 'qualquer um geraria a propria autorizacao')
checar('Gerar um novo encerra o anterior', 'app/api/account/approval-code/route.ts',
       /\.is\('usado_em', null\)[\s\S]{0,200}expira_em/,
       'tres cliques deixariam tres autorizacoes vivas')
checar('O recebimento consome o codigo', 'app/api/billing/payments/route.ts',
       /rpc\('consumir_codigo_de_autorizacao'/, 'sem isto o codigo nao vale nada')
checar('Nivel de quem emitiu e conferido no uso', 'app/api/billing/payments/route.ts',
       /podeAprovar\(await getStaffLevel\(String\(linha\.emitido_por\)\)\)/,
       'quem deixou de ser gerente nao pode autorizar por codigo antigo')
checar('A trilha diz se foi codigo ou senha', 'app/api/billing/payments/route.ts',
       /aprovadoVia: aprovador\.via/,
       '"aprovado por X" nao diz se X estava presente ou emprestou a senha')


titulo('DOCUSIGN: SANDBOX NAO ASSINA DE VERDADE')
// A tarja vermelha "for demonstration purposes only" no e-mail do cliente
// mostrou que as variaveis de producao nunca foram definidas: o codigo cai no
// sandbox por padrao. Assinatura de sandbox nao vale — nem o contrato, nem o
// 8879 que autoriza o e-file perante o IRS.
checar('O codigo sabe em que ambiente esta', 'lib/docusign.ts',
       /export function ambienteDocusign/, 'sem isso ninguem descobre que esta no sandbox')
checar('E recusa assinar no sandbox', 'lib/docusign.ts',
       /export function exigirProducao/, 'coletar assinatura sem valor e pior que nao coletar')
for (const r of ['app/api/signatures/contract/route.ts', 'app/api/signatures/form8879/route.ts'])
  checar(`${r.split('/')[3]} exige producao`, r, /exigirProducao\(\)/,
         'a rota voltaria a enviar envelope de sandbox')
checar('As variaveis do DocuSign estao no .env.example', '.env.example',
       /DOCUSIGN_BASE_PATH/,
       'nao estavam documentadas — foi por isso que ninguem definiu e caiu no sandbox')
// Sair do sandbox NAO e trocar dois enderecos: o aviso dizia so isso, e ainda
// sugeria um servidor (na3) que pode nao ser o da conta. E o diagnostico tinha
// a PROPRIA copia da regra de ambiente e terminava em "todas as checagens
// passaram" no sandbox, enquanto o envio era recusado.
for (const arq of ['lib/docusign.ts', '.env.example'])
  recusar(`Sem servidor de exemplo do DocuSign: ${arq}`, arq, /\b(na\d|eu|au)\.docusign\.net/,
          'exemplo que parece colavel e colado — cada conta mora num servidor; o diagnostico diz o exato')
checar('O diagnostico decide o ambiente pela regra da lib', 'app/api/signatures/diag/route.ts',
       /const enderecos = enderecosDocusign\(\)[\s\S]{0,400}?const ambiente = ambienteDe\(\{ basePath: BASE_PATH, oauthBase: OAUTH \}\)/,
       'envio e diagnostico voltariam a decidir "teste ou producao" por copias que divergem')
recusar('O diagnostico nao tem copia da regra de ambiente', 'app/api/signatures/diag/route.ts',
        /account-d\\\.docusign\\\.com\|demo\\\.docusign\\\.net/,
        'a copia podia divergir da regra do envio em silencio')
checar('No sandbox, o diagnostico entrega a lista para producao', 'app/api/signatures/diag/route.ts',
       /if \(ambiente === 'demo' && ehDemo\(OAUTH\) && ehDemo\(BASE_PATH\) && !demoDeProposito\)[\s\S]{0,700}?return parar\(\{ passosParaProducao: PASSOS_PARA_PRODUCAO \}\)/,
       'o diagnostico diria "todas as checagens passaram" no sandbox, com o envio recusado')
checar('No meio da migracao, o diagnostico segue ate achar o servidor exato', 'app/api/signatures/diag/route.ts',
       /if \(!coerente && oauthDemo\) return parar\(\)[\s\S]{0,9000}?if \(!passoCoerencia\.ok\) passoCoerencia\.acao = acaoServidor/,
       'com o OAuth ja em producao, parar no passo 2 esconderia o valor exato de DOCUSIGN_BASE_PATH')


titulo('ASSISTENTE FICA EM PESSOA FISICA, SEM BAIXAR ARQUIVO')
// Era `if (auth.isStaff) return true`: toda a equipe via os quase mil
// cadastros. O socio decidiu que quem atende o balcao fica em pessoa fisica.
checar('canAccessClient olha o TIPO do cliente', 'lib/api-auth.ts',
       /data\.type !== "business"/,
       'sem isso toda a equipe volta a ver a carteira de empresas')
checar('E consulta a autorizacao verEmpresas', 'lib/api-auth.ts',
       /verEmpresas/, 'o funil de ~40 rotas precisa decidir isto aqui')
recusar('canAccessClient nao libera staff de saida', 'lib/api-auth.ts',
        /if \(auth\.isStaff\) return true;/,
        'era esta linha que dava a carteira inteira a todo mundo')
checar('serviceDb mora fora do api-auth', 'lib/service-db.ts',
       /export function serviceDb/,
       'api-auth -> staff-perms -> api-auth e ciclo; controle de acesso nao pode depender de ordem de carga')
checar('A lista de clientes filtra por tipo', 'app/api/clients/route.ts',
       /TIPOS_VISIVEIS/, 'a lista voltaria a trazer empresas para quem nao pode abri-las')
checar('Pedir empresas sem autorizacao RECUSA', 'app/api/clients/route.ts',
       /tipoPedido === 'business' && !perms\.verEmpresas/,
       'trocar em silencio por pessoa fisica devolve uma lista que nao e a pedida')
checar('Baixar arquivo exige autorizacao', 'app/api/documents/[id]/route.ts',
       /baixarArquivo/, 'ver que o documento existe nao e tirar copia do W-2')
checar('O cartao Empresas segue o servidor', 'app/clients/page.tsx',
       /tiposVisiveis\.includes\('business'\)/,
       'a tela nao deve adivinhar o escopo — o servidor e quem conta')


titulo('ACERTAR EMPRESA x PESSOA FISICA EM LOTE')
// A importacao le `Client type` do QuickBooks: ORGANIZATION vira empresa, e
// na carteira real muita PESSOA esta assim. Desde que o tipo virou fronteira
// de acesso, esses cadastros desapareceram de quem atende o balcao.
checar('O criterio vive num modulo puro', 'lib/tipo-do-cliente.ts',
       /export function propostaParaEmpresa/, 'o criterio do tipo sumiu')
checar('Sinal FORTE e FRACO sao separados', 'lib/tipo-do-cliente.ts',
       /fortes: string\[\][\s\S]{0,80}fracos: string\[\]/,
       'palavra de ramo nao pode decidir: "Market" e "Auto" tambem sao sobrenome')
checar('Sem sinal nenhum e que vira pessoa', 'lib/tipo-do-cliente.ts',
       /if \(fracos\.length\) return \{ decisao: 'revisar'/,
       'empresa marcada como pessoa fisica abre a carteira a quem nao deveria ver')
checar('A previa nao grava nada', 'app/api/clients/reclassify/route.ts',
       /export async function GET/, 'o plano tem de vir antes da gravacao')
// Contar caracteres entre dois trechos e fragil — ja errei isso duas vezes
// hoje. Duas conferencias, uma por peca.
checar('Gravar pede motivo', 'app/api/clients/reclassify/route.ts',
       /motivo\.length < 5/, 'sem motivo a ficha nao explica a mudanca')
checar('Gravar pede senha', 'app/api/clients/reclassify/route.ts',
       /signInWithPassword/, 'mudar tipo em lote muda quem ve a carteira')
checar('So grava o que AINDA e empresa', 'app/api/clients/reclassify/route.ts',
       /\.in\('id', ids\)\.eq\('type', 'business'\)/,
       'entre a previa e o clique alguem pode ter mexido')
checar('Bloco com recuo por linha', 'app/api/clients/reclassify/route.ts',
       /for \(const c of parte\)/,
       'update do Postgres e tudo ou nada: um cadastro ruim derrubaria 199')
checar('A trilha e POR CLIENTE', 'app/api/clients/reclassify/route.ts',
       /action: 'type_changed'/, 'uma linha de resumo nao aparece na ficha do cliente')
checar('O login do cliente e sincronizado', 'app/api/clients/reclassify/route.ts',
       /client_type: 'individual'/, 'a copia no user_metadata ficaria divergente')
checar('A resposta diz o que NAO foi feito', 'app/api/clients/reclassify/route.ts',
       /jaNaoEramEmpresa/, 'devolver so o numero bonito esconde o problema')


titulo('PAYEE SUGERE A CONTA, NAO GRAVA')
// Escolher o payee gravava a conta do ultimo lancamento dele. Funciona para o
// fornecedor que sempre cai na mesma conta e erra sempre para o que nao cai —
// ha cliente com o mesmo payee em contas diferentes. E a ultima, sozinha,
// ESCONDE que existem outras.
checar('A contagem vive num modulo puro', 'lib/payee-contas.ts',
       /export function historicoDoPayee/, 'o historico do payee sumiu')
checar('A rota devolve TODAS as contas', 'app/api/bookkeeping/payee-category/route.ts',
       /contas: h\.contas/, 'so a ultima esconde que o payee usa varias')
checar('E avisa quando ha mais de uma', 'app/api/bookkeeping/payee-category/route.ts',
       /variado: h\.variado/, 'sem o aviso quem lanca nao sabe que precisa pensar')
checar('A tela usa o MESMO modulo da rota', 'components/BookkeepingTab.tsx',
       /historicoDoPayee\(/,
       'tela e servidor contando diferente mostram numeros diferentes')
recusar('Escolher o payee nao grava a conta', 'components/BookkeepingTab.tsx',
        /body: JSON\.stringify\(\{ id, category: cat, status: 'auto' \}\)/,
        'era isto que aplicava a conta sozinha ao escolher o payee')
checar('Aplicar a sugestao e um clique', 'components/BookkeepingTab.tsx',
       /const aplicarSugestao = async/, 'sugerir sem um jeito rapido de aceitar so atrasa')
checar('O aceite vai para Reconhecidas, nao ao registro', 'components/BookkeepingTab.tsx',
       /id, category, status: 'auto'/,
       "sem status 'auto' o servidor marca 'reviewed' e pula a aprovacao")
checar('O curinga do LIKE no payee e escapado', 'app/api/bookkeeping/payee-category/route.ts',
       /ilike\('payee', buscaLiteral\(payee\)\)/,
       'um payee chamado "100%" casaria com qualquer coisa comecando em 100')
checar('Consulta que falha nao vira payee sem historico',
       'app/api/bookkeeping/payee-category/route.ts', /errHist/,
       'diria que nao ha sugestao quando ha, e o lancador escolheria no escuro')

titulo('TABELA NOVA NASCE FECHADA PARA O NAVEGADOR')
// No Supabase, tabela nova no schema public ja vem com privilegio para anon e
// authenticated -- a RLS e que segura. Sem `enable row level security`, a
// tabela responde pelo PostgREST a qualquer um com a anon key, que esta no
// navegador de todo mundo que entra no portal. Foi o que aconteceu com
// staff_grants: uma linha inserida de fora concedia qualquer autorizacao.
{
  const sqls = []
  for (const d of ['.', 'sql']) {
    const dir = join(raiz, d)
    if (!existsSync(dir)) continue
    for (const nome of readdirSync(dir)) if (nome.endsWith('.sql')) sqls.push(join(dir, nome))
  }
  // So o CODIGO: comentario que explica `create table if not exists` virava
  // a tabela "if", e um `enable row level security` citado em comentario
  // passaria por RLS ligada.
  const tudo = sqls.map(f => semComentSql(readFileSync(f, 'utf8'))).join('\n').toLowerCase()
  const criadas = new Map()
  for (const f of sqls) {
    const txt = semComentSql(readFileSync(f, 'utf8'))
    for (const m of txt.matchAll(/create\s+table\s+(?:if\s+not\s+exists\s+)?(?:public\.)?"?([a-z_][a-z0-9_]*)"?/gi))
      if (!criadas.has(m[1].toLowerCase())) criadas.set(m[1].toLowerCase(), rel(f))
  }
  let abertas = 0
  for (const [tabela, arq] of [...criadas].sort()) {
    const temRls = new RegExp(`alter\\s+table\\s+(?:public\\.)?${tabela}\\s+enable\\s+row\\s+level\\s+security`).test(tudo)
    if (!temRls) { abertas++; falta(`${tabela} sem RLS (${arq})`, 'tabela em public sem RLS responde ao PostgREST com a anon key') }
  }
  if (!abertas) ok(`as ${criadas.size} tabelas ligam RLS na propria migracao`)
}

titulo('TABELA QUE JA EXISTE NO BANCO NAO SE CRIA DE NOVO CALADA')
// `create table if not exists` com um nome que ja existe NAO cria nada:
// adota a tabela que esta la, com a forma que ela tiver, e o erro aparece
// depois, numa linha sem defeito. Foi o que derrubou a primeira versao de
// sql/aceite-por-clique-v1.sql: client_payment_methods ja existia em
// producao (nascida no painel, outra forma) e o indice unico parou em
// "column stripe_payment_method does not exist".
// O que se sabe que ja existe no banco sem ter nascido em sql/: a lista do
// painel (sql/rls-tabelas-expostas-v3.sql) e as tabelas dos scripts antigos
// da raiz. Migracao em sql/ que "cria" uma delas esta ADOTANDO -- e quem
// adota diz o que espera: acrescenta as colunas (`add column if not
// exists`) ou confere a forma (information_schema.columns + raise).
function semComentSql(s) { return s.split('\n').filter(l => !/^\s*--/.test(l)).join('\n') }
function tabelasCriadasEm(txt) {
  return [...semComentSql(txt).matchAll(/create\s+table\s+(if\s+not\s+exists\s+)?(?:public\.)?"?([a-z_][a-z0-9_]*)"?/gi)]
    .map(m => ({ tabela: m[2].toLowerCase(), seNaoExiste: !!m[1] }))
}
function tabelasQueJaExistemNoBanco() {
  const v3 = existsSync(join(raiz, 'sql/rls-tabelas-expostas-v3.sql'))
    ? readFileSync(join(raiz, 'sql/rls-tabelas-expostas-v3.sql'), 'utf8') : ''
  const lista = v3.match(/tabelas\s+text\[\]\s*:=\s*array\[([\s\S]*?)\]/)
  const painel = new Set(lista ? [...lista[1].matchAll(/'([a-z_][a-z0-9_]*)'/g)].map(m => m[1]) : [])
  const daRaiz = new Map()
  for (const nome of readdirSync(raiz)) {
    if (!nome.endsWith('.sql')) continue
    for (const c of tabelasCriadasEm(readFileSync(join(raiz, nome), 'utf8'))) if (!daRaiz.has(c.tabela)) daRaiz.set(c.tabela, nome)
  }
  return { painel, daRaiz, todas: new Set([...painel, ...daRaiz.keys()]) }
}
// As colunas de um `create table if not exists public.<tb> (...)` (sem as
// restricoes de tabela), lidas do SQL SEM comentario. null = create nao achado.
function colunasDoCreateEm(sql, tb) {
  const m = new RegExp(`create\\s+table\\s+if\\s+not\\s+exists\\s+public\\.${tb}\\s*\\(`, 'i').exec(sql)
  if (!m) return null
  let corpo = '', prof = 1
  for (let i = m.index + m[0].length; i < sql.length; i++) {
    const ch = sql[i]
    if (ch === '(') prof++
    if (ch === ')' && --prof === 0) break
    corpo += ch
  }
  const itens = []
  let d = 0, atual = ''
  for (const ch of corpo) {
    if (ch === '(') d++
    if (ch === ')') d--
    if (ch === ',' && d === 0) { itens.push(atual); atual = '' } else atual += ch
  }
  itens.push(atual)
  return itens.map(s => s.trim()).filter(Boolean)
    .filter(s => !/^(constraint|primary\s+key|unique|check|foreign\s+key|exclude)\b/i.test(s))
    .map(s => s.split(/\s+/)[0].replace(/"/g, '').toLowerCase())
}
// A migracao que cria tabela NOVA confere a forma logo depois do create e
// ANTES de qualquer indice dela, com a lista INTEIRA das colunas do create
// (o nome pode existir no banco com outra forma: `if not exists` adotaria a
// velha calado). true = a guarda esta la, completa e no lugar.
function guardaDaFormaEm(sql, tb) {
  const cols = colunasDoCreateEm(sql, tb)
  const iCria = sql.search(new RegExp(`create\\s+table\\s+if\\s+not\\s+exists\\s+public\\.${tb}\\s*\\(`, 'i'))
  const iIndice = sql.search(new RegExp(`create\\s+(?:unique\\s+)?index\\s+if\\s+not\\s+exists\\s+\\w+\\s+on\\s+public\\.${tb}\\b`, 'i'))
  const g = new RegExp(`unnest\\(array\\[([^\\]]*)\\]\\)[^;]{0,400}?information_schema\\.columns[^;]{0,200}?table_name\\s*=\\s*'${tb}'[\\s\\S]{0,800}?raise\\s+exception`, 'i').exec(sql)
  const naGuarda = g ? [...g[1].matchAll(/'([a-z_][a-z0-9_]*)'/g)].map(x => x[1]) : []
  const mesmaLista = !!cols && cols.length > 0 && naGuarda.length === cols.length && cols.every(c => naGuarda.includes(c))
  return !!g && mesmaLista && g.index > iCria && iIndice > g.index
}
{
  const { painel, daRaiz } = tabelasQueJaExistemNoBanco()
  const criadasEm = tabelasCriadasEm
  if (painel.size < 30) {
    falta('Tabelas que ja existem no banco: a lista do painel', 'a lista de sql/rls-tabelas-expostas-v3.sql nao foi lida -- ancora perdida e FALHA')
  } else {
    const jaExiste = new Set([...painel, ...daRaiz.keys()])
    const adotadasCaladas = [], recriadas = []
    let adocoes = 0
    for (const nome of readdirSync(join(raiz, 'sql')).sort()) {
      if (!nome.endsWith('.sql')) continue
      const txt = readFileSync(join(raiz, 'sql', nome), 'utf8'), codigo = semComentSql(txt)
      for (const c of criadasEm(txt)) {
        if (!jaExiste.has(c.tabela)) continue
        if (!c.seNaoExiste) { recriadas.push(`sql/${nome} -> ${c.tabela}`); continue }
        adocoes++
        const acrescenta = new RegExp(`alter\\s+table\\s+(?:if\\s+exists\\s+)?(?:only\\s+)?(?:public\\.)?${c.tabela}\\s+add\\s+column\\s+if\\s+not\\s+exists`, 'i').test(codigo)
        const confereForma = new RegExp(`information_schema\\.columns[\\s\\S]{0,400}?table_name\\s*=\\s*'${c.tabela}'[\\s\\S]{0,600}?raise\\s+exception`, 'i').test(codigo)
        if (!acrescenta && !confereForma) adotadasCaladas.push(`sql/${nome} -> ${c.tabela}`)
      }
    }
    recriadas.length
      ? falta('Migracao nao recria tabela que ja existe no banco', `parariam em "already exists": ${recriadas.join(', ')}`)
      : ok('Migracao nao recria tabela que ja existe no banco')
    adotadasCaladas.length
      ? falta('Tabela que ja existe no banco: quem adota diz o que espera',
              `create table if not exists adotaria a tabela velha calada, com outra forma: ${adotadasCaladas.join(', ')}`)
      : ok(`Tabela que ja existe no banco: quem adota diz o que espera (${adocoes} adocoes, ${painel.size} do painel, ${daRaiz.size} dos scripts da raiz)`)
  }
}

titulo('VIEW NOVA TAMBEM NASCE FECHADA')
// View roda com o DONO, nao com quem consulta: RLS na tabela de baixo nao
// protege quem le pela view. Foi assim que wa_relatorio_atendimento
// entregava o historico de atendimento com a anon key, embora
// wa_conversations e wa_messages estivessem fechadas.
{
  const sqls = []
  for (const d of ['.', 'sql']) {
    const dir = join(raiz, d)
    if (!existsSync(dir)) continue
    for (const nome of readdirSync(dir)) if (nome.endsWith('.sql')) sqls.push(join(dir, nome))
  }
  const tudo = sqls.map(f => readFileSync(f, 'utf8')).join('\n').toLowerCase()
  const views = new Map()
  for (const f of sqls) {
    const txt = readFileSync(f, 'utf8')
    for (const m of txt.matchAll(/create\s+(?:or\s+replace\s+)?view\s+(?:public\.)?"?([a-z_][a-z0-9_]*)"?/gi))
      if (!views.has(m[1].toLowerCase())) views.set(m[1].toLowerCase(), rel(f))
  }
  let abertas = 0
  for (const [v, arq] of [...views].sort()) {
    if (!new RegExp(`revoke\\s+all\\s+on\\s+(?:public\\.)?${v}\\s+from`).test(tudo)) {
      abertas++
      falta(`view ${v} sem revoke (${arq})`, 'view roda com o dono: a RLS da tabela nao protege quem le por ela')
    }
  }
  if (!abertas) ok(`as ${views.size} views tiram o privilegio de anon/authenticated`)
}

titulo('POLICY NAO DECIDE POR CAMPO QUE O CLIENTE FORJA')
// Uma policy de RLS em tabela do schema public NAO pode decidir acesso por
// user_metadata / raw_user_meta_data -- esse campo o PROPRIO dono do login
// reescreve (`auth.updateUser({ data: { role: 'firm' } })` com a anon key) --
// nem liberar a tabela com `using (true)`. Foi o buraco que
// sql/rls-tabelas-expostas-v2.sql fechou: pela RLS do PostgREST, que e porta
// separada do app, um cliente do portal forjava o papel e lia dado de
// qualquer cliente, e `public_read_invite_by_token (using true)` entregava os
// TOKENS de convite a quem tivesse a anon key, sem login. O papel mora em
// app_metadata (so a service role escreve la) e quem le essas tabelas e o
// servidor com a service role, que passa por cima da RLS. Policy por
// app_metadata, por auth.uid() ou por `coluna = true` (ex.: `active = true`)
// NAO casa aqui. storage.* e auth.* ficam de fora (grant proprio; o storage e
// divida anotada no cabecalho da v2).
{
  const sqls = []
  for (const d of ['.', 'sql']) {
    const dir = join(raiz, d)
    if (!existsSync(dir)) continue
    for (const nome of readdirSync(dir)) if (nome.endsWith('.sql')) sqls.push(join(dir, nome))
  }
  let conferidas = 0
  let forjaveis = 0
  for (const f of sqls) {
    const txt = readFileSync(f, 'utf8')
    // Cada `create policy ... ;` inteiro. Lazy ate o PRIMEIRO ponto-e-virgula
    // (nao ha `;` dentro do corpo de uma policy); [\s\S] atravessa linhas e
    // parenteses -- [^)]* nao atravessaria o `(select ...)` do USING.
    for (const m of txt.matchAll(/create\s+policy[\s\S]{0,1500}?;/gi)) {
      const stmt = m[0]
      // Alvo: `on [schema.]tabela` logo apos o nome. Pula schema != public.
      const alvo = stmt.match(/\bon\s+(?:("?[a-z_][a-z0-9_]*"?)\.)?"?[a-z_][a-z0-9_]*"?/i)
      const esquema = alvo && alvo[1] ? alvo[1].replace(/"/g, '').toLowerCase() : 'public'
      if (esquema !== 'public') continue
      conferidas++
      const leUserMeta = /user_meta/i.test(stmt)                         // user_metadata e raw_user_meta_data
      const liberaGeral = /\busing\s*\(\s*true\s*\)/i.test(stmt)
                       || /\bwith\s+check\s*\(\s*true\s*\)/i.test(stmt)
      if (leUserMeta || liberaGeral) {
        forjaveis++
        const nm = stmt.match(/create\s+policy\s+"?([^"\n(]+?)"?\s+on\b/i)
        falta(`policy forjavel em ${rel(f)}: ${nm ? nm[1].trim() : '?'}`,
          leUserMeta
            ? 'decide por user_metadata/raw_user_meta_data -- campo que o cliente reescreve; use app_metadata ou a service role'
            : 'using (true) libera a tabela para a anon key')
      }
    }
  }
  // Ancora perdida e FALHA: se o padrao de create policy nao casou em lugar
  // nenhum, a invariante nao esta conferindo nada -- e esse ja foi o modo de
  // falhar que passou despercebido aqui antes.
  if (conferidas === 0) falta('nenhuma create policy conferida', 'ancora perdida: o padrao `create policy` nao casou em nenhum .sql')
  else if (!forjaveis) ok(`as ${conferidas} policies de tabela public nao decidem por campo forjavel`)
}

titulo('CAIXA DA FIRMA (a Peace on Tax como cliente de si mesma)')
// A firma e uma LINHA em `clients` marcada com `is_firm`: assim o livro dela
// usa o mesmo motor dos clientes (Plaid, regras, plano de contas, P&L) em vez
// de uma segunda implementacao -- a quarta copia do motor de classificacao.
// O preco e que a firma aparece por padrao em toda tela que lista cliente, o
// contrario do padrao da casa. O que paga esse preco sao as travas abaixo.
{
  // DENTRO do corpo de canAccessClient, nao "em algum lugar do arquivo":
  // clientesOcultos, logo abaixo, tambem cita idDaFirma e owner, e a
  // invariante passava com a trava da firma REMOVIDA. Medir por distancia ou
  // por "aparece depois" ja acusou defeito que nao existia e deixou passar
  // defeito que existia -- por isso aqui se recorta a funcao.
  const t = readFileSync(join(raiz, 'lib/api-auth.ts'), 'utf8')
  const i = t.indexOf('export async function canAccessClient')
  const corpo = i < 0 ? '' : t.slice(i, t.indexOf('export ', i + 40))
  const temFirma = /idDaFirma/.test(corpo)
  const temSocio = /['"]owner['"]/.test(corpo)
  temFirma && temSocio
    ? ok('O funil de acesso conhece a firma')
    : falta('O funil de acesso conhece a firma',
        'canAccessClient precisa liberar a linha da firma SO para o socio -- gerente tem verEmpresas por nivel e abriria a folha de pagamento da firma')
}
checar('A firma sai das listas (seletor de fatura, contrato, bookkeeping)',
  'lib/api-auth.ts', /clientesOcultos[\s\S]*?idDaFirma/,
  'sem o id da firma no conjunto oculto, ela vira um cliente a quem faturar por engano')
recusar('O nome antigo do escopo nao volta',
  'lib/api-auth.ts', /empresasVedadas/,
  'empresasVedadas dizia so metade: o conjunto agora esconde tambem a firma, e o nome tem de dizer isso')
checar('A firma fica fora da lista de clientes',
  'app/api/clients/route.ts', /query = query\.neq\('id', firma\)/,
  'a firma apareceria no quadro de clientes como uma empresa qualquer')
{
  const t = readFileSync(join(raiz, 'app/api/clients/route.ts'), 'utf8')
  const contagens = (t.match(/q = q\.neq\('id', firma\)/g) || []).length
  contagens >= 2
    ? ok('E fora das CONTAGENS (cartoes de Empresas e Pessoa fisica)')
    : falta('E fora das CONTAGENS (cartoes de Empresas e Pessoa fisica)',
        'contar a firma junto erra o numero que o socio le no cartao -- faltam filtros em contar()/totalDe()')
}
checar('A lista geral de fornecedores tambem passa pelo escopo',
  'app/api/bookkeeping/payees/route.ts', /clientesOcultos\s*\(/,
  '?all=1 agrega a carteira inteira (nome de cada cliente e com quem gasta) e nao recebe clientId -- ficou fora quando o escopo por tipo foi criado')
checar('O caixa da firma e so do socio',
  'app/api/caixa/firma/route.ts', /getStaffLevel\([\s\S]*?\)\)\s*===\s*['"]owner['"]/,
  'sem isto o livro da firma abre para gerente, que tem verEmpresas por nivel')
checar('A marca da firma nao vem do corpo do pedido',
  'app/api/caixa/firma/route.ts', /camposDaFirma\(body\)/,
  'corpo inteiro no update deixaria marcar um CLIENTE como firma -- e o cliente marcado sumiria de todas as listas')
recusar('E nem por um caminho indireto',
  'app/api/caixa/firma/route.ts', /body\.is_firm|body\?\.is_firm|\.\.\.body/,
  'is_firm so pode vir de MARCA_DA_FIRMA')
checar('Uma firma, e uma so (indice unico no banco)',
  'sql/caixa-da-firma-v1.sql', /create unique index if not exists clients_uma_firma[\s\S]*?where is_firm/,
  'duas linhas marcadas dariam dois caixas, e o codigo pega "a" firma')
recusar('O aviso de migracao nao chuta qual coluna falta',
  'app/api/caixa/firma/route.ts', /code === '42703'\s*\|\|/,
  'concluir "falta a migracao do caixa" de QUALQUER 42703 manda o socio rodar a migracao errada -- ele roda, nao acha nada e segue sem saber o que quebrou')
checar('A coluna que falta nao derruba o funil de acesso',
  'lib/caixa-firma.ts', /if \(error\) return null/,
  'o codigo sobe na Vercel antes de a migracao rodar a mao: exigir is_firm ali faria canAccessClient recusar TUDO entre o deploy e a migracao')


titulo('CONCILIACAO DE DEPOSITO (contabilidade fiscal x caixa diario)')
// A firma fecha o livro por REGIME DE CAIXA: a despesa vem do extrato e a
// receita vem do RECEBIMENTO da fatura, que fica numa conta de passagem
// ("Recebimentos a depositar") ate o deposito esvazia-la. No repasse do
// Stripe, a diferenca entre o bruto e o que cai no banco e a TAXA -- sem
// lanca-la, a receita bruta nao fecha com o 1099-K e a taxa nao e deduzida.
checar('A conciliacao e UMA operacao no banco',
  'app/api/caixa/depositos/route.ts', /rpc\('conciliar_deposito'/,
  'sao cinco escritas que valem juntas ou nenhuma -- metade gravada e livro sem conserto')
recusar('E a rota nao lanca nada por fora dela',
  'app/api/caixa/depositos/route.ts', /from\('bank_transactions'\)[\s\S]{0,80}\.(insert|upsert|delete)\(/,
  'lancamento fora da RPC escapa da transacao e da conferencia de valor')
{
  // O valor NAO pode vir do navegador: a tela manda ids, o banco soma.
  const t = readFileSync(join(raiz, 'app/api/caixa/depositos/route.ts'), 'utf8')
  const mandaValor = /p_(bruto|taxa|valor)\s*:/.test(t) || /body\?\.(bruto|valor|taxa)\b/.test(t)
  mandaValor
    ? falta('O valor e recalculado no banco, nunca recebido',
        'numero vindo do navegador nao pode lancar despesa nem receita')
    : ok('O valor e recalculado no banco, nunca recebido')
}
{
  // O indice tem de ser UNICO (senao sincronizar duas vezes dobra a receita
  // do ano) e SIMPLES: `on conflict (payment_id)` nao infere indice PARCIAL,
  // e o PostgREST nao tem como mandar o predicado junto. A v1 criou parcial
  // e a tela falhou em producao com "no unique or exclusion constraint
  // matching the ON CONFLICT specification"; a v2 troca.
  const v2 = readFileSync(join(raiz, 'sql/caixa-conciliacao-v2.sql'), 'utf8')
  const criaUnico = /create unique index if not exists bank_tx_um_por_recebimento[\s\S]{0,80}\(payment_id\)/.test(v2)
  const semPredicado = !/create unique index if not exists bank_tx_um_por_recebimento[\s\S]{0,120}where/.test(v2)
  criaUnico && semPredicado
    ? ok('Sincronizar duas vezes nao dobra a receita (indice unico e SIMPLES)')
    : falta('Sincronizar duas vezes nao dobra a receita (indice unico e SIMPLES)',
        'unico, para nao dobrar a receita; simples, porque `on conflict (payment_id)` nao enxerga indice parcial')
}
{
  // A rotina NAO pode depender da FORMA do indice. Ela dependia: usava
  // `on conflict (payment_id)`, que nao infere indice PARCIAL, e em
  // producao nenhum recebimento entrava. Agora e insert puro + 23505
  // tratado linha a linha -- funciona com indice parcial, simples, ou
  // enquanto a migracao nao roda. O indice segue sendo quem garante que a
  // receita nao dobre; a rotina so nao depende do formato dele.
  const t = readFileSync(join(raiz, 'lib/caixa-recebimentos.ts'), 'utf8')
  const codigo = t.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
  const semOnConflict = !/onConflict/.test(codigo)
  const trataDuplicata = /ehDuplicata\(/.test(codigo) && /23505/.test(codigo)
  semOnConflict && trataDuplicata
    ? ok('A sincronizacao nao depende da forma do indice')
    : falta('A sincronizacao nao depende da forma do indice',
        '`on conflict (payment_id)` nao infere indice parcial: ja derrubou a sincronizacao inteira em producao. Use insert puro e trate 23505.')
}
checar('Estorno DEPOIS do deposito nao se apaga em silencio',
  'lib/caixa-recebimentos.ts', /podeApagar\s*=\s*sobrando\.filter\([\s\S]{0,60}?!\s*\w+\.deposit_tx_id/,
  'o dinheiro ja entrou no banco: apagar a linha deixaria o deposito sem explicacao -- a lista do delete tem de excluir o que ja foi depositado')
checar('Reembolso dentro do repasse nao vira taxa',
  'lib/stripe-repasse.ts', /bt\.type === 'refund'[\s\S]{0,120}?\breembolsos\s*\+=\s*b\b/,
  'devolucao ao cliente tambem encolhe o repasse -- somada a taxa, vira despesa que nao existiu e receita que continua lancada')
checar('E a tela avisa quando ha reembolso no repasse',
  'lib/stripe-repasse.ts', /if \(detalhe\.reembolsos < 0\)[\s\S]{0,80}?avisos\.push\(/,
  'sem o aviso, a devolucao entra como taxa e a receita continua lancada')
checar('Deposito maior que os recebimentos e RECUSADO',
  'sql/caixa-conciliacao-funcao-v1.sql', /falta_recebimento/,
  'entrou dinheiro sem recebimento lancado: nao e taxa negativa, e fatura que ninguem baixou')
checar('Da para desfazer a conciliacao',
  'sql/caixa-conciliacao-funcao-v1.sql', /create or replace function public\.desconciliar_deposito/,
  'sem desfazer, errar a selecao so se conserta com SQL na mao')
recusar('A funcao nao atribui variavel por consulta',
  'sql/caixa-conciliacao-funcao-v1.sql', /select[\s\S]{0,200}?\sinto\s+v_/i,
  'o detector de RLS do SQL Editor le `select ... into <var>` como criacao de tabela e reescreve o arquivo')
{
  // Tela e trava tem de fazer a MESMA conta -- e a tela tem de chamar a conta
  // com o que TEM NA MAO. A versao anterior desta conferencia olhava so o
  // import, e passou com a tela somando `amount` de um item que so tinha
  // `valor`: "Bruto escolhido $0.00", "faltam $100 -- ha pagamento que nao
  // esta lancado em fatura nenhuma" e o Conciliar sempre travado, mesmo com o
  // Zelle baixado na mesa. Nenhum deposito foi conciliado pela tela. Agora sao
  // os elos da composicao: a resposta tem tipo, a rota monta o item por
  // itemDoTransito, a tela confere por conferirSelecao (que le o item como a
  // rota o monta) e manda os ids da mesma passada.
  const semC = arq => existsSync(join(raiz, arq))
    ? readFileSync(join(raiz, arq), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1') : null
  const tela = semC('components/CaixaDepositos.tsx'), rota = semC('app/api/caixa/depositos/route.ts')
  const mod = semC('lib/deposito-match.ts'), sync = semC('lib/caixa-recebimentos.ts'), repasse = semC('lib/stripe-repasse.ts')
  if ([tela, rota, mod, sync, repasse].some(x => x === null)) {
    falta('Ancoras da conciliacao de deposito', 'algum arquivo da conciliacao de deposito sumiu -- sem ancora, nada aqui confere')
  } else {
    const elos = [
      ['a tela confere por conferirSelecao, com o valor do deposito', /conferirSelecao\(\s*deposito\.valor\s*,/.test(tela)],
      ['a tela nao chama conferirDeposito direto', !/conferirDeposito\s*\(/.test(tela)],
      ['o estado da tela tem o tipo da resposta', /useState<RespostaDosDepositos\s*\|\s*null>/.test(tela)],
      ['a tela manda os ids da mesma passada', /recebimentos:\s*conf\.ids\b/.test(tela)],
      ['a rota monta o item por itemDoTransito', /itemDoTransito\(/.test(rota)],
      ['a rota devolve o tipo da resposta', /const resposta:\s*RespostaDosDepositos\s*=/.test(rota) && /NextResponse\.json\(resposta\)/.test(rota)],
      ['conferirSelecao soma o VALOR do item', /export function conferirSelecao[\s\S]{0,700}?amount:\s*t\.valor\b/.test(mod)],
      ['itemDoTransito poe o amount da linha no valor', /export function itemDoTransito[\s\S]{0,500}?valor:\s*round2\(Number\(linha\.amount\)/.test(mod)],
    ]
    const faltam = elos.filter(([, v]) => !v).map(([n]) => n)
    faltam.length === 0
      ? ok('A tela soma o item como a rota o monta (a mesma conta, sobre o mesmo campo)')
      : falta('A tela soma o item como a rota o monta (a mesma conta, sobre o mesmo campo)',
          `faltam: ${faltam.join('; ')} -- conferir so o import deixou a tela somar um campo que nao existia, e o Conciliar nunca liberou`)

    // A SUGESTAO de Zelle, cheque e especie: regra, nao palpite (principio 7).
    const formas = ((mod.match(/export const FORMAS_DEPOSITADAS\s*=\s*\[([^\]]*)\]/) || [])[1] || '')
      .split(',').map(x => x.trim().replace(/^'|'$/g, '')).filter(Boolean)
    const doStripe = formas.filter(f => ['card', 'ach', 'external', 'klarna', 'other', 'us_bank_account', 'link'].includes(f))
    const sug = [
      ['a lista FORMAS_DEPOSITADAS existe', formas.length > 0],
      ['e nao tem forma que chega no repasse do Stripe (nem a ambigua)', formas.length > 0 && doStripe.length === 0],
      ['forma fora da lista nao tem janela', /export function janelaDaForma[\s\S]{0,700}?default:\s*return null/.test(mod)],
      ['o candidato exige o valor ao CENTAVO', /centavos\(x\.r\.valor\)\s*===\s*alvo/.test(mod)],
      ['repasse do Stripe nao entra nesta sugestao', /if \(alvo <= 0 \|\| pareceStripe\(deposito\.descricao\)\) return \[\]/.test(mod)],
      ['o banco dizendo outro pagador impede o "unico"', /cand\.length === 1 && !pagador/.test(mod)],
      ['um recebimento nunca vem marcado em dois depositos', /export function sugerirParaTodos[\s\S]{0,1800}?if \(pedidos\.length < 2\) continue/.test(mod)],
      ['a rota sugere por sugerirParaTodos', /sugerirParaTodos\(/.test(rota)],
      ['abrir o deposito marca a sugestao', /const abrir\s*=[\s\S]{0,500}?sugestao\?\.marcar/.test(tela)],
      ['a tela lista os candidatos primeiro', /ordemNaTela\(\s*d\.transito/.test(tela)],
    ]
    const faltamS = sug.filter(([, v]) => !v).map(([n]) => n)
    faltamS.length === 0
      ? ok('A sugestao de Zelle, cheque e especie e regra deterministica, e a tela so a marca')
      : falta('A sugestao de Zelle, cheque e especie e regra deterministica, e a tela so a marca',
          `faltam: ${faltamS.join('; ')} -- sugestao que chuta marca o recebimento de outra pessoa e o deposito real dela fica sem explicacao`)

    // Ler TUDO: o PostgREST corta em mil e nao avisa. Na sincronizacao, os
    // recebimentos mais recentes alem do milesimo pareciam ESTORNADOS e a
    // linha deles saia do livro.
    const limites = [...sync.matchAll(/\.limit\((\d+)\)/g), ...rota.matchAll(/\.limit\((\d+)\)/g)].filter(m => Number(m[1]) >= 1000)
    const leLivro = sync.indexOf("todasAsLinhas(() => db.from('bank_transactions')")
    const leFonte = sync.indexOf("todasAsLinhas(() => db.from('invoice_payments')")
    const pag = [
      ['nenhum .limit(N >= 1000) na sincronizacao nem na rota', limites.length === 0],
      ['a sincronizacao le o livro e a fonte em paginas', leLivro >= 0 && leFonte >= 0],
      ['o livro antes da fonte (estorno nunca e o recebimento gravado no meio)', leLivro >= 0 && leFonte > leLivro],
      ['ids no .in() so em lotes', !/\.in\('id',[^)]*\.slice\(0,\s*1000\)\)/.test(sync + rota) && /emLotes\(/.test(sync) && /emLotes\(/.test(rota)],
      ['a rota le o transito, o extrato e as marcas em paginas', (rota.match(/todasAsLinhas\(\(\) => db\.from\('bank_transactions'\)/g) || []).length >= 4],
      ['o estorno so apaga a linha ainda nao depositada', /\.delete\(\)\s*\.in\('id', lote\)\.is\('deposit_tx_id', null\)/.test(sync)],
    ]
    const faltamP = pag.filter(([, v]) => !v).map(([n]) => n)
    faltamP.length === 0
      ? ok('A conciliacao de deposito le tudo, em paginas, e os ids em lotes')
      : falta('A conciliacao de deposito le tudo, em paginas, e os ids em lotes',
          `faltam: ${faltamP.join('; ')} -- acima de mil recebimentos a sincronizacao apagaria a linha dos mais recentes`)

    // O repasse do Stripe se procura pela DATA de chegada, nao entre os 50
    // mais recentes (na temporada, poucas semanas).
    const st = [
      ['o Stripe e consultado pela janela de chegada', /payouts\.list\(\{\s*arrival_date:\s*janela/.test(repasse)],
      ['e a rota usa essa consulta', /repassesParaODeposito\(/.test(rota) && !/repassesRecentes\(/.test(rota)],
    ]
    const faltamT = st.filter(([, v]) => !v).map(([n]) => n)
    faltamT.length === 0
      ? ok('O repasse do Stripe se procura pela data de chegada do deposito')
      : falta('O repasse do Stripe se procura pela data de chegada do deposito',
          `faltam: ${faltamT.join('; ')} -- entre os 50 mais recentes, o repasse de um deposito antigo some e a resposta "nenhum repasse" e falsa`)

    // O REPASSE MANUAL nao tem lista no Stripe ("Balance transaction history
    // can only be filtered on automatic transfers, not manual" -- a mensagem
    // crua que a tela mostrava). Ele se reconstroi pelo saldo que ficou
    // disponivel desde o repasse anterior, e so vale se FECHAR ao centavo; o
    // automatico tambem tem de fechar (em apuracao, a lista vem pela metade).
    const corpoDe = (src, nome) => {
      const i = src.indexOf(`export async function ${nome}(`)
      if (i < 0) return ''
      const j = src.indexOf('\nexport ', i + 10)
      return src.slice(i, j < 0 ? undefined : j)
    }
    const manual = corpoDe(repasse, 'detalharRepasseManual'), explica = corpoDe(repasse, 'explicarRepasse')
    const casar = (mod.match(/export function casarRepasse[\s\S]*?\n}/) || [''])[0]
    const mn = [
      ['as funcoes do repasse manual existem (ancora)', manual.length > 0 && explica.length > 0 && casar.length > 0],
      ['o manual NAO pede a lista por repasse', /balanceTransactions\.list\(\{\s*created:/.test(manual) && !/payout:/.test(manual)],
      ['o manual le a janela do disponivel desde o repasse anterior', /repasseAnterior\(/.test(manual) && /naJanelaDoDisponivel\(/.test(manual) && /bt\?\.available_on/.test(repasse)],
      ['o repasse anterior que falhou nao e fronteira', /\['failed', 'canceled'\]\.includes/.test(repasse)],
      ['o manual so vale se fechar ao centavo', /const fecha = fechaComORepasse\(detalhe, repasse\)/.test(manual) && /motivo: fecha \? null : 'nao_fecha'/.test(manual)],
      ['o instantaneo nao se reconstroi', /repasse\.metodo === 'instant'\) return \{[^}]*motivo: 'instantaneo'/.test(manual)],
      ['o teto de paginas nao vira lista', /if \(!completo\) return \{[^}]*motivo: 'incompleto'/.test(manual)],
      ['so o automatico pede a lista, e a recusa do Stripe cai no manual', /if \(repasse\.automatico\) \{[\s\S]{0,200}?ehRecusaDeRepasseManual\(e\)/.test(explica)],
      ['a lista do automatico tambem tem de fechar', /!detalhe\.completo \|\| !fechaComORepasse\(detalhe, repasse\)/.test(explica)],
      ['o casamento e POR COBRANCA', /casarRepasse\(detalhe\.cobrancas,/.test(explica) && /cobrancas\.filter\(c => !c\.some\(k => usadas\.has\(k\)\)\)/.test(casar)],
      ['o cursor e o ultimo da pagina', /cursor = String\(data\[data\.length - 1\]\.id\)/.test(repasse)],
      ['a rota pergunta por explicarRepasse e responde 422 explicado', /explicarRepasse\(/.test(rota) && /STATUS_SEM_EXPLICACAO\[r\.motivo\]/.test(rota) && !/detalharRepasse\(|balanceTransactions/.test(rota)],
      ['a tela tipa a resposta do Stripe e mostra a nota', /useState<RespostaDoStripe \| null>/.test(tela) && /doStripe\?\.nota/.test(tela)],
      ['o que o Stripe marcou vem no topo da lista', /ordemNaTela\(\s*d\.transito \|\| \[\],\s*dep\.sugestao,\s*doStripe\?\.selecionar\)/.test(tela) && /const repasse = lista\.filter\(t => doStripe\.has\(t\.id\)\)/.test(mod)],
      ['o que nao fecha so manda marcar o que veio INTEIRO', /vieram INTEIRAS neste repasse/.test(repasse) && !/que ele cobre; a diferen\S+ para o banco vira taxa/.test(repasse)],
    ]
    const faltamM = mn.filter(([, v]) => !v).map(([n]) => n)
    faltamM.length === 0
      ? ok('O repasse manual do Stripe se reconstroi pelo saldo disponivel, e so vale se fechar')
      : falta('O repasse manual do Stripe se reconstroi pelo saldo disponivel, e so vale se fechar',
          `faltam: ${faltamM.join('; ')} -- o Stripe recusa a lista do repasse manual; sem a reconstrucao conferida, a tela mostra o erro cru ou marca uma lista que nao fecha (a diferenca vira taxa)`)
  }
}


titulo('A CREDENCIAL DO BANCO NO CI')
// A primeira execucao do workflow falhou com erro de SOCKET LOCAL tendo o
// secret gravado: o psql aceita URI ou NOME DE BANCO no primeiro argumento,
// e texto sem `postgresql://` vira nome de banco. O erro fala de socket e o
// defeito e o formato do texto -- ninguem liga uma coisa a outra.
{
  // DENTRO de viaPsql, nao "em algum lugar do arquivo": a conferencia do
  // modo --credencial usa as mesmas palavras, e a invariante passava com a
  // trava REMOVIDA do caminho que de fato chama o psql. Terceira vez que
  // "aparece no arquivo" engana -- por isso aqui se recorta a funcao.
  const t = readFileSync(join(raiz, 'scripts/migrar.mjs'), 'utf8')
  const i = t.indexOf('function viaPsql')
  const corpo = i < 0 ? '' : t.slice(i, t.indexOf('\nasync function', i) + 1)
  const confere = /credencialDoPostgres\(/.test(corpo)
  const usaOerro = /cred\.erro/.test(corpo)
  const passaAoPsql = /spawnSync\('psql', \[cred\.url/.test(corpo)
  confere && usaOerro && passaAoPsql
    ? ok('O formato da cadeia e conferido antes do psql')
    : falta('O formato da cadeia e conferido antes do psql',
        'sem isso o defeito aparece como erro de socket tres passos adiante, falando de uma coisa que nao tem nada a ver')
}
checar('E o job do GitHub confere no passo da credencial',
  '.github/workflows/migrar.yml', /migrar\.mjs --credencial/,
  'o passo que diz "credencial" tem de ser o que falha quando a credencial esta errada')
checar('Senha com caractere especial tem saida sem codificacao',
  'scripts/migrar.mjs', /PGPASSWORD: cred\.senha/,
  'dentro da URI o psql corta no PRIMEIRO @ (conferido no PG 16): senha com @ vira erro de "host name". Por variavel de ambiente nao ha parser nenhum.')
checar('E o workflow passa o segundo secret',
  '.github/workflows/migrar.yml', /SUPABASE_DB_PASSWORD: \$\{\{ secrets\.SUPABASE_DB_PASSWORD \}\}/,
  'sem isso a saida existe no script e nao chega ao job')
{
  // A trava do texto de exemplo tem de vir ANTES do atalho da senha
  // separada: na primeira versao ela ficou depois, e no caminho
  // RECOMENDADO nao rodava -- foi assim que `postgres.SEUREF` chegou ao
  // servidor. Ordem, nao presenca.
  const t = readFileSync(join(raiz, 'scripts/credencial-postgres.mjs'), 'utf8')
  const iExemplo = t.indexOf('EXEMPLO.test(')
  const iAtalho = t.indexOf('if (senha) {')
  iExemplo > 0 && iAtalho > 0 && iExemplo < iAtalho
    ? ok('Texto de exemplo e recusado antes do atalho da senha separada')
    : falta('Texto de exemplo e recusado antes do atalho da senha separada',
        'depois do atalho, a trava nao roda justamente no caminho recomendado')
}
checar('E a API de gestao passa pela MESMA trava',
  'scripts/migrar.mjs', /async function viaApi[\s\S]{0,500}?exigirRefCerto\(ref\)/,
  'a primeira versao so cobria o psql: pela API um SUPABASE_PROJECT_REF de outro projeto passava direto. Meia trava e pior que nenhuma.')
checar('Migracao no projeto ERRADO e recusada',
  'scripts/migrar.mjs', /exigirProjetoCerto\(cred\.url\)[\s\S]{0,200}spawnSync\('psql'/,
  'a cadeia de OUTRO projeto Supabase cria as tabelas onde ninguem olha e deixa o certo sem elas -- e isso nao tem desfazer. A conferencia tem de vir ANTES do psql.')
recusar('A mensagem de erro nunca imprime a cadeia',
  'scripts/credencial-postgres.mjs', /\$\{limpo(?!\.length\})|\$\{original|\$\{cru\b|\$\{senha\b/,
  'isto vai para log de CI, e `usuario:senha@host` poe a senha nos primeiros caracteres -- o GitHub so mascara o secret INTEIRO, um trecho passa limpo. '
  + 'A primeira versao proibia `limpo.slice(` e acusou o corte do esquema, que nao imprime nada. O perigo e a INTERPOLACAO do valor num texto -- `${limpo.length}` e liberado de proposito: o TAMANHO ajuda a diagnosticar e nao revela nada.')


titulo('SAIR SEM DERRUBAR O NODE (Windows)')
// `process.exit` com a conexao HTTP da API ainda aberta aborta o Node no
// Windows DEPOIS de imprimir a mensagem:
//   Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), src\\win\\async.c
// O diagnostico aparece e o usuario leva um crash em cima. Onde ja houve
// rede, o certo e marcar exitCode e deixar o Node fechar o que abriu.
recusar('O fim do script nao chama process.exit',
  'scripts/migrar.mjs', /main\(\)\.catch\([\s\S]{0,160}?process\.exit\(/,
  'com a conexao aberta isso vira Assertion failed no Windows -- use process.exitCode')

titulo('CAMINHO DE ARQUIVO A PARTIR DO MODULO (Windows)')
// `new URL(..., import.meta.url).pathname` devolve `/C:/Users/...` no
// Windows -- com a barra na frente -- e o `join` monta `C:\C:\Users\...`.
// Aconteceu de verdade na maquina do socio:
//   ENOENT: no such file or directory, scandir 'C:\C:\Users\...\sql'
// Nunca apareceu aqui porque estes scripts so tinham rodado em Linux.
{
  // Procura a EXPRESSAO no codigo, nao a palavra no arquivo. A primeira
  // versao dispensava o arquivo que mencionasse `fileURLToPath` em qualquer
  // lugar -- e o proprio comentario que explica o defeito menciona. Passou
  // com o defeito de volta. Terceira vez que "aparece no arquivo" engana.
  let ruins = []
  for (const arq of [...arquivos(join(raiz, 'scripts'), ['.mjs', '.ts']),
                     ...arquivos(join(raiz, 'testes'), ['.mjs', '.mts'])]) {
    const codigo = readFileSync(arq, 'utf8')
      .split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
    if (/import\.meta\.url\s*\)?\s*\.pathname/.test(codigo)) ruins.push(rel(arq))
  }
  ruins.length
    ? falta('Caminho de arquivo sai de fileURLToPath, nunca de .pathname',
        `usa .pathname: ${ruins.join(', ')} -- no Windows isso vira C:\\C:\\...`)
    : ok('Caminho de arquivo sai de fileURLToPath, nunca de .pathname')
}


titulo('OS ARQUIVOS DE COLAR ESTAO EM DIA E NA ORDEM')
// Os arquivos de `colar-no-sql-editor/` gerados por juntar-para-colar.mjs sao
// COPIAS das migracoes, para quem nao tem psql nem token. Duas conferencias,
// para CADA um deles (antes so o do caixa era conferido, com a lista de
// fontes escrita aqui a mao -- o segundo pacote nasceu sem conferencia
// nenhuma, embora o commit dele dissesse o contrario):
//
//  1. EM DIA. Copia que envelhece em silencio e pior que copia nenhuma:
//     alguem cola a versao antiga achando que aplicou a nova. O pacote e
//     regerado em memoria, a partir da linha `-- Origem:` dele, e comparado.
//  2. NA ORDEM. A ordem do pacote tem de respeitar DEPENDE_DE. Funcao antes
//     da tabela quebra no SQL Editor, e quem cola nao tem como saber que a
//     culpa e da ordem do arquivo, nao do SQL.
//
// Ancora perdida e FALHA: pacote gerado sem `-- Origem:`, ou nenhum pacote
// gerado encontrado, quer dizer que nao se esta conferindo nada.
{
  const { montar } = await import(pathToFileURL(join(raiz, 'scripts/juntar-para-colar.mjs')).href)
  const { DEPENDE_DE } = await import(pathToFileURL(join(raiz, 'scripts/ordem-das-migracoes.mjs')).href)
  const pasta = 'colar-no-sql-editor'
  const MARCA = 'GERADO por scripts/juntar-para-colar.mjs'
  const gerados = existsSync(join(raiz, pasta))
    ? readdirSync(join(raiz, pasta)).filter(f => f.endsWith('.sql'))
        .map(f => `${pasta}/${f}`)
        .filter(f => readFileSync(join(raiz, f), 'utf8').includes(MARCA))
    : []
  if (gerados.length === 0) {
    falta('Os arquivos de colar estao em dia e na ordem',
      `nenhum arquivo em ${pasta}/ traz "${MARCA}" -- a conferencia perdeu a ancora`)
  }
  for (const saida of gerados) {
    const texto = readFileSync(join(raiz, saida), 'utf8')
    const m = texto.match(/^-- Origem: (.+)$/m)
    if (!m) {
      falta(`${saida}: em dia e na ordem`, 'sem a linha "-- Origem:" -- nao da para saber de quais migracoes ele e copia')
      continue
    }
    const fontes = m[1].split(',').map(x => x.trim()).filter(Boolean)
    const sumidas = fontes.filter(f => !existsSync(join(raiz, f)))
    if (sumidas.length) {
      falta(`${saida}: em dia e na ordem`, `copia de arquivo que nao existe mais: ${sumidas.join(', ')}`)
      continue
    }
    const esperado = montar(fontes, (a) => readFileSync(join(raiz, a), 'utf8'))
    texto === esperado
      ? ok(`${saida}: em dia com as ${fontes.length} migracoes`)
      : falta(`${saida}: em dia com as migracoes`,
          `regere: node scripts/juntar-para-colar.mjs ${saida} ${fontes.join(' ')}`)
    const fora = []
    for (const [arq, deps] of Object.entries(DEPENDE_DE)) {
      const i = fontes.indexOf(arq)
      if (i < 0) continue
      for (const d of deps) {
        const j = fontes.indexOf(d)
        if (j > i) fora.push(`${d} vem depois de ${arq}`)
      }
    }
    fora.length
      ? falta(`${saida}: na ordem de DEPENDE_DE`, fora.join('; '))
      : ok(`${saida}: na ordem de DEPENDE_DE`)
  }
}


titulo('CONTAS A PAGAR (caixa diario, NAO contabilidade)')
// O livro da firma e por regime de caixa e a despesa vem do extrato. Se a
// conta a pagar virasse lancamento, a MESMA despesa entraria duas vezes --
// uma na emissao e outra no pagamento -- e o P&L sairia dobrado onde
// houvesse boleto. Pagar aqui so FECHA a conta e a amarra ao debito que ja
// existe no banco.
recusar('Conta a pagar nao vira lancamento contabil',
  'app/api/caixa/contas/route.ts', /from\('bank_transactions'\)[\s\S]{0,120}\.(insert|upsert)\(/,
  'a despesa ja vem do extrato: lancar aqui a contaria DUAS vezes no ano')
checar('Pagar exige o debito do extrato',
  'app/api/caixa/contas/route.ts', /acao === 'pagar'[\s\S]{0,400}?Escolha o débito do extrato/,
  'conta marcada como paga sem debito nenhum deixa a projecao de caixa mentindo')
checar('Um debito do banco paga UMA conta',
  'sql/contas-a-pagar-v1.sql', /create unique index if not exists firm_bills_um_pagamento[\s\S]{0,120}paid_tx_id is not null/,
  'sem o indice, dois cliques fazem a firma "pagar" o dobro no papel')
{
  // Sem os comentarios e por RAMO. Tres destas invariantes passaram com o
  // defeito reintroduzido: uma porque `23505` estava no comentario que
  // EXPLICA o defeito, outra porque `.eq('status','aberta')` tambem existe
  // no ramo de cancelar, e a terceira porque trocar `camposDaConta(body)`
  // por `body` nao casa com nenhum padrao de `...body`.
  const t = readFileSync(join(raiz, 'app/api/caixa/contas/route.ts'), 'utf8')
  const codigo = t.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
  const iPagar = codigo.indexOf("b.acao === 'pagar'")
  const ramoPagar = iPagar < 0 ? '' : codigo.slice(iPagar, codigo.indexOf("b.acao === 'cancelar'", iPagar))

  // Variavel antes do teste, sempre: linha iniciada por `/` depois de `)`
  // o JavaScript le como DIVISAO, e o arquivo nem compila.
  const explicaOIndice = /\(error as any\)\.code === '23505'/.test(codigo)
  const travaNoPagar   = /\.eq\('status', 'aberta'\)/.test(ramoPagar)
  const filtraNoPost   = /camposDaConta\(body\)/.test(codigo)
  const filtraNoEditar = /camposDaConta\(b\)/.test(codigo)

  explicaOIndice
    ? ok('E a rota explica quando esbarra nele')
    : falta('E a rota explica quando esbarra nele',
        'o erro cru do Postgres nao diz que o debito ja fechou outra conta')

  travaNoPagar
    ? ok('Pagar duas vezes em paralelo nao passa')
    : falta('Pagar duas vezes em paralelo nao passa',
        'o status no WHERE do UPDATE de PAGAR e o que faz duas abas abertas nao pagarem a mesma conta duas vezes')

  filtraNoPost && filtraNoEditar
    ? ok('O corpo do pedido nao grava status nem pagamento')
    : falta('O corpo do pedido nao grava status nem pagamento',
        'status ou paid_tx_id vindos de fora dariam conta "paga" sem debito no extrato -- o corpo passa por camposDaConta no POST e no editar')
}
checar('Cancelar preserva e pede motivo',
  'app/api/caixa/contas/route.ts', /cancel_reason: motivo/,
  'principio 2: nada se apaga sem rastro')
checar('A conta a pagar e so do socio',
  'app/api/caixa/contas/route.ts', /getStaffLevel\([\s\S]{0,40}?\)\s*!==\s*'owner'/,
  'e o dinheiro da firma')


titulo('TODA ORIGEM QUE O CODIGO GRAVA CABE NO CHECK')
// `bank_transactions.source` tem CHECK com lista fechada, e o CHECK nasceu
// no PAINEL -- nao estava em arquivo nenhum. O caixa da firma trouxe
// `recebimento`, `deposito` e `taxa`, e a sincronizacao morreu em producao
// com "violates check constraint bank_transactions_source_check". Agora a
// lista mora em sql/caixa-origens-v1.sql e isto confere que o codigo e ela
// nao divergem.
{
  // So o ARRAY do CHECK, nao o arquivo: o bloco de conferencia e os
  // comentarios tambem citam 'recebimento', e a invariante passava com o
  // valor REMOVIDO da lista. Quarta vez nesta sessao que "aparece no
  // arquivo" engana.
  const arqOrigens = join(raiz, 'sql/caixa-origens-v1.sql')
  const texto = existsSync(arqOrigens) ? readFileSync(arqOrigens, 'utf8') : ''
  // A ancora e o `unnest(array[...])` da UNIAO -- a lista que o codigo grava.
  // Se ela sumir, isto precisa GRITAR, nao virar lista vazia: sem ancora a
  // conferencia nao confere nada, e esse e justamente o modo de falhar que
  // ja passou despercebido aqui.
  const iArray = texto.indexOf('unnest(array[')
  const lista = iArray < 0 ? null : texto.slice(iArray, texto.indexOf(']', iArray))
  const usados = new Set()
  for (const arq of [...arquivos(join(raiz, 'lib'), ['.ts']),
                     ...arquivos(join(raiz, 'app'), ['.ts'])]) {
    const t = readFileSync(arq, 'utf8')
    if (!/from\(['"]bank_transactions['"]\)/.test(t)) continue
    for (const m of t.matchAll(/source:\s*'([a-z_]+)'/g)) usados.add(m[1])
  }
  // As que a FUNCAO do banco grava tambem contam -- elas nao aparecem em .ts
  for (const o of ['deposito', 'taxa']) usados.add(o)

  const fora = lista === null ? [] : Array.from(usados).filter(o => !new RegExp(`'${o}'`).test(lista))
  if (lista === null)
    falta('Toda origem que o codigo grava cabe no CHECK de source',
      'nao achei o `unnest(array[` em sql/caixa-origens-v1.sql -- a conferencia perdeu a ancora e nao esta conferindo nada')
  else if (fora.length)
    falta('Toda origem que o codigo grava cabe no CHECK de source',
      `fora de sql/caixa-origens-v1.sql: ${fora.join(', ')} -- o insert vai falhar com "violates check constraint"`)
  else
    ok(`Toda origem que o codigo grava cabe no CHECK de source (${usados.size})`)
}


titulo('ARQUIVOS .bak VERSIONADOS (nao deviam ir para o Git)')
let baks = []
try { baks = execSync('git ls-files', { cwd: raiz, encoding: 'utf8' }).split('\n').filter(f => f.endsWith('.bak')) } catch {}
baks.length ? baks.forEach(b => ver(b)) : ok('nenhum')

titulo('O FLUXO DE CAIXA NAO SOMA A CONTA DE PASSAGEM')
// O livro da firma guarda, na MESMA tabela, o extrato e a conta de passagem
// ("Recebimentos a depositar"). A passagem existe para a receita fechar pelo
// BRUTO (e a bruta que vai no 1099-K), mas nao e dinheiro no banco: o cheque
// recebido e ainda nao depositado ja esta la. Somar as duas conta o mesmo
// deposito DUAS VEZES e antecipa dinheiro que nao chegou.
//
// Quem grava origem de passagem sao duas pecas: lib/caixa-recebimentos.ts
// ('recebimento') e a funcao conciliar_deposito ('deposito' e 'taxa'). Se
// uma quarta aparecer e nao entrar em ORIGENS_DE_PASSAGEM, o fluxo passa a
// contar errado em silencio -- nada quebra, o numero so fica maior.
{
  const arqFluxo = join(raiz, 'lib/fluxo-de-caixa.ts')
  if (!existsSync(arqFluxo)) {
    falta('O fluxo de caixa nao soma a conta de passagem', 'lib/fluxo-de-caixa.ts nao existe')
  } else {
    const t = readFileSync(arqFluxo, 'utf8')
    // So o ARRAY, nunca o arquivo: o cabecalho deste modulo cita as tres
    // origens para EXPLICAR a regra, e procurar no arquivo inteiro faria a
    // invariante passar com a origem removida da lista.
    const i = t.indexOf('export const ORIGENS_DE_PASSAGEM')
    const lista = i < 0 ? null : t.slice(i, t.indexOf(']', i))

    // Quem de fato escreve passagem, lido das pecas que escrevem.
    const daPassagem = new Set()
    const recs = join(raiz, 'lib/caixa-recebimentos.ts')
    if (existsSync(recs))
      for (const m of readFileSync(recs, 'utf8').matchAll(/source:\s*'([a-z_]+)'/g)) daPassagem.add(m[1])
    const func = join(raiz, 'sql/caixa-conciliacao-funcao-v1.sql')
    if (existsSync(func)) {
      const sql = readFileSync(func, 'utf8')
      const del = /source\s+in\s*\(([^)]*)\)/i.exec(sql)
      if (del) for (const m of del[1].matchAll(/'([a-z_]+)'/g)) daPassagem.add(m[1])
    }

    // O fluxo tem de FILTRAR, nao so declarar a lista.
    const filtra = /const lista = \(txs \|\| \[\]\)\.filter\(ehDoExtrato\)/.test(t)
    const fora = lista === null ? [] : Array.from(daPassagem).filter(o => !new RegExp(`'${o}'`).test(lista))

    if (lista === null)
      falta('O fluxo de caixa nao soma a conta de passagem',
        'nao achei ORIGENS_DE_PASSAGEM em lib/fluxo-de-caixa.ts -- a conferencia perdeu a ancora')
    else if (!filtra)
      falta('O fluxo de caixa nao soma a conta de passagem',
        'movimentoDeBanco nao filtra por ehDoExtrato -- o deposito entra duas vezes no realizado')
    else if (fora.length)
      falta('O fluxo de caixa nao soma a conta de passagem',
        `fora de ORIGENS_DE_PASSAGEM: ${fora.join(', ')} -- o fluxo vai contar essas linhas como dinheiro no banco`)
    else
      ok(`O fluxo de caixa nao soma a conta de passagem (${daPassagem.size} origens de passagem)`)
  }
}


titulo('O CAIXA DA FIRMA E SO DO SOCIO')
// A linha da firma guarda a folha de pagamento e o resultado da casa.
// `verEmpresas` nao serve de trava aqui: o gerente a tem POR NIVEL. Entao
// toda rota de /api/caixa/ confere o nivel e recusa quem nao for owner --
// uma rota nova que esqueca isso abre tudo para o gerente sem avisar.
{
  const semSocio = []
  const dirCaixa = join(raiz, 'app/api/caixa')
  for (const p of (existsSync(dirCaixa) ? arquivos(dirCaixa, ['route.ts']) : [])) {
    const t = readFileSync(p, 'utf8').split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
    if (!/getStaffLevel/.test(t) || !/'owner'/.test(t)) semSocio.push(rel(p))
  }
  semSocio.length
    ? falta('O caixa da firma e so do socio', `sem conferir o nivel: ${semSocio.join(', ')}`)
    : ok('O caixa da firma e so do socio (todas as rotas de /api/caixa/)')
}


titulo('O WORKFLOW DA MIGRACAO LEVA AS DUAS CREDENCIAIS EM TODO PASSO')
// scripts/migrar.mjs aceita dois caminhos: psql (SUPABASE_DB_URL) e a API de
// gestao (SUPABASE_ACCESS_TOKEN + SUPABASE_PROJECT_REF). `escolherExecutor`
// decide pelo que ESTA NO AMBIENTE -- entao um passo que esqueca uma das
// variaveis nao quebra: ele muda de caminho, ou fica sem credencial nenhuma,
// no meio do job. "--pendentes" diria uma coisa e "aplicar" outra.
// Falha silenciosa num job que aplica migracao em banco de producao.
{
  const arq = join(raiz, '.github/workflows/migrar.yml')
  const PRECISA = ['SUPABASE_DB_URL', 'SUPABASE_DB_PASSWORD',
                   'SUPABASE_ACCESS_TOKEN', 'SUPABASE_PROJECT_REF']
  if (!existsSync(arq)) {
    falta('O workflow da migracao leva as duas credenciais', '.github/workflows/migrar.yml nao existe')
  } else {
    // Corta por passo (`      - name:` / `      - uses:`) e olha so os que
    // rodam o migrar.mjs. Ancora perdida (nenhum passo encontrado) e FALHA,
    // nunca "tudo certo": sem passo nenhum isto nao estaria conferindo nada.
    // Tira os COMENTARIOS antes de casar: o cabecalho deste workflow explica
    // o migrar.mjs, e as explicacoes caem dentro do passo seguinte. A
    // primeira versao desta invariante acusou dois "passos" que eram so
    // comentario -- a mesma armadilha de sempre: a palavra esta no arquivo,
    // nao no codigo.
    const semComentario = readFileSync(arq, 'utf8')
      .split('\n').filter(l => !/^\s*#/.test(l)).join('\n')
    // O primeiro pedaco e tudo o que vem ANTES do primeiro passo (name do
    // workflow, on:, concurrency:) -- nao e passo, entao sai com slice(1).
    const passos = semComentario.split(/\n {6}- (?=name:|uses:)/).slice(1)
    const comScript = passos.filter(b => b.includes('node scripts/migrar.mjs'))
    const incompletos = comScript
      .map(b => {
        const nome = (/name:\s*(.+)/.exec(b) || [, '?'])[1].trim()
        const faltando = PRECISA.filter(v => !new RegExp(`${v}:\\s*\\$\\{\\{`).test(b))
        return faltando.length ? `${nome} (sem ${faltando.join(', ')})` : null
      })
      .filter(Boolean)

    if (comScript.length === 0)
      falta('O workflow da migracao leva as duas credenciais',
        'nenhum passo com migrar.mjs encontrado -- a conferencia perdeu a ancora e nao esta conferindo nada')
    else if (incompletos.length)
      falta('O workflow da migracao leva as duas credenciais',
        `${incompletos.join(' · ')} -- o passo muda de caminho no meio do job, sem erro`)
    else
      ok(`O workflow da migracao leva as duas credenciais em todo passo (${comScript.length})`)
  }
}


titulo('A ORDEM DAS MIGRACOES APONTA PARA ARQUIVO QUE EXISTE')
// `migrar.mjs` aplicava as pendentes em ordem ALFABETICA, e ela esta
// invertida em dois casos reais: a funcao do codigo de autorizacao vinha
// antes da tabela ('f' < 'v'), e recebimento-seguro-v1 antes de
// status-da-fatura-v2 ('r' < 's'), que o proprio arquivo diz vir primeiro.
// Agora a ordem e DECLARADA em scripts/ordem-das-migracoes.mjs.
//
// Declaracao que aponta para arquivo inexistente e PIOR que nenhuma: some
// em silencio quando alguem renomeia um .sql, e a ordem volta a ser a
// alfabetica sem ninguem notar.
{
  const { DEPENDE_DE } = await import(`file://${join(raiz, 'scripts/ordem-das-migracoes.mjs')}`)
  const pares = Object.entries(DEPENDE_DE)
  const sumidos = []
  for (const [arq, deps] of pares) {
    if (!existsSync(join(raiz, arq))) sumidos.push(arq)
    for (const d of deps) if (!existsSync(join(raiz, d))) sumidos.push(`${d} (exigida por ${arq})`)
  }
  // Zero declaracoes tambem e falha: o mapa vazio nao ordena nada, e as duas
  // inversoes reais voltariam a passar.
  if (pares.length === 0)
    falta('A ordem das migracoes aponta para arquivo que existe',
      'DEPENDE_DE esta vazio -- a ordem voltou a ser a alfabetica, que esta invertida em dois casos reais')
  else if (sumidos.length)
    falta('A ordem das migracoes aponta para arquivo que existe',
      `nao existem: ${sumidos.join(', ')} -- a dependencia some em silencio e a ordem volta a alfabetica`)
  else
    ok(`A ordem das migracoes aponta para arquivo que existe (${pares.length} declaracoes)`)

  // A ordenacao recebe o conjunto do que esta APLICADO, e o livro e um Map.
  // A funcao aceitava "Set ou objeto" e o migrar.mjs passava o Map cru:
  // `aplicados[x]` dava sempre undefined e TODA dependencia de migracao ja
  // aplicada parecia faltar -- o --pendentes do GitHub recusou a
  // equipe-unica-v1 (exit 3) com a dependencia dela listada como ok. Os
  // testes passavam com Set: o defeito estava na LIGACAO entre os modulos.
  const semComent = s => s.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
  const mig = semComent(readFileSync(join(raiz, 'scripts/migrar.mjs'), 'utf8'))
  const ord = semComent(readFileSync(join(raiz, 'scripts/ordem-das-migracoes.mjs'), 'utf8'))
  const chamadas = mig.match(/ordenarPorDependencia\([^\n]*/g) || []
  const problemas = []
  if (!chamadas.length) problemas.push('migrar.mjs nao chama ordenarPorDependencia -- ancora perdida e FALHA')
  for (const c of chamadas)
    if (!/ordenarPorDependencia\(paraAplicar, aplicadasParaDependencia\(livro, noDisco\)\)/.test(c))
      problemas.push(`chamada sem o conjunto do que esta ok: ${c.trim().slice(0, 90)}`)
  if (!/if \(!\(aplicados instanceof Set\)\) \{\s*throw new TypeError/.test(ord))
    problemas.push('ordenarPorDependencia voltou a aceitar o livro cru em silencio')
  problemas.length
    ? falta('A ordem das migracoes recebe o que esta aplicado, nao o livro cru', problemas.join(' · '))
    : ok('A ordem das migracoes recebe o que esta aplicado (Set de ok), nao o livro cru')
}


titulo('A LISTA DE PENDENTES SAI NUA (--so-nomes)')
// O workflow faz PENDENTES=$(node scripts/migrar.mjs --pendentes --so-nomes)
// e passa CADA LINHA adiante como nome de arquivo. Qualquer coisa que o
// script escreva no STDOUT ali vira uma "migracao" inexistente.
//
// Era o caso de `Conexao: psql`, que ia por console.log. Nunca tinha
// aparecido porque o aplicar automatico nunca chegou a rodar ate o fim --
// o defeito esperava a primeira vez que alguem apertasse o botao.
{
  const arq = join(raiz, 'scripts/migrar.mjs')
  const t = existsSync(arq)
    ? readFileSync(arq, 'utf8').split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n')
    : ''
  // A linha da conexao e o caso conhecido; ela tem de ir para o stderr.
  const porStdout = /console\.log\(`Conexão: /.test(t)
  const porStderr = /console\.error\(`Conexão: /.test(t)
  if (!t)
    falta('A lista de pendentes sai nua', 'scripts/migrar.mjs nao existe')
  else if (porStdout)
    falta('A lista de pendentes sai nua',
      '`Conexão:` vai por console.log -- entra na lista que o workflow passa como nome de arquivo')
  else if (!porStderr)
    falta('A lista de pendentes sai nua',
      'nao achei a linha `Conexão:` -- a conferencia perdeu a ancora e nao esta conferindo nada')
  else
    ok('A lista de pendentes sai nua (--so-nomes nao leva diagnostico)')
}


titulo('NENHUM ARQUIVO EM sql/ E PACOTE DE OUTRAS MIGRACOES')
// `sql/pendentes-parte-2.sql` embalava SEIS migracoes num arquivo so, para
// colar de uma vez no SQL Editor. Dentro de sql/ isso faz duas coisas
// ruins: vira mais uma PENDENTE no livro, e o `aplicar` automatico roda o
// pacote E as seis individuais. E uma COPIA, e copia que envelhece em
// silencio e pior que copia nenhuma -- a mesma razao pela qual
// colar-no-sql-editor/ fica fora de sql/. Movido para la.
//
// O sinal e CONTEUDO EMBUTIDO, nao mencao: conta quantas outras migracoes
// tem a PRIMEIRA LINHA delas (`-- sql/x.sql`) dentro deste arquivo. Contar
// mencoes (`/sql\/[\w-]+\.sql/`) deu falso positivo na primeira versao --
// rls-tabelas-expostas-v1 cita tres irmas em comentario e e legitima. Pelo
// cabecalho embutido: o pacote marca 7, a maior migracao legitima marca 1.
{
  const dir = join(raiz, 'sql')
  const nomes = existsSync(dir)
    ? readdirSync(dir).filter(f => f.endsWith('.sql')).sort()
    : []
  const cabecalho = (f) => readFileSync(join(dir, f), 'utf8').split('\n')[0].trim()
  const cabecalhos = nomes
    .map(f => [f, cabecalho(f)])
    .filter(([, c]) => c.startsWith('-- sql/'))

  const pacotes = []
  for (const f of nomes) {
    const t = readFileSync(join(dir, f), 'utf8')
    const embute = cabecalhos.filter(([o, c]) => o !== f && t.includes(c)).length
    if (embute >= 3) pacotes.push(`sql/${f} (embute ${embute})`)
  }
  // Sem cabecalho padronizado nao da para conferir nada -- isso precisa
  // gritar, nao virar "tudo certo".
  if (cabecalhos.length < 3)
    falta('Nenhum arquivo em sql/ e pacote de outras migracoes',
      'quase nenhum .sql comeca com `-- sql/<nome>.sql` -- a conferencia perdeu a ancora')
  else if (pacotes.length)
    falta('Nenhum arquivo em sql/ e pacote de outras migracoes',
      `${pacotes.join(', ')} -- vira PENDENTE no livro e o aplicar roda o pacote E as individuais; mova para colar-no-sql-editor/`)
  else
    ok(`Nenhum arquivo em sql/ e pacote de outras migracoes (${cabecalhos.length} conferidos)`)
}

titulo('LISTA FLUTUANTE NAO SE POSICIONA NA MAO')
// O autocomplete do payee punha a lista SEMPRE abaixo do campo
// (`top: r.bottom + 4`), com position:fixed e maxHeight fixo. Na ULTIMA
// LINHA da tabela ela nascia fora da janela -- e `fixed` nao rola, entao
// nao havia como alcanca-la. Quem lanca o cheque via a sugestao pela
// metade. A conta passou para lib/lista-flutuante.ts, pura e com teste.
//
// Quem voltar a calcular na mao repete o defeito, e ele so aparece na
// ultima linha -- ninguem olha a ultima linha ao conferir uma mudanca.
{
  const suspeitos = []
  let olhados = 0
  for (const p of [...arquivos(join(raiz, 'components'), ['.tsx']),
                   ...arquivos(join(raiz, 'app'), ['.tsx'])]) {
    const t = readFileSync(p, 'utf8').split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
    if (!/getBoundingClientRect/.test(t)) continue
    olhados++
    if (/posicionarLista/.test(t)) continue
    // `r.bottom + N` / `rect.top - N` sao a conta na mao.
    if (/\b\w+\.(bottom|top)\s*[-+]\s*\d/.test(t)) suspeitos.push(rel(p))
  }
  suspeitos.length
    ? falta('Lista flutuante nao se posiciona na mao',
        `${suspeitos.join(', ')} -- use posicionarLista de lib/lista-flutuante.ts; na ultima linha a lista sai da janela e fixed nao rola`)
    : ok(`Lista flutuante nao se posiciona na mao (${olhados} arquivo(s) com getBoundingClientRect)`)
}


titulo('A EQUIPE NUM LUGAR SO: O NIVEL MORA EM team_members')
// Decisao do socio: "juntar tudo como team member". Eram tres cadastros da
// mesma gente -- team_members (o CRM), auth.users (o login) e staff_roles (o
// nivel) -- com tres telas, e eles discordavam. E havia um defeito mudo entre
// eles: editar o telefone em Team Members comparava o papel com
// user_metadata.role, que a migracao do papel esvaziou, achava que o papel
// tinha mudado e REESCREVIA o nivel pelo papel. Gerente com papel de socio
// virava socio; quem foi promovido em Minha Conta voltava a assistente.
{
  const semComent = t => t.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
  const ler = a => existsSync(join(raiz, a)) ? semComent(readFileSync(join(raiz, a), 'utf8')) : ''
  // O corpo de uma funcao, da assinatura ate a proxima funcao de topo.
  // Ancora perdida devolve '' -- e vazio e FALHA abaixo, nunca "nada achado".
  const corpoDe = (txt, assinatura) => {
    const i = txt.indexOf(assinatura)
    if (i < 0) return ''
    const resto = txt.slice(i + assinatura.length)
    const j = resto.search(/\n(export )?(async )?function /)
    return j < 0 ? resto : resto.slice(0, j)
  }
  const fontes = [...arquivos(join(raiz, 'app'), ['.ts', '.tsx']),
                  ...arquivos(join(raiz, 'lib'), ['.ts']),
                  ...arquivos(join(raiz, 'components'), ['.ts', '.tsx'])]

  // 1. staff_roles esta CONGELADA (sql/equipe-unica-v1.sql). So staff-perms
  //    le, e so quando a coluna nova ainda nao existe; ninguem grava.
  const leemAntiga = [], gravamAntiga = [], gravamNivel = [], listam = []
  const PODEM_GRAVAR_NIVEL = ['app/api/firm/users/[id]/route.ts', 'lib/equipe-servidor.ts']
  for (const arq of fontes) {
    const cod = semComent(readFileSync(arq, 'utf8'))
    const nome = rel(arq)
    if (/from\(\s*['"]staff_roles['"]\s*\)/.test(cod) && nome !== 'lib/staff-perms.ts') leemAntiga.push(nome)
    if (/from\(\s*['"]staff_roles['"]\s*\)[\s\S]{0,80}?\.(insert|update|upsert|delete)\(/.test(cod)) gravamAntiga.push(nome)
    // 2. Quem grava o NIVEL: a acao de nivel e o aceite do convite, e so.
    if (!PODEM_GRAVAR_NIVEL.includes(nome)
        && /from\(\s*['"]team_members['"]\s*\)[\s\S]{0,60}?\.(insert|update|upsert)\(/.test(cod)
        && /\blevel\s*:/.test(cod)) gravamNivel.push(nome)
    // 3. listUsers so com pagina, num lugar so (todosOsLogins).
    if (/\.listUsers\(/.test(cod) && nome !== 'lib/equipe-servidor.ts') listam.push(nome)
  }
  leemAntiga.length
    ? falta('Ninguem le o nivel em staff_roles', `o nivel mora em team_members (getStaffLevel): ${leemAntiga.join(', ')}`)
    : ok('Ninguem le o nivel em staff_roles')
  gravamAntiga.length
    ? falta('Ninguem grava em staff_roles', `ela esta congelada -- a mudanca se perderia: ${gravamAntiga.join(', ')}`)
    : ok('Ninguem grava em staff_roles')
  gravamNivel.length
    ? falta('O nivel so se grava pela acao de nivel e pelo aceite', `com senha, motivo e trilha: ${gravamNivel.join(', ')}`)
    : ok('O nivel so se grava pela acao de nivel e pelo aceite')
  listam.length
    ? falta('Lista de logins so pagina por pagina', `listUsers() sem pagina devolve 50; use todosOsLogins: ${listam.join(', ')}`)
    : ok('Lista de logins so pagina por pagina')
  checar('A lista de logins para na pagina VAZIA, nao na curta', 'lib/equipe-servidor.ts',
         /if \(!users\.length\) return/,
         'se o servidor limitar a pagina abaixo do pedido, "veio menos" pararia cedo e cortaria a equipe sem aviso')

  // 4. A leitura antiga so quando a coluna falta; erro nao cai na reserva.
  const perms = ler('lib/staff-perms.ts')
  const gsl = corpoDe(perms, 'export async function getStaffLevel')
  const vmp = corpoDe(perms, 'export async function validateManagerPin')
  if (!gsl || !vmp) falta('Ancoras de lib/staff-perms.ts', 'getStaffLevel ou validateManagerPin nao encontrados -- a conferencia nao conferiria nada')
  else {
    if (/colunaAusente\(error\) \? await nivelNaTabelaAntiga/.test(gsl)) ok('getStaffLevel so le staff_roles quando a coluna nova falta')
    else falta('getStaffLevel so le staff_roles quando a coluna nova falta', 'a tabela antiga esta congelada e mente depois da migracao')
    const iErro = gsl.indexOf("if (nivel === 'erro') return 'junior'")
    const iReserva = gsl.indexOf('getUserById')
    if (iErro >= 0 && iReserva > iErro) ok('Consulta do nivel que falha NAO cai na reserva do papel')
    else falta('Consulta do nivel que falha NAO cai na reserva do papel', 'um gerente com papel firm viraria socio num tropeco de rede')
    if (/data && data\.active === false\) nivel = 'junior'/.test(gsl)) ok('Quem saiu da equipe vale assistente, sem cair na reserva')
    else falta('Quem saiu da equipe vale assistente, sem cair na reserva', 'a sessao aberta do desligado manteria o poder')
    if (/\.eq\('active', true\)/.test(vmp)) ok('PIN de quem saiu nao aprova')
    else falta('PIN de quem saiu nao aprova', 'o PIN do gerente desligado liberava desconto e troca de acesso no balcao')
  }

  // 5. Mudar o nivel: a regra unica, a senha do socio, a trilha ANTES.
  const rota = ler('app/api/firm/users/[id]/route.ts')
  const mudar = corpoDe(rota, 'async function mudarNivel')
  const editar = corpoDe(rota, 'async function editar')
  if (!mudar || !editar) falta('Ancoras de /api/firm/users/[id]', 'mudarNivel ou editar nao encontrados -- a conferencia nao conferiria nada')
  else {
    if (/decidirMudancaDeNivel\(/.test(mudar) && /signInWithPassword\(/.test(mudar)) ok('Mudar o nivel passa pela regra unica e pela senha do socio')
    else falta('Mudar o nivel passa pela regra unica e pela senha do socio', 'o nivel e a raiz da matriz inteira (principio 3)')
    const iTrilha = mudar.search(/gravarNaTrilha\(\{[\s\S]{0,200}?acao:\s*'nivel'/)
    const iGrava = mudar.search(/from\('team_members'\)\.update\(/)
    if (iTrilha >= 0 && iGrava > iTrilha && /if \(errTrilha\) \{[\s\S]{0,40}?return/.test(mudar)) ok('A trilha do nivel vem ANTES, e falhar recusa a mudanca')
    else falta('A trilha do nivel vem ANTES, e falhar recusa a mudanca', 'poder que muda sem rastro e pior que mudanca nao feita (principio 2)')
    if (/\blevel\b|nivelDoPapel|papelDoNivel|app_metadata/.test(editar)) falta('Editar nome e telefone NAO toca no nivel', 'foi assim que uma edicao de telefone promoveu gerente a socio')
    else ok('Editar nome e telefone NAO toca no nivel')
    if (/papelDoNivel\(/.test(mudar)) ok('O papel da porta acompanha o nivel')
    else falta('O papel da porta acompanha o nivel', 'o papel e a reserva do nivel; os dois discordando e o defeito')
  }
  recusar('O CRM nao escolhe nivel nem funcao pelo corpo', 'app/api/team/route.ts',
          /\bb\.(level|role)\b/,
          'a coluna role era um rotulo que qualquer assistente trocava, e a tela mostrava Socio')

  // 6. Uma definicao de nivel so: o Atendimento pergunta a getStaffLevel.
  const wa = ler('lib/wa-auth.ts')
  if (!/staff_roles/.test(wa) && /getStaffLevel\(/.test(wa)) ok('O Atendimento usa o mesmo nivel do resto do sistema')
  else falta('O Atendimento usa o mesmo nivel do resto do sistema', "varria staff_roles por texto e lia 'admin' como gerente")

  // 7. Convite e para quem nao tem login, e o anterior deixa de valer.
  const conv = ler('app/api/firm/users/route.ts')
  const iVelho = conv.search(/update\(\{\s*expires_at:/)
  const iNovo = conv.search(/from\('staff_invitations'\)\.insert\(/)
  if (/decidirConvite\(/.test(conv) && iVelho >= 0 && iNovo > iVelho) ok('Convite novo encerra o anterior e recusa quem ja tem login')
  else falta('Convite novo encerra o anterior e recusa quem ja tem login', 'um link velho com outro nivel abria a conta por sete dias')
  const aceite = ler('app/api/firm/setup/[token]/route.ts')
  if (/vincularNaEquipe\(/.test(aceite) && !/staff_roles/.test(aceite)) ok('O aceite do convite completa a linha da equipe')
  else falta('O aceite do convite completa a linha da equipe', 'inserir sempre punha a pessoa duas vezes no seletor do CRM')

  // 8. A migracao fecha team_members e congela staff_roles.
  checar('A migracao fecha team_members para o navegador', 'sql/equipe-unica-v1.sql',
         'revoke all on public.team_members from anon, authenticated',
         'o nivel mora la: aberta, um cliente logado gravaria owner na propria linha')
  checar('A migracao congela staff_roles', 'sql/equipe-unica-v1.sql',
         'revoke insert, update, delete, truncate on public.staff_roles from service_role',
         'sem isso o codigo antigo gravaria o nivel la entre a migracao e o deploy, e a mudanca se perderia')
}

titulo('AS PARCELAS SAO AGENDADAS NO STRIPE (iterations saiu da API)')
// As parcelas NUNCA foram cobradas: o agendamento mandava `iterations`, que a
// API do Stripe removeu na 2025-09-30.clover, e o sistema fala na
// 2026-06-24.dahlia. O Stripe recusava, o webhook respondia 500 com um
// console.error, a entrada paga nao chegava a fatura e o portal oferecia
// pagar a entrada de novo. O typecheck passava: o SDK instalado ainda declara
// o campo. Quem confere e isto.
{
  const semComent = t => t.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
  const ler = a => existsSync(join(raiz, a)) ? semComent(readFileSync(join(raiz, a), 'utf8')) : ''

  // 1. Nenhum codigo manda `iterations` ao Stripe.
  const comIterations = []
  for (const arq of [...arquivos(join(raiz, 'app'), ['.ts', '.tsx']), ...arquivos(join(raiz, 'lib'), ['.ts'])]) {
    if (/\biterations\s*:/.test(semComent(readFileSync(arq, 'utf8')))) comIterations.push(rel(arq))
  }
  comIterations.length
    ? falta('Nenhuma fase de agendamento usa iterations', `a API recusa (2025-09-30.clover): ${comIterations.join(', ')}`)
    : ok('Nenhuma fase de agendamento usa iterations')

  // 2. O agendamento mora num lugar so: duration, e o que ja existe e reaproveitado.
  const ag = ler('lib/agendamento-parcelas.ts')
  {
    const iAchar = ag.indexOf('await agendamentoExistente(stripe, plano.stripe_customer_id, plano.id)')
    const iCriar = ag.indexOf('stripe.subscriptionSchedules.create(')
    if (/duration: f\.duration/.test(ag) && iAchar >= 0 && iCriar > iAchar)
      ok('Agendamento por duration, reaproveitando o que ja existe')
    else falta('Agendamento por duration, reaproveitando o que ja existe',
      'sem procurar antes, o reenvio do evento ou a equipe agendando criam DOIS agendamentos: cada parcela cobrada duas vezes')
  }

  // 3. O webhook: a entrada entra na fatura ANTES do agendamento, e a falha avisa.
  const wh = ler('app/api/stripe/webhook/route.ts')
  {
    const problemas = []
    if (/function criarAgendamento|subscriptionSchedules\.create\(/.test(wh)) problemas.push('o webhook voltou a montar o agendamento por conta propria')
    const i = wh.indexOf('async function handleInstallmentEntry(')
    const j = wh.indexOf('\nasync function ', i + 10)
    const entry = i >= 0 ? wh.slice(i, j < 0 ? undefined : j) : ''
    if (!entry) problemas.push('handleInstallmentEntry nao encontrado -- ancora perdida e FALHA')
    else {
      const iLanca = entry.indexOf('lancarRecebimentoStripe(db, {')
      const iAgenda = entry.indexOf('agendarOuAvisar(')
      if (!(iLanca >= 0 && iAgenda > iLanca)) problemas.push('a entrada paga nao e lancada ANTES do agendamento')
      // A decisao (pura, testada) vem antes de lancar e de agendar, e o que
      // ela recusa sai da funcao: plano encerrado nao volta a cobrar, entrada
      // devolvida nao e entrada, a segunda entrada vira alerta de estorno.
      const iDecide = entry.indexOf('decidirEntradaDoWebhook({')
      if (!(iDecide >= 0 && iLanca > iDecide)) problemas.push('a decisao da entrada nao vem antes de lancar e agendar')
      if (!/if \(decisao\.acao === 'nada'\) return/.test(entry)
          || !/if \(decisao\.acao === 'alertar'\) \{[\s\S]{0,1500}?await falhaNoParcelamento\(db, plan, decisao\.tipo, motivo\)\s*return\s*\}/.test(entry))
        problemas.push('o que a decisao recusa segue adiante (plano cancelado reativado, entrada devolvida lancada)')
      if (!/devolvido: pag\.devolvido, contestado: pag\.contestado/.test(entry)) problemas.push('a decisao nao recebe a devolucao e a contestacao da cobranca')
    }
    // O mandato (parcelamento sem entrada) so poe a cobrar o plano que espera o cliente.
    {
      const k = wh.indexOf('async function handleInstallmentSetup(')
      const setup = k >= 0 ? wh.slice(k, wh.indexOf('\nasync function ', k + 10)) : ''
      const iGuarda = setup.indexOf('!ESPERANDO_O_CLIENTE.includes(String(plan.status))'), iAg = setup.indexOf('agendarOuAvisar(')
      if (!setup) problemas.push('handleInstallmentSetup nao encontrado -- ancora perdida e FALHA')
      else if (!(iGuarda >= 0 && iAg > iGuarda)) problemas.push('o mandato reativa plano cancelado ou que ja andou (a guarda era so "ativo")')
    }
    if ((wh.match(/await agendarOuAvisar\(/g) || []).length < 2) problemas.push('entrada e mandato nao passam pelos dois o mesmo caminho')
    if (!/catch \(e\) \{\s*await falhaNoParcelamento\(db, plan, 'agendamento_falhou'[\s\S]{0,200}?throw e/.test(wh)) problemas.push('falha no agendamento nao avisa a equipe (volta a ser so console.error)')
    problemas.length
      ? falta('Webhook: entrada lancada antes, falha avisada', problemas.join(' · '))
      : ok('Webhook: entrada lancada antes, falha avisada; encerrado nao volta, devolvida nao conta, em dobro vira estorno')
  }

  // 3b. A cobranca diz o que aconteceu DEPOIS: o status da sessao continua
  //     'paid' depois do reembolso.
  if (/devolvido: Number\(charge\?\.amount_refunded \|\| 0\) \/ 100/.test(ag) && /contestado: !!charge\?\.disputed/.test(ag)
      && /export function entradaIntegra\(p: PagamentoDaSessao\): boolean \{\s*return p\.modo === 'payment' && p\.concluido && !\(p\.devolvido > 0\) && !p\.contestado/.test(ag))
    ok('Entrada devolvida ou contestada nao conta como paga')
  else falta('Entrada devolvida ou contestada nao conta como paga',
    'payment_status continua paid depois do reembolso: a entrada devolvida seria lancada e as parcelas agendadas')

  // 4. Entrada paga nao se oferece de novo (o link novo cobraria outra vez).
  const ck = ler('lib/plan-checkout.ts'), pb = ler('app/api/portal/billing/route.ts'), pc = ler('app/api/portal/plan-checkout/route.ts')
  if (/entrada > 0 && plan\.entry_paid_at\) \{\s*throw new Error/.test(ck)
      && /!\(p\.kind === 'installment' && p\.entry_paid_at/.test(pb)
      && /plan\.kind === 'installment' && plan\.entry_paid_at/.test(pc))
    ok('Entrada ja paga nao se cobra de novo (checkout, portal e rota)')
  else falta('Entrada ja paga nao se cobra de novo (checkout, portal e rota)', 'o cliente do plano travado pagava a entrada outra vez')

  // 5. A equipe agenda o que travou: Stripe primeiro, conta fechada, trilha antes.
  const ip = ler('app/api/billing/installment-plan/route.ts')
  {
    const problemas = []
    const iBranch = ip.indexOf("if (b.action === 'agendar') {")
    if (iBranch < 0 || !/if \(b\.action === 'agendar'\) \{\s*if \(!perms\.receber\)/.test(ip)) problemas.push("a acao 'agendar' nao exige receber")
    const i = ip.indexOf('async function agendarParcelamentoTravado(')
    const corpo = i >= 0 ? ip.slice(i) : ''
    if (!corpo) problemas.push('agendarParcelamentoTravado nao encontrado -- ancora perdida e FALHA')
    else {
      if (!/conferirSenhaPropria\(db, auth\.userId, b\.password\)/.test(corpo)) problemas.push('sem senha')
      if (!/motivo\.length < 5/.test(corpo)) problemas.push('sem motivo')
      if (!/oQueOClienteFez\(plano\)/.test(corpo)) problemas.push('decide pelo banco, nao pelo Stripe')
      if (!/A conta não fecha/.test(corpo)) problemas.push('agenda sem conferir que as parcelas somam o saldo da fatura')
      const iTrilha = corpo.indexOf("action: 'scheduled_by_staff'")
      const iAgenda = corpo.indexOf('agendarParcelas(')
      if (!(iTrilha >= 0 && iAgenda > iTrilha)) problemas.push('a trilha nao vem antes do agendamento')
      if (!/installment_rescheduled/.test(corpo)) problemas.push('o cronograma nao anda para a nova 1a parcela')
    }
    // Cancelar "como proposta" um plano cuja entrada foi paga dizia ao cliente que nada foi cobrado.
    const iCancel = ip.indexOf('export async function PATCH')
    const cancel = iCancel >= 0 ? ip.slice(iCancel) : ''
    const iConf = cancel.indexOf('entrada = await entradaNoStripe(plano)'), iEnc = cancel.indexOf('encerrarParcelamento(')
    if (!(iConf >= 0 && iEnc > iConf)) problemas.push('cancelar nao confere no Stripe se a entrada foi paga')
    if (!/const pago = entrada\.integra\s*\n/.test(cancel) || !/const nuncaComecou = planoNuncaComecou\(plano\) && !entradaVoltou/.test(cancel))
      problemas.push('cancelar lanca a entrada que voltou, ou diz ao cliente que nada foi cobrado')
    if (!/const entradasPagas = feitos\.filter\(f => entradaIntegra\(f\) && f\.paymentMethod\)/.test(ip))
      problemas.push('agendar conta como entrada a que foi devolvida ou contestada')
    if (!/&& !p\?\.entry_paid_at/.test(ip)) problemas.push('entrada paga ainda conta como "nunca comecou"')
    problemas.length
      ? falta('Agendar o parcelamento travado: Stripe, conta, senha e trilha', problemas.join(' · '))
      : ok('Agendar o parcelamento travado: Stripe, conta fechada, senha, motivo e trilha antes')
  }
  checar('A tela oferece agendar a quem tem receber', 'app/dashboard/billing/page.tsx',
         /pl\.podeAgendar && pcDados\.perms\?\.receber/, 'o botao some ou aparece para quem a rota recusa')
  checar('O alerta de plano parado nao diz "nada foi cobrado" a quem pagou', 'lib/planos-parados.ts',
         /plano\.kind === 'installment' && plano\.entry_paid_at/, 'a equipe ligava cobrando quem ja tinha pago')
}

titulo('ORCAMENTOS NUM LUGAR SO: O FINANCEIRO')
// Decisao do socio. O modulo Quotes (aba da ficha do cliente) era uma segunda
// tabela de orcamentos, com link de pagamento proprio: o dinheiro entrava
// fora do livro (sem invoice_payments, sem conta de passagem, sem conciliar
// com o repasse do Stripe). E o orcamento do Financeiro chegava ao cliente
// como "Fatura ... Ver e pagar", num portal que so listava faturas.
{
  const semComent = t => t.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
  const ler = a => existsSync(join(raiz, a)) ? semComent(readFileSync(join(raiz, a), 'utf8')) : ''

  // 1. O modulo saiu, e ninguem mais grava na tabela dele.
  const sairam = ['components/QuotesTab.tsx', 'app/api/quotes/route.ts', 'app/api/quotes/[id]/route.ts',
                  'app/api/quotes/perms/route.ts', 'app/api/stripe/checkout/route.ts',
                  'app/api/portal/quote/route.ts', 'lib/pricing-db.ts']
  const voltaram = sairam.filter(a => existsSync(join(raiz, a)))
  if (voltaram.length) falta('O modulo Quotes saiu', `voltaram: ${voltaram.join(', ')}`)
  else ok('O modulo Quotes saiu')
  // A ponte (traz os abertos), o webhook (link antigo ainda pago) e o
  // impresso (recibo do que ja foi pago) sao os unicos que ainda tocam nela.
  const PODEM = ['app/api/billing/orcamentos-antigos/route.ts', 'app/api/stripe/webhook/route.ts',
                 'app/api/quotes/[id]/document/route.ts']
  const gravam = []
  for (const arq of [...arquivos(join(raiz, 'app'), ['.ts', '.tsx']), ...arquivos(join(raiz, 'lib'), ['.ts']),
                     ...arquivos(join(raiz, 'components'), ['.ts', '.tsx'])]) {
    const nome = rel(arq)
    if (PODEM.includes(nome)) continue
    if (/from\(\s*['"]quotes['"]\s*\)/.test(semComent(readFileSync(arq, 'utf8')))) gravam.push(nome)
  }
  if (gravam.length) falta('Ninguem mais usa a tabela quotes', `o orcamento mora no Financeiro: ${gravam.join(', ')}`)
  else ok('Ninguem mais usa a tabela quotes')

  // 2. Quem se paga e a FATURA.
  checar('Recebimento manual recusa orcamento', 'app/api/billing/payments/route.ts',
         /if \(inv\.doc_type === 'estimate'\) \{\s*return NextResponse\.json/,
         'o recebimento lancado num orcamento nao e de fatura nenhuma')
  checar('O QR do balcao recusa orcamento', 'app/api/billing/cobranca-balcao/route.ts',
         /if \(inv\.doc_type === 'estimate'\)\s*return \{ erro:/,
         'a sessao do Stripe com o id do orcamento lancaria o pagamento nele')
  const tela = ler('app/dashboard/billing/page.tsx')
  if (/perms\?\.receber && inv\.doc_type !== 'estimate'/.test(tela)
      && /inv\.doc_type !== 'estimate' && inv\.status !== 'draft' && inv\.status !== 'void' && inv\.saldo > 0 && perms\?\.enviar/.test(tela))
    ok('A tela nao oferece cobrar nem receber orcamento')
  else falta('A tela nao oferece cobrar nem receber orcamento', 'Receber, Lembrete e QR apareciam num orcamento enviado')

  // 3. Orcamento vira fatura UMA vez, ligado a ela.
  const rota = ler('app/api/billing/invoices/route.ts')
  const conv = (() => {
    const i = rota.indexOf("if (action === 'converter') {")
    if (i < 0) return ''
    const j = rota.indexOf("if (action === 'duplicate')", i)
    return rota.slice(i, j < 0 ? undefined : j)
  })()
  if (!conv) falta('Orcamento vira fatura uma vez so', "acao 'converter' nao encontrada -- ancora perdida e FALHA")
  else {
    const iConfere = conv.search(/\.eq\('converted_from', inv\.id\)\.eq\('doc_type', 'invoice'\)/)
    const iCria = conv.search(/from\('invoices'\)\.insert\(/)
    if (iConfere >= 0 && iCria > iConfere && /converted_from: inv\.id/.test(conv) && /if \(!perms\.criar\)/.test(conv))
      ok('Orcamento vira fatura uma vez so')
    else falta('Orcamento vira fatura uma vez so', 'confere a fatura que ja existe ANTES de criar, liga por converted_from e exige criar')
  }

  // 4. O orcamento chega como orcamento, e o cliente o ve.
  // O orcamento decide ANTES do tom do debito: orcamento nunca sai como cobranca.
  checar('O aviso do orcamento nao e o da fatura', 'lib/aviso-da-fatura.ts',
         /if \(inv\.doc_type === 'estimate'\) return TO\[lang\] \|\| TO\.en\s*\n\s*if \(tom === 'debito'\) return \(D\[lang\] \|\| D\.en\)/,
         'o cliente recebia "Fatura EST-... Ver e pagar" e nao achava nada no portal')
  checar('O portal lista os orcamentos enviados', 'app/api/portal/billing/route.ts',
         /orcamentos: \(orcs \|\| \[\]\)/, 'o aviso manda o cliente a Pagamentos -> Orcamentos')
  checar('A pagina do portal mostra os orcamentos', 'app/portal/payments/page.tsx',
         /orcamentos\.map\(/, 'sem isso o aviso do orcamento volta a apontar para o nada')
  checar('Pagamentos do portal: consulta que falha nao vira "nada a pagar"', 'app/portal/payments/page.tsx',
         /if \(!ok \|\| d\?\.error\) \{ setFalhou\(true\)/,
         'o erro virava saldo zero com o check verde -- o cliente acreditava e a firma nao recebia')

  // 5. O calculo da declaracao: catalogo e documentos que falham nao viram preco.
  const calc = ler('app/api/billing/orcamento-automatico/route.ts')
  if (/itensDaDeclaracao\(/.test(calc) && /for \(const \[oque, err\] of/.test(calc) && /cliente\.type === 'business'/.test(calc))
    ok('O calculo da declaracao nao engole erro e nao calcula empresa')
  else falta('O calculo da declaracao nao engole erro e nao calcula empresa', 'catalogo vazio vira "a base nao existe"; documentos vazios viram so a base')
  checar('O calculo conta active nulo como ativo', 'lib/orcamento-automatico.ts',
         /c && c\.active !== false \? c : null/, 'servico com active nulo sumia do orcamento (lib/catalogo-precos.ts)')

  // 6. Quem chama nao e QUAL cliente: cada verbo confere o dono do documento.
  const iPatch = rota.indexOf('export async function PATCH')
  const iSend = rota.indexOf("if (action === 'send')", iPatch)
  const trechoPatch = iPatch >= 0 && iSend > iPatch ? rota.slice(iPatch, iSend) : ''
  if (/canAccessClient\(auth, inv\.client_id\)/.test(trechoPatch)
      && /export async function DELETE[\s\S]*?canAccessClient\(auth, inv\.client_id\)/.test(rota))
    ok('PATCH e DELETE do Financeiro conferem o dono do documento')
  else falta('PATCH e DELETE do Financeiro conferem o dono do documento', 'por autorizacao, quem envia sem verEmpresas agia pelo id na fatura de uma empresa')
  const pags = ler('app/api/billing/payments/route.ts')
  if ((pags.match(/canAccessClient\(auth, (inv|pag)\.client_id\)/g) || []).length >= 3)
    ok('Recebimentos conferem o dono (lista, estorno e baixa)')
  else falta('Recebimentos conferem o dono (lista, estorno e baixa)', 'a lista de pagamentos de uma empresa saia pelo id da fatura')
  checar('A lista do Financeiro obedece ao escopo', 'app/api/billing/invoices/route.ts',
         /const visiveis = \(invoices \|\| \[\]\)\.filter\(\(i: any\) => !escopo\.ocultos\.has\(i\.client_id\)\)/,
         'o seletor escondia o cliente e a lista mostrava as faturas dele')
}


titulo('CONTRATO RECORRENTE NUM LUGAR SO (payment_plans)')
// Decisao do socio: os PLANOS (ficha do cliente) e os CONTRATOS RECORRENTES
// (Financeiro) eram dois cadastros do mesmo acordo. Os planos cobravam
// (Stripe, webhook) e eram um valor so, mensal; os contratos tinham a regra
// (itens, desconto, prazo, intervalo) e NUNCA cobraram -- nada lia a tabela.
// Ficou o motor dos planos (as assinaturas ativas vivem nele) com a regra
// dos contratos; a rotina diaria emite a fatura do contrato por fatura.
{
  const semComent = t => t.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
  const ler = a => existsSync(join(raiz, a)) ? semComent(readFileSync(join(raiz, a), 'utf8')) : ''

  // 1. Um cadastro so: a aba e as rotas antigas sairam, e ninguem grava na
  //    tabela antiga (a migracao a congela; codigo que voltasse a gravar
  //    levaria erro de permissao em producao, calado no meio de uma tela).
  const sairam = ['components/PlansTab.tsx', 'app/api/plans/route.ts', 'app/api/plans/checkout/route.ts',
                  'app/api/plans/pause/route.ts', 'app/api/billing/recurring/route.ts']
  const voltaram = sairam.filter(a => existsSync(join(raiz, a)))
  if (voltaram.length) falta('Os Planos sairam: o contrato tem um cadastro so', `voltaram: ${voltaram.join(', ')}`)
  else ok('Os Planos sairam: o contrato tem um cadastro so')
  const naAntiga = []
  for (const arq of [...arquivos(join(raiz, 'app'), ['.ts', '.tsx']), ...arquivos(join(raiz, 'lib'), ['.ts']),
                     ...arquivos(join(raiz, 'components'), ['.ts', '.tsx'])]) {
    if (/from\(\s*['"]recurring_plan(s|_items|_audit)['"]\s*\)|\/api\/plans\b|\/api\/billing\/recurring\b/.test(semComent(readFileSync(arq, 'utf8')))) naAntiga.push(rel(arq))
  }
  if (naAntiga.length) falta('Ninguem usa o cadastro antigo', `recurring_plans esta congelada e /api/plans saiu: ${naAntiga.join(', ')}`)
  else ok('Ninguem usa o cadastro antigo')

  // 2. A rotina diaria existe, roda todo dia e so abre com o CRON_SECRET.
  checar('Rotina dos contratos agendada na Vercel', 'vercel.json', '/api/cron/contratos',
         'a rota existiria e nenhuma fatura de contrato sairia -- de novo o "nunca cobrou"')
  const cron = ler('app/api/cron/contratos/route.ts')
  if (/if \(!process\.env\.CRON_SECRET\)/.test(cron) && /timingSafeEqual\(/.test(cron) && /emitirFaturasDosContratos\(serviceDb\(\), \{\s*hoje: dataDaFirma\(\)/.test(cron))
    ok('Rotina dos contratos: CRON_SECRET e o dia do escritorio')
  else falta('Rotina dos contratos: CRON_SECRET e o dia do escritorio', 'sem a variavel a rota fica aberta; em UTC, as 20h de Malden ja e amanha')

  // 3. QUANDO e QUANTO e a regra pura (com teste); a rotina so executa --
  //    e nao emite duas vezes o mesmo periodo, nem pula um.
  const emi = ler('lib/emissao-contratos.ts')
  {
    const iDecide = emi.indexOf('decidirEmissao(p, ')
    const iConfere = emi.search(/\.eq\('plan_id', p\.id\)\.eq\('competencia', d\.competencia\)/)
    const iNumera = emi.indexOf("rpc('next_invoice_number'")
    const problemas = []
    if (iDecide < 0) problemas.push('nao usa decidirEmissao')
    if (!(iConfere >= 0 && iNumera > iConfere)) problemas.push('nao confere o periodo ANTES de numerar')
    if (!/errInv\.code === '23505'/.test(emi)) problemas.push('nao trata a corrida (23505) como ja emitida')
    if (!/\.eq\('id', p\.id\)\.eq\('next_charge_date', de\)/.test(emi)) problemas.push('a regua anda sem a condicao do valor lido')
    if (!/email: aviso\.email, motivo: aviso\.motivo/.test(emi)) problemas.push('o resultado do e-mail nao vai para a trilha')
    if (/stripe/i.test(emi)) problemas.push('a rotina da FATURA fala com o Stripe -- quem cobra no debito e a assinatura')
    problemas.length
      ? falta('Rotina dos contratos: uma fatura por periodo, a regua anda um passo', problemas.join(' · '))
      : ok('Rotina dos contratos: uma fatura por periodo, a regua anda um passo')
  }

  // 4. Debito e fatura sao acordos diferentes: quem tem fatura nao recebe
  //    "vamos debitar", nao ganha assinatura, e o debito segue a regua.
  checar('Aviso de debito pula o contrato por fatura', 'lib/billing-reminders.ts',
         /if \(p\.collection_method === 'fatura'\) continue/,
         'o cliente por fatura ouviria "vamos debitar" de um debito que nao existe')
  const ck = ler('lib/plan-checkout.ts')
  if (/plan\.kind !== 'installment' && plan\.collection_method === 'fatura'\) \{\s*throw new Error/.test(ck)
      && /recurring: recorrenciaDoStripe\(plan\.billing_interval\)/.test(ck)
      && /ancoraDoDebito\(normalizarDiaCobranca\(plan\.due_day\), plan\.start_date, plan\.billing_interval/.test(ck)
      && !/recurring: \{ interval: 'month', interval_count: 1 \}/.test(ck))
    ok('Debito: assinatura no intervalo e na regua do contrato; fatura nao vira assinatura')
  else falta('Debito: assinatura no intervalo e na regua do contrato; fatura nao vira assinatura',
             'o trimestral era mensal no Stripe -- cobrava o valor do trimestre TODO MES')
  checar('Assinar o contrato por fatura nao leva ao cadastro do debito', 'app/api/portal/contract-return/route.ts',
         /plan\.collection_method !== 'fatura' && \['draft', 'awaiting_entry', 'awaiting_setup'\]\.includes\(plan\.status\)/,
         'o cliente que assinou um contrato por fatura cairia numa assinatura do Stripe')
  checar('Enviar o contrato por fatura nao o poe "aguardando o debito"', 'app/api/signatures/contract/route.ts',
         /if \(\['draft'\]\.includes\(plan\.status\) && !porFatura\)/,
         'o portal ofereceria um debito que o contrato nao tem, e a ativacao (so de rascunho) ficaria impossivel')

  // 5. O valor e o de CADA COBRANCA; a receita mensal divide pelo intervalo.
  checar('Receita recorrente mensal divide pelo intervalo', 'lib/relatorios-financeiro.ts',
         /mensal: valorMensalEquivalente\(p\.monthly_amount, p\.billing_interval\)/,
         'o trimestral somado como mes triplicava o numero em que o socio decide')
  // O relatorio le pelo leitor comum (lib/relatorios-financeiro-servidor.ts)
  const rel1 = ler('lib/relatorios-financeiro-servidor.ts'), dash = ler('app/dashboard/page.tsx')
  if (/select\('id, kind, status, description, monthly_amount, billing_interval/.test(rel1)
      && /select\('id, kind, status, monthly_amount, billing_interval/.test(dash))
    ok('Relatorio e painel leem o intervalo do contrato')
  else falta('Relatorio e painel leem o intervalo do contrato', 'sem a coluna, valorMensalEquivalente trata tudo como mensal')

  // 6. A fatura do debito diz os itens so quando a conta bate com o cobrado.
  checar('Fatura do debito: itens so quando batem com o cobrado', 'app/api/stripe/webhook/route.ts',
         /const detalhe = linhasDaMensalidade\(linhasDoPlano \|\| \[\], plan\.discount, valor\)/,
         'a fatura diria um valor que nao foi o debitado')

  // 7. Editar: a trilha ANTES, o Stripe ANTES de gravar, e o valor e derivado
  //    no banco (salvar_itens_do_plano) -- nunca escrito a parte.
  const rota = ler('app/api/billing/contratos/route.ts')
  {
    const i = rota.indexOf('const pode = decidirEdicao(plano)')
    const ed = i >= 0 ? rota.slice(i) : ''
    const problemas = []
    if (!ed) problemas.push('trecho de edicao nao encontrado -- ancora perdida e FALHA')
    else {
      const iT = ed.indexOf("trilha(db, plano, 'edited'"), iS = ed.indexOf('stripe.subscriptions.update(sub.id'), iG = ed.indexOf('gravarItens(db, plano.id')
      if (!(iT >= 0 && iS > iT && iG > iS)) problemas.push('a ordem nao e trilha -> Stripe -> gravar')
      if (/monthly_amount:/.test(ed)) problemas.push('a edicao escreve monthly_amount a parte das linhas')
      // Na chamada que MUDA o preco, nao em qualquer lugar do trecho: a
      // reversao (se gravar falhar) tem o mesmo texto, e a primeira versao
      // desta conferencia passava com o proporcional de volta na mudanca.
      if (!(iS >= 0 && ed.slice(iS, iS + 400).includes("proration_behavior: 'none'")))
        problemas.push('o preco novo cobraria proporcional')
    }
    if (!/rpc\('salvar_itens_do_plano'/.test(rota)) problemas.push('as linhas nao passam pela funcao do banco')
    if (!/Intervalo, dia e forma de cobrar não mudam/.test(rota)) problemas.push('intervalo e forma viraram editaveis')
    if (!/O Stripe não cancelou a assinatura — o contrato continua ativo/.test(rota)) problemas.push('encerrar engole a recusa do Stripe')
    problemas.length
      ? falta('Contrato: editar e encerrar com trilha antes e Stripe primeiro', problemas.join(' · '))
      : ok('Contrato: editar e encerrar com trilha antes e Stripe primeiro')
  }

  // 8. Quem chama nao e QUAL cliente: o escopo por tipo em todo verbo.
  {
    const inst = ler('app/api/billing/installment-plan/route.ts'), sig = ler('app/api/signatures/contract/route.ts')
    const problemas = []
    if (!/const visiveis = \(planos \|\| \[\]\)\.filter\(\(p: any\) => !escopo\.ocultos\.has\(p\.client_id\)\)/.test(rota)) problemas.push('contratos: a lista nao filtra')
    if (!/canAccessClient\(auth, b\.clientId\)/.test(rota) || !/canAccessClient\(auth, plano\.client_id\)/.test(rota)) problemas.push('contratos: POST ou PATCH sem o dono')
    if (!/clientesOcultos\(auth\)/.test(inst) || !/canAccessClient\(auth, inv\.client_id\)/.test(inst) || !/canAccessClient\(auth, plano\.client_id\)/.test(inst)) problemas.push('parcelamentos: lista, criar ou cancelar sem o escopo')
    if ((sig.match(/canAccessClient\(auth, plan\.client_id\)/g) || []).length < 2) problemas.push('contrato do DocuSign: previa ou envio sem o dono')
    problemas.length
      ? falta('Contrato e parcelamento obedecem ao escopo por tipo', problemas.join(' · '))
      : ok('Contrato e parcelamento obedecem ao escopo por tipo (lista, criar, mexer, DocuSign)')
  }

  // 9. O contrato que vai ao DocuSign escapa o que vem da URL e do banco: o
  //    `title` da previa vinha da querystring direto para o HTML.
  const ch = ler('lib/contract-html.ts')
  if (/const signerTitle = params\.signerTitle \? esc\(params\.signerTitle\) : null/.test(ch)
      && /esc\(client\.email\)/.test(ch) && !/\$\{client\.(name|email|business_name)\}/.test(ch))
    ok('Contrato em HTML escapa a URL e o banco')
  else falta('Contrato em HTML escapa a URL e o banco', 'um link com <script> no cargo rodaria na sessao do socio')

  // 10. O parcelamento antigo (sem fatura) so se desiste como PROPOSTA depois
  //     de perguntar ao Stripe. Ate 10/2026 o agendamento travava depois da
  //     entrada paga, e o plano ficava com cara de proposta: desistir dizia
  //     ao cliente que nada foi cobrado.
  {
    const ip = ler('app/api/billing/installment-plan/route.ts')
    const i = ip.indexOf('async function desistirDaPropostaAntiga(')
    const corpo = i >= 0 ? ip.slice(i, ip.indexOf('\n}\n', i)) : ''
    const iConf = corpo.indexOf('entrada = await entradaNoStripe(plano)'), iCanc = corpo.indexOf("status: 'cancelled'")
    if (!corpo) falta('Proposta antiga so se desiste depois de perguntar ao Stripe', 'desistirDaPropostaAntiga nao encontrada -- ancora perdida e FALHA')
    else if (!(iConf >= 0 && iCanc > iConf) || !/entry_paid_at: quando\.toISOString\(\)/.test(corpo)
             || !/const pago = entrada\.integra\s*\n/.test(corpo) || !/avisarNoPortal\(db, plano\.client_id, entradaVoltou\s*\?/.test(corpo))
      falta('Proposta antiga so se desiste depois de perguntar ao Stripe',
            'a entrada paga no Stripe nao e conferida (ou nao fica registrada) antes de desistir: o cliente ouviria que nada foi cobrado')
    else ok('Proposta antiga so se desiste depois de perguntar ao Stripe')
  }

  // 11. SEMANAL e QUINZENAL (decisao do socio, 12/2026). A regua anda em
  //     DIAS a partir do inicio, o periodo da fatura e a DATA (nao o mes) e
  //     a tela diz "toda sexta-feira", nao "dia 5". Cada elo abaixo e um
  //     defeito que acontece calado se ele se perder.
  {
    const problemas = []
    // a) A lista do modulo e a do CHECK do banco sao a MESMA. Vale a migracao
    //    mais recente que recria o CHECK; sem nenhuma, a conferencia perdeu a
    //    ancora -- FALHA, nao "lista vazia confere".
    const modIv = ler('lib/contrato-recorrente.ts')
    const noModulo = ((modIv.match(/export const INTERVALOS = \[([^\]]*)\]/) || [])[1] || '')
      .match(/'[a-z]+'/g)?.map(s => s.slice(1, -1)).sort() || []
    const dirSqlC = join(raiz, 'sql')
    const versoesC = existsSync(dirSqlC)
      ? readdirSync(dirSqlC).filter(f => /^contrato-semanal-v\d+\.sql$/.test(f))
          .sort((a, b) => Number(a.match(/v(\d+)/)[1]) - Number(b.match(/v(\d+)/)[1]))
          .filter(f => /add constraint payment_plans_billing_interval_check\s+check \(billing_interval in \(/.test(readFileSync(join(dirSqlC, f), 'utf8')))
      : []
    const sqlIv = versoesC.length ? readFileSync(join(dirSqlC, versoesC[versoesC.length - 1]), 'utf8') : ''
    const blocoIv = (sqlIv.match(/add constraint payment_plans_billing_interval_check\s+check \(billing_interval in \(([^)]*)\)\)/) || [])[1]
    const noSqlIv = blocoIv ? (blocoIv.match(/'[a-z]+'/g) || []).map(s => s.slice(1, -1)).sort() : null
    if (!noModulo.length) problemas.push('INTERVALOS nao encontrado em lib/contrato-recorrente.ts -- ancora perdida')
    else if (noSqlIv === null) problemas.push('o CHECK de billing_interval nao foi achado em sql/contrato-semanal-v*.sql -- ancora perdida')
    else if (JSON.stringify(noModulo) !== JSON.stringify(noSqlIv))
      problemas.push(`INTERVALOS (${noModulo.join(',')}) e o CHECK (${noSqlIv.join(',')}) divergem -- a tela ofereceria o que o banco recusa`)
    if (!noModulo.includes('weekly') || !noModulo.includes('biweekly')) problemas.push('semanal ou quinzenal saiu da lista')

    // b) A regua do semanal e em DIAS, antes de qualquer conta de mes.
    if (!/if \(ehIntervaloEmDias\(intervalo\)\) return proximaNaReguaEmDias\(inicio, DIAS_DO_INTERVALO\[intervalo\], hoje\)/.test(modIv))
      problemas.push('proximaCobranca nao desvia o semanal/quinzenal para a regua em dias')

    // c) O PERIODO da fatura tem UMA definicao: competenciaDoPeriodo. Com o
    //    mes como chave, a 2a sexta do mes bateria na 1a: a rotina contaria
    //    "ja emitida" e pularia a semana; o webhook acharia a fatura da 1a
    //    semana e trataria o debito da 2a como ja recebido.
    const cu = ler('lib/contrato-unico.ts')
    if (!/export function competenciaDoPeriodo\(/.test(cu)) problemas.push('competenciaDoPeriodo sumiu de lib/contrato-unico.ts')
    if (!/competencia: competenciaDoPeriodo\(data, plano\.billing_interval\)/.test(cu)) problemas.push('decidirEmissao nao usa competenciaDoPeriodo')
    if (!/const competencia = competenciaDoPeriodo\(d\.toISOString\(\)\.slice\(0, 10\), plan\.billing_interval\)/.test(ler('app/api/stripe/webhook/route.ts')))
      problemas.push('o webhook monta a competencia da mensalidade por conta propria')
    const chaveDoMes = []
    for (const arq of [...arquivos(join(raiz, 'app'), ['.ts', '.tsx']), ...arquivos(join(raiz, 'lib'), ['.ts'])]) {
      const n = (semComent(readFileSync(arq, 'utf8')).match(/slice\(0, ?7\)\}-01`/g) || []).length
      const permitido = rel(arq) === 'lib/contrato-unico.ts' ? 1 : 0
      if (n > permitido) chaveDoMes.push(rel(arq))
    }
    if (chaveDoMes.length) problemas.push(`competencia pelo mes montada fora de competenciaDoPeriodo: ${chaveDoMes.join(', ')}`)

    // d) "Quando cobra" sai de quandoCobra em toda tela e relatorio; o dia do
    //    mes cru diria "dia 5" de um contrato que cobra toda sexta.
    const telasIv = ['app/dashboard/billing/page.tsx', 'components/ContratosDoCliente.tsx', 'app/portal/payments/page.tsx',
                     'app/api/billing/reports/route.ts', 'app/api/billing/reports/detalhe/route.ts']
    for (const a of telasIv) {
      const t = ler(a)
      if (!t) problemas.push(`${a} nao encontrado -- ancora perdida`)
      else if (!/quandoCobra\(/.test(t)) problemas.push(`${a} nao usa quandoCobra`)
      else if (/\.due_day\b/.test(t)) problemas.push(`${a} mostra o dia do mes cru (due_day)`)
    }
    if (!/const semanalPt = reguaPorExtenso\(plan, 'pt'\), semanalEn = reguaPorExtenso\(plan, 'en'\)/.test(ler('lib/contract-html.ts')))
      problemas.push('o contrato do DocuSign nao diz a regua do semanal (diria "todo dia N")')

    // e) O aviso de debito do semanal sem ancora nao cai no dia do MES.
    if (!/if \(ehIntervaloEmDias\(iv\) && !inicio\) continue\s*\n\s*const prox = iv === 'monthly' \|\| !inicio/.test(ler('lib/billing-reminders.ts')))
      problemas.push('o aviso de debito do semanal sem inicio cairia no dia do mes')

    // f) A rota recusa intervalo desconhecido (nao vira mensal calado), traduz
    //    a recusa do banco antes da migracao e mantem o bookkeeping mensal (a
    //    franquia de transacoes e por mes).
    const rotaC = ler('app/api/billing/contratos/route.ts')
    if (!/if \(b\.interval !== undefined && !ehIntervalo\(b\.interval\)\)/.test(rotaC)) problemas.push('intervalo desconhecido vira mensal calado')
    if (!/if \(error && intervaloRecusadoPeloBanco\(error\)\) return NextResponse\.json\(\{ error: MIGRACAO_SEMANAL \}/.test(rotaC))
      problemas.push('a recusa do banco antes da migracao nao aponta sql/contrato-semanal-v1.sql')
    if (!/if \(kind === 'bookkeeping' && intervalo !== 'monthly'\)/.test(rotaC)) problemas.push('bookkeeping deixou de ser so mensal')

    problemas.length
      ? falta('Contrato semanal e quinzenal: regua em dias, uma fatura por semana, "quando" por extenso', problemas.join(' · '))
      : ok('Contrato semanal e quinzenal: regua em dias, uma fatura por semana, "quando" por extenso')
  }
}

titulo('RELATORIOS: O P&L SO COM RESULTADO E O VOLTAR PARA A TELA DE ORIGEM')
// Decisao do socio (11/2026): o P&L mostrava "Balance Sheet / Non-P&L Items"
// com transferencias e pagamentos de cartao; e conta do motor fora do plano
// caia em DESPESA. E o Voltar de relatorio sem aba para fechar ia para a
// central (/dashboard/bookkeeping) e, depois de ver o detalhe, ficava mudo.
{
  const semComentarios = arq => existsSync(join(raiz, arq))
    ? readFileSync(join(raiz, arq), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1') : null
  const confere = (nome, cond, porque) => cond ? ok(nome) : falta(nome, porque)
  const pnl = semComentarios('app/api/bookkeeping/pnl/route.ts'), grupo = semComentarios('lib/grupo-do-resultado.ts')
  const barra = semComentarios('lib/relatorio-barra.ts'), plano = semComentarios('lib/plano-de-contas.ts')
  if ([pnl, grupo, barra, plano].some(x => x === null)) falta('Ancoras dos relatorios', 'arquivo inexistente -- ancora perdida e FALHA')
  else {
    confere('O P&L separa as secoes pelo modulo do resultado', /secoesDoResultado\(somarPorConta\((txs|doLivro)\), kindMap\)/.test(pnl) && /totaisDoResultado\(secoes\)/.test(pnl)
      && !/kindMap\[[^\]]+\]\s*\|\|\s*'expense'/.test(pnl),
      'grupo decidido na rota: conta do motor fora do plano volta a cair em despesa')
    confere('O P&L nao tem secao de balanco', !/Non-P&(amp;)?L|informational|'liability'|'asset'|'non_pnl'/.test(pnl),
      'transferencia, pagamento de cartao, ativo e passivo nao sao resultado (decisao do socio)')
    confere('Plano de contas que falha recusa o P&L', /if \(plano\.erro\) return NextResponse\.json\(/.test(pnl) && /todasAsLinhas<[^>]*>\(\(\) =>\s*db\.from\('bookkeeping_categories'\)/.test(pnl),
      'mapa vazio faz toda conta cair em despesa: a receita sairia como gasto')
    const iMov = grupo.indexOf('MOVIMENTOS_DE_BALANCO.includes(nome.trim())'), iPlano = grupo.indexOf('grupoNoPlano[nome]')
    confere('Movimento do motor sai ANTES de olhar o plano', iMov >= 0 && iPlano > iMov,
      'com o plano primeiro, Transfer fora do plano (ou com grupo errado) entra no resultado')
    const movs = (grupo.match(/MOVIMENTOS_DE_BALANCO: readonly string\[\] = \[([^\]]*)\]/) || [])[1] || ''
    confere('Os movimentos de balanco sao contas do sistema (o nome nao muda)',
      /'Transfer'/.test(movs) && /'Credit Card Payment'/.test(movs) && /CONTA_DO_DEPOSITO/.test(movs)
      && /'Transfer':/.test(plano) && /'Credit Card Payment':/.test(plano) && /\[CONTA_DO_DEPOSITO\]:/.test(plano),
      'nome que pode ser renomeado deixaria a regra sem efeito')
    // O Voltar: nesta ordem — outro relatorio desta aba, aba aberta pela tela, mesma aba, destino.
    const i1 = barra.indexOf('if (deOutroRelatorio && window.history.length > 1) { window.history.back(); return }')
    const i2 = barra.indexOf('window.opener && !window.opener.closed ? window.opener : null')
    const i3 = barra.indexOf('if (daCasa && window.history.length > 1) { window.history.back(); return }')
    const i4 = barra.indexOf('window.location.href = destino\n      })')
    confere('O Voltar fecha a aba aberta pela tela antes de tentar o historico', i1 >= 0 && i2 > i1 && i3 > i2 && i4 > i3,
      'com o historico primeiro, depois de ver o detalhe o botao fica mudo (voltava para lugar nenhum)')
    for (const r of ['pnl', 'balance-sheet', 'vendors']) {
      const t = semComentarios(`app/api/bookkeeping/${r}/route.ts`) || ''
      confere(`${r}: o Voltar vai para a tela exata de origem`, /voltarPara: voltarDosRelatoriosContabeis\(\{ isClient, clientId, ehFirma: firmaId === clientId,/.test(t)
        && !/'\/dashboard\/bookkeeping'/.test(t), "'/dashboard/bookkeeping' e a central: sem o cliente e sem a aba Relatorios")
    }
    checar('Financeiro: o Voltar reabre o quadro de relatorios', 'app/api/billing/reports/route.ts', /voltarPara: voltarDosRelatoriosDoFinanceiro\(from, to\)/,
      'sem isso o Voltar cai na tela inicial do Financeiro')
    // Cada tela le o que o endereco de volta leva — e grava quando muda.
    const bk = semComentarios('components/BookkeepingTab.tsx') || '', ficha = semComentarios('app/clients/[id]/page.tsx') || ''
    const fin = semComentarios('app/dashboard/billing/page.tsx') || '', portal = semComentarios('components/portal/ClientReports.tsx') || ''
    confere('Livro: a aba e o periodo vem da URL e vao para ela', /lerDaUrl\('vista'\)/.test(bk) && /lerDaUrl\('de'\)/.test(bk)
      && /gravarNaUrl\(\{ vista: k === 'banking' \? null : k,/.test(bk) && /onClick=\{\(\) => mudarVista\(k\)\}/.test(bk)
      && /onChange=\{mudarPeriodo\}/.test(bk) && !/setView\('[a-z]+'\)/.test(bk),
      'a tela reabre na aba inicial e o Voltar parece levar ao menu')
    confere('Ficha: a aba vem da URL e vai para ela', /lerDaUrl\('aba'\)/.test(ficha) && /onClick=\{\(\) => mudarAba\(t\)\}/.test(ficha)
      && /gravarNaUrl\(\{ aba:/.test(ficha), 'a ficha reabre em Documents')
    confere('Financeiro: o quadro de relatorios vem da URL e vai para ela', /sp\.get\('relatorios'\) === '1'/.test(fin)
      && /mudarRelatorios\(!relAberto\)/.test(fin) && /onChange=\{mudarRelPeriodo\}/.test(fin), 'o Financeiro reabre fechado')
    confere('Portal: o periodo vem da URL e vai para ela', /lerDaUrl\('de'\)/.test(portal) && /onChange=\{mudarPeriodo\}/.test(portal),
      'o portal reabre no periodo padrao')
  }
}

titulo('REGRA CRIADA PELA TRANSACAO: A FILA INTEIRA, EM LOTES, SEM FALHAR CALADO')
// "Clico na transacao, crio a regra e nao cria." Medido: 3.000 na fila, 600
// casando -> 6,3 s, 209 idas ao banco, 200 de 600 reconhecidas (lia mil e
// gravava uma por vez). E o quadro fazia .then(x => x.json()): a pagina de
// erro da Vercel no tempo esgotado deixava o clique sem efeito nenhum.
{
  const semComentarios = arq => existsSync(join(raiz, arq))
    ? readFileSync(join(raiz, arq), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1') : null
  const confere = (nome, cond, porque) => cond ? ok(nome) : falta(nome, porque)
  const rota = semComentarios('app/api/bookkeeping/rules/route.ts'), fila = semComentarios('lib/aplicar-na-fila.ts')
  const tela = semComentarios('components/BookkeepingTab.tsx')
  if ([rota, fila, tela].some(x => x === null)) falta('Ancoras da regra pela transacao', 'arquivo inexistente -- ancora perdida e FALHA')
  else {
    const usos = (rota.match(/await aplicarNaFila\(db, \{/g) || []).length
    confere('Criar, editar e reclassificar aplicam pela fila paginada', usos === 3
      && !/\.update\(upd\)\.eq\('id', tx\.id\)/.test(rota) && !/\.limit\(5000\)/.test(rota),
      'uma gravacao por lancamento e leitura de mil: a regra pega so parte da fila, ou estoura o tempo')
    confere('Uma definicao de casamento para criar e editar', (rota.match(/casaDaRegra\(\{/g) || []).length === 2
      && /const casaARegra = casaDaRegra\(/.test(rota), 'copia lado a lado diverge')
    confere('A rota de regras tem teto de tempo', /export const maxDuration = \d+/.test(rota), 'no pior caso, a pagina de erro no lugar da resposta')
    confere('A lista de regras e lida inteira', /todasAsLinhas\(\(\) => \{\s*const q = db0\.from\('bookkeeping_rules'\)/.test(rota),
      'gerais + do cliente passam de mil e a regra nova (prioridade 30) some da lista')
    confere('Leitura das regras existentes que falha recusa', /if \(errExistentes\) return NextResponse\.json\(/.test(rota),
      'sem conferir duplicata, a regra seria criada em dobro')
    confere('A fila grava em lotes de 100, so no que ainda esta no estado lido', /export const POR_LOTE = 100\b/.test(fila)
      && /\.update\(o\.alteracao, \{ count: 'exact' \}\)\s*\.eq\('client_id', o\.clientId\)\.in\('status', \[\.\.\.o\.status\]\)\.in\('id', lote\)/.test(fila)
      && /if \(error\) throw new Error\(/.test(fila) && /\.order\('id'\)\.range\(/.test(fila),
      'lote grande nao cabe na URL; sem o status, a linha aprovada no meio volta para a fila')
    const quadro = (tela.match(/const applyAsRule = async \(\) => \{[\s\S]*?\n {2}\}\n/) || [''])[0]
    const soEste = (tela.match(/const applyOnlyThis = async \(\) => \{[\s\S]*?\n {2}\}\n/) || [''])[0]
    confere('O quadro "Criar regra" le a resposta sem engolir erro', !!quadro && /pedirJson\('\/api\/bookkeeping\/rules'/.test(quadro)
      && !/\.then\(x => x\.json\(\)\)/.test(quadro + soEste) && /if \(!t\?\.ok\)/.test(soEste),
      'pagina de erro da Vercel = clique sem efeito; "Categorizada" sem olhar a resposta')
    confere('O quadro trava os botoes enquanto grava', /if \(!catDecision \|\| salvandoRegra\) return/.test(quadro)
      && /onClick=\{applyAsRule\} disabled=\{salvandoRegra\}/.test(tela) && /onClick=\{applyOnlyThis\} disabled=\{salvandoRegra\}/.test(tela),
      'dois cliques: o segundo volta com "ja existe uma regra com este texto"')
    confere('Lista de regras que falha nao vira lista vazia', !/setRules\(r\.rules \|\| \[\]\)/.test(tela) && /if \(!Array\.isArray\(r\?\.rules\)\)/.test(tela),
      'a regra recem-criada pareceria nao existir')
  }
}

titulo('DEMONSTRATIVO DO CLIENTE: FORMATO QUICKBOOKS, BALANCO QUE FECHA, A FIRMA SO NO RODAPE')
// Decisao do socio (11/2026): Balance Sheet e P&L no formato do QuickBooks,
// com a empresa do cliente no topo e a Peace on Tax so no rodape, pequena e
// sem logo. E o Balanco deixou de ser "simplificado": era o saldo corrido do
// ultimo extrato (conta do Plaid nem aparecia), compras do ANO em valor
// absoluto como ativo, emprestimo fora do passivo e nenhum patrimonio -- nao
// fechava porque nao era um balanco (lib/balanco.ts, partidas dobradas).
{
  const semComentarios = arq => existsSync(join(raiz, arq))
    ? readFileSync(join(raiz, arq), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1') : null
  const confere = (nome, cond, porque) => cond ? ok(nome) : falta(nome, porque)
  const dem = semComentarios('lib/demonstrativo.ts'), bal = semComentarios('lib/balanco.ts')
  const pnl = semComentarios('app/api/bookkeeping/pnl/route.ts'), bs = semComentarios('app/api/bookkeeping/balance-sheet/route.ts')
  const qb = semComentarios('app/api/bookkeeping/import-quickbooks/route.ts')
  if ([dem, bal, pnl, bs, qb].some(x => x === null)) falta('Ancoras do demonstrativo', 'arquivo inexistente -- ancora perdida e FALHA')
  else {
    for (const [nome, t] of [['pnl', pnl], ['balance-sheet', bs]]) {
      confere(`${nome}: desenha pelo modulo do demonstrativo`, /htmlDoDemonstrativo\(\{/.test(t) && !/<table|<tr|<td/.test(t),
        'HTML montado na rota foge do formato e do escape do modulo')
      confere(`${nome}: sem timbre nem logo`, !/logo\.png|class="timbre"|75 Pleasant|\(833\) 732/.test(t),
        'o demonstrativo e do cliente: a firma vai so no rodape (decisao do socio)')
    }
    confere('O demonstrativo escapa o que vem do banco', !/\$\{\s*(d\.(empresa|titulo|periodo|regime)|l\.rotulo|l\.href|notas\.titulo|a|f|c)\s*\}/.test(dem)
      && /escaparHtml\(d\.empresa\)/.test(dem) && /escaparHtml\(l\.rotulo\)/.test(dem),
      'nome de empresa ou de conta cru no HTML roda na sessao de quem abre o relatorio')
    confere('A firma so no rodape, pequena, sem logo', /<div class="rodape">[\s\S]{0,400}Prepared by Peace on Tax Corp/.test(dem)
      && (dem.match(/Peace on Tax/g) || []).length === 1 && !/logo\.png|<img/.test(dem),
      'decisao do socio: a marca sai do cabecalho do demonstrativo do cliente')
    confere('Avisos e notas da equipe nao saem no impresso', /@media print \{[\s\S]{0,300}\.so-tela \{ display: none !important; \}/.test(dem),
      'nota interna da equipe impressa no demonstrativo do cliente')
    confere('O Balanco e por partidas dobradas e recusa o que nao fecha', /montarBalanco\(\{/.test(bs) && /if \(!b\.fecha\)/.test(bs)
      && /fecha: ativo === passivo \+ pl/.test(bal),
      'balanco que nao fecha sairia com cara de certo')
    confere('O Net Income do Balanco e a conta do P&L', /grupoNoResultado\(/.test(bal)
      && /STATUS_DO_LIVRO: readonly string\[\] = \['approved', 'reviewed'\]/.test(bal)
      && /\.in\('status', \['approved', 'reviewed'\]\)/.test(pnl),
      'com regras diferentes o Net Income do Balanco diverge do P&L do mesmo ano')
    // A leitura mora em lib/balanco-servidor.ts e as DUAS rotas (o Balanco e o
    // detalhe de cada linha) leem por ela: lido de outro jeito, o detalhe
    // somaria outro numero.
    const leitor = semComentarios('lib/balanco-servidor.ts') || '', det = semComentarios('app/api/bookkeeping/balance-sheet/detalhe/route.ts') || ''
    confere('O Balanco le todas as contas, todos os lancamentos e o plano inteiro',
      /db\.from\('bank_accounts'\)\.select\('\*'\)\.eq\('client_id', clientId\),/.test(leitor) && !/\.lte\('tx_date'/.test(leitor)
      && /todasAsLinhas<[^>]*>\(\(\) => db\.from\('bank_transactions'\)/.test(leitor)
      && /todasAsLinhas<[^>]*>\(\(\) => db\.from\('bookkeeping_categories'\)\.select\('name, kind'\)\)/.test(leitor)
      && /lerLivroDoBalanco\(db, clientId\)/.test(bs) && /lerLivroDoBalanco\(db, clientId!, \{ detalhe: true \}\)/.test(det)
      && !/from\('bank_transactions'\)|from\('bank_accounts'\)/.test(bs + det),
      'conta inativa some de um balanco em que tinha saldo; a referencia de saldo pode ser posterior a data; plano so ativo diverge do P&L')
    confere('O lancamento manual nao entra na referencia do banco',
      /ORIGENS_FORA_DO_BANCO: readonly string\[\] = \['manual', \.\.\.ORIGENS_DE_PASSAGEM\]/.test(bal),
      'o cheque nao compensado seria engolido pelo saldo de abertura')
    const tipo = semComentarios('lib/tipo-de-conta.ts') || '', conc = semComentarios('lib/conciliacao-bancaria.ts') || ''
    confere('Cartao: uma definicao so, que aceita os dois tipos, e a importacao grava credit_card',
      /return t === 'credit_card' \|\| t === 'credit'/.test(tipo)
      && /import \{ ehCartao \} from '\.\/tipo-de-conta\.ts'/.test(bal) && /import \{ ehCartao \} from '\.\/tipo-de-conta\.ts'/.test(conc)
      && !/function ehCartao/.test(bal + conc)
      && /\? 'credit_card' : 'checking'/.test(qb) && !/\? 'credit' : 'checking'/.test(qb),
      "conta 'credit' entra no balanco e no fluxo de caixa como dinheiro em banco; duas definicoes de cartao discordam")
    // Decisao do socio (11/2026): sem linha de Opening Balance Equity nem de
    // Transfers in Transit. Os dois compoem o Retained Earnings -- tirar a
    // linha sem levar o valor deixaria o Balanco sem fechar.
    confere('O Balanco nao mostra saldo de abertura nem transferencia em transito em linha propria',
      !/'Transfers in Transit'|'Opening Balance Equity'|emTransito/.test(bs)
      && /const ativo = soma\(bancos\) \+ semContaValor \+ soma\(outrosAtivos\)/.test(bal),
      'decisao do socio: os dois compoem o Retained Earnings')
    confere('O Retained Earnings soma as quatro partes', /const lucrosAcumulados = composicaoDosLucros\.resultadoAnterior \+ composicaoDosLucros\.contaDoPlano\s*\+ composicaoDosLucros\.saldoDeAbertura \+ composicaoDosLucros\.transferenciasSemPar/.test(bal),
      'parte que fica de fora some do Balanco, e ele deixa de fechar')
    confere('As notas da equipe mostram de que se compoe o Retained Earnings', /const k = b\.composicaoDosLucros/.test(bs) && /frases\.push\(`Retained Earnings \(/.test(bs)
      && /'Saldo de abertura'/.test(bs),
      'saldo de abertura alto ou transferencia sem par ficariam invisiveis -- sao o sinal de historico faltando ou conta em dobro')
    // O Balanco de 31/12/2025 partia do saldo de HOJE do banco e desfazia 2026:
    // o CD da Activation Church deu $701,984.92 num dia e $603,975.47 dois dias
    // depois, para a MESMA data. Saldo so da data do Balanco ou de antes.
    confere('O Balanco so usa saldo da data ou de antes', /export function escolherReferencia[\s\S]{0,300}?if \(r\.data > corte\) continue/.test(bal)
      && /const ref = escolherReferencia\(refs, corte\)\s*\n\s*const abertura = ref \? aberturaPela\(ref\) : 0/.test(bal),
      'o Balanco de um periodo fechado mudaria com o saldo de hoje do banco')
    confere('A estimativa pelo saldo posterior so vai para as notas da equipe', /seria \$\{valorDoTotal\(sinal\(c\.estimativa\.saldo\)\)\}/.test(bs)
      && /c\.estimativa && c\.estimativa\.saldo !== 0/.test(bs),
      'sem a estimativa, a conta sem saldo ate a data some do Balanco sem a equipe saber quanto conferir')
    // O cartao da Capital One (90 dias no Plaid) sumiu do Balanco de 2025 e o
    // aviso so estava no fim da pagina: parecia defeito. O aviso vai no TOPO.
    confere('A conta fora do Balanco e apontada no topo da tela', /const sem = contasSemSaldoNaData\(b\)/.test(bs)
      && /Não aparecem neste Balanço, por falta de saldo em/.test(bs) && /have not been confirmed yet/.test(bs)
      && dem.indexOf('${avisos.length ? `<div class="so-tela topo"><div class="avisos">${avisos.map(') > 0
      && dem.indexOf('${avisos.length ? `<div class="so-tela topo"><div class="avisos">${avisos.map(') < dem.indexOf('<div class="folha">')
      && dem.indexOf('avisos.map(', dem.indexOf('<div class="folha">')) < 0,
      'a conta some do demonstrativo e quem abre o relatorio acha que o sistema perdeu a conta')
    // Na fatura a divida e positiva; o livro grava compra negativa. Sem converter,
    // o cartao sem lancamento no mes fechava com o saldo invertido.
    const rec = semComentarios('components/ReconcileTab.tsx') || ''
    confere('A conciliacao de cartao recebe o saldo como na fatura', /return ehCartao\(tipoDaConta\) \? -1 : 1/.test(conc)
      && /const sinal = sinalDoExtrato\(/.test(rec)
      && /beginningBalance: sinal \* \(Number\(beginning\) \|\| 0\)/.test(rec) && /endingBalance: sinal \* \(Number\(ending\) \|\| 0\)/.test(rec)
      && /apurarConciliacao\(\{ saldoInicial: sinal \* \(Number\(beginning\) \|\| 0\), saldoFinal: sinal \* \(Number\(ending\) \|\| 0\)/.test(rec)
      && /setBeginning\(String\(sinal \* Number\(d\.saldoInicialSugerido/.test(rec),
      'o saldo do cartao digitado como na fatura sairia com a divida invertida no Balanco')
    // O habito antigo (cartao so fechava com saldo NEGATIVO) num mes sem lancamento ainda
    // fecha — inicial = final — e gravaria a divida ao contrario. A diferenca nao pega; o aviso pega.
    confere('Saldo de cartao digitado negativo e avisado na conciliacao',
      /\{sinal < 0 && \(Number\(beginning\) < 0 \|\| Number\(ending\) < 0\) && \([\s\S]{0,400}?é <b>crédito<\/b> a favor do cliente[\s\S]{0,300}?faz o Balanço ler o cartão como dinheiro/.test(rec),
      'quem digitasse a divida do cartao negativa, como antes, gravaria o cartao como dinheiro no Balanco sem aviso')
    // Lista vazia sem explicacao e afirmacao falsa: a Activated Youth tinha 80
    // lancamentos e a tela dizia "Nenhum lancamento aprovado nesta conta" — a
    // equipe concluiu que nao houve movimento. Tres causas dao a mesma lista vazia.
    const rotConc = semComentarios('app/api/bookkeeping/reconciliation/route.ts') || ''
    confere('A lista vazia da conciliacao diz por que',
      /export function explicacaoDaListaVazia\(/.test(conc)
      && /if \(!elegiveis\.length\) \{\s*const vazia = await porQueVazia\(/.test(rotConc)
      && /\.not\('reconciliation_id', 'is', null\)/.test(rotConc) && /\.eq\('status', 'excluded'\)/.test(rotConc)
      && /if \(vazia\.error\) return NextResponse\.json/.test(rotConc)
      && /pendentesNaoAprovados,\s*composicao,/.test(rotConc)
      // O caso REAL da Activated Youth: a data era anterior ao primeiro lancamento da conta.
      && /\.gt\('tx_date', statementDate\)/.test(rotConc) && /if \(depois\.error\) return/.test(rotConc)
      && /primeiroDepois: vazia\.primeiroDepois/.test(rotConc)
      && /if \(!itens\.length && c\.primeiroDepois\)/.test(conc)
      && /setComposicao\(d\.composicao \?/.test(rec)
      && /explicacaoDaListaVazia\(composicao\.c, composicao\.data\)/.test(rec)
      && !/Nenhum lançamento aprovado nesta conta até a data informada/.test(rec),
      'a conciliacao diria "nenhum lancamento" numa conta com movimento, e a equipe concluiria que nao houve movimento')
  }
}

titulo('FATURA DE CARTAO IMPORTADA: O SINAL DO LIVRO, DECIDIDO EM CODIGO')
// O pagamento da fatura da Discover entrava como SAIDA: a importacao de PDF
// deixava o sinal com a IA, sob a regra de conta bancaria ("payments:
// NEGATIVE"), e a conta saia do nome que a IA lia no PDF (criava outra conta,
// e o tipo vinha de um regex no nome). O CSV de coluna unica "Amount" entrava
// como estava: emissor que imprime compra positiva invertia a fatura inteira.
{
  const semComent = t => t.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
  const ler = a => existsSync(join(raiz, a)) ? semComent(readFileSync(join(raiz, a), 'utf8')) : ''
  const confere = (nome, cond, porque) => cond ? ok(nome) : falta(nome, porque)
  const sinal = ler('lib/sinal-de-cartao.ts'), pdf = ler('app/api/bookkeeping/extract/route.ts')
  const csv = ler('app/api/bookkeeping/import-csv/route.ts'), tela = ler('components/BookkeepingTab.tsx')
  // "Pagamento no cartao" e UMA definicao: o texto do motor e o da regra do sinal.
  const literal = (sinal.match(/export const PAGAMENTO_NO_CARTAO = (\/[^\n]+\/i)\s*$/m) || [])[1]
  const motor = ['lib/apply-rules.ts', 'app/api/bookkeeping/categorize/route.ts']
  confere('Pagamento no cartao: o mesmo texto no motor e na regra do sinal',
    !!literal && motor.every(a => ler(a).includes(literal + '.test(desc)')),
    'a importacao e o motor discordariam do que e pagamento da fatura')
  confere('A regra do sinal vira o GRUPO que soma ao contrario do livro',
    /const inverteuPagamentos = somaPag < 0/.test(sinal) && /const inverteuResto = somaResto > 0/.test(sinal),
    'pagamento entraria como saida, ou a compra como entrada')
  confere('PDF: a conta vem da tela e e do cliente do documento -- nao do nome lido pela IA',
    /acc\.client_id !== doc\.client_id/.test(pdf) && /Escolha em qual conta importar este extrato/.test(pdf)
    && !/account_hint\?\.trim\(\)/.test(pdf) && !/onConflict: 'client_id,name'/.test(pdf),
    'nome diferente do cadastrado criaria outra conta, e o tipo sairia de um regex no nome')
  confere('PDF: no cartao a IA copia o valor como impresso, e o sinal do livro e posto em codigo',
    /text: instrucoesDoExtrato\(cartao\)/.test(pdf) && /copy each value with its sign EXACTLY as the statement prints it/.test(pdf)
    && /const acerto = cartao \? sinaisDoCartao\(naJanela/.test(pdf) && /const lancamentos = acerto \? acerto\.linhas : naJanela/.test(pdf),
    'o pagamento da fatura entraria como saida (regra de banco: payments NEGATIVE)')
  confere('PDF: recorte de periodo antes de gravar',
    /const naJanela = txs\.filter\(t => \(!from \|\| t\.date >= from\) && \(!to \|\| t\.date <= to\)\)/.test(pdf),
    'o mes que o banco conectado ja trouxe entraria de novo, com outra descricao')
  confere('CSV: conta de cartao tem o sinal do livro, e conta nova diz o tipo',
    /const acerto = cartao \? sinaisDoCartao\(parsed\) : null/.test(csv) && /acc\.client_id !== clientId/.test(csv)
    && /type: accountType/.test(csv) && !/type: 'checking' \}/.test(csv) && !/onConflict: 'client_id,name'/.test(csv),
    'Discover/Amex em CSV entrariam com a fatura inteira invertida; o upsert por nome regravaria o tipo de uma conta')
  confere('A tela manda a conta escolhida, o tipo da conta nova e refaz a previa do CSV pela conta',
    /corpo\.accountId = pdfConta/.test(tela) && /corpo\.novaConta = \{ name: pdfNovaNome\.trim\(\), type: pdfNovaTipo \}/.test(tela)
    && /fd\.append\('accountType', csvNewTipo\)/.test(tela) && /\}, \[csvFile, csvAcc, csvNewTipo, clientId\]\)/.test(tela),
    'a rota recusaria sem conta, ou a previa mostraria um sinal diferente do que entra')
}

titulo('CONTA DA TRANSFERENCIA E CONTA DA LINHA DO BANKING')
// "O arquivo e da conta 3089 e o sistema nao reconhece as transferencias": o
// Cambridge Savings Bank escreve a outra ponta com UM X colado ("Inc X2401"),
// e o motor exigia dois (XX1741). A expressao mora em lib/conta-citada.ts,
// que tem o teste; o motor a repete nas duas copias (unificar o motor e
// divida aceita), e o texto tem de ser o MESMO -- senao o teste confere uma
// expressao e o motor roda outra. Ancora perdida e FALHA.
{
  const semComent = t => t.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
  const ler = a => existsSync(join(raiz, a)) ? semComent(readFileSync(join(raiz, a), 'utf8')) : ''
  const confere = (nome, cond, porque) => cond ? ok(nome) : falta(nome, porque)
  const literal = (ler('lib/conta-citada.ts').match(/^export const CONTA_CITADA = (\/[^\n]+\/gi)\s*$/m) || [])[1]
  confere('Conta citada: lib/conta-citada.ts exporta a expressao (ancora)', !!literal,
    'sem ela, a conferencia das copias do motor nao confere nada')
  for (const a of ['lib/apply-rules.ts', 'app/api/bookkeeping/categorize/route.ts']) {
    const linhas = ler(a).split('\n').filter(l => /const re = \//.test(l) && /\(\\d\{4\}\)\(\?!\\d\)/.test(l))
    confere(`Conta citada: ${a} usa a expressao do modulo, e so ela`,
      !!literal && linhas.length === 1 && linhas[0].trim() === `const re = ${literal}`,
      'o teste conferiria uma expressao e o motor rodaria outra (o X do Cambridge Savings voltaria a passar em branco)')
  }
  // Conta inativa e conta JUNTADA a outra (o unico caminho que desativa): vazia,
  // com o nome de antes. O motor a lia, e os 4 digitos dela empatavam com os da
  // conta certa -- com duas contas no mesmo final, a transferencia nao se decidia.
  for (const a of ['lib/apply-rules.ts', 'app/api/bookkeeping/categorize/route.ts']) {
    const corpo = ler(a)
    confere(`Motor sem as contas juntadas (inativas): ${a}`,
      /\.select\('id, name, type, account_hint, active'\)\.eq\('client_id', clientId\)/.test(corpo)
      && /const contasCli = \(contasLidas \|\| \[\]\)\.filter\(\(a: any\) => a\.active !== false\)/.test(corpo),
      'a conta juntada, vazia e com o nome de antes, empataria com a certa e o motor nao decidiria a transferencia')
  }
  // A linha cinza embaixo da descricao era o account_hint do LANCAMENTO, o rotulo
  // gravado na importacao, que nao acompanha renomear nem juntar: na 3089 cada
  // linha seguia dizendo 1741. Agora e o nome de hoje da conta (account_id).
  const tela = ler('components/BookkeepingTab.tsx')
  confere('Banking: embaixo da descricao vai a conta de hoje (contaNaLinha), nao o rotulo da importacao',
    /const conta = contaNaLinha\(t, accounts, accountFilter\)/.test(tela) && !/\{t\.account_hint\}/.test(tela),
    'a linha diria a conta do dia da importacao: renomeada ou juntada, a 3089 seguia dizendo 1741')
}

titulo('JUNTAR CONTAS BANCARIAS: TUDO VAI JUNTO, A ORIGEM SAI DAS LISTAS')
// "Mover todos os lancamentos para outra conta" trocava so a conta dos
// lancamentos: a origem ficava ATIVA e com a conciliacao, que seguia dando a
// ela o saldo do extrato no Balanco -- as duas "Bank of America 8301" da
// Activation Church seguiram no demonstrativo depois de "migradas", com o
// mesmo dinheiro somado no destino. E a trilha era gravada depois, com o erro
// descartado.
{
  const semComent = t => t.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
  const ler = a => existsSync(join(raiz, a)) ? semComent(readFileSync(join(raiz, a), 'utf8')) : ''
  const lerSql = a => existsSync(join(raiz, a))
    ? readFileSync(join(raiz, a), 'utf8').split('\n').filter(l => !/^\s*--/.test(l)).join('\n') : ''
  const confere = (nome, cond, porque) => cond ? ok(nome) : falta(nome, porque)
  const rota = ler('app/api/bookkeeping/accounts/route.ts'), tela = ler('components/BookkeepingTab.tsx')
  const fn = lerSql('sql/juntar-contas-funcao-v1.sql'), trilha = lerSql('sql/juntar-contas-v1.sql')
  const ordem = ler('scripts/ordem-das-migracoes.mjs')
  if ([rota, tela, fn, trilha, ordem].some(x => !x)) {
    falta('Ancoras da juncao de contas', 'arquivo inexistente -- ancora perdida e FALHA')
  } else {
    confere('A rota junta pela funcao do banco, sem trocar account_id ela mesma',
      /db\.rpc\('juntar_contas_bancarias'/.test(rota) && !/from\('bank_transactions'\)[\s\S]{0,120}?\.update\(/.test(rota),
      'trocar so a conta dos lancamentos deixa a origem ativa e com a conciliacao')
    confere('A funcao leva as conciliacoes junto com os lancamentos',
      /update bank_reconciliations set account_id = p_destino[^;]*where account_id = p_origem/.test(fn)
      && /update bank_transactions set account_id = p_destino[^;]*where account_id = p_origem/.test(fn),
      'a conciliacao que fica na origem vira o saldo dela no Balanco -- o mesmo dinheiro conta duas vezes')
    confere('A funcao desativa a origem, sem apagar',
      /update bank_accounts set active = false where id = p_origem/.test(fn) && !/delete from bank_accounts/i.test(fn),
      'a conta vazia seguiria nas listas e no seletor da importacao')
    confere('A trilha da juncao entra na mesma transacao',
      /insert into bank_account_audit[\s\S]{0,400}?'transactions_moved'/.test(fn),
      'juntar sem rastro (principio 2)')
    confere('A origem que recebe do Plaid e recusada',
      /if v_saldo_em is not null and exists \([\s\S]{0,300}?plaid_items[\s\S]{0,200}?'disconnected'[\s\S]{0,400}?'origem_no_plaid'/.test(fn),
      'a sincronizacao acha a conta pelo NOME e a encheria de novo')
    confere('As duas contas sao travadas na ordem do id',
      /perform 1 from bank_accounts where id in \(p_origem, p_destino\) order by id for update/.test(fn),
      'duas juncoes cruzadas ao mesmo tempo se travariam')
    confere('A funcao e fechada para o navegador',
      /revoke all on function public\.juntar_contas_bancarias\([^)]*\) from public, anon, authenticated/.test(fn),
      'qualquer um com a anon key juntaria contas')
    confere('A funcao nao atribui variavel por consulta (o pacote do SQL Editor junta tabela e funcao)',
      !/\bselect\b[^;]*\binto\b/is.test(fn),
      'o detector de RLS do SQL Editor le a variavel como tabela criada e reescreve o script')
    confere('A trilha da edicao vem ANTES e o erro dela e conferido',
      !/\.then\(\(\) => null, \(\) => null\)/.test(rota)
      && /const errTrilha = await registrar\('account_edited'[\s\S]{0,400}?if \(errTrilha\)[\s\S]{0,600}?from\('bank_accounts'\)\s*\.update\(upd\)/.test(rota),
      'edicao de conta sem rastro garantido (principio 2)')
    confere('A tela avisa, antes de juntar, que a origem sai das listas e leva as conciliacoes',
      (tela.match(/avisoAntesDeJuntar\(editAcc\.name/g) || []).length === 2,
      'quem junta nao saberia que a conta sai das listas -- o aviso e a confirmacao usam o texto do modulo')
    confere('O seletor de ano do Banking sempre tem o ano escolhido',
      /const years = \(Array\.from\(new Set\(\[[\s\S]{0,300}?\.\.\.\(year === 'all' \? \[\] : \[year\]\)/.test(tela),
      'sem lancamento no ano corrente, o seletor mostrava "Todos os anos" com a tela filtrando o ano corrente')
    confere('A funcao roda depois da trilha (ordem declarada)',
      /'sql\/juntar-contas-funcao-v1\.sql':\s*\['sql\/juntar-contas-v1\.sql'\]/.test(ordem),
      "na ordem alfabetica a funcao ('f') rodaria antes da trilha ('v')")
  }
}

titulo('IMPORTAR EXTRATO: A CONTA E ESCOLHIDA, E CONTA NOVA NAO REPETE O FINAL')
// A Activation Church ficou com TRES cartoes 2493 e duas contas 8301: o PDF
// criava a conta pelo nome que a IA lia, o CSV abria em "nova conta" e o
// QuickBooks em "criar conta" -- quem nao mexia no seletor ganhava mais um
// cartao. A unica trava era o nome IDENTICO, que "Discover ...2493" passa ao
// lado de "Capital One Discover it ...2493".
{
  const semComent = t => t.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
  const ler = a => existsSync(join(raiz, a)) ? semComent(readFileSync(join(raiz, a), 'utf8')) : ''
  const confere = (nome, cond, porque) => cond ? ok(nome) : falta(nome, porque)
  const mod = ler('lib/final-da-conta.ts'), tela = ler('components/BookkeepingTab.tsx')
  const pdf = ler('app/api/bookkeeping/extract/route.ts'), csv = ler('app/api/bookkeeping/import-csv/route.ts')
  const qb = ler('app/api/bookkeeping/import-quickbooks/route.ts')
  if ([mod, tela, pdf, csv, qb].some(x => !x)) {
    falta('Ancoras da escolha da conta na importacao', 'arquivo inexistente -- ancora perdida e FALHA')
  } else {
    // As tres portas que criam conta passam pela MESMA decisao, antes do insert.
    for (const [nome, t, insert] of [
      ['PDF', pdf, /from\('bank_accounts'\)\s*\.insert\(/],
      ['CSV', csv, /from\('bank_accounts'\)\s*\.insert\(/],
      ['QuickBooks', qb, /from\('bank_accounts'\)\.insert\(/],
    ]) {
      const iDec = t.search(/decidirContaNova\(/), iIns = t.search(insert)
      confere(`${nome}: conta nova passa por decidirContaNova antes de nascer`,
        iDec > 0 && iIns > 0 && iDec < iIns && /if \(decisao\.ok === false\)/.test(t),
        'nome diferente com o mesmo final criaria a mesma conta de novo')
    }
    confere('QuickBooks: nada de upsert por nome (regravava o tipo e criava sem perguntar)',
      !/onConflict: 'client_id,name'/.test(qb), 'o upsert criava a conta que so tinha o nome diferente')
    confere('QuickBooks: a conta escolhida e deste cliente e ativa',
      /const escolhida = contasDoCliente\.find\(c => c\.id === e\.accountId\)[\s\S]{0,200}?if \(!escolhida\)[\s\S]{0,400}?escolhida\.active === false/.test(qb),
      'um id de conta de outro cliente misturaria os livros')
    confere('CSV: importar exige a conta',
      /if \(!preview && !accountId && !accountName\)/.test(csv), 'os lancamentos entravam sem conta (Transactions Without a Bank Account)')
    confere('O final e o ULTIMO grupo de exatamente 4 digitos, sem lookbehind',
      /function finalDaConta\(nome: unknown\): string \| null \{\s*const gs = gruposDeQuatro\(nome\)\s*return gs\.length \? gs\[gs\.length - 1\] : null/.test(mod)
      && !/\(\?<[!=]/.test(mod),
      'navegador antigo nao conhece lookbehind e a tela inteira deixaria de carregar')
    confere('Nenhum seletor abre em "conta nova": o vazio e "escolher a conta"',
      ['csvAcc', 'e.accountId', 'pdfConta'].every(v => new RegExp(`<select value=\\{${v.replace('.', '\\.')}\\}[\\s\\S]{0,250}?<option value="">— escolher a conta —</option>`).test(tela))
      && !/<option value="">— nova conta —<\/option>/.test(tela) && !/<option value="">— criar conta/.test(tela),
      'quem nao mexe no seletor ganhava mais um cartao')
    confere('PDF e CSV escolhem a conta que o nome do arquivo cita',
      /const sug = contaPeloArquivo\(nome, accounts\)/.test(tela) && /const sugCsv = contaPeloArquivo\(f\.name, accounts\)/.test(tela),
      'o final no nome do arquivo ("...-2493.pdf") ficava sem uso')
    confere('QuickBooks liga cada conta a de mesmo nome ou a unica com o mesmo final',
      /const sugerida = mesmoNome \? mesmoNome\.id : iguais\.length === 1 \? iguais\[0\]\.id : ''/.test(tela),
      'o padrao era criar conta nova')
    confere('A confirmacao de "outra conta" so sai da caixa marcada',
      /if \(pdfConta === NOVA_CONTA && pdfOutraConta\) corpo\.outraContaComMesmoFinal = true/.test(tela)
      && /if \(csvOutraConta\) fd\.append\('outraContaComMesmoFinal', 'true'\)/.test(tela)
      && /outraConta: e\.outraConta \}/.test(tela),
      'a rota recusa; mandar a confirmacao sempre desligaria a trava')
    confere('Os botoes de importar esperam a decisao do mesmo final',
      /const pronto = !!pdfConta && \(pdfConta !== NOVA_CONTA \|\| \(!!pdfNovaNome\.trim\(\) && \(!iguaisPdf\.length \|\| pdfOutraConta\)\)\)/.test(tela)
      && /disabled=\{csvBusy \|\| !csvPronto\}/.test(tela) && /\|\| qbFaltaDecidir\}/.test(tela),
      'importar passaria direto pela trava da tela')
    confere('O Banking aponta as contas com o mesmo final',
      /const gruposDobrados = gruposComOMesmoFinal\(accounts\)/.test(tela) && /\{gruposDobrados\.length > 0 && \(/.test(tela),
      'conta em dobro so aparecia no Balanco, somando duas vezes')
  }
}

titulo('BALANCO: O MANUAL CONCILIADO ESTA DENTRO DO SALDO CONCILIADO')
// A Braintree da Activation Church, conciliada em 12/31/2025 com $34,251.62,
// saia no Balanco com $5,437.03: todo lancamento MANUAL era somado por cima do
// saldo conciliado, inclusive o digitado para a conciliacao fechar e marcado
// nela -- que estava no extrato e ja estava dentro do saldo.
{
  const semComent = t => t.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
  const ler = a => existsSync(join(raiz, a)) ? semComent(readFileSync(join(raiz, a), 'utf8')) : ''
  const confere = (nome, cond, porque) => cond ? ok(nome) : falta(nome, porque)
  const bal = ler('lib/balanco.ts'), rota = ler('app/api/bookkeeping/balance-sheet/route.ts'), leitor = ler('lib/balanco-servidor.ts')
  if (!bal || !rota || !leitor) {
    falta('Ancoras do manual conciliado no Balanco', 'arquivo inexistente -- ancora perdida e FALHA')
  } else {
    confere('Conciliado = conciliacao CONCLUIDA, pela data em que fechou',
      /if \(String\(c\.status \?\? ''\) === 'completed' && c\.id != null && DATA\.test\(d\)\) conciliadaEm\.set\(String\(c\.id\), d\)/.test(bal),
      'em andamento ou sem data contaria como compensado')
    confere('O manual conciliado ate a data da referencia sai da abertura como o do banco',
      /const noBancoAte = \(l: LancamentoDoBalanco, data: string\): boolean => \{\s*if \(doBanco\(l\)\) return true[\s\S]{0,200}?return em !== undefined && em <= data/.test(bal)
      && /const aberturaPela = \(r: Referencia\) => r\.saldo - ls\.filter\(l => dia\(l\.tx_date\) <= r\.data && noBancoAte\(l, r\.data\)\)/.test(bal),
      'o manual marcado na conciliacao seria somado de novo por cima do saldo conciliado')
    confere('A rota do Balanco le a conciliacao de cada lancamento',
      /export const COLUNAS_DO_BALANCO = 'account_id, tx_date, amount, balance, category, status, source, reconciliation_id'/.test(leitor)
      && /\.select\(o\.detalhe \? `\$\{COLUNAS_DO_BALANCO\}, \$\{COLUNAS_DO_DETALHE\}` : COLUNAS_DO_BALANCO\)/.test(leitor)
      && /lerLivroDoBalanco\(db, clientId\)/.test(rota),
      'sem reconciliation_id o manual conciliado nunca e reconhecido')
  }
}

titulo('FATURA PELO ID: UMA REGRA NAS TRES PORTAS (EDITAR, IMPRIMIR, PARCELAMENTOS)')
// A lista de faturas e do dia e de quem emitiu (decidirConsulta), e o ?id= da
// rota de faturas respeitava o mesmo alcance -- mas a IMPRESSAO
// (/api/billing/print) nao conferia nada alem de "e da equipe": com o id,
// imprimia-se qualquer fatura da carteira, inclusive a de empresa que o
// assistente nao pode abrir, e o nome do cliente (digitado por ele no
// convite) ia cru para o HTML. O pedido do socio -- abrir a fatura parcelada
// pela aba Parcelamentos -- passa por essa porta; ela tem de ser a mesma.
{
  const semComent = t => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
  const ler = a => existsSync(join(raiz, a)) ? semComent(readFileSync(join(raiz, a), 'utf8')) : ''
  const confere = (nome, cond, porque) => cond ? ok(nome) : falta(nome, porque)
  const regra = ler('lib/escopo-faturas.ts'), servidor = ler('lib/escopo-faturas-servidor.ts')
  const faturas = ler('app/api/billing/invoices/route.ts'), impr = ler('app/api/billing/print/route.ts')
  const parc = ler('app/api/billing/installment-plan/route.ts'), tela = ler('app/dashboard/billing/page.tsx')
  if (!regra || !servidor || !faturas || !impr || !parc || !tela) {
    falta('Ancoras da fatura pelo id', 'arquivo inexistente -- ancora perdida e FALHA')
  } else {
    confere('Abrir uma fatura e UMA regra (socio; a propria; verTodasFaturas; janela viva)',
      /export function podeAbrirFatura\(quem: QuemConsulta, fatura: \{ created_by\?: unknown \}\): boolean \{\s*if \(quem\.nivel === 'owner'\) return true\s*if \(fatura\.created_by != null && String\(fatura\.created_by\) === quem\.userId\) return true\s*return quem\.verTodas \|\| quem\.autorizado\s*\}/.test(regra),
      'a regra de abrir a fatura mudou de forma -- confira com a da lista (decidirConsulta)')
    confere('A rota de faturas usa a regra (sem o if solto)',
      /if \(!podeAbrirFatura\(quem, doc\)\)/.test(faturas) && !/doc\.created_by === auth\.userId/.test(faturas),
      'duas definicoes de "pode abrir" divergem na primeira mudanca')
    // A impressao confere o cliente e a fatura ANTES de ler itens e pagamentos.
    const iCliente = impr.indexOf('if (!(await canAccessClient(auth, inv.client_id)))')
    const iQuem = impr.indexOf('const quem = await quemConsulta(db, auth.userId, perms)')
    const iRegra = impr.indexOf('if (!podeAbrirFatura(quem, inv))')
    const iLe = impr.indexOf("db.from('invoice_items')")
    confere('A impressao confere o cliente e o alcance da fatura antes de ler o resto',
      iCliente > 0 && iQuem > iCliente && iRegra > iQuem && iLe > iRegra,
      'com o id, a equipe inteira imprimiria qualquer fatura da carteira, com os pagamentos do cliente')
    confere('A aba Parcelamentos recebe pronto se a fatura abre, pela MESMA regra',
      /invoices!invoice_id\(number, total, paid_total, status, created_by\)/.test(parc)
      && /podeAbrirFatura: !!p\.invoice_id && !!p\.invoices && podeAbrirFatura\(quem, \{ created_by: p\.invoices\.created_by \}\)/.test(parc)
      && /const quem = await quemConsulta\(db, auth\.userId, perms\)/.test(parc),
      'a tela adivinharia quem abre a fatura -- e erraria para o lado do 403')
    const links = tela.split('\n').filter(l => /\/api\/billing\/print\?id=\$\{pl\./.test(l))
    confere('A tela so desenha o link da fatura parcelada para quem a impressao deixa',
      links.length === 1 && /\{pl\.podeAbrirFatura \? \(\s*<button onClick=\{\(\) => window\.open\(`\/api\/billing\/print\?id=\$\{pl\.invoice_id\}&volta=parcelamentos`/.test(tela),
      'link para quem a rota recusa e botao que leva a uma pagina de erro')
    confere('O que falta pagar e o saldo da fatura, decidido no servidor',
      /faltaPagar: p\.invoice_id && p\.invoices \? round2\(Number\(p\.invoices\.total\) - Number\(p\.invoices\.paid_total\)\) : null/.test(parc)
      && /\{pl\.faltaPagar == null \? '—' : money\(pl\.faltaPagar\)\}/.test(tela)
      && /<td colspan="2">Falta pagar<\/td>\s*<td class="num">\$\{money\(Math\.max\(saldo, 0\)\)\}<\/td>/.test(impr),
      'a tela recalculando o saldo diverge do impresso')
    // A janela de consulta e lida num lugar so (a rota /consulta e a dona dela).
    const lemJanela = []
    for (const dir of ['app', 'lib']) for (const arq of arquivos(join(raiz, dir), ['.ts', '.tsx'])) {
      const t = semComent(readFileSync(arq, 'utf8'))
      if (/from\('invoice_query_audit'\)[\s\S]{0,200}?\.gt\('expira_em'/.test(t)) lemJanela.push(rel(arq))
    }
    const fora = lemJanela.filter(a => !['lib/escopo-faturas-servidor.ts', 'app/api/billing/consulta/route.ts'].includes(a))
    confere('A janela de consulta e lida num lugar so',
      lemJanela.includes('lib/escopo-faturas-servidor.ts') && fora.length === 0
      && /quemConsulta\(db, auth\.userId, perms\)/.test(faturas),
      fora.length ? `leitura propria da janela em: ${fora.join(', ')}` : 'ancora perdida: a leitura da janela saiu do helper')
    // A impressao escapa o que vem do banco: toda interpolacao e de uma lista
    // FECHADA do que e seguro (escapado, numero formatado, constante, bloco
    // montado aqui). Interpolacao nova fora da lista FALHA -- e quem a poe
    // decide se ela e segura, em vez de descobrir no navegador do socio.
    const SEGURO = [/^escaparHtml\(/, /^money\(/, /^dataUS\(/, /^Number\(/, /^FIRM\.(name|logo|address|phone|email|site)$/,
      /^(META_RELATORIO|barra\.css|barra\.html|carimbo|blocoParcelas|blocoPagamentos|contato|abertas)$/,
      /^linhasItens \|\| '/, /^endereco \? endereco \+ '<br>' : ''$/, /^SITUACAO_DA_PARCELA\[String\(p\.status\)\] \|\| 'a vencer'$/,
      /^\w+( > \d+)? \? '[^'$]*' : '[^'$]*'$/,
      // as partes da data, dentro do escaparHtml de dataUS; e as mensagens de
      // erro, que saem como texto puro (nao HTML)
      /^(m|dia|y|errInv\.message|oque|err\.message)$/]
    const crus = [...impr.matchAll(/\$\{([^{}]*)\}/g)].map(m => m[1].trim()).filter(e => !SEGURO.some(r => r.test(e)))
    confere('A impressao da fatura escapa tudo o que vem do banco',
      crus.length === 0 && /return escaparHtml\(`\$\{m\}\/\$\{dia\}\/\$\{y\}`\)/.test(impr)
      && /\.filter\(Boolean\)\.map\(escaparHtml\)\.join\('<br>'\)/.test(impr) && /const contato = escaparHtml\(/.test(impr),
      crus.length ? `interpolacao fora da lista: ${crus.join(' | ')}` : 'a data, o endereco ou o contato deixaram de passar por escaparHtml')
  }
}

titulo('BALANCO CLICAVEL: O DETALHE E A MESMA CONTA, SO PARA SOCIO E GERENTE')
// Decisao do socio (11/2026): cada linha do Balanco abre os lancamentos que a
// compoem, e so para o socio e o gerente. O pedido veio de "Transactions
// Awaiting Review -2,698.18" com o Banking dizendo "Para revisar: 0": as duas
// telas contam coisas diferentes (o Banking, o ano escolhido e as contas
// ativas; o Balanco, tudo ate a data) e nao havia como ver QUAIS eram.
// O detalhe precisa ser a MESMA conta do Balanco -- senao mostra um numero
// que o Balanco nao diz --, e a trava e da ROTA, por nivel.
{
  const semComent = t => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
  const ler = a => existsSync(join(raiz, a)) ? semComent(readFileSync(join(raiz, a), 'utf8')) : ''
  const confere = (nome, cond, porque) => cond ? ok(nome) : falta(nome, porque)
  const bal = ler('lib/balanco.ts'), mod = ler('lib/balanco-detalhe.ts'), leitor = ler('lib/balanco-servidor.ts')
  const bs = ler('app/api/bookkeeping/balance-sheet/route.ts'), det = ler('app/api/bookkeeping/balance-sheet/detalhe/route.ts')
  const manual = ler('app/api/bookkeeping/manual-entry/route.ts')
  if (!bal || !mod || !leitor || !bs || !det || !manual) {
    falta('Ancoras do Balanco clicavel', 'arquivo inexistente -- ancora perdida e FALHA')
  } else {
    // O corpo de uma funcao exportada: ate a proxima exportacao.
    const corpoDe = (t, nome) => {
      const i = t.indexOf(`export function ${nome}`)
      if (i < 0) return ''
      const j = t.indexOf('\nexport ', i + 10)
      return t.slice(i, j < 0 ? t.length : j)
    }
    const montar = corpoDe(bal, 'montarBalanco'), detalhar = corpoDe(bal, 'detalharLinha')
    confere('O detalhe e o Balanco saem da MESMA preparacao e da MESMA destinoNoBalanco',
      /prepararLivro\(e\)/.test(montar) && /prepararLivro\(e\)/.test(detalhar)
      && /destinoNoBalanco\(l, e\.plano, inicio\)/.test(montar) && /destinoNoBalanco\(l, e\.plano, inicio\)/.test(detalhar)
      && !/ladoNoBalanco\(|STATUS_DO_LIVRO|STATUS_FORA|aberturaPela/.test(montar + detalhar),
      'a classificacao copiada para o detalhe diverge do Balanco na primeira mudanca')
    confere('O pareamento das transferencias nao muda o total (a ponta sem par vale o liquido de TODOS)',
      /valor: somaDe\(movimentos\.map\(item\(1\)\)\), pareados: pares\.pareados/.test(detalhar)
      && /if \(p\.itens \|\| p\.subtotais \|\| p\.chave === 'referencia'\)|\(p\.itens \|\| p\.subtotais \|\| p\.chave === 'referencia'\)/.test(bal),
      'o total da ponta sem par dependeria de uma heuristica de exibicao')
    // A rota do detalhe: quem chama, o nivel, o cliente -- ANTES de ler o livro.
    const iAuth = det.indexOf('await getAuth()'), iStaff = det.indexOf('if (!auth?.isStaff) return pagina(403')
    const iNivel = det.indexOf('if (!podeDetalharBalanco(await getStaffLevel(auth.userId)))')
    const iCliente = det.indexOf('if (!(await canAccessClient(auth, clientId!)))'), iLe = det.indexOf('lerLivroDoBalanco(')
    confere('O detalhe so abre para socio e gerente, com acesso ao cliente, e confere antes de ler',
      iAuth >= 0 && iStaff > iAuth && iNivel > iStaff && iCliente > iNivel && iLe > iCliente,
      'o assistente ou o cliente do portal abririam o livro do cliente lancamento por lancamento')
    confere('A regra de quem pode e por NIVEL, numa funcao so',
      /export const NIVEIS_DO_DETALHE: readonly string\[\] = \['owner', 'manager'\]/.test(mod)
      && /export const podeDetalharBalanco = \(nivel: unknown\): boolean => NIVEIS_DO_DETALHE\.includes\(/.test(mod)
      && !/perms|staff_grants|permissoesDe/.test(mod),
      'chave de perms se concede a uma pessoa: o socio decidiu que e so socio e gerente')
    confere('O detalhe confere contra o Balanco montado antes de mostrar',
      /const noBalanco = valorDaLinhaNoBalanco\(b, linha\)/.test(det) && /if \(det\.valor !== noBalanco \|\| !detalheFecha\(det\)\)/.test(det)
      && /if \(!b\.fecha\)/.test(det),
      'detalhe que nao fecha com a linha mostraria um numero que o Balanco nao diz')
    // O Balanco so desenha link para quem pode; o portal e o assistente, nunca.
    const comLink = bs.split('\n').filter(l => /hrefDoDetalhe\(|hrefDoResultado\(/.test(l) && !/^\s*import\b/.test(l))
    confere('O Balanco so desenha o link para quem pode abrir',
      /const podeDetalhar = !isClient && !!auth && auth\.isStaff && podeDetalharBalanco\(await getStaffLevel\(auth\.userId\)\)/.test(bs)
      && comLink.length >= 3 && comLink.every(l => /podeDetalhar \?/.test(l)),
      'link para quem a rota recusa e botao que leva a uma tela de erro; no portal, revela que o detalhe existe')
    confere('As linhas do Balanco abrem: bancos, cartoes, sem conta, contas do plano, Retained Earnings, fila e Net Income',
      (bs.match(/abre\(\{ tipo: 'banco', id: x\.id \}\)/g) || []).length === 2
      && /abre\(\{ tipo: 'sem-conta' \}\)/.test(bs) && /abre\(\{ tipo: 'lucros' \}\)/.test(bs) && /abre\(\{ tipo: 'aguardando' \}\)/.test(bs)
      && /abreConta\('ativo'\)/.test(bs) && /abreConta\('passivo'\)/.test(bs) && /abreConta\('patrimonio'\)/.test(bs)
      && /hrefDoResultado\(clientId, b\.inicioDoExercicio, cutoff\)/.test(bs),
      'linha sem detalhe e justamente a que vai ser perguntada')
    // A pagina e HTML montado no modulo: tudo do banco escapado.
    confere('A pagina do detalhe escapa o que vem do banco',
      !/\$\{\s*(l\.(description|payee|category|source|status|account_id)|descricao|rotulo|titulo|nota|nome|pg\.empresa|mensagem|a|c|href)\s*\}/.test(mod)
      && /escaparHtml\(descricao \|\| '—'\)/.test(mod) && /escaparHtml\(pg\.empresa\)/.test(mod) && /href="\$\{escaparHtml\(href\)\}"/.test(mod),
      'descricao do extrato ou nome de conta cru no HTML roda na sessao do socio')
    confere('O detalhe da fila diz onde cada lancamento aparece no Banking',
      /const onde = naFila \? ondeEstaNoBanking\(l, pg\.contas\) : null/.test(mod)
      && /if \(temAno\)/.test(mod) && /status === 'pending' \? '🟠 Não reconhecidas' : status === 'auto' \? '🔵 Reconhecidas' : null/.test(mod),
      '"esta tudo revisado" e a fila do Balanco nao fecha: sem dizer onde, ninguem acha o lancamento')
    confere('O detalhe abre na mesma aba com viewport e barra (Voltar ao Balanco)',
      /barraDoRelatorio\(\{[\s\S]{0,200}?rotuloVoltar: 'Voltar ao Balanço'/.test(det) && /META_RELATORIO/.test(det),
      'impresso sem viewport e ilegivel no celular, e sem barra nao ha volta')
    // O ano do Banking: todo gravador de bank_transactions grava fiscal_year.
    // A lista e de onde a LINHA e montada (o Plaid monta em plaid-paginacao).
    const GRAVADORES = {
      'app/api/bookkeeping/extract/route.ts': 'app/api/bookkeeping/extract/route.ts',
      'app/api/bookkeeping/import-csv/route.ts': 'app/api/bookkeeping/import-csv/route.ts',
      'app/api/bookkeeping/import-quickbooks/route.ts': 'app/api/bookkeeping/import-quickbooks/route.ts',
      'app/api/bookkeeping/manual-entry/route.ts': 'app/api/bookkeeping/manual-entry/route.ts',
      'lib/caixa-recebimentos.ts': 'lib/caixa-recebimentos.ts',
      'lib/plaid-sync.ts': 'lib/plaid-paginacao.ts',
    }
    const achados = []
    for (const dir of ['app', 'lib']) for (const arq of arquivos(join(raiz, dir), ['.ts', '.tsx'])) {
      const t = semComent(readFileSync(arq, 'utf8'))
      if (/from\('bank_transactions'\)\s*\.(insert|upsert)\(/.test(t)) achados.push(rel(arq))
    }
    const novos = achados.filter(a => !(a in GRAVADORES))
    const semAno = Object.entries(GRAVADORES).filter(([, onde]) => !/fiscal_year:/.test(ler(onde))).map(([g]) => g)
    confere('Todo gravador de lancamento grava o ano (fiscal_year)',
      achados.length > 0 && novos.length === 0 && semAno.length === 0
      && /fiscal_year: Number\(String\(date\)\.slice\(0, 4\)\)/.test(manual),
      achados.length === 0 ? 'nenhum gravador achado -- ancora perdida'
        : novos.length ? `gravador novo fora da lista: ${novos.join(', ')}` : `sem fiscal_year: ${semAno.join(', ')} -- o lancamento some do Banking com o ano escolhido`)
    const mig = existsSync(join(raiz, 'sql/lancamentos-ano-fiscal-v1.sql')) ? readFileSync(join(raiz, 'sql/lancamentos-ano-fiscal-v1.sql'), 'utf8') : ''
    confere('A migracao preenche so o ano que falta (nao troca ano gravado)',
      /set fiscal_year = extract\(year from tx_date::date\)::int\s*\n\s*where fiscal_year is null\s*\n\s*and tx_date is not null;/.test(mig)
      && (mig.match(/^\s*update /gim) || []).length === 1,
      'trocar ano gravado muda em que ano o Banking mostra o lancamento -- quem decide e gente')
  }
}

titulo('RELATORIOS CLICAVEIS: CADA LINHA ABRE O QUE A COMPOE, PELA MESMA CONTA')
// Decisao do socio (12/2026): "todos os relatorios clicaveis" -- os seis do
// Financeiro (inclusive o por servico), Fornecedores e o 1099. O detalhe de
// uma linha so serve se for a MESMA conta da linha: lido pelo MESMO leitor,
// escolhido pela MESMA chave que agrupou, e conferido contra a linha antes de
// sair. Lido de outro jeito (sem paginar, com outro filtro), o detalhe
// mostraria um numero que o relatorio nao diz -- e o relatorio deixa de ser
// conferivel justamente quando alguem pergunta. De passagem: os seis
// relatorios nao paginavam (mil linhas e corte calado), tres engoliam o erro
// da consulta, e o "entrou no mes" era o mes em UTC.
{
  const semComent = t => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
  const ler = a => existsSync(join(raiz, a)) ? semComent(readFileSync(join(raiz, a), 'utf8')) : ''
  const confere = (nome, cond, porque) => cond ? ok(nome) : falta(nome, porque)
  const corpoDe = (t, nome) => {
    const i = t.search(new RegExp(`export (async )?function ${nome}\\b`))
    if (i < 0) return ''
    const j = t.indexOf('\nexport ', i + 10)
    return t.slice(i, j < 0 ? t.length : j)
  }
  const fin = ler('lib/relatorios-financeiro.ts'), finLe = ler('lib/relatorios-financeiro-servidor.ts')
  const rot = ler('app/api/billing/reports/route.ts'), det = ler('app/api/billing/reports/detalhe/route.ts')
  const dash = ler('app/dashboard/page.tsx')
  const forn = ler('lib/relatorio-fornecedores.ts'), fornLe = ler('lib/relatorio-fornecedores-servidor.ts')
  const v = ler('app/api/bookkeeping/vendors/route.ts'), vd = ler('app/api/bookkeeping/vendors/detalhe/route.ts')
  const r1099 = ler('lib/relatorio-1099.ts')
  if (!fin || !finLe || !rot || !det || !dash || !forn || !fornLe || !v || !vd || !r1099) {
    falta('Ancoras dos relatorios clicaveis', 'arquivo inexistente -- ancora perdida e FALHA')
  } else {
    // ── Financeiro ──
    const LEITORES = ['lerFaturamento', 'lerRecebimentos', 'lerAberto', 'lerRecorrente', 'lerServicos']
    confere('Financeiro: o relatorio e o detalhe leem pelo MESMO leitor, e nenhum le o banco por conta propria',
      [...LEITORES, 'lerEstornos'].every(f => rot.includes(`${f}(db`)) && LEITORES.every(f => det.includes(`${f}(db`))
      && !/\.from\(/.test(rot) && !/\.from\(/.test(det),
      'lido de outro jeito, o detalhe soma outro numero que a linha')
    const lerTudo = corpoDe(finLe, 'lerTudo') || finLe.slice(finLe.indexOf('async function lerTudo'), finLe.indexOf('const porInstante'))
    confere('Financeiro: o leitor le TUDO e falha alto',
      /todasAsLinhas<T>\(\(\) => monta\(\)\)/.test(lerTudo) && /if \(!r\.error\) return r\.data/.test(lerTudo)
      && /throw new Error\(`\$\{oque\}: \$\{r\.error\.message\}`\)/.test(lerTudo)
      && /if \(count != null && count > linhas\.length\)/.test(lerTudo) && !/\.limit\(/.test(finLe),
      'o PostgREST corta em mil sem avisar, e consulta que falha vira "zero no periodo"')
    const dMes = corpoDe(fin, 'detalheDoMes'), dRec = corpoDe(fin, 'detalheDosRecebimentos')
    const dAb = corpoDe(fin, 'detalheDoAberto'), dSv = corpoDe(fin, 'detalheDoServico')
    confere('Financeiro: o detalhe e a MESMA agregacao, no subconjunto escolhido pela MESMA chave',
      /mesDaFatura\(f\) === ym/.test(dMes) && /mesDoRecebimento\(p\) === ym/.test(dMes) && /agregarFaturamento\(fs, ps\)/.test(dMes)
      && /rotuloForma\(p\) === filtro\.forma/.test(dRec) && /nomeCliente\(p\.clients\) === filtro\.cliente/.test(dRec) && /agregarRecebimentos\(ps\)/.test(dRec)
      && /nomeCliente\(f\.clients\) === cliente && saldoDaFatura\(f\) > 0/.test(dAb) && /agregarAberto\(fs, hoje\)/.test(dAb)
      && /chaveDoServico\(it\) === servico/.test(dSv) && /agregarServicos\(its\)/.test(dSv)
      && /m\(mesDaFatura\(f\)\)/.test(fin) && /m\(mesDoRecebimento\(p\)\)/.test(fin) && /const f = rotuloForma\(p\)/.test(fin) && /const k = chaveDoServico\(it\)/.test(fin),
      'filtro copiado do agrupamento diverge na primeira mudanca')
    confere('Financeiro: o detalhe confere a linha antes de mostrar',
      (det.match(/return naoConfere\(\)/g) || []).length >= 4
      && /agregarFaturamento\(faturas, pagamentos\)\.linhas\.find\(l => l\.mes === chave\.mes\)/.test(det)
      && /agregarServicos\(itens\)\.linhas\.find\(l => l\.nome === chave\.servico\)/.test(det),
      'detalhe que nao fecha com a linha mostraria um numero que o relatorio nao diz')
    const iPerm = det.indexOf('if (!perms.verRelatorios)'), iLe = Math.min(...LEITORES.map(f => det.indexOf(`${f}(db`)).filter(i => i >= 0))
    confere('Financeiro: o detalhe e do socio, como os relatorios, e confere antes de ler',
      det.indexOf('await getAuth()') >= 0 && iPerm > det.indexOf('await getAuth()') && iLe > iPerm,
      'o detalhe abriria a carteira, cliente por cliente, a quem nao ve os relatorios')
    confere('Financeiro: cada linha abre o detalhe, e o numero da fatura abre a fatura',
      ["{ report: 'faturamento', mes:", "{ report: 'recebimentos', forma:", "{ report: 'recebimentos', cliente:", "{ report: 'aberto', cliente:",
       "{ report: 'recorrente', contrato:", "{ report: 'servicos', servico:"].every(s => rot.includes(`hrefDoDetalhe(per, ${s}`))
      && (rot.match(/hrefDaFatura\(/g) || []).length >= 4 && (det.match(/hrefDaFatura\(/g) || []).length >= 5,
      'linha sem detalhe e justamente a que vai ser perguntada')
    confere('Financeiro: o link sai escapado no atributo',
      /<a class="det" href="\$\{esc\(obj\.href\)\}">/.test(fin), 'nome de cliente na URL vira HTML na sessao do socio')
    confere('Financeiro: o mes do recebimento e o do escritorio',
      /return Number\.isNaN\(t\.getTime\(\)\) \? bruto\.slice\(0, 10\) : dataDaFirma\(t\)/.test(corpoDe(fin, 'diaDoRecebimento'))
      && /if \(\/\^\\d\{4\}-\\d\{2\}-\\d\{2\}\$\/\.test\(bruto\)\) return bruto/.test(corpoDe(fin, 'diaDoRecebimento'))
      && !/received_at[^\n]{0,20}\.slice\(0,\s*7\)/.test(fin + rot + det),
      'o pagamento das 20h do dia 31 em Malden caia no mes seguinte')
    confere('Financeiro: o que falta do parcelamento e o saldo da fatura, no relatorio e no painel',
      /if \(p\.invoice_id && p\.invoices\) return Math\.max\(0, saldoDaFatura\(p\.invoices\)\)/.test(fin)
      && /invoice_id, clients\(name, business_name\), invoices!invoice_id\(total, paid_total\)/.test(finLe)
      && /invoice_id, clients\(name, business_name\), invoices!invoice_id\(total, paid_total\)/.test(dash),
      'parcelas x valor erra depois de recebimento por fora, e o clique leva a uma fatura com outro numero')

    // ── Fornecedores e 1099 ──
    confere('Fornecedores: o relatorio e o detalhe leem pelo MESMO leitor, e nenhum le o livro por conta propria',
      /lerLancamentosDoRelatorio\(db, clientId, de, ate\)/.test(v) && /lerLancamentosDoRelatorio\(db, clientId, de, ate\)/.test(vd)
      && /lerBaseDo1099\(db, clientId\)/.test(v) && /lerBaseDo1099\(db, clientId\)/.test(vd)
      && !/from\('bank_transactions'\)/.test(v + vd) && /\.in\('status', \['approved', 'reviewed'\]\)/.test(fornLe),
      'lido de outro jeito, o detalhe soma outro numero que a linha')
    const agr = corpoDe(forn, 'agruparFornecedores'), sel = corpoDe(forn, 'lancamentosDoFornecedor')
    confere('Fornecedores: o detalhe escolhe pela MESMA funcao que agrupou e confere a linha',
      /const l = linhaDoLancamento\(t\)/.test(agr) && /const l = linhaDoLancamento\(t\); return !!l && mesmaLinha\(l, alvo\)/.test(sel)
      && /agruparFornecedores\(escolhidos\)/.test(sel) && /agruparFornecedores\(txs\)/.test(v)
      && /valorDaLinhaDeFornecedor\(agruparFornecedores\(txs\), alvo\.linha\)/.test(vd)
      && /noDetalhe\.total !== noRelatorio\.total \|\| noDetalhe\.count !== noRelatorio\.count\) return naoConfere\(\)/.test(vd)
      && !/byPayee|byCustomer/.test(v),
      'conta do relatorio feita na rota e copiada no detalhe diverge na primeira mudanca')
    const apu = corpoDe(r1099, 'apurar1099'), sel1099 = corpoDe(r1099, 'lancamentosDo1099')
    confere('1099: a apuracao e o detalhe classificam pela MESMA funcao, e o detalhe confere a linha',
      /const k = classificar1099\(l, p\.formularioDaConta, cartoes\)/.test(apu) && /const k = classificar1099\(l, p\.formularioDaConta, cartoes\)/.test(sel1099)
      && /apurar1099\(\{ lancamentos: escolhidos,/.test(sel1099) && !/PLATAFORMA\.test|chaveDoNome\(/.test(apu)
      && /if \(JSON\.stringify\(noDetalhe\) !== JSON\.stringify\(noRelatorio\)\) return naoConfere\(\)/.test(vd),
      'o detalhe do prestador somaria outro numero que o 1099')
    confere('Fornecedores e 1099: o periodo do 1099 e UMA regra, no relatorio e no detalhe',
      /const \{ de, ate \} = periodoDoRelatorio\(report, pedido\)/.test(v) && /const \{ de, ate \} = periodoDoRelatorio\(alvo\.report, pedido\)/.test(vd)
      && !/periodoDeAno\(/.test(v + vd),
      'o detalhe de 2025 abriria o ano errado')
    const iA = vd.indexOf('await getAuth()'), iC = vd.indexOf('if (!(await canAccessClient(auth, clientId)))')
    const iB = vd.indexOf("if (!mine || mine.type !== 'business')"), iL = vd.indexOf('lerLancamentosDoRelatorio(')
    confere('Fornecedores: o detalhe tem o acesso do relatorio, conferido antes de ler',
      iA >= 0 && iC > iA && iB > iC && iL > iB && /if \(!\/\^\[0-9a-fA-F-\]\{36\}\$\/\.test\(clientId\)\)/.test(vd),
      'o detalhe abriria o livro de um cliente a quem o relatorio recusa')
    confere('Fornecedores e 1099: cada linha e cada aviso com valor abre o detalhe',
      ["tipo: 'fornecedor'", "tipo: 'cliente'", "tipo: 'sem-payee'"].every(s => v.includes(`link({ report: 'vendors', linha: { ${s}`))
      && ["tipo: 'cartao'", "tipo: 'sem-prestador'"].every(s => v.includes(`link({ report: '1099', linha: { ${s}`))
      && /daLinha\(\{ report: '1099', linha: \{ tipo: 'prestador', formulario: l\.formulario, prestador: l\.prestador \} \}\)/.test(v)
      && /escaparHtml\(hrefDoDetalheDeFornecedor\(/.test(v),
      'linha sem detalhe e justamente a que vai ser perguntada')
    const html = corpoDe(forn, 'htmlDoDetalheDeFornecedor')
    confere('Fornecedores: a pagina do detalhe escapa o que vem do banco',
      html.length > 0 && !/\$\{\s*(t\.\w+|d\.(cliente|titulo|periodo|totalRotulo)|r\.(rotulo|valor)|a|rodape)\s*\}/.test(html)
      && /esc\(t\.payee\)/.test(html) && /esc\(String\(t\.description \?\? ''\)\.slice\(0, 90\)\)/.test(html) && /esc\(d\.nomeDaConta\(t\.account_id\)\)/.test(html),
      'payee e descricao do extrato crus no HTML rodam na sessao de quem abre')
    confere('Fornecedores: a volta do detalhe e o relatorio no periodo pedido',
      /hrefDoRelatorioDeFornecedores\(\{ clientId, de: pedido\.de, ate: pedido\.ate \}, alvo\.report\)/.test(vd),
      'sem historico, a volta cairia no relatorio de outro periodo')
  }
}

titulo('ACEITE POR CLIQUE E CARTAO SALVO')
// Decisao do socio (12/2026): o contrato recorrente sai do DocuSign -- o
// cliente aceita por clique (portal ou balcao) e vai direto ao Stripe -- e o
// cartao autorizado fica guardado para a equipe cobrar os servicos avulsos ao
// clicar em Receber. O aceite so vale se provar O QUE foi aceito; o cartao so
// se cobra no que a autorizacao promete; e a baixa continua sendo do webhook.
{
  const semComent = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
  const ler = a => existsSync(join(raiz, a)) ? semComent(readFileSync(join(raiz, a), 'utf8')) : ''
  const confere = (nome, cond, porque) => cond ? ok(nome) : falta(nome, porque)
  const regra = ler('lib/aceite-por-clique.ts'), srv = ler('lib/aceite-servidor.ts')
  const cs = ler('lib/cartao-salvo.ts'), csSrv = ler('lib/cartao-salvo-servidor.ts')
  const html = ler('lib/contract-html.ts'), contratos = ler('app/api/billing/contratos/route.ts')
  const assinar = ler('app/api/signatures/contract/route.ts'), checkout = ler('app/api/portal/plan-checkout/route.ts')
  const portalBilling = ler('app/api/portal/billing/route.ts'), portalAceite = ler('app/api/portal/aceite/route.ts')
  const portalCartao = ler('app/api/portal/cartao/route.ts'), balcao = ler('app/api/billing/cartao-balcao/route.ts')
  const cobrar = ler('app/api/billing/cobranca-salva/route.ts'), pagamentos = ler('app/api/billing/payments/route.ts')
  const webhook = ler('app/api/stripe/webhook/route.ts'), tela = ler('app/dashboard/billing/page.tsx')
  const ddf = ler('lib/dia-da-firma.ts')
  const sqlBruto = existsSync(join(raiz, 'sql/aceite-por-clique-v1.sql')) ? readFileSync(join(raiz, 'sql/aceite-por-clique-v1.sql'), 'utf8') : ''
  if (![regra, srv, cs, csSrv, html, contratos, assinar, checkout, portalBilling, portalAceite, portalCartao, balcao, cobrar, pagamentos, webhook, tela, ddf, sqlBruto].every(Boolean)) {
    falta('Ancoras do aceite por clique', 'arquivo inexistente -- ancora perdida e FALHA')
  } else {
    const sql = sqlBruto.replace(/--.*$/gm, '')
    // 1. O aceite que vale e o DESTE contrato, com os termos de HOJE.
    confere('Aceite: so o deste contrato, e so o ultimo, com os termos de hoje',
      /\.filter\(a => a\.documento === 'contrato' && a\.plan_id === planId\)\.sort\(maisNovoPrimeiro\)\[0\]/.test(regra)
      && /return mesmosTermos\(ultimo\.termos, termosAtuais\) \? ultimo : null/.test(regra),
      'o aceite de outro contrato (ou um aceite antigo de outros termos) valeria por este')
    confere('Aceite: o texto visto tem de ser o atual (sha256), e a caixa marcada de verdade',
      /if \(p\.marcouContrato !== true\)/.test(regra) && /typeof p\.shaVisto !== 'string' \|\| p\.shaVisto !== p\.shaAtual/.test(regra),
      'o cliente aceitaria um contrato editado depois de aberto, sem ter lido')
    confere('Aceite: assinatura antiga do DocuSign so vale sem edicao depois dela',
      /\.in\('action', \['acceptance_requested', 'contract_signed_by_client', 'edited'\]\)/.test(srv)
      && /assinadoNoDocusign: assinaturasQueValem\(assinatura, edicao\)/.test(srv) && /assinou > ed/.test(regra),
      'o cliente que assinou o valor velho no DocuSign passaria a autorizar o valor novo')
    // O "mais recente" decide qual aceite vale, se a autorizacao foi revogada e
    // qual cartao esta ativo: pelo INSTANTE, nunca pelo texto. O Postgres corta
    // os zeros da fracao e localeCompare poe o segundo inteiro DEPOIS da fracao
    // do mesmo segundo; o deslocamento do fuso muda o texto sem mudar o instante.
    const ordemPorTexto = /criado_em\)?\)?\.localeCompare\(|String\([^()]*criado_em\)\s*[<>]=?\s*String\(/
    const importaOrdem = s => /import \{[^}]*\bmaisNovoPrimeiro\b[^}]*\} from '\.\/dia-da-firma\.ts'/.test(s)
    confere('Aceite e cartao: o mais recente pelo instante, nunca pelo texto',
      /const x = instante\(a\.criado_em\), y = instante\(b\.criado_em\)/.test(ddf)
      && importaOrdem(regra) && importaOrdem(cs) && /\.sort\(maisNovoPrimeiro\)\[0\]/.test(cs)
      && /instante\(a\.criado_em\) > desde/.test(regra)
      && /return !!autorizacaoVigente\(await aceitesDoCliente\(db, clientId\), aceiteId\)/.test(webhook)
      && ![regra, srv, cs, csSrv, webhook, portalAceite, portalCartao, balcao, cobrar, contratos].some(s => ordemPorTexto.test(s)),
      'pelo texto, o segundo inteiro passa por mais recente que a fracao do mesmo segundo -- vale o aceite errado, a revogacao nao conta ou fica ativo o cartao antigo')
    // 2. O contrato do aceite nao tem assinatura do DocuSign.
    const clique = (html.match(/params\.modo === 'clique' \? \(\(\) => \{([\s\S]*?)\}\)\(\) :/) || [])[1] || ''
    confere('Contrato por clique: sem ancora de assinatura, com a clausula do aceite',
      clique.length > 0 && /clausulaDoAceite\(lang\)/.test(clique) && !/\/sig\d\/|\/date\d\//.test(clique),
      'ancora /sig1/ no contrato por clique: o texto diria que ha uma assinatura que nao existe')
    // 3. Os caminhos antigos respeitam o aceite.
    confere('DocuSign recusa contrato recorrente (o aceite e por clique)',
      // No POST (o envio), e devolvendo a recusa -- nao basta a condicao existir.
      /export async function POST[\s\S]*?if \(ehContratoRecorrente\(plan\.kind\) && await aceiteDisponivel\(db\)\) \{\s*return NextResponse\.json\(\{ error: 'O contrato recorrente agora é aceito por clique[^']*' \}, \{ status: 409 \}\)/.test(assinar),
      'dois caminhos para o mesmo aceite: o envelope do DocuSign e o clique')
    confere('Portal: cadastrar o debito do contrato recorrente exige o aceite',
      /contratosAceitos\(/.test(checkout) && /Aceite o contrato antes de cadastrar o débito automático/.test(checkout),
      'o cliente cadastraria o debito sem ter aceitado o contrato')
    confere('Portal: a lista de pagamentos pergunta o aceite (e o erro nao vira "nada a aceitar")',
      /contratosAceitos\(db, c\.id, /.test(portalBilling) && /planosBloqueados/.test(portalBilling),
      'o portal ofereceria o cadastro do debito de um contrato nao aceito')
    confere('Portal: o cliente so aceita o PROPRIO contrato',
      /if \(!plano \|\| plano\.client_id !== c\.id\) return NextResponse\.json\(\{ error: 'Contrato não encontrado' \}, \{ status: 404 \}\)/.test(portalAceite)
      && /if \(auth\.isStaff\) return/.test(portalAceite),
      'qualquer cliente logado aceitaria (e ativaria) o contrato de outro')
    confere('Balcao: aceite e envio para aceite passam pela trava de nivel e pelo escopo do cliente',
      /if \(!podeMexerEmContrato\(await getStaffLevel\(auth\.userId\)\)\) \{[\s\S]{0,1600}?'enviar_aceite', 'aceite_balcao'[\s\S]{0,1600}?canAccessClient\(auth, plano\.client_id\)[\s\S]{0,4000}?acao === 'aceite_balcao'/.test(contratos),
      'o aceite no balcao ativaria contrato sem a trava de nivel (socio ou gerente)')
    // 4. O cartao guardado.
    confere('Cartao salvo: so cartao, so fatura enviada por e-mail, pelo valor da regra do Receber',
      /if \(forma\.tipo !== 'card'\) \{[\s\S]{0,200}?acao: 'pedir_aprovacao'/.test(cs) && /if \(p\.emailSaiu !== true\)/.test(cs)
      && /decidirValorDaCobranca\(\{ saldo: saldoDaFatura\(fatura as any\), pedido: p\.pedido, forma: 'card', parcelado: false \}\)/.test(cs),
      'a cobranca sairia do que a autorizacao promete ao cliente')
    confere('Cartao salvo: a tela e a rota decidem pela MESMA funcao (cartaoNaFatura)',
      /cartaoNaFatura\(/.test(cobrar) && /cartaoNaFatura\(/.test(pagamentos) && /cartaoParaATela\(/.test(pagamentos)
      && /decidirCobrancaSalva\(/.test(csSrv),
      'o botao e a trava divergiriam -- a falha de metodo mais cara deste projeto')
    const iTrilha = cobrar.search(/action: ACAO_PEDIDO/), iCobra = cobrar.search(/paymentIntents\.create\(/)
    confere('Cartao salvo: a trilha vem ANTES da cobranca, com chave de idempotencia',
      iTrilha > 0 && iCobra > iTrilha && /idempotencyKey: chave/.test(cobrar) && /off_session: true/.test(cobrar)
      && /payment_method_types: \['card'\]/.test(cobrar),
      'cobranca sem rastro, ou dois cliques cobrando duas vezes')
    confere('Cartao salvo: quem da a baixa e o webhook (a rota nao grava recebimento)',
      !/from\('invoice_payments'\)/.test(cobrar) && /metadata: \{[\s\S]{0,120}?invoice_id: /.test(cobrar),
      'dois caminhos para o mesmo dinheiro: a rota e o webhook')
    confere('Cartao salvo: cobrar e cadastrar no balcao pedem receber e o escopo do cliente',
      /perms\.receber/.test(cobrar) && /canAccessClient\(/.test(cobrar) && /perms\.receber/.test(balcao) && /canAccessClient\(/.test(balcao),
      'quem emite cobraria o cartao (principio 1), ou alguem cobraria cliente que nao pode abrir')
    confere('Cartao salvo: o webhook so guarda cartao com autorizacao gravada',
      /if \(meta\.kind === 'cartao_avulso' && meta\.aceiteId && meta\.clientId\)/.test(webhook)
      && /if \(meta\.aceiteAvulsoId && nova\) await guardarFormaDoContrato\(/.test(webhook),
      'cartao guardado sem prova de que o cliente autorizou a cobranca avulsa')
    // 5. O banco guarda a prova sem deixar reescrever.
    confere('Banco: o aceite e append-only e o cartao so muda as colunas da remocao',
      /revoke update, delete, truncate on public\.client_acceptances from service_role/.test(sql)
      && /revoke update, delete, truncate on public\.client_authorized_methods from service_role/.test(sql)
      && /grant update \(removido_em, removido_por, motivo_remocao\) on public\.client_authorized_methods to service_role/.test(sql)
      && /aceite_id\s+uuid not null references public\.client_acceptances\(id\)/.test(sql),
      'prova que se reescreve nao prova nada (principio 6)')
    // As tabelas do aceite sao NOVAS. A primeira versao criava
    // client_payment_methods, que ja existia em producao (nascida no painel,
    // outra forma): `create table if not exists` adotou a velha calado e a
    // migracao parou numa coluna que a velha nao tinha.
    const jaNoBanco = tabelasQueJaExistemNoBanco()
    const doAceite = tabelasCriadasEm(sqlBruto).map(c => c.tabela)
    confere('Banco: as tabelas do aceite sao novas -- nenhuma ja existe no banco',
      jaNoBanco.painel.size >= 30 && doAceite.length === 2 && doAceite.every(tb => !jaNoBanco.todas.has(tb)),
      `create table if not exists adotaria a tabela velha, com outra forma: ${doAceite.filter(tb => jaNoBanco.todas.has(tb)).join(', ') || '(lista do painel ou tabelas do aceite nao lidas)'}`)
    // E se ainda assim o nome existir (tabela que nenhum arquivo conhece), a
    // migracao para dizendo qual tabela e quais colunas faltam -- com a lista
    // INTEIRA das colunas do create, conferida aqui, antes de qualquer indice.
    const semGuarda = doAceite.filter(tb => !guardaDaFormaEm(sql, tb))
    confere('Banco: a migracao do aceite confere a forma de cada tabela antes dos indices',
      doAceite.length === 2 && semGuarda.length === 0,
      `nome que ja existe com outra forma voltaria a parar numa linha sem defeito: ${semGuarda.join(', ') || '(tabelas do aceite nao lidas)'}`)
    // O codigo le as tabelas que a migracao cria, e a "falta de migracao" e
    // reconhecida por ELAS -- um 42P01 da tabela antiga do painel nao pode
    // virar "falta rodar a migracao do aceite".
    const fnFalta = srv.match(/export function semTabelaDoAceite[\s\S]{0,300}?\/([a-z_|]+)\/\.test\(m\)/)
    const reconhecidas = fnFalta ? fnFalta[1].split('|') : []
    const leVelha = []
    for (const arq of [...arquivos(join(raiz, 'app'), ['.ts', '.tsx']), ...arquivos(join(raiz, 'lib'), ['.ts'])]) {
      if (/from\('client_payment_methods'\)/.test(semComent(readFileSync(arq, 'utf8')))) leVelha.push(rel(arq))
    }
    confere('Codigo: le as tabelas que a migracao do aceite cria, e so elas contam como "falta a migracao"',
      doAceite.length === 2 && reconhecidas.length === doAceite.length && doAceite.every(tb => reconhecidas.includes(tb))
      && doAceite.every(tb => srv.includes(`from('${tb}')`)) && leVelha.length === 0,
      `o codigo leria tabela que a migracao nao cria, ou a falta da migracao seria confundida com outro defeito${leVelha.length ? ': ' + leVelha.join(', ') : ''}`)
    // 6. Tela de cliente nao importa modulo de servidor.
    const proibidos = /from '@\/lib\/(aceite-por-clique|aceite-servidor|cartao-salvo-servidor|contrato-ativacao|aceite-link-servidor|aceite-por-link)'/
    const fora = []
    for (const arq of [...arquivos(join(raiz, 'app'), ['.tsx']), ...arquivos(join(raiz, 'components'), ['.tsx'])]) {
      const c = readFileSync(arq, 'utf8')
      if (/^['"]use client['"]/m.test(c) && proibidos.test(c)) fora.push(rel(arq))
    }
    confere('Tela do navegador nao importa modulo de servidor do aceite', fora.length === 0,
      `importa node:crypto ou a service role no navegador: ${fora.join(', ')}`)
    confere('Financeiro: os botoes do aceite chamam as acoes da rota',
      /action: 'enviar_aceite'/.test(tela) && /<AceiteNoBalcao /.test(tela) && /<CartaoSalvoNoReceber /.test(tela)
      && /planosDados\.aceiteIndisponivel \?/.test(tela),
      'o aceite existiria na rota e nao na tela')
  }
}

titulo('ACEITE PELO LINK DO E-MAIL')
// Decisao do socio (12/2026): "o cliente aceita pelo e-mail, como eu tinha
// pedido". O aceite por clique saiu so pelo portal (com login) e recusava
// quem nao tinha login -- a carteira importada inteira. Agora o e-mail leva
// um link PESSOAL: abre sem senha, le, aceita e vai ao Stripe. Sem sessao,
// quem identifica e o link -- e e por isso que cada elo e conferido aqui.
{
  const semComent = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
  const ler = a => existsSync(join(raiz, a)) ? semComent(readFileSync(join(raiz, a), 'utf8')) : ''
  const confere = (nome, cond, porque) => cond ? ok(nome) : falta(nome, porque)
  const puro = ler('lib/aceite-por-link.ts'), srvLink = ler('lib/aceite-link-servidor.ts')
  const rota = ler('app/api/aceite/link/route.ts'), pagina = ler('app/aceite/page.tsx')
  const volta = ler('app/aceite/concluido/page.tsx'), contratos = ler('app/api/billing/contratos/route.ts')
  const regra = ler('lib/aceite-por-clique.ts'), ordem = ler('scripts/ordem-das-migracoes.mjs')
  const sqlBruto = existsSync(join(raiz, 'sql/aceite-por-link-v1.sql')) ? readFileSync(join(raiz, 'sql/aceite-por-link-v1.sql'), 'utf8') : ''
  if (![puro, srvLink, rota, pagina, volta, contratos, regra, ordem, sqlBruto].every(Boolean)) {
    falta('Ancoras do aceite pelo link', 'arquivo inexistente -- ancora perdida e FALHA')
  } else {
    const sql = sqlBruto.replace(/--.*$/gm, '')
    // 1. linkDoAceite e a conferencia de QUEM CHAMA da rota publica (aceita
    // como tal na secao das rotas): mora num lugar so e faz as quatro coisas,
    // nesta ordem -- forma antes do banco, busca pela impressao digital,
    // contrato do MESMO cliente, situacao do link.
    const corpoDe = (txt, nome) => {
      const m = new RegExp(`export async function ${nome}\\(`).exec(txt)
      if (!m) return ''
      const prox = txt.slice(m.index + 30).search(/\nexport /)
      return txt.slice(m.index, prox < 0 ? txt.length : m.index + 30 + prox)
    }
    const fn = corpoDe(srvLink, 'linkDoAceite')
    const passos = [
      /if \(!tokenBemFormado\(token\)\) return \{ situacao: 'inexistente'/,
      /\.eq\('token_sha256', shaDoToken\(token\)\)/,
      /if \(!plano \|\| plano\.client_id !== link\.client_id\) return \{ situacao: 'inexistente'/,
      /const situacao = situacaoDoLink\(link, plano\.clients\?\.email, agora\)\s*if \(situacao !== 'valido'\) return/,
    ].map(r => fn.search(r))
    confere('Link: linkDoAceite confere forma, impressao digital, cliente e situacao -- nesta ordem',
      passos.every(i => i > 0) && passos.every((i, k) => k === 0 || i > passos[k - 1]),
      'a rota publica aceitaria um link que nao prova nada (o link e a unica identidade ali)')
    confere('Link: a situacao olha encerrado, prazo pelo instante e o e-mail de HOJE',
      /if \(link\.encerrado_em\) return 'encerrado'/.test(puro)
      && /if \(!\(instante\(link\.expira_em\) > agora\.getTime\(\)\)\) return 'expirado'/.test(puro)
      && /const doLink = emailDoLink\(link\.email\)\s*if \(!doLink \|\| doLink !== emailDoLink\(emailDoCadastro\)\) return 'email_mudou'/.test(puro),
      'link substituido, vencido ou mandado ao e-mail antigo continuaria abrindo o contrato')
    // So a rota do link usa o link como identidade; ninguem mais o define.
    const usam = [], definem = []
    for (const arq of [...arquivos(join(raiz, 'app'), ['.ts', '.tsx']), ...arquivos(join(raiz, 'lib'), ['.ts'])]) {
      const c = semComent(readFileSync(arq, 'utf8'))
      if (/\blinkDoAceite\(/.test(c.replace(/export async function linkDoAceite\(/g, ''))) usam.push(rel(arq))
      if (/function linkDoAceite\(/.test(c)) definem.push(rel(arq))
    }
    confere('Link: so a rota do aceite por link usa o link como identidade',
      JSON.stringify(usam) === JSON.stringify(['app/api/aceite/link/route.ts'])
      && JSON.stringify(definem) === JSON.stringify(['lib/aceite-link-servidor.ts']),
      `o link viraria passe para outra rota publica: ${[...usam, ...definem].join(', ')}`)
    // 2. A rota publica: so POST (o token no corpo, nunca na URL) e o link
    // conferido ANTES de qualquer leitura do contrato.
    const verbos = [...rota.matchAll(/export\s+(?:async\s+function|const)\s+(GET|POST|PUT|PATCH|DELETE)\b/g)].map(m => m[1])
    const post = corpoDe(rota, 'POST')
    const iLink = post.search(/r = await linkDoAceite\(db, b\?\.token\)/)
    const iLeitura = post.search(/\.from\(|itensDoContrato\(|aceitesDoCliente\(|carregarContrato\(|marcasDaTrilha\(/)
    confere('Link: a rota publica so tem POST e confere o link antes de ler o contrato',
      JSON.stringify(verbos) === '["POST"]' && iLink > 0 && iLeitura > iLink,
      'o token iria na URL (log, Referer, historico), ou o contrato seria lido antes de saber quem pede')
    // 3. O banco nunca guarda o link: so a impressao digital.
    const ins = (srvLink.match(/from\('client_acceptance_links'\)\.insert\(\{([\s\S]*?)\}\)/) || [])[1] || ''
    const colsLink = colunasDoCreateEm(sql, 'client_acceptance_links') || []
    confere('Link: o banco guarda a impressao digital, nunca o token',
      /token_sha256: shaDoToken\(token\)/.test(ins) && !/\btoken\s*[:,]/.test(ins.replace(/token_sha256: shaDoToken\(token\)/, ''))
      && colsLink.includes('token_sha256') && !colsLink.includes('token')
      && /check \(token_sha256 ~ '\^\[0-9a-f\]\{64\}\$'\)/.test(sql),
      'quem lesse a tabela (backup, painel, vazamento) teria links que abrem contratos')
    // 4. O link vai no FRAGMENTO (/aceite#...): o navegador nao o manda ao
    // servidor; a pagina o le do hash e o manda no corpo do POST.
    const naUrl = []
    for (const arq of [...arquivos(join(raiz, 'app'), ['.ts', '.tsx']), ...arquivos(join(raiz, 'lib'), ['.ts'])]) {
      if (/aceite[^'"`\n]{0,40}\?token=/.test(semComent(readFileSync(arq, 'utf8')))) naUrl.push(rel(arq))
    }
    confere('Link: vai no fragmento da URL, lido do hash e mandado no corpo',
      /return `\$\{String\(base \|\| ''\)\.replace\(\/\\\/\+\$\/, ''\)\}\/aceite#\$\{token\}`/.test(puro)
      && /botao: \{ texto: T\.botao, url: urlDoLink\(APP_URL, link\.token\) \}/.test(contratos)
      && /window\.location\.hash/.test(pagina) && /JSON\.stringify\(corpo\)/.test(pagina)
      && /pedir\(\{ token: tk, acao: 'ver' \}\)/.test(pagina) && naUrl.length === 0,
      `o token iria ao servidor na URL (log da Vercel, Referer): ${naUrl.join(', ') || 'a montagem do link ou a leitura da pagina mudou'}`)
    // 5. A volta do Stripe nao leva o link e nao pede login.
    const voltas = (rota.match(/voltarPara:/g) || []).length
    const voltasCertas = (rota.match(/voltarPara: voltaDoLink\(lang\)/g) || []).length
    confere('Link: o Stripe devolve a uma pagina publica, sem o link',
      voltas >= 3 && voltasCertas === voltas
      && /const voltaDoLink = \(lang: Idioma\) => `\/aceite\/concluido\?lang=\$\{lang\}`/.test(rota)
      && !/token|hash/.test(volta),
      'o cliente voltaria do Stripe a uma tela que pede login, ou o link ficaria gravado no Stripe')
    // 6. O botao manda o link -- e nao recusa mais quem nao tem login.
    const enviar = (contratos.match(/async function enviarParaAceite\([\s\S]*?\n\}/) || [])[0] || ''
    confere('Link: "Enviar p/ aceite" decide o canal e manda o link, sem exigir login',
      /const canal = canalDoPedido\(\{ linkDisponivel: disponivel, email: cliente\.email, temLogin: !!cliente\.user_id \}\)/.test(enviar)
      && /if \(canal\.canal === 'nenhum'\) return NextResponse\.json\(\{ error: canal\.motivo \}, \{ status: 409 \}\)/.test(enviar)
      && /link = await criarLinkDoAceite\(db, \{ plano, email: canal\.email, por: auth\.userId \}\)/.test(enviar)
      && !/user_id\) \{\s*return NextResponse\.json\(\{ error: 'O cliente ainda não tem acesso ao portal/.test(enviar),
      'o aceite voltaria a ser so pelo portal -- o defeito que o socio apontou')
    // 7. A origem 'email' e a do banco, e leva a prova do link.
    const origensLib = ((regra.match(/ORIGENS_DO_ACEITE = \[([^\]]*)\]/) || [])[1] || '').match(/'[a-z]+'/g) || []
    const origensSql = ((sql.match(/add constraint client_acceptances_origem_ck\s+check \(origem in \(([^)]*)\)\)/) || [])[1] || '').match(/'[a-z]+'/g) || []
    confere('Link: as origens do aceite sao as mesmas no codigo e no CHECK do banco',
      origensLib.length === 3 && JSON.stringify([...origensLib].sort()) === JSON.stringify([...origensSql].sort()),
      `o banco recusaria o aceite que o codigo grava (ou aceitaria origem que o codigo nao conhece): ${origensLib.join(',')} x ${origensSql.join(',')}`)
    confere('Link: o aceite pelo link grava QUAL link e para qual e-mail',
      /if \(p\.origem === 'email' && \(!p\.linkId \|\| !emailDestino\)\) \{\s*throw/.test(regra)
      && /const peloLink = p\.origem === 'email' \? \{ link_id: p\.linkId, email_destino: emailDestino \} : \{\}/.test(regra)
      && /origem = 'email' and link_id is not null/.test(sql),
      'o aceite pelo link nao provaria quem aceitou (sem login, a prova e o link e o e-mail)')
    // 8. A migracao: tabela nova, forma conferida antes dos indices, um link
    // aberto por contrato, o link nao se reescreve, e roda depois do aceite.
    const jaNoBanco = tabelasQueJaExistemNoBanco()
    const novas = tabelasCriadasEm(sqlBruto).map(c => c.tabela)
    confere('Link: a migracao cria tabela nova e confere a forma antes dos indices',
      jaNoBanco.painel.size >= 30 && JSON.stringify(novas) === '["client_acceptance_links"]'
      && !jaNoBanco.todas.has('client_acceptance_links') && guardaDaFormaEm(sql, 'client_acceptance_links'),
      'nome que ja existe com outra forma pararia a migracao numa linha sem defeito')
    confere('Link: um link aberto por contrato, e o link nao se reescreve',
      /create unique index if not exists client_acceptance_links_aberto_uk\s+on public\.client_acceptance_links \(plan_id\) where encerrado_em is null/.test(sql)
      && /revoke update, delete, truncate on public\.client_acceptance_links from service_role/.test(sql)
      && /grant update \(encerrado_em, motivo_encerramento\) on public\.client_acceptance_links to service_role/.test(sql),
      'dois links valendo para o mesmo contrato (o Reenviar deixaria o velho aberto), ou o prazo e a impressao digital reescritos')
    confere('Link: a migracao roda depois da do aceite (ordem declarada)',
      /'sql\/aceite-por-link-v1\.sql':\s*\['sql\/aceite-por-clique-v1\.sql'\]/.test(ordem),
      'a ordem alfabetica nao garante: sem a tabela do aceite, o alter da migracao do link falha')
  }
}

titulo('ALERTAS DE COBRANCA (saem quando deixam de valer)')
// Nada marcava alerta como resolvido: a coluna `resolved` era lida por toda
// tela e escrita por ninguem, e o debito que falha grava um aviso por
// tentativa do Stripe -- quatro avisos do mesmo debito seguiam na central
// depois de o cliente pagar. Ver lib/alertas-de-cobranca.ts.
{
  const semComent = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
  const ler = a => existsSync(join(raiz, a)) ? semComent(readFileSync(join(raiz, a), 'utf8')) : ''
  const confere = (nome, cond, porque) => cond ? ok(nome) : falta(nome, porque)
  const regra = ler('lib/alertas-de-cobranca.ts'), srv = ler('lib/alertas-servidor.ts')
  const rotaAlertas = ler('app/api/bookkeeping/alerts/route.ts')
  const central = ler('app/api/bookkeeping/overview/route.ts'), tela = ler('app/dashboard/bookkeeping/page.tsx')
  const webhook = ler('app/api/stripe/webhook/route.ts')
  const migracao = existsSync(join(raiz, 'sql/alertas-de-cobranca-v1.sql'))
    ? readFileSync(join(raiz, 'sql/alertas-de-cobranca-v1.sql'), 'utf8').split('\n').filter(l => !/^\s*--/.test(l)).join('\n') : ''
  if (![regra, srv, rotaAlertas, central, tela, webhook, migracao].every(Boolean)) {
    falta('Alertas: os arquivos existem', 'lib/alertas-de-cobranca.ts, lib/alertas-servidor.ts, as duas rotas, a central, o webhook e a migracao')
  } else {
    // 1. Uma leitura so. Duas leituras do mesmo alerta discordam na primeira
    //    mudanca -- e uma delas ja tinha esquecido o escopo por tipo.
    const leLista = []
    for (const arq of [...arquivos(join(raiz, 'app'), ['.ts', '.tsx']), ...arquivos(join(raiz, 'components'), ['.tsx'])]) {
      const c = semComent(readFileSync(arq, 'utf8'))
      // A LEITURA da lista (select dos abertos) -- a gravacao com `.eq('resolved', false)` e outra coisa.
      if (/from\('plan_alerts'\)\s*\.select\([^)]*\)[\s\S]{0,120}?\.eq\('resolved',\s*false\)/.test(c)) leLista.push(rel(arq))
    }
    confere('Alertas: a central e a rota de alertas leem pela MESMA funcao',
      [rotaAlertas, central].every(r => /alertasDaEquipe\(db,/.test(r)) && leLista.length === 0,
      `lista de alertas lida por fora de lib/alertas-servidor.ts: ${leLista.join(', ') || '(alguma rota nao chama alertasDaEquipe)'}`)
    // 2. TODOS os abertos: o `.limit(20)` deixava o que ainda vale atras de
    //    vinte que ja nao valiam.
    const lerAbertos = srv.match(/async function lerAbertos[\s\S]*?\n\}/)?.[0] || ''
    confere('Alertas: le TODOS os abertos, em paginas',
      /todasAsLinhas[\s\S]{0,200}?from\('plan_alerts'\)/.test(lerAbertos) && !/\.limit\(/.test(lerAbertos),
      'com limite fixo, o alerta que ainda vale some atras dos que nao valem')
    // 3. O estado decide -- e estado que nao se le nao decide nada.
    const principal = srv.match(/export async function alertasDaEquipe[\s\S]*?\n\}/)?.[0] || ''
    const iEstado = principal.indexOf('lerEstado('), iErro = principal.indexOf('if (errEstado)'), iDecide = principal.indexOf('decidirAlertas(')
    confere('Alertas: a leitura do estado que falha nao resolve nada',
      iEstado > 0 && iErro > iEstado && iDecide > iErro && /\} else \{[\s\S]{0,80}?decidirAlertas\(/.test(principal),
      'com o estado sem ler, o alerta que vale sairia da lista como se o debito tivesse passado')
    // 3b. Cada leitura do estado devolve o seu erro, e todo campo que a regra
    //     pergunta e preenchido: um conjunto que ninguem enche diz "nenhum
    //     debito em conta a caminho" e resolve, gravado, o alerta que vale.
    const lerEstadoSrc = srv.match(/async function lerEstado[\s\S]*?\n\}/)?.[0] || ''
    const leituras = (lerEstadoSrc.match(/db\.from\(/g) || []).length
    const devolvemErro = (lerEstadoSrc.match(/return \{ estado: e, erro: (?!null)/g) || []).length
    const campos = [...(regra.match(/export interface EstadoDasCobrancas \{([\s\S]*?)\n\}/)?.[1] || '').matchAll(/^\s*(\w+):/gm)].map(m => m[1])
    const vazios = campos.filter(c => !new RegExp(`\\be\\.${c}\\.(set|add)\\(`).test(lerEstadoSrc))
    confere('Alertas: cada leitura do estado devolve o erro, e todo campo da regra e preenchido',
      leituras > 0 && leituras === devolvemErro && campos.length >= 5 && vazios.length === 0,
      `${leituras} leitura(s), ${devolvemErro} devolvendo o erro; campo(s) da regra que ninguem enche: ${vazios.join(', ') || '-'}${campos.length < 5 ? ' (interface EstadoDasCobrancas nao lida)' : ''}`)
    // 4. Resolver so toca linha aberta, e nada se apaga (principio 2).
    const gravar = srv.match(/async function gravarResolucoes[\s\S]*?\n\}/)?.[0] || ''
    const patch = rotaAlertas.match(/export async function PATCH[\s\S]*$/)?.[0] || ''
    const apaga = []
    for (const arq of [...arquivos(join(raiz, 'app'), ['.ts', '.tsx']), ...arquivos(join(raiz, 'lib'), ['.ts'])]) {
      if (/from\('plan_alerts'\)\s*\.delete\(/.test(semComent(readFileSync(arq, 'utf8')))) apaga.push(rel(arq))
    }
    confere('Alertas: resolver so toca linha aberta, e alerta nao se apaga',
      /resolved: true[\s\S]{0,300}?\.eq\('resolved', false\)/.test(gravar) && /resolved: true[\s\S]{0,300}?\.eq\('resolved', false\)/.test(patch)
      && /resolved_by: auth\.userId/.test(patch) && apaga.length === 0,
      `a resolucao automatica reescreveria a manual, ou o alerta sumiria sem rastro${apaga.length ? ': ' + apaga.join(', ') : ''}`)
    // 5. Sem as colunas da migracao, nao se grava resolucao: seria marcar sem dizer quando nem por que.
    confere('Alertas: sem a migracao a resolucao nao se grava (so a leitura filtra)',
      /if \(d\.resolver\.length && lidos\.comMigracao\)/.test(principal) && /podeResolver: pode && lidos\.comMigracao/.test(principal)
      && /if \(colunaAusente\(errGravar\)\) \{[\s\S]{0,300}?status: 409/.test(patch),
      'antes da migracao, resolver gravaria so `resolved` -- sem quem, quando nem por que')
    // 6. O debito que falhou leva a COBRANCA: e por ela que as tentativas viram um aviso e o aviso sai quando ELA e paga.
    const insereDebito = /from\('plan_alerts'\)\.insert\(\{[\s\S]{0,160}?type: 'payment_failed'/.test(webhook)
    confere('Alertas: o debito que falhou grava a cobranca do Stripe',
      /gravarAlertaDeCobranca\(db, \{[\s\S]{0,200}?type: 'payment_failed'[\s\S]{0,200}?stripe_invoice: \(?invoice\.id\b/.test(webhook) && !insereDebito,
      'sem a cobranca, cada tentativa vira um aviso e o aviso nao sabe qual parcela pagou')
    confere('Alertas: sem a coluna da cobranca o aviso entra assim mesmo',
      /export async function gravarAlertaDeCobranca[\s\S]{0,600}?faltaACobranca\(error\)[\s\S]{0,300}?insert\(semCobranca\)/.test(srv),
      'entre o deploy e a migracao o PostgREST recusaria a linha inteira e o aviso do debito sumiria')
    // 7. O botao e a trava pedem a MESMA coisa -- e a tela nao decide.
    confere('Alertas: o botao Resolvido e a rota pedem a mesma chave (a tela nao decide)',
      /export function podeResolverAlertas[\s\S]{0,120}?return !!perms\?\.receber/.test(regra)
      && /const pode = podeResolverAlertas\(opts\.perms\)/.test(principal)
      && [rotaAlertas, central].every(r => /podeResolverAlertas: al\.podeResolver/.test(r))
      && /\{data\.podeResolverAlertas && \(/.test(tela) && !/receber|nivel|staff_level/.test(tela)
      && /if \(!podeResolverAlertas\(perms\)\)/.test(patch) && patch.indexOf('podeResolverAlertas(perms)') < patch.indexOf("from('plan_alerts')"),
      'a tela mostraria o botao a quem a rota recusa, ou esconderia de quem pode')
    confere('Alertas: a rota de resolver confere o cliente do alerta',
      /canAccessClient\(auth, alerta\.client_id\)/.test(patch),
      'resolveria alerta de empresa que a pessoa nem pode abrir')
    // 8. As colunas que o codigo grava sao as que a migracao cria.
    const criadas = [...migracao.matchAll(/add column if not exists\s+(\w+)/gi)].map(m => m[1])
    const gravadas = new Set()
    for (const bloco of [gravar, patch]) {
      const u = bloco.match(/\.update\(\{([^}]*)\}\)/)
      for (const k of (u ? u[1] : '').matchAll(/(\w+):/g)) gravadas.add(k[1])
    }
    gravadas.add('stripe_invoice')
    gravadas.delete('resolved')
    confere('Alertas: as colunas que o codigo grava sao as da migracao',
      criadas.length === 4 && gravadas.size === 4 && [...gravadas].every(c => criadas.includes(c)),
      `o codigo grava ${[...gravadas].join(', ') || '(nada achado)'}; a migracao cria ${criadas.join(', ') || '(nada achado)'}`)
    // 9. A lista fechada cita tipos que o codigo de fato grava -- tipo escrito
    //    errado na lista nao substitui nem expira nada, e ninguem percebe.
    const listaDe = nome => {
      const m = regra.match(new RegExp(`export const ${nome}: readonly string\\[\\] = \\[([^\\]]*)\\]`))
      return m ? [...m[1].matchAll(/'([a-z_]+)'/g)].map(x => x[1]) : []
    }
    const listados = [...listaDe('TIPOS_QUE_SE_SUBSTITUEM'), ...listaDe('TIPOS_INFORMATIVOS')]
    const gravados = new Set()
    for (const arq of [...arquivos(join(raiz, 'app'), ['.ts']), ...arquivos(join(raiz, 'lib'), ['.ts'])]) {
      const c = semComent(readFileSync(arq, 'utf8'))
      for (const m of c.matchAll(/type: '([a-z_]+)'/g)) gravados.add(m[1])
      for (const m of c.matchAll(/export const ALERTA_\w+ = '([a-z_]+)'/g)) gravados.add(m[1])
    }
    const orfaos = listados.filter(x => !gravados.has(x))
    confere('Alertas: as listas fechadas citam tipos que o codigo grava',
      listados.length >= 8 && orfaos.length === 0,
      `tipo na lista que ninguem grava (escrito errado?): ${orfaos.join(', ') || '(listas nao lidas)'}`)
  }
}

titulo('RAZAO GERAL E BENS (lancamento de diario, depreciacao, baixa)')
// O lancamento sem banco (lib/razao.ts) entra no P&L e no Balanco como uma
// linha do livro sem conta bancaria; os bens (lib/depreciacao.ts) depreciam
// por ele. Cada elo abaixo existe porque, sem ele, o numero do demonstrativo
// muda sem ninguem ver: o diario fora de um leitor, uma conta do sistema
// recebendo lancamento, a tela lancando o que o banco nao recalculou.
{
  const semComent = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
  const ler = a => existsSync(join(raiz, a)) ? semComent(readFileSync(join(raiz, a), 'utf8')) : ''
  const lerSql = a => existsSync(join(raiz, a)) ? readFileSync(join(raiz, a), 'utf8').split('\n').filter(l => !/^\s*--/.test(l)).join('\n') : ''
  const confere = (nome, cond, porque) => cond ? ok(nome) : falta(nome, porque)
  const razao = ler('lib/razao.ts'), depr = ler('lib/depreciacao.ts'), srv = ler('lib/razao-servidor.ts')
  const bensSrv = ler('lib/bens-servidor.ts'), balanco = ler('lib/balanco.ts'), balSrv = ler('lib/balanco-servidor.ts')
  const pnl = ler('app/api/bookkeeping/pnl/route.ts'), detalhe = ler('app/api/bookkeeping/category-detail/route.ts')
  const rotaRazao = ler('app/api/bookkeeping/razao/route.ts'), rotaBens = ler('app/api/bookkeeping/bens/route.ts')
  const impresso = ler('lib/razao-impresso.ts'), categorias = ler('app/api/bookkeeping/categories/route.ts')
  const telaBens = ler('components/BensDoCliente.tsx'), telaDiario = ler('components/DiarioDoCliente.tsx')
  const tabelas = lerSql('sql/razao-geral-v1.sql'), funcoes = lerSql('sql/razao-geral-funcao-v1.sql')
  const planoV2 = lerSql('sql/plano-de-contas-edicao-funcao-v2.sql')
  const plano = ler('lib/plano-de-contas.ts'), deposito = ler('lib/deposito-match.ts')
  const todos = { razao, depr, srv, bensSrv, balanco, balSrv, pnl, detalhe, rotaRazao, rotaBens, impresso, categorias, telaBens, telaDiario, tabelas, funcoes, planoV2, plano, deposito }
  const faltando = Object.entries(todos).filter(([, v]) => !v).map(([k]) => k)
  if (faltando.length) {
    falta('Razao: os arquivos existem', `ancora perdida e FALHA -- nao lidos: ${faltando.join(', ')}`)
  } else {
    const TABELAS = ['journal_entries', 'journal_entry_lines', 'fixed_assets', 'fixed_asset_audit']

    // 1. So as funcoes do banco gravam. O servidor tem SELECT e nada mais;
    //    gravar pelo codigo pularia a trava do cliente, a do "nada mudou" e a
    //    conferencia de que o lancamento fecha.
    const gravamDireto = []
    for (const arq of [...arquivos(join(raiz, 'app'), ['.ts', '.tsx']), ...arquivos(join(raiz, 'lib'), ['.ts']), ...arquivos(join(raiz, 'components'), ['.tsx'])]) {
      const c = semComent(readFileSync(arq, 'utf8'))
      for (const m of c.matchAll(/\.from\(\s*['"`](journal_entries|journal_entry_lines|fixed_assets|fixed_asset_audit)['"`]\s*\)/g)) {
        const resto = c.slice(m.index + m[0].length)
        const ate = resto.search(/\.from\(|;\s*\n/)
        const trecho = resto.slice(0, ate < 0 ? 400 : Math.min(ate, 400))
        if (/\.(insert|update|upsert|delete)\(/.test(trecho)) gravamDireto.push(`${rel(arq)} (${m[1]})`)
      }
    }
    confere('Razao: so as funcoes do banco gravam nas tabelas do razao e dos bens', gravamDireto.length === 0,
      `gravacao direta em: ${gravamDireto.join(', ')}`)
    const revogadas = TABELAS.filter(t => new RegExp(`revoke all on public\\.${t} from anon, authenticated;`).test(tabelas))
    const soLeitura = TABELAS.filter(t => new RegExp(`grant select on public\\.${t} to service_role`).test(tabelas)
      && new RegExp(`revoke all on public\\.${t} from service_role`).test(tabelas))
    const escrita = /grant\s+(all|insert|update|delete)[^;]*on public\.(journal_entries|journal_entry_lines|fixed_assets|fixed_asset_audit)\b/i.test(tabelas + funcoes)
    confere('Razao: o navegador nao alcanca as tabelas e o servidor so le',
      revogadas.length === 4 && soLeitura.length === 4 && !escrita && (tabelas.match(/enable row level security/g) || []).length >= 4,
      `revoke de anon/authenticated em ${revogadas.length}/4, so SELECT para o servidor em ${soLeitura.length}/4${escrita ? ', e ha grant de escrita' : ''}`)
    const FUNCOES = ['lancar_no_razao', 'estornar_lancamento_do_razao', 'cadastrar_bem', 'editar_bem', 'excluir_bem']
    const fechadas = FUNCOES.filter(f => new RegExp(`revoke all on function public\\.${f}\\(jsonb\\) from public, anon, authenticated;`).test(funcoes)
      && new RegExp(`grant execute on function public\\.${f}\\(jsonb\\) to service_role`).test(funcoes)
      && new RegExp(`create or replace function public\\.${f}\\(p jsonb\\)[\\s\\S]{0,200}?security definer[\\s\\S]{0,80}?set search_path = public`).test(funcoes))
    const internaFechada = /revoke all on function public\.razao_inserir_estorno\([^)]*\) from public, anon, authenticated;/.test(funcoes)
      && !/grant execute on function public\.razao_inserir_estorno/.test(funcoes)
    confere('Razao: as cinco funcoes sao do servidor (e a interna de ninguem)', fechadas.length === 5 && internaFechada,
      `fechadas: ${fechadas.join(', ') || 'nenhuma'}${internaFechada ? '' : '; a razao_inserir_estorno ficou chamavel'}`)

    // 2. A lista das contas do sistema e UMA: a do codigo (CONTAS_DO_SISTEMA)
    //    e a de cada funcao do banco. Uma conta a menos no banco e lancamento
    //    de diario em Transfer -- a transferencia nova entraria como despesa.
    const constante = nome => (deposito.match(new RegExp(`export const ${nome}\\s*=\\s*'([^']+)'`)) || [])[1]
    const blocoSistema = (plano.match(/export const CONTAS_DO_SISTEMA: Record<string, string> = \{([\s\S]*?)\n\}/) || [])[1] || ''
    const doCodigo = [...blocoSistema.matchAll(/^\s*(?:'([^']+)'|\[(\w+)\]):/gm)].map(m => m[1] || constante(m[2]) || `?${m[2]}`).sort()
    const listasDoBanco = [...funcoes.matchAll(/v_sistema\s+text\[\]\s*:=\s*array\[([^\]]*)\]/g)].map(m => [...m[1].matchAll(/'([^']+)'/g)].map(x => x[1]).sort())
    const divergentes = listasDoBanco.filter(l => JSON.stringify(l) !== JSON.stringify(doCodigo))
    confere('Razao: as contas do sistema do banco sao as do codigo (nas tres funcoes)',
      doCodigo.length >= 5 && !doCodigo.some(n => n.startsWith('?')) && listasDoBanco.length === 3 && divergentes.length === 0,
      `codigo: ${doCodigo.join(', ') || '(nao lido)'}; banco: ${listasDoBanco.map(l => l.join('/')).join(' | ') || '(nao lido)'}`)
    confere('Razao: a sub-conta do sistema tambem fica fora ("Transfer: X")',
      /CONTAS_FORA_DO_DIARIO\.includes\(mae\)/.test(razao) && (funcoes.match(/btrim\(split_part\(v_conta, ':', 1\)\) = any\(v_sistema\)/g) || []).length === 3
      && /sistema\.has\(n\.split\(':'\)\[0\]\.trim\(\)\)/.test(depr),
      'a sub-conta de Transfer o Balanco trata como movimento do motor: lancar nela desmontaria a regra')

    // 3. As listas fechadas do codigo sao as do CHECK. Valor novo so num dos
    //    lados: o codigo monta uma linha que o banco recusa (ou o contrario).
    const doCheck = re => { const m = tabelas.match(re); return m ? [...m[1].matchAll(/'([^']+)'/g)].map(x => x[1]).sort() : [] }
    const doArray = (txt, nome) => { const m = txt.match(new RegExp(`export const ${nome} = \\[([^\\]]*)\\]`)); return m ? [...m[1].matchAll(/'([^']+)'/g)].map(x => x[1]).sort() : [] }
    const pares = [
      ['tipos do lancamento', doArray(razao, 'TIPOS_DE_LANCAMENTO'), doCheck(/check \(tipo in \(([^)]*)\)\)/)],
      ['papeis da linha', doArray(depr, 'PAPEIS_DA_LINHA'), doCheck(/check \(papel is null or papel in \(([^)]*)\)\)/)],
      ['situacoes do bem', doArray(depr, 'SITUACOES_DO_BEM'), doCheck(/check \(situacao in \(([^)]*)\)/)],
      ['categorias do bem', [...((depr.match(/export const CATEGORIAS_DE_BEM = \{([\s\S]*?)\n\} as const/) || [])[1] || '').matchAll(/^\s*(\w+):\s*\{/gm)].map(m => m[1]).sort(), doCheck(/check \(categoria in \(([^)]*)\)\)/)],
    ]
    const tortos = pares.filter(([, a, b]) => !a.length || JSON.stringify(a) !== JSON.stringify(b))
    confere('Razao: as listas fechadas do codigo sao as do CHECK do banco', tortos.length === 0,
      tortos.map(([n, a, b]) => `${n}: codigo [${a.join(', ')}] x banco [${b.join(', ')}]`).join(' | '))

    // 4. Os leitores do livro somam o diario. Um leitor sem ele e um P&L sem
    //    a depreciacao, ou um Balanco com a acumulada e sem a despesa -- e o
    //    Balanco deixaria de fechar.
    confere('Razao: o Balanco le o diario (e a falha dele recusa o Balanco)',
      /const diario = await lerDiarioComoLivro\(db, clientId\)/.test(balSrv) && /if \('erro' in diario\) return \{ erro:/.test(balSrv)
      && /lancamentos: \[\.\.\.\(txs \|\| \[\]\), \.\.\.diario\.movimentos\]/.test(balSrv),
      'o Balanco montaria sem os lancamentos de diario: a acumulada sumiria do ativo')
    confere('Razao: o P&L soma o diario no mesmo resultado (e a falha recusa o P&L)',
      /const diario = await lerDiarioComoLivro\(db, clientId, \{ de, ate \}\)/.test(pnl) && /if \('erro' in diario\) return NextResponse\.json\(/.test(pnl)
      && /const doLivro = \[\.\.\.txs, \.\.\.diario\.movimentos\]/.test(pnl) && /secoesDoResultado\(somarPorConta\(doLivro\), kindMap\)/.test(pnl),
      'a depreciacao nao apareceria no P&L, ou o P&L sairia sem ela quando a leitura falhasse')
    confere('Razao: o detalhe por conta mostra a linha do diario (e a falha vira pagina de erro)',
      /lerDiarioComoLivro\(db, clientId, \{ de, ate, conta: category \}\)/.test(detalhe) && /'erro' in diario \? diario\.erro/.test(detalhe),
      'clicar na despesa de depreciacao do P&L abriria um detalhe sem ela')
    // A leitura e UMA (lerDiarioComoLivro): ninguem mais le as linhas do diario por conta propria.
    const lemLinhas = []
    for (const arq of [...arquivos(join(raiz, 'app'), ['.ts', '.tsx']), ...arquivos(join(raiz, 'lib'), ['.ts'])]) {
      if (/journal_entry_lines/.test(readFileSync(arq, 'utf8')) && /\.from\(\s*'journal_entry_lines'\s*\)/.test(semComent(readFileSync(arq, 'utf8')))) lemLinhas.push(rel(arq))
    }
    const lemFora = lemLinhas.filter(a => !['lib/razao-servidor.ts', 'lib/bens-servidor.ts'].includes(a))
    confere('Razao: as linhas do diario sao lidas por dois modulos so', lemFora.length === 0 && lemLinhas.includes('lib/razao-servidor.ts'),
      lemFora.length ? `leitura propria em: ${lemFora.join(', ')}` : 'ancora perdida: lib/razao-servidor.ts deixou de ler as linhas')
    confere('Razao: o diario vira lancamento do livro pela funcao unica',
      /movimentos: linhas\.data\.map\(l => movimentoDaLinha\(l, porId\.get\(String\(l\.entry_id\)\)\)\)/.test(srv)
      && /amount: \(cent\(l\.credito\) - cent\(l\.debito\)\) \/ 100/.test(razao) && /source: ORIGEM_DO_DIARIO/.test(razao) && /account_id: null/.test(razao),
      'credito - debito e o sinal do extrato: invertido, a despesa de depreciacao viraria receita')

    // 5. A linha do diario nao tem perna de banco: no Balanco ela nao entra em
    //    "Transactions Without a Bank Account" nem no detalhe dessa linha.
    const usosDaPerna = (balanco.match(/temPernaDeBanco\(l\)/g) || []).length
    confere('Razao: o Balanco nao poe o diario em "sem conta bancaria" (nos tres lugares)',
      /export const temPernaDeBanco = [^\n]*String\(l\.source \?\? ''\) !== ORIGEM_DO_DIARIO/.test(balanco) && usosDaPerna >= 3
      && /if \(!temPernaDeBanco\(l\)\) continue/.test(balanco),
      `temPernaDeBanco usado ${usosDaPerna}x (precisa: o caixa, a linha "sem conta" e o detalhe dela)`)

    // 6. O plano de contas leva o diario e os bens: renomear a conta sem
    //    levar as linhas do diario mandaria a depreciacao para uma conta que
    //    o plano nao tem (o P&L a trata como despesa) e o bem para conta morta.
    const funcoesDoPlano = ['editar_conta_do_plano', 'situacao_da_conta_do_plano', 'apagar_conta_do_plano']
    const levam = funcoesDoPlano.filter(f => {
      const i = planoV2.indexOf(`create or replace function public.${f}(`)
      if (i < 0) return false
      const fim = planoV2.indexOf('create or replace function', i + 10)
      const corpo = planoV2.slice(i, fim < 0 ? undefined : fim)
      return /journal_entry_lines/.test(corpo) && /fixed_assets/.test(corpo)
    })
    confere('Razao: as funcoes do plano de contas levam o diario e os bens', levam.length === 3,
      `levam: ${levam.join(', ') || 'nenhuma'} (faltam: ${funcoesDoPlano.filter(f => !levam.includes(f)).join(', ')})`)
    confere('Razao: desativar conta usada por bem ativo e recusado (na rota e na tela)',
      /usoNoRazao\(/.test(categorias) && /if \(uso\.bensAtivos\[conta\.name\]\) return NextResponse\.json\(\{ error: recadoDosBens\(/.test(categorias)
      && /if \(\(c\.bensAtivos \?\? 0\) > 0\) \{ setMsg\(/.test(ler('app/dashboard/accounts/page.tsx')),
      'a conta do bem desativada derrubaria a depreciacao seguinte (o lancamento exige conta ativa)')

    // 7. Toda gravacao: nivel (socio ou gerente), acesso ao cliente, motivo e
    //    a PROPRIA senha -- e a senha antes do pedido ao banco, em cada caminho.
    const NIVEL = /if \(!podeLancarNoRazao\(await getStaffLevel\(auth\.userId\)\)\)/
    const funil = r => NIVEL.test(r) && /if \(!\(await canAccessClient\(auth, id\)\)\)/.test(r)
    const semSenha = []
    for (const [nome, r] of [['razao', rotaRazao], ['bens', rotaBens]]) {
      for (const m of r.matchAll(/chamarRazao\(/g)) {
        const antes = r.slice(0, m.index)
        const inicio = Math.max(antes.lastIndexOf('export async function'), antes.lastIndexOf('\nasync function'))
        if (!/conferirSenhaDaPessoa\(quem\.userId, b\.senha,/.test(antes.slice(inicio))) semSenha.push(`${nome}@${m.index}`)
      }
    }
    const chamadas = (rotaRazao.match(/chamarRazao\(/g) || []).length + (rotaBens.match(/chamarRazao\(/g) || []).length
    confere('Razao: toda gravacao pede nivel, acesso ao cliente e a propria senha antes do banco',
      funil(rotaRazao) && funil(rotaBens) && chamadas >= 6 && semSenha.length === 0
      && /export const podeLancarNoRazao = \(nivel: unknown\): boolean => NIVEIS_DO_RAZAO\.includes/.test(razao)
      && /NIVEIS_DO_RAZAO: readonly string\[\] = \['owner', 'manager'\]/.test(razao),
      semSenha.length ? `chamada ao banco sem a senha antes: ${semSenha.join(', ')}` : `funil incompleto ou chamadas nao achadas (${chamadas})`)
    confere('Razao: o motivo e conferido em toda gravacao',
      /const v = validarLancamento\(\{ data: String\(b\.data \|\| ''\), memo: String\(b\.memo \|\| ''\), motivo: String\(b\.motivo \|\| ''\)/.test(rotaRazao)
      && /if \(motivo\.length < MOTIVO_MINIMO\)/.test(rotaRazao)
      && /if \(!motivoOk\(b\.motivo\)\) return NextResponse\.json\(\{ error: RECADO_DO_MOTIVO \}/.test(rotaBens)
      && (rotaBens.match(/if \(!motivoOk\(b\.motivo\)\)/g) || []).length >= 2
      && /if \(o\.conferirMotivo !== false\)/.test(razao) && !/conferirMotivo/.test(rotaRazao + rotaBens),
      'o motivo e a trilha (principio 3); a opcao de pular e so da previa da tela')
    confere('Razao: a tela nao decide quem lanca (o servidor manda pronto)',
      [rotaRazao, rotaBens].every(r => /podeLancar: podeLancarNoRazao\(nivel\)/.test(r))
      && [telaBens, telaDiario].every(t => /podeLancar/.test(t) && !/'owner'|'manager'|getStaffLevel|\bnivel\b/.test(t)),
      'a tela mostraria o botao a quem a rota recusa, ou esconderia de quem pode')
    confere('Razao: o lancamento manual nao finge ser de um bem',
      /linhas: v\.linhas\.map\(l => \(\{ conta: l\.conta, debito: l\.debito, credito: l\.credito, memo: l\.memo \|\| null \}\)\)/.test(rotaRazao)
      && /tipo: 'manual'/.test(rotaRazao) && !/bem_id|papel/.test(rotaRazao.slice(rotaRazao.indexOf('export async function POST'), rotaRazao.indexOf('export async function PATCH'))),
      'linha manual com bem_id e papel entraria na depreciacao do bem (o "lancado")')

    // 8. A depreciacao e a baixa lancam o que o SERVIDOR recalculou, so se for
    //    o que a tela mostrou, e com a conferencia do "nada mudou".
    const dep = rotaBens.slice(rotaBens.indexOf('async function depreciar('), rotaBens.indexOf('async function baixar('))
    const bx = rotaBens.slice(rotaBens.indexOf('async function baixar('))
    confere('Razao: a depreciacao lancada e a recalculada, a mesma que a tela mostrou',
      /const previa = linhasDaDepreciacao\(\{ bens: lidos\.bens, linhasPorBem: lidos\.linhasPorBem, mes \}\)/.test(dep)
      && /b\.total !== previa\.total/.test(dep) && /ultimo_numero: b\.ultimoNumero, versoes,/.test(dep)
      && /tipo: 'depreciacao'/.test(dep) && /linhas: v\.linhas\.map\(/.test(dep),
      'lancaria o numero que veio do navegador, ou lancaria duas vezes com duas abas abertas')
    confere('Razao: a baixa lancada e a recalculada, com o valor contabil que a tela mostrou',
      /const baixa = linhasDaBaixa\(\{ bem, linhas: lidos\.linhasPorBem\.get\(bem\.id\) \|\| \[\]/.test(bx)
      && /b\.valorContabil !== baixa\.valorContabil/.test(bx) && /ultimo_numero: b\.ultimoNumero, versoes: \{ \[bem\.id\]: bem\.atualizadoEm \}/.test(bx)
      && /tipo: 'baixa', bem_id: bem\.id/.test(bx),
      'a baixa com valor de outra leitura tiraria do livro um custo que nao e o do bem')
    confere('Razao: o banco confere o "nada mudou" e o lancamento posterior',
      /'erro', 'mudou_no_meio'/.test(funcoes) && /p->>'ultimo_numero' <> v_ultimo::text/.test(funcoes) && /'erro', 'lancamento_posterior'/.test(funcoes)
      && /pg_advisory_xact_lock/.test(funcoes) && /'erro', 'nao_fecha'/.test(funcoes),
      'sem a trava do cliente e o numero lido, duas abas lancariam a mesma depreciacao duas vezes')
    // A previa da tela e o lancamento do servidor sao a MESMA funcao; a tela
    // nunca monta linha de depreciacao por conta propria.
    confere('Razao: a tela de bens usa as mesmas funcoes da rota (previa = lancamento)',
      /linhasDaBaixa\(/.test(telaBens) && /pedidoDoFormulario\(/.test(telaBens) && /validarBem\(/.test(telaBens) && /cronograma\(/.test(telaBens)
      && /pedidoDoFormulario\(/.test(rotaBens) && !/debito:\s*\d|credito:\s*\d/.test(telaBens),
      'a previa diria um valor e o cadastro (ou a baixa) gravaria outro')

    // 9. Os impressos escapam tudo o que vem de gente (a descricao do bem, o
    //    historico, o motivo, a conta, o nome do cliente): lista FECHADA do que
    //    pode ser interpolado; interpolacao nova fora dela FALHA.
    const SEGURO = [/^e\(/, /^escaparHtml\(/, /^v\(/, /^vt\(/, /^valorEmDolar\(/, /^mmddyyyy\(/, /^Number\(/, /^mesPorExtenso\(/,
      /^s\.slice\(\d+, \d+\)$/, /^(pendentes|futuros)\.length$/, /^(corpo|conferencia|classe)( \|\| '[^'$]*')?$/,
      /^bs\.map\(linhaDoBem\)\.join\(''\)$/, /^[\w.()!=\s]+ \? '[^'$]*' : '[^'$]*'$/, /^x\.credito \? \d+ : \d+$/,
      /^c\.diferenca === 0 \? '✓' : valorEmDolar\(c\.diferenca\)$/,
      /^c\.papeis\.map\(p => \(p === 'bem' \? 'custo' : 'acumulada'\)\)\.join\(' \+ '\)$/]
    const crus = [...impresso.matchAll(/\$\{([^{}]*)\}/g)].map(m => m[1].trim()).filter(x => !SEGURO.some(r => r.test(x)))
    const interpolacoes = (impresso.match(/\$\{/g) || []).length
    confere('Razao: os impressos escapam tudo o que vem do banco', crus.length === 0 && interpolacoes >= 40
      && /const e = escaparHtml/.test(impresso),
      crus.length ? `interpolacao fora da lista: ${crus.join(' | ')}` : 'ancora perdida: o impresso deixou de ser lido')
  }
}

titulo('W-9 DO PRESTADOR (preenchido pelo pagador no modelo do IRS, numero cifrado, 1099)')
// Decisao do socio (12/2026): na tabela do 1099, um link para o W-9 do
// prestador, que o DONO DA EMPRESA (pelo portal) ou a equipe preenche no
// modelo do IRS, imprime para o prestador assinar e salva -- fica guardado
// para os 1099 dos anos seguintes. (A primeira versao mandava um link pessoal
// ao prestador, por uma pagina publica; saiu.) O W-9 guarda o numero fiscal
// (SSN/EIN) de gente que NAO e cliente da firma. Cada elo abaixo existe
// porque, sem ele, o numero sai do sistema ou alguem salva em nome de outro:
// a pagina publica de volta, uma regra de acesso por rota, quem salvou vindo
// do corpo, o numero em claro, a trilha depois do numero, o numero inteiro na
// TELA do portal (o dono o tem so na copia impressa, com a senha do portal),
// o impresso gravando, a leitura que falha virando "No W-9".
{
  const semComent = s => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1')
  const ler = a => existsSync(join(raiz, a)) ? semComent(readFileSync(join(raiz, a), 'utf8')) : ''
  const lerSql = a => existsSync(join(raiz, a)) ? readFileSync(join(raiz, a), 'utf8').replace(/--.*$/gm, '') : ''
  const confere = (nome, cond, porque) => cond ? ok(nome) : falta(nome, porque)
  const puro = ler('lib/w9.ts'), srv = ler('lib/w9-servidor.ts'), cripto = ler('lib/w9-cripto.ts')
  const impresso = ler('lib/w9-impresso.ts'), acesso = ler('lib/w9-acesso.ts')
  const rotaEquipe = ler('app/api/bookkeeping/w9/route.ts'), rotaImpresso = ler('app/api/bookkeeping/w9/impresso/route.ts')
  const rotaFormulario = ler('app/api/bookkeeping/w9/formulario/route.ts')
  const tela = ler('components/W9DoPrestador.tsx'), form = ler('components/FormularioW9.tsx')
  const vendors = ler('app/api/bookkeeping/vendors/route.ts'), mw = ler('middleware.ts')
  const sql = lerSql('sql/w9-prestador-v1.sql'), sql2 = lerSql('sql/w9-prestador-v2.sql'), sql3 = lerSql('sql/w9-prestador-v3.sql')
  const ordem = ler('scripts/ordem-das-migracoes.mjs')
  const env = existsSync(join(raiz, '.env.example')) ? readFileSync(join(raiz, '.env.example'), 'utf8') : ''
  const todos = { puro, srv, cripto, impresso, acesso, rotaEquipe, rotaImpresso, rotaFormulario, tela, form, vendors, mw, sql, sql2, sql3, ordem, env }
  const faltando = Object.entries(todos).filter(([, v]) => !v).map(([k]) => k)
  if (faltando.length) {
    falta('W-9: os arquivos existem', `ancora perdida e FALHA -- nao lidos: ${faltando.join(', ')}`)
  } else {
    const corpoDe = (txt, nome) => {
      const m = new RegExp(`export async function ${nome}\\(`).exec(txt)
      if (!m) return ''
      const prox = txt.slice(m.index + 30).search(/\nexport /)
      return txt.slice(m.index, prox < 0 ? txt.length : m.index + 30 + prox)
    }
    const codigo = [...arquivos(join(raiz, 'app'), ['.ts', '.tsx']), ...arquivos(join(raiz, 'lib'), ['.ts']), ...arquivos(join(raiz, 'components'), ['.tsx'])]

    // 1. O pedido por link ao prestador saiu e nao volta pela porta dos fundos:
    //    sem pagina publica, sem rota publica, ninguem cria nem usa o link.
    const doLink = []
    for (const arq of codigo) {
      const c = semComent(readFileSync(arq, 'utf8'))
      if (/\b(linkDoW9|criarLinkDoW9|urlDoW9|situacaoDoLinkW9|textoDoPedidoW9)\b/.test(c) || /from\('payee_w9_links'\)\s*\.(insert|upsert)\(/.test(c)) doLink.push(rel(arq))
    }
    confere('W-9: o pedido por link ao prestador saiu (sem pagina nem rota publica, ninguem cria link)',
      !existsSync(join(raiz, 'app', 'w9')) && !existsSync(join(raiz, 'app', 'api', 'w9'))
      && !/'\/w9'|'\/api\/w9/.test(mw) && doLink.length === 0,
      `o W-9 voltaria a ter uma porta sem login: ${doLink.join(', ') || 'app/w9, app/api/w9 ou o middleware'}`)

    // 2. QUEM abre o W-9 e UMA regra (lib/w9-acesso.ts), nas tres rotas: a
    //    equipe pelo funil do escopo por tipo, ANTES do nivel; o cliente so no
    //    proprio cadastro, e so empresa (a mesma regra do 1099 do portal).
    const fnAcesso = corpoDe(acesso, 'acessoAoW9')
    confere('W-9: a regra de quem abre (acessoAoW9): equipe pelo funil, cliente so no proprio cadastro de empresa',
      fnAcesso.search(/if \(!\(await canAccessClient\(auth, id\)\)\) return \{ erro/) > 0
      && fnAcesso.search(/getStaffLevel\(/) > fnAcesso.search(/canAccessClient\(/)
      && /from\('clients'\)\.select\('id, type, language'\)\.eq\('user_id', user\.id\)/.test(fnAcesso)
      && /if \(!meu \|\| meu\.type !== 'business'\) return \{ erro/.test(fnAcesso),
      'o assistente abriria o W-9 de uma empresa, ou um cliente abriria o W-9 de outro pelo id')
    const usamAcesso = []
    for (const [nome, txt] of [['rotaEquipe', rotaEquipe], ['rotaImpresso', rotaImpresso], ['rotaFormulario', rotaFormulario]]) {
      if (/acessoAoW9\([^)]*await getAuth\(\), getUser\)/.test(txt)) usamAcesso.push(nome)
    }
    confere('W-9: as tres rotas perguntam quem abre pela MESMA regra',
      usamAcesso.length === 3,
      `uma rota do W-9 decidiria o acesso do seu jeito (so estas usam acessoAoW9: ${usamAcesso.join(', ')})`)

    // 3. Salvar: a MESMA conta no botao (GET) e na trava (POST), e a trava vem
    //    antes de gravar. Quem salvou vem da SESSAO, nunca do corpo.
    const get = corpoDe(rotaEquipe, 'GET'), post = corpoDe(rotaEquipe, 'POST')
    confere('W-9: salvar -- a tela e a rota fazem a mesma conta (porQueNaoSalva), antes de gravar',
      /semSalvar = await porQueNaoSalva\(db\)/.test(get) && /salvar: !semSalvar/.test(get)
      && post.search(/semSalvar = await porQueNaoSalva\(db\)/) > 0
      && post.search(/semSalvar = await porQueNaoSalva\(db\)/) < post.search(/await gravarW9\(db,/),
      'a tela mostraria Salvar e a rota recusaria, ou a rota gravaria o que a tela esconde (o numero sem a chave)')
    const salvar = post.slice(post.search(/if \(acao !== 'salvar'\)/))
    confere('W-9: quem salvou vem da sessao (a equipe com staff_id, o cliente com user_id)',
      /origem: quem\.tipo === 'equipe' \? 'equipe' : 'cliente'/.test(salvar)
      && /staffId: quem\.tipo === 'equipe' \? quem\.userId : null/.test(salvar)
      && /userId: quem\.tipo === 'cliente' \? quem\.userId : null/.test(salvar)
      && !/b\?\.(origem|userId|staffId|user_id|staff_id)/.test(salvar)
      && /if \(p\.origem === 'cliente'\) linha\.user_id = p\.userId/.test(corpoDe(srv, 'gravarW9'))
      && /staff_id: p\.origem === 'equipe' \? p\.staffId : null/.test(corpoDe(srv, 'gravarW9')),
      'um W-9 poderia ser salvo em nome de outra pessoa (o corpo do pedido diria quem salvou)')

    // 4. O numero fiscal so e gravado CIFRADO, e so a trilha o abre.
    const colsW9 = colunasDoCreateEm(sql, 'payee_w9') || []
    const grava = corpoDe(srv, 'gravarW9')
    confere('W-9: o numero vai cifrado (cifrarTin), e a tabela nao tem coluna para ele em claro',
      /const cifra = cifrarTin\(d\.tin, p\.clientId\)/.test(grava) && /tin_cifrado: cifra\.cifrado/.test(grava)
      && /tin_final: finalDoTin\(d\.tin\)/.test(grava)
      && (grava.match(/\bd\.tin\b/g) || []).length === 2
      && colsW9.includes('tin_cifrado') && colsW9.includes('tin_final')
      && !colsW9.some(c => /^(tin|ssn|ein|itin|numero|tin_claro)$/.test(c))
      && !/add column if not exists (tin|ssn|ein|itin|numero|tin_claro)\b/.test(sql2)
      && /length\(tin_cifrado\) >= 40/.test(sql) && /tin_final ~ '\^\[0-9\]\{4\}\$'/.test(sql),
      'o SSN ficaria legivel para quem le o banco (SQL Editor, backup, service role) -- a FTC Safeguards pede cifrado')
    confere('W-9: sem a chave nao se grava (nunca em claro "por enquanto")',
      /if \(!chaves\.size\) throw new SemChaveDoW9\(CHAVE_AUSENTE\)/.test(cripto) && /aes-256-gcm/.test(cripto)
      && /setAAD\(aad\(clientId\)\)/.test(cripto) && /^W9_CHAVE=/m.test(env)
      && /const problema = problemaDaChaveDoW9\(\)\s*if \(problema\) return problema/.test(rotaEquipe),
      'sem W9_CHAVE o numero seria gravado em claro, a tela ofereceria salvar, ou a chave nao estaria no .env.example')
    const decifram = []
    for (const arq of codigo) {
      const c = semComent(readFileSync(arq, 'utf8'))
      if (/\bdecifrarTin\(/.test(c.replace(/export function decifrarTin\(/g, ''))) decifram.push(rel(arq))
    }
    const revela = corpoDe(srv, 'revelarTin')
    const iTrilha = revela.search(/from\('payee_w9_views'\)\s*\.insert\(linhaDaTrilhaW9\(\{ w9Id: linha\.id, clientId: linha\.client_id, acao: p\.acao, autor: p\.autor \}\)\)/)
    const iPara = revela.search(/if \(eTrilha\) \{/), iDecifra = revela.search(/decifrarTin\(/)
    const fimDoPara = revela.indexOf('\n  }', iPara)
    confere('W-9: so revelarTin decifra, e a trilha grava ANTES (falhou, o numero nao sai)',
      JSON.stringify(decifram) === JSON.stringify(['lib/w9-servidor.ts'])
      && iTrilha > 0 && iPara > iTrilha && iDecifra > iPara && fimDoPara > iPara && fimDoPara < iDecifra
      && /throw falhou\(eTrilha, /.test(revela.slice(iPara, fimDoPara))
      && (revela.match(/\.insert\(/g) || []).length === 1,
      `o numero inteiro sairia sem registro de quem viu: ${decifram.join(', ')}`)

    // 5. Ver o numero inteiro, imprimi-lo e anular: socio e gerente, pelo
    //    nivel, com a PROPRIA senha e o motivo (anular muda qual W-9 vale no
    //    1099 e nao se desfaz); o cliente nunca. A tela pede a senha nos dois.
    confere('W-9: so socio e gerente revelam e anulam (podeRevelarW9), e nunca pelo portal',
      /export function podeRevelarW9\(nivel: unknown\): boolean \{\s*return nivel === 'owner' \|\| nivel === 'manager'\s*\}/.test(puro)
      && /if \(quem\.tipo !== 'equipe' \|\| !podeRevelarW9\(quem\.nivel\)\) return/.test(post)
      && post.search(/!podeRevelarW9\(quem\.nivel\)/) < post.search(/anularW9\(db/)
      && post.search(/conferirSenhaDaPessoa\(/) > post.search(/!podeRevelarW9\(quem\.nivel\)/)
      && post.search(/if \(senha\.ok === false\) return json\(/) > post.search(/conferirSenhaDaPessoa\(/)
      && post.search(/if \(senha\.ok === false\) return json\(/) < post.search(/anularW9\(db/)
      && post.search(/if \(senha\.ok === false\) return json\(/) < post.search(/revelarTin\(db/)
      && /<input[^>]*type="password"[^>]*value=\{anular\.senha\}/.test(tela) && /acao: 'anular', id: anular\.id, senha: anular\.senha/.test(tela),
      'quem atende o balcao (ou o cliente) veria o SSN do prestador, ou revelaria e anularia sem a propria senha e o motivo')
    // A copia com o numero inteiro (decisao do socio, 12/2026: "o dono devera
    // ter a impressao sem supressao de informacao"): UMA regra de quem
    // (impressaoInteira) -- o DONO da empresa, que ja passou por acessoAoW9 e
    // confirma a senha do portal, sem motivo; na equipe, socio e gerente com a
    // propria senha e o motivo. Do dono, a disponibilidade (a chave e a v3) e
    // conferida ANTES de pedir a senha, pela MESMA conta do botao.
    const postImp = corpoDe(rotaImpresso, 'POST'), getImp = corpoDe(rotaImpresso, 'GET')
    const fnDono = (rotaImpresso.match(/\nasync function impressaoDoDono\([\s\S]*?\n\}/) || [''])[0]
    const iSem = fnDono.search(/if \(sem\) return erro\(/), iSenhaDono = fnDono.search(/conferirSenhaDaPessoa\(a\.quem\.userId, /)
    const iRecusaDono = fnDono.search(/if \(senha\.ok === false\) \{/), iRevelaDono = fnDono.search(/revelarTin\(/)
    confere('W-9: quem imprime o numero inteiro e UMA regra (impressaoInteira): o dono, ou socio e gerente',
      /export function impressaoInteira\([^)]*\)[^{]*\{\s*if \(quem\?\.tipo === 'cliente'\) return 'dono'\s*if \(quem\?\.tipo === 'equipe' && podeRevelarW9\(quem\.nivel\)\) return 'equipe'\s*return null\s*\}/.test(puro),
      'o assistente imprimiria o SSN do prestador, ou o dono nao imprimiria o W-9 dele')
    confere('W-9: a copia do dono pede a disponibilidade, a senha do portal e a trilha, nessa ordem',
      postImp.search(/const a = await acesso\(id\)/) >= 0
      && postImp.search(/const como = impressaoInteira\(a\.quem\)/) > postImp.search(/const a = await acesso\(id\)/)
      && postImp.search(/if \(como === 'dono'\) return impressaoDoDono\(req, id, a, form\)/) > postImp.search(/const como = impressaoInteira\(a\.quem\)/)
      && fnDono.length > 0
      && fnDono.search(/sem = await porQueNaoImprimeInteiro\(serviceDb\(\)\)/) >= 0
      && iSem > fnDono.search(/sem = await porQueNaoImprimeInteiro/) && iSenhaDono > iSem
      && iRecusaDono > iSenhaDono && iRevelaDono > iRecusaDono
      && /autor: \{ origem: 'cliente', userId: a\.quem\.userId, ip: ipDe\(get\), navegador: navegadorDe\(get\) \}/.test(fnDono)
      && !/motivo/.test(fnDono.replace(/T\.\w+/g, '')),
      'o portal levaria o numero sem a senha do portal ou sem a trilha, pediria a senha para nada, ou outro cliente imprimiria pelo id')
    confere('W-9: a copia da equipe pede socio ou gerente, o motivo e a senha; a mascarada nao decifra',
      postImp.search(/if \(como !== 'equipe'\) return erro\(/) > postImp.search(/if \(como === 'dono'\)/)
      && postImp.search(/if \(motivo\.length < 3\) return erro\(/) > postImp.search(/if \(como !== 'equipe'\) return erro\(/)
      && postImp.search(/conferirSenhaDaPessoa\(/) > postImp.search(/if \(motivo\.length < 3\)/)
      && postImp.search(/if \(senha\.ok === false\) return erro\(/) > postImp.search(/conferirSenhaDaPessoa\(/)
      && postImp.search(/revelarTin\(/) > postImp.search(/if \(senha\.ok === false\) return erro\(/)
      && /autor: \{ origem: 'equipe', staffId: a\.quem\.userId, motivo \}/.test(postImp)
      && getImp.length > 0 && !/revelarTin\(|decifrarTin\(/.test(getImp)
      && /return pagina\(id, a, null, null\)/.test(getImp),
      'o impresso levaria o numero inteiro sem a mesma trava da tela, ou sem motivo da equipe')

    // 6. Imprimir o formulario que se acabou de preencher NAO grava nem le o
    //    W-9: so desenha o que veio no corpo, com a assinatura em branco, e so
    //    para pedido vindo de uma pagina do proprio sistema.
    const verbosForm = [...rotaFormulario.matchAll(/export\s+(?:async\s+function|const)\s+(GET|POST|PUT|PATCH|DELETE)\b/g)].map(m => m[1])
    const postForm = corpoDe(rotaFormulario, 'POST')
    confere('W-9: imprimir o preenchido nao grava nem decifra, e a assinatura sai em branco',
      JSON.stringify(verbosForm) === '["POST"]'
      && !/gravarW9\(|revelarTin\(|decifrarTin\(|cifrarTin\(|\.insert\(|\.update\(|\.upsert\(|searchParams|nextUrl/.test(rotaFormulario)
      && /assinatura: \{ tipo: 'em_branco' \}/.test(postForm)
      && postForm.search(/if \(!daCasa\(req\)\) return/) >= 0
      && postForm.search(/if \(!daCasa\(req\)\) return/) < postForm.search(/acessoAoW9\(/),
      'imprimir gravaria um W-9 sem o pagador pedir, o numero iria na URL, ou um site de fora fabricaria um "W-9" no endereco do sistema')
    confere('W-9: a tela manda imprimir por POST numa aba nova (o numero no corpo, nunca na URL)',
      /<form method="post" action="\/api\/bookkeeping\/w9\/formulario" target="_blank"/.test(tela)
      && /<input type="hidden" name="dados" value=\{JSON\.stringify\(form\)\} \/>/.test(tela)
      && !/formulario\?|[?&]tin=/.test(tela),
      'o SSN digitado iria no endereco (log da Vercel, Referer, historico do navegador)')

    // 7. A tela obedece o que vem pronto do servidor; o formulario da tela usa
    //    os MESMOS textos do IRS que a folha impressa e nao importa o impresso
    //    (node:crypto nao vai ao navegador).
    confere('W-9: a tela obedece o `pode` do servidor (nao decide nivel)',
      /p\.revelar &&/.test(tela) && /p\.anular &&/.test(tela) && /p\.salvar &&/.test(tela) && /p\.imprimir &&/.test(tela)
      && !/\b(owner|manager|getStaffLevel|nivel)\b/.test(tela)
      && /revelar: equipe && podeRevelarW9\(/.test(get) && /anular: equipe && podeRevelarW9\(/.test(get),
      'a tela e a rota decidiriam o acesso cada uma do seu jeito')
    const caixa = (tela.match(/const caixaDoDono = [\s\S]*?\n  \)\n/) || [''])[0]
    confere('W-9: o botao da copia completa do dono e a trava fazem a MESMA conta, e a senha vai no corpo',
      /const dono = impressaoInteira\(quem\) === 'dono'/.test(get)
      && /semImprimirInteiro = await porQueNaoImprimeInteiro\(db\)/.test(get)
      && /imprimirInteiro: dono && !semImprimirInteiro/.test(get)
      && /export async function porQueNaoImprimeInteiro\(db: any\)/.test(srv)
      && /const imprimir = \(id: string, onde: 'atual' \| 'historico'\) => \(p\.imprimirInteiro \? setDono\(/.test(tela)
      && caixa.length > 0
      && /<form method="post" action="\/api\/bookkeeping\/w9\/impresso" target="_blank"/.test(caixa)
      && /<input type="hidden" name="id" value=\{dono\.id\} \/>/.test(caixa)
      && /type="password" name="senha"/.test(caixa) && !/motivo/.test(caixa)
      && !/impresso\?[^`'"]*senha/.test(tela),
      'a tela ofereceria a copia completa que a rota recusa (ou esconderia a que ela aceita), ou a senha iria na URL')
    confere('W-9: o formulario da tela e o do IRS (os mesmos rotulos e a certificacao da folha), sem importar o impresso',
      /^'use client'/.test(readFileSync(join(raiz, 'components/FormularioW9.tsx'), 'utf8'))
      && !/from '@\/lib\/w9-(impresso|prova|servidor|cripto)'|node:crypto/.test(form)
      && /CERTIFICACAO_W9\.split\('\\n'\)/.test(form) && /INSTRUCOES_DA_CERTIFICACAO/.test(form)
      && (form.match(/\bR\.(linha1|linha2|linha3a|linha3b|linha4|linha5|linha6|linha7|parte1|parte2|ssn|ein|assineAqui|assinatura|data|solicitante)\b/g) || []).length >= 16
      && /CERTIFICACAO_W9\.split\('\\n'\)/.test(impresso),
      'a tela mostraria um formulario e imprimiria outro, ou o navegador tentaria carregar node:crypto')
    confere('W-9: o que vai a tela (e ao portal) nunca leva o numero inteiro',
      /function paraATela\(/.test(rotaEquipe)
      && !/tin_cifrado|decifrarTin|revelarTin/.test((rotaEquipe.match(/function paraATela\([\s\S]*?\n\}/) || [''])[0])
      && /tin: tinMascarado\(r\.tin_tipo, r\.tin_final\)/.test(rotaEquipe)
      && !/revelarTin\(/.test(get)
      && /tin_final/.test((srv.match(/COLUNAS_DO_W9 = ([\s\S]*?)\n(?:const|export) /) || ['', ''])[1])
      && !/tin_cifrado|\*/.test((srv.match(/COLUNAS_DO_W9 = ([\s\S]*?)\n(?:const|export) /) || ['', '*'])[1]),
      'o cliente do portal (ou a tela da equipe, sem senha) receberia o SSN do prestador')

    // 8. As listas FECHADAS do codigo e as do banco: as classificacoes (v1) e
    //    as origens (v2) -- a que o codigo grava tem de estar no CHECK.
    const doCodigo = ((puro.match(/export const CLASSIFICACOES = \[([^\]]+)\]/) || [])[1] || '').match(/'[^']+'/g) || []
    const doBanco = ((sql.match(/check \(classificacao in \(([^)]+)\)\)/) || [])[1] || '').match(/'[^']+'/g) || []
    confere('W-9: as classificacoes do formulario e do CHECK sao as mesmas',
      doCodigo.length === 7 && JSON.stringify([...doCodigo].sort()) === JSON.stringify([...doBanco].sort()),
      `codigo ${doCodigo.join(',')} x banco ${doBanco.join(',')}: um W-9 valido seria recusado pelo banco`)
    const origensDoCodigo = ((srv.match(/origem: ('[a-z]+'(?: \| '[a-z]+')*)\n/) || [])[1] || '').match(/'[^']+'/g) || []
    const origensDoBanco = ((sql2.match(/check \(origem in \(([^)]+)\)\)/) || [])[1] || '').match(/'[^']+'/g) || []
    confere('W-9: as origens que o codigo grava estao no CHECK da v2 (e a v2 roda depois da v1)',
      JSON.stringify(origensDoCodigo) === `["'equipe'","'cliente'"]`
      && JSON.stringify([...origensDoBanco].sort()) === `["'cliente'","'equipe'","'link'"]`
      && /'sql\/w9-prestador-v2\.sql':\s*\['sql\/w9-prestador-v1\.sql'\]/.test(ordem),
      `o banco recusaria o W-9 salvo pelo portal (codigo ${origensDoCodigo.join(',')} x banco ${origensDoBanco.join(',')}), ou a v2 rodaria antes das tabelas`)

    // 8b. A trilha do numero inteiro (v3): a linha e UMA montagem; a da
    //     equipe sai sem as colunas da v3 (antes da migracao o socio segue
    //     vendo o numero), a do dono leva o login e so imprime -- o mesmo que
    //     o CHECK exige, e a v3 roda depois da v2.
    const trilha = (puro.match(/export function linhaDaTrilhaW9\([\s\S]*?\n\}/) || [''])[0]
    const linhaEquipe = (trilha.match(/if \(a\?\.origem === 'equipe'\) \{[\s\S]*?\n  \}/) || [''])[0]
    const linhaDono = (trilha.match(/if \(a\?\.origem === 'cliente'\) \{[\s\S]*?\n  \}/) || [''])[0]
    confere('W-9: a linha da trilha (linhaDaTrilhaW9): a da equipe como antes, a do dono com o login e so impressao, e o CHECK da v3 igual',
      /return \{ w9_id: p\.w9Id, client_id: p\.clientId, staff_id: a\.staffId, acao: p\.acao, motivo \}/.test(linhaEquipe)
      && !/origem:|user_id|ip:|navegador/.test(linhaEquipe)
      && /if \(motivo\.length < 3\) throw/.test(linhaEquipe)
      && /if \(p\.acao !== 'imprimir'\) throw/.test(linhaDono)
      && /origem: 'cliente', user_id: a\.userId, staff_id: null/.test(linhaDono) && /acao: 'imprimir', motivo: null/.test(linhaDono)
      && /origem = 'cliente' and user_id is not null and staff_id is null\s+and acao = 'imprimir'/.test(sql3)
      && /origem = 'equipe' and staff_id is not null and user_id is null\s+and acao in \('revelar', 'imprimir'\) and length\(btrim\(coalesce\(motivo, ''\)\)\) >= 3/.test(sql3)
      && /add column if not exists origem text not null default 'equipe'/.test(sql3)
      && /'sql\/w9-prestador-v3\.sql':\s*\['sql\/w9-prestador-v2\.sql'\]/.test(ordem),
      'a trilha do dono seria recusada pelo banco, a da equipe quebraria antes da v3, ou o portal revelaria o numero na tela')
    confere('W-9: "falta a migracao" se reconhece pela coluna certa (coluna que falta nao e tabela que falta)',
      /if \(code === '42703' \|\| code === 'PGRST204' \|\| \/\\bcolumn\\b\/i\.test\(m\)\) return false\s*return code === '42P01'/.test((srv.match(/export function semTabelaDoW9\([\s\S]*?\n\}/) || [''])[0])
      && /if \(\/payee_w9_views\/\.test\(String\(e\?\.message \|\| ''\)\)\) return false\s*if \(colunaAusente\(e\) === 'user_id'\) return true/.test((srv.match(/export function semMigracaoDoPortal\([\s\S]*?\n\}/) || [''])[0])
      && /if \(p\.autor\.origem === 'cliente' && colunaAusente\(eTrilha\)\) throw new FaltaMigracaoDoW9Trilha\(\)/.test(revela)
      && /if \(colunaAusente\(error\)\) return \{ ok: false, motivo: MIGRACAO_W9_TRILHA \}/.test(corpoDe(srv, 'impressaoDoDonoDisponivel')),
      'a equipe leria a migracao errada (v1 no lugar da v2 ou da v3), ou a impressao do dono antes da v3 viraria erro 500')

    // 9. As migracoes: RLS, revoke, guarda da forma; do W-9 so a anulacao se
    //    altera -- quem salvou (v2) inclusive.
    const tabelas = ['payee_w9_links', 'payee_w9', 'payee_w9_views']
    confere('W-9: a migracao fecha as tres tabelas e confere a forma antes dos indices',
      tabelas.every(t => new RegExp(`alter table public\\.${t} enable row level security`).test(sql)
        && new RegExp(`revoke all on public\\.${t} from anon, authenticated`).test(sql)
        && guardaDaFormaEm(sql, t)),
      'o navegador leria o W-9 com a anon key, ou a migracao adotaria calada uma tabela de mesmo nome')
    confere('W-9: do W-9 so a anulacao se altera (quem salvou inclusive); nada se apaga',
      /grant update \(anulado_em, anulado_por, motivo_anulacao\) on public\.payee_w9 to service_role/.test(sql)
      && tabelas.every(t => new RegExp(`revoke update, delete, truncate on public\\.${t} from service_role`).test(sql))
      && !/grant[^;']*(delete|update)/i.test(sql2)
      && /has_column_privilege\('service_role', 'public\.payee_w9', 'user_id', 'UPDATE'\)/.test(sql2)
      && /where encerrado_em is null;/.test(sql2)
      && !/grant[^;']*(delete|update)/i.test(sql3)
      && /has_table_privilege\('service_role', 'public\.payee_w9_views', 'UPDATE'\)/.test(sql3)
      && /create temp table _conferir_w9_v3/.test(sql3),
      'o W-9 salvo poderia ser reescrito (quem salvou, o numero) depois de salvo, a trilha alterada, ou um link ficaria aberto')

    // 10. A folha escapa tudo: lista FECHADA do que se interpola sem esc(), e
    //     os ajudantes que a lista aceita escapam por dentro.
    const permitidas = [/^marcada \? 'X' : ''$/, /^html$/, /^caixa\(/, /^valor\(/, /^op\('/, /^linhaDeCima$/,
      /^p\.solicitante\.map\(l => valor\(l\)\)\.join\(''\)$/, /^caixasDoNumero\(f, '(ssn|ein)'\)$/,
      /^certificacao$/, /^assinatura$/, /^data$/, /^CSS_DA_FOLHA_W9$/, /^folhaDoW9\(p\.folha\)$/,
      /^revelado$/, /^anulado$/, /^folha$/, /^confere \? '/,
      /^t\.startsWith\('2\.'\) && f\.retencaoBackup \? `<s>\$\{esc\(t\)\}<\/s>` : esc\(t\)$/,
      /^a\.tipo === 'eletronica' \? `<p class="w9f-carimbo">\$\{esc\(a\.carimbo\)\}<\/p>` : ''$/]
    const cruas = []
    for (let i = 0; i < impresso.length; i++) {
      if (impresso[i] === '$' && impresso[i + 1] === '{') {
        let d = 1, j = i + 2
        for (; j < impresso.length && d > 0; j++) { if (impresso[j] === '{') d++; else if (impresso[j] === '}') d-- }
        const e = impresso.slice(i + 2, j - 1).trim().replace(/\s+/g, ' ')
        if (!/^esc\(/.test(e) && !permitidas.some(r => r.test(e))) cruas.push(e.slice(0, 60))
        i = j - 1
      }
    }
    confere('W-9: a folha escapa tudo (lista fechada do que entra sem esc)',
      cruas.length === 0
      && /const valor = \(v: string\) => `<div class="w9f-val">\$\{esc\(v\)\}<\/div>`/.test(impresso)
      && /const op = \(c: string, rotulo: string\) => `<span class="w9f-op">\$\{caixa\(f\.classificacao === c\)\}\$\{esc\(rotulo\)\}<\/span>`/.test(impresso)
      && /const assinatura = a\.tipo === 'eletronica' \? `\/s\/ \$\{esc\(a\.nome\)\}`/.test(impresso)
      && /const data = a\.tipo === 'em_branco' \? '' : esc\(a\.data\)/.test(impresso)
      && /<span class="w9f-dg">\$\{esc\(meus\[i\+\+\] \|\| ''\)\}<\/span>/.test(impresso)
      && rotaImpresso.includes('<title>Form W-9 — ${escaparHtml(') && rotaFormulario.includes('<title>Form W-9 — ${escaparHtml('),
      `texto digitado entraria cru no HTML: ${cruas.join(' | ') || 'um ajudante da folha ou o titulo de uma rota'}`)
    // A barra devolve { css, html }: interpolada inteira, sai "[object Object]"
    // no lugar dela (o typecheck aceita objeto dentro de template). Foi o que o
    // impresso do W-9 fez na primeira versao -- e so o teste no navegador viu.
    const barraCrua = []
    for (const arq of [...arquivos(join(raiz, 'app'), ['.ts', '.tsx']), ...arquivos(join(raiz, 'lib'), ['.ts'])]) {
      if (/\$\{\s*barraDoRelatorio\(/.test(semComent(readFileSync(arq, 'utf8')))) barraCrua.push(rel(arq))
    }
    confere('Nenhum impresso interpola a barra inteira (${barraDoRelatorio(...)})',
      barraCrua.length === 0
      && [rotaImpresso, rotaFormulario].every(r => /const barra = barraDoRelatorio\(\{ voltarPara: voltar,/.test(r)
        && /\$\{barra\.html\}/.test(r) && /\$\{barra\.css\}/.test(r)),
      `a barra sairia "[object Object]" (sem Voltar nem Imprimir): ${barraCrua.join(', ') || 'o impresso ou o formulario do W-9'}`)

    // 11. O 1099: a coluna le pela leitura unica, a leitura que falha nao vira
    //     "No W-9 on file", o texto digitado sai escapado e o convite a
    //     preencher so aparece na tela (no papel do 1099 nao diz nada).
    confere('W-9: a coluna do 1099 le por situacaoDosW9/resumoDoW9 e a falha diz que nao leu',
      /try \{ w9 = await situacaoDosW9\(db, clientId\) \} catch/.test(vendors)
      && /return resumoDoW9\(\{ atual: w9\.atuais\.get\(chave\) \|\| null \}\)/.test(vendors)
      && /if \(!r\) return `<td class="w9"><a class="det" href="\$\{href\}">\? not read/.test(vendors)
      && /const href = esc\(/.test(vendors) && /\$\{esc\(r\.curto\)\}/.test(vendors) && /\$\{esc\(r\.detalhe\)\}/.test(vendors)
      && /r\.situacao === 'falta' \? ' so-tela' : ''/.test(vendors)
      && /isClient \? '\/portal\/w9' : '\/dashboard\/w9'/.test(vendors),
      'a leitura que falha diria "No W-9 on file", o nome digitado entraria cru, ou o convite a preencher sairia impresso no 1099')
    confere('W-9: a chave do W-9 e a do 1099 (chaveDoNome)',
      /export function chaveDoPrestadorW9\(nome: unknown\): string \{\s*return chaveDoNome\(String\(nome \?\? ''\)\)/.test(puro),
      'o W-9 guardado nao apareceria na linha do prestador (grafias diferentes, chaves diferentes)')
  }
}

titulo('DUPLICACOES A DECIDIR (nao sao erros, sao escolhas)')
// Resolvidas: Plans x recurring_plans (sql/contrato-unico-v1.sql), Quotes x
// estimates (orcamentos no Financeiro), staff_roles x team_members
// (sql/equipe-unica-v1.sql). Duplicacao nova entra aqui com o arquivo que a denuncia.
for (const d of [
]) if (existsSync(join(raiz, d[1]))) ver(d[0])

titulo('MENU DUPLICADO EM QUANTOS LAYOUTS')
for (const p of arquivos(join(raiz, 'app'), ['layout.tsx'])) {
  const t = readFileSync(p, 'utf8')
  if (/dashboard\/bookkeeping|\/invitations/.test(t)) console.log(cinza(`   menu em: ${rel(p)}`))
}

console.log()
if (falhas) {
  console.log(vermelho(`Auditoria concluida com ${falhas} falha(s).`))
  process.exit(1)
}
console.log(ciano('Auditoria concluida sem falhas.'))
