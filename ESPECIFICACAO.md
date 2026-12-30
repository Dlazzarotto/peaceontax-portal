# Peace on Tax OS — Especificação do Sistema

**Documento vivo** · Atualizado em 3 de setembro de 2026

---

## 1. O que é

Sistema próprio da **Peace on Tax Corp** para operar uma firma de contabilidade e impostos: relacionamento com o cliente, escrituração contábil (bookkeeping), contratos, cobrança e comunicação — substituindo a combinação de QuickBooks, planilhas e conversas soltas por WhatsApp.

**Quem usa:** a equipe da firma (sócio, gerente, assistente) e os próprios clientes, cada um com sua área.

**Onde roda:** Next.js 14 na Vercel · banco Supabase (PostgreSQL) · repositório no GitHub, com publicação automática a cada `git push`.

---

## 2. Princípios que orientam as decisões

Estes princípios foram estabelecidos ao longo da construção e explicam por que o sistema é como é:

1. **Quem emite não dá baixa.** Separação de funções no financeiro — o assistente emite fatura, mas não registra pagamento.
2. **Nada se apaga sem rastro.** Cancelar preserva o documento; apagar é exceção restrita e bloqueada quando há dinheiro envolvido.
3. **Toda ação sensível pede senha e motivo.** Editar fatura, estornar pagamento, lançar manualmente, alterar conta bancária.
4. **O cliente é da firma, não da pessoa.** Comunicação sai como Peace on Tax; a autoria fica registrada por dentro.
5. **Documento que sai leva a marca.** Logo, endereço e contato em contrato, fatura, orçamento e relatórios da firma. Exceção (decisão do sócio, 11/2026): os demonstrativos contábeis do cliente — Balanço e DRE (P&L) — são documentos DO CLIENTE. Saem no formato do QuickBooks, com a empresa dele no topo, e a Peace on Tax vai só no rodapé, em letra pequena e sem logo.
6. **Consentimento é prova, não formalidade.** Autorização de cobrança e de mensagens fica gravada com data, hora, IP e origem.
7. **O motor decide sozinho, a IA não.** Transferências e pagamentos de cartão são identificados por regra determinística, nunca por inferência.

---

## 3. Níveis de acesso

Fonte única de permissão: a coluna `level` de `team_members` — a pessoa da equipe é **uma linha só**, com o nome de responsável no CRM, o login, o nível e o PIN (seção 3.4). O convite escolhe o nível; convites antigos com papel Admin continuam valendo como sócio.

| Convite | Nível | Alcance |
|---|---|---|
| Sócio (antes Owner · Admin) | `owner` | tudo, inclusive relatórios e totais do negócio e a equipe |
| Gerente | `manager` | opera o dia a dia; **não** vê faturamento consolidado |
| Assistente | `junior` | acesso restrito; ações sensíveis exigem PIN de gerente |

**Matriz do financeiro:**

| Ação | Assistente | Gerente | Sócio |
|---|---|---|---|
| Emitir orçamento/fatura | ✅ | ✅ | ✅ |
| Registrar pagamento | ❌ | ✅ | ✅ |
| Duplicar · Cancelar · Apagar | ❌ | ✅ | ✅ |
| Editar fatura | ❌ | ✅ com senha e motivo | ✅ |
| Estornar pagamento | ❌ | ✅ com senha e motivo | ✅ |
| Conceder desconto | ❌ | ✅ | ✅ |
| Relatórios e totais | ❌ | ❌ | ✅ |
| Ver conversas de atendimento | ❌ | ✅ | ✅ |

O cliente só acessa o próprio cadastro. Login da firma sem linha na equipe recebe o nível que o papel do login dá (o aceite do convite que falhou ao gravar não tranca ninguém); consulta do nível que **falha** e quem **saiu** da equipe valem assistente — o nível mais restrito.

**O assistente fica em Pessoa física, e não baixa arquivo.**
`canAccessClient` — o funil por onde ~40 rotas passam — era
`if (auth.isStaff) return true`, e toda a equipe via os quase mil cadastros.
Agora ele lê o **tipo** do cliente:

- **Empresa** exige a autorização `verEmpresas`. É a carteira que a firma
  atende o ano todo: bookkeeping, payroll, EIN. Gerente e sócio têm por nível.
- **Pessoa física** é a temporada e o balcão, e o assistente atende.
- **`baixarArquivo`** separa ver da lista de tirar cópia. Ver que existe uma
  declaração é uma coisa; salvar o W-2 do cliente é outra — o arquivo é o que
  sai do prédio. O cliente continua baixando os próprios documentos: a
  restrição é da equipe.

**O tipo herdado do QuickBooks estava errado em massa, e há como acertar.**
A importação lê `Client type`: `ORGANIZATION` vira Empresa. Na carteira real
muita pessoa física está cadastrada no QuickBooks como organização — e com o
tipo virando fronteira de acesso, esses cadastros saíram justamente da vista
de quem atende o balcão. Em *Clientes → Acertar Empresa × Pessoa física* a
equipe vê o plano e confirma, como na importação.

O critério erra para o lado seguro, porque **o erro não é simétrico**: pessoa
marcada como empresa apenas desaparece do assistente; empresa marcada como
pessoa abre a carteira dela a quem não deveria ver. Só se propõe Pessoa física
quando não há **nenhum** sinal de empresa — sem EIN, sem tipo de entidade, sem
razão social própria e sem sufixo jurídico no nome. Sinal fraco (palavra de
ramo, `&`) vai para uma lista à parte, desmarcada: "Market" e "Auto" também
são sobrenome, e ninguém decide centenas de fichas por uma palavra.

O escopo é por TIPO, não por responsável: `clients.assignee` segue sendo
rótulo de CRM. Foi a decisão do sócio, e é mais simples de sustentar — não
depende de alguém lembrar de atribuir cada cadastro. Em troca, **trocar o
tipo de um cliente virou uma decisão de acesso**, e por isso pede senha,
motivo e sai na trilha como `type_changed`.

A lista e as **contagens** são filtradas: contar empresas para quem não pode
abri-las vazaria o tamanho da carteira e desenharia um cartão que não leva a
nada. E pedir `?type=business` sem autorização **recusa** — devolver pessoa
física em silêncio faria quem abriu o link concluir que a carteira de
empresas está vazia.

### 3.0 Status da fatura: vencimento vence a entrada

`sent` · `partial` · `overdue` · `paid` · `void` saem de **uma** função no
banco (`recalcular_status_da_fatura`), chamada pelo gatilho de
`invoice_payments` e pelo estorno. A ordem importa: cancelada continua
cancelada, quitada é quitada, **depois** vem o atraso, e só então "parcial".

Uma fatura vencida com entrada paga é **vencida**. A ordem anterior punha
`partial` antes de `overdue`: quem pagou $10 de $1.000 e estava três meses
atrasado aparecia como "parcial" e saía da lista de vencidas — exatamente o
cliente que deu entrada e parou de pagar. Quanto entrou continua legível em
`paid_total`.

O dia é o do **escritório** (`America/New_York`), não o do servidor: com
`current_date` em UTC a fatura passava a vencida às 20h de Malden, no meio do
expediente.

### 3.1 Autorizações por pessoa, em cima do nível

O nível é um degrau inteiro. Para autorizar a assistente a **receber no
balcão** era preciso promovê-la a gerente — e gerente traz junto cancelar,
apagar e estornar. Agora o sócio autoriza a **chave exata**, e retira quando
quiser, sem mexer no nível.

O conjunto final é montado por `permissoesDe` (`lib/permissoes.ts`, lógica
pura e testada):

1. o **nível** dá a base;
2. cada **autorização** é um sim ou um não explícito, que vence o nível;
3. o **sócio é imune** — concessão negativa não o alcança. Tirar poder de
   sócio se faz mudando o nível, à vista, não por uma chave solta.

As treze chaves: `criar · enviar · verTodasFaturas · receber · editar ·
duplicar · cancelar · darDesconto · estornar · apagar · editarCliente ·
verRelatorios · verTotais`. A mesma lista está no `CHECK` da migração mais
recente, e a auditoria falha se as duas divergirem.

**Documento nasce rascunho; enviar é outra decisão.** Preencher e mandar ao
cliente são passos separados de propósito: o assistente preenche, alguém
confere e envia. Mas quem já pode enviar não precisa criar, procurar na
lista e clicar Enviar — o botão **Criar e enviar** faz os dois num clique,
com a mesma conferência de permissão no servidor. Quem não pode enviar vê
apenas **Salvar rascunho**, e o rascunho fica salvo para um gerente enviar.

Enviar tem chave própria (`enviar`). Estava preso a `cancelar` no código:
enquanto tudo era decidido por nível dava no mesmo, mas com autorização
individual soltar `cancelar` passaria a soltar o envio junto, calado, e
retirar `cancelar` tiraria o envio sem ninguém entender por quê.

**A lista de faturas é do dia, e é de quem emitiu.** Sem `verTodasFaturas`,
a pessoa vê apenas as faturas que ela mesma emitiu **hoje**; amanhã a lista
recomeça. Quem emite não precisa da carteira inteira à vista para
trabalhar. O corte do dia é o do **escritório** (`lib/dia-da-firma.ts`,
`America/New_York`), nunca o do servidor: às 20h de Malden já é o dia
seguinte em UTC, e a lista zeraria no meio do expediente da temporada — com
o horário de verão mudando o ponto de corte duas vezes por ano. O `?id=` da
fatura respeita o mesmo escopo: filtrar a lista e deixar o id aberto seria
fechar a porta e esquecer a janela. **Abrir uma fatura — editar, imprimir ou
abrir pela aba Parcelamentos — é UMA regra** (`podeAbrirFatura`): o sócio
sempre; os outros, a fatura que emitiram, quem tem `verTodasFaturas` ou quem
tem a janela de consulta aberta. A impressão também confere o escopo por tipo
(o assistente não imprime fatura de empresa) e escapa tudo o que vem do banco.

**Dado de cliente tem uma porta só.** Nome, e-mail, telefone, endereço e
EIN mudam apenas por `/api/clients/profile`, que exige `editarCliente`,
**senha da própria pessoa** e motivo, e grava `previous_state`/`new_state`
em `client_audit`. A ficha (`/api/clients/[id]` PATCH) move só o **fluxo** —
etapa, responsável, anotação —, que é trabalho do dia e não pede senha,
mas fica registrado. Antes as duas rotas aceitavam os mesmos campos e só
uma tinha guarda: dava para trocar o e-mail de um cliente — e com ele o
acesso ao portal dele — sem senha, sem motivo e sem rastro.

Aqui era PIN de gerente e virou **senha**, como manda o princípio 3. Dois
mecanismos para a mesma coisa é como se perde a conta de quem pode o quê.

**A trilha é a tabela.** `staff_grants` é *append-only*: cada decisão grava
uma linha com quem autorizou, quando, o motivo (obrigatório) e o conflito
de separação de funções, se houve. O estado atual é a última linha de cada
chave, pela view `staff_grants_atual`. Estado e histórico não podem
discordar porque são a mesma coisa — princípio 2.

**Separação de funções, princípio 1.** Todos emitem fatura. Autorizar
`receber` a quem emite quebra "quem emite não dá baixa" — é o vetor de
fraude clássico (emitir por $500, receber em dinheiro, registrar $300).
Não é proibido: é decisão do sócio, e existem casos legítimos. Mas
`conflitoDeSeparacao` devolve em uma frase o que está sendo quebrado, a
tela mostra **antes** de salvar, e o motivo fica gravado. Autorização assim
é decisão registrada, não clique. O mesmo vale para `estornar` concedido a
quem recebe — aí a pessoa desfaria o próprio recebimento.

Quem autoriza é **só o sócio**, e ninguém mexe nas próprias permissões.
Editar fatura continua pedindo senha e motivo para todo mundo que não seja
sócio, inclusive quem recebeu a autorização: ela diz que a pessoa **pode**,
não que pode sem deixar rastro.

**Cartão e Zelle sozinho; o resto pede senha de gerente ou sócio.**
Quem tem `receber` registra **cartão** e **Zelle** por conta própria — os
dois deixam rastro fora do sistema (cobrança no Stripe, crédito no extrato
da firma). **Dinheiro em espécie, cheque, wire, Venmo, débito em conta,
financiamento e "outro"** só entram com o e-mail e a senha de um gerente ou
sócio, e quem aprovou fica na trilha da fatura (`invoice_audit`).

A lista em `lib/recebimento-aprovacao.ts` é de **livres**, não de
bloqueadas: forma de pagamento nova nasce pedindo aprovação até alguém
decidir o contrário. Errar para o lado da trava custa uma senha; errar para
o outro custa dinheiro que ninguém reconstitui.

Senha certa não basta — o sistema confere que quem aprovou é mesmo gerente
ou sócio. E a trava é da **rota**, não da tela: esconder o botão não é
controle de acesso.

**A autorização é um código, e vale uma cobrança.** O gerente abre
**Financeiro → Autorização** no próprio login, um número aparece e ele dita a
quem está atendendo. Dez minutos de vida, **um uso**. O primeiro uso o
queima, e o que ele liberou — fatura, valor, forma, quem usou — fica gravado.
A própria aba mostra ao gerente o que os códigos dele autorizaram.

Isso substituiu pedir a senha do gerente no computador do balcão, que tinha
três defeitos: senha de terceiro digitada em máquina alheia (quem está ao
lado vê, o navegador oferece salvar, e a senha serve para tudo); o limite de
tentativas de login do Supabase por IP, que na temporada faz a aprovação
falhar sem nada de errado ter acontecido; e uma senha liberando infinitas
cobranças, sem ninguém saber quantas. A senha continua como **reserva**, para
quando quem aprova é quem está operando — e a trilha diz qual dos dois
caminhos foi usado.

Gerar um código novo encerra o anterior: um gerente, um código vivo. Três
cliques não podem virar três autorizações.

### 3.2 Duas perguntas diferentes: a porta e o poder

São decisões separadas e não podem ser confundidas:

1. **A porta — firma ou cliente?** Vem de `lib/papeis.ts`, e só de lá.
   `app_metadata.role` do login (o campo que só a service role escreve) é
   comparado com uma **lista fechada**:
   `firm · owner · admin · manager · staff`. Papel fora da lista é **cliente**.
   Errar para o lado restritivo tranca um funcionário, que o sócio libera em
   um minuto; errar para o outro abre a carteira inteira.
2. **O poder dentro da firma — owner, manager ou junior?** Vem de
   `team_members.level`, por `lib/staff-perms.ts`, como na tabela acima.

**Por que isto está escrito aqui.** O sistema tinha duas linguagens para a
mesma coisa: o convite gravava `firm | admin | manager | staff`, e a porta
lia `role === 'firm' ? 'firm' : 'client'`, escrito em três arquivos
diferentes. Quem era convidado como **Staff** — o padrão do formulário —,
Manager ou Admin virava **cliente** ao entrar: caía no `/portal`, via um
portal vazio (não há linha em `clients` para ele) e levava 403 em toda rota
de API. Só quem era convidado como Owner funcionava. A auditoria agora
recusa qualquer arquivo que volte a comparar `user_metadata.role` com
`'firm'` por conta própria.

### 3.3 Toda rota de API confere quem está chamando

O `middleware.ts` exige **sessão**, não identidade — a sessão de um cliente
serve para bater em qualquer rota. A conferência de *quem* é obrigatória
**dentro** da rota, e a auditoria recusa route.ts que não faça nenhuma:

- `getAuth()` de `lib/api-auth.ts` — equipe × cliente, mais `canAccessClient`
- `getUser()` + filtro por `user_id` — rotas do portal
- `autorDaRequisicao` de `lib/wa-auth.ts` — atendimento (nível da equipe)
- `CRON_SECRET`, assinatura do Stripe, assinatura da Twilio — máquinas

Isto não é teoria. `/api/firm/users/[id]` não conferia nada e usava a
service role key: **qualquer pessoa logada, inclusive um cliente**, podia
`PATCH {"role":"firm"}` e virar firma, trocar a senha do sócio e assumir a
conta, ou banir qualquer usuário. Junto com ela estavam sem guarda
`/api/clients/[id]` (ler, editar e inativar qualquer cliente),
`/api/documents/[id]` (link assinado de qualquer declaração), `/api/documents`,
`/api/upload`, `/api/process-pdf` e `/api/firm/messages` (escrever em nome da
firma na conversa de qualquer cliente).

Duas regras que saíram daí:

- **Corpo de requisição nunca vai inteiro para o banco.** `/api/clients/[id]`
  fazia `update({...body})`: dava para gravar `user_id` e apontar a ficha de
  um cliente para o login de outro. Só a lista de campos de `lib/novo-cliente.ts`.
- **`user_metadata` se mescla, nunca se substitui.** A tela de equipe
  reescrevia o metadata inteiro: corpo sem `role` rebaixava um membro da
  firma a cliente e apagava `must_change_password`.

Gerenciar a equipe é do **sócio**, e ninguém altera o próprio acesso.

### 3.4 A equipe num lugar só (decisão do sócio)

A firma tinha **três cadastros da mesma gente**, cada um com a sua tela, e
eles discordavam: `team_members` (o nome de responsável no CRM, em `/team`,
com um "rótulo" de função que qualquer assistente trocava e que a tela
mostrava como "Sócio"), os logins com o papel da porta (Settings → Team
Members) e `staff_roles`, o nível de verdade, trocado em Minha Conta sem
senha, sem motivo e sem rastro. Agora cada pessoa é **uma linha de
`team_members`**: nome, e-mail, login (`user_id`), nível (`level`) e PIN, na
tela **Equipe** (`/settings/users`). As regras estão em `lib/equipe.ts`, com
teste.

- **Editar não mexe no nível.** Era o defeito mudo que levou à unificação:
  ao editar o telefone em Team Members, a rota comparava o papel com
  `user_metadata.role` para saber se ele tinha mudado — e a migração do papel
  tirou o papel de lá. O "mudou" dava sempre verdadeiro e o nível era
  reescrito pelo papel: quem tinha papel `firm` e nível `manager` virava
  sócio; quem foi promovido em Minha Conta voltava a assistente.
- **O nível muda por um ato próprio**: só o sócio, nunca o próprio, com a
  **senha do sócio e o motivo**, e a trilha (`team_member_audit`) gravada
  **antes** — se ela falhar, a mudança é recusada. Passar a Assistente apaga
  o PIN. O papel da porta acompanha o nível (é a reserva do nível; os dois
  discordando é o defeito acima).
- **Quem sai da equipe sai inteiro**: desativar bloqueia o login, tira o
  nome do seletor de responsável e o **PIN deixa de aprovar** — antes o PIN
  de um gerente desligado continuava liberando desconto e troca de acesso
  no balcão. Os clientes que a pessoa atendeu continuam com o nome dela.
- **Convite é para quem ainda não tem login.** Reconvidar quem já é da
  equipe regravava o nível pelo convite, e o "Reenviar" não matava o link
  anterior — um link velho, com outro nível, abria a conta por sete dias.
  Agora o convite novo encerra os pendentes do mesmo e-mail, e o aceite
  encerra os outros. Login de cliente também é recusado: o aceite
  transformaria o portal dele em acesso da firma.
- **Aceitar o convite completa a linha do CRM** (mesmo e-mail, ou mesmo
  nome sem e-mail), em vez de pôr a pessoa duas vezes no seletor — a mesma
  regra do cadastro de cliente. Quem já tinha linha não tem o nível tocado.
- **Responsável sem login** continua existindo (entra no seletor do CRM e
  não entra no sistema); incluir, renomear e desativar é do sócio. Nível só
  existe para quem tem login.
- `staff_roles` ficou **congelada** como rastro: a service role não grava
  mais nela. A lista de logins passou a ler **todas** as páginas — a de
  antes devolvia os 50 primeiros, e gente da equipe sumia da tela.

Migração: `sql/equipe-unica-v1.sql`, que **precisa rodar antes de o código
subir**. Ela fecha `team_members` ao navegador (o nível passa a morar lá),
liga cada login da firma à sua linha sem mudar o nível de ninguém, cria a
trilha e congela `staff_roles`; decide pelo estado de destino (rodar de novo
não traz de volta nível velho). Testada no PG 16.

---

## 4. Módulos

### 4.1 Clientes e portal

Cadastro de pessoas físicas e jurídicas, com etapa do serviço, documentos, agendamento e mensagens. O cliente entra no portal para enviar documentos, acompanhar o andamento, pagar e — quando é empresa — consultar a contabilidade.

**Portal do cliente:** Home · Documentos · Organizador fiscal · Bancos · **Contabilidade** · Mensagens · Pagamentos.

A aba Contabilidade (só para empresa) reúne **DRE (P&L)**, **Balanço Patrimonial**, **Fornecedores** e **1099**, com seletor de período (este mês, mês passado, último trimestre, este ano, ano passado ou datas livres — o mesmo da equipe e do Financeiro; o Balanço é "em tal data" e usa o fim do período; o 1099 é por ano-calendário e usa o ano do fim) e impressão no mesmo padrão da firma.

### 4.2 Bookkeeping

