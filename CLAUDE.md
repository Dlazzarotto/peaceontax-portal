# Peace on Tax OS — guia para sessões do Claude Code

Este arquivo é lido automaticamente no início de cada sessão. Ele resume o que
qualquer pessoa (ou agente) precisa saber antes de mexer no código. A regra de
negócio completa está em `ESPECIFICACAO.md` — **quando uma regra mudar, a
especificação muda junto, no mesmo commit.**

## O que é

Sistema próprio da Peace on Tax Corp (firma de contabilidade e impostos em
Massachusetts): CRM de clientes, portal do cliente, bookkeeping, faturamento,
contratos, atendimento por WhatsApp/SMS. Next.js 14 (App Router) na Vercel,
Supabase (PostgreSQL + Auth + Storage), Stripe, Plaid, DocuSign, Twilio,
Resend, Anthropic. Publicação automática a cada `git push` na `main`.

Idioma do código, comentários e mensagens ao usuário: **português**. Formatos
voltados ao cliente seguem o padrão dos EUA (datas `MM/DD/YYYY` via `fmtDate`,
moeda em dólar, telefone com DDD americano).

## Comandos

```bash
npm install --legacy-peer-deps   # obrigatório o --legacy-peer-deps (mesmo flag da Vercel)
                                 # o package-lock.json foi gerado com esse flag; `npm ci` puro falha.
                                 # O comando de instalação na Vercel precisa continuar sendo este.
npm run typecheck                # tsc --noEmit — tem de passar limpo
npm run lint                     # ESLint (next/core-web-vitals) — sem erros; avisos são dívida conhecida
npm run auditoria                # 30+ invariantes do sistema; sai com 1 se algum falhar
npm run testes                   # testes de lógica pura (testes/*.mts), sem framework
                                 # só o que decide dinheiro e não dá para conferir lendo
npm run migrar -- sql/x.sql      # aplica migração no Supabase e anota em schema_migrations
                                 # precisa de SUPABASE_DB_URL (psql) ou SUPABASE_ACCESS_TOKEN
                                 # (API, por HTTPS) SÓ no ambiente. --pendentes lista o que falta.
                                 # SUPABASE_PROJECT_REF sozinho NÃO autentica — ele diz em qual
                                 # projeto mexer, não quem está mexendo.
                                 # DE DENTRO DO CLAUDE CODE NA NUVEM NÃO FUNCIONA, e não adianta
                                 # trocar de token: o proxy de lá não repassa o Authorization para
                                 # a api.supabase.com (token válido na máquina do sócio dá 401 ali),
                                 # e psql não passa porque a porta 5432 é inalcançável. De lá, a
                                 # migração vai à mão no SQL Editor.
npm run build                    # next build
npm run dev                      # servidor local (precisa de .env.local, ver .env.example)
```

**Atenção:** `next.config.js` tem `ignoreBuildErrors` e `ignoreDuringBuilds`
ligados. Ou seja, **a Vercel publica mesmo com erro de tipo ou de lint.** Já
houve bug em produção por isso (`new FormanData()` na importação de CSV). Por
esse motivo `typecheck`, `lint` e `auditoria` são a trava real: rode os três
antes de qualquer push.

O `auditoria.ps1` na raiz é a versão PowerShell original do mesmo script;
`auditoria.mjs` é a versão portátil e é a que deve ser mantida.

## Regras que não se negociam

Vêm da seção 2 da especificação. Toda mudança de código precisa respeitá-las:

1. **Quem emite não dá baixa.** Assistente emite fatura; só gerente/sócio
   registra pagamento. A matriz está em `lib/billing-perms.ts`
   (`permissoesFinanceiro`) e **toda rota em `app/api/billing/` passa por ela**.
2. **Nada se apaga sem rastro.** Cancelar preserva; apagar é exceção e é
   bloqueado quando há pagamento. Estorno vai para `payment_reversals` antes.
3. **Ação sensível pede senha e motivo** (editar fatura, estornar, lançamento
   manual, trocar conta bancária). O padrão é `signInWithPassword` com a senha
   do gerente + campo de motivo gravado na tabela de auditoria correspondente.
4. **O cliente é da firma.** Mensagens saem como "Peace on Tax"; autoria só
   por dentro.
5. **Documento que sai leva a marca** (logo, endereço, contato). Exceção
   (decisão do sócio, 11/2026): Balanço e P&L são demonstrativos DO
   CLIENTE — a empresa dele no topo e a Peace on Tax só no rodapé, pequena,
   sem logo (`lib/demonstrativo.ts`).
6. **Consentimento é prova.** Data, hora, IP, origem e texto exato ficam em
   `sms_consent_log`; o histórico nunca é sobrescrito.
7. **O motor decide sozinho, a IA não.** Transferência interna e pagamento de
   cartão são regra determinística. A IA (Anthropic) só sugere categoria.

## Invariantes de código (o que a auditoria confere)

- **Motor de classificação existe em três lugares e precisa ser idêntico:**
  `lib/apply-rules.ts`, `app/api/bookkeeping/categorize/route.ts` e
  `app/api/bookkeeping/rules/route.ts` (`casaTexto`, `limparRuido`,
  `sentidoTransferencia`, `contasDeFora`, `cartaoCitado`, `ehPagamentoNoCartao`,
  isolamento `nonprofit`). Alterou um, altera os três. Unificar num módulo
  único é dívida aceita, não decisão tomada. (Conferido em 11/2026:
  `ehPagamentoNoCartao` só existe em `apply-rules` e `categorize` — a rota de
  regras não reconhece pagamento de cartão. O texto dele é também o de
  `PAGAMENTO_NO_CARTAO`, em `lib/sinal-de-cartao.ts`, e a auditoria confere
  que os três são o MESMO. Também só existem nos dois a conta citada —
  `quatroDigitos`, com o texto de `CONTA_CITADA` de `lib/conta-citada.ts` — e a
  leitura só das contas ATIVAS; a auditoria confere as duas cópias.)
- **Sessão não é identidade.** O `middleware.ts` só garante que existe login
  — a sessão de um cliente bate em qualquer rota. Conferir QUEM está
  chamando é obrigatório DENTRO da rota (`getAuth`, `getUser` + filtro por
  `user_id`, `autorDaRequisicao`, `CRON_SECRET` ou assinatura), e a auditoria
  recusa route.ts sem nenhuma delas. `/api/firm/users/[id]` não conferia nada
  e usava a service role key: qualquer cliente logado virava firma, trocava a
  senha do sócio ou banía qualquer um. Junto com ela, `/api/clients/[id]`,
  `/api/documents[/id]`, `/api/upload`, `/api/process-pdf` e
  `/api/firm/messages`. Daí também: **corpo de requisição nunca vai inteiro
  para o banco** (`clients/[id]` fazia `update({...body})` — dava para gravar
  `user_id`) e **`user_metadata` se mescla, nunca se substitui** (corpo sem
  `role` rebaixava um membro da firma a cliente).
- **Toda rota de API exige sessão** (`middleware.ts`). A lista `API_PUBLIC` é
  fechada: só entra rota que um visitante sem login precisa mesmo chamar
  (agendamento, convite, webhooks, cron da Vercel). Rota de `/api/cron/` só
  aceita `Authorization: Bearer CRON_SECRET` e recusa tudo se a variável não
  existir. Rotinas agendadas ficam em `vercel.json`. Dentro da rota, `getAuth` de
  `lib/api-auth.ts` confere o dono: equipe acessa qualquer cliente, cliente só
  o próprio.
- **Firma × cliente se decide em `lib/papeis.ts`, e só lá.** `ehDaFirma` tem
  uma lista FECHADA (`firm · owner · admin · manager · staff`); papel fora
  dela é cliente. `middleware.ts`, `getRole` de `lib/supabase-server.ts` e
  `isStaff` de `lib/api-auth.ts` perguntam ali. Antes cada um comparava
  `role === 'firm'` por conta própria, e quem era convidado como **staff**
  (o padrão do formulário), manager ou admin virava CLIENTE ao entrar: caía
  no `/portal`, sem linha em `clients`, com 403 em toda rota. A auditoria
  recusa quem voltar a comparar `user_metadata.role` com `'firm'`.
  **E o papel mora em `app_metadata`, não em `user_metadata`.** No Supabase,
  `user_metadata` é do PRÓPRIO usuário: com a sessão dele e a anon key do
  navegador, `auth.updateUser({ data: { role: 'owner' } })` fazia qualquer
  cliente do portal virar firma — e OWNER, porque `getStaffLevel`, sem linha
  em `staff_roles`, caía no mesmo campo. `app_metadata` só a service role
  escreve. Não há reserva lendo `user_metadata`: a reserva seria o buraco de
  volta. Migração: `sql/papel-no-app-metadata-v1.sql`, que **precisa rodar
  antes de o código subir** — ela copia o papel de quem `staff_roles`
  confirma, rebaixa a cliente quem alegava firma sem confirmação (copiar cego
  daria alvará a quem já tivesse forjado `owner`) e lista os rebaixados com a
  linha de SQL pronta para promover quem for de casa. Decide pelo estado de
  DESTINO, não pelo de origem: a primeira versão olhava `user_metadata` e, na
  segunda rodada, rebaixava a firma inteira. A auditoria recusa leitura ou
  escrita do papel em `user_metadata`, e recusa qualquer menção a
  `user_metadata` em `papeis.ts`, `api-auth.ts`, `staff-perms.ts` e
  `middleware.ts`.
- **Nível de acesso vem de `team_members.level`** (`lib/staff-perms.ts`):
  `owner`, `manager`, `junior`. São duas perguntas diferentes: `papeis.ts` é
  a PORTA, `team_members.level` é o PODER. Login da firma sem linha na
  equipe cai no nível que o papel do login dá; consulta que **falha** e quem
  **saiu** da equipe valem `junior` — a reserva do papel nunca decide num
  erro (era assim que um gerente com papel `firm` viraria sócio num tropeço).
- **A equipe é UMA linha por pessoa em `team_members`** (decisão do sócio:
  "juntar tudo como team member"; `lib/equipe.ts`, puro, 118 casos em
  `testes/equipe.mts`; `lib/equipe-servidor.ts`; tela Equipe em
  `/settings/users`; migração `sql/equipe-unica-v1.sql`, que **roda antes de
  o código subir**). Eram três cadastros da mesma gente com três telas que
  discordavam: `team_members` (o CRM, com um rótulo de função que qualquer
  assistente trocava e a tela mostrava "Sócio"), os logins e `staff_roles`
  (o nível, trocado em Minha Conta sem senha, motivo nem rastro). Agora:
  nome, e-mail, login (`user_id`, único), nível e PIN na mesma linha.
  **Editar não toca no nível** — o defeito mudo que motivou: a rota comparava
  o papel com `user_metadata.role`, que a migração do papel esvaziou, achava
  que tinha mudado e reescrevia o nível pelo papel em toda edição de telefone.
  **O nível muda por um ato próprio** (`acao: 'nivel'` em
  `/api/firm/users/[id]`): só o sócio, nunca o próprio, com a senha do sócio
  e o motivo, e a trilha `team_member_audit` gravada **antes** (falhou,
  recusa). `decidirMudancaDeNivel` é a regra; o papel da porta acompanha
  (`papelDoNivel`) porque é a reserva do nível. Quem grava `level`: essa ação
  e o aceite do convite, e só. **Desativar** bloqueia o login, tira do
  seletor e mata o PIN (`validateManagerPin` exige `active`). **Convite** é
  para quem ainda não tem login (`decidirConvite`; login de cliente também é
  recusado), e o novo encerra os pendentes do mesmo e-mail — o "Reenviar"
  deixava o link velho, com outro nível, valendo sete dias. **O aceite
  completa a linha do CRM** (mesmo e-mail, depois mesmo nome sem e-mail) em
  vez de duplicar a pessoa, e não toca no nível de quem já tinha linha.
  `staff_roles` está **congelada** (sem escrita para a service role) e só é
  lida quando a coluna nova ainda não existe. `listUsers` só pagina por
  página (`todosOsLogins`), parando na página VAZIA — sem página vinham 50.
  O Atendimento (`lib/wa-auth.ts`) deixou de ter a sua definição de nível.
  `/team` redireciona; Minha Conta ficou com a senha e o próprio PIN.
- **Em cima do nível há autorização por pessoa** (`lib/permissoes.ts`,
  tabela `staff_grants`). O nível é a base; cada concessão é um sim ou não
  explícito que o vence; o sócio é imune a concessão negativa. Quem monta o
  conjunto é `permissoesDe` — `lib/billing-perms.ts` só busca o que está
  gravado, e as 12 rotas de `billing/` herdam pelo mesmo funil. A tabela é
  APPEND-ONLY: o estado atual é a view `staff_grants_atual`, então estado e
  histórico não podem discordar. Motivo é obrigatório, só o sócio autoriza,
  ninguém mexe no próprio. Autorizar `receber` a quem emite quebra o
  princípio 1 — `conflitoDeSeparacao` diz o quê, a tela avisa antes de
  salvar e o motivo fica gravado. A lista de chaves está no módulo E no
  `CHECK` do SQL; a auditoria falha se divergirem.
  Migrações: `sql/permissoes-por-pessoa-v1.sql` (a tabela) e `-v4.sql`, que
  troca o `CHECK` inteiro e por isso contém a v2 e a v3 — rodar a v1 e a v4
  basta. As quinze chaves.
- **Documento nasce rascunho; enviar é outra decisão, com chave própria.**
  `enviar` estava pendurado em `perms.cancelar`: com autorização individual,
  soltar cancelar soltaria o envio junto. Quem pode enviar tem o botão
  **Criar e enviar** (`enviarAgora` no POST, conferido no servidor); quem não
  pode vê só **Salvar rascunho**, e o rascunho não se perde.
- **A tela pede a mesma chave que a rota exige — e isso é conferido.** Foi a
  falha de método que custou mais caro aqui. As auditorias olhavam ARQUIVOS:
  quem chama a rota, qual cliente ela alcança, RLS, erro engolido. Nenhuma
  perguntou se o **botão** e a **trava** pedem a mesma coisa — e eles vivem em
  arquivos diferentes, então conferir cada um sozinho nunca acha a
  discrepância. Dois casos reais: o botão **Enviar** pedia `cancelar` e a rota
  exigia `enviar` (a fatura ficava rascunho, não chegava ao cliente e não saía
  e-mail); o botão **Estornar** pedia `estornar` e a rota barrava antes num
  `!perms.receber` que cobria o POST inteiro — quem recebesse `estornar` sem
  `receber` via o botão e levava 403. Agora a auditoria faz duas conferências:
  a **automática**, que casa `perms?.X && … acao(_, 'Y')` da tela com
  `action === 'Y' … !perms.Z` da rota (pelo `perms` IMEDIATAMENTE ANTERIOR, não
  por distância de regex — medir distância já acusou defeito que não existia),
  e uma **tabela declarada** para os botões cujo destino não dá para deduzir
  lendo. Botão novo entra na tabela.
- **Mandar documento ao cliente pede a chave `enviar` — na tela TAMBÉM.** O
  botão **Enviar** da lista olhava `perms.cancelar` enquanto a rota exigia
  `perms.enviar`: quem recebesse a autorização de enviar continuava sem o
  botão, e a fatura ficava **rascunho para sempre** — não chega ao portal do
  cliente (rascunho nunca aparece lá, de propósito) e não sai e-mail. Nada de
  fora avisa; o cliente simplesmente não vê fatura nenhuma. **Reenviar** e
  **Cobrar** tinham o mesmo acoplamento, nos dois lados, e também passaram a
  `enviar`: mandar documento ao cliente é enviar, não cancelar. Por NÍVEL nada
  muda (as duas chaves são de gerente/sócio); o que muda é a autorização por
  pessoa, que é justamente para isso. A auditoria confere os três pontos.
- **A lista de faturas é do dia e é de quem emitiu — e só o SÓCIO é
  ilimitado** (`lib/escopo-faturas.ts`, `/api/billing/consulta`, migração
  `sql/consulta-de-faturas-v1.sql`). O corte do dia vem de
  `lib/dia-da-firma.ts` (`America/New_York`), nunca do servidor: às 20h de
  Malden já é o dia seguinte em UTC e a lista zerava no meio do expediente.
  **O que mudou (decisão do sócio):** `verTodasFaturas` vinha por NÍVEL, e
  com isso o GERENTE abria a tela com o histórico inteiro à mostra. Quem
  passa pela mesa lê quanto cada cliente da firma pagou — e abrir a tela não
  é a mesma coisa que PRECISAR daquele dado. Agora a lista nasce FECHADA no
  próprio dia, das próprias faturas, com busca por período e por situação
  (`todas · em aberto · pagas · canceladas · rascunhos`, lista FECHADA).
  **Sair disso é um ATO**: pede senha e motivo de um gerente ou sócio, a
  liberação vale 30 minutos e fica em `invoice_query_audit` — que é a trilha
  E a janela, porque duas tabelas poderiam discordar e aí "quem viu a
  carteira em setembro" deixa de ter resposta. `via` separa `proprio`
  (o gerente na própria máquina) de `senha` (liberou para outra pessoa),
  pela mesma razão de `aprovadoVia` no recebimento. **Senha certa não
  basta**: o nível de quem autoriza é conferido, como em `podeAprovar`.
  A regra mora em `decidirConsulta`, e a TELA CHAMA A MESMA FUNÇÃO —
  o servidor manda `escopo` pronto e a tela não recalcula nada.
  Três armadilhas que o módulo fecha: **pedido SEM data é amplo**, não "o
  dia de hoje" (é o jeito mais fácil de ver tudo sem parecer que se pediu);
  **emissor ausente é QUALQUER emissor**, não "eu"; e a recusa devolve o
  filtro SEGURO, nunca o aberto. A rota **recusa com 403** em vez de
  devolver calada uma lista curta — lista curta sem explicação é uma
  afirmação falsa ("não há fatura") e quem olha conclui que o sistema
  perdeu o documento; a tela abre o pedido de autorização em cima disso.
  O `?id=` respeita o MESMO escopo: fechar a lista e deixar o id aberto é
  fechar a porta e esquecer a janela. 40 casos em
  `testes/escopo-faturas.mts`; a auditoria confere os quatro elos.
  **Abrir UMA fatura é uma regra só, em três portas** (`podeAbrirFatura`;
  a janela é lida por `quemConsulta` de `lib/escopo-faturas-servidor.ts`):
  a edição pelo `?id=`, a IMPRESSÃO e a aba Parcelamentos. A impressão
  (`/api/billing/print`) não conferia nada além de "é da equipe" — com o id,
  imprimia-se qualquer fatura da carteira, inclusive a de empresa que o
  assistente não pode abrir — e punha texto do banco cru no HTML (o nome do
  cliente é digitado por ele no convite). Agora confere `canAccessClient` e
  `podeAbrirFatura` ANTES de ler itens e pagamentos, e escapa tudo: a
  auditoria tem uma lista FECHADA do que pode ser interpolado ali, e
  interpolação nova fora dela falha. A aba Parcelamentos recebe pronto
  `podeAbrirFatura` (o link do número da fatura só nasce com ele; sem ele, 🔒
  e a explicação de como liberar) e `faltaPagar` (o saldo da fatura, total
  menos o recebido — a mesma conta da coluna Saldo e da impressão). Na
  fatura impressa, o parcelamento termina em "Falta pagar", a parcela
  `canceled` sai "cancelada" e, com parcela em aberto, o rodapé diz
  "conforme o parcelamento" — o `due_date` da fatura parcelada é o da 1ª
  parcela. 52 casos em `testes/escopo-faturas.mts`; oito conferências na
  auditoria, sabotadas de 16 jeitos; 31 conferências contra o build de
  produção (sócio, gerente com e sem `verTodasFaturas`, janela viva e
  vencida, assistente, cliente) e 10 na tela.
- **Dado de cliente tem uma porta só: `/api/clients/profile`**, com
  `editarCliente` + senha da própria pessoa + motivo, gravando
  `previous_state`/`new_state` em `client_audit`. `/api/clients/[id]` PATCH
  move apenas o FLUXO (`stage`, `assignee`, `notes`) e recusa campo de
  cadastro apontando o caminho certo — aceitava nome, e-mail e telefone sem
  nada disso, e trocar o e-mail troca o acesso do cliente ao portal. Aqui
  era PIN e virou senha (princípio 3); o PIN segue em uso na troca de acesso
  do cliente ao portal (`/api/clients/access`).
- **Recebimento: cartão e Zelle sozinho, o resto com senha de gerente/sócio**
  (`lib/recebimento-aprovacao.ts`). `FORMAS_LIVRES` é uma lista de LIVRES,
  não de bloqueadas — forma nova nasce pedindo aprovação. Espécie é o caso
  que originou: não existe até alguém digitar, e o sócio agora pode
  autorizar `receber` a quem também emite. Senha certa não basta, `podeAprovar`
  confere o nível do aprovador; quem aprovou vai para `invoice_audit`
  (`reason` e `next.aprovadoPor`). A trava é da ROTA — a tela só antecipa.
- **A autorização é um CÓDIGO, um por cobrança** (`lib/codigo-autorizacao.ts`,
  tabela `approval_codes`, migração `sql/codigo-de-autorizacao-v1.sql`). O
  gerente abre **Financeiro → Autorização** no PRÓPRIO login, aparece um
  número e ele dita; vale 10 minutos e **uma** cobrança. Substituiu pedir a
  senha do gerente na máquina do balcão, que tinha três defeitos: senha de
  terceiro em máquina alheia, o limite de tentativas de login do Supabase por
  IP (40 atendimentos/dia do mesmo escritório na temporada) e uma senha
  liberando infinitas cobranças. A senha fica como **reserva** para quando
  quem aprova é quem opera, e a trilha grava `aprovadoVia: 'codigo' | 'senha'`
  — sem isso "aprovado por X" não diz se X estava presente.
  **O consumo é atômico**: um `UPDATE ... where usado_em is null and
  expira_em > now() RETURNING` na função `consumir_codigo_de_autorizacao`.
  Conferir antes e gravar depois deixaria dois atendentes liberarem duas
  cobranças com o mesmo número — testado com duas sessões simultâneas.
  Gerar um código novo encerra o anterior não usado (um gerente, um código
  vivo). O alfabeto não tem `O·0·I·1·L·S·5·Z·2`: o número é DITADO. O nível
  de quem emitiu é conferido **no uso**, não só na emissão.
- **O assistente fica em PESSOA FÍSICA, e não baixa arquivo.**
  `canAccessClient` (o funil de ~40 rotas) era `if (auth.isStaff) return true`
  — toda a equipe via os quase mil cadastros. Agora ele lê o **tipo** do
  cliente: Empresa exige `verEmpresas` (gerente e sócio têm por nível).
  Empresa é a carteira do ano todo (bookkeeping, payroll, EIN); pessoa física
  é a temporada e o balcão. `baixarArquivo` separa **ver da lista** de **tirar
  cópia**: o arquivo é o que sai do prédio. `clients.assignee` continua sendo
  rótulo de CRM, não controle de acesso — o escopo é por TIPO, e por isso
  trocar o tipo na ficha pede senha e motivo.
  `/api/clients` filtra a lista E as contagens do `?resumo=1` (contar empresas
  para quem não pode abri-las vaza o tamanho da carteira), e pedir
  `?type=business` sem autorização **recusa** em vez de devolver pessoa física
  em silêncio. A tela obedece `tipos` do servidor: o cartão Empresas não
  existe porque o dado não chega, não porque a tela esconde.
  `serviceDb` mudou para `lib/service-db.ts`: `canAccessClient` passou a
  precisar do nível, e `api-auth → staff-perms → api-auth` é ciclo. Em ESM
  às vezes funciona — "às vezes funciona" não sustenta controle de acesso.
  `api-auth` reexporta `serviceDb` para as ~40 rotas que já o importam de lá.
  Migração: `sql/permissoes-por-pessoa-v4.sql` (substitui o `CHECK` da v3).
  O texto de cada nível em `app/settings/users/page.tsx` descreve o que o
  sistema FAZ (matriz da seção 3): mudou a matriz, muda o texto.
- **O caixa da firma é a firma como CLIENTE de si mesma** (`clients.is_firm`,
  `lib/caixa-firma.ts`, tela `/dashboard/caixa`, migração
  `sql/caixa-da-firma-v1.sql`). O bookkeeping inteiro é amarrado a
  `clients.id`; dar livro próprio à firma com tabelas separadas seria a
  QUARTA cópia do motor de classificação. O preço da escolha é que a firma
  aparece por padrão em toda tela que lista cliente — o contrário do padrão
  da casa —, e quem paga esse preço são duas travas, e só elas:
  `canAccessClient` (a linha da firma é **só do sócio**: `verEmpresas` não
  serve, porque o gerente a tem por nível e abriria a folha de pagamento) e
  `clientesOcultos`, que tira a firma das LISTAS — seletor de fatura e de
  contrato, central de bookkeeping, alertas, e `/api/clients` também das
  CONTAGENS. `empresasVedadas` virou `clientesOcultos` porque o nome antigo
  dizia metade, e o erro da consulta agora VIAJA (`{ ocultos, erro }`): um
  conjunto vazio ali não esconde nada e mostraria justamente a carteira de
  empresas que o escopo existe para esconder. A mesma varredura achou
  `/api/bookkeeping/payees?all=1`, que agrega a carteira inteira (o nome de
  cada cliente e com quem ele gasta) e ficara de fora do escopo por não
  receber `clientId`. `is_firm` nunca vem do corpo do pedido — marcar um
  CLIENTE faria o cliente sumir de todas as listas — e o banco só admite uma
  firma (índice único parcial). **A coluna pode ainda não existir**:
  `idDaFirma` trata a ausência como "ainda não há caixa" em vez de derrubar o
  funil de acesso, senão o sistema recusaria tudo entre o deploy e a migração
  feita à mão. O Plaid do caixa é o mesmo do portal: `link-token` e
  `exchange` passaram a aceitar `clientId` da equipe, pelo funil
  `canAccessClient` (era o que `/api/plaid/items` já fazia) — e a URL de
  retorno `/dashboard/caixa` precisa entrar em *Allowed redirect URIs* no
  painel do Plaid, senão banco OAuth não conecta (a rota avisa, em vez de só
  falhar).
- **Contabilidade fiscal × caixa diário: a receita passa por "Recebimentos a
  depositar".** (`lib/deposito-match.ts`, `lib/caixa-recebimentos.ts`,
  `lib/stripe-repasse.ts`, `/api/caixa/depositos`, migrações
  `sql/caixa-conciliacao-v1.sql` e `-funcao-v1.sql`.) O livro da firma é
  **regime de caixa**: despesa direto do extrato, receita no RECEBIMENTO da
  fatura, numa conta de passagem (o Undeposited Funds do QuickBooks) que o
  depósito esvazia. **A receita não é lida do extrato** porque na mesma conta
  caem o depósito de cheque/Zelle (um a um) e o repasse do Stripe, que junta
  vários pagamentos e chega LÍQUIDO — lendo só o banco, a receita bruta nunca
  fecha, e é a bruta que vai no 1099-K. A conta de passagem **fecha em zero**:
  `+ recebimentos − taxa − transferência = 0`, e é isso que o teste exige.
  **A conciliação é UMA RPC** (`conciliar_deposito`): são cinco escritas que
  valem juntas ou nenhuma, e **o valor é recalculado no banco** — a tela manda
  ids, número vindo do navegador não lança despesa. Testado no PG 16, inclusive
  duas sessões simultâneas (a segunda recebe `ja_conciliado`). Três recusas
  deliberadas: depósito MAIOR que os recebimentos é `falta_recebimento` (não é
  taxa negativa — é fatura paga que ninguém baixou); **reembolso dentro do
  repasse não é taxa** (seria despesa que não existiu, com a receita ainda
  lançada); e recebimento estornado DEPOIS de depositado não some do livro,
  vira aviso. A sincronização dos recebimentos é **idempotente e sem gancho no
  caminho do dinheiro** — `invoice_payments` é gravado em três lugares e
  apagado no estorno; pendurar a criação do lançamento em cada um seriam
  quatro pontos para manter em pé. O índice único em `payment_id` é o que
  garante que rodar duas vezes não dobra a receita do ano — e ele tem de ser
  **SIMPLES, não parcial**: a v1 criou `where payment_id is not null`, e
  `on conflict (payment_id)` **não infere índice parcial** (precisaria repetir
  o predicado, que o PostgREST não tem como mandar). A tela falhou em
  produção com `there is no unique or exclusion constraint matching the ON
  CONFLICT specification` e nenhum recebimento entrava. `sql/caixa-conciliacao-v2.sql`
  troca. Em UNIQUE o Postgres trata cada NULL como distinto, então as dezenas
  de milhares de linhas do extrato (todas com `payment_id` nulo) continuam
  entrando — conferido no PG 16 nos dois sentidos.
  E a rotina **deixou de depender da forma do índice**: usa `insert` puro e
  trata o 23505 linha a linha. Depender do formato de um índice para a
  sincronização funcionar é frágil — já derrubou tudo uma vez, e o conserto
  exigia migração. O índice segue sendo quem garante que a receita não
  dobre; a rotina só não pergunta como ele foi criado.