**Escolher o payee sugere a conta; quem lança decide.** No lançamento que o
sistema não classificou — o cheque, em que só vêm número e valor —, a equipe
informa o payee e a conta contábil. Ao escolher o payee, o sistema mostra
**todas as contas que esse payee já usou**, da mais recente para a mais
antiga, com quantas vezes cada uma. Um clique aceita.

Antes ele **gravava** a conta do último lançamento, sozinho. Funciona para o
fornecedor que sempre cai na mesma conta e erra sempre para o que não cai — há
cliente com o mesmo payee em contas diferentes (material numa, serviço noutra,
combustível noutra). E a última, sozinha, esconde que existem outras: quem
lança não tinha como saber que precisava pensar. Com mais de uma conta no
histórico, a tela avisa em vez de sugerir em silêncio.

O que o sistema **reconhece sozinho** na importação (regra e IA) não muda:
continua sendo reconhecido e indo para 🔵 Reconhecidas, aguardando aprovação.
Aceitar uma sugestão também para ali — nunca direto ao registro.

O núcleo operacional. Importa movimentação bancária por **Plaid**, **PDF de extrato** ou **CSV**, classifica automaticamente e produz os relatórios.

**Importar extrato (PDF ou CSV)** pede a **conta** em que os lançamentos entram — ou cria uma, dizendo o tipo (conta corrente, poupança ou cartão de crédito); o nome que aparece no arquivo não decide a conta. Os dois aceitam um **período** (de/até), para não repetir o que o banco conectado já trouxe. Na **conta de cartão**, os lançamentos entram com o sinal do livro — compra sai, pagamento e estorno entram — qualquer que seja o padrão do emissor (a Discover, por exemplo, imprime a compra positiva e o pagamento negativo); a regra é fixa, não depende da leitura da IA, e a tela diz quando o sinal foi acertado.

**Plaid.** A conexão pede ao banco os **24 meses** de histórico (o máximo do Plaid; o que o banco entrega pode ser menos), e isso se fixa no momento de conectar. Logo ao conectar o histórico costuma ainda não estar pronto; o botão **Sincronizar** traz o resto. Cada rodada tem prazo: se o histórico for grande, ela para salvando onde parou e diz que falta — o clique seguinte continua dali, nunca do começo. Transação que o banco recusar é contada e aparece na mensagem, não some. A que já estava no livro (importada antes por extrato ou lançada à mão, com a mesma data, descrição e valor) não entra de novo e aparece como informação. Duas transações iguais no mesmo dia o livro hoje não aceita: a segunda fica de fora e a mensagem avisa com exemplos, para conferir no extrato do banco (ver Decisões pendentes). "Reconhecidas pelas regras" conta só as que deixaram de ser não reconhecidas naquela sincronização.

**A lista do Banking e do Registro** mostra, por aba, até as **1.000 mais recentes**; os números da tela (abas, totais, cartões das contas) e os anos do seletor contam **tudo** o que existe. Quando a aba tem mais do que mil, a tela avisa quantas são e de que data é a mais antiga mostrada, e indica o caminho: escolher o ano, a conta, ou trabalhar as da tela (o que sai da aba abre espaço para as seguintes). Na vista de todas as contas, embaixo da descrição vai o nome **de hoje** da conta do lançamento; com uma conta escolhida, nada (o cartão dela já diz). O rótulo gravado na importação não é mostrado: ele não acompanha renomear nem juntar a conta. Só no lançamento sem conta ele aparece, como pista de onde veio.

**Histórico do QuickBooks.** Para trazer o passado sem redigitar: exporta-se do QuickBooks Online o relatório *Transaction List by Date* (ou *Transaction Detail by Account*) em CSV e importa-se na aba Bookkeeping. Cada conta do relatório vira (ou aponta para) uma conta bancária do cliente; a categoria vem do *Split* e, quando o nome casa com uma categoria do sistema, o lançamento entra já aprovado (a decisão foi de uma pessoa no QuickBooks). *Split* sem correspondência pode ser mapeado na prévia ou fica pendente; "-Split-" (várias categorias) sempre fica pendente. O dedupe é o mesmo do CSV e do PDF, e a origem fica marcada como `quickbooks`.

**Motor de classificação** — três pontos do sistema executam a mesma lógica (importação, aplicação de regras e criação de regra), mantidos sincronizados:

- **Casamento por palavra inteira.** Fragmentos com menos de 3 caracteres são ignorados. Evita que "mobil" capture "Mobilizat" ou "bk" capture "BNF BK:ITAU".
- **Limpeza de metadados.** Remove ruído de wire e ACH (`BNF BK:`, `ORIG:`, `ID:`, `TRN:`, `Conf#`) antes de comparar.
- **Transferência interna** só quando o extrato diz literalmente "transfer to/from" **e** a conta citada é uma conta cadastrada **e ativa** do cliente, **e** o sentido é coerente com o sinal do valor. A conta se cita pelos 4 últimos dígitos depois de uma indicação de conta ("CHK 7495", "SAV 9814", "XXXXXX1741", "...1741", "account ending in 3089") ou com **um X só, colado aos dígitos**, como o Cambridge Savings Bank escreve ("Transfer from … X1741"); número com mais de 4 dígitos (confirmação) não é conta, nem o X que é o fim de uma palavra ("BOX1234"). Conta **juntada** a outra (desativada, vazia, com o nome de antes) não conta: os dígitos dela empatariam com os da conta certa, e com duas contas no mesmo final a transferência não se decide. Conta não cadastrada é dinheiro de fora — receita ou despesa normal.
- **Pagamento de cartão** reconhecido pelo nome do cartão ou pelos 4 dígitos, nas duas pontas (saída do checking e entrada no cartão). A detecção de cartão tem precedência sobre as regras.
- **Non-profit** (igreja, ONG): cada conta bancária é um fundo; as regras valem só para aquela entidade, nunca as gerais.
- **Criar ou editar uma regra a aplica a TODA a fila do cliente** (não reconhecidas e reconhecidas aguardando aprovação), não só às primeiras mil; o que já foi aprovado só muda com a reclassificação do registro (senha e motivo). A mensagem diz quantas a regra reconheceu e quantas o banco recusou. Se a regra foi gravada mas não pôde ser aplicada, ela diz isso — e, quando o servidor não responde a tempo, avisa para conferir em Regras antes de criar de novo.

**O caixa da própria firma.** A Peace on Tax tem o livro dela dentro do
sistema, em `/dashboard/caixa`: conta bancária pelo Plaid, extrato entrando
sozinho, as mesmas regras, o mesmo plano de contas e os mesmos relatórios dos
clientes. Tecnicamente a firma é **um cadastro em `clients` marcado como
firma** — foi a forma de ter livro próprio sem uma segunda implementação do
motor de classificação, que já existe em três lugares e desandaria na quarta
cópia.

Como a firma passa a ser uma linha na mesma tabela dos clientes, a marca é
**fronteira, não rótulo**:

- **O caixa é do sócio.** Não basta ser da equipe, e não adianta ter a
  autorização de ver empresas — o gerente tem essa autorização por nível e
  abriria a folha de pagamento, o honorário de sócio e o resultado do ano.
- **A firma não é cliente.** Ela fica fora da lista de clientes, das
  contagens dos cartões, do seletor de cliente da fatura e do contrato, da
  central de bookkeeping e da lista geral de fornecedores. Ninguém emite
  fatura para a própria firma por engano, e o número da carteira não conta a
  firma junto.
- **A marca nunca vem do formulário.** Marcar um cliente como firma faria
  esse cliente desaparecer de todas as listas; só o cadastro do caixa grava a
  marca, e o banco impede que exista mais de uma firma.

**Contabilidade fiscal ≠ caixa diário.** São dois números diferentes e não
podem morar no mesmo lugar:

- A **contabilidade fiscal** da firma é por **regime de caixa**. A despesa
  vem direto do extrato; a receita nasce no **recebimento** da fatura. Fatura
  emitida e não paga não entra na contabilidade.
- O **caixa diário** é gestão: o que está para receber, o que está para
  pagar, o que sobra. Não vira lançamento contábil.

**Toda receita passa por "Recebimentos a depositar"** — o *Undeposited Funds*
do QuickBooks. O recebimento da fatura (cheque, Zelle, espécie, cartão ou ACH
pelo Stripe) entra nessa conta de passagem; o **depósito** que aparece no
extrato apenas a esvazia. O saldo dela é, por definição, o dinheiro recebido
que ainda não chegou ao banco.

**Por que a receita não é lida do extrato.** Na mesma conta caem duas coisas
diferentes: o depósito de cheque e Zelle (um a um) e o **repasse do Stripe**,
que junta vários pagamentos e chega **líquido da taxa**. Lendo só o extrato, a
receita bruta nunca fecha — e é a bruta que o Stripe informa ao IRS no
**1099-K**. Um repasse de $970 vira, no livro, $1.000 de receita (que já
entrou no recebimento) e $30 de taxa, despesa dedutível.

A conta de passagem **fecha em zero** a cada depósito, e é isso que prova a
conciliação: `+ recebimentos (bruto) − taxa − transferência para o banco = 0`.

Três recusas, todas deliberadas:

- **Depósito maior que os recebimentos escolhidos é recusado.** Não é taxa
  negativa: é pagamento que entrou e não foi lançado em fatura nenhuma. O
  conserto é lançar o recebimento, não fechar a conta na marra.
- **Reembolso dentro do repasse não é taxa.** Devolução ao cliente também
  encolhe o repasse; somada à taxa viraria uma despesa de processamento que
  não existiu, com a receita continuando lançada.
- **Recebimento estornado depois de depositado não some do livro.** O dinheiro
  entrou no banco; apagar a linha deixaria o depósito sem explicação. Vira
  aviso para o sócio decidir.

O sistema pergunta ao Stripe **quais cobranças** compõem cada repasse e propõe
a seleção — escolher à mão entre dezenas de recebimentos é adivinhação, e
adivinhar errado lança receita no cliente errado. O repasse é procurado pela
**data de chegada** do depósito, não entre os mais recentes: na temporada, os
50 últimos repasses são poucas semanas.

**Repasse manual.** Quando o repasse é feito à mão no Stripe (cronograma de
repasse manual, ou repasse instantâneo), o Stripe não guarda a lista do que
foi nele. O sistema a reconstrói pelo que ficou disponível no saldo do Stripe
entre o repasse anterior e este, e só propõe a seleção quando a soma **fecha
ao centavo** com o repasse — o que acontece quando o repasse leva o saldo
disponível inteiro, que é o que o botão de repasse do Stripe faz. Repasse de
parte do saldo, ou instantâneo, não se reconstrói: a tela explica por quê, e
à mão só se marca a cobrança que veio **inteira** — a diferença para o banco
vira taxa, e marcar uma cobrança que ficou em parte no Stripe lançaria como
taxa um dinheiro que não saiu. Os recebimentos que o Stripe explicou aparecem
no topo da lista, para conferir antes de conciliar. Para todo repasse vir com
a lista, o cronograma de repasse do Stripe precisa ser automático — decisão
do sócio.

**Zelle, cheque e espécie: o sistema sugere, quem concilia confirma.** Para o
depósito que não é repasse do Stripe, o sistema procura o recebimento em
trânsito de **mesmo valor, ao centavo**, numa janela da data (Zelle e
transferência: de 3 dias antes a 5 depois; cheque, espécie e Venmo: até 30
dias depois) e olha se o **nome do cliente** — ou a razão social — está no
texto do banco, por palavras inteiras ("Ana Lima" não é "Juliana Lima"). Com o nome, ou com um candidato só num depósito que não diz
quem pagou, o recebimento já vem marcado; com outro pagador no texto, ou mais
de um candidato, nada vem marcado e os candidatos aparecem primeiro. É regra
fixa, sem IA, e só marca: conciliar continua sendo um clique, e o valor é
conferido no banco. Um Zelle que paga duas faturas, ou pago por outra pessoa,
se marca à mão.

**Contas a pagar — e por que elas não entram na contabilidade.** A firma
registra o que deve em `/dashboard/caixa`: fornecedor, descrição, valor,
emissão e vencimento. Isso é **caixa diário**, não livro: como a
contabilidade é por regime de caixa e a despesa nasce no extrato, uma conta
a pagar que virasse lançamento faria a **mesma despesa entrar duas vezes** —
uma na emissão e outra no pagamento.

O que a conta faz é: lembrar de pagar, mostrar o atraso por faixa (até 30,
60, 90 dias e mais) e alimentar a projeção de caixa. **Pagar é ligar a conta
ao débito que já apareceu no banco**: o sistema oferece os débitos do extrato
com o valor exato, por volta do vencimento, e destaca os que têm o nome do
fornecedor. A despesa continua sendo a do extrato; a conta apenas fecha.

Três regras:

- **Um débito paga uma conta.** Garantido no banco, não só na tela — senão
  dois cliques fazem a firma "pagar" o dobro no papel e a projeção mente.
- **O valor tem de bater ao centavo.** Fechar com o débito errado é pior que
  não fechar: a conta some do radar e o erro vai junto para a projeção.
- **Cancelar preserva, com motivo.** Conta paga com atraso não volta a
  aparecer como vencida, e cancelada continua no histórico.

O fornecedor é o cadastro que já existe (`payees`), não uma segunda lista.

**Fluxo de caixa — o realizado e o projetado.** Fecha o caixa da firma: de um
lado o que o banco já movimentou, do outro o que está comprometido dos dois
lados. Em `/dashboard/caixa`, só o sócio.

O **realizado** sai do **extrato e só dele**, mês a mês: entradas, saídas,
líquido e a média mensal. O livro guarda, na mesma tabela, o extrato e a
conta de passagem ("Recebimentos a depositar") — e somar as duas contaria o
mesmo depósito **duas vezes**, além de antecipar o cheque recebido e ainda
não depositado. Transferência entre contas da própria firma também sai: o
líquido já daria zero, mas as colunas de entradas e saídas inchariam, e é
por elas que se olha quanto a firma gasta por mês.

Uma diferença deliberada em relação ao P&L: o fluxo **não espera
classificação**. Lucro é resultado contábil e depende da conta certa, então
o P&L só conta o que está aprovado. Caixa não: o débito saiu da conta mesmo
sem ninguém ter dito em que categoria ele entra. Exigir aprovação aqui
mostraria um caixa que não existe.

O **projetado** parte do saldo de hoje e desce por faixa de vencimento
(vencido, 7, 30, 60 dias e mais), somando fatura em aberto e descontando
conta a pagar em aberto. Três decisões, e todas pelo mesmo motivo —
**superestimar entrada faz a firma gastar o que não tem**:

- **Fatura vencida fica FORA da projeção.** Dinheiro que já era para ter
  entrado não é previsão, é cobrança, e é justamente quando o caixa aperta
  que o atrasado não chega. Aparece à parte, somado, para ninguém achar que
  foi esquecida.
- **Conta a pagar vencida fica DENTRO**, na primeira faixa. Atrasada ou não,
  ela vai ser paga.
- **Mensalidade ainda não faturada fica de fora.** Contrato recorrente é
  expectativa, não compromisso com data; misturar previsão de venda com
  caixa comprometido é como um fluxo deixa de servir para decidir.

Quando a projeção fica negativa, a tela diz **em qual faixa** e **quanto
falta** — e ressalva o vencido a receber, sem somá-lo.

**O saldo tem duas fontes, nesta ordem.** Primeiro o que o **banco**
informou (`bank_accounts.current_balance`, lido no `/accounts/get` do Plaid
a cada sincronização); na falta dele, o saldo corrido que alguns extratos em
CSV trazem por linha. A ordem não é preferência, é precisão: o saldo do
extrato só sabe até a última linha importada. A tela diz de qual fonte veio
e de quando. Isso não duplica o balanço, que pergunta outra coisa — "quanto
tinha em 31/12" — e para a qual só o saldo corrido serve.

**Saldo desconhecido não vira zero.** Sem saldo, a tela diz que não sabe e
não projeta: zero, numa tela, é uma afirmação, e aqui seria a pior possível.

**Conciliação bancária** no padrão QuickBooks (no cartão de crédito, os saldos se digitam como aparecem na fatura — a dívida, positiva; a tela converte para o sinal do livro e avisa quando o saldo do cartão é digitado negativo, que na fatura quer dizer crédito a favor do cliente): só fecha com diferença zero, e a diferença é UMA conta, a mesma na tela e no servidor (`lib/conciliacao-bancaria.ts`, em centavos). O servidor soma os lançamentos marcados lendo do registro os elegíveis da conta até a data do extrato, todos, em páginas — nunca pela lista de ids marcados — e recusa, pedindo para carregar de novo, quando algum marcado deixou de estar no registro (apagado, devolvido à fila, com outra data ou já conciliado). A conciliação só passa a "fechada" depois que todos os lançamentos foram marcados; se a marcação falhar no meio, ela fica em andamento. A lista traz os lançamentos ainda não conciliados até a data e os da conciliação em andamento; quando não cabe de uma vez (mais de 15 mil lançamentos, ou resposta grande demais para o servidor entregar), o sistema diz quantos são e orienta conciliar **por extrato**, usando como data final a do primeiro extrato ainda não conciliado. A tabela de conciliações tem o schema no repositório (`sql/conciliacao-bancaria-v1.sql`); enquanto a migração não roda, coluna informativa que falte no banco não impede salvar nem concluir — a tela avisa qual falta. Quando não há nada para conciliar até a data, a tela diz **por quê** — a data é anterior ao primeiro lançamento da conta no sistema (e diz onde o histórico começa e até que dia importar os extratos anteriores), há lançamentos ainda não aprovados, já incluídos em outra conciliação (e em qual, com o caminho para registrar o saldo desta data quando ela é posterior) ou excluídos —, em vez de "nenhum lançamento", que fazia parecer que a conta não teve movimento. Permite **incluir lançamento manual** durante a conciliação — para cheque não compensado, dinheiro em espécie ou ajuste — restrito a sócio e gerente, com senha e alerta de duplicidade.

**Contas bancárias: editar e juntar.** Na aba Banking, cada conta tem **✏️ Editar conta**, restrito a sócio e gerente, com a senha de quem altera e o motivo, e a trilha em `bank_account_audit` é gravada **antes** da mudança — se ela não grava, nada muda. Ali se troca o nome (o de outra conta do mesmo cliente é recusado, apontando juntar) e o tipo, ou se **junta a conta em outra do mesmo cliente** — o caso da mesma conta cadastrada duas vezes (por exemplo, uma criada pela importação de um PDF e a outra pelo Plaid). Juntar é uma operação só, tudo ou nada: os lançamentos **e as conciliações** vão para a outra conta, e a de origem é **desativada** — sai das listas e do seletor da importação e fica no histórico, nunca é apagada. Antes, "mover os lançamentos" deixava a conta de origem ativa e com a conciliação dela, e o Balanço seguia mostrando as duas, com o mesmo dinheiro contado duas vezes. O sistema recusa juntar quando a conta de origem recebe os lançamentos do banco pelo Plaid (ela se encheria de novo na sincronização seguinte — junta-se no sentido contrário), quando as duas têm conciliação em andamento ou conciliação do extrato da mesma data, e quando a conta de destino está desativada. Depois de juntar, avisa quantos lançamentos têm o mesmo valor no mesmo dia nas duas contas, para conferir se o mesmo extrato não entrou duas vezes.

**A conta da importação.** Ao importar um extrato — PDF, CSV ou o histórico do QuickBooks —, quem importa diz em qual conta os lançamentos entram; nenhum seletor vem com "conta nova" escolhida. Quando o nome do arquivo cita o final de uma conta ("Discover-Statement-20251226-2493.pdf"), e só uma conta tem esse final, ela já vem escolhida, com o aviso para conferir; no QuickBooks, cada conta do relatório vem ligada à conta de mesmo nome ou à única com o mesmo final. Criar conta é um ato: o sistema recusa a conta nova com o mesmo final (os últimos 4 dígitos) de uma conta existente — é, quase sempre, a mesma conta cadastrada duas vezes —, aponta a existente e só aceita se quem importa marcar que é outra conta, com o mesmo final. Na aba Banking, as contas com o mesmo final aparecem num aviso, com o caminho para juntá-las.

**Plano de contas.** Um só para a carteira inteira (tela Plano de contas). Cada conta tem **Editar**: nome, conta-mãe, grupo e a caixa **Emitir 1099** (marcada, escolhe-se o formulário: NEC para serviço, MISC para aluguel; só aparece em conta de despesa). Como o lançamento guarda o nome da conta, a edição leva junto os lançamentos, as regras, as contas a pagar e as sub-contas, numa gravação só — ou nada muda —, e fica registrada (quem, quando, o motivo, como estava e como ficou). Sub-conta fica no grupo da conta-mãe, e mudar o grupo da mãe leva as filhas. Conta em uso que muda de nome ou de grupo pede motivo; mudar o **grupo** de uma conta em uso pede também a senha de quem muda, porque altera o DRE e o Balanço de períodos passados de todos os clientes, inclusive de anos já declarados. As contas que o próprio sistema usa pelo nome (transferência, pagamento de cartão e as três do caixa da firma) não mudam de nome nem de grupo e não saem do plano. Desativar só a conta sem lançamento e sem regra; apagar conta em uso pede a conta de destino, do mesmo grupo e ativa. Restrito a sócio e gerente.

**Relatórios:** DRE, Balanço, Fornecedores, Detalhe por conta contábil e 1099. Todos escolhem o período pelo mesmo seletor da casa (este mês, mês passado, último trimestre completo, este ano, ano passado ou datas livres, com "hoje" pelo dia do escritório); o Balanço é "em tal data" (o fim do período) e o 1099 é por ano-calendário (o ano do fim do período, dito na tela e no impresso). O 1099 sai das contas de despesa marcadas com o botão do 1099 no Plano de contas (NEC ou MISC): toda despesa paga numa conta marcada entra, contra o limite do ano (US$ 600 até 2025, US$ 2.000 a partir de 2026). Entra tudo o que saiu da conta bancária — cheque, Zelle, ACH e também PayPal, Venmo e Cash App —, e o pagamento no cartão de crédito fica à parte, porque vai no 1099-K. Cada prestador mostra quanto do total veio por plataforma e se só chega ao limite com isso: o pagamento a perfil de negócio ("goods & services") a plataforma informa no 1099-K, e quem prepara o tira antes de enviar. Payee que é a própria plataforma ("Venmo") não é prestador e vai para "sem prestador identificado". O filtro é pela data do lançamento e a leitura é paginada — nenhum relatório sai truncado em mil linhas. **Fornecedores e 1099 são clicáveis** (12/2026): o fornecedor, o cliente, o prestador do 1099, o pagamento sem payee ou sem prestador e o pago no cartão abrem os lançamentos que compõem aquele valor, com a conta bancária de cada um e, no 1099, por que cada lançamento entra ou fica fora; o detalhe é lido e somado como o relatório e só abre se bater. Abre quem abre o relatório: a equipe com acesso ao cliente e o próprio cliente empresa, pelo portal. No 1099, cartão é a definição única do sistema (`credit_card` ou `credit`, o tipo que a importação do QuickBooks gravava). Fornecedores, 1099 e Detalhe por conta: formato formal preto e branco, timbre com a logo, subtotais em negrito, total em linha dupla, sem parênteses (sinal de menos), Georgia/Times.

**W-9 do prestador, preenchido pelo pagador no modelo do IRS e guardado pela linha do 1099 (decisões do sócio, 12/2026).** O 1099 tem a coluna **W-9**: cada prestador (os candidatos e os abaixo do limite) diz se há W-9 guardado — com o número mascarado (EIN **-***4567), a data e o nome — e se o prestador já o assinou, ou que não há W-9; a corporação e o prestador sujeito à retenção reserva (24%) aparecem marcados. A célula é um **link para o formulário W-9 do prestador**, no modelo do formulário do IRS (Rev. March 2024, como formulário substituto: o IRS aceita o "substantially similar" com a certificação nas mesmas palavras; os rótulos ficam em inglês, como no formulário, com ajuda em português e espanhol). Quem preenche é o **pagador**: o **dono da empresa**, pelo portal, no próprio cadastro, ou a equipe (o assistente só nos clientes pessoa física, como em todo o sistema). **Imprimir** gera a folha do W-9 com o que foi digitado e a linha da assinatura **em branco**: é o papel que o prestador confere e assina — quem certifica é o prestador, não o pagador, e o papel assinado é a certificação dele perante o IRS (guarde-o). Imprimir não grava nada. **Salvar** guarda o W-9 no sistema, dizendo se o prestador já assinou (e em que data); enquanto não assinou, a célula do 1099 diz "⚠️ W-9 not signed". Salvar de novo cria outro registro, e vale o mais recente. O W-9 é do **cliente pagador** e do **prestador**, pela mesma chave com que o 1099 junta as grafias do mesmo nome: fica guardado e aparece nos 1099 dos anos seguintes sem refazer. **O número fiscal (SSN, ITIN ou EIN) é gravado cifrado** (AES-256-GCM, com a chave `W9_CHAVE` que só existe na Vercel); o banco guarda o cifrado e os quatro últimos dígitos. Sem a chave, o W-9 se preenche e se imprime, mas não se grava — nunca em claro "por enquanto" —, e **a chave perdida não tem volta**: o número dos W-9 já gravados fica ilegível (guardá-la num cofre fora da Vercel). **Depois de salvo, o número inteiro não volta a ninguém sem um ato**: a tela sai mascarada para todos, e a cópia impressa também, a não ser por um destes dois caminhos. **O dono da empresa imprime o W-9 dele completo** (decisão do sócio, 12/2026: "o dono deverá ter a impressão sem supressão de informação" — o W-9 é do pagador, que o guarda e põe o número no 1099): pelo portal, no próprio cadastro, confirmando a senha do portal, sem motivo; a cópia sai com o número inteiro e a tela da cópia diz quem imprimiu e quando. Na tela do portal o número continua mascarado — o inteiro só no papel. **A equipe** vê o número inteiro (na tela ou no impresso) se for **sócio ou gerente**, com a própria senha e o motivo. Nos dois caminhos a impressão (ou a consulta) fica registrada **antes** de o número sair — quem, quando e, do dono, o login, o IP e o navegador; da equipe, o motivo e se foi para a tela ou para o impresso —, e se o registro falha, o número não sai. Enquanto a migração `sql/w9-prestador-v3.sql` não roda (ou sem a `W9_CHAVE`), o dono imprime a cópia mascarada e lê que a impressão completa ainda não está disponível. A cópia impressa traz a conferência do documento: se a linha mudou no banco depois de gravada, ela diz. W-9 errado se **anula**, pelo sócio ou pelo gerente, com a própria senha e o motivo — nunca se apaga nem se edita —, e o anterior volta a valer. O sistema confere a forma do número (o que nunca existe, como SSN com área 000 ou EIN com prefixo 00, é recusado; o improvável é avisado) — **não** confere com o IRS se nome e número batem (o TIN Matching do IRS não está ligado). A primeira versão mandava ao prestador um link pessoal para ele preencher e assinar eletronicamente; saiu, trocada pelo formulário do pagador (os links que estivessem abertos são encerrados pela migração). Migrações: `sql/w9-prestador-v1.sql`, `sql/w9-prestador-v2.sql` e `sql/w9-prestador-v3.sql` (a impressão completa do dono), nessa ordem; antes da primeira o 1099 sai como era, sem a coluna; entre a v1 e a v2, o formulário se preenche e se imprime, mas não se salva; entre a v2 e a v3, tudo funciona, e o dono imprime a cópia mascarada.

**Balanço e DRE no formato do QuickBooks (decisão do sócio, 11/2026).** São documentos do cliente. No topo vão só a empresa dele (em caixa alta), o nome do relatório e a data ou o período. Os dois têm uma coluna TOTAL, as contas recuadas por grupo e sem cifrão (conta zerada fica em branco) e cada "Total …" em negrito, com cifrão e um traço em cima. Os totais finais levam linha dupla. Negativo vai com sinal de menos: "-5,481.12" na conta e "$ -33,119.34" no total. O rodapé, cinza e pequeno, traz o regime (Cash Basis), o momento em que o relatório foi gerado (no fuso do escritório) e "Prepared by Peace on Tax Corp": nada de timbre, logo, endereço ou telefone. Impresso em várias páginas, o título da coluna se repete no topo de cada página e o rodapé fica no pé de todas. A DRE segue os rótulos do QuickBooks (Income, Cost of Goods Sold, GROSS PROFIT, Expenses, NET OPERATING INCOME, Other Income/Expenses, NET OTHER INCOME, NET INCOME), com a despesa positiva na coluna, as sub-contas debaixo da conta-mãe com o "Total" dela, e o lançamento feito direto na mãe na linha "<Mãe> - Other". Avisos (lançamentos ainda na fila) e notas da equipe aparecem só na tela, nunca no impresso; as notas não aparecem no portal do cliente. O desenho é um só para os dois (`lib/demonstrativo.ts`).

**O Balanço é um balanço: fecha por partidas dobradas** (`lib/balanco.ts`). Cada lançamento tem duas pernas: a conta bancária ou o cartão em que o dinheiro passou e a conta do plano em que foi classificado. O caixa de cada conta é o saldo de abertura mais todos os lançamentos até a data (o que o banco mostra); o cartão é dívida. As contas de ativo e de passivo do plano acumulam desde o começo, não só no ano. Por isso o empréstimo pago sem o saldo inicial lançado fica negativo, exatamente como no QuickBooks. O patrimônio tem as contas "fora do resultado" do plano (retirada e aporte do sócio), o Retained Earnings e o resultado do ano até a data (Net Income). O Net Income é a mesma conta da DRE, só com o livro aprovado, e bate com ela ao centavo. **O Balanço não mostra Opening Balance Equity nem Transfers in Transit (decisão do sócio, 11/2026).** Os dois compõem o Retained Earnings, que soma quatro partes: o resultado dos anos anteriores, a conta "Retained Earnings" do plano, o saldo de abertura das contas (inclusive a conta "Opening Balance Equity" que vem da importação do QuickBooks) e as transferências ou pagamentos de cartão com uma ponta só até a data. É o que o contador faz no QuickBooks ao zerar o Opening Balance Equity. Só apagar as duas linhas deixaria o Balanço sem fechar. A composição aparece nas notas da equipe, com o saldo de abertura de cada conta: um saldo de abertura muito acima do patrimônio do ano anterior indica histórico faltando ou conta cadastrada em dobro. Uma linha não existe no QuickBooks e aparece só quando há o que mostrar: **Transactions Awaiting Review**, o líquido do que ainda está na fila até a data (o dinheiro já passou pelo banco, a classificação ainda não). O **saldo de abertura** de cada conta é deduzido de uma referência, um saldo conhecido numa data: a conciliação concluída, o saldo corrido do extrato importado (no fim do dia) ou o saldo informado pelo banco. **Vale a mais recente da data do Balanço ou de antes, nunca uma de depois.** Um Balanço de período fechado não pode mudar com o que acontece depois dele. A primeira versão partia do saldo de hoje do banco e desfazia os lançamentos posteriores; no CD da Activation Church, que quase não tem movimento no Plaid, o mesmo Balanço de 31/12/2025 deu valores diferentes em dois dias. Conta sem saldo conhecido até a data fica só com os lançamentos do sistema. As notas da equipe a apontam, com a estimativa pelo saldo posterior para conferir com o extrato. Para o Balanço de fim de ano, o caminho é concluir a conciliação de dezembro de cada conta com o saldo final do extrato. A conta que fica fora do demonstrativo por não ter saldo nem lançamento até a data é apontada num aviso no **topo** da tela (para a equipe, com os nomes; para o cliente, só que o Balanço é preliminar) — o cartão da Capital One, que só entrega 90 dias de histórico ao Plaid, sumia do Balanço de 2025 sem aviso à vista. O lançamento manual (cheque ainda não compensado, ajuste) não passa pelo banco e entra no caixa por cima — exceto o que foi marcado numa conciliação concluída até a data: esse estava no extrato e já está dentro do saldo conciliado. As notas da equipe dizem de onde veio o saldo de cada conta e avisam a conta sem referência, que abre em zero. Se o ativo não fechar com passivo mais patrimônio, o Balanço não sai.

**Cada linha do Balanço abre os lançamentos que a compõem — só para o sócio e o gerente (decisão do sócio, 11/2026).** Clicando no nome da linha: a conta bancária ou o cartão mostra o saldo do extrato de que partiu (a conciliação, o extrato importado ou o banco), o que entrou e saiu depois dele até a data e o lançamento que soma por cima (manual não conciliado); a conta do plano (ativo, passivo, patrimônio) mostra os lançamentos acumulados desde o começo; o Retained Earnings mostra as suas partes — o resultado de cada ano anterior (que abre na DRE daquele ano), o saldo de abertura de cada conta (que abre a conta) e as transferências e pagamentos de cartão com uma ponta só, listando só os que sobram depois de parear os de mesmo valor e sinal oposto em até 7 dias (é ali que aparece um pagamento lançado em dobro); a **Transactions Awaiting Review** mostra a fila até a data e diz, em cada lançamento, **onde ele aparece no Banking** — ou por que não aparece. O Net Income abre a DRE do ano até a data. A conta do detalhe é a mesma do Balanço, e a soma das partes é o número da linha ao centavo; se não for, o detalhe não sai. Quem pode é por nível, não por autorização individual: o assistente e o cliente pelo portal veem o Balanço sem link, e o endereço direto do detalhe é recusado para eles. **Por que o Banking pode dizer "Para revisar: 0" com a fila do Balanço cheia:** o Banking mostra o ano escolhido no seletor (a tela abre no ano corrente) e só as contas ativas têm cartão; o Balanço conta tudo o que não foi aprovado até a data dele, de qualquer ano, de conta desativada ou sem conta, e com qualquer situação. O detalhe da fila é o caminho para achar cada um.

**A DRE é só resultado (decisão do sócio).** Receita, custo, despesa e os "outros" dos dois lados. O que é de balanço — transferência entre contas do cliente, pagamento de cartão, ativo, passivo, retirada e o que o plano marca como fora do resultado — não aparece nela, nem como seção informativa; o saldo das contas está no Balanço. Transferência, pagamento de cartão e a saída da conta de passagem do caixa ficam fora mesmo que a conta falte no plano de contas (conta fora do plano entra como despesa, para não sumir do demonstrativo). Se o plano de contas não puder ser lido, a DRE não sai — sem ele, toda conta pareceria despesa.

**Lançamento de diário (razão geral) e cadastro de bens com depreciação (decisão do sócio, 12/2026).** Na ficha do cliente, aba Bookkeeping, duas vistas novas: **📓 Diário** e **🏗️ Bens** (no caixa da firma, as mesmas). O lançamento de diário são linhas de débito e crédito em contas do plano, que fecham entre si, **sem conta bancária** — é por onde entra no livro o que não passa pelo banco: a depreciação, o saldo de um bem que o cliente já tinha, a baixa de um bem e os ajustes de fim de ano. Ele entra na DRE, no Balanço (sem ir para "Transactions Without a Bank Account") e no Detalhe por conta; o Balanço continua fechando porque cada lançamento fecha. Não se lança em conta bancária nem nas contas que o sistema usa pelo nome (transferência, pagamento de cartão e as três do caixa da firma), nem nas sub-contas delas. Nada se apaga nem se edita: o lançamento errado se **estorna** — outro lançamento, na mesma data, com os lados trocados; por isso o estorno muda o período do original, inclusive de ano já fechado, e fica registrado com quem, quando e por quê. Lançar, estornar, cadastrar, editar, excluir e dar baixa em bem são do **sócio e do gerente**, com a própria senha e o motivo (princípio 3); a equipe com acesso ao cliente vê.

O **cadastro de bens** (móveis, equipamentos, computadores, veículos, máquinas, software, benfeitorias, imóveis sem o terreno) guarda a descrição, a data em que o bem entrou em uso, o custo, o valor residual, a vida útil em meses (a sugerida é o prazo do IRS da categoria, e se muda bem a bem) e as três contas: a do bem, a da depreciação acumulada e a da despesa. O custo vem de um de dois jeitos: a **compra já está no livro**, classificada na conta do bem (o sistema lista as compras candidatas, e cada compra se liga a um bem só), ou o bem é **anterior ao sistema** e o custo entra como saldo de abertura — com a depreciação acumulada do contador anterior até um mês, que também entra como saldo de abertura, e o cálculo começa no mês seguinte. A **depreciação é linha reta, mês a mês**: o mês em que o bem entrou em uso conta inteiro, o da baixa não, e o último ano leva exatamente o que falta. MACRS, Section 179 e depreciação bônus **não são calculados aqui** — o software da declaração calcula, com as escolhas que só a declaração conhece, e refazer seria ter duas fontes para o mesmo número. Para o livro igual ao fiscal, informa-se o **valor da declaração** de cada ano, que substitui o da linha reta naquele ano; os anos seguintes seguem em linha reta sobre o que falta. Lançar a depreciação é escolher o mês: o sistema mostra, bem a bem, o que o cálculo manda menos o que o livro já tem, e lança a diferença num lançamento só, no último dia do mês. Lançar duas vezes o mesmo mês dá zero, e mudar o cadastro entra como ajuste no lançamento seguinte. O bem que já tem lançamento depois do mês escolhido fica de fora, com o porquê. A **baixa** (venda, descarte, perda) lança a depreciação que faltava até o mês anterior e tira o bem do livro: o custo sai da conta do bem, a acumulada sai da acumulada e o valor contábil vai para a conta de ganho ou perda; o dinheiro da venda entra pelo extrato, classificado nessa mesma conta. Depois do saldo de abertura lançado, o custo e as datas não mudam (exclui-se e cadastra-se de novo, se ainda não houver depreciação); depois da primeira depreciação, também não mudam as contas do bem e da acumulada. Excluir o cadastro só antes de qualquer depreciação, e estorna o saldo de abertura.

O impresso **Fixed Asset Register** (numa data) traz o custo, a depreciação acumulada que está no livro, o valor contábil e a depreciação do ano por categoria, e os baixados à parte. Na tela vem junto a **conferência com o Balanço**: a conta da acumulada tem de bater ao centavo com os bens; diferença na conta do bem é quase sempre compra que ninguém cadastrou como bem (e que por isso nunca deprecia) ou custo em dobro (saldo de abertura e compra no extrato). O impresso **Journal** traz os lançamentos de diário de um período, com os estornos marcados. Os dois impressos saem em inglês, como os demonstrativos, e os históricos que o próprio sistema grava no livro também ("Depreciation through 11/2026 (3 assets)", "Opening balance: …", "Disposal: …", "Reversal of #3 — …"); a conferência, o pendente e o motivo de cada lançamento aparecem só na tela, em português. O plano de contas leva os lançamentos de diário e o cadastro dos bens junto quando uma conta muda de nome ou de grupo, recusa desativar conta usada por bem ativo e, para apagar uma conta que bem usa, pede a conta de destino. O relatório **General Ledger** completo (todas as contas, todos os movimentos) ainda não existe.

**O Voltar do relatório devolve à tela de onde ele saiu.** O relatório abre em aba nova; o Voltar fecha essa aba, e a tela de origem continua como estava — também depois de abrir o detalhe de uma conta e voltar à DRE. Quando o navegador não deixa fechar (o sistema instalado como aplicativo no celular, ou um link salvo), o Voltar leva à tela exata: a ficha do cliente na aba Bookkeeping → Relatórios, o livro do caixa da firma, a Contabilidade do portal ou o Financeiro com o quadro de relatórios aberto — sempre no período que estava escolhido. Para isso essas telas guardam a aba e o período no endereço da página.

### 4.3 Financeiro (faturamento)

Ciclo completo: **orçamento → fatura → cobrança → recebimento**.

**Documentos.** Orçamentos e faturas na mesma estrutura, distinguidos por tipo, com numeração sequencial por ano (`INV-2026-0001`) gerada no banco — à prova de duas pessoas emitindo ao mesmo tempo. Nascem como rascunho; enviar é ato consciente do gerente ou sócio. Itens vêm do **catálogo de preços** (`pricing_items`), e cada item guarda o **preço praticado** — reajuste futuro não altera fatura antiga. No seletor de serviço da fatura e do contrato aparece só o **nome** do serviço, sem o valor (decisão do sócio, 12/2026); o valor entra no campo Preço ao escolher e se ajusta ali. Serviços de nome igual no catálogo aparecem numerados — "(1 de 2)", "(2 de 2)" — para não ficarem idênticos.

**Orçamentos num lugar só: o Financeiro (decisão do sócio).** Havia um segundo módulo, a aba *Quotes* da ficha do cliente, com tabela própria (`quotes`) e link de pagamento saindo da própria cotação — o dinheiro entrava **fora do livro**: sem `invoice_payments`, sem a conta de passagem do caixa e sem conciliar com o repasse do Stripe. Saiu. O que ele fazia mora agora no Financeiro:

- **Cálculo da declaração pelos documentos** (pessoa física): no formulário do orçamento, *Calcular pelos documentos* preenche os itens pela tabela de Preços; a equipe revisa e salva (`lib/orcamento-automatico.ts`). Empresa não tem cálculo — a declaração dela depende de avaliação. Três correções em relação ao cálculo antigo: **todo 1099 contava como Schedule C** (o 1099-INT e o 1099-DIV vão no Schedule B, o 1099-B no Schedule D — cobrava-se do cliente um anexo que ele não tem); o 1098-T e o 1098-E não são hipoteca, nem o 1095-B/C pede o Form 8962; e serviço com `active` nulo era pulado. O 1099 sem tipo no nome conta como Schedule C e é dito à equipe.
- **Orçamento vira fatura** (*Virar fatura*, chave `criar`): uma fatura só por orçamento, com os mesmos itens e o desconto, no vencimento do orçamento (ou hoje, se ele já passou), ligada por `converted_from`. A fatura é que se envia, parcela e recebe. Parcelado não se copia: o cronograma nasce na fatura.
- **Orçamento não se cobra nem recebe.** A tela oferecia Lembrete, QR do balcão e Receber num orçamento enviado, e o recebimento manual e o QR aceitavam — o pagamento ficava pendurado num documento que ninguém cobra. As rotas recusam e a tela não oferece.
- **O cliente recebe o orçamento como orçamento.** O aviso dizia "Fatura EST-… — Ver e pagar a fatura" e levava a Pagamentos, que só listava faturas. Agora o texto é de orçamento e Pagamentos tem a seção *Orçamentos* (só leitura), com os itens; para aprovar, o cliente responde ou fala com a equipe.
- Os orçamentos **abertos** do módulo antigo se trazem pelo painel "módulo antigo" do Financeiro (sócio e gerente): cada um vira rascunho aqui e o antigo é encerrado com o motivo na trilha dele. Os **pagos pelo link antigo** só são listados — estão fora do livro e lançar é decisão do sócio; os parcelados pelo plano antigo também ficam, porque o plano já cobra.