- **Conciliar depósito: a tela soma o item COMO A ROTA O MONTA, e o Zelle,
  o cheque e a espécie vêm sugeridos por regra** (`lib/deposito-match.ts`,
  `lib/caixa-recebimentos.ts`, `lib/stripe-repasse.ts`, `/api/caixa/depositos`,
  `components/CaixaDepositos.tsx`). "O cliente pagou em Zelle, foi dado baixa
  na mesa, e o depósito não concilia": com o recebimento MARCADO, a tela
  dizia "Bruto escolhido $0.00" e "Faltam $100.00 — há pagamento neste
  depósito que não está lançado em nenhuma fatura". A rota montava o item do
  trânsito como `{ id, data, descricao, valor }` e a tela somava `r.amount`
  — campo que não existe: a soma era sempre zero, toda seleção dava
  `falta_recebimento` e o Conciliar **nunca ligou, para depósito nenhum,
  desde que a tela nasceu** (09/2026). Cada arquivo sozinho parecia certo —
  de novo a classe do botão × trava —, o estado era `any` (o typecheck não
  via) e a conferência da auditoria só olhava se a tela IMPORTAVA a função
  da rota: mesma função, campo errado. Agora o item nasce em
  `itemDoTransito` (a rota) e a conta é `conferirSelecao` (a tela soma o
  MESMO item, pelo campo `valor`), com o estado tipado por
  `RespostaDosDepositos` — recolocar a chamada antiga derruba o typecheck —,
  e a auditoria confere os oito elos.
  **A sugestão é regra determinística, e só MARCA** (princípio 7):
  `sugerirRecebimentos` procura, entre os recebimentos em trânsito de Zelle,
  transferência, cheque, espécie e Venmo (`FORMAS_DEPOSITADAS` — cartão e
  ACH chegam no repasse do Stripe, que tem o caminho dele), o de valor IGUAL
  ao centavo numa janela da data (`janelaDaForma`: Zelle e transferência de
  3 dias antes a 5 depois; cheque, espécie e Venmo até 30 depois, porque o
  depósito do cheque demora). O nome do cliente ou a razão social no texto
  do banco (`nomeNoTexto`: sem acento, maiúscula nem espaço — "Gustavo de
  Lima" casa "GUSTAVO DELIMA" —, ou o primeiro e o último nome fortes, sem
  partícula; e por PALAVRAS INTEIRAS: a primeira versão comparava o texto
  todo colado como trecho e achava "Ana Lima" dentro de "JULIANA LIMA") marca
  (`nome`); um candidato só, num texto que não diz quem
  pagou (o "DEPOSIT" do cheque), também marca (`unico`); texto que nomeia
  OUTRO pagador, ou mais de um candidato, não marca nada (`conferir`, com os
  candidatos primeiro e destacados). Um recebimento sugerido a dois
  depósitos fica com o mais forte (`sugerirParaTodos`); empate, com nenhum.
  Quem concilia continua sendo o clique, e o banco recalcula
  (`conciliar_deposito`). Leitura das formas que falha é AVISO e nenhuma
  sugestão — nunca "nenhum candidato". **Não cobre**: um Zelle que paga duas
  faturas (somar combinações seria adivinhar) e quem paga em nome de outro
  (cônjuge, empresa) — os dois ficam para marcar à mão.
  **E a sincronização lia mil.** `sincronizarRecebimentos` lia
  `invoice_payments` com `.limit(20000)` em ordem de data — o PostgREST
  devolve os MIL mais antigos — e apagava do livro, como estornado, todo
  recebimento que não leu: no build da `main` com 1.206 recebimentos, 156
  linhas recentes sumiram na primeira abertura (o Zelle do caso entre elas).
  E os nomes iam num `.in()` de até mil ids, que o gateway recusa: com muitos
  a lançar de uma vez, a tela nem abria ("Faturas: "). Agora tudo por
  `todasAsLinhas`, os ids em lotes de 100 (`emLotes`), e o estorno apaga em
  lotes, só o que não foi depositado. Latente em produção (a firma tem perto
  de cem recebimentos). A rota lê o trânsito, o extrato e as marcas do mesmo
  jeito. **O repasse do Stripe se procura pela DATA de chegada**
  (`repassesParaODeposito`: de 6 dias antes a 2 depois do depósito, até 10
  páginas de 100), não pelos 50 mais recentes — na temporada, 50 repasses
  são poucas semanas, e o depósito antigo ouvia "nenhum repasse do Stripe";
  a conta que recusa o filtro cai nos 100 mais recentes, e qualquer outro
  erro LANÇA. 128 casos em `testes/deposito-match.mts` (com o item de verdade
  da rota, o defeito antigo reproduzido e uma varredura de 400 cenários) e 26
  novos em `testes/stripe-repasse.mts` (Stripe de mentira: a janela cobre
  tudo o que `repasseDoDeposito` aceita, paginação, teto, a volta, o erro
  que não vira lista vazia); quatro conferências na auditoria, sabotadas de
  24 jeitos, e os testes do Stripe de 7. No build de produção, com
  `conciliar_deposito` de verdade no PG 16: 41 conferências nas rotas, 8
  acima do teto de mil, 23 na tela (computador e celular) e o defeito
  reproduzido no build da `main`. Nada a migrar. **Não testado daqui**: o
  Stripe de verdade (sem chave no container).
  **E o repasse MANUAL do Stripe não tem lista** (`explicarRepasse` em
  `lib/stripe-repasse.ts`). "O Stripe não está sincronizando no meu caixa": o
  "Perguntar ao Stripe" do depósito de $2,869.66 mostrava "⚠️ Stripe: Balance
  transaction history can only be filtered on automatic transfers, not
  manual." — o Stripe só lista os lançamentos de um repasse AUTOMÁTICO
  (`payout` em `balanceTransactions.list`, "For automatic Stripe payouts
  only"), e os da firma são feitos à mão (cronograma manual, ou instantâneo);
  a rota devolvia 502 com o texto cru. Agora: o **automático** segue pela
  lista, que também tem de FECHAR ao centavo com o repasse (em apuração,
  `in_progress`, ela vem pela metade); o **manual padrão se reconstrói** pelo
  que ficou DISPONÍVEL no saldo entre o repasse anterior que não falhou e
  este (`available_on` em (anterior, este], tirando os próprios repasses,
  lido por `created` desde 60 dias antes do anterior, até 50 páginas) e **só
  vale se a soma fechar ao centavo** — fecha se, e só se, a sobra do saldo
  depois do anterior é a mesma de depois deste, o que o botão de repasse do
  painel faz (leva o disponível inteiro). Repasse de PARTE do saldo, com
  sobra de antes, leitura incompleta ou **instantâneo** (pode levar dinheiro
  ainda não liberado) → **422 explicado** e nada marcado; qualquer outro erro
  do Stripe → 502. A mensagem do que não fecha manda marcar **só a cobrança
  que veio INTEIRA**: "a diferença vira taxa", dita de tudo, lançaria como
  taxa o dinheiro que ficou no Stripe — e cobrança dividida entre dois
  repasses não se concilia por aqui (o recebimento é uma linha só). O que o
  Stripe marcou **sobe para o topo da lista** (`ordemNaTela(…,
  doStripe?.selecionar)`, "· deste repasse"): a nota pede "confira", e com
  dezenas em trânsito os marcados ficavam espalhados pela rolagem. De
  passagem, `casarRepasse` contava a "cobrança sem recebimento" por CHAVE —
  cada cobrança tem `ch_` e `pi_` e o recebimento guarda uma —, então todo
  repasse casado inteiro acusava cobranças órfãs; agora conta por cobrança.
  **O que resolve de vez é o cronograma de repasse AUTOMÁTICO no Stripe**
  (Settings → Payouts), e é decisão do sócio. 144 casos em
  `testes/stripe-repasse.mts` (um livro de saldo do Stripe simulado: taxa,
  liberação, repasses inteiros, parciais, instantâneos, automáticos e que
  falharam, reembolso; varredura de 300 históricos de repasse inteiro, que
  sempre fecham com o conjunto exato, e de 300 parciais, em que fecha se e
  só se a sobra é a mesma) e 138 em `deposito-match`; 15 elos na auditoria,
  sabotados de 20 jeitos, e os testes de 19. No build de produção contra um
  Stripe de mentira que recusa o filtro com a mensagem de verdade: 43
  conferências (o depósito de $2,869.66 reconstruído e conciliado pela
  `conciliar_deposito` de verdade no PG 16, a passagem fechando em zero, o
  parcial e o instantâneo explicados, o gerente recusado, a tela no
  computador e no celular). Nada a migrar. **Não testado daqui**: o Stripe de
  verdade — em especial, se os repasses da firma levam o saldo inteiro.
- **`bank_transactions.source` tem CHECK, e ele nasceu no PAINEL.** A
  sincronização dos recebimentos morreu em produção com
  `violates check constraint "bank_transactions_source_check"`: o caixa da
  firma trouxe três origens novas (`recebimento`, `deposito`, `taxa` — as
  duas últimas usadas pela própria `desconciliar_deposito`, que apaga
  `where source in ('deposito','taxa')`) e a lista fechada não as conhecia.
  Nenhum `.sql` tinha o CHECK: é de novo o **schema que só existe no banco
  vira folclore**. `sql/caixa-origens-v1.sql` traz a regra para o
  repositório e recria o CHECK como a **UNIÃO** do que já está gravado na
  tabela com o que o código grava — montar a lista "que eu acho que é a
  certa" recusaria uma origem antiga e travaria a importação sem aviso
  (conferido: uma origem fora do código sobreviveu). A lista sai pelo `union`,
  ordenada: `||` cru repetia `plaid` e a ordem mudava a cada rodada, o que
  faz comparar o CHECK de dois bancos acusar diferença que não existe.
  **A conferência testa o CHECK de verdade, mas numa tabela TEMPORÁRIA** —
  `pg_get_constraintdef` copia o predicado real para uma tabela de uma coluna
  e o insert de teste vai lá. Ler o texto do CHECK não prova nada; inserir em
  `bank_transactions` também não serve, e foi o que derrubou a migração em
  produção: a primeira versão inseria com quatro colunas e bateu em
  `null value in column "description" violates not-null constraint` —
  **conferência não pode depender de colunas que ela não conhece.** Como o
  SQL Editor roda tudo numa transação, o CHECK novo voltou atrás junto e a
  migração inteira não valeu (reproduzido no PG 16, nos dois sentidos).
  A auditoria casa cada `source: '…'` escrito perto de `bank_transactions`
  com a lista da migração — olhando o ARRAY, não o arquivo (o bloco de
  conferência cita os mesmos nomes, e a primeira versão passava com o valor
  removido) — e **âncora perdida é FALHA, não lista vazia**: sem o
  `unnest(array[` ela não confere nada, e esse é justamente o modo de falhar
  que já passou despercebido aqui.
- **O fluxo de caixa lê o EXTRATO, não o livro inteiro** (`lib/fluxo-de-caixa.ts`,
  `/api/caixa/fluxo`, `components/CaixaFluxo.tsx`). A mesma tabela guarda o
  extrato e a conta de passagem; somar as duas conta o mesmo depósito **duas
  vezes** e antecipa o cheque recebido e ainda não depositado. `ehDoExtrato`
  tira `recebimento · deposito · taxa` (`ORIGENS_DE_PASSAGEM`), e a auditoria
  casa essa lista com quem de fato grava passagem — `lib/caixa-recebimentos.ts`
  e o `source in (…)` de `desconciliar_deposito` —, além de exigir que
  `movimentoDeBanco` FILTRE, não só declare. Transferência entre contas da
  própria firma sai pelo PAR, nunca pela coluna: o crédito do depósito
  conciliado também tem `transfer_match_id`, mas apontando para a passagem, e
  cortar por "tem `transfer_match_id`" apagaria a entrada de dinheiro. O
  fluxo **não espera classificação** — o P&L exige `approved` porque lucro
  depende da conta certa; o débito saiu da conta de qualquer jeito, e a firma
  tem centenas de linhas na fila. A projeção é conservadora de propósito:
  **fatura vencida fica fora** (aparece à parte), **conta a pagar vencida
  fica dentro** e mensalidade não faturada não entra — superestimar entrada
  faz a firma gastar o que não tem. Toda rota de `/api/caixa/` é **só do
  sócio** (a auditoria confere as quatro), porque o a receber é a carteira
  inteira, inclusive as empresas que o escopo por tipo esconde.
- **Os três números do topo do caixa reusam definições que JÁ existem**
  (`faturasEmAberto`, `aReceber`, `somaRecebido` em `lib/fluxo-de-caixa.ts`,
  servidos por `/api/caixa/fluxo`): **em aberto** é a MESMA régua da projeção
  (só fatura com saldo) e mostra o EMITIDO; **a receber** é o projetado mais
  o vencido que a projeção separa de propósito; **pagas no mês** é o que
  ENTROU no mês do ESCRITÓRIO (`janelaDaFirma`, a janela do relatório de
  recebimentos). Achado anotado, decisão do sócio: o painel (`/dashboard`)
  ainda corta "recebido no mês" pela data UTC (`somaPeriodo`), então um
  pagamento das 20h do dia 31 cai em meses diferentes nas duas telas.
  **O botão "Ocultar valores"** (`components/OcultarValores.tsx`) mascara só
  o DINHEIRO — contagens ficam, dizem quantas e não quanto —, vale no fluxo,
  nos depósitos e nas contas a pagar; o livro (`BookkeepingTab`) fica de
  fora, porque é o componente dos clientes. A escolha mora no navegador
  (localStorage): conforto de quem olha, não regra do sistema. Todo
  componente do caixa formata dinheiro por `useDinheiro()`, nunca por
  `money` direto, senão um valor escapa da máscara.
  **E a rota passou a paginar.** Fatura em aberto, pagamento do mês e o
  extrato do realizado liam com `.limit(5000)`/`.limit(20000)`, que o
  PostgREST corta em 1000; o extrato vinha em ordem crescente, então os
  meses RECENTES eram os que sumiam do fluxo. 13 casos novos em
  `testes/fluxo-de-caixa.mts`.
- **O saldo da conta vem do BANCO; o do extrato é reserva** (`saldoEmConta`,
  `bank_accounts.current_balance`, migração `sql/caixa-saldo-da-conta-v1.sql`).
  O `/transactions/sync` do Plaid traz a transação, **não o saldo depois
  dela** — então quem conectou o banco (o caminho recomendado) via "saldo
  desconhecido" para sempre e a projeção nascia sem o número de que depende.
  O `/accounts/get`, que a sincronização já chamava, traz `balances.current`;
  só faltava onde guardar. Na falta dele vale o saldo corrido do CSV, e a
  tela diz **de qual fonte** veio e de quando: o do extrato só sabe até a
  última linha importada. Não duplica o balanço — lá a pergunta é "quanto
  tinha em 31/12", que só o corrido responde. Cartão de crédito fica fora da
  soma (ali o saldo é dívida). **Saldo desconhecido não é zero**, e **zero
  informado pelo banco é um saldo** — tratar a conta zerada como desconhecida
  esconderia justamente o aperto. As colunas podem não existir ainda: a
  sincronização e a rota caem para a consulta sem elas (`colunaAusente`), em
  vez de derrubar o extrato inteiro entre o deploy e a migração.
- **Contas a pagar são CAIXA DIÁRIO, nunca lançamento** (`lib/contas-a-pagar.ts`,
  `/api/caixa/contas`, migração `sql/contas-a-pagar-v1.sql`). O livro da firma
  é regime de caixa e a despesa vem do extrato: se a conta a pagar virasse
  lançamento, a MESMA despesa entraria duas vezes — emissão e pagamento — e o
  P&L sairia dobrado onde houvesse boleto. **Pagar é LIGAR a conta ao débito
  que já está no banco** (`firm_bills.paid_tx_id`), e o índice único garante
  que um débito feche UMA conta só; a rota traduz o 23505 em vez de devolver o
  erro cru. O candidato tem de bater ao **centavo** — fechar com o débito
  errado é pior que não fechar, porque a conta some do radar; a data é uma
  janela em volta do vencimento, porque boleto se paga adiantado e atrasado.
  `chaveDoFornecedor` só ORDENA sugestão e **não é** o motor de classificação
  (que vive em três arquivos e precisa continuar idêntico) — misturar faria a
  quarta cópia. Cancelar preserva com motivo; paga com atraso não volta a
  aparecer como vencida. Fornecedor é `payees`, não uma segunda lista. 38
  casos em `testes/contas-a-pagar.mts`.
- **Reclassificar o registro pela regra não pode falhar calado**
  (`PATCH /api/bookkeeping/rules`). Mudar uma regra marcando "aplicar aos já
  aprovados" pedia senha e motivo, respondia `ok` e **não mudava o
  relatório** — por quatro caminhos, todos mudos:
  **1.** `.limit(5000)` sem `order`: o PostgREST tem teto próprio (1000 por
  padrão), então num cliente com muitos lançamentos parte do registro nunca
  era visitada — e nem dá para saber QUAIS mil voltaram. Agora lê em páginas
  de 1000 com `order('id')`, até acabar.
  **2.** O erro do `select` era descartado: consulta que falha virava "nenhuma
  casou", com a tela dizendo que deu certo. Agora a leitura lança e a rota
  responde o motivo.
  **3.** `if (!uErr) registerChanged++` **descartava a recusa do banco**; na
  fila era pior, `applied++` era incondicional e contava como aplicada a
  linha que o banco recusou. Agora conta `casou`/`mudou`/`falhou` e devolve o
  texto da primeira recusa.
  **4.** `applyToRegister` sem cliente alvo era PULADO em silêncio — senha
  digitada, motivo escrito, resposta `ok`, nada feito. Agora recusa.
  E a tela escondia o pior caso: `r.registerChanged ? …` **omitia o trecho
  inteiro quando era zero**, então "reclassifiquei e nada mudou" era
  indistinguível de "não pedi reclassificação". **Zero é informação.**
  A condição de casamento virou UMA função (`casaARegra`): a fila e o
  registro comparavam por cópia lado a lado, e cópia diverge.
  **Regra GERAL editada pela tela de um cliente reclassifica só o registro
  DAQUELE cliente** — a regra passa a valer para todos, a reclassificação
  retroativa não. A resposta diz isso (`escopoDoRegistro`), senão a conclusão
  é "não funcionou".
- **Criar regra pela transação aplica à fila INTEIRA, em lotes, e o quadro
  não engole erro** (`lib/aplicar-na-fila.ts`, `/api/bookkeeping/rules`, quadro
  "Categorizar como…" do `BookkeepingTab`). "Clico na transação, crio a regra
  e não cria": com o histórico do Plaid a fila passou de mil, e o POST lia
  com `.limit(5000)` — o PostgREST devolve MIL, sem `order` — e gravava UMA
  linha por ida ao banco. Medido no build de produção contra o PostgREST
  simulado (25 ms por ida): 3.000 na fila, 600 casando → **6,3 s, 209 idas,
  200 de 600 reconhecidas**, resposta `applied: 200` sem aviso. Com mais
  casos a função estoura o tempo, a Vercel devolve uma PÁGINA de erro e o
  quadro, que fazia `.then(x => x.json())`, morria calado — nem mensagem nem
  quadro fechado, com a regra possivelmente já gravada (o clique seguinte
  dava "já existe uma regra com este texto"). Agora `aplicarNaFila` lê em
  páginas por `id` (leitura que falha LANÇA), grava em lotes de 100 ids
  (URL) **e só no que ainda está no estado lido** (`.in('status', …)` na
  gravação: a linha aprovada entre ler e gravar não volta à fila) e conta o
  que o banco GRAVOU (`count: 'exact'`); o mesmo caso: **0,8 s, 18 idas, 600
  de 600**. Criar, editar e reclassificar o registro passam pelo mesmo
  módulo e pela MESMA definição de casamento (`casaDaRegra` — o POST tinha
  cópia própria); `casaTexto` e `limparRuido` continuam na rota, porque o
  motor vive em três arquivos e precisa seguir idêntico. Regra gravada que
  não pôde ser aplicada responde `ok` com `aviso`, nunca erro (senão o
  clique seguinte diz "já existe"). `maxDuration = 60`. O quadro lê a
  resposta como texto antes de JSON (`pedirJson`), trava os dois botões
  enquanto grava (dois cliques criavam a regra e o segundo voltava "já
  existe"), confere a categorização do lançamento (o "Só este" dizia
  "✓ Categorizada" sem olhar) e deixou de somar "+1" ao que a regra já
  contara. O Payee dizia "Opcional" e a regra o exige. E a lista de regras
  do cliente (gerais + do cliente) passou a ser lida inteira, e a leitura que
  falha não zera a lista na tela — nos dois casos a regra nova parecia não
  existir. **Não verificado**: quantas regras há em produção; a leitura das
  regras pelo MOTOR (`lib/apply-rules.ts`, `categorize`) segue sem paginar, e
  acima de mil as excedentes não seriam aplicadas — conferir com
  `select count(*) from bookkeeping_rules` antes de mexer nos três arquivos.
  15 casos em `testes/aplicar-na-fila.mts` (banco falso com o teto de mil,
  falha injetada e aprovação no meio); nove conferências na auditoria,
  sabotadas de 13 jeitos; o quadro exercitado no navegador (504, botão
  travado, sucesso, a regra uma só, as 600 reconhecidas).
- **O contrato recorrente tem UM cadastro: `payment_plans` — e ele COBRA**
  (`lib/contrato-unico.ts`, `lib/emissao-contratos.ts`, `/api/billing/contratos`,
  `/api/cron/contratos`, migrações `sql/contrato-unico-v1.sql` e
  `-funcao-v1.sql`). Decisão do sócio: "juntar os planos com os contratos
  recorrentes e eliminar os planos". Eram dois cadastros do mesmo acordo: os
  **Planos** da ficha do cliente (`payment_plans`) cobravam — assinatura no
  Stripe, webhook, fatura do mês — mas eram um valor só e sempre mensais; os
  **Contratos recorrentes** do Financeiro (`recurring_plans`) tinham a regra
  certa — itens, desconto, prazo, intervalo, senha e trilha — e **nunca
  cobraram nada**: nenhuma rotina lia a tabela, e a aba marcava "⚠ a data
  passou e nada foi gerado" porque era verdade. Ficou o MOTOR dos planos (as
  assinaturas ativas vivem nele e continuam cobrando, decisão do sócio) com a
  REGRA dos contratos. A aba "📆 Planos" da ficha, `/api/plans` (e `checkout`,
  `pause`) e `/api/billing/recurring` saíram; a ficha mostra os contratos do
  cliente só para leitura (`components/ContratosDoCliente.tsx`) e aponta
  para o Financeiro. `recurring_plans` e `recurring_plan_items` ficam
  **congeladas** (a service role perdeu insert/update/delete): rastro, não
  cadastro.
  **Duas formas de cobrar, e a forma não muda** (decisão do sócio: mudar
  intervalo ou forma é encerrar e criar outro):
  `debito` — a assinatura do Stripe debita no intervalo do contrato
  (`recorrenciaDoStripe`: o trimestral era MENSAL no Stripe, cobrando o valor
  do trimestre todo mês) e ancorada na RÉGUA do contrato (`ancoraDoDebito`,
  com as 48 h do Stripe); a fatura nasce no webhook e sai com os ITENS do
  contrato **só quando a conta deles bate ao centavo com o debitado**
  (`linhasDaMensalidade`), senão numa linha só — a fatura nunca diz um valor
  que não foi o cobrado. `fatura` — a rotina diária (`/api/cron/contratos`,
  11:00 UTC, `CRON_SECRET`) emite a fatura do período no dia, com vencimento
  em N dias, avisa o cliente (portal e e-mail, resultado na trilha) e anda a
  régua **UM passo** — se ficou dias parada, põe a régua em dia um período por
  rodada, sem pular nenhum. Contrato por fatura **não** recebe "vamos
  debitar" do aviso de três dias, não gera link de débito (`criarSessaoDoPlano`
  recusa) e, ao ser enviado para assinar, **não** vira "aguardando o
  cadastro" — fica rascunho até alguém ATIVAR. E o texto do contrato do
  DocuSign diz isso: no contrato por fatura não há "autorização de débito".
  **Uma fatura por contrato e por período**: a rotina procura o par (plano,
  competência) ANTES de numerar, o índice único `invoices_plano_competencia_key`
  segura a corrida de duas rodadas (23505 = outra já emitiu), e a régua anda
  com a condição do valor lido (`next_charge_date = data`). Fatura cujos itens
  o banco recusou é desfeita e a régua fica — amanhã tenta de novo. O
  contrato que chegou ao fim se encerra NO DIA DO FIM, não na cobrança
  seguinte; período vencido antes do fim ainda se cobra. Defeito do contrato
  (valor gravado que não bate com as linhas, sem linha, ativo sem data) NÃO
  emite e vira alerta à equipe, um por contrato por dia. 38 casos em
  `testes/emissao-contratos.mts`, com banco falso — a rotina recebe o aviso
  por parâmetro para o teste não carregar e-mail.
  **O valor é o de CADA COBRANÇA** (`monthly_amount`, o nome ficou): num
  trimestral, o do trimestre. A receita recorrente MENSAL divide pelo
  intervalo (`valorMensalEquivalente`) no relatório e no painel.
  **Contrato trazido nasce RASCUNHO.** A migração copia cada contrato antigo
  que não terminou para `payment_plans`, com as linhas, em rascunho: eles
  nunca cobraram, e ativar sozinho cobraria em dobro quem a firma já vinha
  faturando à mão. Ativar é um a um, e a primeira cobrança é a primeira data
  da régua **a partir de hoje** (`cobrancaAPartirDe`) — nunca janeiro a
  setembro de uma vez. A lista final da migração marca o rascunho trazido
  para um cliente que já tem plano ativo de mesmo valor ("REVISAR: duplo").
  **Editar vale da PRÓXIMA cobrança, com senha, motivo e trilha** (decisão do
  sócio: valor, itens e desconto). A trilha (`plan_audit`) vem ANTES; no
  débito ativo o preço da assinatura muda no Stripe ANTES de gravar as linhas,
  sem proporcional, e volta se gravar falhar; com o link de cadastro na mão do
  cliente, o link deixa de valer (ele autorizaria o valor velho). Encerrar
  pede senha e motivo e, no débito, o Stripe TEM de cancelar — a rota antiga
  engolia a recusa e o cliente seguia sendo debitado de um contrato
  "encerrado". **Encerrar ≠ pausar**: pausar é reversível, um clique, na
  trilha; no débito usa `pause_collection: void`; retomar por fatura refaz a
  régua a partir de hoje (o período parado não se cobra).
  Continua valendo do módulo antigo: régua **ancorada no início** (trimestral
  de 10/jan cobra jan · abr · jul · out), dia do **escritório** e não do
  servidor, dia só até 28. **Não testado daqui**: as chamadas ao Stripe
  (preço, pausa, cancelamento) — o container não tem chave; a lógica em volta
  tem teste.
  **Semanal e quinzenal** (decisão do sócio, 12/2026; `INTERVALOS` e a
  régua em dias em `lib/contrato-recorrente.ts`; migração
  `sql/contrato-semanal-v1.sql`, que só troca o CHECK de `billing_interval` —
  antes dela o banco recusa o semanal com 23514 e a rota aponta o arquivo).
  Quinzenal é a cada DUAS SEMANAS, o mesmo dia da semana (como o `biweekly`
  do parcelamento), não "dia 1 e dia 15". A régua anda em DIAS a partir do
  início, e o dia da semana do início é o da cobrança; `due_day` não se usa
  ali. **O período da fatura é a DATA, não o mês** (`competenciaDoPeriodo`,
  a MESMA na rotina e no webhook): com o dia 1 do mês como chave, a 2ª sexta
  bateria na 1ª — a rotina contaria "já emitida" e pularia a semana calada
  (13 de 17 semanas, na simulação), e no débito o pagamento da 2ª semana
  acharia a fatura da 1ª e passaria por já recebido. O índice
  `invoices_plano_competencia_key` não muda: já é por data. No Stripe,
  `week` × 1 ou × 2, com a âncora na régua e as 48 h de sempre. A receita
  mensal é × 52 ÷ 12 e × 26 ÷ 12 (um mês não tem quatro semanas exatas).
  "Quando cobra" é UMA função, `quandoCobra` ("toda sexta-feira", "sexta-feira,
  a cada 2 semanas", "dia 5"), na lista, na ficha, no relatório e no portal —
  `due_day` cru numa tela diria "dia 5" de um contrato que cobra toda sexta;
  o contrato do DocuSign diz a régua com a data que a fixa (`reguaPorExtenso`),
  e as mensagens da tela dizem a data com o dia da semana
  (`dataComDiaDaSemana`). **Bookkeeping segue só mensal** (a franquia de
  transações é por mês). O aviso de débito sai a cada cobrança, 3 dias antes —
  no semanal, toda semana. 72 casos em `testes/contrato-semanal.mts` (a
  simulação de quatro meses da rotina, a competência do webhook em 110
  períodos, a régua em 600) e 8 em `emissao-contratos`; uma conferência na
  auditoria com seis elos, sabotada de 20 jeitos; 43 conferências no build de
  produção (formulário, lista, criação, as três recusas, relatório e detalhe,
  prévia do DocuSign, portal). A migração foi testada no PG 16 numa
  transação, duas vezes, com contrato de intervalo inventado e com o CHECK
  sabotado. **Não testado daqui**: a assinatura semanal no Stripe de verdade.
- **O contrato recorrente é o MOLDE DE UMA FATURA: itens, desconto, prazo**
  (`lib/contrato-recorrente.ts`, `components/ContratoItens.tsx`; as linhas
  moram em `payment_plan_items` e se trocam por `salvar_itens_do_plano`,
  `sql/contrato-unico-funcao-v1.sql` — a irmã antiga, `salvar_itens_do_contrato`,
  ficou com a tabela congelada). Era uma
  descrição e um valor — não dava para escrever o acordo real
  ("Bookkeeping 350 + Payroll 120, menos 50, vence 15 dias depois").
  **`amount` e `description` passaram a ser DERIVADOS** das linhas, e a
  lista `CAMPOS_EDITAVEIS` **não** os aceita: dois caminhos para o mesmo
  número deixariam o cabeçalho discordar das linhas no primeiro item
  acrescentado — o defeito que a impressão de fatura já teve aqui.
  **Desconto em DÓLAR**, nunca porcentagem: a entrada do parcelamento já
  custou caro pedindo 25 para dizer $250, e desconto quebrado é pior ($37
  em $470 é 7,87%). Desconto ≥ soma é **recusa** — negativo seria a firma
  pagando o cliente todo mês.
  **Prazo em DIAS, não em dia do mês.** "Emite no 1 e vence no 10" desmonta
  quando a emissão é no 25: o vencimento cairia ANTES da emissão. "Vence em
  N dias" atravessa a virada do mês sozinho e é como o mundo contábil já
  escreve (Net 15, Net 30). `vencimentoDaCobranca` soma ao MEIO-DIA UTC —
  somar dias em cima da meia-noite escorrega um dia nas viradas de horário
  de verão.
  **Trocar as linhas é UMA operação, no banco** (`salvar_itens_do_plano`):
  apagar e inserir em duas idas deixaria o contrato SEM NENHUMA LINHA se a
  segunda falhasse — o acordo apagado por uma falha de rede. **E o total é
  recalculado lá dentro**: a tela manda as linhas, número vindo do navegador
  não define quanto o cliente paga (mesma regra de `conciliar_deposito`).
  Testado no PG 16: a recusa por desconto volta atrás e as linhas antigas
  ficam. A migração **copia** cada contrato antigo para uma linha — sem
  isso, o modelo novo apagaria o acordo antigo em silêncio —, e a
  conferência **falha** se sobrar contrato sem linha.
  A prévia da tela chama `montarContrato`, a MESMA função da rota. 85 casos
  em `testes/contrato-recorrente.mts`.
- **Mexer em contrato é por NÍVEL (sócio ou gerente), não por chave de
  `perms`** — decisão do sócio. `receber` também se concede a uma pessoa
  (`staff_grants`), e com a concessão um assistente passava a definir quanto
  a carteira paga todo mês. Nível é a base; aqui a base é o PISO.
  A conferência disso **não** é o par de textos "a tela pede X, a rota exige
  X", porque a regra é uma expressão: é mais forte — **a tela não decide**.
  O GET manda `podeContrato` calculado pela MESMA função que trava o POST e
  o PATCH, e a auditoria exige os quatro elos (a função por nível, as duas
  guardas de escrita, o GET mandando pronto, a tela obedecendo). Sabotada
  nos quatro. A primeira versão era larga demais e acusou a aba de
  Autorização, que lê o nível por motivo próprio: ela olha a ATRIBUIÇÃO de
  `podeContrato`, não qualquer menção a nível na tela — invariante que
  reprova código certo ensina a cadastrar exceção.
- **O contrato recorrente se aceita por CLIQUE, e o aceite é prova**
  (decisão do sócio, 12/2026: "mudar a aceitação do contrato sem precisar do
  DocuSign"; `lib/aceite-por-clique.ts` e `lib/texto-de-aceite.ts`, puros;
  `lib/aceite-servidor.ts`, `lib/contrato-ativacao.ts`; rotas
  `/api/portal/aceite`, `PATCH /api/billing/contratos` `enviar_aceite` e
  `aceite_balcao`; telas `components/AceiteDoPortal.tsx` e
  `components/AceiteNoBalcao.tsx`; migração `sql/aceite-por-clique-v1.sql`;
  o link do e-mail, sem login, na entrada seguinte).
  O DocuSign fica para o 8879 e o parcelamento — o POST de
  `/api/signatures/contract` recusa o recorrente quando a tabela existe.
  O cliente lê o contrato (o MESMO html, `modo: 'clique'`, sem `/sig1/`, com
  a cláusula do E-SIGN e da M.G.L. c. 110G), marca e clica: no débito vai ao
  Stripe; no contrato por fatura o aceite ATIVA (`ativarContratoPorFatura`,
  a mesma da equipe, que emite na hora a cobrança de hoje com
  `origem: 'ativacao'` na trilha). No balcão, a equipe mostra a tela, o
  cliente marca e digita o nome, e sai o QR. **A equipe também ativa e manda
  o link sem aceite** (decisão do sócio): a lista mostra a situação do aceite
  e o link avisa; o PORTAL é que exige o aceite antes do cadastro do débito.
  **A prova** (`client_acceptances`, append-only no banco: a service role
  perdeu update/delete): texto exato, sha256, versão, quem (`user_id` no
  portal; `staff_id` + `nome_digitado` no balcão; `link_id` + `email_destino`
  pelo link — `linhaDoAceite` recusa a combinação que o banco recusaria),
  quando, IP, navegador e os TERMOS
  (`termosDoContrato`, centavos, chaves comparadas em ordem canônica — o
  jsonb não guarda a ordem). **Três regras**: o sha do que a tela mostrou tem
  de ser o do texto de agora (contrato editado entre abrir e aceitar → 409,
  "leia de novo"); o aceite vale só para AQUELE contrato e só o ÚLTIMO conta
  (`aceiteValido(aceites, planId, termos)` — valor A → B → A pede aceite de
  novo); e a assinatura antiga do DocuSign só vale se não houve `edited`
  DEPOIS dela (`assinaturasQueValem`). No contrato que já cobra, a edição
  continua valendo da próxima cobrança (decisão do sócio) — a lista só
  informa "aceite anterior à última edição". **Antes da migração** tudo
  segue pelo DocuSign: `FaltaMigracaoDoAceite` derruba só o aceite, a lista
  diz por quê (`aceiteIndisponivel`) e nunca mostra "sem aceite" falso.
  **O "mais recente" é pelo INSTANTE, nunca pelo texto** (`instante` e
  `maisNovoPrimeiro` de `lib/dia-da-firma.ts`; `autorizacaoVigente` no
  webhook): o Postgres grava `10:00:00+00:00` quando o microssegundo é zero, e
  `localeCompare` punha esse segundo inteiro DEPOIS de `10:00:00.5+00:00` —
  valeria o aceite errado, a revogação não contaria, ficaria ativo o cartão
  antigo. 147 casos em `testes/aceite-por-clique.mts`.
- **O aceite chega pelo E-MAIL: um link PESSOAL, sem login** (o sócio pediu
  "pelo e-mail" e a primeira entrega saiu só pelo portal: o botão mandava um
  aviso que apontava para `/portal/payments`, que exige login, e RECUSAVA quem
  não tinha login — a carteira importada inteira, que nunca recebeu convite.
  O "link sem login" foi anotado aqui como "decisão do sócio"; não era, era
  escolha de quem implementou, e a anotação induziu a erro.
  `lib/aceite-por-link.ts`, puro; `lib/aceite-link-servidor.ts`; rota
  pública `/api/aceite/link`; páginas `/aceite` e `/aceite/concluido`;
  migração `sql/aceite-por-link-v1.sql`, que roda DEPOIS de
  `aceite-por-clique-v1`). **Sem sessão, quem identifica é o link** — a
  prova de acesso à caixa de e-mail, como no DocuSign —, e cada elo existe
  por isso: **(1)** o token são 32 bytes aleatórios (base64url) e vai no
  FRAGMENTO (`/aceite#token`), que o navegador não manda ao servidor (log da
  Vercel, Referer, histórico); a página o lê do `hash` e o manda no CORPO do
  POST — a rota só tem POST. **(2)** O banco guarda só a impressão digital
  (`token_sha256`, CHECK de 64 hex, índice único): o token existe no e-mail
  e em mais lugar nenhum. **(3)** `linkDoAceite` é a conferência de QUEM
  CHAMA, nesta ordem: forma antes do banco, busca pela impressão digital,
  contrato do MESMO cliente do link e `situacaoDoLink` — encerrado, vencido
  (pelo INSTANTE, 30 dias, `VALIDADE_DO_LINK_DIAS`) ou o e-mail do cadastro
  MUDOU (o link foi ao endereço de antes; maiúscula e espaço não contam). A
  auditoria aceita `linkDoAceite(` como conferência de identidade, e só na
  rota dele. **(4)** Um link ABERTO por contrato (índice único parcial
  `where encerrado_em is null`): reenviar encerra o anterior ("substituido
  por um link novo") e dois envios ao mesmo tempo dão 23505, traduzido; a
  service role só escreve o encerramento (nem o prazo nem a impressão digital
  se reescrevem). **(5)** Por onde vai é `canalDoPedido`: com a migração e um
  e-mail que sirva, o link; sem isso, o portal para quem tem login (com o
  aviso do porquê); sem os dois, recusa (cadastrar o e-mail ou o balcão) —
  e a recusa vem ANTES de qualquer trilha. **(6)** O aceite é o mesmo do
  portal (`decidirAceite`, origem `email`), e a prova leva `link_id`,
  `email_destino`, IP e navegador, sem `user_id` nem `staff_id`;
  `contract_accepted` vai com `performed_by` nulo. **(7)** O Stripe devolve a
  `/aceite/concluido`, pública e sem o token (o endereço de volta fica
  gravado lá); "Cadastrar o pagamento" (`continuar`) reabre o cadastro de
  quem aceitou e fechou o Stripe. **(8)** Ativo não quer dizer aceito: a
  equipe também ativa sem aceite, e a página não diz "aceito" de contrato
  que ela ativou. Contrato encerrado não aceita nada pelo link (o link não se
  fecha; diz "não espera mais o aceite"). A lista do Financeiro diz "link até
  MM/DD/YYYY", "⚠ o link venceu: reenviar" e, sem e-mail nem login, "só no
  balcão". A página reage à troca do `#` (colar o link na mesma aba não
  recarrega). **Antes da migração** o código cai no portal
  (`linkIndisponivel` na lista, 409 na rota pública). De passagem, as listas
  PUBLIC e API_PUBLIC do middleware passaram a ser conferidas contra uma
  lista declarada na auditoria (`PUBLICAS_ESPERADAS`): rota pública nova
  muda as duas. 64 casos em `testes/aceite-por-link.mts`; 15 conferências na
  auditoria, sabotadas de 27 jeitos; a migração no PG 16 (aplicada sobre
  aceites antigos, segunda rodada idêntica, o arquivo numa consulta só, nome
  ocupado com outra forma, ordem errada, os privilégios e os dois índices
  únicos); 86 conferências no build de produção (rotas, telas no celular e o
  estado antes da migração). E o logo da página pública vai por `next/image`:
  o `public/logo.png` tem 897 KB, e o cliente abre a página pelo celular. **Não testado daqui**: o Resend e o Stripe de
  verdade (sem chave no container).
- **O cartão autorizado fica guardado e se cobra no Receber — só cartão, só
  o que a autorização promete** (decisão do sócio, 12/2026;
  `lib/cartao-salvo.ts`, puro; `lib/cartao-salvo-servidor.ts`; rotas
  `/api/billing/cobranca-salva`, `/api/billing/cartao-balcao`,
  `/api/portal/cartao`; quadro `components/CartaoSalvoNoReceber.tsx`; tabela
  `client_authorized_methods`, em que só as colunas da remoção se alteram —
  **não** `client_payment_methods`, que já existe em produção, nascida no
  painel, e não é lida pelo código: entrada "Tabela nova não reusa nome que
  já existe no banco", abaixo).
  O cliente autoriza no aceite do contrato (caixa a mais), no portal ou no
  balcão; a autorização (`textoDaAutorizacao`, versionada) entra em
  `client_acceptances` como `cobranca_avulsa`, e o cartão só é guardado pelo
  webhook com essa autorização (`meta.kind === 'cartao_avulso'` com
  `aceiteId`, ou `aceiteAvulsoId` no débito do contrato). Revogar também é
  linha (`revogacao_avulsa`). **Quem decide é `decidirCobrancaSalva`, na
  ORDEM das respostas úteis** — sem cartão, conta bancária
  (`pedir_aprovacao`: a cobrança avulsa em conta pede a aprovação do cliente
  a cada vez; a aprovação por clique no e-mail é a fase 2), cartão vencido,
  orçamento, não pagável, fatura do débito automático, parcelada, ACH a
  caminho, e-mail da fatura que não saiu (a autorização promete a fatura por
  e-mail ANTES da cobrança; sem registro é "não se sabe" e também não cobra)
  — e o valor pela MESMA `decidirValorDaCobranca` do "Cobrar no cartão". A
  tela e a rota chamam a mesma `cartaoNaFatura`. **A trilha
  (`saved_card_charge_requested`) vem ANTES do `paymentIntents.create`**
  (`off_session`, só `card`), com `idempotencyKey` derivada do que já entrou,
  do valor, do cartão e das falhas registradas (`chaveDaCobrancaSalva`): dois
  cliques ou duas pessoas não cobram duas vezes. **A baixa é do webhook**
  (`payment_intent.succeeded` com `metadata.invoice_id`), nunca da rota.
  Exige `receber` e `canAccessClient`. Remover a autorização NÃO desliga o
  método no Stripe (pode ser o do débito do contrato). 65 casos em
  `testes/cartao-salvo.mts`. **Não testado daqui**: o Stripe de verdade
  (cobrança fora de sessão, 3D Secure, `setup` do cartão) — o container não
  tem chave; o resto foi exercitado no build de produção contra o PostgREST
  simulado (52 conferências nas rotas, 25 nas telas, 11 antes da migração).
- **Cobrar pelo Stripe cobra o valor DIGITADO, pela mesma regra na tela e
  na rota** (`decidirValorDaCobranca` em `lib/cobranca-balcao.ts`,
  `/api/billing/stripe-checkout`, modal de Receber). O botão "Cobrar no
  cartão" MOSTRAVA o valor digitado e a chamada não o mandava: a rota cobrava
  o saldo inteiro, sempre — o cliente que ia pagar uma parte no cartão via o
  total na página do Stripe. Mesma classe do botão × trava: cada arquivo
  sozinho parecia certo. Agora: vazio é o saldo; o resto tem de ser centavos,
  acima do piso do Stripe (US$ 0,50) e dentro do saldo, e a recusa diz o
  saldo. **Parcial só em cartão e ACH**: Klarna financia a fatura inteira e a
  marca como financiada, então é sempre o saldo; **fatura parcelada** cobrada
  em parte deixaria o débito automático correndo em dobro, então nela só a
  quitação (com a confirmação que já existia) ou a parcela por fora. Com
  `forma = 'todas'` e valor parcial, o Klarna sai da lista de formas. O
  webhook já gravava o recebimento pelo `amount_total` da sessão, então o
  parcial entra certo e o gatilho marca `partial`. QR do balcão e portal
  seguem pelo saldo inteiro, por desenho. A auditoria exige os elos: a tela
  manda `valor`, tela e rota chamam a regra, e `unit_amount` nasce do valor
  decidido, nunca de `saldo`. 50 casos em `testes/cobranca-balcao.mts`.
- **Cobrar no balcão é um QR, não um leitor** (`lib/cobranca-balcao.ts`,
  `/api/billing/cobranca-balcao`, quadro em `app/dashboard/billing`). O leitor
  comprado foi o **Stripe Reader M2**, que é **Bluetooth**: só funciona com um
  app móvel feito sobre o SDK do Terminal, e o app do Dashboard do Stripe
  **não** o aciona (conferido no suporte do Stripe). Sistema web não fala
  Bluetooth — então, sem leitor de internet, o balcão mostra um QR, o cliente
  aponta o próprio telefone e paga.
  **Não há integração nova com o Stripe:** é o MESMO Checkout do portal, com o
  MESMO `metadata.invoice_id`, passando pelo mesmo `sessaoComFormasDisponiveis`.
  O webhook que já existe (`payment_intent.succeeded` / `checkout.session.completed`,
  com a idempotência das duas chaves) dá a baixa; o recebimento entra na conta
  de passagem do caixa da firma e concilia no repasse. **A tela nunca registra
  pagamento** — ela só PERGUNTA de 3 em 3 segundos se já caiu, senão haveria
  dois caminhos para o mesmo dinheiro.
  A chave é `enviar`, a mesma de Enviar/Reenviar/Cobrar: pôr a cobrança diante
  do cliente é enviar, não receber. Duas regras puras, com teste (20 casos):
  o valor é o **SALDO**, nunca o total (cobrar o total de fatura com entrada
  paga cobra a entrada duas vezes), e **rascunho não é cobrável** — nunca
  chegou ao cliente, e receber por ele deixaria a fatura rascunho depois de
  paga. `PAGAVEL` é lista FECHADA: status novo nasce não cobrável.
  **Para leitor de verdade, o caminho é um de INTERNET** (WisePOS E $249,
  S700 $299), com a integração *server-driven* — sem SDK no navegador, e
  testável com leitor simulado (`simulated-wpe`). App móvel com o M2 é a opção
  cara: conta de desenvolvedor, loja, pareamento, e **não dá para conferir
  deste container**.
- **Conferir QUEM chama não é conferir QUAL cliente.** `isStaff` diz que a
  pessoa é da firma; o escopo por TIPO é `canAccessClient`. Nove rotas
  ficavam só no `isStaff` e recebiam um `clientId` de fora — entre elas
  `/api/clients/profile` (a porta do cadastro) e `/api/clients/access` (o
  acesso ao portal): bastava passar o id de uma empresa. Também
  `bookkeeping/rules` (que diz o plano de contas e os fornecedores da
  empresa), `billing/invoices`, `billing/recurring` (hoje `billing/contratos`), `firm/messages`,
  `send-invite` e `fase1/apply-template`. Resumo que AGREGA a carteira não
  pergunta por um cliente: `bookkeeping/overview` e `bookkeeping/alerts` usam
  `empresasVedadas` (`lib/api-auth.ts`), senão o nome e o volume das empresas
  apareciam no painel de quem não pode abri-las — o mesmo vazamento já
  corrigido em `/api/clients?resumo=1`. A auditoria recusa rota de equipe com
  `clientId` sem um dos dois, e procura a CHAMADA, não o import.
- **Tabela nova nasce FECHADA para o navegador.** No Supabase, tabela criada
  no schema `public` já vem com privilégio para `anon` e `authenticated` — a
  RLS é que segura. Toda migração que cria tabela faz
  `alter table … enable row level security` e
  `revoke all … from anon, authenticated`, **sem policy**: quem trabalha nelas
  é o servidor, com a service role key, que passa por cima da RLS. A view
  também leva `revoke` próprio — view roda com o dono, não com quem chama,
  então RLS na tabela não protege quem lê pela view. Das 18 tabelas, 16 já
  nasciam assim; as duas que faltavam eram `staff_grants` e `approval_codes`,
  e em `staff_grants` isso não era vazamento e sim **escalada**: a tabela é
  append-only e o estado é a última linha, então uma linha inserida de fora
  (`concedido = true`, chave `receber`) valia em `permissoesDe` sem sócio, sem
  senha e sem motivo. Migração: `sql/rls-tabelas-expostas-v1.sql`, que fecha
  também `staff_roles` (que não está em nenhum `.sql` — nasceu no painel) e a
  view `wa_relatorio_atendimento`, que não tinha `revoke`: as tabelas de
  baixo estavam fechadas, a view não, e ela entregava o histórico de
  atendimento (telefone, canal, contagens) a quem tivesse a anon key. A
  auditoria falha se alguma tabela **ou view** criada em `.sql` ficar aberta.
  A migração termina listando o que ainda responde ao navegador — as tabelas
  de faturamento nasceram no painel e não dá para conferi-las pelo
  repositório.
  **E o navegador não lê tabela direto — conferido arquivo a arquivo.** A
  `sql/rls-tabelas-expostas-v3.sql` (as 40 tabelas nascidas no painel) dizia
  ter conferido "zero `.from()` em client component", e havia dois: a página
  pública **`/agendar`** lia `meeting_types` com a anon key e a agenda da
  equipe lia e gravava `staff_availability` com a sessão. Fechar as tabelas
  tiraria as duas do ar — o cliente não conseguiria agendar. Foram para
  `/api/agenda/tipos` (pública, em `API_PUBLIC`) e `/api/agenda/disponibilidade`
  (só a equipe, só as próprias linhas); a leitura que falhava virava "nenhum
  horário" e salvar dali apagava os horários, e salvar era apagar e inserir em
  duas idas — agora a inserção que falha devolve as linhas que estavam lá. A
  auditoria recusa `.from('tabela')` em arquivo `"use client"` ou que crie
  cliente de navegador (`Array.from`, `storage.from` e `Buffer.from` ficam
  fora), e **âncora perdida é FALHA**. **A v3 roda DEPOIS do deploy deste
  código**, nunca antes.
- **Tabela nova não reusa nome que já existe no banco — `create table if not
  exists` ADOTA a velha, calado.** A primeira `sql/aceite-por-clique-v1.sql`
  criava `client_payment_methods`, e em produção já havia uma tabela com esse
  nome, nascida no PAINEL e com outra forma (está na lista da
  `sql/rls-tabelas-expostas-v3.sql`). `if not exists` não criou nada e não
  disse nada; o erro saiu duas linhas depois, no índice único — `column
  "stripe_payment_method" does not exist`, numa linha sem defeito. O SQL
  Editor roda o script numa transação só, então nada ficou aplicado
  (reproduzido no PG 16, com a mesma mensagem), e o código no ar cai na
  reserva de "falta a migração": ele só LÊ a tabela antiga, recebe o 42703 da
  coluna, que casa com `semTabelaDoAceite`, e segue pelo DocuSign — conferido
  com o build da `main` contra o PostgREST simulado nesse estado (11
  conferências, nenhuma gravação na antiga). A tabela do cartão passou a ser
  `client_authorized_methods`; a antiga não é lida nem alterada por nada —
  o que há nela é decisão do sócio. **Duas travas, e as duas precisam
  existir:** a migração **confere a forma** logo depois de cada `create table
  if not exists`, antes de qualquer índice (um `for … in select string_agg(…)
  … having count(*) > 0 loop raise exception …` que diz a tabela e as colunas
  que faltam — sem `select … into`, que o SQL Editor confunde com criar
  tabela), porque o repositório não conhece toda tabela do banco; e a
  **auditoria** recusa, em `sql/`, `create table` de tabela que já se sabe
  existir (a lista do painel e as dos scripts antigos da raiz) sem dizer o
  que espera dela — `add column if not exists` ou a conferência da forma com
  `raise` (é o que `conciliacao-bancaria-v1`, `equipe-unica-v1` e
  `juntar-contas-v1` já faziam ao adotar tabela do painel) — e recusa
  recriá-la sem `if not exists` ("already exists" em produção). Para o
  aceite, três conferências a mais: as duas tabelas são novas, a guarda tem a
  lista INTEIRA das colunas do `create` e vem antes dos índices, e o código lê
  exatamente as tabelas que a migração cria (só elas contam como "falta a
  migração"; ninguém lê `client_payment_methods`). Restrição e índice se
  conferem pela TABELA (`conrelid`, `tablename`), não só pelo nome: índice de
  mesmo nome noutra tabela faz `create index if not exists` pular calado. De
  passagem, a conferência de RLS lia COMENTÁRIO como código: o cabeçalho que
  explica `create table if not exists` virou a tabela "if", e um `enable row
  level security` citado em comentário passaria por RLS ligada. A
  conferência das tabelas que já existem foi sabotada de 6 jeitos — um deles,
  tirar os `add column` da `juntar-contas-v1`, passa de propósito: a
  conferência dela confere as dez colunas com `raise` —, as do aceite de 9 e
  a de RLS em comentário de 1. Testado no PG 16: o estado real (a antiga com
  outra forma e linhas dentro) aplica e fica idêntica, a segunda rodada não
  muda nada, os dois nomes ocupados recusam dizendo as colunas e nada fica,
  e o arquivo inteiro numa consulta só (como o SQL Editor manda) também.
- **Webhooks validam assinatura**: Stripe com `constructEvent`, Twilio com
  `X-Twilio-Signature` (WhatsApp em `app/api/whatsapp/webhook`, SMS em
  `app/api/sms/webhook`). Webhook nunca devolve erro à Twilio (reenvio duplica).
- **SMS só sai pela `lib/sms.ts`**, que confere consentimento, STOP e celular
  válido. Nenhum fluxo chama a Twilio direto. Consentimento só entra por
  `registrarConsentimento` (portal, ficha do cliente ou palavra-chave); o texto
  que o cliente lê é o de `lib/sms-consent-text.ts`, versionado. START por SMS
  só reativa quem já tinha opt-in.
- **O cliente age pelo portal, a equipe libera.** Rascunho nunca aparece ao
  cliente; fatura enviada, plano em `awaiting_*` e contrato enviado aparecem em
  Pagamentos. Sessão do Stripe de plano só nasce em `lib/plan-checkout.ts`, na
  hora do clique (o link expira em 24h). Contrato assinado no portal libera o
  débito (`contract_signed_by_client` em `plan_audit`, conferido pela API do
  DocuSign). O webhook do Stripe lê a forma real no PaymentIntent e trata o
  ACH assíncrono. Contrato do fluxo antigo (convite por e-mail, sem
  `clientUserId`) também assina no portal: a rota promove o destinatário a
  embutido no clique — o que invalida o link do e-mail dele, então só se faz
  a pedido do cliente e nunca depois de assinado.
- **Plano mensal ≠ parcelamento. Primeiro emite, depois cobra.** A fatura
  do mês nasce em aberto no `invoice.finalized` do Stripe e guarda
  `stripe_invoice`; o `invoice.paid` só dá baixa.
- **O payload do webhook do Stripe é pobre — confira antes de ler um campo.**
  (E vale para o que se MANDA: parâmetro que a versão da API removeu passa
  no typecheck e só falha em produção — ver o agendamento das parcelas, logo
  abaixo.)
  O endpoint está em `2026-06-24.dahlia`: a invoice do evento NÃO traz
  `subscription`, `payment_intent`, `charge`, `paid_out_of_band` nem
  `payments` (expansível). O SDK 17.7.0 ainda declara esses campos nos tipos,
  então `typecheck` passa e o campo vem vazio em produção — foi assim que as
  mensalidades sumiram. `lib/stripe-invoice.ts` lê só o que o payload garante;
  método de pagamento e motivo de recusa exigem buscar a invoice com `expand`.
  Competência sai de `lines[0].period.start` (o serviço), nunca de
  `invoice.period_start`. Débito que falha deixa a fatura em aberto com o
  motivo; `billing/recharge` cobra de novo; baixa manual marca a invoice do
  Stripe como paga fora dele (sai da linha de cobrança). **E a mensagem da
  falha só promete o que o Stripe marcou** (`lib/aviso-de-falha.ts`, 32 casos
  em `testes/aviso-de-falha.mts`): a equipe lia "O Stripe fará novas
  tentativas automáticas" e o cliente "Uma nova tentativa será feita
  automaticamente", sem ninguém saber — e no débito em conta (ACH) o Stripe
  NÃO tenta de novo por padrão (só com a opção ligada no painel, no máximo
  2 vezes em 40 dias e só por falta de fundos). O cliente esperava um débito
  que não vinha e a parcela ficava parada. Quem diz é `next_payment_attempt`
  da invoice do evento: com data, o texto diz a data (dia do ESCRITÓRIO,
  MM/DD/YYYY); NULO é "não haverá nova tentativa" e aponta os caminhos;
  campo ausente não afirma nada para nenhum lado. A data vai também para
  `invoice_audit.charge_failed`. A auditoria recusa a promessa fixa de
  volta. Parcelamento é
  sempre de uma fatura; além da quitação antecipada e da parcela que falhou
  recebida por fora (`billing/payments`), **agora se cancela em andamento**
  (`PATCH /api/billing/installment-plan`, motivo `plano_cancelado`): para o
  débito, anula as invoices de parcela abertas e DEIXA A FATURA EM ABERTO com
  o saldo. O que já foi pago fica pago — cancelar nunca desfaz recebimento,
  isso é estorno. Pede `cancelar` + senha + motivo, e o cliente é avisado:
  ele tinha um acordo e um débito automático. **Proposta × cobrança são
  casos diferentes**: plano em `awaiting_*` sem parcela paga e sem assinatura
  no Stripe nunca saiu do lugar — nada a parar, nada cobrado. O aviso ao
  cliente é outro (o link deixou de valer), senão ele procura uma cobrança
  que nunca existiu. E a recusa do POST devolve `planoExistente`, para a tela
  abrir o cancelamento ali mesmo em vez de mandar procurar em outra aba.
- **Parcela recebida por fora: quem recebe ESCOLHE a parcela, ela não é
  debitada no mês dela, o excedente abate do FIM e cada débito sai com o que
  FALTA** (decisão do sócio, 11/2026; `lib/recebimento-parcelado.ts`, 87 casos
  em `testes/recebimento-parcelado.mts`; `/api/billing/payments`, webhook,
  modal de Receber). Substituiu a regra de 10/2026 — só a parcela exata da
  vez, e "o Stripe cobra UMA A MENOS" no fim —, que tinha um defeito que
  ninguém via: o débito do mês da parcela paga em Zelle acontecia MESMO
  ASSIM (ia para a parcela seguinte) e só a ÚLTIMA deixava de ser cobrada; o
  cliente pagava por fora e era debitado no cartão no mesmo mês. Agora:
  **(1)** a tela lista o cronograma e quem recebe clica na parcela;
  **(2)** pagou a MAIS ($500 numa de $350) → a parcela fica paga e os $150
  abatem da última para trás; **(3)** pagou a MENOS → abate da própria;
  **(4)** o `amount` de cada linha de `invoice_installments` é O QUE FALTA
  cobrar dela — a soma das abertas segue igual ao saldo da fatura;
  **(5)** o Stripe acompanha sozinho: a cobrança de cada período nasce em
  RASCUNHO e o `invoice.created` põe nela um item NEGATIVO até sobrar o que
  falta da parcela — zero, se está paga; $10, se faltam $10 (**o evento
  `invoice.created` precisa estar assinado no endpoint do Stripe**). O
  abatimento lê a cobrança de AGORA (`invoices.retrieve`), nunca a foto do
  evento: reenviado depois de outro recebimento, o evento traria o total
  velho e um segundo item sairia errado.
  A tela chama `alocarRecebimento`, a MESMA função da rota, e mostra antes o
  que vai acontecer. **O quadro abre também da aba Parcelamentos** ("Receber
  parcela" na linha): o MESMO quadro, aberto na fatura do parcelamento —
  antes o recebimento só existia na lista de faturas, que nasce no dia e do
  emissor, e quem cuidava do parcelamento não achava onde dar baixa na
  parcela. Quem pode vem pronto do servidor (`podeReceber`, pela
  `podeReceberNoParcelamento`: plano vivo pela MESMA lista de
  `parcelamentoVivo`, fatura emitida e com saldo; o cancelado não oferece) e
  a tela pede a chave `receber` da rota de pagamentos; depois de receber,
  estornar ou cobrar de novo, a lista se atualiza. Parcelamento esperando a
  ENTRADA avisa no quadro que o valor vai para as PARCELAS (a entrada por
  fora ainda não tem caminho). A auditoria confere os elos, sabotada nos
  cinco. Três recusas, todas por causa do Stripe e todas dizendo
  o valor que serve: parcela com cobrança JÁ EMITIDA (débito em andamento ou
  falhado) só sai inteira — o valor de invoice finalizada não muda —; a
  PRIMEIRA cobrança de um agendamento não tem rascunho (o Stripe a finaliza
  na hora), então também só sai inteira — **e isso só vale com agendamento
  no Stripe**: plano esperando a entrada ou o cartão monta as fases do
  cronograma já abatido, e recusar ali era recusa falsa —; e nenhuma
  parcela pode ficar com menos de US$ 0,50 a cobrar. Parcela emitida
  quitada sai da linha como paga fora do Stripe (`tirarDaLinha`, que
  pergunta ao Stripe antes de alarmar: a já paga ou anulada não é falha).
  **Rede de segurança no Stripe** (evento desligado, primeira cobrança): no
  `invoice.finalized`, parcela PAGA → a cobrança é anulada antes do débito;
  parcela abatida → alerta `abatimento_nao_aplicado`, e no `invoice.paid` o
  débito MAIOR abate o excedente do fim (`debitoNaParcela`; parcela com
  cobrança emitida fica de fora — quitá-la ali pediria outro efeito no
  Stripe) e o que não couber é `cobranca_a_mais`, para reembolso. Débito
  MENOR que o que falta (estorno depois do abatimento, ou crédito do cliente
  no Stripe) **não quita a parcela**: ela fica em aberto com o resto e a
  equipe é avisada (`parcela_incompleta`) — marcar paga sumiria com o resto.
  **A cobrança de $0 também se AMARRA** (período de parcela paga antes do
  agendamento, que o webhook agenda como fase de zero): antes ela saía pelo
  "ignora $0" sem amarrar, e a do período seguinte pegava a parcela dela —
  o cronograma escorregava, o cliente era cobrado uma a menos e a última
  ficava aberta. Amarra-se nos três eventos (`created`, `finalized`, `paid`).
  **Entrega repetida de um débito já aplicado** (a função caiu entre gravar a
  parcela e lançar o recebimento) é reconhecida pela parcela amarrada a ESTA
  invoice com ESTE pagamento (`stripe_intent`): lança e para, sem refazer a
  conta — senão a quitada viraria cobrança a mais e a equipe reembolsaria
  parcela legítima.
  **O estorno desfaz pela DIFERENÇA** (`estornoNaParcela`), nunca voltando
  ao valor antigo: a trilha `installment_allocation` (gravada ANTES, com o id
  do recebimento) diz o que cada parcela recebeu; em aberto, soma de volta;
  paga (pelo Stripe ou por outro recebimento depois), reabre com o que este
  cobria. A soma do em aberto sobe exatamente o estornado — varredura em
  teste. O Stripe só DIMINUI cobrança: parcela cuja cobrança do período já
  existe, a que ficou fora do agendamento e qualquer uma de plano encerrado
  não voltam a ser debitadas, e a mensagem diz quanto receber por fora,
  parcela a parcela. `paid_installments` é recontado, nunca `+1`.
  Entrada paga por fora: sem caminho ainda.
  **Não testado daqui**: as chamadas ao Stripe (item negativo no rascunho,
  `retrieve`, anulação) — o container não tem chave. Os parâmetros conferem
  com os tipos do `stripe-node` 23 (`amount` negativo em `invoiceItems.create`
  "reduz o `amount_due`"). O resto foi exercitado pela rota de verdade contra
  um PostgREST simulado, inclusive o estorno depois de o Stripe debitar a
  parcela abatida.
  **Anular é a única saída destrutiva, e só a amarração idempotente a
  autoriza** (`amarrarCobrancaAParcela`, `lib/parcela-stripe.ts`). O Stripe
  entrega cada evento pelo menos uma vez, e o `invoice.paid` pode chegar
  antes do `invoice.finalized` (ele amarra a parcela ao pagar). A primeira
  versão não conferia "já há parcela com ESTA invoice": a segunda entrega
  amarrava a parcela seguinte e, na ÚLTIMA, não achava nenhuma em aberto e
  ANULAVA a cobrança legítima — e a leitura que falhava também virava "sem
  parcela". Agora: parcela já amarrada responde `ja_amarrada`; a gravação só
  pega parcela livre (`stripe_invoice is null`) e, se outra cobrança levou
  a parcela no meio, tenta a próxima; antes de dizer `sem_parcela` confere
  de novo (outra entrega pode ter amarrado entre as duas leituras); e
  leitura que falha LANÇA — 500, o Stripe reenvia. `parcelaDaInvoice` também
  lança: no `invoice.paid`, o null de uma leitura que falhou deixava o
  pagamento sem lançamento e mandava a equipe REEMBOLSAR uma parcela
  legítima (`cobranca_a_mais`). 48 casos em `testes/parcela-stripe.mts`, com
  banco falso que injeta falha e corrida; a auditoria exige que toda
  anulação esteja debaixo de `sem_parcela` ou da parcela PAGA do período.
- **As parcelas são agendadas por `duration`, NUNCA por `iterations` — e
  até 10/2026 nenhuma foi cobrada** (`lib/agendamento-parcelas.ts`, 44 casos
  em `testes/agendamento-parcelas.mts`). O webhook criava o
  `SubscriptionSchedule` logo depois da entrada paga, com
  `phases[].iterations`; a API **removeu** esse parâmetro na versão
  `2025-09-30.clover`, e o sistema fala na `2026-06-24.dahlia` desde
  07/07/2026 — o mesmo dia em que o parcelamento nasceu. O Stripe recusava, a
  rota respondia 500 com um `console.error`, e mais nada: o plano ficava
  "aguardando a entrada", a **entrada paga não entrava na fatura** (o
  lançamento vinha DEPOIS do agendamento), o portal seguia oferecendo "pagar
  a entrada" (o cliente podia pagar de novo) e o alerta de plano parado dizia
  à equipe que "nada foi cobrado". **O typecheck passava**: o SDK instalado
  (17.7.0) ainda declara `iterations` e não conhece `duration` — a mesma
  armadilha do payload pobre, agora no PARÂMETRO de pedido: quem manda é a
  versão da API, não os tipos. Conferido no changelog do `stripe-node`
  ("Remove support for `iterations` on SubscriptionScheduleCreateParams.phases[]").
  Regras daqui: a fase dura `duration` (intervalo × parcelas da fase); antes
  de criar, procura-se o agendamento VIVO do plano (`metadata.planId`) e ele é
  reaproveitado — reenvio do evento ou a equipe agendando não podem cobrar
  cada parcela duas vezes; **a entrada vai para o livro ANTES do agendamento**
  (o dinheiro já entrou), com a hora da cobrança e não a de hoje
  (`lancarRecebimentoStripe` de `lib/recebimento-stripe.ts`, a mesma regra de
  chaves do webhook); se ela não entra, NÃO se agenda (a fatura pode ter sido
  quitada por fora); falha de agendamento vira trilha e alerta à equipe (um
  por plano por dia) e o erro volta ao Stripe para o reenvio; e uma
  **segunda entrada paga** para o mesmo plano não entra na fatura — vira
  alerta de estorno. Entrada paga fecha a porta do portal (`entry_paid_at`:
  `criarSessaoDoPlano`, o portal e a rota recusam um link novo) e deixa de
  contar como "nunca começou" — cancelar um plano assim como "proposta"
  diria ao cliente que nada foi cobrado; o cancelamento confere no Stripe e
  lança a entrada antes. **Recuperação dos que travaram**:
  `PATCH /api/billing/installment-plan` `action: 'agendar'` (botão
  "Conferir pagamento e agendar" em Financeiro → Parcelamentos; chave
  `receber` + senha + motivo). Quem diz o que o cliente fez é o STRIPE
  (todas as sessões do plano — a paga pode não ser a última gerada), não o
  banco; a entrada entra com a data em que entrou; as parcelas em aberto têm
  de somar o saldo da fatura, senão recusa (recebimento por fora no
  meio-tempo faria o Stripe cobrar de novo); a data da 1ª parcela que já
  passou é escolhida pela equipe e o cronograma (`invoice_installments`)
  anda junto, para aviso de cobrança, portal e aging lerem as datas que o
  Stripe vai seguir. Trilha `scheduled_by_staff` antes de tudo.
  **Duas guardas que só passaram a importar quando o agendamento voltou a
  funcionar** (`decidirEntradaDoWebhook`, pura, com a tabela inteira e uma
  varredura em teste): **(1) só o plano que ESPERA o cliente se põe a
  cobrar** (`ESPERANDO_O_CLIENTE`: rascunho e os dois `awaiting_*`). A guarda
  era "já está ativo" — e o evento antigo reenviado (o Stripe reenvia por
  dias; o painel deixa reenviar à mão) REATIVAVA o plano cancelado e agendava
  as parcelas de um acordo desfeito; o mandato (sem entrada) tinha a mesma
  guarda. Dinheiro de entrada num plano encerrado vira alerta, nunca
  lançamento. **(2) Entrada DEVOLVIDA ou contestada não é entrada.** O
  `payment_status` da sessão continua `paid` depois do reembolso; quem diz é
  a cobrança (`amount_refunded`, `disputed`, lidos em `pagamentoDaSessao`, e a
  cobrança não expandida é BUSCADA, não presumida limpa). Devolução parcial
  também tira: lançar o valor cheio seria receita que não existe. Webhook,
  "Conferir pagamento e agendar" e o cancelamento usam `entradaIntegra`; no
  cancelamento, a que voltou não se lança, mas também não deixa o plano com
  cara de proposta (o cliente pagou e viu voltar — "nada foi cobrado" seria
  falso). O alerta diz o que fazer em cada caso: "agendar" não serve à
  entrada devolvida (ele recusa), e a entrada em dobro é estorno.
  **Não testado daqui**: a chamada real ao Stripe (o container não tem chave);
  os parâmetros conferem com os tipos do `stripe-node` 23 (API `2026-09-30`).
- **Qual parcela o Stripe está cobrando vem da invoice, nunca de contador —
  e cada cobrança é a do SEU período.** `lib/parcela-stripe.ts`: a parcela é
  a amarrada a `stripe_invoice` (gravada no `invoice.created` ou no
  `finalized`) e, na falta, a de menor número ainda sem cobrança, EM ABERTO
  OU PAGA por fora (`STATUS_AMARRAVEIS`) — pular a paga era o que levava o
  débito do mês dela para a seguinte. A paga ANTES de um agendamento manual
  ("Conferir pagamento e agendar", que monta as fases só com as abertas)
  leva a marca `paga-antes-do-agendamento` e fica fora da amarração; a marca
  não é cobrança (`cobrancaNoStripe`). `paid_installments` é **recontado**
  do cronograma, não incrementado. `paid_installments + 1` errava sempre que
  o Stripe entregava evento fora de ordem, uma parcela falhava e a seguinte
  passava, ou houve baixa manual. O agendamento do webhook nasce do
  cronograma parcela por parcela (`fasesDosValores`: valores iguais em
  sequência viram uma fase; a paga vira período de zero).
- **Encerrar parcelamento é `lib/parcelamento.ts`, em todos os caminhos.**
  Quitação, fatura quitada pelo Stripe e cancelamento da fatura chamam a
  mesma rotina. Ela também FECHA as invoices de parcela já abertas no
  Stripe: cancelar a assinatura não fecha invoice finalizada, e a parcela
  em NSF voltava a cobrar depois da fatura quitada.
- **Encerrar agendamento no Stripe é SEM crédito proporcional**
  (`subscriptionSchedules.cancel(id, { invoice_now: false, prorate: false })`,
  em `lib/parcelamento.ts`, `/api/billing/payments` e `/api/billing/contratos`).
  O cancelamento de AGENDAMENTO tem `prorate` e `invoice_now` ligados por
  padrão — conferido nos tipos do `stripe-node` 23; o de ASSINATURA não. Com o
  padrão, quitar ou cancelar um parcelamento (ou encerrar um contrato por
  débito) no meio do período fazia o Stripe creditar a parte não usada do
  mês no SALDO do cliente lá, que abate sozinho a próxima cobrança dele — um
  desconto que o sistema não vê, e a fatura seguinte ficava "parcial" sem
  ninguém saber por quê. A parcela cobrada é dívida da fatura, não aluguel
  por dia; devolver parte do mês, se for o caso, é ato da equipe, com rastro.
  A auditoria recusa qualquer `subscriptionSchedules.cancel` sem
  `prorate: false`.
- **Dinheiro que volta é `lib/estorno-stripe.ts`.** Reembolso integral no
  painel do Stripe, contestação PERDIDA e ACH devolvido depois de confirmado
  desfazem o recebimento: `payment_reversals` antes, recebimento depois,
  fatura reaberta, trilha e alerta. Se o rastro falhar, **não apaga** o
  recebimento. Reembolso parcial e contestação ainda ABERTA só alertam —
  no primeiro o valor não bate, no segundo o dinheiro ainda pode voltar.
- **Forma de pagamento é a conta do Stripe que decide.** Pedir uma forma não
  ativada (Settings → Payment methods) faz o Stripe recusar a SESSÃO INTEIRA,
  não só a opção. Toda sessão de Checkout passa por
  `sessaoComFormasDisponiveis` de `lib/stripe-formas.ts`, que tira a forma
  recusada e refaz com o que sobrou; cartão é o piso. O que caiu vira alerta
  à equipe, e sessão que não nasce grava o motivo real (`plan_alerts`,
  `invoice_audit.checkout_failed`) — nunca só um "tente de novo".
- **Idioma do cliente é conforto, não requisito.** Plaid e Stripe recebem só
  idioma que atendem (`idiomaDoPlaid` em `app/api/plaid/link-token`,
  `localeStripe` em `lib/avisos.ts`); recusado, cai para inglês em vez de
  bloquear o cliente.
- **ACH a caminho é estado, em `lib/ach-transito.ts`.** Entre o
  `checkout.session.completed` e a confirmação do banco a fatura guarda
  `ach_desde`/`ach_sessao`/`ach_valor`. Com isso: a tela mostra, o lembrete
  de cobrança é recusado e a baixa manual pede confirmação — senão o Zelle
  registrado no meio vira recebimento em dobro. quem tira do limbo é a
  rotina diária, que alerta acima de sete dias — `checkout.session.expired`
  é só rede de segurança (o Stripe expira sessão ABERTA, e a de ACH costuma
  ser concluída; o que demora é o dinheiro). Dinheiro só entra
  no `async_payment_succeeded`.
- **Um pagamento, dois eventos, um lançamento.** O Checkout gera
  `checkout.session.completed` E `payment_intent.succeeded`, sem ordem
  garantida. Os dois caminhos procuram pelo MESMO conjunto de chaves
  (`filtroDeRecebimento` de `lib/recebimento-stripe.ts`: sessão e intent, nas
  colunas `stripe_object` e `reference`) — olhar só a própria chave lançava o
  recebimento duas vezes. O que vem depois da baixa é `depoisDoRecebimento`,
  uma rotina só. `payment_intent.succeeded` só age com `metadata.invoice_id`
  nosso: mensalidade e parcelamento têm caminho próprio.
- **Um plano, uma assinatura.** `checkout.session.completed` cancela a
  assinatura duplicada quando o plano já tem outra registrada — dois
  cadastros concluídos criavam duas assinaturas e a primeira cobrava para
  sempre, invisível. Cobrar de novo (`billing/recharge`) leva
  `idempotencyKey`: `invoices.pay` não é idempotente sozinho.
- **Cadastro de cliente é `lib/novo-cliente.ts`.** O corpo do pedido nunca vai
  direto para o insert — só os campos da lista (antes `user_id` entrava, e ele
  amarra o cadastro a um login). Cliente com e-mail recebe o **convite do
  portal ao ser criado**; dispensar é explícito. Cadastrar cabe dentro da
  emissão da fatura (botão no Financeiro), e e-mail repetido é recusado
  apontando o cadastro existente.
- **Clientes entram por TIPO, não num quadro só.** `/clients` mostra dois
  cartões (Empresas · Pessoa física) e o quadro abre em `?tipo=…`. As seis
  etapas viram três situações em `lib/clientes-grupos.ts` (esperando o
  cliente · com a equipe · concluído), e etapa desconhecida conta como
  pendente. A contagem dos cartões é feita no banco (`?resumo=1`): com quase
  mil cadastros, contar no navegador transfere a carteira inteira.
- **Aceitar convite COMPLETA o cadastro existente.** `client_invitations.client_id`
  diz de quem é o convite; o aceite atualiza aquele cliente e só insere quando
  não há nenhum. Antes inseria sempre — convidar quem veio da importação
  criava a mesma pessoa duas vezes, uma com login e outra sem.
- **E-mail é contato; identidade é o `user_id`.** `clients.email` aceita nulo
  (46 clientes reais não têm) e aceita repetir (dono e empresa dele dividem
  um). O que é único é `user_id` — dois cadastros no mesmo login quebram o
  portal. Acesso ao portal é só por e-mail e senha: SMS como único fator não
  é multifator, e o FTC Safeguards Rule exige multifator aqui.
- **Cliente repetido é NOME igual, não e-mail igual.** Na carteira real, 56
  e-mails servem a mais de um cadastro e só um é duplicata: o resto é o dono e
  a empresa dele no mesmo endereço. Recusar por e-mail barrava 55 cadastros
  legítimos. A chave é `chaveDoNome` (`lib/import-clientes.ts`), que ignora
  maiúscula, acento e pontuação e olha também a razão social; e-mail
  compartilhado passa com aviso, porque o portal atende um cadastro só.
- **Importar a carteira (`/api/clients/import`) mostra o plano antes de
  gravar e NUNCA envia convite** — quase mil e-mails de uma vez. Gerente ou
  sócio.
- **A entrada do parcelamento é em DÓLAR, não em porcentagem**
  (`lib/entrada-parcelamento.ts`). O campo pedia `ENTRADA %` de 0 a 90: para
  uma entrada de $250 em $1.000 era preciso digitar 25, e digitar 250 era
  recusado com "a entrada vai de 0% a 90%" — ninguém liga uma coisa à outra.
  Entrada quebrada é pior ($237 é 23,7%). A porcentagem passou a ser
  DERIVADA, porque o banco guarda as duas colunas e o impresso a mostra. A
  rota E a prévia da tela chamam `entradaDoPedido` — a mesma conta num lugar
  só. A recusa diz o valor máximo em dólar, não a regra abstrata. 26 casos
  em `testes/entrada-parcelamento.mts`.
- **Consulta que falha não pode virar lista vazia.** `[]` é verdadeiro em
  JavaScript, então `if (d?.plans)` engolia o erro e a aba de Parcelamentos
  dizia "nenhuma fatura parcelada" quando a consulta havia falhado. O erro
  vem PRIMEIRO, na rota (`error: errPlanos`) e na tela. É a terceira vez que
  esse padrão custa tempo — antes foi a importação que gravou zero e pintou
  de verde. Corolário: **coluna nova num `select` que a tela depende é
  risco**; o detalhe cosmético (`nuncaComecou`) foi para uma consulta
  separada e tolerante, decidido no servidor, e a tela não recebe mais os
  ids do Stripe.
- **Pagamento PARCIAL é aceito em qualquer forma.** O gatilho
  `atualiza_saldo_da_fatura` (agora versionado em
  `sql/gatilho-saldo-da-fatura-v1.sql`) não valida valor: recalcula
  `paid_total` pela soma de `invoice_payments` e marca a fatura como
  `partial`. Uma entrada de $250 em $1.000 entra e deixa saldo de $750 — que
  é o que o parcelamento usa. Havia um comentário na rota de pagamentos
  atribuindo ao banco uma recusa de valor parcial que ele nunca fez, e essa
  frase passou a valer como regra. **Schema que só existe no banco vira
  folclore**: gatilho ou constraint aplicado à mão vai para `sql/`, mesmo que
  só como `create or replace` do que já está lá. A regra de "à vista" que
  EXISTE é outra: parcelamento exige cartão ou ACH como forma esperada,
  porque o Stripe não debita dinheiro automaticamente.
- **O status da fatura tem UMA definição, no banco**
  (`recalcular_status_da_fatura`, em `sql/status-da-fatura-v2.sql`). O gatilho
  chama; `lib/estorno-stripe.ts` chama por RPC. Antes o estorno escrevia
  `'partial'`/`'sent'` na mão, sem olhar o vencimento — segunda definição, com
  o mesmo defeito. Duas corrigidas ali: **vencimento vence a entrada** (a
  ordem punha `partial` antes de `overdue`, e quem pagou $10 de $1.000 três
  meses atrasado saía da lista de vencidas — justamente o parcelamento que
  desanda), e o dia é o do **escritório** (`data_da_firma()`), não
  `current_date` em UTC, que fazia a fatura vencer às 20h de Malden. Quem lê
  status sempre lê `sent`/`partial`/`overdue` juntos como "em aberto", então
  nenhuma tela mudou; o aging já calculava pelo `due_date`. A migração acerta
  o histórico.
- **Acertar Empresa × Pessoa física em LOTE** (`lib/tipo-do-cliente.ts`,
  `/api/clients/reclassify`). A importação lê `Client type` do QuickBooks
  (`ORGANIZATION` → empresa) e na carteira real muita PESSOA está assim —
  desde que o tipo virou fronteira de acesso, esses cadastros desapareceram
  de quem atende o balcão, e ficha por ficha não se faz com centenas.
  **O erro não é simétrico, e é isso que desenha o critério:** pessoa marcada
  como empresa some do assistente (incômodo); empresa marcada como pessoa
  abre a carteira dela a quem não deveria ver (falha de acesso). Então
  `propostaParaEmpresa` só propõe pessoa física quando **não há NENHUM**
  sinal de empresa (EIN de 9 dígitos, tipo de entidade, razão social
  diferente do nome, sufixo jurídico no nome). Sinal fraco — palavra de ramo,
  `&` — vai para **revisar**, desmarcado: "Market" e "Auto" também são
  sobrenome. O ponto é REMOVIDO e não trocado por espaço, senão `L.L.C.` se
  desfaz em três letras. O GET mostra o plano e não grava; o POST grava só os
  ids marcados, com senha e motivo, em blocos com recuo por linha, trilha
  `type_changed` POR CLIENTE e sincronização do `client_type` no login. A
  resposta diz quantos já não eram empresa e quantos falharam. 41 casos em
  `testes/tipo-do-cliente.mts`.
- **Empresa × pessoa física se edita na ficha** (`type` em `EDITABLE` de
  `/api/clients/profile`). Não é campo comum: valida a lista, faz empresa sem
  razão social herdar o nome, **sincroniza a cópia em
  `user_metadata.client_type`** do login (gravada no convite e na senha
  provisória — divergir é questão de tempo) e grava a trilha como
  `type_changed`. O tipo muda o portal que o cliente vê, o que o contrato
  exige e — com o assistente restrito a pessoa física — quem na firma vê a
  ficha.
- **DocuSign em sandbox não assina de verdade.** `DOCUSIGN_BASE_PATH` e
  `DOCUSIGN_OAUTH_BASE` têm padrão de SANDBOX no código
  (`demo.docusign.net` / `account-d.docusign.com`). Sem as variáveis de
  produção no Vercel, todo contrato e todo Form 8879 sai com a tarja
  "This email is for demonstration purposes only" e **não tem validade
  legal** — inclusive a autorização de e-file perante o IRS. Aconteceu de
  verdade: as variáveis não estavam no `.env.example`, então ninguém sabia
  que existiam. Agora `exigirProducao()` **recusa o envio** em sandbox
  (`DOCUSIGN_PERMITIR_DEMO=1` libera para teste, de propósito) — coletar
  assinatura sem valor é pior que não coletar, porque parece que a
  autorização existe. `app/api/signatures/diag` diz em qual ambiente está.
  **Sair do sandbox não é trocar dois endereços** (`PASSOS_PARA_PRODUCAO` em
  `lib/docusign.ts`, 20 casos em `testes/docusign-ambiente.mts`): a chave de
  integração passa pelo **Go-Live** do DocuSign; na conta de produção ela
  ganha **RSA nova** (a do teste não vai junto), e **User ID** e **API
  Account ID** são outros números; o consentimento se dá de novo, em
  produção; e o **Form 8879** usa o **ID Check** (KBA), contratado à parte e
  cobrado por uso — sem ele ligado na conta, o DocuSign recusa o 8879. A
  primeira versão do aviso falava só dos dois endereços e ainda sugeria um
  servidor (`na3`): quem seguisse trocava os endereços com as credenciais do
  teste e caía em erro de autenticação. Agora o aviso não traz servidor de
  exemplo (cada conta mora num; a auditoria recusa `naN/eu/au.docusign.net`
  no aviso e no `.env.example`) e aponta o diagnóstico. **O diagnóstico e o
  envio decidem "teste ou produção" pela MESMA regra** (`ambienteDe`): ele
  tinha uma cópia própria e, no sandbox, terminava em "todas as checagens
  passaram" com o envio recusado. No sandbox inteiro ele para no passo 0 e
  devolve a lista; no MEIO da migração (OAuth já em produção, API ainda no
  teste) ele não para — autentica, acha a conta e diz o `DOCUSIGN_BASE_PATH`
  EXATO dela. A auditoria confere os seis pontos, sabotada nos seis.
  O contrato vai como **HTML** (`fileExtension: 'html'`) e o DocuSign
  converte; a 8879 vai como PDF. O nome `.html` aparece ao cliente e o
  conversor não garante o CSS — trocar o contrato por PDF é dívida aberta.
- **Serviço novo nasce ATIVO, e "ativo" tem uma definição só**
  (`lib/catalogo-precos.ts`). O catálogo (`pricing_items`) era lido de três
  jeitos: `/api/pricing` (tela Preços, orçamentos) mostrava TUDO, a fatura e o
  contrato mensal exigiam `active = true` — e o POST que cria o item **não
  gravava `active`**. Com a coluna sem `default`, o item nascia nulo:
  aparecia em Preços e sumia justamente onde seria usado, e para quem
  cadastrou "a lista de serviços da fatura não atualiza". Agora o POST grava
  `active: true`, quem lê usa `FILTRO_ATIVO` (nulo conta como ativo —
  **desativar é um ATO**, e ele grava `false`), e
  `sql/pricing-items-ativo-v1.sql` acerta as linhas nulas e põe o `default` na
  coluna. **O seletor de serviço mostra só o NOME** (decisão do sócio,
  12/2026; `rotulosDoCatalogo`, no mesmo módulo): a fatura e o contrato
  mostravam "Declaração Empresa s/ Contrato · $750.00". O preço segue no
  fluxo — escolher preenche o campo Preço —, mas era também o que separava
  dois serviços de MESMO nome (o catálogo não exige nome único): sem ele, as
  duas opções ficariam iguais. O nome repetido ganha "(1 de 2)" em TODOS os
  do grupo (repetido é sem diferença de maiúscula, acento e espaço), não só
  no segundo, senão o primeiro parece único. Os dois seletores passam pela
  função; a auditoria confere, sabotada de 7 jeitos. 19 casos em
  `testes/catalogo-precos.mts`, com varredura.
- **Consulta lado a lado não pode ter erro engolido.** Num `Promise.all`,
  conferir o erro de UMA consulta e ignorar o das outras faz a que falhou
  virar lista vazia — e lista vazia, na tela, é uma afirmação: "não há serviço
  cadastrado", "não há pagamento". Era assim em cinco lugares. O pior era
  `billing/print`: itens ou pagamentos que falhassem mandavam embora uma
  fatura **sem itens mas com o total**, ou sem os pagamentos já feitos,
  entregue a um cliente que pagou — agora ela recusa imprimir e diz o quê
  falhou, porque sair incompleto é pior. Ignorar de propósito continua
  legítimo: capture o erro e não o use, para a decisão aparecer no código. É
  a **quinta** vez que esse padrão custa tempo; agora a auditoria o recusa.
  A primeira versão da invariante só acusava quando **algum irmão** conferia o
  erro — e deixou passar `/api/portal/billing`, onde nenhum dos quatro
  conferia. Era o pior caso: o portal do CLIENTE mostrando zero, que na tela é
  uma afirmação ("você não tem nada para pagar") — o cliente acredita e a
  firma não recebe. Reforçada, ela achou mais nove, entre eles a importação de
  CSV (a consulta que falha vira "nada importado" e o extrato entra **em
  dobro**), a agenda (oferece horário já marcado), o balanço (demonstrativo
  errado, não incompleto) e a edição de fatura (abre sem itens, e salvar dali
  apaga o que estava).
- **A lista de clientes da fatura e do contrato obedece ao escopo por tipo.**
  `GET /api/billing/invoices` e `GET /api/billing/contratos` filtram por
  `clientesOcultos` — e a lista de Parcelamentos (`/api/billing/installment-plan`)
  também, que mostrava a carteira inteira a qualquer um da equipe. O POST já recusava empresa para quem não tem
  `verEmpresas`; mostrar o nome no seletor e recusar no salvar seria oferecer
  o que não se pode fazer — e a lista de empresas é o que o escopo esconde.
- **E-mail que não sai diz POR QUE, e o resultado nunca se descarta.**
  `enviarEmail` (`lib/avisos.ts`) devolve `{ ok, motivo }`, e o motivo aponta
  onde está o conserto: **sem chave** → o sócio, no Vercel; **cadastro sem
  e-mail** ou endereço inválido → a equipe, na ficha; **recusa do Resend** →
  o painel do Resend, com o texto dele (domínio não verificado é o caso
  comum). A regra de "nem tenta" mora em `lib/email-motivo.ts`, módulo puro
  sem import — `avisos.ts` depende de `contract-html` e o teste não
  conseguiria importar de lá. 12 casos em `testes/email-motivo.mts`.
  Três dos cinco pontos de envio faziam `await enviarEmail(...)` e seguiam em
  frente: contrato, parcelamento criado e parcelamento cancelado. Contrato
  que o cliente nunca recebe é assinatura que não acontece, e ninguém sabe
  por quê. Agora o resultado vai para a trilha (`invoice_audit.next.email`) e
  para a resposta da tela. A auditoria recusa quem descartar.
  **`/api/billing/diag-envio?numero=INV-2026-0007`** (equipe, respeitando o
  escopo por tipo) responde "por que ESTE cliente não recebeu", em nove
  passos, só leitura. Existe porque o caso já foi diagnosticado errado três
  vezes — as causas são parecidas por fora e completamente diferentes por
  dentro: fatura ainda em rascunho · cadastro sem e-mail · Resend não
  configurado · e a que **ninguém adivinha**, porque não há erro em lugar
  nenhum: **a fatura está num cadastro e o LOGIN do cliente está em OUTRO**
  (duplicata da importação, de antes de o aceite passar a completar o cadastro
  existente). O portal procura pelo `user_id`, então aquele cliente nunca vê
  aquela fatura, e nenhum log acusa nada. O diagnóstico procura irmãos por
  `chaveDoNome` e por e-mail, e diz qual é o primeiro conserto.
  **O aviso no portal também deixou de falhar em silêncio**: `avisarNoPortal`
  devolve `{ ok, motivo }`. Quando o e-mail não sai, o portal é o único canal
  que resta — engolir a falha ali deixava o cliente sem aviso nenhum e ninguém
  sabendo.
  **`/api/avisos/diag`** (só o sócio) responde "por que o cliente não
  recebeu": diz se a chave existe, qual é o remetente e, com
  `?teste=email@dominio`, manda um e-mail de verdade e devolve a resposta
  literal do Resend. É o irmão de `/api/signatures/diag`, e existe pelo mesmo
  motivo. **O aviso no portal sai mesmo sem e-mail** — o cliente vê a fatura
  em Pagamentos ao entrar; o e-mail é o empurrão, não o único caminho.
- **A fatura vai ao cliente por e-mail SEMPRE, e cada tentativa fica na
  trilha** (decisão do sócio, 12/2026: "os clientes estão reclamando que não
  estão recebendo o invoice por e-mail"; `lib/email-da-fatura.ts`, puro;
  `enviarAoCliente` em `lib/aviso-da-fatura.ts`; `lib/email-da-fatura-rotina.ts`).
  O e-mail SAÍA, mas o resultado só aparecia na mensagem rápida de quem clicou:
  **Enviar** e **Criar e enviar** gravavam `sent` sem dizer se o e-mail foi, e
  **a fatura do mês do contrato por débito nunca ia por e-mail** — só uma
  linha no portal, em português, que quem não abre o portal nunca via.
  Agora: **(1)** toda porta que manda a fatura passa por `enviarAoCliente`,
  que grava a tentativa em `invoice_audit` com `next.email` (booleano),
  `motivo`, `tom` e `origem` — sem coluna nova, nada a migrar; a trilha é
  append-only e a situação é a da ÚLTIMA tentativa. As ações que são o e-mail
  da fatura são uma lista FECHADA (`ACOES_DO_EMAIL`: `sent · resent · reminded
  · recurring_invoiced · emailed · email_retry`): o e-mail do parcelamento
  criado também grava `next.email` na trilha da fatura e NÃO é a fatura.
  **(2)** A mensalidade do débito (`invoice.finalized`, `recemCriada`) vai por
  e-mail e no portal, no idioma do cliente, com texto próprio (`tom:
  'debito'`): diz quando o Stripe debita e que **não é preciso fazer nada** —
  "Em Pagamentos você paga" convidaria a pagar duas vezes. **(3)** A lista
  do Financeiro mostra o selo (✉️ MM/DD/YYYY, ou ⚠️ e-mail não saiu, com o
  motivo no title), pronto do servidor; sem tentativa registrada, sem selo —
  "não se sabe" não é "não saiu" — e a leitura que falha diz que falhou.
  **(4)** A rotina diária (`/api/cron/billing-reminders`, 14:00 UTC) pega o
  que falhou nos últimos 30 dias e tenta de novo, um por dia, só o e-mail
  (o portal já foi avisado), com o MESMO tom e os mesmos extras; até 3
  tentativas depois da primeira. **De quem é a falha decide o resto**
  (`donoDaFalha`, que lê os textos de `enviarEmail` e `porqueNaoTenta` — a
  auditoria confere que batem): **servidor** (sem chave; Resend 401/403,
  domínio não verificado) → nenhum e-mail sai para ninguém: a rotina para na
  primeira recusa, avisa a equipe UMA vez por dia (`email_fora_do_ar`) e essas
  falhas não gastam tentativa — consertado, tudo sai sozinho; **cadastro**
  (sem e-mail, inválido) → alerta `email_nao_saiu` uma vez, sem tentar, e
  corrigida a ficha, sai no dia seguinte; **envio** (Resend fora, limite,
  rede, endereço recusado) → tenta até o limite e então alerta. O alerta
  entra ANTES da marca `email_alerted` na trilha (marca sem alerta seria
  nunca mais avisar). Não reenvia fatura paga, cancelada, com ACH a caminho
  (convidaria a pagar duas vezes) nem o aviso de débito cuja data já passou
  (seria falso). Leitura que falha LANÇA; entre um envio e outro, 600 ms (o
  Resend limita a 2/s); a rodada tem prazo e o resto fica para amanhã.
  **(5)** `enviarEmail` tem prazo de 10 s (`AbortSignal.timeout`): roda dentro
  do webhook do Stripe e das rotinas. **(6)** O diagnóstico
  (`/api/billing/diag-envio`) lê a MESMA situação. De passagem: o aviso de
  débito de 3 dias (`lib/billing-reminders.ts`) fazia
  `if (c.email && await enviarEmail(...)) canal = 'email'` — objeto é sempre
  verdadeiro, então gravava "email" com o e-mail recusado —, e
  `/api/bookkeeping/alerts` passou a esconder o alerta de cliente que a pessoa
  não pode abrir (a mensagem leva o nome do cliente). 151 casos em
  `testes/email-da-fatura.mts` (varredura de 3.000 trilhas; a rotina contra
  banco falso com o teto de mil, falha injetada, conta recusada por dez
  dias), sabotados de 14 jeitos; 19 conferências na auditoria, sabotadas de
  16. **Não testado daqui**: o Resend de verdade e o webhook de verdade (sem
  chave no container). **Não muda**: o e-mail continua sendo um aviso com o
  botão para o portal — quem não tem login no portal (a carteira importada
  nunca recebeu convite) não abre a fatura por ele; levar a fatura no corpo
  do e-mail, ou um link de pagamento sem login, é decisão do sócio.
- **Alerta de cobrança sai quando deixa de valer, e o repetido aparece uma
  vez** (pedido do sócio, 12/2026: "esse aviso já passou, o cliente já pagou
  e continua aparecendo"; `lib/alertas-de-cobranca.ts`, puro;
  `lib/alertas-servidor.ts`; `PATCH /api/bookkeeping/alerts`; quadro da
  Central de Bookkeeping; migração `sql/alertas-de-cobranca-v1.sql`). A
  coluna `plan_alerts.resolved` era LIDA por toda tela e ESCRITA por ninguém,
  e o débito que falha grava um aviso por TENTATIVA do Stripe: quatro avisos
  "Débito de $374.68 … FALHOU (parcela 2/3)" seguiam na central depois de a
  cliente pagar. A central lia `.limit(20)` e mostrava `slice(0, 4)` — o
  acúmulo nem aparecia — e, sem o filtro de `clientesOcultos`, mostrava
  alerta de EMPRESA a quem não pode abrir empresa (a mensagem leva o nome).
  Agora a central e a rota de alertas leem por UMA função
  (`alertasDaEquipe`), que lê TODOS os abertos em páginas, lê o estado de que
  a regra precisa e decide: **(1) o estado** — débito que falhou sai quando a
  parcela/fatura DAQUELA cobrança é paga ou cancelada (o webhook passou a
  gravar `stripe_invoice` no aviso, por `gravarAlertaDeCobranca`); o aviso
  antigo, sem a cobrança, vai pelo plano (parcelamento sem nenhuma parcela
  em falha; mensalidade fora de `payment_failed`/`paused`); plano parado e
  cadastro do débito que falhou (`checkout_falhou`) saem quando o plano sai
  da espera; débito em conta parado (`ach_parado`, que não guarda a fatura)
  sai quando o CLIENTE não tem mais nenhum `ach_desde`. **Não se sabe = fica**
  (plano ou cobrança que não se acha), e leitura do estado que falha não
  decide NADA — a lista mostra tudo e diz por quê. **(2) a substituição** —
  nos tipos que contam a mesma situação de novo (`TIPOS_QUE_SE_SUBSTITUEM`,
  lista FECHADA: tentativa do Stripe, dia de rotina, clique do cliente), fica
  o mais novo de cada `tipo|assunto`, pelo INSTANTE; o assunto é a cobrança,
  o plano, o cliente (ACH) ou o mundo (`email_fora_do_ar`); o aviso antigo
  nunca se junta ao que sabe a cobrança. **(3) boa notícia** (`completed`,
  `resumed_by_stripe`) sai em 7 dias. **(4) o resto sai à mão** ("✓
  Resolvido"): chave `receber` (`podeResolverAlertas`, mandada pronta pelo
  servidor) e `canAccessClient` do alerta (o de empresa responde 404 a quem
  não a abre). A resolução se GRAVA (`resolved_at`, `resolved_by` — nulo no
  automático —, `resolution` com o motivo) e só toca linha ainda aberta
  (`.eq('resolved', false)`): a automática nunca reescreve a manual e duas
  leituras simultâneas não brigam. Nada se apaga. **Antes da migração** a
  regra vale na LEITURA, nada se grava (resolver sem dizer quando nem por
  quê é apagar sem rastro), o botão não aparece, o resolver à mão responde
  409 apontando o arquivo, e o webhook grava o aviso sem a coluna nova
  (PGRST204 → de novo sem ela) em vez de perder o aviso. **Ficam à mão, de
  propósito**: `email_nao_saiu` (um por fatura; o aviso não guarda a fatura),
  `cobranca_a_mais`, `parcela_incompleta`, `stripe_*`, `ach_expirado`,
  `aceite_sem_continuacao` e afins — pedem que alguém confirme que foi feito.
  `stripe_forma_inativa` só se substitui: é configuração da conta do Stripe,
  o cliente concluir com outra forma não a conserta. De passagem, a mensagem
  do débito que falha saía com ponto duplo ("purchase..": o motivo do Stripe
  já termina em ponto). 104 casos em `testes/alertas-de-cobranca.mts`
  (varredura de 400 listas com 7 invariantes), sabotados de 21 jeitos; 13
  conferências na auditoria, sabotadas de 25; 91 conferências no build de
  produção contra o PostgREST simulado (teto de mil, 1.213 alertas, as
  quatro tentativas reais, webhook assinado nos dois estados da migração,
  leitura que falha, os quatro perfis e a tela no celular). A migração foi
  testada no PG 16 (tabela do painel com linhas, segunda rodada idêntica,
  `id` bigint, coluna de tipo errado, índice de mesmo nome noutra tabela, o
  arquivo numa consulta só).
- **Conferir-e-gravar em dois passos não vale sob concorrência — e isso é
  dinheiro.** Auditoria financeira, três travas que estavam no código e
  viraram regra do banco (`sql/recebimento-seguro-v1.sql`, roda **depois** de
  `status-da-fatura-v2`):
  **1. Estorno.** A rota gravava `payment_reversals` com o erro DESCARTADO
  (`.then(() => null, () => null)`) e só então apagava o recebimento: rastro
  que falha = dinheiro apagado sem registro, o oposto do princípio 2 — e o
  oposto do que `lib/estorno-stripe.ts`, o irmão dele, já fazia certo. E eram
  dois passos: dois estornos simultâneos do mesmo recebimento gravavam DOIS
  rastros. Agora é `estornar_recebimento`: o `delete … returning` trava a
  linha (o segundo recebe `ja_estornado`) e, se o rastro falhar, a transação
  volta atrás e **o recebimento fica**. Conferido no PG 16, inclusive o caso
  do rastro recusado.
  **2. Recebimento acima do saldo.** A rota confere `valor > saldo` antes de
  gravar. O Zelle digitado no balcão e o webhook do Stripe chegando juntos
  leem o mesmo saldo e os dois passam. O gatilho passa a recusar — só em
  INSERT/UPDATE, nunca em DELETE, senão uma fatura que já esteja com sobra não
  poderia nem ser estornada. A migração lista as faturas que já estejam assim.
  **3. Parcela sem piso.** O parcelamento aceitava de 2 a 36 parcelas sem
  olhar quanto dá cada uma: **$15 em 36× = $0,41**, e o Stripe recusa abaixo
  de US$ 0,50 — o plano nasceria e toda cobrança falharia para sempre; com
  saldo pequeno o `floor` chega a produzir parcela de **$0,00**. O cronograma
  saiu da rota para `lib/cronograma-parcelas.ts` (puro, com teste — a conta é
  dinheiro com arredondamento e não tinha nenhum) e a recusa diz o **número
  máximo de parcelas** para aquele saldo. 41 casos.
- **O relatório corta o período no dia do ESCRITÓRIO** (`janelaDaFirma` de
  `lib/dia-da-firma.ts`). Comparava `received_at` com `${to}T23:59:59Z` — UTC:
  o recebimento das 20h do último dia do mês caía no mês **seguinte**, e é o
  número em que o sócio decide. O fim é EXCLUSIVO (`.lt`), então nenhum
  instante fica de fora nem conta duas vezes na emenda de um mês com o outro.
  Os dois domingos de horário de verão estão nos testes (dia de 23 e de 25
  horas).
- **Relatório contábil escolhe o período por UM seletor, filtra por DATA e lê
  TUDO** (`lib/periodo-relatorio.ts`, `components/SeletorPeriodo.tsx`,
  `lib/paginar.ts`; rotas `pnl`, `balance-sheet`, `vendors`,
  `category-detail`). Cada rota lia o período do seu jeito (`year`,
  `year+month`, 31/12 fixo), a tela da equipe só oferecia ano e mês, o portal
  só o ano, e o Financeiro tinha três atalhos próprios por `toISOString()` —
  UTC: às 21h de Malden "este mês" já era o mês seguinte. Agora as três telas
  usam o mesmo componente: este mês · mês passado · último trimestre (o último
  COMPLETO) · este ano · ano passado · datas livres, com "hoje" pelo dia do
  escritório. As rotas recebem `from`/`to` (o Balanço, `asOf`) e continuam
  aceitando `year[&month]`; a conversão é UMA (`periodoDosParametros` e
  `dataDeCorteDosParametros`), e período que não faz sentido é 400, não "o
  ano todo". **O filtro é por `tx_date`, não por `fiscal_year`**:
  `fiscal_year` nasce de `tx_date.slice(0, 4)` em toda importação, então no
  ano inteiro dá o mesmo e num trimestre só a data serve — lançamento sem
  `fiscal_year` (que ficava fora) passa a entrar. **O 1099 é por
  ano-calendário** (lei): período livre vira o ano do FIM, e a tela e o
  impresso dizem qual; a contagem do contrato idem. **E as quatro rotas liam
  com `.limit(10000)`/`.limit(20000)`, que o PostgREST corta em 1000 sem
  avisar** — P&L, Balanço e 1099 saíam TRUNCADOS para cliente com mais de mil
  lançamentos aprovados no período, sem aviso nenhum; agora leem em páginas
  (`todasAsLinhas`), e consulta que falha é 500, não "No income recorded".
  A auditoria exige nas quatro rotas a conversão única, o filtro por data e
  a paginação, recusa `.limit(N≥1000)` nelas e exige o seletor nas três
  telas. 48 casos em `testes/periodo-relatorio.mts`.
- **O 1099 sai das contas de DESPESA marcadas no plano de contas, com o
  limite do ANO** (`lib/relatorio-1099.ts`, `bookkeeping_categories.form_1099`,
  tela Plano de contas, migração `sql/plano-de-contas-1099-v1.sql`). A lista
  fixa no código (Contract Labor e Subcontractors) deixava de fora advogado,
  aluguel e toda conta nova. Decisão do sócio: um botão em cada conta de
  despesa (`expense · cogs · other_expense`), NEC ou MISC, e **toda despesa
  paga numa conta marcada entra na lista**. O plano de contas é um só, então
  a marca vale para a carteira inteira; conta que muda para outro grupo perde
  a marca na mesma gravação. Três regras de lei que a lista não tinha:
  **o limite muda com o ano** (US$ 600 até 2025, US$ 2.000 para pagamentos a
  partir de 2026 pelo One Big Beautiful Bill Act, corrigido pela inflação a
  partir de 2027, e o valor novo entra em `LIMITES` quando o IRS publicar);
  **o cartão de crédito fica fora** (vai no 1099-K, aparece à parte); e **o
  mesmo prestador com grafia diferente soma junto** (`chaveDoNome`), senão
  cada metade fica abaixo do limite e o 1099 não sai. Reembolso do prestador
  abate, sem deixar negativo. A conta é em centavos.
  **O que saiu da conta bancária entra — inclusive PayPal, Venmo e Cash App**
  (decisão do sócio, 11/2026). A primeira versão tirava toda plataforma do
  total "porque vai no 1099-K", e isso só vale quando a plataforma age como
  processadora: a transferência PESSOAL (friends & family), que é como se paga
  prestador, não gera 1099-K, e o 1099 continua sendo do pagador — tirar
  deixava formulário obrigatório de fora, que é multa para o cliente. A
  exceção que a lei mantém (pagamento a perfil de negócio ou marcado "goods &
  services", que a plataforma informa no 1099-K) o extrato do banco não mostra:
  a linha diz quanto do total veio por plataforma (`porPlataforma`) e se o
  prestador só chega ao limite com isso (`dependeDaPlataforma`), e quem
  prepara confere no app antes de enviar. Errar para dentro se corrige tirando
  o valor; errar para fora é multa — por isso o padrão é dentro. Payee que É a
  plataforma ("Venmo", "PAYPAL INST XFER") não é prestador: vai para "sem
  prestador", senão o 1099 sairia em nome do Venmo. Venmo pago no CARTÃO segue
  a regra do cartão. A migração marca as duas contas da lista antiga só se
  ninguém marcou nada, e a tela esconde o botão até ela rodar. De passagem:
  os quatro impressos passaram a escapar o nome do cliente (digitado por ele
  no convite), o payee e o nome da conta bancária, e a contagem de uso do plano
  de contas lia só os primeiros mil lançamentos. A auditoria exige o módulo,
  recusa a lista fixa e o limite no código da rota, recusa texto do banco
  cru nos quatro impressos, recusa tirar a plataforma do total e exige a nota
  da plataforma na linha. 61 casos em `testes/relatorio-1099.mts`.
- **O W-9 do prestador é o formulário do IRS que o PAGADOR preenche, imprime e
  salva — e o número fiscal é gravado CIFRADO** (decisões do sócio, 12/2026:
  "na tabela de 1099, um link para preencher uma W9 que também será gravada
  para futuros lançamentos" e, depois, "somente abra um link para W-9, onde o
  dono da empresa terá que colocar os dados do prestador de serviço no mesmo
  modelo do IRS; ele poderá imprimir e ao salvar fica salvo no sistema";
  `lib/w9.ts`, `lib/w9-cripto.ts`, `lib/w9-prova.ts` e `lib/w9-impresso.ts`,
  puros; `lib/w9-servidor.ts` e `lib/w9-acesso.ts`; rotas `/api/bookkeeping/w9`,
  `/formulario` e `/impresso`; telas `/dashboard/w9` e `/portal/w9`
  (`components/W9DoPrestador.tsx`, com o formulário em
  `components/FormularioW9.tsx`); migrações `sql/w9-prestador-v1.sql` →
  `-v2.sql` → `-v3.sql`; variável `W9_CHAVE`). A célula W-9 do 1099 é um LINK para a tela
  do prestador, e a tela É o formulário no modelo do IRS (Rev. March 2024),
  como W-9 SUBSTITUTO — o IRS aceita o "substantially similar" com a
  certificação nas mesmas palavras. Os rótulos e a certificação são
  `ROTULOS_W9`/`CERTIFICACAO_W9`, os MESMOS da folha impressa (a tela não tem
  cópia própria); mudou a redação, muda `VERSAO_DO_TEXTO_W9`. O W-9 é do
  CLIENTE pagador e do prestador pela chave com que o 1099 junta as grafias
  (`chaveDoPrestadorW9` = `chaveDoNome` do nome no livro): "J RIVERA" e
  "J. Rivera" dividem o W-9, e o 1099 dos anos seguintes o acha sem refazer.
  **Quem preenche**: o cliente EMPRESA, pelo portal, no próprio cadastro, e a
  equipe com `canAccessClient` — UMA regra (`acessoAoW9`) nas três rotas.
  **Quem certifica é o prestador**, assinando o papel: o pagador não certifica
  por ele. Por isso a folha sai com a Parte II e a linha da assinatura EM
  BRANCO, e salvar pergunta se o papel já voltou assinado (`papel_assinado` +
  `data_do_papel`, obrigatória e não no futuro). Até lá a célula diz "⚠️ W-9
  not signed" — com ✓, quem prepara o 1099 o tomaria por pronto.
  **Imprimir** (`/formulario`) é POST numa aba nova (o número digitado vai no
  CORPO, nunca na URL), só de página do próprio sistema (`daCasa`, pelo
  Origin/Referer: a folha leva texto do corpo, e um site de fora não pode
  fabricar um "W-9" no endereço do sistema); não grava, não lê o W-9 e não
  precisa da chave nem das migrações. **Salvar** precisa da `W9_CHAVE` e da v2
  (`porQueNaoSalva`, a MESMA conta no botão e na trava, antes de gravar; o
  cliente lê "ainda não está disponível", a equipe lê qual arquivo falta).
  Quem salvou vem da SESSÃO — origem `cliente` + `user_id`, `equipe` +
  `staff_id` —, nunca do corpo, e o CHECK da v2 confere o par. Salvar de novo
  é outro registro; vale o mais recente (`w9Atual`, pelo INSTANTE de
  `criado_em`, empate pelo `id`).
  **O número** vai cifrado em AES-256-GCM com `W9_CHAVE` (32 bytes em base64,
  `openssl rand -base64 32`), com o cliente no AAD (`payee_w9|<clientId>`: o
  cifrado copiado para a linha de outro cliente não abre) e a versão da chave
  na linha (`W9_CHAVE_V2…V9` para trocar). Em claro, só os quatro últimos.
  Sem a chave — ou torta, e `problemaDaChaveDoW9` diz qual — nada se grava,
  nunca em claro "por enquanto"; chave perdida não tem volta (cofre fora da
  Vercel). **Depois de salvo, o número inteiro não volta a ninguém sem um
  ato**: a TELA sai mascarada para todos, e a reimpressão por GET também.
  O inteiro tem dois caminhos, e quem decide é UMA regra (`impressaoInteira`:
  `'dono' | 'equipe' | null`), que o GET manda pronta (`pode.imprimirInteiro`)
  e a rota do impresso usa para despachar. **O dono da empresa imprime o
  W-9 dele completo** (decisão do sócio, 12/2026: "o dono deverá ter a
  impressão sem supressão de informação" — o W-9 é do pagador, que o guarda
  e põe o número no 1099): POST de `/impresso`, no próprio cadastro, com a
  SENHA DO PORTAL e sem motivo, nesta ordem — a impressão completa está
  disponível (`porQueNaoImprimeInteiro`: a chave e a v3, a MESMA conta do
  botão, antes da senha), a senha confere, a trilha grava (origem
  `cliente`, `user_id`, IP e navegador), o número sai. A tela da cópia diz
  quem imprimiu e quando (`.so-tela`). Na tela do portal o número segue
  mascarado: o inteiro só no papel. Sem a v3 ou sem a chave, o botão abre a
  cópia mascarada e o cliente lê, na língua dele, que a completa ainda não
  está disponível (nunca o nome do arquivo). **A equipe** é `podeRevelarW9`
  (sócio e gerente, por NÍVEL; não é chave de `perms`), com a PRÓPRIA senha e
  o motivo, na tela ou no impresso. Nos dois caminhos a trilha
  (`payee_w9_views`, uma linha por `linhaDaTrilhaW9`; o CHECK da v3 amarra
  a origem ao autor: a equipe com `staff_id` e motivo, o dono com `user_id`
  e só `imprimir`) é gravada ANTES de decifrar — falhou, o número não sai. A
  linha da equipe não leva as colunas da v3, então revelar segue funcionando
  antes dela. Só `revelarTin` decifra; a cópia com o número é POST (senha no
  corpo); a tela esconde o número em 60 s.
  **Nada se apaga nem se edita**: errado se ANULA — sócio e gerente, com a
  PRÓPRIA senha e o motivo (anular muda qual W-9 vale no 1099 e não se
  desfaz; a primeira versão pedia só o motivo, e este texto dizia que pedia a
  senha) —, a service role só altera as colunas da anulação (`user_id` e o
  número não se reescrevem; o delete dá 42501) e o anterior volta a valer. A
  reimpressão recalcula o sha256 do documento: linha mudada no banco depois de
  gravada sai "✗ DOES NOT MATCH" (`user_id` entra na conta só quando existe,
  então a linha antiga continua conferindo).
  **No 1099**, a coluna lê `situacaoDosW9` em try/catch: leitura que falha é
  "? not read" — nunca "No W-9 on file", que é uma afirmação —, o texto
  digitado sai escapado, e o convite a preencher só aparece na tela
  (`so-tela`). Antes da v1 o 1099 sai como era; entre a v1 e a v2, a coluna
  aparece e o formulário imprime, mas não salva. A célula marca a corporação
  (em geral fora do 1099) e a retenção reserva (24%).
  **O pedido por link ao prestador saiu.** A primeira entrega mandava um link
  pessoal (página pública `/w9`, rota pública `/api/w9/link`, assinatura
  eletrônica pelo Announcement 2026-20); a decisão nova o trocou pelo
  formulário do pagador. A v2 encerra os links abertos; as tabelas ficam
  (rastro), e o W-9 que tenha entrado por link continua valendo e imprime com
  o carimbo da assinatura. A auditoria recusa a volta da página, da rota
  pública e de qualquer código que crie ou confira link.
  `validarTin` recusa o que nunca existe (SSN com área 000 ou 666, grupo 00,
  série 0000; EIN com prefixo 00) e avisa o improvável; **não** confere com o
  IRS se nome e número batem. **De passagem, uma armadilha:**
  `barraDoRelatorio` devolve `{ css, html }`, e interpolar o objeto inteiro
  imprimiu "[object Object]" no lugar da barra — só o teste no navegador
  pegou; a auditoria recusa `${barraDoRelatorio(` em qualquer arquivo.
  **Outra, que o teste não via:** `semTabelaDoW9` lia o erro de COLUNA como
  tabela ausente — o PostgREST qualifica a coluna ("column payee_w9.user_id
  does not exist", 42703), e "does not exist" casava; entre a v1 e a v2 a
  equipe leria "falta rodar a v1". O PostgREST simulado mandava a mensagem
  sem a tabela e escondia o defeito: agora a coluna (42703, PGRST204) nunca é
  "tabela ausente", e a simulação qualifica como o de verdade — sem o
  conserto, o teste falha. E a barra fixa do impresso cobria o fim do aviso
  da tela no computador (folga no `CSS_DO_W9`). **A conferência da v1 não roda
  de novo depois da v2** (copia o CHECK de hoje para uma tabela com as
  colunas da v1 e recusa por `user_id`): falha fechada, nada se aplica, e o
  `aplicar` nunca a reaplica. 289 casos em `testes/w9.mts` e 23 em
  `testes/w9-cripto.mts`; 27 conferências na auditoria, sabotadas de 112
  jeitos; a v3 no PG 16 (27 conferências: sobre a trilha da v2, segunda
  rodada idêntica, o arquivo numa consulta só, os privilégios, coluna de
  outro tipo sem aplicar nada, sem a v1, quatro sabotagens); no build de
  produção, a cópia do dono em 63 conferências nas rotas (as três migrações,
  sem a chave, senha certa, errada e vazia, a trilha com IP e navegador e o
  corpo forjado ignorado, as três línguas, o W-9 de outro cliente, o júnior,
  a equipe como antes, a trilha recusada, o anulado) e 24 nas telas (a caixa
  da senha, a aba nova sem a senha na URL, o papel sem a nota, o histórico,
  o celular, antes da v3, a equipe); a v2 no PG 16 (sobre linhas da v1,
  segunda rodada idêntica, o arquivo numa consulta só, sem a v1, os
  privilégios por coluna, 8 sabotagens); no build de produção com o SQL de
  verdade atrás do PostgREST simulado, 106 conferências nas rotas (os quatro
  perfis, as três migrações — sem a v1, só a v1, as duas —, sem a chave,
  imprimir sem gravar, a origem de fora, o corpo forjado, o cifrado com o AAD
  certo e o errado, a reimpressão mascarada, revelar e anular com a senha, a
  trilha recusada pelo banco, a linha adulterada, a leitura que falha, o
  texto do livro escapado) e 33 nas telas (preencher, imprimir, salvar, o
  celular, a equipe, do 1099 ao W-9, nenhum erro de hidratação). **Não testado
  daqui**: a `W9_CHAVE` de verdade na Vercel, o limite de tentativas de
  senha do Supabase de verdade (o 429 vira "muitas tentativas"), o TIN
  Matching do IRS (não ligado) e os rótulos e a certificação comparados
  palavra a palavra com o PDF do IRS (o irs.gov não abre do container).
- **Plano de contas: editar é UMA transação, e a conta que o código grava
  não muda** (`lib/plano-de-contas.ts`, `/api/bookkeeping/categories`, tela
  `/dashboard/accounts`, migrações `sql/plano-de-contas-edicao-v1.sql` e
  `-funcao-v1.sql`). O lançamento guarda o NOME da conta, e o P&L trata nome
  que o plano não tem como **despesa** (`kindMap[c] || 'expense'`). A rota
  renomeava a conta e depois, em idas separadas e sem olhar erro, os
  lançamentos, as regras e as sub-contas: um renomear pela metade mandava a
  receita da conta antiga para as despesas de **todos** os clientes, com a
  tela dizendo "conta atualizada". Apagar tinha o mesmo desenho, e a sub-conta
  era achada por `LIKE`, que lê `_` e `%` do nome como curinga. Agora cada
  conta tem **Editar** (nome, conta-mãe, grupo e a caixa **Emitir 1099**, com NEC ou MISC), e cada ato é UMA função
  do banco — `editar_conta_do_plano`, `situacao_da_conta_do_plano`,
  `apagar_conta_do_plano` —: trava a linha, recusa se a conta mudou desde a
  leitura (`mudou_no_meio`), leva lançamentos, regras, contas a pagar e
  sub-contas juntos e grava a trilha (`bookkeeping_category_audit`) na mesma
  transação. Testado no PG 16 com uma falha forçada no meio (nada fica) e com
  duas sessões editando a mesma conta (a segunda espera a trava e recusa).
  **A conta que o código grava pelo nome não muda de nome, de grupo nem sai do
  plano** (`CONTAS_DO_SISTEMA`: `Transfer` e `Credit Card Payment` do motor,
  as três do caixa pelas constantes de `deposito-match`) — renomear
  `Transfer` faria toda transferência nova virar despesa. A auditoria casa
  todo `category:` com nome fixo dos pontos que gravam com essa lista, e
  âncora perdida é FALHA. Sub-conta fica no grupo da mãe (o P&L agrupa pelo
  prefixo), mudar o grupo da mãe leva as filhas, e conta com filhas não vira
  sub-conta. **Conta em uso** mudando de nome ou de grupo pede motivo; mudando
  de **grupo** pede também a senha, porque muda o P&L e o Balanço de anos já
  declarados (princípio 3). Desativar exige zero lançamento E zero regra (a
  regra seguiria lançando na conta inativa); apagar conta em uso exige
  destino do mesmo grupo e ATIVO (o Balanço só lê conta ativa). Nome
  repetido é recusado sem diferença de maiúscula e acento. A tela chama
  `planoDaEdicao` e `pedidoDoFormulario`, as mesmas da rota, para mostrar
  antes o que muda. 123 casos em `testes/plano-de-contas.mts`.
- **O P&L é só RESULTADO** (decisão do sócio, 11/2026;
  `lib/grupo-do-resultado.ts`, `/api/bookkeeping/pnl`). A rota mostrava no
  fim "Balance Sheet / Non-P&L Items (informational)" — transferências,
  pagamentos de cartão, empréstimos, retiradas, ativo: dinheiro que mudou de
  lugar, não resultado. Saiu; o saldo das contas é o Balanço. E havia um
  defeito pior, mudo: a rota decidia o grupo por `kindMap[c] || 'expense'`,
  então **`Transfer` ou `Credit Card Payment` que faltasse no plano virava
  DESPESA** — e os tipos dessas contas foram definidos no painel, o
  repositório não os garante. Agora `grupoNoResultado` decide: os movimentos
  que o motor grava pelo nome (`MOVIMENTOS_DE_BALANCO`: `Transfer`,
  `Credit Card Payment`, `CONTA_DO_DEPOSITO` — todos em `CONTAS_DO_SISTEMA`,
  que não mudam de nome) saem ANTES de olhar o plano, mesmo com o grupo
  errado; sub-conta fora do plano segue a MÃE (`Loans: Bank X` de mãe
  passivo não vira despesa); conta fora do plano que não é do motor segue
  entrando como despesa — no lugar errado se vê e se corrige, sumida não. A
  soma é em CENTAVOS (`somarPorConta`, `totaisDoResultado`). E a leitura do
  plano conferia o erro em lugar nenhum: plano que falha devolvia mapa vazio
  e TODA conta caía em despesa — a receita saía como gasto. Agora o P&L
  recusa (500), e lê em páginas. 28 casos em
  `testes/grupo-do-resultado.mts`, com uma varredura de que movimento de
  balanço nunca mexe no lucro; exercitado no build de produção contra o
  PostgREST simulado (inclusive o plano que falha).
- **Balanço e P&L saem no formato do QuickBooks, e o Balanço fecha por
  partidas dobradas** (decisão do sócio, 11/2026; `lib/demonstrativo.ts`,
  `lib/balanco.ts`, rotas `balance-sheet` e `pnl`). O modelo foi um Balance
  Sheet exportado do QuickBooks: a empresa do cliente no topo, coluna TOTAL,
  conta sem cifrão (zerada em branco), "Total …" em negrito com traço a partir
  do recuo, linha dupla nos totais finais, negativo "-5,481.12" na conta e
  "$ -33,119.34" no total, e o rodapé com "Cash Basis", o carimbo no fuso do
  escritório e "Prepared by Peace on Tax Corp" — nada de timbre nem logo. O
  desenho é UM (`htmlDoDemonstrativo`), e é ele quem escapa tudo: a rota não
  monta HTML. Avisos e notas da equipe ficam em `.so-tela` (não saem no
  impresso; as notas também não vão ao portal). Na impressão o `thead`
  repete o TOTAL em cada página, o rodapé é `position: fixed` no pé e o
  `tfoot` guarda o lugar dele — sem isso a última linha de cada página
  passava por baixo do rodapé (conferido com um P&L de 3 páginas).
  **O Balanço anterior não era um balanço**: o caixa era o saldo corrido do
  último extrato (conta do Plaid, sem saldo corrido, nem aparecia), o ativo
  somava compras do ANO em `Math.abs` (vender o equipamento AUMENTAVA o
  ativo), empréstimo fora do passivo, nenhum patrimônio — "Assets −
  Liabilities" no lugar. Agora cada lançamento tem duas pernas (a conta
  bancária e a conta do plano): caixa = abertura + todos os lançamentos até a
  data (o que o BANCO mostra); ativo/passivo do plano acumulam desde o
  começo; patrimônio = contas `non_pnl` + Retained Earnings + Net Income, e o
  **Net Income é a conta do P&L** (`grupoNoResultado`, só `approved`/`reviewed`,
  plano INTEIRO — o Balanço antigo lia só o plano ativo).
  **Sem linha de Opening Balance Equity nem de Transfers in Transit**
  (decisão do sócio, 11/2026, depois do Balanço real da Activation Church
  mostrar US$ 1,5 milhão de abertura e −36 mil em trânsito). Os dois
  COMPÕEM o Retained Earnings (`composicaoDosLucros`: resultado dos anos
  anteriores + conta "Retained Earnings" do plano + saldo de abertura das
  contas, inclusive a conta "Opening Balance Equity" que a importação do
  QuickBooks traz + transferências/pagamentos de cartão com uma ponta só até
  a data) — é o que o contador faz no QuickBooks ao zerar o OBE. **Apagar a
  linha sem levar o valor deixaria o Balanço sem fechar**; por isso o valor
  vai para o Retained Earnings e a composição vai para as NOTAS da equipe
  (só tela), com o saldo de abertura de cada conta: abertura muito acima do
  patrimônio do ano anterior é histórico faltando ou conta em dobro, e a
  ponta sem par é a outra ponta depois da data ou fora do sistema — o
  número continua visível para quem corrige, não para o cliente. Fica a linha
  **Transactions Awaiting Review** (o líquido da fila até a data; os
  movimentos do motor contam em qualquer situação). Fecha por construção, ao
  centavo — e se não fechar, a rota recusa (500).
  **Saldo de abertura** é deduzido da REFERÊNCIA mais RECENTE da data do
  Balanço ou de antes — **nunca de uma posterior**: conciliação concluída →
  saldo corrido do extrato (no FIM do dia: a ordem das linhas no dia é
  desconhecida, e o último saldo é o único que não é o "antes" de outra
  linha) → saldo do banco (`current_balance`, dia do escritório). A primeira
  versão aceitava a mais próxima mesmo depois da data, e para conta do Plaid
  a única é o saldo de HOJE: o Balanço de 31/12/2025 partia de 11/2026 e
  desfazia 2026, o que só fecha com 2026 inteiro no sistema — e no CD da
  Activation Church (o Plaid quase não manda movimento de CD) o MESMO
  Balanço de 31/12/2025 deu $701,984.92 num dia e $603,975.47 dois dias
  depois. Período fechado não muda com o que vem depois dele. Conta sem
  referência até a data fica só com os lançamentos do sistema; a estimativa
  pela referência posterior (`referenciaPosterior`, `estimativa`) vai para
  as NOTAS da equipe, para conferir com o extrato, e o caminho é concluir a
  conciliação do mês da data com o saldo final do extrato.
  **Conta sem saldo na data é APONTADA NO TOPO da tela** (`contasSemSaldoNaData`:
  `foraDoBalanco` — sem lançamento nenhum até a data, a linha some do
  demonstrativo — e `soLancamentos`). O cartão da Capital One (ela só entrega
  **90 dias** ao Plaid) sumiu do Balanço de 2025 e o aviso estava no fim da
  página: no celular, parecia defeito. Os avisos de `htmlDoDemonstrativo`
  vêm ANTES do demonstrativo (só na tela); para a equipe, com os nomes; para
  o cliente no portal, só "balance sheet is preliminary".
  **Conciliação de cartão: o saldo se digita como na FATURA** (a dívida,
  positiva — `sinalDoExtrato` de `lib/conciliacao-bancaria.ts`, aplicado pela
  tela na carga, na conta, no envio e no histórico). O livro grava compra
  negativa e pagamento positivo, e a conta da conciliação é nesse sinal: sem
  converter, o saldo do cartão tinha de ser digitado NEGATIVO para fechar; e
  no cartão sem lançamento no mês fechava com qualquer sinal — digitado como
  na fatura, o Balanço leria a dívida invertida. O banco e o servidor não
  mudam (continua gravando no sinal do livro). **O hábito antigo é o risco
  que sobra**: quem aprendeu a digitar o cartão negativo, num mês sem
  lançamento no sistema (inicial = final), ainda fecha — e agora gravaria a
  dívida ao contrário, o Balanço lendo o cartão como dinheiro. A diferença
  não pega esse caso; por isso saldo NEGATIVO no cartão abre um aviso
  ("negativo é crédito a favor do cliente; se é dívida, digite positivo"). Avisa
  e não recusa: crédito na fatura (pagou a mais) existe. "O que é cartão" é UMA
  definição (`lib/tipo-de-conta.ts`), que o Balanço e a conciliação importam. O sentido do saldo corrido do cartão (dívida positiva) é
  votado pelos próprios dados. Lançamento `manual` e a conta de passagem não
  passam pelo banco: ficam fora da referência e entram no caixa por cima
  (senão o cheque não compensado era engolido pela abertura) — **EXCETO o
  que foi CONCILIADO**: o lançamento marcado numa conciliação CONCLUÍDA de
  data até a da referência estava no extrato (é a linha que a importação não
  trouxe e alguém digitou para a conciliação fechar) e já está DENTRO do
  saldo conciliado. A Braintree da Activation Church, conciliada em
  12/31/2025 com $34,251.62, saía no Balanço com $5,437.03: os manuais
  conciliados (−$28,814.59) somados de novo por cima. O manual conciliado
  DEPOIS da data (o cheque que compensou no mês seguinte) e o marcado em
  conciliação em andamento seguem por cima. A rota lê `reconciliation_id`; 9
  casos em `testes/balanco.mts` e a varredura com lançamentos conciliados; 3
  conferências na auditoria, sabotadas de 4 jeitos. O Balanço lê
  TODAS as contas (a inativa tinha saldo na data) e TODOS os lançamentos (a
  referência posterior vira a estimativa das notas). Conferido no build de
  produção contra um livro SIMULADO que reproduz o Balance Sheet do
  QuickBooks enviado pelo sócio (Activation Church, 31/12/2024): todas as
  linhas batem. **O cartão importado do
  QuickBooks nascia `credit`**, e o resto do sistema procura `credit_card`:
  ele entrava no Balanço e no fluxo de caixa como dinheiro e o 1099 não o via
  como cartão. A importação grava `credit_card`, `ehCartao` aceita os dois e
  `sql/contas-cartao-tipo-v1.sql` acerta as contas antigas. 103 casos em
  `testes/balanco.mts` (com varredura de 300 livros aleatórios que precisam
  fechar, e o Balanço de uma data passada que não muda quando o saldo de hoje
  muda) e 45 em `testes/demonstrativo.mts`; 20 conferências na auditoria,
  sabotadas de 37 jeitos. **Não verificado**: dados reais de produção —
  conta com extrato e Plaid duplicados no mesmo período sai com o caixa
  dobrado (é o caso da sobreposição ainda a conferir). Fornecedores, 1099 e
  Detalhe por conta seguem com o timbre.
- **O Balanço é clicável por linha — só sócio e gerente, e o detalhe é a
  MESMA conta** (decisão do sócio, 11/2026; `detalharLinha` em
  `lib/balanco.ts`, `lib/balanco-detalhe.ts`, `lib/balanco-servidor.ts`, rota
  `/api/bookkeeping/balance-sheet/detalhe`). Origem: "Transactions Awaiting
  Review −2,698.18" no Balanço de 12/31/2025 com o Banking dizendo "Para
  revisar: 0" — as duas telas contam coisas diferentes (o Banking: o ano do
  seletor, por `fiscal_year`, cartões só das contas ATIVAS, abas
  `pending`/`auto`; o Balanço: tudo até a data, de qualquer conta e situação)
  e não havia como ver QUAIS eram. Cada linha (conta bancária e cartão, sem
  conta, conta do plano, Retained Earnings, fila) abre os lançamentos que a
  compõem; o Net Income abre o P&L do ano. **Uma definição**: `montarBalanco`
  e `detalharLinha` saem de `prepararLivro` e de `destinoNoBalanco` (onde a
  perna do plano cai) — a auditoria recusa `ladoNoBalanco`/`STATUS_DO_LIVRO`
  dentro das duas. **Um leitor**: as duas rotas leem por `lerLivroDoBalanco`
  (lido de outro jeito — sem `reconciliation_id`, só as contas ativas —, o
  detalhe somaria outro número), e a rota ainda confere o detalhe contra o
  Balanço montado (`valorDaLinhaNoBalanco`, `detalheFecha`): o que não bate
  não sai. **Quem pode é por NÍVEL** (`podeDetalharBalanco`: owner e manager;
  não é chave de `perms`, não se concede a uma pessoa): o Balanço só desenha
  o link para quem pode — o cliente no portal e o assistente veem sem link —
  e a rota pergunta de novo, ANTES de ler o livro. A conta bancária mostra a
  referência de saldo, o que veio depois e o que soma por cima (manual não
  conciliado); o Retained Earnings, as cinco partes — a ponta sem par lista
  só o que sobra do pareamento (mesmo valor e sinal oposto, até 7 dias; outra
  conta antes da mesma, o mais próximo antes), e o total é o líquido de TODOS
  (o pareamento é só para mostrar; é ali que aparece pagamento em dobro); a
  fila diz, por lançamento, onde ele está no Banking (`ondeEstaNoBanking`).
  Conta do plano se compara pelo nome SEM espaço nas pontas, como
  `linhasDasContas` agrupa a linha que se vê. 93 casos em
  `testes/balanco-detalhe.mts` (varredura: em 300 Balanços aleatórios, toda
  linha abre no número dela); 12 conferências na auditoria, sabotadas de 18
  jeitos; 32 conferências no build de produção (sócio, gerente, assistente e
  cliente). **E o lançamento manual não gravava `fiscal_year`** — o único
  gravador que não gravava —, e o seletor de ano do Banking filtra por ele:
  com o ano escolhido, o manual sumia das abas e dos cartões, enquanto o P&L
  e o Balanço (pela data) o contavam. Agora grava, e recusa data fora de
  `YYYY-MM-DD`; a auditoria exige `fiscal_year` em todo gravador de
  `bank_transactions` e recusa gravador novo fora da lista.
  `sql/lancamentos-ano-fiscal-v1.sql` preenche o ano que falta e só LISTA o
  ano diferente da data (trocar ano gravado muda onde o Banking mostra —
  decide gente); testada no PG 16 com as colunas inteiras e em texto.
- **O razão geral: lançamento de diário SEM banco, e os bens depreciam por
  ele** (decisão do sócio, 12/2026: "escrever o módulo de depreciação como um
  general ledger"; `lib/razao.ts` e `lib/depreciacao.ts`, puros;
  `lib/bens-formulario.ts`, puro; `lib/razao-servidor.ts`,
  `lib/bens-servidor.ts`, `lib/senha-da-pessoa.ts`, `lib/razao-impresso.ts`;
  rotas `/api/bookkeeping/razao` e `/api/bookkeeping/bens`, com os impressos
  em `/relatorio` de cada uma; telas `components/DiarioDoCliente.tsx` e
  `components/BensDoCliente.tsx`, as vistas 📓 Diário e 🏗️ Bens do
  `BookkeepingTab`; migrações `sql/razao-geral-v1.sql` →
  `sql/plano-de-contas-edicao-funcao-v2.sql` → `sql/razao-geral-funcao-v1.sql`,
  nessa ordem, declarada em `DEPENDE_DE`). Todo lançamento do livro era
  "banco × conta"; o que não passa pelo banco não tinha como entrar — a
  depreciação é o caso clássico, e também o saldo de um bem anterior ao
  sistema e a baixa dele. **Como entra nos relatórios:** UMA leitura
  (`lerDiarioComoLivro`) transforma cada linha num lançamento do livro
  (`movimentoDaLinha`: valor = crédito − débito, o sinal do extrato; conta =
  a da linha; `source: 'diario'`; sem `account_id`; `approved`), e o P&L, o
  Balanço (e o detalhe dele) e o Detalhe por conta somam por ela — leitura
  que falha RECUSA o relatório (sem o diário seria demonstrativo errado, não
  incompleto); antes da migração as tabelas não existem e a leitura devolve
  "indisponível" com a lista vazia, os relatórios como eram. No Balanço a
  linha do diário não tem perna de banco (`temPernaDeBanco`, nos três
  lugares: o caixa, "Transactions Without a Bank Account" e o detalhe dela);
  o lançamento fecha, então o Balanço continua fechando. **Nada se apaga nem
  se edita:** estorno é outro lançamento, NA MESMA DATA, com os lados
  trocados (muda o período do original, inclusive ano fechado — com senha e
  motivo). O servidor só tem SELECT nas quatro tabelas
  (`journal_entries`, `journal_entry_lines`, `fixed_assets`,
  `fixed_asset_audit`); quem grava são cinco funções `security definer`
  (`lancar_no_razao`, `estornar_lancamento_do_razao`, `cadastrar_bem`,
  `editar_bem`, `excluir_bem`), com a trava do cliente
  (`pg_advisory_xact_lock`), o "nada mudou" (`ultimo_numero`, o último
  número do razão que a tela leu) e a versão de cada bem (`versoes`,
  `atualizado_em` cru, como o PostgREST devolve). Não se lança em conta do
  sistema nem em sub-conta dela (a lista `v_sistema` das três funções é a de
  `CONTAS_DO_SISTEMA`, conferida pela auditoria), e a conta é do PLANO, pelo
  nome — conta bancária não entra (o caixa vem do banco). **Quem:** sócio e
  gerente por NÍVEL (`podeLancarNoRazao`, não é chave de `perms`), com a
  PRÓPRIA senha e o motivo, e `canAccessClient`; ver é da equipe com acesso
  ao cliente; o GET manda `podeLancar` pronto. **A depreciação** é linha
  reta, mês a mês: o mês da entrada em uso conta inteiro, o da baixa não;
  cada ano leva o que falta × os meses do ano ÷ a vida que falta (no último
  ano dá exatamente o que sobrou); dentro do ano o acumulado até o mês k é
  o valor do ano × k ÷ n, arredondado. MACRS, Section 179 e bônus NÃO se
  calculam: o "valor da declaração" de cada ano substitui o da linha reta
  naquele ano (duas fontes para o mesmo número é o que se evita). Lançar é
  ALVO MENOS LANÇADO (estornos inclusive): dois cliques no mesmo mês dão
  zero, mudar o cadastro entra como ajuste no lançamento seguinte, e o bem
  com lançamento vivo DEPOIS da data fica de fora (`pulados`, o banco
  recusa igual: `lancamento_posterior`) — mas o mês sem nada a lançar (já
  lançado, antes do uso, coberto pela abertura) NÃO é pulado: a primeira
  versão mandava "estornar" uma abertura, que não se estorna sozinha. A
  rota RECALCULA e só lança se o total for o que a tela mostrou (409). **O
  bem anterior ao sistema:** o custo entra como abertura (contra Opening
  Balance Equity, que o Balanço compõe no Retained Earnings) ou a compra já
  está no livro (`compra_tx_id`, na conta do bem, uma compra por bem — as
  duas juntas é custo em dobro e é recusado); a acumulada do contador
  anterior até um mês também é abertura. Abertura viva trava custo e datas;
  qualquer lançamento vivo trava a conta do bem e a da acumulada
  (`travasDoBem` = o que `editar_bem` recusa). **A baixa** lança o que
  faltava até o mês ANTERIOR, tira o custo e a acumulada e manda o valor
  contábil para a conta de ganho ou perda (o dinheiro da venda entra pelo
  extrato, na mesma conta). Bloqueia a depreciação viva no mês da baixa ou
  depois e a abertura DEPOIS da data — a abertura no mesmo mês não (o bem que
  entrou e saiu no mês; a regra pura recusava, o banco não, e agora são a
  mesma). **A conferência com o Balanço** (`conferirComOLivro`) usa o saldo
  do Balanço MONTADO (`saldosNoBalanco` → `montarBalanco`), nunca uma soma
  paralela: a conta da acumulada bate ao centavo; diferença na conta do bem
  é compra sem cadastro (nunca deprecia) ou custo em dobro. **O plano de
  contas leva o diário e os bens** ao renomear e mudar o grupo
  (`plano-de-contas-edicao-funcao-v2.sql`), recusa desativar conta de bem
  ativo e exige destino para apagar a que bem usa. Impressos: Fixed Asset
  Register (numa data) e Journal (período), escapados por lista FECHADA de
  interpolação. **Cada parte numa língua só**: o que IMPRIME e o que o
  sistema GRAVA no livro saem em inglês, como o nome das contas e os
  demonstrativos (o impresso pode ir ao contador do cliente) — o grupo do
  cadastro e o tipo do lançamento têm rótulo próprio do impresso
  (`CATEGORIA_NO_IMPRESSO`, `TIPO_NO_IMPRESSO`; os da tela seguem em
  português), e os históricos automáticos são "Depreciation through MM/YYYY
  (N assets)", "Opening balance: …", "Disposal: …", "Reversal of #N — …" e,
  nos relatórios, "Journal #N — …". O que é só da tela (`.so-tela`: a
  conferência com o Balanço, o pendente, o motivo e quem lançou) sai em
  português. A primeira versão misturava: grupos e tipos em português no
  impresso em inglês, e a conferência da tela com cabeçalho em inglês. A tela chama as mesmas funções da rota (`pedidoDoFormulario`,
  `validarBem`, `cronograma`, `linhasDaBaixa`; `validarLancamento` com
  `conferirMotivo: false` só na prévia, antes de o quadro pedir o motivo).
  141 casos em `testes/depreciacao.mts` (varredura: a depreciação lançada
  não abre diferença na conferência, 200 bens), 99 em `testes/razao.mts`
  (varredura: o diário nunca mexe no caixa e o Balanço fecha), 27 em
  `testes/bens-formulario.mts` (varredura: bem → formulário → pedido devolve
  o mesmo bem, 500 bens; toda chave que a tela manda é lida pelo banco) e 41
  em `testes/razao-impresso.mts` (separa o que imprime do que é só da tela e
  confere a língua de cada um; sabotados de 8 jeitos); 23 conferências na
  auditoria, sabotadas de 38 jeitos. As migrações foram testadas no PG 16 (ordem, segunda rodada,
  privilégios, lançar e recusar, depreciação, estorno, baixa, edição,
  exclusão, o plano de contas com o diário, duas sessões simultâneas, o
  arquivo numa consulta só, nome de tabela ocupado e ordem errada). E no
  build de produção, com o SQL de verdade no PG 16 atrás do PostgREST
  simulado: 92 conferências nas rotas (os quatro perfis, a senha da própria
  pessoa, lançar e recusar, a depreciação, o estorno, a baixa, a exclusão,
  P&L, Balanço, Detalhe por conta, os dois impressos e a leitura do diário
  que falha), 10 de concorrência e volume (dois cliques simultâneos na
  depreciação; 1.400 linhas de diário com o teto de mil) e 26 nas telas,
  inclusive no celular. Três defeitos saíram daí, nenhum visível lendo: o
  plural ("3 bemns"), a coluna Situação colada na anterior e o período do
  Diário que filtrava o impresso e não a lista.
- **Todo relatório é clicável, e o detalhe é a MESMA conta, lida pelo MESMO
  leitor** (decisão do sócio, 12/2026: "todos os relatórios, TODOS,
  clicáveis"; `lib/relatorios-financeiro.ts` + `-servidor.ts`, rota
  `/api/billing/reports/detalhe`; `lib/relatorio-fornecedores.ts` +
  `-servidor.ts`, rota `/api/bookkeeping/vendors/detalhe`; `classificar1099`,
  `lancamentosDo1099` e `valorDaLinha1099` em `lib/relatorio-1099.ts`). O
  desenho é o do Balanço clicável: relatório e detalhe leem pelo leitor
  ÚNICO (nenhum `.from(` nas rotas), o detalhe é a agregação do relatório no
  subconjunto da linha, e a rota recalcula a linha e compara ANTES de
  desenhar — não bateu, 500 (`naoConfere`); a linha que saiu do relatório,
  404. A célula só vira link com `href` (`Celula`), escapado; o número da
  fatura abre `/api/billing/print`, que confere quem pode. **Acesso**: o
  detalhe do Financeiro é do sócio (`verRelatorios`, conferido antes de
  ler); o de Fornecedores e 1099, de quem abre o relatório (equipe com
  `canAccessClient`, cliente empresa pelo portal), na mesma ordem. O
  contrato não é soma: o detalhe dele mostra o "Mensal" da linha e as
  faturas que gerou (`plan_id`); o parcelamento abre a FATURA. Quatro
  defeitos que a leitura única expôs e fechou: **(1)** os seis do
  Financeiro não paginavam (o PostgREST corta em mil) e três descartavam o
  erro — `lerTudo` pagina por `id` e, se a tabela do painel não tiver `id`,
  faz UMA leitura contada e recusa quando vem menos que o contado; por isso
  o `id` só entra no `select` de tabela que comprovadamente o tem (o de
  `invoice_items` não pede: com ele, a leitura contada falharia junto);
  **(2)** o mês do recebimento era `received_at.slice(0, 7)`, UTC —
  `diaDoRecebimento`/`mesDoRecebimento` usam o dia do escritório, e data só
  com o dia não passa por fuso; **(3)** "a receber" do parcelamento era
  `(parcelas − pagas) × valor da parcela`, que ignora entrada não paga e
  pagamento parcial — `restanteDoParcelamento` é o saldo da fatura
  (`invoices!invoice_id(total, paid_total)`), no relatório e no painel;
  **(4)** o 1099 comparava `type === 'credit_card'` e o cartão do QuickBooks
  (`credit`) entrava no NEC — agora `ehCartao`. Os contratos saem do mais
  novo ao mais antigo no empate (a ordem de sempre; a paginação lê por
  `id`). Tabela larga fica em `.rolagem`: rola no celular, `overflow:
  visible` na impressão (a página não vai para o lado — antes, todo
  relatório do Financeiro ia). Fornecedores e 1099 formatam por `dinheiro`,
  o mesmo do detalhe. 64 + 63 + 78 casos em `testes/relatorios-financeiro.mts`,
  `relatorio-fornecedores.mts` e `relatorio-1099.mts` (varreduras: nenhuma
  linha abre noutro número); 17 conferências na auditoria, sabotadas de 38
  jeitos; 70 conferências no build de produção contra o PostgREST simulado
  (todos os links de todos os relatórios, 1.400 lançamentos, 1.104
  recebimentos, tabela sem `id`, leitura que falha, HTML do banco e os
  quatro perfis), mais o PDF e a largura no celular.
- **Orçamento mora no Financeiro, e quem se paga é a FATURA** (decisão do
  sócio). A aba Quotes da ficha (tabela `quotes`, link de pagamento próprio)
  saiu: o dinheiro dela entrava fora do livro — sem `invoice_payments`, sem
  conta de passagem, sem conciliar com o repasse do Stripe —, e o checkout
  dela nem passava por `sessaoComFormasDisponiveis`. O que ela fazia:
  **cálculo da declaração** pelos documentos (`lib/orcamento-automatico.ts`,
  48 casos; `/api/billing/orcamento-automatico`, só pessoa física, erro de
  consulta nunca vira preço) — e três defeitos do cálculo antigo: todo 1099
  era Schedule C (INT/DIV são Schedule B, o B é Schedule D), 1098-T/E não
  são hipoteca, 1095-B/C não pedem 8962, e `active` nulo era pulado.
  **Virar fatura** (`action: 'converter'`, chave `criar`): uma fatura por
  orçamento, conferida ANTES de criar, ligada por `converted_from`, com o
  vencimento do orçamento (ou hoje, se já passou); o status `accepted` é tentado e a recusa do CHECK (23514)
  é esperada — o vínculo é `converted_from`. **Orçamento não se cobra nem
  recebe**: `/api/billing/payments` e o QR do balcão recusam, a tela não
  oferece. O aviso do orçamento tem texto próprio (`TO` em
  `avisarClienteDaFatura`) e o portal o lista em Pagamentos → Orçamentos.
  Os abertos do módulo antigo vêm pela ponte `/api/billing/orcamentos-antigos`
  (sócio e gerente; reserva a linha antes de criar, desfaz se falhar); os
  pagos pelo link antigo só se listam (fora do livro: decisão do sócio) e o
  impresso antigo fica para o recibo. O webhook mantém `handleQuotePaid`
  para um link antigo pago depois. De passagem: PATCH/DELETE do Financeiro
  e as três entradas de recebimentos passaram a conferir `canAccessClient`
  do documento, a lista obedece a `clientesOcultos`, e Pagamentos do portal
  não diz mais "nada a pagar" quando a consulta falha.
- **Excedente de transações: franquia MENSAL, apuração ANUAL, e o
  bookkeeping só CONTA** (`lib/excedente-transacoes.ts`, 30 casos em
  `testes/excedente-transacoes.mts`). `included_transactions` é POR MÊS
  (formulário e contrato dizem isso), e a rota de excedente e a central
  comparavam com a contagem do ANO: 100/mês contra 590 no ano dava "$612,50
  a cobrar" — e o botão **Cobrar excedente** lançava isso na assinatura do
  Stripe. O conserto existia desde setembro num ramo que nunca entrou
  (`af814e1`). Franquia = mensal × meses de vigência, da PRIMEIRA COBRANÇA
  (`ancoraDeCobranca`); a contagem se recorta pela vigência; no ano corrente
  vai até o mês corrente e sai marcada `parcial`. O POST e o botão saíram:
  cobrança é faturamento (princípio 1). A auditoria recusa o POST, o Stripe
  na rota, o botão na tela e a central voltar a usar o número mensal, e
  exige o módulo nas duas rotas.
- **Cada VERBO confere quem chama, não só o arquivo.** A auditoria olhava
  se o `route.ts` tinha `getAuth` em algum lugar: o POST de
  `/api/send-invite` tinha, o GET não — e o GET entregava a lista de
  convites, com o TOKEN que cria a conta, a qualquer cliente logado no
  portal. Agora cada `GET/POST/PUT/PATCH/DELETE` exportado precisa conferir
  no próprio corpo ou chamar uma função do mesmo arquivo que confere
  (seguida em cadeia), com os comentários retirados antes. A lista de
  convites também obedece ao escopo por tipo (`podeVerEmpresas`, para
  convite sem cadastro ligado).
- **Numeração de fatura é gerada no banco** (`INV-2026-0001`), nunca no código.
- **Preço praticado fica gravado no item da fatura**; reajuste do catálogo
  (`pricing_items`) não altera fatura antiga.

## Convenções de arquivo

- **Relatório em HTML não interpola dado dentro de `<script>`.** O que vem da
  URL ou do banco vai em atributo escapado (`escaparHtml` de
  `lib/relatorio-barra.ts`) e o script é fixo. `JSON.stringify` dentro de
  script **não** protege: ele não escapa `</script>`.
- **Menu da firma é `components/FirmNav.tsx`, um só.** Os quatro layouts
  (`app/dashboard`, `app/clients`, `app/invitations`, `app/settings`) o
  usam — item novo entra lá, uma vez. É client component de propósito: com
  `<details>` nativo a sanfona do celular ficava ABERTA depois de escolher,
  porque a navegação do App Router não recarrega a página.
- **Texto de `<style>` no JSX não leva `<`, `>` nem `&`** — nem em
  comentário do CSS. O React escapa esse texto no HTML do servidor (`>` vira
  `&gt;`) e o navegador não desescapa dentro de `<style>`: o texto do servidor
  e o do cliente diferem, a hidratação falha e o React refaz a página INTEIRA
  no navegador. Era assim em toda página da firma, por dois comentários do CSS
  do menu (`(>= 1100px)`, `(< 1100px)`), e no painel, onde `.pnl-haste > div`
  era seletor inválido até o React refazer a página. Combinador de filho vira
  descendente ou classe. A auditoria lê todo `<style>{…}</style>` (literal ou
  `const` do mesmo arquivo) e âncora perdida é FALHA.
- **Todo impresso leva `META_RELATORIO` e `barraDoRelatorio`** (de
  `lib/relatorio-barra.ts`). A barra é um objeto `{ css, html }`: o `css` vai no
  `<style>` e o `html` no `<body>` — interpolada inteira, sai "[object Object]".
  Sem o viewport o celular desenha a página a ~980px e a barra sai do
  alcance. A barra tem Voltar (contextual), um
  destino FIXO (Dashboard, ou Meu portal no relatório do cliente) e
  Imprimir — o Voltar sozinho depende do histórico e de o navegador deixar
  fechar a aba.
  **O Voltar decide nesta ordem, e a ordem é a regra** (a auditoria a
  confere): veio de OUTRO relatório nesta aba (`/api/` no referrer: P&L →
  detalhe) → histórico; aba aberta pela tela (`window.opener`) → fecha, e
  a tela de origem segue como estava; aberto nesta mesma aba a partir de
  uma tela nossa → histórico; nada disso → `voltarPara`. Antes o histórico
  vinha primeiro, e depois de ir ao detalhe e voltar ao P&L o botão ficava
  MUDO (o histórico da aba tinha duas páginas, ele voltava para lugar
  nenhum — conferido com o script antigo e o novo lado a lado). E
  `voltarPara` era a central (`/dashboard/bookkeeping`) ou a tela inicial do
  Financeiro: no sistema instalado como app no celular o navegador não
  deixa fechar a aba, e o sócio caía "no menu principal". Agora é a tela
  EXATA de origem (`voltarDosRelatoriosContabeis`,
  `voltarDosRelatoriosDoFinanceiro`), na aba e no período — e por isso
  **a tela que abre relatório guarda a aba e o período na URL**
  (`lib/url-da-tela.ts`: `aba` na ficha do cliente, `vista`/`de`/`ate` no
  livro, `relatorios`/`de`/`ate` no Financeiro, `de`/`ate` no portal). Sem
  `useSearchParams` (pediria Suspense na página inteira) e sem
  `router.replace` (rola a tela): `history.replaceState` devolvendo o
  `history.state` que o roteador do Next guarda — `null` ali quebraria o
  voltar do próprio Next. O livro do caixa fica no FIM da página: aberto
  com `vista`, ele rola até si. Balanço e 1099 recebem o período da tela
  (`from`) só para a volta; no 1099 o cálculo segue no ano do fim. 28 casos
  em `testes/voltar-dos-relatorios.mts`; exercitado no build de produção
  (aba nova, detalhe e volta; aberto sem dono; mesma aba).
- **Formato voltado ao cliente vem de `lib/format.ts`** (`fmtUS`, `money`), e
  aviso ao cliente sai por `lib/avisos.ts` (e-mail com a marca, portal).
- **Botão de e-mail é UM: `botaoDeEmail` (`lib/email-botao.ts`).** O convite
  de cadastro chegava com o botão e o título da marca em BRANCO: texto branco
  sobre `linear-gradient`, que o Gmail e o Outlook descartam — branco sobre
  branco, e o cliente não achava o link para se cadastrar. O aviso padrão
  (`emailComMarca`) punha a cor sólida no próprio `<a>`, que o Outlook do
  Windows ignora: o mesmo defeito, em outro leitor. Leitor de e-mail não é
  navegador. Agora a cor vai na CÉLULA da tabela (`bgcolor` + `background-color`;
  o recuo do Outlook por `mso-padding-alt`) e o endereço vai por extenso
  embaixo, escuro sobre branco — se o botão ainda assim sumir, o link
  aparece. E-mail não usa gradiente nem `rgba`, não põe fundo em `<a>`, e os
  quatro pontos com link (convite do cliente, convite da equipe,
  `emailComMarca` — que leva "Cadastrar débito automático", "Assinar
  contrato" e a fatura — e o acesso ao portal) chamam o botão; a auditoria
  confere, sabotada nos cinco jeitos de voltar. O que vem do formulário no
  convite vai escapado. 27 casos em `testes/email-botao.mts`, com o contraste
  calculado pela fórmula da WCAG. Conferido renderizando o convite real com o
  que cada leitor descarta: antes, o botão é um espaço vazio.
- **Número que a tela mostra tem definição num módulo puro**, não na página:
  o painel (`/dashboard`) conta em `lib/painel.ts` e reaproveita o aging e a
  receita recorrente de `lib/relatorios-financeiro.ts`. Duas telas nunca
  devem calcular o mesmo indicador de jeitos diferentes.
- **Escolher o payee SUGERE a conta, não grava** (`lib/payee-contas.ts`,
  `/api/bookkeeping/payee-category`). Ao se escolher o payee numa linha sem
  conta, o sistema pegava a conta do último lançamento dele e aplicava
  sozinho. Funciona para o fornecedor que sempre cai na mesma conta e **erra
  sempre** para o que não cai — há cliente com o mesmo payee em contas
  diferentes (material numa, serviço noutra, combustível noutra). Pior: a
  última, sozinha, **esconde** que existem outras, e quem lança não tem como
  saber que precisa pensar. Agora a rota devolve TODAS as contas já usadas,
  ordenadas da mais recente para a mais antiga, com quantas vezes cada uma —
  e `variado` avisa quando é mais de uma. A tela mostra e não grava; um
  clique aceita e vai para `auto` (🔵 Reconhecidas, aguardando aprovação),
  nunca direto ao registro. É o caminho MANUAL, o do cheque, em que só vêm
  número e valor: **o automático (regra e IA na importação) não passa por
  aqui e não muda.** A rota e a tela chamam `historicoDoPayee`, a mesma
  contagem. O `ilike` do payee escapa o curinga (um payee "100%" casaria com
  tudo que começa em 100) e a consulta que falha vira erro, não "payee sem
  histórico" — dizer que não há sugestão quando há faz escolher no escuro.
  30 casos em `testes/payee-contas.mts`.
  A sugestão é uma **faixa** abaixo do campo, nunca um painel: o quadro de
  250×260 da primeira versão levava a linha de 40 a 330px e o `<select>`,
  centralizado nessa altura, subia para junto da linha DE CIMA — quem lança
  perdia de vista onde se escolhe a conta. Daí a regra: **célula que pode
  crescer pede `verticalAlign: 'top'` na linha inteira**, senão o campo foge
  do lugar. A faixa tem ✕ para fechar, e o campo da conta continua sendo o
  `<select>`, que tem todas as contas e o "➕ Criar nova categoria…".
- **Lista flutuante se posiciona por conta, não na mão** (`lib/lista-flutuante.ts`,
  `posicionarLista`). O autocomplete do payee punha a lista SEMPRE abaixo do
  campo (`top: r.bottom + 4`), com `position: fixed` e `maxHeight` fixo. Na
  **última linha** da tabela ela nascia fora da janela — e `fixed` fica preso
  à JANELA, então **rolar não traz de volta**: quem lança o cheque vê a
  sugestão pela metade, sem alcance. `fixed` é necessário (a célula tem
  `overflow` e recortaria filho posicionado), e o preço é que não sair da
  janela passa a ser conta nossa. Agora: ABAIXO é o padrão — é onde o olho
  procura —, e só vira para CIMA quando embaixo não cabe a altura pedida **e**
  em cima cabe mais (trocar de lado por qualquer sobra faria a lista pular
  enquanto se digita); a altura é limitada ao espaço real do lado escolhido,
  com piso para não virar fresta ilegível; o recuo é limitado nas duas bordas,
  senão é o mesmo defeito na horizontal. E ela se **reposiciona na rolagem**
  (`scroll` com `capture`, para pegar container interno) — sem isso ela fica
  parada enquanto a tabela rola por baixo. 28 casos em
  `testes/lista-flutuante.mts`, incluindo uma varredura do campo por toda a
  altura da janela. A auditoria recusa `\w+.bottom + N` em arquivo que use
  `getBoundingClientRect` sem passar por `posicionarLista`.
- **Linha de tabela não carrega lista grande — o custo é o PRODUTO.** A tela
  Listas → Fornecedores e clientes derrubava a aba do navegador
  (`RESULT_CODE_HUNG`, o Chrome matando o renderizador): cada linha montava um
  `<select>` com TODOS os clientes da firma. Medido em Chromium: **22,7 ms por
  mil `<option>`**, linear. São quase mil clientes e o cadastro de
  fornecedores passa dos milhares — 500 linhas já são 532 mil `<option>` e
  **~12 s** de thread principal travada; 2.000 linhas, ~48 s. O Chrome mata a
  aba muito antes. Filtrar não salvava: quem abre a tela vê tudo ANTES de
  filtrar. Duas travas, e as duas precisam existir, senão o defeito volta pelo
  outro caminho: **o seletor pesado só nasce na linha em edição** (trocar
  escopo é raro e já pede confirmação — manter mil opções em cada linha para
  um clique por mês foi o que custou a aba) e **a tabela desenha `POR_PAGINA`
  linhas por vez**, com o teto no DESENHO, nunca na busca nem na contagem.
  Depois: 161 ms. Fechar o editor no `blur` tem de ESPERAR (200 ms, o mesmo do
  autocomplete do payee): em celular o `change` às vezes chega depois do blur,
  e desmontar antes perde a escolha em silêncio.
  **Não há invariante de auditoria para isto, e é decisão, não esquecimento:**
  a forma do código corrigido — o `.map` de `<option>` dentro do `.map` da
  linha, agora sob `editandoEscopo === p.id` — é a MESMA do defeito. Uma
  conferência estrutural acusaria o conserto, e invariante que reprova código
  certo ensina a cadastrar exceção. A regra fica escrita; a conta é
  `linhas × opções`, e acima de ~50 mil `<option>` num render a aba congela.
  **Dívida medida e aberta**: `components/BookkeepingTab.tsx` tem a mesma
  forma na linha do lançamento (conta contábil + contas bancárias, ~60-80
  `<option>` por linha). O "até 8.000 linhas" que se supunha aqui nunca
  aconteceu — o PostgREST devolvia mil — e hoje a lista é POR ABA com teto
  declarado de mil (entrada "A lista do Banking é por aba", abaixo): o pior
  caso é ~70 mil `<option>`, ~1,6 s. Paginar de verdade (andar para as
  anteriores sem filtrar por ano ou conta) mexe no "selecionar tudo" e nas
  ações em lote — é decisão do sócio, não conserto de passagem.
- **A lista do Banking é por aba, com teto DECLARADO — e os números da tela
  são contados sobre tudo** (`lib/lista-de-lancamentos.ts`,
  `/api/bookkeeping/transactions`, `components/BookkeepingTab.tsx`). "O Plaid
  não carrega antes de 20/05/2025" era, em parte, a TELA: a rota pedia
  `.limit(8000)`, o PostgREST devolve MIL, e a tela tirava dessa lista cortada
  as abas, o quadro "Transações" (travado em 1000), os cartões das contas, os
  ANOS do seletor e os extratos importados. Com ~1,8 transação/dia a milésima
  mais recente cai exatamente em 20/05/2025 (reproduzido com 24 meses), e o
  ano anterior nem aparecia no seletor — vinha da própria lista cortada. Agora:
  a lista é da ABA (`grupo` → `STATUS_DO_GRUPO`, filtrada no banco), até
  `LIMITE_DA_LISTA` (mil: a página do PostgREST e o que a tabela aguenta
  desenhar), e trocar de aba recarrega; contagens, resumo e cartões saem de
  UMA leitura leve e paginada de tudo (`resumirLancamentos`); os anos vêm do
  banco (`anosEntre`, mínimo e máximo de `fiscal_year`); o "✓ Importado" dos
  extratos vem do servidor; e passar do teto vira AVISO com o total e a data
  da mais antiga na tela (`avisoDaLista`), nunca silêncio. Falha ao carregar
  tem faixa própria, que some no carregamento seguinte que dá certo — e
  consulta que falha é 500, não lista vazia. 36 casos em
  `testes/lista-de-lancamentos.mts`; dez conferências na auditoria.
- **A sincronização do Plaid não morre no meio nem recomeça do mesmo lugar**
  (`lib/plaid-paginacao.ts`, puro; `lib/plaid-sync.ts`; `/api/plaid/sync`).
  O outro lado do mesmo caso: as três conexões do cliente tinham
  `last_synced_at` UM segundo depois de criadas e nenhum outro — só a
  sincronização automática da conexão terminou, quando o Plaid ainda não
  tinha o histórico pronto; as do botão morriam no tempo da função (120 s)
  porque gravavam UMA transação por ida ao banco (250 por página), e o
  cursor só era salvo no FIM: cortada, a função não salvava nada e o clique
  seguinte recomeçava do mesmo ponto. Como o Plaid entrega as mais recentes
  primeiro, as antigas nunca chegavam. Reproduzido com o código antigo
  morto em 20 s (40 ms por ida ao banco): ~470 linhas por clique, cursor
  nulo, `last_synced_at` parado na hora da conexão — a mesma digital do
  banco real. Agora: a página inteira (500, o máximo do Plaid) vai numa
  gravação só (`upsert` com `ignoreDuplicates` e `select('id')`, que devolve
  só as que entraram — conferido no PG 16); uma linha ruim derruba o lote, e
  aí grava-se uma a uma para ISOLAR e CONTAR a recusa (o cursor passa por
  ela; perder calada era o defeito); o cursor é salvo a CADA página; cada
  rodada tem PRAZO e, acabado, para dizendo que falta (`completo: false`,
  "clique em Sincronizar de novo") — a rota divide os 90 s entre as
  conexões; o erro de mutação (`TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION`)
  recomeça da página em que a rodada começou e, se repetir, do zero
  (gravação idempotente por `plaid_tx_id`); o erro do Plaid leva o CÓDIGO
  (`erro.codigo`), que a mensagem não traz. Conexão que deu erro UMA vez
  voltava a ser ignorada para sempre (`.eq('status','active')`); agora
  entra de novo e, se o erro persistir, a frase volta. A mesma frase da
  sincronização nas duas telas (`mensagemDaSincronizacao`): o que entrou, o
  que falta baixar e o que o banco recusou. E logo depois de CONECTAR
  (`mensagemDaConexao`, caixa e portal): "✓ 0 lançamentos importados" soava
  como "não há nada" — o histórico ainda não estava pronto — e a primeira
  leitura que falhava sumia atrás do ✓; no portal a frase não manda o
  cliente clicar num botão que ele não tem nem promete sincronização
  automática, que não existe. De passagem, as regras aplicadas
  depois da sincronização gravavam em lotes de 400 ids na URL (~16 KB, onde
  o gateway recusa) e o erro só deixava de contar — lotes de 100.
  **`days_requested` se fixa ao CONECTAR**: conexão feita antes de 21/09/2026
  pediu 90 dias e não muda; daí em diante, 730 (o máximo do Plaid). E o
  banco pode entregar menos que 24 meses. 38 casos em
  `testes/plaid-paginacao.mts`; a sincronização de verdade foi exercitada
  com supabase-js contra o PostgREST simulado e um Plaid de mentira (24
  meses, linha com data inválida, mutação no meio). **Não testado daqui**: o
  Plaid de verdade (sem chave no container).
  **O primeiro clique de verdade depois disso** trouxe 3.471 transações e
  três defeitos que o simulado não tinha: "10574 reconhecidas pelas regras",
  29 "recusadas pelo banco" por `bank_tx_dedupe_idx` e o Capital One "sem
  tempo nesta". **(1) A trava de duplicidade derrubava o lote.**
  `bank_tx_dedupe_idx` (nasceu no PAINEL, não está em `sql/`) recusa duas
  linhas do mesmo cliente com a mesma data, descrição e valor; uma recusa
  derruba o `insert` INTEIRO (`on conflict (plaid_tx_id)` só cobre o próprio
  índice — conferido no PG 16), e a reserva gravava as 500 uma a uma: o
  prazo ia embora em poucas páginas e o último banco ficava sem vez. Agora
  `separarSuspeitas` lê o livro nas datas da página e separa só as que têm
  gêmea (no livro ou na própria página); o resto vai num lote e as suspeitas
  vão uma a uma — **quem decide é o banco**, a conta só evita desperdiçar o
  lote. A MESMA transação do Plaid já gravada (mesmo `plaid_tx_id`) não é
  suspeita: o `onConflict` a pula sem inserir; sem isso, sincronizar do
  começo de novo voltava a 1.512 idas para 1.500 transações (agora 25).
  **(2) A recusa da trava não é "erro técnico".** Gêmea de OUTRA origem
  (extrato, QuickBooks, à mão — `gemeaDeOutraOrigem`) é transação que JÁ
  ESTAVA no livro (`jaNoLivro`, informação); gêmea do próprio Plaid é outra
  transação IGUAL no mesmo dia (`iguais`), que a trava não deixa entrar — a
  frase avisa com até três exemplos (`MM/DD/YYYY · descrição · valor`) para
  conferir no extrato, porque se forem compras repetidas elas FALTAM no
  livro. "Avise a equipe técnica" ficou só para a recusa que não é a trava.
  **(3) As regras rodavam por banco e contavam a fila inteira.**
  `applyRulesToClient` reaplica a regra a `pending` E `auto` (o plano de
  contas pode ter mudado) e devolvia quantas gravou — com três bancos, a
  fila somada três vezes. Agora a rota aplica UMA vez, depois de todos os
  bancos (`aplicarRegras: false` por conexão), e conta só quem SAIU de não
  reconhecida (`pendentes`) — inclusive a ponta de transferência sem
  espelho, que fica sem `transfer_match_id` e é refeita a cada rodada (o
  antigo contava 3 · 1 · 1 em três rodadas; o novo, 3 · 0 · 0).
  **(4) A ordem dos bancos era fixa**: quem está há mais tempo sem
  sincronizar vai primeiro (`last_synced_at`, nulos antes), então o que
  ficou sem vez abre a rodada seguinte. Simulado com a trava: +1.490, 5 já
  no livro, 5 iguais, 0 recusas técnicas, 25 idas ao banco; regras 748 e
  depois 0 (o antigo: 1.048 e 1.048). 60 casos em
  `testes/plaid-paginacao.mts`; na auditoria, seis conferências novas e
  duas refeitas, sabotadas em 15 jeitos. A trava em si é dívida aberta
  (abaixo).
- **A escolha da regra do payee é uma só, o caminho até ela é que mudou.**
  `regraDoPayee` era chamada DENTRO do laço dos fornecedores e varria a lista
  inteira de regras a cada volta: com o teto de 5.000 dos dois lados são 25
  milhões de comparações, cada uma com `trim`/`toLowerCase`, só para abrir
  Listas → Fornecedores. `indexarRegras` monta o índice uma vez e
  `regraNoIndice` faz a MESMA escolha (a regra do próprio cliente ganha da
  geral) numa consulta. `regraDoPayee` continua existindo e delega — duas
  telas nunca devem decidir a mesma coisa de jeitos diferentes.
- **Fila do bookkeeping são dois números, não um**: `pending` (sem
  classificação) e `auto` (classificado, aguardando aprovação). Somados,
  o painel não se mexe quando a equipe classifica — foi o que aconteceu.
- **Conciliação bancária: a diferença é UMA conta, e a rota soma pelo FILTRO,
  nunca por lista de ids na URL** (`lib/conciliacao-bancaria.ts`,
  `/api/bookkeeping/reconciliation`, `components/ReconcileTab.tsx`). A tela
  mostrava "diferença ✓ 0.00" e o Concluir recusava "Ainda há diferença de
  $3635.15": a rota pedia os marcados ao banco com `.in('id', ids)` — 965
  uuids, ~36 KB de URL —, o gateway recusava, o erro era ignorado e a soma
  virava ZERO (a "diferença" era só saldo inicial menos saldo final). O
  Salvar progresso falhava do mesmo jeito (lote de 500 ids, ~18 KB) e com
  mensagem VAZIA, gravando a conciliação com a soma zerada. E o GET lia com
  `.limit(5000)`, que o PostgREST corta em mil — em ordem crescente, então
  os lançamentos mais RECENTES sumiam da lista. Reproduzido com um PostgREST
  de mentira que recusa URL grande, nos dois sentidos. Agora: tela e rota
  chamam `apurarConciliacao` (centavos); a rota lê os elegíveis da conta até
  a data, em páginas (`todasAsLinhas`), e soma os marcados ali; marcado que
  não está entre os elegíveis (apagado, devolvido à fila, outra data, já
  noutra conciliação) é RECUSADO com "carregue de novo", não somado calado;
  a marcação vai em lotes de 100 (`emLotes`, ~3,8 KB) e só depois a
  conciliação vira `completed` — falha no meio deixa em andamento, nunca
  fechada pela metade. Toda consulta confere o erro. **Regra que sai daqui:
  lista de ids em `.in()` vai na URL — com centenas de uuids, filtre pelo
  que os ids têm em comum ou mande em lotes pequenos.** 19 casos em
  `testes/conciliacao-bancaria.mts`; a auditoria tem oito conferências,
  todas sabotadas.
  **E a tela parou de CARREGAR depois disso — duas causas, nenhuma visível
  de fora.** `bank_reconciliations` nasceu no PAINEL: o histórico pedia
  `completed_at` por nome e a versão antiga ignorava o erro (histórico vazio,
  lançamentos aparecendo); conferir o erro ANTES de ler os lançamentos fez
  uma coluna que o painel não criou derrubar a tela inteira. E, lendo tudo,
  a resposta podia passar dos 4,5 MB da Vercel, que devolve uma PÁGINA de
  erro (`r.json()` estourava). Agora: leitura de `bank_reconciliations` só
  com `select('*')` (ou `id`/`client_id`), normalizada por
  `normalizarConciliacao` (data cortada em `YYYY-MM-DD`: em `timestamptz` o
  campo de data da tela ficava em branco e a rota recusava a data); a
  conciliação em andamento é UMA consulta (`conciliacaoEmAndamento`) no GET
  e no POST; o filtro "ainda não conciliado" vai NA CONSULTA (livres + os da
  em andamento, `juntarElegiveis`) — antes vinham também todos os já
  conciliados, para serem jogados fora —, só com as colunas da tela e a
  descrição cortada em 100 (`linhaParaATela`; a tela mostra 70). A rota
  CONTA antes de ler (acima de 15 mil, `422` com `mensagemDeExcesso`:
  conciliar por extrato) e confere os BYTES antes de responder — a contagem
  sozinha não basta: 15 mil linhas típicas dão 2,7 MB, 15 mil de pior caso
  4,8 MB. `maxDuration = 60`. Toda escrita passa por
  `gravarSemColunasAusentes`: coluna OPCIONAL que o painel não criou sai da
  gravação e vira AVISO na tela (rodar `sql/conciliacao-bancaria-v1.sql`);
  essencial ausente é erro. A tela lê texto antes de JSON (`pedir`) e a
  linha é `memo` com `toggle` estável — 12 mil linhas: ~350 ms → ~50 ms por
  clique, medido no build de produção. De passagem, `colunaAusente` passou a
  reconhecer o erro de GRAVAÇÃO do PostgREST (PGRST204, "Could not find the
  'x' column of 'y' in the schema cache"): só entendia o de leitura (42703),
  então o recuo da sincronização do Plaid quando faltam as colunas de saldo
  não teria disparado. **Conferido depois, em produção: a coluna NÃO
  faltava** — a migração rodou e listou as 14 colunas, todas da criação
  original (nenhuma no fim da lista, onde cai a acrescentada). A primeira
  causa estava descartada; a do volume não foi confirmada. O conserto cobre
  as duas, e a migração (testada no PG 16, com a tabela inexistente e com a
  do painel faltando colunas) deixa o schema escrito. 59 casos em
  `testes/conciliacao-bancaria.mts` naquela entrega; 14 conferências novas, todas sabotadas.
  **E a lista vazia diz POR QUÊ** (`explicacaoDaListaVazia`, `composicao` no
  GET). Na Activated Youth (80 lançamentos em 2025) a tela dizia "Nenhum
  lançamento aprovado nesta conta até a data informada" e a equipe concluiu
  que NÃO HOUVE MOVIMENTO. **O primeiro diagnóstico errou**: apontou "não
  aprovados" ou "já noutra conciliação", e a consulta em produção mostrou os
  80 aprovados e LIVRES. A causa era o PERÍODO: o histórico da conta no
  sistema começa em 05/27/2025 (o BofA entrega 18 meses ao Plaid) e a data
  final pedida era anterior — o extrato daquele mês tinha movimento que nunca
  chegou. Quatro causas dão a mesma lista vazia e pedem coisas diferentes:
  **data antes do histórico** (`primeiroDepois`: a tela diz onde ele começa e
  o recorte "até" a véspera para importar os extratos anteriores); **não
  aprovados** (🔵 Reconhecidas / 🟠 Não reconhecidas — a conciliação só usa o
  📖 Registro; a faixa amarela pequena acima da tabela dizia o contrário
  dela); **já numa conciliação concluída** — a POSTERIOR é traiçoeira:
  conciliar 12/2025 depois de 10/2026 não acha nada e o saldo inicial
  sugerido vem da de 10/2026, sem aviso; e **excluídos**. A rota conta cada
  um SÓ com a lista vazia — no caso comum, nenhuma consulta a mais — e
  contagem que falha é 500, não "0". A tela troca a frase pelo quadro com o
  caso e o que fazer; a faixa amarela fica só para a lista com itens. Na
  posterior, o caminho para dar ao Balanço o saldo daquela data é o mesmo
  saldo nos dois campos e concluir — conferido no build: fecha com 0
  lançamentos e o Balanço passa a ter o saldo. 92 casos em
  `testes/conciliacao-bancaria.mts`; uma conferência na auditoria, sabotada
  de 12 jeitos; 23 conferências no navegador, no build de produção.
- **Fatura de cartão importada entra com o sinal do LIVRO, decidido em
  código — e a conta é escolhida na TELA, nunca pelo nome que a IA leu**
  (`lib/sinal-de-cartao.ts`, `/api/bookkeeping/extract`,
  `/api/bookkeeping/import-csv`, painel "⬇️ Importar transações" do
  `BookkeepingTab`). As faturas da Discover da Activation Church (jan–mai/2025)
  entraram com os PAGAMENTOS como SAÍDA. No PDF o sinal era da IA, sob uma
  regra escrita para CONTA BANCÁRIA ("payments: NEGATIVE"), e a fatura também
  imprime o pagamento negativo: a dívida do cartão crescia a cada pagamento, o
  motor não o reconhecia (`ehPagamentoNoCartao` exige valor positivo) e ele não
  casava com a saída da conta corrente (mesmo sinal dos dois lados). E a conta
  saía do `account_hint` lido no PDF: nome diferente do cadastrado criava OUTRA
  conta (a origem provável da 8301 em dobro) e o tipo vinha de `/credit|card/`
  no nome — "Discover ...2493" virava conta corrente. No CSV, a coluna única
  "Amount" entrava como estava: emissor que imprime compra positiva (Discover,
  Amex) invertia a fatura INTEIRA; a conta nova nascia sempre `checking`; e o
  `upsert` por nome REGRAVAVA o tipo de uma conta existente.
  **A regra** (`sinaisDoCartao`, princípio 7): as linhas se dividem em
  PAGAMENTOS (o texto do motor) e o RESTO; o grupo cujo total vem ao contrário
  do livro — pagamento soma positivo, o resto negativo — é virado INTEIRO, o
  que preserva o sinal relativo dentro dele (o estorno continua oposto à
  compra; o pagamento devolvido, oposto ao pagamento). Serve para qualquer
  entrada: a impressa (os dois viram), a do livro (nada muda) e a mistura da
  regra de banco (só os pagamentos viram). Grupo vazio ou de soma zero fica
  como veio; só o resto virando com pagamento já positivo marca `conferir`
  (arquivo sem sinal: o estorno saiu como compra). No PDF de cartão a IA só
  COPIA o valor como impresso; quem põe no sinal do livro é o código.
  **A conta**: a tela pede (ou cria, dizendo o tipo), a rota confere que é do
  cliente do documento, recusa sem conta e recusa conta nova com nome de uma
  existente; a conta nova só nasce depois de a leitura dar certo. O PDF ganhou
  o recorte de período (de/até), como o CSV e o QuickBooks — a descrição do
  PDF e a do Plaid diferem e a trava de duplicidade não pega. A prévia do CSV
  se refaz quando a conta ou o tipo da conta nova muda (senão "entradas/saídas"
  da prévia discordariam do que entra). A rota de PDF lê o endereço da IA de
  `ANTHROPIC_BASE_URL` (padrão: o oficial) só para o teste apontar uma IA de
  mentira. 33 casos em `testes/sinal-de-cartao.mts`, com as linhas REAIS das
  faturas; sete conferências na auditoria, sabotadas de 11 jeitos; 36
  conferências no build de produção (PDF e CSV, IA e storage de mentira); a
  correção em SQL dos PDFs já importados testada no PG 16 (as duas convenções,
  a segunda rodada que não desfaz, a trava de conciliação, a transação única).
  **Não testado daqui**: a IA de verdade lendo o PDF de verdade (sem chave no
  container) — por isso o sinal não depende dela. **Dívida aberta**: o
  `DELETE /api/bookkeeping/transactions?documentId=` existe e a tela não o
  oferece ("Exclua-as antes de reprocessar" aponta para nada), e ele apaga
  lançamento APROVADO sem senha, motivo nem trilha (princípios 2 e 3) —
  desfazer importação é decisão do sócio.
- **Juntar duas contas bancárias é UMA função do banco, e a conta de origem
  sai das listas** (`juntar_contas_bancarias` em `sql/juntar-contas-funcao-v1.sql`,
  trilha em `sql/juntar-contas-v1.sql`, texto em `lib/juntar-contas.ts`;
  Banking → ✏️ Editar conta → "Ou juntar com outra conta"). O "mover todos os
  lançamentos para outra conta" trocava só `bank_transactions.account_id`: a
  origem ficava ATIVA, vazia e com a conciliação dela — e conciliação
  concluída é REFERÊNCIA de saldo no Balanço. A conta "movida" seguia no
  demonstrativo com o saldo do extrato conciliado, e o mesmo dinheiro somava
  de novo no destino: as duas "Bank of America 8301" da Activation Church
  continuaram no Balanço depois de "migradas". Os lançamentos que foram
  ficavam presos (`reconciliation_id`) a uma conciliação de OUTRA conta. Agora,
  numa transação: trava as duas contas na ordem do id (duas junções cruzadas
  esperam uma pela outra — testado com duas sessões), leva lançamentos E
  conciliações, desativa a origem (nunca apaga: fica no histórico, sai das
  listas e do seletor da importação) e grava a trilha. **Recusa**: origem que
  recebe do Plaid (a sincronização acha a conta pelo NOME e grava o saldo do
  banco a cada rodada — esvaziada, ela se encheria de novo; o caminho é juntar
  no sentido contrário), duas conciliações em andamento, conciliação da mesma
  data nas duas (dois saldos para o mesmo dia), destino inativo, outro
  cliente. Devolve `possiveis_duplicatas` (mesmo valor no mesmo dia nas duas):
  juntar conta em dobro é justamente quando o mesmo extrato pode ter entrado
  nas duas, com descrições que a trava do livro não pega. A função NÃO atribui
  variável por consulta, porque o pacote `colar-no-sql-editor/juntar-contas.sql`
  junta tabela e função num script só. `bank_account_audit` nasceu no PAINEL e
  a rota descartava o erro da gravação: a v1 garante as colunas, e a edição de
  nome e tipo passou a gravar a trilha ANTES e recusar quando ela falha — e
  recusa, antes dela, o nome de outra conta do mesmo cliente (o banco
  recusaria a edição, e a trilha diria que mudou; o caminho é juntar).
  Função ausente (código antes da migração) recusa citando as migrações —
  nunca cai no "mover" antigo. Testado no PG 16 (o caso real, as recusas, a
  trilha recusada desfazendo tudo, a tabela do painel com `id bigint` e
  `statement_date` timestamptz, duas sessões simultâneas, o pacote aplicado
  duas vezes); exercitado no build de produção — o Balanço ANTES mostra as
  duas contas e janeiro contado duas vezes, DEPOIS só uma, partindo da
  conciliação. 40 casos em `testes/juntar-contas.mts`; 12 conferências na
  auditoria, sabotadas de 18 jeitos. **De passagem**: o seletor de ano do
  Banking sempre tem o ano escolhido — a tela abre no ano corrente, e cliente
  sem lançamento nele via "Todos os anos" no seletor com a lista filtrando o
  ano corrente (todo janeiro, para quase todo cliente).
- **A conta da importação é ESCOLHIDA, e conta nova não repete o FINAL de
  uma existente** (`lib/final-da-conta.ts`, puro; rotas `extract`,
  `import-csv` e `import-quickbooks`; painéis do `BookkeepingTab`). A
  Activation Church ficou com TRÊS cartões 2493 e duas contas 8301: o PDF
  criava a conta pelo nome que a IA lia (até o PR #83), o CSV abria em
  "— nova conta —" e o QuickBooks em "— criar conta X —" — quem não mexia no
  seletor ganhava mais um cartão. E a única trava era o nome IDÊNTICO, que
  "Discover ...2493" passa ao lado de "Capital One Discover it ...2493".
  Agora **nenhum seletor abre em criar**: o vazio é "— escolher a conta —" e
  o Importar espera. **A conta que o nome do arquivo cita pelo final vem
  escolhida** (`contaPeloArquivo`: "…-2493.pdf" → o cartão 2493, só quando é
  UMA conta, com o aviso "confira"); no QuickBooks cada conta do relatório
  vem ligada à ativa de mesmo nome ou à ÚNICA com o mesmo final. **Conta nova
  com o mesmo final de uma ativa é recusada nas três rotas**
  (`decidirContaNova`; a tela avisa antes, com o MESMO texto, e oferece
  "Usar" a existente), a não ser que quem importa marque "É outra conta, com
  o mesmo final" — dois bancos podem dar o mesmo final; é raro, e por isso é
  um ato. Nome igual (sem diferença de maiúscula e espaço, inclusive de conta
  desativada) é recusado mesmo confirmado. O **final** é o ÚLTIMO grupo de
  EXATAMENTE 4 dígitos do nome ("12M ...5412" → 5412; "(2493) - 2" → 2493; a
  data "20251226" de um arquivo não cita conta) — não é o `digitosDaConta`
  do motor, que pergunta outra coisa (quais contas uma DESCRIÇÃO cita) e usa
  todos os grupos. Sem lookbehind na expressão: navegador antigo não o
  conhece, e a aba inteira deixaria de carregar. O Banking **aponta as contas
  ativas com o mesmo final** (`gruposComOMesmoFinal`), com o caminho: juntar.
  De passagem, três defeitos das mesmas rotas: o CSV **importava sem conta**
  (os lançamentos caíam em "Transactions Without a Bank Account" — a tela
  impedia, a rota não); o QuickBooks **aceitava o id de uma conta de OUTRO
  cliente** (e de conta desativada); e o `upsert` por nome do QuickBooks
  **regravava o TIPO** da conta existente. 42 casos em
  `testes/final-da-conta.mts`; 13 conferências na auditoria, sabotadas de 19
  jeitos; 30 conferências no build de produção (as três rotas, os três
  painéis, o aviso, e a importação do QuickBooks ligando o Discover ao cartão
  do Plaid e criando só a conta nova). **Não fecha**: a conta que o PLAID
  cria (pelo nome do banco) quando já existe a do extrato — o aviso do
  Banking a aponta e o caminho é juntar; amarrar a sincronização pela
  `plaid_account_id` é a dívida já anotada.
- **A conta citada na transferência aceita o X sozinho do Cambridge Savings,
  só conta ATIVA é destino, e a linha do Banking diz a conta de HOJE**
  (`lib/conta-citada.ts`, puro; `contaNaLinha` em `lib/lista-de-lancamentos.ts`;
  as duas cópias do motor; `components/BookkeepingTab.tsx`). "O arquivo é da
  conta final 3089, nas transações aparece 1741 e não reconhece as
  transferências" (12/2026). Três defeitos, nenhum visível de fora:
  **(1) A linha cinza embaixo da descrição era `bank_transactions.account_hint`**,
  o rótulo gravado NA IMPORTAÇÃO (no CSV, o nome digitado ao criar a conta; no
  PDF, o que a IA leu no cabeçalho; no QuickBooks, o nome da conta lá; no
  Plaid, o banco), que nada atualiza ao renomear ou juntar. A conta foi
  acertada para 3089 e cada linha seguiu dizendo "Cambridge Savings 1741". O
  motor NÃO lê esse rótulo (lê o nome e o apelido da CONTA, e a descrição) —
  ele enganava gente, não o sistema. Agora a linha é `contaNaLinha`: o nome de
  hoje (por `account_id`), só na vista de todas as contas; o rótulo antigo só
  aparece no lançamento sem conta, como pista. O rótulo continua gravado
  (proveniência); não se mostra como se fosse a conta.
  **(2) O Cambridge Savings escreve a outra ponta com UM X colado**
  ("Transfer from Excelled Group Holding, Inc X2401"), e `quatroDigitos` exigia
  `[x*•]{2,}`: nenhuma transferência desse banco era reconhecida, a conta de
  fora citada não entrava no aviso de "conta não cadastrada" e — o pior — a
  transferência interna que uma regra de texto pegava ("transfer from …")
  entrava como RECEITA. A expressão mora em `CONTA_CITADA` (36 casos em
  `testes/conta-citada.mts`, com varredura de 3.000 textos: a nova lê tudo o
  que a antiga lia, na ordem, e sem a letra x as duas são iguais); as duas
  cópias do motor têm o MESMO texto, e a auditoria compara, como faz com
  `PAGAMENTO_NO_CARTAO`. O X sozinho só vale colado aos dígitos e sem letra ou
  dígito antes ("BOX1234", "TX1234" não são conta), e só em descrição que diz
  "transfer to/from" (ou pagamento de cartão).
  **(3) Conta inativa é conta JUNTADA** (`juntar_contas_bancarias` é o único
  caminho que desativa): vazia, com o nome de antes — que muitas vezes era o
  defeito. O motor a lia, e os 4 dígitos e o nome de cartão dela empatavam
  com os da conta certa; com duas contas no mesmo final ele não decidia. As
  duas cópias leem `active` e ficam com `active !== false` (nulo conta como
  ativa). 13 casos em `testes/motor-transferencias.mts`: o MOTOR DE VERDADE
  (`applyRulesToClient`, que não importa nada) contra um banco em memória — o
  par 3089/1741, uma ponta só, o X2401 ficando com a regra, o formato antigo
  (CHK), o cheque e o cartão juntado; sabotado com a expressão antiga (6
  falhas) e sem o filtro (4); 9 casos de `contaNaLinha` em
  `testes/lista-de-lancamentos.mts`. Seis conferências na auditoria, sabotadas
  de 9 jeitos. Sem migração. **Depois de publicar**, "📐 Aplicar regras" reprocessa
  `pending` e `auto`; o que já está no Registro (`approved`) não muda — a
  transferência interna aprovada como receita se corrige à mão. **Não cobre**:
  outras máscaras (um "*" só, "CK 1234") — sem exemplo real, não entram.
  **Não testado daqui**: os dados de produção (se a 3089 foi renomeada ou
  recebeu uma conta juntada; quais transferências estão como receita).
- **UTF-8 sem BOM, sempre.** O projeto já sofreu com acentos corrompidos
  (o "ã" virando "A" com til mais "£") por arquivos copiados de ZIP e
  editados no Windows. A
  auditoria falha se encontrar isso. Se um editor no Windows for usado, salve
  como "UTF-8" (não "UTF-8 with BOM").
- Não versionar `.bak` (o `.gitignore` já barra). Os dois que existiam eram
  lixo histórico e foram removidos.
- Rotas de API: `app/api/<módulo>/<recurso>/route.ts`, com comentário de
  cabeçalho listando os verbos e quem pode chamar.
- Chaves e segredos só em variáveis de ambiente (ver `.env.example`); nunca no
  código nem em SQL.
- Stripe: `apiVersion: '2026-06-24.dahlia' as Stripe.LatestApiVersion` em
  todas as instâncias.
- Anthropic: SDK `@anthropic-ai/sdk` 0.27.3; modelo definido por rota.
  Uso da IA é apoio à classificação e ao chat do portal — nunca decide
  transferência, cartão ou valores.

## Onde as coisas ficam

```
app/dashboard/       área da equipe (clientes, bookkeeping, financeiro, agenda, atendimento)
app/portal/          área do cliente
app/api/bookkeeping/ importação (Plaid, CSV, PDF, QuickBooks), regras, relatórios, conciliação
app/api/billing/     faturas, pagamentos, Stripe, impressão, parcelamento, contratos, relatórios (só owner)
app/api/signatures/  DocuSign (contrato, 8879, diagnóstico)
app/api/portal/      rotas do cliente: billing (pagar), plan-checkout (débito), contract-sign/return (assinar)
app/api/stripe/webhook   entrada única dos eventos de pagamento
app/api/whatsapp/    webhook, fila, conversa, bot
app/api/sms/webhook  STOP/START e SMS recebidos (Twilio)
app/api/cron/        rotinas da Vercel (aviso de cobrança 3 dias antes; fatura dos contratos)
components/          BookkeepingTab, ContratoItens, ReconcileTab, SignaturesTab…
lib/                 motor de regras, permissões, SMS, contrato, integrações
sql/ e *.sql         migrações rodadas à mão no SQL Editor do Supabase (idempotentes)
middleware.ts        controle de acesso por rota
```

## Dívida conhecida (decidir antes de "corrigir")

- **Contrato recorrente, o que ficou de fora de propósito:** a franquia do
  bookkeeping (transações incluídas e excedente) não se edita — é termo do
  contrato, encerrar e criar outro; e parcelamento ANTIGO, sem fatura (do
  módulo de orçamentos que saiu), que já começou a cobrar não se cancela pelo
  sistema — não há fatura onde o saldo fique em aberto. A proposta antiga que
  nunca começou se desfaz em Financeiro → Parcelamentos, **depois de
  perguntar ao Stripe**: com o agendamento travado (até 10/2026), o plano com
  a entrada PAGA tinha cara de proposta, e desistir dizia ao cliente que nada
  foi cobrado. Achou a entrada paga, registra `entry_paid_at` e recusa: o
  caminho é "Conferir pagamento e agendar", que também aparece para o antigo.
  Entrada que VOLTOU (devolvida ou contestada, `entradaQueVoltou`) não está
  com a firma: aí a desistência segue — o agendar recusa entrada devolvida, e
  recusar aqui também deixaria o plano sem saída —, mas o aviso ao cliente não
  diz que "nada foi cobrado".
- **Aceite por clique, o que ficou para depois** (decisão do sócio): a
  aprovação por UM clique no e-mail da cobrança avulsa em conta bancária
  (hoje a conta guardada é recusada no Receber com o caminho do link de
  pagamento); e a redação dos textos de `lib/texto-de-aceite.ts`,
  que precisa da revisão jurídica do sócio — mudou a redação, muda a VERSÃO.
  Envelope do DocuSign de contrato recorrente que já estava pendente segue
  válido lá: anular no DocuSign, senão o cliente assina um documento que o
  sistema não lê mais.
- **O webhook do WhatsApp não está na lista pública do middleware** (achado
  em 12/2026, ao travar as listas públicas na auditoria). `LEIA-ME-atendimento-whatsapp.md`
  manda configurar na Twilio `…/api/whatsapp/webhook`, mas `API_PUBLIC` não
  o tem: sem sessão, o middleware responde 401 antes de a rota rodar — a
  mensagem do cliente não entra, e a assinatura da Twilio nem chega a ser
  conferida. Não está na lista desde o primeiro commit visível do
  middleware (o histórico do clone é parcial). Conferir na Twilio
  (Monitor → Logs → Errors, erro 11200) se o WhatsApp está em uso. O
  conserto é uma linha em `API_PUBLIC` e outra em `PUBLICAS_ESPERADAS` da
  auditoria (a rota valida `X-Twilio-Signature`, como a do SMS) — decisão do
  sócio, porque liga o atendimento recebido e o robô.
- **A trava de duplicidade do livro não aceita duas transações iguais no
  mesmo dia** (`bank_tx_dedupe_idx`: mesmo cliente, data, descrição e valor)
  — e duas compras iguais no mesmo dia EXISTEM (pedágio, café, duas cobranças
  do mesmo fornecedor). Nasceu no painel para reimportar o mesmo extrato não
  duplicar, e os três importadores contam com ela
  (`onConflict: 'client_id,tx_date,description,amount'`): no CSV, PDF e
  QuickBooks a segunda linha igual do mesmo extrato some **calada**; no Plaid
  ela é recusada e a frase avisa com exemplo. A definição exata não está no
  repositório — conferir com `select indexdef from pg_indexes where indexname
  = 'bank_tx_dedupe_idx'` antes de mexer. Tornar o índice parcial
  (`where plaid_tx_id is null`) NÃO serve: `on conflict` não infere índice
  parcial (o mesmo defeito do `payment_id`) e os três importadores parariam.
  O caminho que fecha os dois lados é uma coluna de OCORRÊNCIA na chave (a
  1ª, a 2ª igual do dia): reimportar o mesmo extrato continua idempotente e
  a segunda compra entra — migração, os três importadores e o Plaid. Decisão
  do sócio. As recusadas até lá voltam com uma sincronização do começo
  (cursor apagado): a gravação é idempotente pelo `plaid_tx_id`.
- **"Incluir lançamento" da Conciliação nunca funcionou** (achado em
  11/2026, ao testar o lançamento manual). `components/ReconcileTab.tsx`
  manda o pedido a `/api/bookkeeping/manual-entry` SEM `password`, e a rota
  exige a senha (princípio 3): a resposta é sempre "Confirme com a sua senha
  para lançar manualmente.", e o quadro não tem onde digitá-la. O lançamento
  manual só funciona pelo Banking, que pede a senha. O conserto é o campo de
  senha no quadro da conciliação — e decidir se pede também o motivo, como o
  princípio 3 manda e a rota ainda não pede.
- **Renomear uma conta que vem do Plaid cria OUTRA na sincronização
  seguinte.** `lib/plaid-sync.ts` acha a conta pelo NOME (`upsert` com
  `onConflict: 'client_id,name'`, o nome sendo "<instituição> <conta>
  ...<final>") e regrava nome e tipo a cada rodada: renomeada pela tela, a
  conta deixa de receber, e a próxima sincronização cria uma com o nome do
  banco — é como nasce uma conta em dobro. Trocar o tipo (o CD do BofA vem
  como `checking`) é desfeito em silêncio na rodada seguinte. O conserto que
  fecha os dois é amarrar pela `plaid_account_id` (coluna nova, migração, a
  sincronização e o caminho de quem já está conectado); a trava provisória é
  recusar renomear conta do Plaid. Decisão do sócio.
- **Recebimento com data só de dia cairia no dia anterior**
  (`/api/billing/payments`, POST): `received_at` é
  `new Date(b.receivedAt).toISOString()`, e `'2026-03-31'` vira meia-noite
  UTC — 20h do dia 30 em Malden, o mês errado no relatório. Latente: nenhuma
  tela manda `receivedAt` (conferido em 12/2026). Quem passar a mandar
  converte pelo dia do escritório (`lib/dia-da-firma.ts`).
- **`clientesOcultos` lê as empresas sem paginar** (`lib/api-auth.ts`,
  `.from('clients').select('id').eq('type', 'business')`): o PostgREST
  devolve MIL, então acima de mil empresas o excedente deixaria de ser
  escondido de quem não pode abrir empresa — em toda lista que usa o funil.
  Latente (a carteira inteira tem perto de mil cadastros; achado em 12/2026,
  ao revisar os alertas). O conserto é `todasAsLinhas`, num commit próprio:
  o funil é usado por dezenas de rotas.
- **W-9, o que ficou para depois:** conferir nome e número com o IRS (TIN
  Matching, no e-Services, com cadastro da firma) antes de enviar o 1099; o
  selo do W-9 na lista de Payees (hoje a situação aparece no 1099 e na tela do
  prestador); o envio do 1099 ao IRS (e-file) a partir do W-9 guardado; e a
  comparação palavra a palavra da folha com o PDF oficial do IRS — mudou o
  texto da certificação, muda `VERSAO_DO_TEXTO_W9`. **Renomear o prestador
  deixa o W-9 para trás**: a chave é o nome no livro, e Listas → Fornecedores
  renomeia os lançamentos; depois disso o 1099 volta a dizer "No W-9 on file"
  (o W-9 continua guardado, sem ligação). E a renomeação não confere o erro do
  banco, então pode ficar pela metade sem aviso. Conserto proposto: a
  renomeação registra que o nome antigo e o novo são a mesma pessoa, e sócio
  ou gerente liga o W-9 à mão, com senha e motivo — decisão do sócio. **A
  assinatura eletrônica do prestador saiu com o link**: hoje a certificação é
  o papel assinado; trazê-la de volta é outro fluxo, com a página pública.
- **Razão geral, o que ficou de fora de propósito:** o relatório **General
  Ledger** completo (todas as contas, todos os movimentos, com saldo
  corrido) — o diário e o Detalhe por conta cobrem o caso da depreciação, e o
  GL é o passo seguinte; **trava de período** (não há data de fechamento no
  sistema: o estorno e o lançamento manual mexem em ano já declarado, com
  senha e motivo, como o resto do livro); e o **MACRS**, de propósito (o
  valor da declaração por ano). O "Incluir lançamento" da Conciliação segue
  sendo o lançamento MANUAL com banco (`manual-entry`), não o diário.
- Avisos de lint `react-hooks/exhaustive-deps` e `no-img-element`: conhecidos,
  não bloqueiam.
- **Consulta de faturas além do dia** (`lib/escopo-faturas.ts`,
  `/api/billing/consulta`), três pontos para o sócio decidir:
  **(a)** o assistente digita **e-mail e senha do gerente** na máquina dele —
  o mesmo modelo que o recebimento ABANDONOU pelo código ditado
  (`lib/codigo-autorizacao.ts`): senha de terceiro em máquina alheia e o
  limite de login do Supabase por IP na temporada. **(b)** uma liberação
  abre a carteira INTEIRA por 30 minutos — qualquer período, qualquer
  emissor —; o `pedido` é gravado, mas não restringe nada. **(c)** o rastro
  é da LIBERAÇÃO, não da consulta: não fica registrado o que foi visto, e
  quem tem `verTodasFaturas` não deixa linha nenhuma. Também: pelo `?id=`
  a pessoa abre fatura PRÓPRIA de qualquer dia, sem autorização — a lista
  e o id não aplicam o mesmo corte de data.
  **(d) O gerente é ilimitado na prática** (achado em 12/2026, ao testar a
  aba Parcelamentos): `padraoDoNivel` dá `verTodasFaturas` ao gerente POR
  NÍVEL (`lib/permissoes.ts`, desde 09/2026), e `decidirConsulta` deixa
  passar quem a tem — contra a decisão de 10/2026 de que só o sócio é
  ilimitado. Cada teste passa sozinho e eles se contradizem:
  `testes/permissoes.mts` exige "gerente vê todas as faturas";
  `testes/escopo-faturas.mts` monta o gerente com `verTodas: false` ("tratado
  como qualquer um"). O commit do escopo não mexeu em `permissoes.ts`.
  Decidir: o texto segue o código (o gerente vê tudo por nível) ou o código
  segue o texto (`verTodasFaturas: nivel === 'owner'`, e o gerente abre a
  janela com a própria senha) — o segundo tira acesso dos gerentes no dia em
  que subir. **(e)** `concessoesDe` (`lib/staff-perms.ts`) engole o erro da
  leitura (`if (error || !data) return {}`): uma concessão NEGATIVA (tirar
  `receber` ou `verTodasFaturas` de um gerente) some quando a consulta falha,
  e a pessoa volta a ter o que o nível dá.

## Como trabalhar aqui

- Leia `ESPECIFICACAO.md` antes de mudar regra de negócio. Se a mudança pedida
  contraria um princípio da seção 2, diga isso antes de implementar.
- Ao concluir: `npm run typecheck && npm run lint && npm run auditoria &&
  npm run testes`, e só então commit. Mensagem de commit em português, no imperativo curto, como o
  histórico já faz.
- Migração de banco: arquivo SQL novo em `sql/`, idempotente, com bloco de
  conferência no fim (padrão de `sql/whatsapp-atendimento-v1.sql`). Ela **não**
  roda no deploy: aplica-se com `npm run migrar -- sql/<arquivo>.sql` (que
  anota em `public.schema_migrations`) ou à mão no SQL Editor — e nesse caso
  `npm run migrar -- --registrar sql/<arquivo>.sql` anota que foi feito.
  **A chave do livro é o CAMINHO, não o nome**: `sql/painel-v1.sql`, nunca
  `painel-v1.sql` (`migrar.mjs` monta `sql/${f}` para consultar). Registro
  feito com o nome curto vira uma linha que ninguém encontra, e `--pendentes`
  segue dizendo PENDENTE — alguém roda a migração de novo.
  A entrega sempre diz qual migração precisa rodar.
  **Do celular (ou de qualquer lugar), a migração roda pelo GitHub:**
  Actions → *Migrações do banco* → Run workflow, com `acao = listar` (só
  mostra) ou `acao = aplicar`. Nunca roda sozinho no push: migração é ato
  consciente, como enviar documento ao cliente.
  **São DOIS caminhos de credencial, e basta um** (`escolherExecutor` em
  `migrar.mjs`). O recomendado é o **token**: `SUPABASE_ACCESS_TOKEN` +
  `SUPABASE_PROJECT_REF`, que vai pela API de gestão por HTTPS e não tem
  cadeia para digitar errado, senha para escapar nem IPv6 para dar
  `network unreachable` — os três defeitos que já custaram tempo aqui. O
  token tem de ser **escopado** (começa com `sbp_fc`), com a permissão
  **Database** em **Read-write** (é ela que libera o endpoint *Run a query*,
  que é o que `viaApi` chama) e **escopado a ESTE projeto**; token clássico
  carrega a conta inteira, toda organização e todo projeto, inclusive os
  criados depois. **Token expira**: no dia da data o job para, sem aviso
  antes. O outro caminho é `SUPABASE_DB_URL` com a cadeia do **Session
  pooler** — o runner do GitHub só tem IPv4 e a conexão direta de muitos
  projetos hoje é só IPv6.
  **Com os dois definidos o psql VENCE e o token nem é tentado** — quem
  acabou de criar um token e vê o job falhar na cadeia antiga não tem como
  adivinhar isso, então `--credencial` diz em voz alta qual vai ser usado.
  Para ir pela API, apague o secret `SUPABASE_DB_URL`.
  **Passo que roda `migrar.mjs` leva as QUATRO variáveis.** Esquecer uma não
  quebra: o passo troca de caminho no meio do job, ou fica sem credencial —
  `--pendentes` diria uma coisa e `aplicar` outra, aplicando migração em
  produção. A auditoria confere os quatro passos, e **âncora perdida é
  FALHA** (nenhum passo encontrado = não está conferindo nada). Ela tira os
  COMENTÁRIOS antes de casar: o cabeçalho do workflow explica o `migrar.mjs`,
  a explicação cai dentro do passo seguinte, e a primeira versão acusou dois
  "passos" que eram só comentário.
  **Por que NÃO é um botão dentro do sistema:** a ideia era uma tela em
  Settings chamando `aplicar_sql(text)` no banco. Isso é execução de SQL
  arbitrário exposta por HTTP — mesmo travada no `service_role` e mesmo
  recebendo só nome de arquivo, a FUNÇÃO é genérica e passa a existir para
  sempre. Num sistema com dado de imposto de quase mil pessoas, não vale o
  atalho. No GitHub a credencial fica em Secrets, é usada só pelo job e o
  sistema publicado não ganha porta nenhuma.
  **`SUPABASE_DB_URL` que não é URI faz o psql procurar um Postgres LOCAL.**
  A primeira execução do workflow falhou com
  `connection to server on socket "/var/run/postgresql/.s.PGSQL.5432" failed`
  **com o secret gravado**: o psql aceita, no primeiro argumento, ou uma URI
  ou um NOME DE BANCO — e qualquer texto sem `postgresql://` ele entende como
  nome de banco. O erro fala de socket, o defeito é o formato do texto, e
  ninguém liga uma coisa à outra. E o texto errado é fácil de colar: o botão
  do Supabase copia a LINHA DE COMANDO inteira (`psql "postgresql://…"`).
  `scripts/credencial-postgres.mjs` limpa o que dá (o `psql` na frente,
  aspas, aspas curvas do teclado, espaços) e RECUSA o resto explicando;
  `--credencial` roda isso no passo da credencial do workflow, para o defeito
  aparecer onde se procura por ele. A mensagem **nunca imprime a cadeia, nem
  em pedaço**: isso vai para log de CI, `usuario:senha@host` põe a senha nos
  primeiros caracteres, e o GitHub só mascara o secret INTEIRO — um trecho
  passa limpo.
  **Senha com `@` (ou `#`, `?`, `/`, `%`) dentro da URI não funciona.**
  Conferido no PostgreSQL 16, com psql de verdade: o libpq corta no
  **PRIMEIRO** `@`, então `ab@cd` faz o servidor virar `cd@host` e o erro sai
  como `could not translate host name` — que não fala de senha nenhuma. E o
  `new URL` do Node corta no ÚLTIMO, ou seja, os dois discordam: não dá para
  usar o parser do Node como juiz. Duas saídas, as duas atendidas: codificar
  (`@`→`%40`, `:`→`%3A`, `/`→`%2F`, `?`→`%3F`, `#`→`%23`, `%`→`%25`) ou —
  melhor — o secret **`SUPABASE_DB_PASSWORD`** com a senha CRUA e a URI sem
  senha, que vai por `PGPASSWORD` e não passa por parser nenhum.
  **Exemplo que parece colável é colado.** A instrução trazia
  `postgresql://postgres.SEUREF:SENHA@…` como modelo e o modelo foi colado: o
  pooler respondeu `FATAL: (ENOTFOUND) tenant/user postgres.SEUREF not
  found` — exato e inútil para quem não vive nisso, e só depois de uma
  viagem ao servidor. Agora texto de exemplo (`SEUREF`, `SENHA`, `<…>`,
  `[…]`) é recusado ANTES de conectar, e `pistaDoErroDoPsql` traduz as
  recusas do servidor (usuário, senha, IPv6, host, banco) para o que se faz
  a respeito. A trava do exemplo fica **antes** do atalho da senha separada:
  a primeira versão ficou depois e não rodava justamente no caminho
  recomendado — a auditoria confere a ORDEM, não a presença.
  **Cadeia de OUTRO projeto Supabase é recusada.** Apareceram duas na mesma
  semana (dois projetos do mesmo dono); a errada só não passou porque o
  usuário ainda era texto de exemplo. Migração no banco errado **não tem
  desfazer**: cria as tabelas num projeto que ninguém olha e deixa o certo
  sem elas. `conferirProjeto` compara o ref da cadeia (`postgres.<ref>` no
  pooler, `db.<ref>.supabase.co` na direta) com o de
  `NEXT_PUBLIC_SUPABASE_URL` em **`.env.example`** — que está versionado e
  não é segredo, só diz QUAL projeto é o desta aplicação. Sem base de
  comparação não se inventa recusa, e `MIGRAR_OUTRO_PROJETO=1` libera de
  propósito (cópia de teste). **A trava vale nos DOIS caminhos**: a primeira
  versão só cobria o psql, e pela API de gestão um `SUPABASE_PROJECT_REF` de
  outro projeto passava direto — meia trava é pior que nenhuma, porque quem
  confia nela para de conferir. 64 casos em `testes/credencial-postgres.mts`.
  **`new URL(...).pathname` não vira caminho de arquivo no Windows.** Ele
  devolve `/C:/Users/…` — com a barra na frente — e o `join` monta
  `C:\C:\Users\…`; o erro real foi
  `ENOENT: scandir 'C:\C:\…\sql'`. Nunca apareceu antes porque o script só
  tinha rodado em Linux (este container e o runner do GitHub). O conversor
  correto é `fileURLToPath`, e a auditoria recusa o padrão antigo —
  procurando a EXPRESSÃO no código, não a palavra no arquivo: a primeira
  versão dispensava quem mencionasse `fileURLToPath` em qualquer lugar, e o
  próprio comentário que explica o defeito menciona.
  **`process.exit` com conexão HTTP aberta aborta o Node no Windows**
  (`Assertion failed: !(handle->flags & UV_HANDLE_CLOSING), src\win\async.c`):
  o diagnóstico aparece e o usuário leva um crash em cima. Onde já houve
  rede, marca-se `process.exitCode` e deixa-se o Node fechar o que abriu — o
  código de saída continua 1, que é o que o workflow lê.
  **Uma armadilha de regex que já custou três invariantes nesta sessão:**
  `[^)]*` NÃO atravessa o parêntese de um argumento como `(e.message || e)`
  ou `(l: any)`, então o padrão nunca casa e a invariante passa sempre. Use
  `[\s\S]{0,N}?`. Invariante nova só vale depois de falhar com o defeito
  reintroduzido.
  **A ordem de aplicação é DECLARADA, não alfabética**
  (`scripts/ordem-das-migracoes.mjs`, `DEPENDE_DE`). `readdirSync().sort()`
  parecia inofensivo e está **invertido em dois casos reais**:
  `codigo-de-autorizacao-funcao-v1` vinha antes de `codigo-de-autorizacao-v1`
  (`'f' < 'v'` — a FUNÇÃO antes da TABELA que ela consome) e
  `recebimento-seguro-v1` antes de `status-da-fatura-v2` (`'r' < 's'`, e o
  cabeçalho do próprio arquivo diz que roda depois). Enquanto as duas
  estavam aplicadas ninguém viu; voltaram a aparecer juntas como PENDENTE e
  `aplicar` rodaria na ordem errada. A ordenação é **estável** (quem não
  depende de ninguém não embaralha) e **recusa** quando a dependência não
  está aplicada nem na lista — ela pode estar em "MUDOU DEPOIS DE APLICADO",
  que fica fora do automático de propósito, e aplicar a dependente torcendo
  é o erro que isto existe para impedir. Ciclo na declaração **acusa** em vez
  de travar. Dependência é declarada, nunca adivinhada lendo o SQL: errar
  para o lado de "achei que não dependia" é o defeito original. 24 casos em
  `testes/ordem-das-migracoes.mts`; a auditoria recusa declaração que aponte
  para arquivo inexistente (some em silêncio num rename e a ordem volta à
  alfabética) e recusa o mapa vazio.
  **"Aplicada", para quem depende, é um `Set` dos caminhos em estado ok**
  (`aplicadasParaDependencia` de `scripts/livro-de-migracoes.mjs`). O livro é
  um `Map`, e a ordenação aceitava "Set ou objeto": com o `Map`,
  `aplicados[x]` dava sempre `undefined` e TODA dependência de migração já
  aplicada parecia faltar. Ficou latente de 01/10 até a primeira dependência
  desse tipo (`equipe-unica-v1 → papel-no-app-metadata-v1`): o `--pendentes`
  do GitHub recusou com exit 3, dizendo que a dependência "não está aplicada
  nem na lista" três linhas abaixo de listá-la como ok. Os testes passavam
  porque usavam `Set` — o defeito era a LIGAÇÃO entre os dois módulos, e é
  ela que o teste exercita agora (pelo `lerLivro` de verdade). A ordenação
  recusa em voz alta o que não for `Set`; "mudou depois de aplicado" e linha
  torta não contam como aplicada, de propósito.
  **O livro tem três jeitos de estar torto, e os três faziam migração
  APLICADA parecer NUNCA APLICADA** — o lado que leva a rodar de novo em
  produção (`scripts/livro-de-migracoes.mjs`, puro e com teste). O leitor
  exigia `[0-9a-f]{64}`, então **linha com sha em branco sumia do mapa** e
  era anunciada como PENDENTE (`sql/permissoes-por-pessoa-v3.sql`, no banco
  real). E **nome curto ficava invisível**: a chave é o CAMINHO, quatro
  linhas foram gravadas como `x.sql`, ninguém consulta por essa chave, e as
  quatro apareciam como PENDENTE. Agora são estados próprios —
  `REGISTRO SEM SHA` e `REGISTRADA COM NOME CURTO` —, ficam **fora do
  automático** (o arquivo muito provavelmente já está no banco; reaplicar é
  o risco, esperar não é) e o relato imprime **o `update` que arruma cada
  linha**. O conserto do nome curto **renomeia e só**: a primeira versão
  gravava o sha atual junto, e isso APAGA um sinal verdadeiro —
  `permissoes-por-pessoa-v1` está no livro com `90a85f0af77f` e no disco com
  `0bfe8dd357b4`, porque o arquivo foi editado **seis dias depois** de
  aplicado; sobrescrever viraria um "ok" falso. Mantendo o sha gravado, o
  próximo `--pendentes` diz a verdade e quem decide é gente. No sha vazio não
  há o que preservar, então preencher é uma **afirmação** ("o que está no
  repositório é o que rodou") — confira a data do arquivo contra a de
  aplicação antes de colar. É a regra da casa outra vez: linha malformada não pode virar
  "não existe", como consulta que falha não pode virar lista vazia.
  `--pendentes --so-nomes` devolve só os caminhos, para o workflow consumir;
  ele lista apenas **PENDENTE**.
  **E sai NUA: diagnóstico vai para o stderr.** O workflow faz
  `PENDENTES=$(… --so-nomes)` e passa CADA LINHA adiante como nome de
  arquivo — `Conexão: psql` ia por `console.log` e viraria duas "migrações"
  inexistentes. Nunca apareceu porque o `aplicar` automático nunca tinha
  chegado ao fim; o defeito esperava o primeiro clique no botão. A auditoria
  recusa a linha por `console.log`, e **âncora perdida é FALHA**.
  Corolário do mesmo caso: **relato antes de recusa**. A recusa por
  dependência sai com `exit(3)`, e na primeira versão ela engolia justamente
  o `update` que a pessoa precisava para decidir. "MUDOU DEPOIS DE APLICADO" (arquivo editado
  depois de rodar — aconteceu com a conferência da `permissoes-por-pessoa-v1`)
  aparece no relato e fica FORA do automático: pode ser inofensivo, pode não
  ser, e quem decide é gente.
  **Sem psql e sem token, sobra o SQL Editor — e aí vai UM arquivo só.**
  `scripts/juntar-para-colar.mjs` gera
  `colar-no-sql-editor/caixa-completo.sql`: as migrações na ORDEM, a RLS do
  livro ligada pelo próprio arquivo (senão o detector do SQL Editor
  reescreve) e, no fim, o `insert` em `schema_migrations` com o **mesmo
  sha256** que `migrar.mjs` calcula — sem isso a migração aplicada à mão fica
  PENDENTE para sempre e alguém roda de novo. O arquivo fica **fora de
  `sql/`**, senão viraria mais uma migração pendente. É uma CÓPIA, e cópia
  que envelhece em silêncio é pior que cópia nenhuma: a auditoria regera em
  memória e compara — **todo** arquivo de `colar-no-sql-editor/` que traga
  a marca do gerador, a partir da linha `-- Origem:` dele (antes só o do
  caixa, com a lista escrita à mão; o segundo pacote chegou a ser commitado
  com a mensagem dizendo que a auditoria o conferia, e ela não conferia), e
  confere também a ORDEM dentro dele contra `DEPENDE_DE`. Sem nenhum pacote
  gerado, ou pacote sem `-- Origem:`, é FALHA: âncora perdida.
  **Pacote de migrações não mora em `sql/`.** `pendentes-parte-2.sql`
  embalava SEIS migrações (`status-da-fatura-v2`, `permissoes-por-pessoa-v4`,
  `pricing-items-ativo-v1`, `codigo-de-autorizacao-funcao-v1`,
  `recebimento-seguro-v1`, `rls-tabelas-expostas-v1`) para colar de uma vez.
  Dentro de `sql/` isso vira mais uma PENDENTE no livro **e** faz o `aplicar`
  rodar o pacote E as seis individuais. Mesma razão pela qual
  `colar-no-sql-editor/` fica fora de `sql/`; foi para lá. A auditoria conta
  **cabeçalho embutido**, não menção: quantas outras migrações têm a primeira
  linha delas (`-- sql/x.sql`) dentro deste arquivo. A primeira versão contava
  menções e deu falso positivo — `rls-tabelas-expostas-v1` cita três irmãs em
  comentário e é legítima. Pelo cabeçalho: o pacote marca 7, a maior legítima
  marca 1. Sem cabeçalho padronizado, **falha** em vez de passar.
  **O SQL Editor do Supabase reescreve o script — e a causa não é a que
  parecia.** Ele tem um detector de "tabela criada sem RLS" e, quando acha
  uma, reescreve o script para acrescentar `enable row level security`. Esse
  detector é de SQL puro: **uma consulta que atribui a uma variável de
  plpgsql (`select … into <var>`) é lida como o `SELECT … INTO <tabela>`**, e
  ele conclui que a migração criou uma tabela com o nome da VARIÁVEL. Ao
  reescrever, corta um bloco no meio e o erro que sai é `unterminated
  dollar-quoted string` numa linha sem defeito nenhum. Ele mostra o que
  inventou: `ALTER TABLE achado`, `ALTER TABLE t`, `ALTER TABLE i`… — os
  nomes das variáveis. Por isso, **arquivo que cria tabela: (a) liga a RLS
  ele mesmo, para o detector não ter o que acrescentar; (b) não atribui
  variável por consulta — subconsulta dentro do `if` resolve; (c) não define
  função, que vai para arquivo próprio.** É o caso de
  `sql/codigo-de-autorizacao-v1.sql` (a tabela) e
  `sql/codigo-de-autorizacao-funcao-v1.sql` (o consumo), nessa ordem. A
  auditoria recusa as três coisas.
  A teoria anterior — de que o problema era a tag nomeada (`$function$`) —
  **estava errada**: o arquivo quebrou de novo usando só `$$`. E fica um
  ponto sem explicação: `sql/permissoes-por-pessoa-v1.sql` e
  `sql/whatsapp-atendimento-v1.sql` têm as duas coisas e rodaram. O mais
  provável é que o aviso de RLS daquelas vezes não tenha sido aceito — a
  reescrita depende de um clique. Como o clique não está na nossa mão, é o
  arquivo que não pode dar margem: a conferência da `permissoes-v1` foi
  reescrita sem atribuição (a migração já aplicada não mudou o que FAZ), e a
  `whatsapp-v1` é exceção nomeada na auditoria porque ali a variável é
  necessária — ela monta SQL dinâmico.