De passagem, o mesmo funil de escopo nas rotas do Financeiro: o PATCH e o DELETE de `/api/billing/invoices` e as três entradas de `/api/billing/payments` conferiam QUEM chama e não QUAL cliente (por autorização individual, quem envia sem `verEmpresas` agia pelo id na fatura de uma empresa), e a lista mostrava documentos de cliente que o seletor escondia. E a página Pagamentos do portal mostrava "Nada a pagar" ✅ quando a consulta falhava.

**Formas de pagamento e o que cada uma permite:**

| Forma | Parcela? | Cobrança automática? |
|---|---|---|
| Cartão · ACH | ✅ | ✅ |
| Klarna | cliente parcela com eles | firma recebe integral na hora |
| Dinheiro · Zelle · Venmo · Cheque · Wire | ❌ | ❌ baixa manual |

Pagamento **dividido** é permitido (ex.: $50 em dinheiro + $50 no cartão); o que faltar continua em aberto. O que não se permite é parcelar nas formas manuais.

**Klarna** merece destaque: o cliente parcela com a financeira, a firma recebe o valor cheio imediatamente e **o risco de inadimplência deixa de ser da firma** — resposta direta ao histórico de contestação de cobrança.

**Débito em conta é confirmado, não presumido.** O ACH leva dias: tanto a fatura quanto a entrada de parcelamento entram como "em processamento" quando o cliente conclui, e só viram recebidas quando o banco confirma. Devolução fica na trilha e avisa o cliente. A primeira cobrança de uma mensalidade respeita a folga de 48 horas que o Stripe exige: se o dia acordado estiver perto demais, a cobrança vai para a ocorrência seguinte, no mesmo dia do mês.

**A fatura vai ao cliente por e-mail, sempre (decisão do sócio, 12/2026).** Toda fatura que sai — Enviar, Criar e enviar, Reenviar, Cobrar, a fatura dos contratos por fatura e a do mês dos contratos por débito — vai por e-mail e com aviso no portal, no idioma do cliente, e **cada tentativa fica registrada na trilha da fatura** com o resultado e o motivo. A fatura do mês do contrato por débito, que antes ia só para o portal, agora vai por e-mail dizendo quando o valor será debitado e que não é preciso fazer nada. Na lista do Financeiro, cada fatura enviada mostra se o e-mail saiu (✉️ com a data) ou não (⚠️, com o motivo ao passar o mouse). O que falhou é tentado de novo todo dia pela rotina das 14:00 UTC, por até 30 dias e até três vezes; se o conserto é de gente (cliente sem e-mail ou com e-mail inválido, ou o e-mail recusado várias vezes), a equipe recebe um alerta no painel, uma vez; se nenhum e-mail está saindo para ninguém (falta a chave do Resend ou o domínio não está verificado), a rotina para, avisa uma vez por dia e, consertado, manda tudo sozinha. Não se reenvia fatura paga, cancelada ou com débito em conta a caminho.

**Cobrança pelo Stripe.** Quando a equipe envia a fatura, o cliente recebe e-mail e aviso no portal. Em **Pagamentos**, no portal, ele clica em Pagar e o sistema abre **um link só com as três formas** — cartão, débito em conta (ACH) e Klarna; o cliente escolhe na página do Stripe, e se pedir Klarna a aprovação é feita ali mesmo (recusou, ele escolhe outra forma na mesma tela). A equipe também pode gerar esse link único no Receber, ou um link de forma específica, **pelo valor digitado**: cartão e débito em conta aceitam cobrança parcial (o restante segue em aberto e a fatura fica parcial), Klarna é sempre o saldo inteiro, e fatura parcelada só se quita por inteiro — a tela e a rota decidem o valor pela mesma regra. Todo link volta para o portal do cliente e vale 24 horas — no portal ele sempre tem um novo. Quando o cliente paga, o **webhook** descobre a forma usada pelo PaymentIntent (nunca pela lista oferecida), registra o pagamento, o gatilho do banco recalcula o saldo, a fatura vira Paga e o cliente é avisado — sem intervenção humana. Débito em conta leva dias: o pagamento entra como "em processamento" e só vira recebido quando o banco confirma (`async_payment_succeeded`); devolução fica registrada e o cliente é avisado. Recusas ficam registradas com o motivo.

**Fatura parcelada na emissão.** Quando a equipe parcela a fatura, o cliente recebe e-mail e aviso no portal; em Pagamentos ele paga a entrada (se houver) ou cadastra a conta bancária/cartão com o mandato ACH, sem cobrança imediata. A sessão do Stripe é criada na hora em que ele clica (`lib/plan-checkout.ts`, a mesma regra que a equipe usa), porque o link do Checkout expira em 24 horas.

**Estorno.** Sócio faz direto; gerente precisa de senha e motivo. O pagamento vai para `payment_reversals` antes de sair. Se veio do Stripe, o sistema avisa que a devolução do dinheiro precisa ser feita no painel do Stripe — apagar o registro não devolve nada.

**Dinheiro que volta sem passar pela equipe.** Reembolso feito no painel do Stripe, contestação (chargeback) perdida e débito ACH devolvido depois de confirmado tiram o dinheiro do caixa sem que ninguém aqui peça — e a receita continuava registrada como recebida. O webhook passou a desfazer o recebimento nesses três casos, pela mesma rotina do estorno manual (`lib/estorno-stripe.ts`): `payment_reversals` primeiro, recebimento depois, fatura reaberta, trilha em `invoice_audit` e alerta à equipe. A autoria fica como do Stripe, não de uma pessoa. Se o rastro não puder ser gravado, **o recebimento não é apagado** — nada se apaga sem rastro, e aqui não há humano conferindo. Duas exceções deliberadas: **reembolso parcial** não desfaz nada (o valor não bate; vira alerta para a equipe acertar à mão) e **contestação aberta** também não (o dinheiro está retido e pode voltar) — ela só alerta, porque há prazo para enviar comprovação. Contestação **perdida** desfaz sozinha: é fato consumado, não decisão da equipe. Débito devolvido avisa também o cliente, que precisa saber que a fatura reabriu.

**Alertas de cobrança saem quando deixam de valer (pedido do sócio, 12/2026).** O quadro "⚠️ Alertas de cobrança" da Central de Bookkeeping mostra só o que ainda pede ação. O aviso de débito que falhou sai sozinho quando a parcela ou a fatura daquela cobrança é paga ou cancelada (ou, no aviso antigo, que não sabe a cobrança, quando nenhuma parcela do parcelamento está mais com falha, ou quando o débito da mensalidade voltou a passar); o de plano parado e o de cadastro do débito que falhou, quando o cliente concluiu (o plano saiu da espera); o de débito em conta parado, quando o cliente não tem mais nenhum débito em conta a caminho; o de contrato não emitido e os do Stripe que parou de cobrar, quando o plano é encerrado ou volta a cobrar. **O aviso que se repete** — cada tentativa do Stripe, cada dia das rotinas, cada clique do cliente no cadastro que falha — aparece uma vez só, o mais recente. **Boa notícia** (parcelamento concluído, cobrança que voltou) avisa e sai depois de sete dias. **O resto sai à mão**, no botão "✓ Resolvido", que só aparece para quem tem a autorização de receber (gerente e sócio, ou quem o sócio autorizou) — devolução de cobrança a mais, contestação, e-mail que não saiu e afins pedem que alguém confirme que foi feito. Nada se apaga: o alerta fica guardado, marcado com quando, por quem (ou "automático") e por quê. Quem não pode abrir empresa não vê alerta de empresa — também na Central, que antes mostrava. Se o sistema não consegue conferir a situação (a leitura das parcelas falha, por exemplo), o quadro mostra todos os alertas em aberto e diz por quê, em vez de esconder algum. Migração: `sql/alertas-de-cobranca-v1.sql`; antes dela a lista já filtra, mas nada fica gravado e o botão não aparece.

**Impressão.** Toda fatura e orçamento gera documento formal com timbre, dados do cliente, itens, parcelas, pagamentos recebidos e saldo.

**Relatórios do sócio.** Botão Relatórios no Financeiro, visível e servido **só ao sócio** (`verRelatorios`; gerente e assistente recebem recusa na rota). Seis relatórios impressos, no mesmo padrão dos contábeis, com período escolhido: **Faturamento por mês** (emitido, recebido e em aberto), **Recebimentos** (por forma e por cliente, com Klarna como financiado), **Contas a receber** (por cliente, com atraso em faixas), **Contratos e parcelamentos** (receita recorrente mensal dos contratos ativos e parcelas a receber), **Faturamento por serviço** (por item do catálogo) e **Estornos e cancelamentos**. Orçamentos, rascunhos e faturas canceladas ficam fora do faturamento. **Cada linha abre o que a compõe** (decisão do sócio, 12/2026: "todos os relatórios clicáveis"): o mês abre as faturas emitidas e o que entrou nele; a forma de pagamento e o cliente, os recebimentos; o cliente em aberto, as faturas com o atraso; o contrato, as faturas que ele gerou; o serviço, os itens faturados — e o número de cada fatura abre a fatura impressa. O detalhe é só do sócio, como os relatórios; é lido pelo mesmo leitor e somado pela mesma conta do relatório, mostra lado a lado o número do relatório e a soma do detalhe, e não abre se os dois não baterem. O mês do recebimento é o do escritório (Malden), não o do servidor; o "a receber" do parcelamento é o saldo da fatura (o mesmo "Falta pagar" da aba Parcelamentos), no relatório e no painel; os relatórios leem tudo, em páginas, e consulta que falha é erro, não zero. As contas ficam em `lib/relatorios-financeiro.ts`, sem banco, com teste (`testes/relatorios-financeiro.mts`); a leitura, em `lib/relatorios-financeiro-servidor.ts`.

**Aviso antes do débito.** Todo dia, uma rotina agendada na Vercel (`vercel.json` → `/api/cron/billing-reminders`, protegida por `CRON_SECRET`) encontra os planos ativos cujo débito cai em **três dias** — contrato no débito pela régua dele (o trimestral, de três em três meses), parcela pelo cronograma — e avisa o cliente (contrato por fatura não tem débito e não recebe este aviso): por SMS quando há consentimento, senão por e-mail, e sempre com aviso no portal. Cada aviso fica em `plan_audit` (`reminder_sent`, com canal, data e valor) e tem chave única por plano e data, então rodar duas vezes no dia não duplica. As regras de data são as mesmas do checkout e do cronograma (`lib/plans.ts`).

### 4.4 Planos e contratos

**O contrato recorrente tem um cadastro só (decisão do sócio: juntar os planos com os contratos recorrentes e eliminar os planos).** Mora no Financeiro → Contratos; a ficha do cliente só mostra os contratos dele e aponta para lá. Um contrato é **bookkeeping** (mensal, com transações incluídas por mês e valor por excedente) ou **serviço recorrente** (payroll, sales tax…), e é o **molde de uma fatura**: linhas (serviço do catálogo ou texto livre, quantidade, preço), **desconto em dólar** e o total derivado delas. Repete **semanal, quinzenal, mensal, trimestral ou anual**. Nos três últimos, num **dia do mês (1 a 28)**, numa régua ancorada no início (trimestral de 10/jan cobra jan · abr · jul · out). No **semanal** e no **quinzenal** (decisão do sócio, 12/2026), a régua anda em **dias** a partir do início, e o dia da semana do início é o da cobrança: o semanal que começa numa sexta cobra **toda sexta**; o quinzenal cobra a cada **duas semanas**, sexta sim, sexta não — quinzenal aqui não é "dia 1 e dia 15". Cada cobrança tem a sua fatura (o período dela é a data, não o mês) e a tela diz quando cobra por extenso ("toda sexta-feira", "sexta-feira, a cada 2 semanas", "dia 5"). **Bookkeeping é só mensal**: a franquia de transações é por mês. E se cobra de **uma de duas formas**, escolhida na criação e que não muda depois:

- **Débito automático** — o cliente aceita o contrato (por clique, no portal ou no balcão) e cadastra cartão ou conta no Stripe; a assinatura do Stripe debita no intervalo do contrato, a partir da primeira data da régua. A fatura de cada cobrança nasce quando o Stripe a finaliza, com os itens do contrato quando a conta deles bate com o que foi debitado.
- **Fatura do sistema** — uma rotina diária emite a fatura do período no dia, com vencimento em **N dias** (Net 15, Net 30), põe no portal, manda por e-mail e anda a régua; o cliente paga pelo portal (cartão, débito em conta, Klarna) ou diretamente à firma. Não há débito automático, nem aviso de "vamos debitar", e o contrato assinado diz isso.

O contrato nasce **rascunho**: nada é cobrado até ser **ativado** (fatura — pela equipe, ou pelo aceite do cliente) ou o cliente **cadastrar o débito**. **Editar** — itens, desconto e prazo — vale a partir da **próxima cobrança** e pede senha e motivo (no débito, o preço da assinatura no Stripe muda sem cobrança proporcional). **Mudar o intervalo ou a forma de cobrar é encerrar e criar outro.** **Pausar** é reversível e não cobra o período parado; **encerrar** pede senha e motivo, cancela a assinatura no Stripe (se o Stripe recusar, nada é encerrado) e **não volta**. Tudo fica na trilha do contrato, gravada antes da mudança. O valor de cada cobrança é o do período (num trimestral, o do trimestre; num semanal, o da semana); a receita recorrente **mensal** traz cada contrato para o mês: ÷ 3 no trimestral, ÷ 12 no anual, × 52 ÷ 12 no semanal e × 26 ÷ 12 no quinzenal (um mês não tem quatro semanas exatas). No débito, o aviso de três dias antes sai a cada cobrança — no semanal, toda semana.

**Parcelamento** é outra coisa: é sempre de uma fatura de serviço realizado, com entrada, e nasce no Financeiro (fatura → Parcelar).

**A aba Parcelamentos mostra o que falta pagar e abre a fatura.** Cada linha traz **Falta pagar** — o saldo da fatura, total menos o que já foi recebido, com a entrada ainda não paga dentro; no parcelamento cancelado, o saldo segue em aberto na fatura e continua à mostra. O número da fatura abre a fatura em outra aba, para conferir ou imprimir, para quem pode abri-la pela regra da lista de faturas; para os outros, o número leva um 🔒 e a tela diz como liberar (a autorização de consulta, pedida em Faturas). Na fatura impressa, o bloco do parcelamento termina em **Falta pagar** com quantas parcelas estão em aberto; parcela de parcelamento cancelado sai como "cancelada" (não "a vencer"); e, com parcela em aberto, o rodapé diz "Pagamento conforme o parcelamento acima" — o vencimento gravado na fatura é o da 1ª parcela, e "Pagamento até" ele dizia ao cliente que a fatura inteira vencia ali.

**Excedente de transações (bookkeeping).** A franquia do contrato é **por mês** (o formulário pede "transações incluídas/mês" e o contrato assinado promete "até N por mês"). A apuração é **anual**: a franquia do período é o número mensal × os **meses de vigência** no ano, contados da **primeira cobrança** (contrato criado em 20/08 com débito no dia 5 vale de setembro a dezembro). Mês de pouco movimento compensa mês de muito. Só contam os lançamentos dentro da vigência — histórico importado de antes do contrato não vira excedente. No **ano em curso** a franquia vai até o mês corrente, e a tela avisa que o número é parcial. O bookkeeping **só conta**: cobrar excedente se faz pelo Financeiro, com uma fatura, sob a mesma alçada de qualquer cobrança. A conta mora em `lib/excedente-transacoes.ts` e é a mesma no quadro do cliente e na central de bookkeeping.

O **dia da cobrança é definido no acordo** (1 a 28), não mais fixo. Um cliente pode ter vários serviços mensais, mas o sistema impede dois planos ativos do mesmo serviço — evita cobrança duplicada.

**Contrato** gerado pelo sistema, em português ou inglês conforme o cliente, com timbre e dez cláusulas: objeto, preço, autorização de débito, obrigações, prazo, atraso, entrega, confidencialidade, **autorização ACH** e o fecho. O contrato **recorrente** fecha com a cláusula do **aceite eletrônico** (abaixo); o parcelamento continua assinado via **DocuSign**, com campos preenchíveis pelo cliente (banco, tipo de conta, routing, account) e rubrica.

**Aceite por clique do contrato recorrente (decisão do sócio, 12/2026).** O contrato recorrente saiu do DocuSign, que fica para o Form 8879 e o parcelamento. A equipe clica **Enviar p/ aceite** e o cliente recebe por **e-mail um link pessoal** (decisão do sócio: "pelo e-mail, como eu tinha pedido"): ele abre, lê e aceita **sem login nem senha** — serve também a quem nunca teve acesso ao portal. Quem tem portal vê o mesmo contrato em Pagamentos. Ele lê o contrato inteiro na tela, marca **"Li o contrato acima e aceito os termos"** e clica: no **débito**, vai direto ao Stripe cadastrar o cartão ou a conta; no **contrato por fatura**, o aceite **ativa o contrato** — e, se a primeira cobrança é hoje, a fatura sai na hora. Com o cliente na mesa, a equipe faz o **aceite no balcão**: mostra a tela, ele marca e digita o nome, e sai o QR do cadastro no Stripe para ele fazer no próprio telefone. A equipe também pode ativar o contrato por fatura e mandar o link do débito sem o aceite (decisão do sócio) — a lista diz, em cada contrato, se há aceite e de quando, e o link sem aceite vem com um aviso.
O aceite é a prova e fica em `client_acceptances`, tabela que o sistema só **acrescenta** (nem a chave do servidor altera ou apaga uma linha): o **texto exato** que o cliente viu e o sha256 dele, a versão da redação, **quem** (o login do portal; a pessoa da equipe e o nome digitado no balcão; ou, pelo link, **qual link** e para **qual e-mail** ele foi), **quando**, o IP, o navegador e os **termos comerciais** (valor, linhas, desconto, intervalo, datas, prazo, franquia). O cliente recebe a cópia por e-mail. Três regras dão valor à prova: o texto aceito tem de ser o texto **de agora** (contrato editado entre abrir e aceitar é recusado — "leia de novo"); o aceite vale **só para aquele contrato** e só enquanto os termos são os aceitos (editado depois, o aceite fica velho e o cliente aceita de novo antes de cadastrar o débito; no contrato que já cobra, a edição vale da próxima cobrança, como sempre, e a lista só informa); e só o **último** aceite conta. O contrato assinado no DocuSign antes disso continua valendo como aceite — se não foi editado depois da assinatura. A cláusula do aceite cita o E-SIGN Act e a lei de Massachusetts (M.G.L. c. 110G); a redação dos textos (`lib/texto-de-aceite.ts`, versionados) é do sócio. Migração: `sql/aceite-por-clique-v1.sql` — antes dela, os contratos seguem pelo DocuSign e a tela diz por quê.

**O link do aceite** (`sql/aceite-por-link-v1.sql`, que roda depois da do aceite). Sem login, quem identifica o cliente é o link — a prova de que ele tinha acesso à caixa de e-mail para onde o link foi, como no DocuSign. Por isso: o link é uma chave aleatória que só existe no e-mail (o banco guarda apenas a impressão digital dela) e vai depois do `#` no endereço, parte que o navegador não manda ao servidor; vale **30 dias**; é **um por contrato** — reenviar encerra o anterior; deixa de valer se o **e-mail do cadastro mudar** (ele foi para o endereço de antes); e só abre o contrato do cliente para quem foi enviado. Link vencido ou substituído diz ao cliente para pedir outro, no idioma dele, e a lista do Financeiro mostra até quando o link vale e avisa quando venceu. Por onde o pedido vai: com e-mail que sirva, o link; sem e-mail, o portal para quem tem login; sem os dois, o aceite é no balcão (ou cadastrar o e-mail na ficha). Contrato encerrado não aceita nada pelo link. Depois do cadastro no Stripe, o cliente volta a uma página que também não pede login. Antes da migração do link, "Enviar p/ aceite" segue pelo portal e a tela diz por quê.

**Cartão guardado para serviços avulsos (decisão do sócio, 12/2026).** O cliente pode autorizar que o cartão fique guardado no Stripe para a firma cobrar os serviços que ele pedir, além do contrato: marcando a caixa a mais no aceite do contrato, pelo portal (Pagamentos → cartão para serviços avulsos) ou no balcão, no quadro de Receber. A autorização diz o que pode ser cobrado (só fatura dele, pelo valor da fatura), quando (depois que a fatura for por e-mail, com recibo), como contestar e como cancelar (portal ou e-mail), e fica gravada como o aceite. O número do cartão fica no Stripe; o sistema guarda a referência, a bandeira, os quatro últimos dígitos e a validade. No **Receber**, quem tem a chave `receber` vê **Cobrar no cartão salvo** e cobra com um clique, pelo valor digitado (a mesma regra do "Cobrar no cartão"); a baixa vem do webhook do Stripe, como em todo pagamento. Não se cobra: rascunho, orçamento, fatura do débito automático (o Stripe já cobra), fatura parcelada, débito em conta a caminho, cartão vencido, nem fatura cujo e-mail não tenha saído (a autorização promete a fatura por e-mail antes da cobrança — reenviar resolve). **Conta bancária guardada não se cobra assim**: a cobrança avulsa em conta pede a aprovação do cliente a cada vez — por enquanto, pelo link de pagamento; a aprovação por um clique no e-mail é a fase seguinte. Cada pedido de cobrança fica na trilha da fatura **antes** de ir ao Stripe, e dois cliques (ou duas pessoas) na mesma fatura não cobram duas vezes. O cliente cancela a autorização no portal; a equipe remove com motivo.

**Dados de cartão nunca são coletados no documento** — o cliente cadastra em ambiente seguro do Stripe, e o contrato autoriza a cobrança naquele método. Mantém a firma fora do escopo PCI pesado.

O botão **Ver contrato** abre a prévia sem tocar no DocuSign, para conferência antes do envio.

**Assinatura no portal (DocuSign — parcelamento e, antes da migração do aceite, o contrato recorrente).** Enviar o contrato libera o plano e avisa o cliente (e-mail da firma e aviso no portal). Em Pagamentos, ele clica em **Assinar contrato**: a tela do DocuSign abre embutida (assinante com `clientUserId`), ele assina o contrato — que já contém a **autorização de débito automático** — e, ao terminar, o sistema confere a assinatura pela API do DocuSign (nunca pelo parâmetro de retorno), registra `contract_signed_by_client` em `plan_audit` e o leva **direto ao Stripe** para cadastrar a conta bancária (ACH) ou o cartão. Enquanto o contrato não está assinado, o plano não aceita cadastro de débito. A firma assina depois, pelo e-mail do DocuSign; quando o envelope completa, a equipe atualiza o status e o PDF assinado é arquivado. O envio por e-mail do DocuSign (fluxo antigo) continua disponível com `viaEmail`.

### 4.5 Comunicação

**SMS** pelo Twilio, número (857) 837-2327. Envio com três travas obrigatórias: cliente autorizou, não pediu STOP, e tem celular válido. A verificação fica dentro da biblioteca de envio — nenhum fluxo novo consegue burlar por esquecimento. Toda mensagem sai identificada e com "Reply STOP to opt out".

**Consentimento** registrado com data, hora, IP, origem (portal, equipe ou palavra-chave) e o texto exato que o cliente viu. O histórico nunca é sobrescrito.

Três caminhos alimentam esse registro: o **próprio cliente, no portal** (a prova mais forte: ele lê o texto versionado em `lib/sms-consent-text.ts`, marca que concorda e ficam IP e navegador); a **equipe, na ficha do cliente** (exige descrever como o cliente autorizou); e a **palavra-chave por SMS** (webhook `/api/sms/webhook`, assinatura da Twilio conferida). STOP e equivalentes gravam o cancelamento e a biblioteca de envio passa a recusar na hora. START só reativa quem já tinha autorizado antes — um START de quem nunca autorizou não cria consentimento. Mensagens de texto comuns entram na fila do Atendimento no canal `sms`, sem passar pelo bot.

**WhatsApp** pela API do Twilio, com atendimento pelo portal: bot responde consultas de status primeiro, escala para humano quando não souber. Mensagens saem como Peace on Tax; a autoria fica visível só para a equipe. Respeita a janela de 24 horas da Meta — fora dela, apenas templates aprovados.

---

## 5. Integrações

| Serviço | Para quê | Situação |
|---|---|---|
| **Supabase** | banco, autenticação, arquivos | ✅ operando |
| **Stripe** | pagamentos, links, Klarna, ACH | ✅ operando em produção |
| **Plaid** | importação bancária automática | ✅ operando |
| **DocuSign** | assinatura de contratos | ⚠️ chave corrigida, falta testar |
| **Resend** | e-mails transacionais | ✅ operando |
| **Twilio SMS** | avisos e cobrança | ⏳ campanha A2P em aprovação |
| **Twilio WhatsApp** | atendimento e bot | ⏳ cadastro na Meta |
| **Anthropic** | apoio à classificação | ✅ operando |

---

## 6. Auditoria

Cada área guarda sua própria trilha, com quem fez, quando, em que nível e por quê:

`invoice_audit` (faturas) · `payment_reversals` (estornos) · `client_audit` (cadastro) · `plan_audit` (contratos) · `quote_audit` (orçamentos) · `bank_account_audit` (contas bancárias) · `journal_entries` (lançamentos de diário: o motivo e quem lançou ficam no próprio lançamento, e o estorno aponta o original) · `fixed_asset_audit` (cadastro de bens) · `sms_consent_log` (consentimento) · `sms_messages` (mensagens).

Além do valor operacional, essa trilha existe por uma razão concreta: **num questionamento de cobrança, o que protege a firma é o registro** — contrato assinado, autorização datada, aviso enviado e histórico de pagamentos.

---

## 7. Verificação

Existe um script de auditoria na raiz do projeto (`npm run auditoria`, arquivo `auditoria.mjs`; `auditoria.ps1` é a versão original em PowerShell) que confere os invariantes do sistema: o motor de regras nos três pontos, transferências, cartões, isolamento non-profit, formato de datas, permissões em todas as rotas do financeiro, assinatura dos webhooks do Stripe e da Twilio, travas do SMS, lista fechada de APIs públicas e integridade dos arquivos (acentos corrompidos, BOM, `.bak` versionado).

Junto dele, `npm run typecheck` e `npm run lint` são a trava de qualidade — a Vercel publica mesmo com erro de tipo, então esses três comandos rodam antes de cada push.

Rodar antes de cada sessão de trabalho mostra em segundos o que está realmente instalado — evita horas investigando sintomas de código antigo.

---

## 8. O que falta

**Em andamento, dependendo de terceiros:**
- Campanha A2P do SMS (suporte do Twilio)
- Cadastro do WhatsApp Sender (Meta)
- Teste do envio de contrato pelo DocuSign

**Construído desde a versão anterior deste documento** (conferido no código em 3 de setembro de 2026):
- Tela de **Atendimento** (fila e conversa) em `app/dashboard/atendimento`, com as rotas de fila, conversa, envio e atribuição
- Webhook de recebimento do WhatsApp e o bot de consultas (`lib/wa-bot.ts`), determinístico, nível `publico` por padrão
- Consentimento de SMS **no portal do cliente** (cartão na página inicial, texto versionado) e webhook de SMS recebido com STOP/START/HELP, dedupe por SID e encaminhamento de texto livre ao Atendimento. Migração: `sql/sms-consentimento-portal-v1.sql`
- **Aviso de cobrança três dias antes do débito**: cron diário na Vercel, SMS com fallback para e-mail e aviso no portal, trilha em `plan_audit`. Exige a variável `CRON_SECRET` no ambiente
- **Importação do histórico do QuickBooks** pelo relatório exportado (`/api/bookkeeping/import-quickbooks`, prévia com contas, tipos e categorias antes de gravar)
- Tela de **novo serviço mensal** nos Planos (payroll, sales tax…), com item do catálogo, valor e **dia da cobrança (1 a 28)** escolhidos no acordo; o formulário de bookkeeping ganhou o mesmo campo. O contrato passou a ler o dia acordado (antes lia uma coluna inexistente e imprimia sempre dia 5) e tem cláusulas próprias para serviço mensal, sem a regra de transações incluídas

- **Fornecedores e clientes (Listas)** passou a permitir mudar o escopo do cadastro (geral × de um cliente), o tipo e a conta contábil — antes só renomeava, e o cadastro geral nem editava. Trocar a conta ajusta também a regra que classifica o nome, senão a conta voltaria na importação seguinte. Escopo geral é de gerente ou sócio. Migração: `sql/payees-escopo-v1.sql`
- **Painel da equipe refeito** (`/dashboard`): sócio vê resultado do mês com comparação contra o mesmo período do mês anterior, recebido no ano, recorrente contratado, contas a receber com aging e 12 meses de recebimentos; gerente e assistente veem carteira, operação e agenda. A fila do bookkeeping deixou de ser um número só: **sem classificação** (`pending`) e **aguardando aprovação** (`auto`) são contas separadas, por cliente — juntas, o número não se mexia quando a equipe classificava. O contador de "documentos com classificação incerta" saiu: não existe estado de conferido em `documents`, então ele só crescia. Contas em `lib/painel.ts`; migração: `sql/painel-v1.sql`

- **Texto de regra não pode ser jargão do banco.** A sugestão do modal era as três primeiras palavras do extrato — em banco que começa com "PURCHASE AUTHORIZED ON", a regra nascia com esse texto e casava com todo lançamento (foi assim que Payroll Fees engoliu BJ's e Facebook). Agora a sugestão tira o jargão (`lib/regra-texto.ts`), a rota recusa texto genérico ao criar ou editar, a lista de regras marca as que já existem assim, e o "Aplicar regras" avisa quando uma regra sozinha leva um quarto dos lançamentos. O motor de casamento não mudou.

- **Plano mensal e parcelamento são coisas diferentes (regra do sócio).** *Plano* (bookkeeping, payroll, sales tax) é mensal: cada débito pago vira uma fatura própria do mês, quitada, com item, recebimento e trilha (`invoice_audit.recurring_invoiced`), e o plano pode ser cancelado. *Parcelamento* é sempre de uma fatura de serviço realizado: nasce no Financeiro (fatura → Parcelar), cada parcela dá baixa na fatura de origem, e **não se cancela — só se quita antecipadamente**: o recebimento manual do saldo na fatura encerra o débito no Stripe, liquida as parcelas restantes e conclui o plano (`plan_audit.paid_off_early`). Antes do débito começar, desistir devolve a fatura à cobrança à vista. A tela de Planos não cria mais parcelamento solto.
- **Primeiro emite, depois cobra.** A fatura da mensalidade nasce em aberto quando o Stripe finaliza a invoice (`invoice.finalized`, antes do débito) e guarda `invoices.stripe_invoice`; o `invoice.paid` só dá baixa. Se o débito falhar (NSF, cartão recusado), a fatura **fica em aberto** com o motivo em `invoice_audit.charge_failed` (parcela fica `failed` com `last_error`), e a equipe e o cliente recebem a **próxima tentativa que o Stripe marcou** — a data, ou o aviso de que **não haverá nova tentativa automática** (no débito em conta o Stripe não tenta de novo, a menos que a opção esteja ligada no painel; e, ligada, no máximo duas vezes em 40 dias e só por falta de fundos). A mensagem nunca promete uma tentativa que não está marcada; a equipe pode **cobrar novamente** (`/api/billing/recharge`, botão no Receber) ou receber por fora (Zelle, dinheiro): a baixa manual marca a invoice do Stripe como paga fora dele e a fatura **sai da linha de cobrança**. Recebimento manual em fatura com cobrança automática: na mensalidade, só o saldo inteiro; no parcelamento, **qualquer valor numa parcela escolhida** (regra do item seguinte, de 11/2026) ou o saldo inteiro (quitação antecipada). Migração: `sql/cobranca-por-fatura-v1.sql`. O endpoint do Stripe assina nove eventos.
- **Parcela recebida por fora: quem recebe escolhe a parcela, ela não é debitada no mês dela e o que passar abate do fim (decisão do sócio, 11/2026).** Substitui a regra de 10/2026 (só o valor exato da próxima parcela, e "o Stripe cobra uma a menos" no fim), que tinha um defeito invisível: o débito do mês da parcela paga em Zelle acontecia **mesmo assim** — ia para a parcela seguinte — e só a última deixava de ser cobrada; o cliente pagava por fora e era debitado no cartão no mesmo mês. Agora, em Financeiro → Receber, a fatura parcelada mostra o cronograma e quem recebe **clica na parcela que está sendo paga**; antes de registrar, a tela mostra o que vai acontecer, pela mesma regra que o servidor aplica (`lib/recebimento-parcelado.ts`, com teste). **Pagou o valor da parcela:** ela fica paga e o Stripe não a debita. **Pagou a mais** (deve $350, paga $500): a parcela fica paga e os $150 abatem da **última parcela para trás** (a última passa a $200). **Pagou a menos:** abate da própria parcela, e o Stripe debita só o que falta. **Cada débito do Stripe sai com o que falta da parcela daquele período** — faltando $10 na última, o débito é de $10: a cobrança do mês nasce em rascunho e, cerca de uma hora antes do débito, o sistema põe nela um abatimento até sobrar o que falta (zero, se a parcela está paga). **Exige o evento `invoice.created` assinado no endpoint do Stripe** (Developers → Webhooks → endpoint → Add events; quinze no total). Três recusas, todas por limite do Stripe e todas dizendo o valor que serve: a parcela cujo débito já foi emitido (em andamento ou recusado) só se recebe inteira; a **primeira** cobrança de um agendamento o Stripe debita sem rascunho, então também só inteira — enquanto o cliente ainda não cadastrou o cartão não há essa limitação, porque o agendamento vai nascer do cronograma já abatido —; e nenhuma parcela pode ficar com menos de US$ 0,50 a cobrar. **Redes de segurança:** se o abatimento não chegar a tempo, a cobrança de parcela paga é anulada antes do débito; a de parcela abatida sai inteira, a equipe é avisada e o excedente abate do fim quando o débito cair (o que não couber vira alerta de reembolso). Débito **menor** que o que falta (um estorno depois do abatimento, ou crédito do cliente no Stripe) não dá a parcela por paga: ela fica em aberto com o resto e a equipe é avisada. A cobrança de $0 de uma parcela paga antes do agendamento é amarrada à parcela dela — sem isso a seguinte pegaria a parcela errada e o cronograma inteiro escorregaria. A amarração é **por período**: cada cobrança do Stripe vai para a parcela de menor número ainda sem cobrança, esteja ela em aberto ou paga por fora. **Estorno** de um recebimento assim devolve a cada parcela exatamente o que ele cobria, mesmo que o Stripe já tenha debitado alguma delas depois; o que o Stripe não volta a cobrar (o período já passou, ou o plano acabou) a mensagem diz quanto receber por fora, parcela a parcela. Não conferido deste ambiente: as chamadas ao Stripe (não há chave aqui); os parâmetros conferem com a biblioteca oficial, e o resto foi exercitado pela rota de verdade. Sem migração. A **entrada** do parcelamento paga por fora ainda não tem caminho.
- **Encerrar parcelamento ou contrato no Stripe deixou de dar crédito escondido ao cliente.** Cancelar um *agendamento* no Stripe, sem dizer nada, credita ao cliente a parte não usada do período já cobrado e guarda no saldo dele lá — que abate sozinho a próxima cobrança daquele cliente, sem o sistema saber (a fatura seguinte ficaria "parcial" sem explicação). Quitação, cancelamento de parcelamento e encerramento de contrato por débito passam a cancelar **sem proporcional**; devolver parte do mês, quando for o caso, é decisão da equipe, com rastro. Vale daqui para a frente: cliente que já tenha crédito de um encerramento antigo aparece no Stripe em Customers → (cliente) → *Credit balance*.
- **O link do e-mail de cadastro voltou a aparecer.** O convite do portal chegava com o botão "Create My Account" e o título da marca em branco sobre branco: o fundo era um degradê, que o Gmail e o Outlook descartam, e o texto é branco — o cliente não achava onde clicar. Agora o botão e o cabeçalho têm **fundo azul-escuro sólido**, no formato que todos os leitores de e-mail respeitam (inclusive o Outlook do Windows, que ignorava até a cor sólida posta no próprio link), e embaixo do botão vai o **endereço por extenso**, para o cliente copiar se o botão não abrir. Vale para o convite do cliente, o convite da equipe, o e-mail de acesso ao portal e todos os avisos com botão (cadastrar o débito automático, assinar o contrato, ver a fatura). Sem migração.
- **Receber a parcela direto na aba Parcelamentos.** Cada parcelamento em andamento ganhou o botão **Receber parcela** na própria linha (Financeiro → Parcelamentos), que abre o mesmo quadro de recebimento da lista de faturas, já com as parcelas para clicar. Antes o recebimento só existia na lista de faturas — que mostra as do dia —, e não havia onde dar baixa numa parcela paga por Zelle, cheque ou dinheiro, nem na que o débito recusou. O botão aparece no parcelamento ativo, no de débito recusado, no pausado e no que ainda espera o cliente; não aparece no cancelado nem no concluído (o saldo que sobrou se recebe como fatura comum). Pede a mesma permissão de receber. Quando o parcelamento ainda espera a **entrada**, o quadro avisa que o valor registrado vai para as parcelas — a entrada continua sendo paga pelo link do portal. Sem migração.
- **DocuSign: o aviso e o diagnóstico passam a levar de verdade à produção.** O aviso de ambiente de teste dizia para trocar dois endereços e sugeria um servidor; quem seguisse continuaria com a chave, a conta e o usuário do teste e cairia em erro de autenticação. Sair do teste pede: o **Go-Live** da chave de integração no DocuSign; na conta de produção, uma **chave RSA nova** e os números de **usuário** e de **conta** de produção; o **consentimento** dado de novo, em produção; os dois endereços de produção no Vercel; e, para o **Form 8879**, o **ID Check** do DocuSign (verificação de identidade por perguntas) ligado na conta, contratado à parte e cobrado por uso. O aviso agora diz isso e aponta o diagnóstico (`/api/signatures/diag`, sócio ou gerente), que no ambiente de teste devolve essa lista, passo a passo, e no meio da migração diz o endereço exato do servidor da conta. O diagnóstico deixou de dizer "todas as checagens passaram" enquanto o envio era recusado. Sem migração.
- **A competência da fatura mensal é o período do SERVIÇO** (`lines[0].period.start`), não `invoice.period_start` — conferido em dois eventos reais: numa cobrança de 05/09 cobrindo 05/09→05/10, o `period_start` da invoice apontava para 27/08 num cliente e 20/08 no outro. Lendo dali, toda fatura nascia com a competência do mês anterior.
- **Forma de pagamento, PaymentIntent e motivo de recusa não vêm no evento**: `invoice.payments` é campo expansível e o webhook nunca o traz. Quem precisa desses dados busca a invoice na API com `expand` (uma chamada, reaproveitada). Sem isso, todo recebimento era gravado como cartão, mesmo os de ACH.
- **Reprocessar cobrança já registrada é barrado por ESTADO** (fatura quitada, ou parcela paga com aquela invoice), não por sinal do Stripe: `paid_out_of_band` também sumiu do payload. Reenviar o mesmo evento dez vezes grava uma vez só. O webhook passou a ler a assinatura e o pagamento nos dois formatos da API do Stripe (`lib/stripe-invoice.ts`): a partir da versão Basil o `invoice.subscription` sumiu do objeto e as mensalidades pagas eram ignoradas em silêncio.

- **A fatura vai por e-mail sempre, e dá para ver se saiu (12/2026).** Os clientes diziam não ter recebido a fatura e ninguém tinha como conferir: o resultado do e-mail só aparecia na mensagem de quem clicou Enviar, e a fatura do mês do contrato por débito ia só para o portal. Agora cada tentativa fica na trilha, a lista mostra o selo do e-mail, a rotina diária tenta de novo o que falhou e a equipe é avisada quando o conserto é dela (ficha sem e-mail) ou do sócio (Resend). O diagnóstico por fatura (`/api/billing/diag-envio`) lê a mesma situação. O aviso de débito de três dias registrava "e-mail" como canal mesmo quando o e-mail era recusado — corrigido. Sem migração.
- **Contrato recorrente aceito por clique, sem DocuSign, e cartão guardado para os serviços avulsos (decisão do sócio, 12/2026).** O cliente aceita o contrato recorrente no portal (ou no balcão, com a equipe) e vai direto ao Stripe; no contrato por fatura, o aceite ativa o contrato. O aceite guarda o texto exato, o sha256, quem, quando, IP, navegador e os termos, e o cliente recebe a cópia por e-mail; contrato editado depois do aceite pede aceite de novo. O cliente também pode autorizar o cartão para serviços avulsos, e a equipe cobra no Receber com um clique — só cartão, só fatura que foi por e-mail; conta bancária pede a aprovação do cliente a cada vez. O DocuSign fica para o Form 8879 e o parcelamento; envelope de contrato recorrente ainda pendente deve ser anulado no DocuSign. Migração: `sql/aceite-por-clique-v1.sql` (antes dela, tudo segue pelo DocuSign).
- **Reenviar e cobrar são botões diferentes na fatura.** *Reenviar* repete o aviso da emissão ("aqui está sua fatura, com o link de pagamento") — serve a quem perdeu o e-mail e à fatura de mensalidade, que nasce enviada pelo Stripe e nunca passou por rascunho, então nunca teve botão. *Lembrete* (que vira **Cobrar** quando a fatura está vencida) manda texto de cobrança, e sabe dizer se venceu ou está por vencer; em fatura parcelada, fala do débito automático em vez de pedir pagamento. Nenhum dos dois mexe em valor ou situação. Ambos ficam na trilha (`invoice_audit.resent` / `reminded`) com o número do aviso, e a resposta diz à equipe quantas vezes aquele cliente já foi avisado daquela fatura. Permissão de gerente ou sócio, a mesma de enviar.

- **A situação da assinatura no Stripe manda no plano.** A conta está configurada com *Manage failed payments → mark the subscription as unpaid*: quando as tentativas de cobrança se esgotam, o Stripe avisa por `customer.subscription.updated` com status `unpaid` — não por `payment_failed` nem por `paused`. Nesse caso ele **parou de cobrar**, o plano vai para `paused` e a equipe recebe alerta dizendo que a fatura ficou em aberto e nada será debitado até resolver. `past_due` (ele ainda tenta) leva a `payment_failed`; a volta a `active` restaura o plano e avisa. O evento é emitido a cada alteração da assinatura, então só se age quando `previous_attributes.status` mostra que a situação mudou de fato. O endpoint assina dez eventos.

- **Fatura e parcelamento terminam juntos.** Encerrar um parcelamento é sempre a mesma rotina (`lib/parcelamento.ts`), venha de onde vier: quitação antecipada pela tela, fatura quitada de uma vez pelo Stripe, ou cancelamento da fatura antes de qualquer cobrança. Ela para o débito, **fecha as invoices de parcela que ficaram abertas no Stripe** (cancelar a assinatura não fecha invoice já finalizada — uma parcela em NSF continuava lá cobrando), acerta o cronograma e conclui o plano, com trilha. Cancelar a fatura com parcelamento vivo e nenhuma parcela paga cancela os dois; com parcela paga, é recusado. Cobrar a fatura parcelada pelo link da equipe passa a pedir confirmação e é tratado como quitação antecipada — antes fechava a fatura e deixava o débito correndo.

- **Dinheiro que volta ao cliente passou a ser tratado.** O endpoint assina mais quatro eventos: `charge.refunded`, `charge.failed`, `charge.dispute.created` e `charge.dispute.closed` (catorze no total). Reembolso integral no painel, contestação perdida e ACH devolvido depois de dado como recebido desfazem o recebimento com rastro em `payment_reversals` e reabrem a fatura; `payment_intent.payment_failed` passou a conferir se já havia recebimento daquele intent. Reembolso parcial e contestação ainda aberta só alertam. Sem migração.

- **A aba Contabilidade do portal existia no menu, mas a página nunca foi criada.** O item "Contabilidade/Accounting" aparecia no menu e na home do cliente empresarial desde que foi anunciado, e levava a `/portal/reports` — uma rota que não existia: o cliente recebia 404 e nunca conseguiu abrir P&L, Balanço, Fornecedores nem 1099. As rotas da API já aceitavam o próprio cliente `business` e o componente da tela já estava pronto e órfão; faltava a página que os une. Criada, e o texto passou a seguir o idioma do cadastro (en, pt, es, zh, fr) como o resto do portal. O botão Voltar do relatório de Fornecedores/1099 mandava o cliente para `/dashboard/bookkeeping` (área da firma, que o middleware devolve) — agora volta para o portal, como o P&L e o Balanço já faziam. Sem migração.

- **Forma de pagamento desativada no Stripe não derruba mais o pagamento inteiro.** Cartão, débito em conta (ACH) e Klarna só funcionam se estiverem ativados na conta (Settings → Payment methods). Quando o código pedia uma forma que a conta não tinha, o Stripe recusava a **sessão inteira** — o link nem nascia. No cadastro do débito de um parcelamento, que sempre pedia cartão + ACH, isso deixava o cliente sem pagar a entrada e sem autorizar as parcelas, com a rota respondendo "tente de novo" sem dizer o motivo. Agora `lib/stripe-formas.ts` tira a forma recusada e refaz a sessão com o que sobrou (cartão é o piso), em todos os caminhos: pagamento à vista do portal, entrada do parcelamento, cadastro sem entrada e mensalidade. O que a conta recusou vai para `plan_audit`/log e para um alerta à equipe; se a sessão não nascer de jeito nenhum, o motivo real vai para `plan_alerts` e `invoice_audit.checkout_failed` em vez de morrer no log. O link do Financeiro passou a nomear a forma que o Stripe citou (antes dizia "todas não está habilitado"). Sem migração.
- **O 1099 passou a sair das contas marcadas no Plano de contas (decisão do sócio).** Cada conta de despesa ganhou o botão do 1099, com o formulário (NEC para serviço, MISC para aluguel); toda despesa paga numa conta marcada entra na lista do 1099 de cada cliente. Antes a lista era fixa no código e só olhava Contract Labor e Subcontractors. A apuração passou a seguir a lei em três pontos: o limite é o do ano (US$ 600 até 2025, US$ 2.000 para pagamentos a partir de 2026), pagamento no cartão de crédito ou por PayPal, Venmo e Cash App fica fora porque vai no 1099-K, e o mesmo prestador escrito de jeitos diferentes soma junto. Os quatro relatórios contábeis passaram a escapar o nome do cliente, o payee e o nome da conta bancária. Migração: `sql/plano-de-contas-1099-v1.sql`, que marca as duas contas da lista antiga para nada mudar no dia seguinte.
- **Plano de contas: botão Editar em cada conta (pedido do sócio)**, com nome, conta-mãe, grupo e 1099, e uma prévia do que a mudança alcança antes de salvar. A gravação passou a ser de uma vez só: antes a conta era renomeada e os lançamentos, as regras e as sub-contas iam depois, separados e sem conferir erro — uma falha no meio deixava lançamentos com o nome antigo, que o DRE passa a contar como despesa. As contas que o sistema usa pelo nome ficaram travadas, e editar, desativar e apagar ganharam trilha. Mudar o grupo de uma conta em uso pede senha e motivo. Migrações: `sql/plano-de-contas-edicao-v1.sql` e `sql/plano-de-contas-edicao-funcao-v1.sql`, nessa ordem.
- **Cobrar pelo Stripe cobra o valor digitado, não o saldo inteiro.** No Receber, o botão "Cobrar no cartão" mostrava o valor digitado, mas a chamada não o mandava e a rota criava a sessão do Stripe sempre pelo saldo — quem ia receber uma parte no cartão ou no ACH via o total da fatura na página do Stripe. Agora o valor viaja e a tela e a rota decidem pela mesma regra (`decidirValorDaCobranca`): vazio é o saldo; o resto tem de ser centavos, acima do piso do Stripe (US$ 0,50) e dentro do saldo, e a recusa diz o saldo. Parcial só em cartão e ACH: Klarna financia a fatura inteira, então é sempre o saldo; fatura parcelada cobrada em parte deixaria o débito automático correndo em dobro, então nela só a quitação (com a confirmação que já existia) ou a parcela por fora. O recebimento parcial já entrava certo pelo webhook (ele grava o valor da sessão) e a fatura fica parcial. QR do balcão e portal seguem pelo saldo inteiro, por desenho. Sem migração.
- **O idioma do cliente não bloqueia mais o Plaid.** `/api/plaid/link-token` mandava o idioma do cadastro sem conferir se o Plaid o atende; recusado o idioma, a chamada morria e o cliente não conseguia conectar o banco. Agora o idioma é filtrado pela lista que o Plaid aceita (`zh` cai para inglês, `fr` passou a ser respeitado em vez de virar inglês) e, se ainda assim for recusado, a tela abre **em inglês** em vez de não abrir. O motivo real fica no log.
- **A equipe num lugar só (decisão do sócio).** `team_members`, os logins e `staff_roles` viraram uma linha por pessoa, na tela Equipe — a seção 3.4 conta as regras. De passagem, quatro defeitos: editar o telefone reescrevia o nível; o PIN de quem saiu continuava aprovando; a lista lia só os 50 primeiros logins; e o convite antigo continuava valendo depois de reenviado com outro nível. O Atendimento deixou de ter a sua própria definição de nível. Migração: `sql/equipe-unica-v1.sql`, antes do deploy.
- **Orçamentos num lugar só: o Financeiro (decisão do sócio).** A aba Quotes saiu; o cálculo da declaração, a conversão em fatura e o aviso de orçamento estão no Financeiro (seção 4.3). Sem migração.
- **A lista "Formas de pagamento" do portal era confundida com botões.** Ficava no fim da página, em inglês para todos, e era o que o cliente tentava clicar quando a fatura não oferecia ação. Agora diz que é informativa e acompanha o idioma. O contrato mandado pelo fluxo antigo (e-mail do DocuSign), que só exibia "assine pelo e-mail" e travava a fatura, passou a dizer onde procurar e o que fazer se não achar.

- **Menu da firma num componente só, e que recolhe ao escolher.** A sanfona do celular era um `<details>` nativo dentro de um Server Component: como a navegação do App Router não recarrega a página, ela continuava **aberta** depois da escolha e só fechava clicando no ☰ de novo. Agora é `components/FirmNav.tsx`, client component, que fecha na escolha e na troca de rota, marca o item ativo e fecha o "Listas" ao clicar fora. De quebra, os outros três layouts da firma (`/clients`, `/invitations`, `/settings`) traziam um menu pela metade, com três itens — quem entrava lá perdia o caminho para Bookkeeping, Financeiro e Atendimento. Os quatro passaram a usar o mesmo menu, encerrando a duplicação que estava na lista de dívidas.
- **Todo impresso tem volta garantida e abre legível no celular.** A barra dos relatórios ganhou um **destino fixo** (🏠 Dashboard, ou Meu portal no relatório do cliente) ao lado do Voltar: o Voltar depende do histórico e de o navegador permitir fechar a aba, então quem abria o relatório por um link ficava sem caminho de volta. E **nenhum dos oito impressos declarava o viewport** — no celular o navegador desenhava a página a ~980px e reduzia tudo, deixando o texto ilegível e a barra fora do alcance do dedo. `META_RELATORIO` entrou nos oito. A prévia do contrato e o documento do orçamento, que só tinham um botão solto de imprimir, passaram a usar a mesma barra. Sem migração.

- **Contrato enviado pelo fluxo antigo do DocuSign também assina no portal.** Quem recebeu o convite por e-mail (sem assinante embutido) não tinha botão em Pagamentos: via só "assine pelo e-mail que você recebeu" — e a fatura parcelada ficava travada junto, porque o débito automático só libera depois da assinatura. Se o e-mail se perdeu, não havia saída nenhuma. Agora o botão aparece sempre: ao clicar, a rota promove o destinatário a embutido no DocuSign (`tornarAssinanteEmbutido`, `resend_envelope=false`) e abre a tela de assinatura. O efeito colateral é conhecido e deliberado — o link do e-mail antigo deixa de valer —, por isso a promoção só acontece quando o próprio cliente pede, nunca sozinha, e nunca depois de ele ter assinado. Fica em `plan_audit.contract_signer_embedded`. A tela de assinatura usa o e-mail e o nome do **destinatário do envelope**, não os do cadastro: cliente que trocou de e-mail depois do envio tinha a view recusada pelo DocuSign. Sem migração.

- **O número da parcela passou a vir da invoice do Stripe, não de um contador.** `paid_installments + 1` parecia certo e não é: o Stripe não garante a ordem de entrega dos eventos, uma parcela pode falhar e a seguinte ser paga antes, e a baixa manual por fora mexe no cronograma sem passar pelo webhook. Em qualquer desses casos a baixa — ou a marca de falha — ia para a parcela **errada**. Agora `lib/parcela-stripe.ts` identifica a parcela pela invoice amarrada no `invoice.finalized` e, na falta, pela primeira em aberto; e `paid_installments` é **recontado** do cronograma em vez de incrementado, então o número que decide se o parcelamento terminou passa a bater com o que foi de fato recebido. Vale nos três pontos: emissão, pagamento e falha. Testado com o caso real que errava (2ª falha, 3ª paga antes). Sem migração.
- **O projeto ganhou `npm run testes`.** Sem framework: cada arquivo em `testes/` é um programa que conta acertos e sai com 1 se algo falhar. Entra ali só regra que decide dinheiro e que não dá para conferir lendo — hoje, a identificação da parcela e o degradê das formas de pagamento do Stripe (21 casos).

- **Cobrança anulada no painel do Stripe agora repercute aqui.** Anular a invoice lá não mexia em nada: a fatura continuava em aberto no financeiro, entrava no contas a receber e o cliente recebia lembrete de uma cobrança que não existe mais. O webhook passou a assinar `invoice.voided` — cancela a fatura, devolve a parcela ao cronograma (soltando a amarra para poder recobrar) e avisa. Se houver dinheiro recebido na fatura, **não mexe em nada** e manda a equipe conferir à mão: anular cobrança de fatura paga ninguém decide sozinho.
- **Um plano, uma assinatura.** O cliente que abria o cadastro do débito duas vezes e concluía as duas criava **duas assinaturas** no Stripe. O plano guardava só a última, e a primeira seguia cobrando todo mês, para sempre, sem nenhum registro aqui. Agora a segunda é cancelada na hora, a primeira permanece, e a equipe recebe alerta para conferir se houve cobrança em dobro — e, se o cancelamento falhar, o alerta diz para cancelar à mão.
- **Cobrar novamente virou idempotente.** `invoices.pay` não é idempotente por conta própria: dois cliques (ou duas pessoas) cobravam **duas vezes** do cliente. A chamada passou a levar chave de idempotência formada pela invoice do Stripe mais quantas recobranças já foram registradas — cliques simultâneos leem o mesmo número e o Stripe trata o segundo como repetição, enquanto uma nova tentativa deliberada, depois, passa normalmente. A rota também deixou de dizer "recusada" quando o motivo é a invoice já estar paga (webhook atrasado), e passou a achar a parcela cobrável mesmo quando a mais antiga ficou sem invoice.
- **As parcelas não estavam sendo cobradas — nunca foram.** O cliente pagava a entrada do parcelamento e nada mais acontecia: o agendamento das parcelas no Stripe era recusado, porque usava um parâmetro (`iterations`) que a versão da API em uso já não aceita — e o erro morria num log. Consequências, todas silenciosas: o plano ficava "aguardando a entrada", a entrada paga **não entrava na fatura** (que seguia com o valor inteiro em aberto), o portal continuava oferecendo "pagar a entrada" (o cliente podia pagar duas vezes) e o alerta de plano parado dizia à equipe que nada tinha sido cobrado. O conserto: o agendamento passou a usar o parâmetro atual (`duration`, em `lib/agendamento-parcelas.ts`, com teste que confere o agendamento contra o cronograma da fatura parcela por parcela); **a entrada vai para a fatura antes do agendamento**, com a data em que entrou; se o agendamento falhar, a equipe é alertada; entrada já paga não se oferece de novo ao cliente; e uma segunda entrada paga vira alerta de estorno em vez de crédito na fatura. **Para os que travaram**, Financeiro → Parcelamentos ganhou **"Conferir pagamento e agendar"** (permissão de receber, senha e motivo): o sistema pergunta ao Stripe o que o cliente fez — não ao banco —, lança a entrada que ficou de fora, confere que as parcelas em aberto somam o saldo da fatura (senão recusa: houve recebimento por fora), pede a nova data da 1ª parcela quando a combinada já passou, move o cronograma para ela e agenda. Cancelar um parcelamento cuja entrada foi paga também confere no Stripe antes, para não dizer ao cliente que nada foi cobrado. Sem migração.
- **Parcelamento encerrado não volta a cobrar, e entrada devolvida não é entrada.** Com o agendamento funcionando, duas guardas que antes não faziam diferença passaram a decidir dinheiro. **(1)** O pagamento ou o cadastro do débito só põe a cobrar o parcelamento que ainda **espera o cliente** (rascunho, aguardando a entrada, aguardando o cadastro): antes a única guarda era "já está ativo", e um evento antigo do Stripe reenviado — ele reenvia sozinho por dias, e o painel deixa reenviar à mão — reativava um parcelamento **cancelado** e agendava as parcelas de um acordo desfeito. Dinheiro de entrada que chega para um parcelamento encerrado vira alerta para a equipe (estornar ou lançar à mão), nunca lançamento. **(2)** Entrada **devolvida** (reembolso no painel, total ou parcial) ou **contestada** não conta como paga: depois do reembolso o Stripe continua dizendo que a sessão foi paga, e só a cobrança mostra a devolução. Sem isto, "Conferir pagamento e agendar" e o webhook reenviado lançariam na fatura uma entrada que voltou ao cliente e agendariam as parcelas; agora recusam e dizem o porquê. No cancelamento, a entrada que voltou não é lançada e o aviso ao cliente não diz que "nada foi cobrado". A decisão do webhook é uma função pura com a tabela inteira em teste.
- **Plano parado avisa a equipe.** Plano em `awaiting_entry`/`awaiting_setup` depende do cliente pagar a entrada ou cadastrar o débito. Quem nunca fazia deixava o plano ali para sempre: nada era cobrado, o contrato não andava e ninguém percebia — não existe tela que liste "parados". A rotina diária passou a alertar depois de sete dias, um alerta por plano por dia, dizendo o que falta. **Nada é cancelado sozinho** — desistir é decisão da firma, tomada no botão "Cancelar parcelamento" (com senha e motivo), nunca por uma rotina. `lib/planos-parados.ts`, com 20 casos de teste.

- **Débito em conta a caminho virou um estado, não um silêncio.** O ACH leva dias: o Stripe avisa que o cliente concluiu (`checkout.session.completed`) muito antes de o dinheiro chegar. Nesse intervalo a fatura ficava **idêntica a uma fatura não paga** — entrava no contas a receber, aceitava lembrete de cobrança e aceitava baixa manual. Quem registrasse o Zelle no meio do caminho criava **recebimento em dobro** quando o ACH caísse. Agora a fatura guarda quando o débito começou, de qual sessão e de quanto (`ach_desde`, `ach_sessao`, `ach_valor`): o Financeiro mostra "🏦 $X a caminho" na linha, o botão de **Cobrar/Lembrete é recusado** (Reenviar o documento continua liberado) e o **recebimento manual pede confirmação explícita**, dizendo o valor e há quantos dias. Confirmar assume que aquele débito não vai entrar e encerra o trânsito, com trilha. Nada de dinheiro entra por esse caminho — o recebimento continua nascendo só quando o banco confirma. Quem tira a fatura do limbo quando o dinheiro nunca chega é a **rotina diária**, que alerta acima de sete dias sem confirmação (o ACH normal leva até quatro dias úteis). O endpoint também assina `checkout.session.expired`, mas como rede de segurança, não como proteção principal: o Stripe expira sessão que ficou **aberta**, e a sessão de ACH costuma ser concluída pelo cliente — o que demora é o dinheiro. Migração: `sql/ach-em-transito-v1.sql`. O endpoint assina dezesseis eventos.

- **O `npm run migrar` nunca conseguiu aplicar nada sozinho — e o motivo estava errado no próprio script.** Estava escrito ali que, no Claude Code na nuvem, bastaria `SUPABASE_PROJECT_REF` porque o proxy anexaria o token na saída, mantendo-o fora da sessão. **Não anexa**: aquele proxy é só de TLS e roteamento. O pedido saía sem cabeçalho de autorização e a Supabase respondia `401 Unauthorized` — a mesma resposta que ela dá para token revogado, o que fez parecer problema de token. O modo foi removido, e a mensagem de erro passou a dizer o que falta e o que fazer sem isso. `SUPABASE_PROJECT_REF` diz em qual projeto mexer, não quem está mexendo.

- **Fechado o diagnóstico do `npm run migrar`: é o ambiente, não o token.** Prova cruzada — o mesmo token responde a lista de projetos da máquina do sócio e `401` de dentro do Claude Code na nuvem. O proxy de saída de lá mexe no cabeçalho `Authorization`: para a API do GitHub ele o substitui pela credencial dele (pedido sem cabeçalho e pedido com token errado voltam os dois autenticados), e para a `api.supabase.com` ele não chega. `psql` também não serve: a porta 5432 é inalcançável, o proxy só faz HTTP CONNECT. **Trocar de token não resolve** — de lá, migração é sempre pelo SQL Editor. O sintoma engana porque a Supabase responde o mesmo `401 Unauthorized` para token ausente, inválido e revogado.
- **Fatura quitada sai com carimbo PAID.** O impresso mostrava só a linha "Recebido" e o saldo zerado — quem paga no balcão saía sem nada que atestasse a quitação. Agora fatura paga (nunca orçamento, nunca fatura cancelada) leva um carimbo inclinado com **PAID**, a data do **último recebimento** e as formas usadas. A data é a do recebimento, não a de hoje: reimprimir o documento meses depois não pode mudar o que ele atesta. O carimbo fica **ao lado dos totais**, no fluxo — a primeira versão era posicionada por cima e cobria Total, Recebido e Quitada, e ainda dependia de quantos itens a fatura tinha.
- **Pagamento fora do Checkout passou a dar baixa.** Até aqui **todo** recebimento chegava por `checkout.session.completed` ou `invoice.paid` — os dois únicos caminhos existentes. Uma cobrança feita por PaymentIntent solto (é o caso do leitor de cartão no balcão) seria aprovada no Stripe e **a fatura nunca quitaria**. O endpoint passou a assinar `payment_intent.succeeded`, que dá baixa na fatura indicada em `metadata.invoice_id` — e só nela: mensalidade e parcelamento têm caminho próprio e mexer neles ali daria baixa em dobro. O endpoint assina dezessete eventos.
- **Um pagamento, dois eventos, um lançamento.** O mesmo pagamento do Checkout gera `checkout.session.completed` **e** `payment_intent.succeeded`, sem ordem garantida (no ACH entra ainda um terceiro). Cada caminho procurava só pela própria chave: o do intent gravava pelo intent, o da sessão não achava nada procurando pela sessão, e lançava de novo — o cliente apareceria pagando o dobro. A regra virou uma só, em `lib/recebimento-stripe.ts`: procura-se por **todas** as chaves conhecidas, nas duas colunas. Testado nas duas ordens de chegada e com reentrega repetida. O que acontece **depois** de um recebimento (sair da linha de cobrança, encerrar parcelamento quitado, avisar o cliente) também virou rotina única, senão só valeria para quem entrasse pelo Checkout.

- **Cadastrar cliente e dar acesso viraram um ato só, e cabe dentro da emissão da fatura.** Eram duas telas desligadas: cadastrava-se em Clientes e convidava-se em Convites — resultado, cliente no sistema sem nunca ter recebido o login. Agora criar cliente com e-mail **manda o convite do portal** (dá para dispensar na hora, com um campo). O convite falhar não desfaz o cadastro, mas a resposta diz que não saiu. E o Financeiro ganhou **+ Novo cliente** ao lado do seletor: emitir fatura para quem ainda não existe não obriga mais a sair da tela, cadastrar noutro lugar e recomeçar o documento — o cliente novo já vem selecionado. E-mail repetido é recusado com o cadastro que já existe apontado, que a tela seleciona em vez de mandar procurar.
- **Duas brechas de acesso no caminho do cadastro.** `POST /api/clients` mandava **o corpo do pedido direto para o insert**: qualquer campo enviado entrava na tabela, inclusive `user_id`, que amarra um cadastro a um login. Agora só passa o que está na lista (`lib/novo-cliente.ts`). E `POST /api/send-invite` só era protegido pelo middleware, que confere sessão e não o nível: **um cliente logado no portal podia convidar quem quisesse em nome da firma.** Passou a exigir equipe. Sem migração.

- **A carteira do QuickBooks entra por importação, com prévia.** Em Clientes, **Importar do QuickBooks** recebe o CSV exportado de lá (Clients → Export) e mostra **o plano antes de gravar**: quantos entram, quantos já estão cadastrados, quantos estão repetidos no próprio arquivo, quantos são empresa e quantos pessoa física. Só depois de conferir é que grava, em blocos. O arquivo do QuickBooks traz BOM, telefone com apóstrofo do Excel e `PERSON`/`ORGANIZATION` — tudo tratado em `lib/import-clientes.ts`, que também normaliza o telefone no mesmo E.164 do resto do sistema e descarta os impossíveis sem perder o cadastro. Importar é de gerente ou sócio. Migração: nenhuma.
- **Quem já está cadastrado é reconhecido pelo NOME, não pelo e-mail** — e isso vale também no cadastro manual. A carteira real ensinou: em 970 registros há **56 e-mails em mais de um cadastro e só um é duplicata de verdade**; os outros 55 são o dono e a empresa dele no mesmo endereço ("Bruno Parreira" e "ABM Capital Group Inc"). São clientes diferentes, com declarações diferentes. A regra de e-mail único, criada horas antes, teria barrado os 55 — passou a recusar só quando **nome e e-mail** batem, e a avisar quando o e-mail é compartilhado, porque o acesso ao portal atende um cadastro só. A comparação de nome ignora maiúscula, acento e pontuação, e olha também a razão social.
- **Importar nunca envia convite.** Cadastrar cliente pela tela manda o convite do portal; fazer isso com 924 e-mails de uma vez seria um desastre. O importador grava e pronto — o acesso sai depois, um a um, quando a equipe quiser.

- **A tela de Clientes deixou de ser um quadro só com todo mundo dentro.** A entrada agora são **dois cartões** — 🏢 Empresas e 👤 Pessoa física — e o quadro de etapas abre já separado por tipo (`/clients?tipo=business`). O motivo é de negócio: empresa se atende o ano todo, pessoa física aparece na temporada; num quadro único de seis colunas a fila da temporada escondia quem estava parado há meses, e com quase mil cadastros não dava para ler. O cartão de **Empresas** mostra o total e a divisão em **esperando o cliente · com a equipe · concluído** (as seis etapas agrupadas em `lib/clientes-grupos.ts`); o de **Pessoa física** mostra só o total, porque fora da temporada não há trabalho em aberto e os mesmos números não diriam nada. Etapa desconhecida conta como pendente — some da fila é pior do que aparecer. A contagem é feita **no banco**: trazer mil cadastros para contar no navegador transferia a carteira inteira a cada abertura.
- **Convite do portal, um a um, na lista de clientes.** É o par da importação, que traz a carteira sem convidar ninguém. Cada linha mostra o estado do acesso — *tem acesso*, *convite enviado* (com reenviar) ou *sem e-mail* — e o botão manda o convite daquele cliente. Sem isso, os 968 importados não tinham caminho nenhum para receber o login.
- **Aceitar um convite passou a COMPLETAR o cadastro que já existe, em vez de criar outro.** O aceite inseria um cliente novo sempre. Para quem nunca esteve na carteira está certo; mas convidar alguém que já está — como todo mundo que veio do QuickBooks — criava um **segundo cadastro da mesma pessoa**, um sem login e outro com, com documentos e faturas divididos entre os dois. Agora o convite guarda de quem ele é (`client_invitations.client_id`) e o aceite atualiza aquele cadastro; na falta, procura pelo e-mail; só insere quando não existe mesmo ninguém. O que o cliente deixa em branco não apaga o que a equipe já tinha preenchido. Migração: `sql/convite-liga-ao-cliente-v1.sql`.
- **A busca de clientes escapava sem curinga.** `ilike` com o termo cru fazia "100%" casar com "1000" e "100X" — o mesmo defeito já corrigido em Fornecedores. E a listagem ganhou limite: sem ele, `select('*')` sobre a carteira inteira voltava a cada tecla digitada.

- **E-mail é contato, não identidade — quem identifica o login é o `user_id`.** A tabela `clients` exigia e-mail e o exigia único, e a carteira real desmente as duas coisas: **46 dos 970 clientes não têm e-mail** (cliente de balcão muitas vezes não tem, e isso não o impede de ser cliente) e **55 e-mails servem a mais de um cadastro** (o dono e a empresa dele no mesmo endereço). Juntas, as duas regras barravam a importação inteira: com 46 sem e-mail espalhados em 970 linhas e blocos de 200, todo bloco tinha pelo menos um — nenhum cliente entrava, e nada dizia por quê. Agora o e-mail aceita nulo e aceita repetir (vira índice de busca), e a **unicidade foi para o `user_id`**, que é onde faz falta: dois cadastros no mesmo login quebram o portal, porque as rotas do cliente buscam por `user_id` esperando um só. Migração: `sql/cliente-email-nao-e-identidade-v1.sql`.
- **Cliente sem e-mail entra por escolha, não por regra.** Na importação ele sai separado, com um campo para incluir — desmarcado por padrão. Não é descarte: ele existe, é atendido no balcão e recebe fatura; só nunca vai receber acesso ao portal, porque o convite precisa de e-mail. Quem importa decide se quer o cadastro agora ou depois.
- **Acesso ao portal continua só por e-mail e senha — decisão registrada.** Login por SMS foi avaliado e recusado: o portal guarda `ssn_last4` e é onde o cliente paga e assina, e o **FTC Safeguards Rule** exige multifator para sistema com informação de cliente. SMS como *único* fator não é multifator e é vulnerável a troca de chip. Além disso, dois métodos de login criam duas identidades no Auth para a mesma pessoa — exatamente a duplicação que a unicidade do `user_id` acabou de fechar. SMS como **segundo** fator continua em aberto e seria bem-vindo.

- **Contrato recorrente se EDITA e se ENCERRA, com senha, motivo e trilha.** A aba Contratos recorrentes só tinha Pausar/Reativar: valor, dia, frequência e serviço não se mexiam pela tela, e o PATCH da rota que os aceitava **não pedia senha, não pedia motivo, não deixava rastro e não conferia de qual cliente era o contrato** — enquanto editar uma *fatura*, que é um documento único, exige as três primeiras coisas. O contrato merece mais, não menos: a fatura erra uma vez, o contrato erra todo mês. Agora **Editar** (serviço pelo catálogo ou texto livre, valor, mensal/trimestral/anual, dia, início, cobrança automática) e **Encerrar** pedem senha da própria pessoa e motivo; **Pausar/Reativar** segue em um clique, por ser reversível e não mudar o acordo, mas também vai para a trilha. Encerrar **preserva** (princípio 2): grava `end_date` e desliga, e contrato encerrado **não volta** — para recomeçar, cria-se outro. A trilha é `recurring_plan_audit` e é gravada **antes** da alteração: se ela falhar, a edição é recusada, porque mudança sem rastro é pior que mudança não feita. Migração: `sql/contrato-recorrente-auditoria-v1.sql`.
- **A próxima cobrança respeita o intervalo e o dia do escritório** (`lib/contrato-recorrente.ts`, 59 casos). A conta vivia na rota, sem teste, e somava **um mês sempre** — contrato trimestral e anual tinham data de mensal. E usava o dia do **servidor** em UTC: às 20h de Malden já é o dia seguinte, e um contrato criado à noite pulava um mês. A régua é **ancorada no início**, não em hoje: um trimestral que começou em 10/jan cobra jan · abr · jul · out, e recalcular a partir de hoje daria outra régua a cada edição, com a data andando sozinha aos olhos do cliente. Mexer em dia, início ou frequência **recalcula** `next_run` — antes trocar o dia deixava a próxima data na antiga, em silêncio.
- **A aba não promete mais o que o sistema não faz.** O texto dizia "Gera fatura sozinho no dia escolhido". **Nenhum código do repositório lê `recurring_plans`** além da própria rota: não há rotina agendada para ela (o único cron é o aviso de cobrança), não há geração de fatura e não há Stripe — e o relatório "Receita recorrente" lê `payment_plans`, outra tabela. O texto passou a descrever o que a tela é (o acordo registrado) e a linha marca **⚠ a data passou e nada foi gerado** quando `next_run` ficou para trás com o contrato ativo. É o único sinal honesto possível sem adivinhar o que existe do lado do banco: quem gerasse a fatura teria movido o `next_run`.

- **O contrato recorrente virou o molde de uma fatura: itens, desconto e vencimento (pedido do sócio).** Era uma descrição e um valor; agora tem **linhas** (serviço do catálogo ou texto livre, quantidade, preço), **desconto em dólar** e **prazo em dias** — a cobrança emitida no dia X vence N dias depois (Net 15, Net 30). Prazo em dias e não em dia do mês porque "emite no 1 e vence no 10" desmonta quando a emissão é no 25. O **total e o nome do contrato são derivados** das linhas: um total digitado à parte discordaria delas no primeiro item acrescentado. Desconto maior ou igual à soma é recusado. Trocar as linhas é **uma** operação no banco (`salvar_itens_do_contrato`), porque apagar e inserir em duas idas apagaria o acordo se a segunda falhasse. Migrações: `sql/contrato-recorrente-itens-v1.sql` e `-funcao-v1.sql` (a primeira copia cada contrato antigo para uma linha).
- **Criar, editar, pausar e encerrar contrato é de SÓCIO OU GERENTE, por nível (decisão do sócio).** A trava era `perms.receber`, que gerente e sócio têm por nível mas que o sócio também pode **conceder a uma pessoa** — e com a concessão um assistente passava a definir quanto a carteira paga todo mês. Quem tiver `receber` por concessão individual deixa de mexer em contrato. A tela não recalcula a regra: recebe `podeContrato` pronto do servidor, calculado pela mesma função que trava as rotas.

- **A tela de Faturamento nasce fechada (decisão do sócio).** A lista mostrava o histórico inteiro para gerente e sócio, porque `verTodasFaturas` vinha por nível. Agora ela abre no **próprio dia, das próprias faturas**, com busca por **período** e por **situação** (todas · em aberto · pagas · canceladas · rascunhos). Consultar outro período ou faturas de outra pessoa **pede senha e motivo de um gerente ou sócio**; a liberação vale 30 minutos e fica registrada em `invoice_query_audit` (quem liberou, para quem, por quê, até quando). **Só o sócio tem acesso ilimitado** e não passa por essa porta. A recusa é explícita (403) e a tela abre o pedido de autorização — lista curta sem explicação é uma afirmação falsa. O `?id=` obedece ao mesmo escopo. Migração: `sql/consulta-de-faturas-v1.sql`.

- **O contrato recorrente tem um cadastro só, e cobra (decisão do sócio).** Os **Planos** da ficha do cliente cobravam (Stripe, webhook, fatura do mês) mas eram um valor só, mensal; os **Contratos recorrentes** do Financeiro tinham a regra (itens, desconto, prazo, intervalo, senha e trilha) e nunca cobraram — nenhuma rotina lia a tabela. Ficou o motor dos planos (`payment_plans`: as assinaturas ativas vivem nele e continuam cobrando) com a regra dos contratos, nas duas formas de cobrar descritas em 4.4. Os contratos antigos que não terminaram foram trazidos **em rascunho**, com as linhas — eles nunca cobraram, e ativar sozinho cobraria em dobro quem a firma já faturava à mão; ativar é um a um e começa na primeira data da régua a partir de hoje. A tabela antiga ficou congelada como rastro. Junto: o débito trimestral era **mensal** no Stripe (cobrava o valor do trimestre todo mês) e passou a seguir o intervalo e a régua do contrato; a receita recorrente mensal passou a dividir pelo intervalo; o contrato do DocuSign deixou de prometer débito no contrato por fatura e passou a escapar o que vem da URL e do banco (o cargo de quem assina vinha da URL direto para o documento). Parcelamento antigo sem fatura (do módulo de orçamentos que saiu) aparece em Parcelamentos, e a proposta que nunca começou se desfaz ali — depois de o sistema perguntar ao Stripe se a entrada foi paga: com o agendamento travado, a entrada paga não deixava rastro no banco, e desistir diria ao cliente que nada foi cobrado. Paga, a desistência é recusada e o caminho é agendar as parcelas. Migrações: `sql/contrato-unico-v1.sql` e `-funcao-v1.sql`, nessa ordem, depois de `sql/equipe-unica-v1.sql`.
- **A mensagem do débito que falha parou de prometer nova tentativa.** Equipe e cliente liam que o Stripe tentaria de novo automaticamente, sem ninguém saber; no débito em conta ele não tenta por padrão, e o cliente ficava esperando uma cobrança que não vinha. Agora o texto diz a data da próxima tentativa que o Stripe marcou, ou que não haverá nenhuma — com os caminhos para regularizar.
- **Venmo, PayPal e Cash App pagos pela conta bancária passaram a entrar no 1099 (decisão do sócio).** A apuração tirava do total todo pagamento por plataforma, "porque vai no 1099-K". Isso só vale quando a plataforma age como processadora: a transferência pessoal (friends & family), que é como se paga prestador, não gera 1099-K, e o 1099-NEC continua sendo do pagador — tirar deixava formulário obrigatório de fora, que é multa para o cliente. Agora entra tudo o que saiu da conta bancária (cheque, Zelle, ACH, Venmo, PayPal, Cash App); o cartão de crédito segue fora. A exceção da lei — pagamento a perfil de negócio ou marcado "goods & services", que a plataforma informa no 1099-K — o extrato não mostra: cada prestador diz quanto do total veio por plataforma e se só chega ao limite com isso, para quem prepara conferir no app antes de enviar. Payee que é a própria plataforma ("Venmo") vai para "sem prestador identificado", em vez de virar um 1099 em nome do Venmo. Sem migração.
- **A conciliação bancária parou de acusar diferença que não existe.** Com um ano de conta corrente (965 lançamentos marcados), a tela mostrava diferença zero e o Concluir recusava "Ainda há diferença de $3635.15" — o servidor pedia os marcados ao banco por uma lista de ids grande demais, a consulta falhava sem aviso e a soma virava zero. O Salvar progresso falhava do mesmo jeito, com mensagem vazia, e a lista de lançamentos parava em mil, cortando os mais recentes. Agora a tela e o servidor fazem a mesma conta, o servidor lê todos os lançamentos da conta pelo filtro, a marcação vai em lotes pequenos e a conciliação só fecha depois de marcar tudo. Sem migração.
- **A conciliação bancária voltou a carregar os lançamentos.** Depois da correção anterior, a tela parou de trazer a lista. Duas causas possíveis, as duas reproduzidas: a tabela de conciliações foi criada à mão no painel do Supabase e a tela pedia uma coluna pelo nome (`completed_at`) — faltando ela, a tela inteira deixava de carregar, quando antes o erro era ignorado; e, lendo todos os lançamentos, uma conta com anos de extrato podia passar do tamanho de resposta que o servidor entrega, e a tela recebia uma página de erro no lugar dos dados. Agora a lista vem filtrada no banco (só o que ainda não foi conciliado), só com o que a tela mostra; acima do limite o sistema diz quantos lançamentos são e orienta conciliar por extrato; coluna que falte no banco não impede salvar nem concluir (a tela avisa); erro do servidor aparece como frase legível; e marcar um lançamento numa lista de milhares deixou de travar a tela. Migração: `sql/conciliacao-bancaria-v1.sql` (acrescenta só o que faltar; a tela funciona antes e depois dela). Conferido depois, em produção: a coluna não faltava — a causa do schema ficou descartada.
- **O histórico do Plaid passou a chegar inteiro, e a tela parou de esconder o que passa de mil.** As sincronizações pelo botão morriam no tempo do servidor e recomeçavam sempre do mesmo ponto: gravavam uma transação de cada vez e só guardavam onde estavam no fim, então as mais antigas nunca chegavam (as conexões do cliente mostravam a última sincronização um segundo depois de criadas). Agora a página inteira vai de uma vez, o ponto é salvo a cada página, a rodada tem prazo e avisa quando falta baixar, e uma conexão que deu erro uma vez volta a ser sincronizada. Ao mesmo tempo, a lista do Banking recebia só as mil transações mais recentes e tirava dela as abas, os totais, os cartões e os anos do seletor — com ~1,8 transação por dia, a milésima caía em 20/05/2025 e o ano anterior nem aparecia para escolher. Agora cada aba traz a sua lista, os números contam tudo, os anos vêm do banco e a tela avisa quando a aba passa de mil. Sem migração.
- **A sincronização do Plaid parou de acusar erro onde não havia e de inflar as reconhecidas.** O primeiro clique depois da correção anterior trouxe 3.471 transações, com "10574 reconhecidas pelas regras", 29 "recusadas pelo banco" e o terceiro banco sem vez. As 29 eram a trava de duplicidade do livro (mesma data, descrição e valor): cada uma derrubava a gravação da página inteira, que passava a ir linha a linha e consumia o tempo da rodada — por isso o Capital One ficou para depois. Agora só as suspeitas vão uma a uma; a transação que já estava no livro aparece como informação, e a igual a outra do mesmo dia aparece como alerta, com exemplos, para conferir no extrato. As regras passaram a rodar uma vez por clique e a contar só o que deixou de ser não reconhecido (antes a fila inteira era reaplicada e somada uma vez por banco), e o banco que está há mais tempo sem sincronizar vai primeiro. Sem migração.
- **A DRE (P&L) passou a mostrar só resultado (pedido do sócio).** Saiu a seção "Balance Sheet / Non-P&L Items (informational)", que listava no fim do demonstrativo transferências, pagamentos de cartão, empréstimos, retiradas e compras de ativo. E um defeito que ninguém via: transferência ou pagamento de cartão cuja conta faltasse no plano de contas entrava como **despesa**, porque conta fora do plano cai em despesa — agora esses movimentos ficam fora sempre. Sub-conta fora do plano segue o grupo da conta-mãe, e a DRE recusa sair se o plano de contas não puder ser lido (antes, toda conta pareceria despesa). Sem migração.
- **O Voltar dos relatórios voltou a levar para a tela de relatórios, não para o menu.** Quando o navegador não deixava fechar a aba do relatório — caso do sistema instalado como aplicativo no celular —, o Voltar ia para a central de bookkeeping, sem o cliente e sem a aba Relatórios; nos relatórios do Financeiro, para a tela inicial dele. E, depois de abrir o detalhe de uma conta e voltar à DRE, o Voltar não fazia nada. Agora ele fecha a aba sempre que ela foi aberta pela tela, e, sem poder fechar, vai para a tela exata de onde o relatório saiu, na aba e no período em que estava. Sem migração.
- **Fatura de cartão importada passou a entrar com o sinal certo, na conta escolhida.** As faturas da Discover da Activation Church (janeiro a maio de 2025), importadas em PDF, entraram com os pagamentos como saída: a leitura do PDF aplicava a regra de conta bancária (pagamento é saída), e no cartão o pagamento é entrada — ele diminui a dívida. Com isso a dívida do cartão crescia a cada pagamento e o pagamento não casava com a saída da conta corrente. A importação também escolhia a conta pelo nome lido no PDF, o que podia criar uma conta repetida e tratá-la como conta corrente; e o CSV de cartão de alguns emissores (Discover, Amex) entrava com a fatura inteira invertida. Agora a conta é escolhida na tela, o PDF aceita período, e o sinal da conta de cartão é posto por regra fixa. Os lançamentos já importados se acertam com uma correção em SQL, que usa a mesma regra. Sem migração.
- **A conciliação passou a dizer por que a lista está vazia.** Na conta Activated Youth, a conciliação dizia "Nenhum lançamento aprovado nesta conta até a data informada", e a equipe concluiu que a conta não teve movimento. Conferido em produção: os 80 lançamentos de 2025 estavam aprovados e livres; o histórico da conta no sistema começa em 27/05/2025 (o Bank of America entrega 18 meses à conexão), e a data final pedida era anterior — o extrato daquele mês tinha movimento que nunca chegou ao sistema. A lista fica vazia por quatro causas diferentes: data anterior ao histórico da conta; lançamentos ainda não aprovados (em Reconhecidas ou Não reconhecidas — a conciliação só usa o Registro); já incluídos numa conciliação concluída, inclusive de data posterior; ou excluídos. Agora a tela diz qual é o caso, quantos são e o que fazer — no primeiro, onde o histórico começa e até que dia importar os extratos anteriores. Sem migração.
- **Juntar duas contas bancárias passou a levar tudo, e a conta antiga sai do Balanço.** Na Activation Church, os lançamentos da conta "Bank of America ...8301" (criada pela importação de um PDF) foram movidos para a "Bank of America Peabody ...8301" (a do Plaid), e o Balanço seguiu mostrando as duas: o "mover" levava só os lançamentos, e a conta antiga ficava ativa e com o que mais era dela — a conciliação continuava dando a ela o saldo do extrato, com o mesmo dinheiro já somado na outra. Agora juntar é uma operação só no banco: lançamentos e conciliações vão juntos, a conta antiga é desativada (fica no histórico) e a trilha é gravada na mesma transação. A edição de conta passou a gravar a trilha antes de editar. De passagem, o seletor de ano do Banking passou a mostrar sempre o ano que a tela está filtrando — sem lançamento no ano corrente, ele dizia "Todos os anos" com a lista vazia. Migração: `sql/juntar-contas-v1.sql` e `sql/juntar-contas-funcao-v1.sql`, nessa ordem (ou o pacote `colar-no-sql-editor/juntar-contas.sql`, que faz as duas e anota no livro). Para a Activation Church, depois da migração: abrir a conta "Bank of America ...8301" e juntar de novo na Peabody — o que ficou nela vai, e ela sai das listas.
- **Importar extrato deixou de criar conta em dobro.** A Activation Church ficou com três cartões Discover final 2493 e duas contas Bank of America final 8301: a importação em CSV vinha com "nova conta" escolhida, a do QuickBooks com "criar conta", e a única proteção era o nome idêntico — nomes diferentes da mesma conta passavam. Agora a conta é escolhida em toda importação, a que o nome do arquivo cita pelo final vem sugerida, a conta nova com o mesmo final de uma existente é recusada (com o caminho para usar a existente) e o Banking aponta as contas com o mesmo final. De passagem: o CSV deixou de importar sem conta, e o QuickBooks deixou de aceitar conta de outro cliente e de mudar o tipo de uma conta existente. Sem migração.
- **O Balanço deixou de contar duas vezes o lançamento manual que foi conciliado.** A conta Braintree da Activation Church, conciliada em 12/31/2025 com o saldo do extrato ($34,251.62), aparecia no Balanço com $5,437.03: os lançamentos digitados à mão para a conciliação fechar, e marcados nela, eram somados de novo por cima do saldo conciliado, como se fossem cheques ainda não compensados. Agora o lançamento manual marcado numa conciliação concluída conta como do extrato; o manual fora de conciliação (o cheque que ainda não passou) segue por cima. Sem migração.
- **A fatura parcelada abre pela aba Parcelamentos e mostra quanto falta pagar (pedido do sócio).** A aba ganhou a coluna **Falta pagar** (o saldo da fatura), e o número da fatura passou a abri-la para conferir ou imprimir. Ao ligar a aba à impressão, a auditoria achou a impressão aberta: ela só conferia "é da equipe" — com o id, qualquer pessoa imprimia qualquer fatura da carteira, inclusive a de empresa que o assistente não pode abrir — e punha texto do banco cru na página (o nome do cliente é digitado por ele no convite; um nome com `<script>` rodaria na sessão de quem imprime, inclusive a do sócio). Agora a impressão, a edição pelo id e a aba Parcelamentos perguntam a mesma coisa (`podeAbrirFatura`), a impressão confere também o escopo por tipo, e tudo o que vem do banco sai escapado. Na fatura impressa: "Falta pagar" no fim do parcelamento, parcela de plano cancelado como "cancelada" e o rodapé "conforme o parcelamento" em vez do vencimento da 1ª parcela. Sem migração.
- **O Balanço passou a abrir cada linha, para o sócio e o gerente (pedido do sócio).** O Balanço de 12/31/2025 da Activation Church dizia "Transactions Awaiting Review −2,698.18", e o Banking dizia "Para revisar: 0" em todas as contas — sem jeito de ver quais eram. As duas telas contam coisas diferentes: o Banking mostra o ano escolhido (abre no ano corrente) e só tem cartão para as contas ativas; o Balanço conta toda a fila até a data, de qualquer ano e conta. Agora cada linha do Balanço abre os lançamentos que a compõem, e o detalhe da fila diz onde cada um está no Banking (ano e aba), ou que não está — conta desativada, lançamento sem conta, sem ano gravado, ou numa situação que nenhuma aba mostra. Achado no caminho: o **lançamento manual era gravado sem o ano** (o único caminho que não gravava), e por isso só aparecia no Banking com "Todos os anos" — com o ano escolhido sumia das abas e dos cartões das contas, embora a DRE e o Balanço, que filtram pela data, o contassem. Passou a gravar. Migração: `sql/lancamentos-ano-fiscal-v1.sql` (preenche o ano de quem ficou sem ele e lista, sem mexer, o lançamento com ano diferente da data). O detalhe funciona antes da migração.
- **Todos os relatórios passaram a ser clicáveis (pedido do sócio).** Nos seis relatórios do Financeiro, cada linha abre o que a compõe — o mês, as faturas emitidas e o que entrou nele; a forma de pagamento e o cliente, os recebimentos; o cliente em aberto, as faturas com o atraso; o contrato, as faturas que ele gerou; o serviço, os itens faturados —, e cada número de fatura abre a fatura impressa. Em Fornecedores e no 1099, o fornecedor, o cliente, o prestador, o pagamento sem payee e o pago no cartão abrem os lançamentos. O detalhe mostra o número do relatório e a soma do detalhe lado a lado, e só abre se baterem. O detalhe do Financeiro é só do sócio, como os relatórios; o de Fornecedores e 1099, da equipe com acesso ao cliente e do cliente empresa pelo portal. Ao ligar cada linha ao que a compõe, quatro números mudaram, todos para o certo: **(1)** os relatórios do Financeiro liam no máximo mil linhas, sem avisar (numa temporada, recebimentos e itens de fatura passam disso), e três deles transformavam consulta que falha em zero — agora leem tudo e falham em voz alta; **(2)** o recebimento das 20h do último dia do mês caía no mês seguinte, pela hora do servidor — agora conta pelo dia do escritório, também na data mostrada; **(3)** o "a receber" do parcelamento era parcelas restantes × valor da parcela, que ignora a entrada não paga e o pagamento parcial — agora é o saldo da fatura, o mesmo "Falta pagar" da aba Parcelamentos, no relatório e no painel; **(4)** o 1099 só reconhecia como cartão a conta gravada `credit_card`: cartão com o tipo `credit` (o da importação do QuickBooks) entrava no total do 1099-NEC — agora segue a definição única de cartão. Os valores de Fornecedores e 1099 ganharam o separador de milhar, como o detalhe que abrem. No celular, a tabela larga rola sozinha em vez de levar a página para o lado; a impressão não muda. Sem migração.
- **Contrato recorrente semanal e quinzenal (pedido do sócio).** O contrato passou a cobrar também a cada semana e a cada duas semanas, por fatura ou no débito. A régua anda em dias a partir do início (o dia da semana do início é o da cobrança), no Stripe a assinatura é semanal ou de duas em duas semanas, e a lista, a ficha do cliente, o relatório, o portal e o contrato do DocuSign dizem quando cobra por extenso ("toda sexta-feira"; no contrato, "toda semana, a partir de 12/11/2026 (sexta-feira)"). O cuidado que decide o resto: **cada cobrança tem a sua fatura** — a fatura do contrato era identificada pelo mês, e com o mês a segunda sexta-feira bateria na primeira: a rotina pularia a semana calada (13 de 17 semanas, na simulação) e, no débito, o pagamento da segunda semana passaria por já recebido. No semanal e no quinzenal, o período da fatura é a data da cobrança. A receita recorrente mensal faz × 52 ÷ 12 e × 26 ÷ 12. Bookkeeping continua só mensal. Migração: `sql/contrato-semanal-v1.sql`, que libera os dois intervalos no banco — antes dela, criar um semanal é recusado com a indicação do arquivo.
- **O seletor de serviço mostra só o nome (pedido do sócio).** Na fatura e no contrato, o serviço do catálogo aparecia com o valor ("Declaração Empresa s/ Contrato · $750.00"); agora aparece só o nome. O valor continua entrando no campo Preço ao escolher o serviço, como antes, e se ajusta ali. Como o valor era o que diferenciava dois serviços de nome igual no catálogo, esses passam a aparecer numerados ("(1 de 2)", "(2 de 2)") até serem renomeados na tela Preços. Sem migração.
- **Conta que fica fora do Balanço passou a ser avisada no topo, e o cartão se concilia pelo saldo da fatura.** No Balanço de 31/12/2025 da Activation Church, o cartão da Capital One sumiu: a Capital One só entrega 90 dias de histórico ao Plaid, então o sistema não tem nenhum lançamento nem saldo desse cartão em 2025. Agora a conta nessa situação aparece num aviso no topo da tela: para a equipe, com o nome; para o cliente, avisando que o Balanço é preliminar. E a conciliação de cartão passou a receber os saldos como aparecem na fatura, em número positivo. Antes era preciso digitá-los negativos para fechar, e, num cartão sem lançamento no mês, o saldo digitado como na fatura fazia o Balanço mostrar a dívida invertida. Como o hábito de digitar o cartão negativo fica, saldo negativo no cartão abre um aviso: negativo na fatura é crédito a favor do cliente; se é dívida, digita-se positivo. Avisa e não recusa, porque crédito na fatura existe. Sem migração.
- **O Balanço de uma data passou a usar só saldo daquela data ou de antes.** O Balanço de 31/12/2025 da Activation Church partia do saldo de hoje do banco e desfazia os lançamentos de 2026. Como o Plaid quase não manda movimento do CD, o mesmo Balanço deu $701,984.92 num dia e $603,975.47 dois dias depois. Agora a conta sem saldo conhecido até a data fica só com os lançamentos do sistema, e as notas da equipe mostram a estimativa pelo saldo de hoje para conferir. Para o Balanço de fim de ano, conclua a conciliação de dezembro de cada conta com o saldo final do extrato. Sem migração.
- **O Balanço não mostra mais Opening Balance Equity nem Transfers in Transit (decisão do sócio).** O Balanço real da Activation Church em 31/12/2025 saiu com US$ 1,5 milhão de saldo de abertura e −36 mil de transferências em trânsito. São reflexos de histórico faltando e de uma conta cadastrada em dobro, mas não devem aparecer no demonstrativo do cliente. Os dois valores passaram a compor o Retained Earnings, como o contador faz no QuickBooks ao zerar o Opening Balance Equity, e o Balanço continua fechando. A equipe vê nas notas (só na tela) de que se compõe o Retained Earnings e o saldo de abertura de cada conta, para corrigir o histórico. Sem migração.
- **Balanço e DRE no formato do QuickBooks, com a Peace on Tax só no rodapé (decisão do sócio).** Os dois demonstrativos passaram a sair como os do QuickBooks: a empresa do cliente no topo, a coluna TOTAL, as contas recuadas, os totais com traço e linha dupla e, no rodapé, pequeno e cinza, o regime, a data e a hora e "Prepared by Peace on Tax Corp", sem logo. O **Balanço deixou de ser "simplificado"**, porque não era um balanço: o caixa vinha só do saldo corrido do último extrato (a conta conectada pelo Plaid nem aparecia), o ativo somava só as compras do ano, em valor absoluto (vender um equipamento aumentava o ativo), o empréstimo ficava fora do passivo e não havia patrimônio. Agora ele fecha por partidas dobradas, com Opening Balance Equity, Retained Earnings e Net Income igual ao da DRE. Conferido com um livro simulado que reproduz o Balanço do QuickBooks da Activation Church em 31/12/2024: todas as linhas batem. Com os dados reais de produção ainda não foi conferido. De passagem, a importação do histórico do QuickBooks gravava o cartão como `credit` em vez de `credit_card`, e esse cartão entrava no Balanço e no fluxo de caixa como dinheiro em banco e não era reconhecido como cartão no 1099. Migração: `sql/contas-cartao-tipo-v1.sql`, que acerta as contas que já nasceram assim; o Balanço já aceita os dois tipos, então funciona antes dela.
- **Criar regra pela transação voltou a funcionar com a fila cheia.** Depois que o histórico do Plaid passou a chegar inteiro, a fila de muitos clientes passou de mil lançamentos, e a regra criada pelo quadro da transação era aplicada só às primeiras mil, uma por vez: medido com 3.000 na fila e 600 que casavam, levou 6,3 s e reconheceu 200 das 600 — com mais casos, o servidor estourava o tempo e o quadro não mostrava nada (nem erro, nem confirmação), embora a regra pudesse já estar gravada. Agora a regra é aplicada à fila inteira, em lotes (o mesmo caso: 0,8 s e as 600), o quadro trava os botões enquanto grava e mostra o que aconteceu em qualquer caso, o campo Payee deixou de dizer "Opcional" (a regra o exige) e a lista de regras passou a ler todas — antes, com mais de mil regras entre gerais e do cliente, a nova podia não aparecer. A edição de regra e a reclassificação do registro também passaram a gravar em lotes. Sem migração.

- **Alertas de cobrança passaram a sair quando deixam de valer (pedido do sócio).** Na Central de Bookkeeping, quatro avisos "Débito de $374.68 … FALHOU (parcela 2/3)" — um por tentativa do Stripe — continuavam lá depois de a cliente pagar: nada no sistema marcava alerta como resolvido, e cada tentativa, cada dia de rotina e cada clique do cliente num cadastro que falhava gravava mais um. O quadro mostrava quatro de vinte, então o acúmulo nem aparecia. Agora o alerta sai sozinho quando a situação dele acaba (parcela ou fatura paga, plano encerrado ou fora da espera, débito em conta confirmado), o repetido aparece uma vez, a boa notícia sai em sete dias e o resto se marca "✓ Resolvido" (gerente e sócio), tudo gravado com quando, por quem e por quê. O aviso do débito que falha passa a guardar a cobrança do Stripe, para que cada cobrança tenha o seu. De passagem: a Central mostrava alerta de empresa a quem não pode abrir empresa, o quadro ganhou a data de cada aviso e o "Ver todos", e a mensagem do débito que falha deixou de sair com ponto duplo ("purchase.."). Migração: `sql/alertas-de-cobranca-v1.sql`.
- **W-9 do prestador pela linha do 1099 (pedidos do sócio).** O 1099 ganhou a coluna W-9, e cada prestador abre o formulário W-9 no modelo do IRS, que o dono da empresa (pelo portal) ou a equipe preenche, imprime para o prestador assinar e salva; o W-9 fica guardado para os 1099 dos anos seguintes. O número fiscal é gravado cifrado; depois de salvo, a tela o mostra mascarado para todos; o dono da empresa imprime o W-9 dele completo, com a senha do portal, e o sócio e o gerente o veem inteiro com a própria senha e o motivo — os dois caminhos registrados antes de o número sair. Anular também pede a senha e o motivo. A primeira versão (um link pessoal para o prestador preencher e assinar) foi trocada por esta. Migrações: `sql/w9-prestador-v1.sql`, `sql/w9-prestador-v2.sql` e `sql/w9-prestador-v3.sql`. Configuração: a variável `W9_CHAVE` na Vercel (`openssl rand -base64 32`), com uma cópia guardada fora dela.
- **Transferência do Cambridge Savings Bank passou a ser reconhecida, e a linha do Banking diz a conta de hoje.** "O arquivo é da conta final 3089, nas transações aparece 1741 e o sistema não reconhece as transferências." Eram três coisas. **(1)** A linha cinza embaixo da descrição era o rótulo gravado NA IMPORTAÇÃO (no CSV, o nome digitado ao criar a conta), que não acompanha renomear nem juntar: a conta foi acertada para 3089 e cada linha seguiu dizendo 1741. O motor não lê esse rótulo, mas ele confundia quem olhava. Agora a linha diz o nome de hoje da conta. **(2)** O Cambridge Savings escreve a outra ponta com um X só ("Transfer from … X1741"), e o motor exigia dois: nenhuma transferência entre contas desse banco era reconhecida, e a que uma regra de texto pegava ("transfer from …") entrava como **receita**. **(3)** Conta juntada a outra fica desativada e vazia, com o nome de antes, e o motor ainda a lia: os 4 dígitos dela empatavam com os da conta certa. Sem migração. Depois de publicar, **📐 Aplicar regras** reprocessa as não reconhecidas e as reconhecidas; o que já foi aprovado para o Registro não muda sozinho e se corrige à mão.

**A construir:**
- Editar a franquia do bookkeeping (transações incluídas e excedente) num contrato ativo — hoje é encerrar e criar outro.

**Decisões pendentes:**
- Domínio próprio `portal.peaceontax.com`
- **W-9: conferir o nome e o número com o IRS** (TIN Matching, no e-Services do IRS, com cadastro da firma) antes de enviar o 1099 — hoje só a forma do número é conferida —, a revisão do texto do formulário contra o PDF oficial do IRS (Rev. March 2024: a certificação foi escrita conforme o formulário, mas a comparação palavra a palavra com o PDF não pôde ser feita daqui) e **o prestador renomeado**: o W-9 fica amarrado ao nome do prestador no livro, então renomear o prestador em Listas → Fornecedores faz o 1099 voltar a dizer "No W-9 on file" (o W-9 continua guardado, sem ligação). A proposta é a renomeação levar o W-9 junto e o sócio ou o gerente poder ligá-lo à mão, com senha e motivo.
- **Duas transações iguais no mesmo dia** (mesma data, descrição e valor — pedágio, café, duas cobranças do mesmo fornecedor). A trava que impede reimportar o mesmo extrato em dobro também impede a segunda compra real: no Plaid ela fica de fora com aviso; na importação de CSV, PDF e QuickBooks ela some sem aviso. A proposta é numerar a ocorrência do dia (1ª, 2ª…), o que mantém a reimportação sem duplicar e deixa a segunda compra entrar; exige migração e mexe nos quatro caminhos de importação.

---

## 9. Onde as coisas ficam

```
app/
  dashboard/          área da equipe (clientes, bookkeeping, financeiro, listas)
  portal/             área do cliente
  api/
    bookkeeping/      importação, regras, relatórios, conciliação
    billing/          faturas, pagamentos, Stripe, impressão
    plans/            contratos e parcelamentos
    signatures/       DocuSign
    stripe/webhook    entrada única dos eventos de pagamento
    clients/ firm/    cadastro e equipe
components/           telas reutilizáveis (BookkeepingTab, ContratoItens, ProfileEditor…)
lib/                  motor de regras, permissões, SMS, contrato, integrações
middleware.ts         controle de acesso por rota
```

---

*Documento mantido junto ao projeto. Sempre que uma regra de negócio mudar, esta especificação deve mudar com ela — é o que impede o sistema de virar um conjunto de decisões que ninguém mais lembra por que foram tomadas.*
