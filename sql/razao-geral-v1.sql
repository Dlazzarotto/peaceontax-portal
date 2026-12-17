-- sql/razao-geral-v1.sql
-- O RAZAO GERAL: lancamento de diario sem banco, e o cadastro de bens com a
-- depreciacao (decisao do socio, 12/2026: "escrever o modulo de depreciacao
-- como um general ledger").
--
-- POR QUE
-- Ate aqui todo lancamento do livro era "banco x conta": uma linha do
-- extrato (ou um lancamento manual, que tambem escolhe a conta bancaria)
-- classificada numa conta do plano. O que nao passa pelo banco nao tinha
-- como entrar -- a depreciacao e o caso classico (despesa contra
-- depreciacao acumulada, sem dinheiro nenhum), e tambem o saldo de abertura
-- de um bem que ja existia e a baixa dele quando e vendido ou descartado.
--
-- O QUE CRIA
--   journal_entries       o lancamento: numero (por cliente), data, tipo,
--                         historico, motivo, quem, e o estorno (que aponta
--                         o original, e o original aponta o estorno)
--   journal_entry_lines   as linhas: conta do PLANO, debito OU credito,
--                         e o bem e o papel quando a linha e de um bem
--   fixed_assets          os bens: custo, vida util, contas, a depreciacao
--                         de antes do sistema e os valores da declaracao
--   fixed_asset_audit     a trilha do cadastro dos bens
--   e, se faltarem no plano, as quatro contas que o modulo usa:
--   Depreciation Expense, Accumulated Depreciation, Gain (Loss) on Sale of
--   Assets e Opening Balance Equity.
--
-- QUEM GRAVA: SO AS FUNCOES. A service role (o servidor) fica com SELECT e
-- mais nada nas quatro tabelas: lancamento nao se edita nem se apaga, se
-- ESTORNA (principio 2), e quem grava e numera sao as funcoes de
-- sql/razao-geral-funcao-v1.sql, que conferem, travam e gravam numa
-- transacao so. Um insert direto do servidor nao passaria -- de proposito.
--
-- A conta da linha e o NOME da conta do plano, como em bank_transactions:
-- renomear e apagar conta passam a levar as linhas do diario junto
-- (sql/plano-de-contas-edicao-funcao-v2.sql).
--
-- Cria tabela: liga a RLS aqui mesmo, nao atribui variavel por consulta e
-- nao define funcao -- as tres coisas que fazem o SQL Editor do Supabase
-- reescrever o arquivo. Logo depois de cada `create table if not exists`, a
-- forma e conferida: nome que ja existe no banco com outra forma para a
-- migracao com o nome da tabela e das colunas que faltam.
--
-- Roda ANTES de o codigo subir? Nao precisa: sem as tabelas, o sistema diz
-- que falta esta migracao, o razao e os bens ficam indisponiveis e o resto
-- segue como estava. Ordem: esta, depois sql/plano-de-contas-edicao-funcao-v2.sql,
-- depois sql/razao-geral-funcao-v1.sql.
--
-- Idempotente.

-- == 1. O lancamento ========================================================
create table if not exists public.journal_entries (
  id             uuid primary key default gen_random_uuid(),
  client_id      uuid not null references public.clients(id),
  numero         integer not null,
  data           date not null,
  tipo           text not null,          -- manual | depreciacao | abertura | baixa | estorno
  memo           text not null,          -- o historico
  motivo         text not null,          -- por que se lancou (a trilha)
  criado_por     uuid,                   -- auth.users.id
  criado_em      timestamptz not null default now(),
  estorno_de     uuid references public.journal_entries(id),
  estornado_por  uuid references public.journal_entries(id),
  bem_id         uuid,                   -- abertura e baixa: o bem
  ate            date                    -- depreciacao: o fim do mes ate onde foi
);

do $$
declare
  falta record;
begin
  for falta in
    select string_agg(esperada.coluna, ', ' order by esperada.ordem) as colunas
      from unnest(array['id', 'client_id', 'numero', 'data', 'tipo', 'memo', 'motivo', 'criado_por',
                        'criado_em', 'estorno_de', 'estornado_por', 'bem_id', 'ate'])
           with ordinality as esperada(coluna, ordem)
     where not exists (select 1 from information_schema.columns c
                        where c.table_schema = 'public' and c.table_name = 'journal_entries'
                          and c.column_name = esperada.coluna)
    having count(*) > 0
  loop
    raise exception 'public.journal_entries ja existia com OUTRA forma (faltam as colunas: %). Nada foi aplicado: esta migracao nao adota tabela que ela nao criou.', falta.colunas;
  end loop;
end $$;

-- == 2. As linhas ===========================================================
create table if not exists public.journal_entry_lines (
  id         uuid primary key default gen_random_uuid(),
  entry_id   uuid not null references public.journal_entries(id),
  client_id  uuid not null references public.clients(id),
  data       date not null,              -- a do lancamento (copia: os relatorios leem as linhas por data)
  ordem      integer not null,
  conta      text not null,              -- o NOME da conta do plano
  debito     numeric(14,2) not null default 0,
  credito    numeric(14,2) not null default 0,
  memo       text,
  bem_id     uuid,
  papel      text                        -- o papel da linha de um bem (lib/depreciacao.ts)
);

do $$
declare
  falta record;
begin
  for falta in
    select string_agg(esperada.coluna, ', ' order by esperada.ordem) as colunas
      from unnest(array['id', 'entry_id', 'client_id', 'data', 'ordem', 'conta', 'debito', 'credito',
                        'memo', 'bem_id', 'papel'])
           with ordinality as esperada(coluna, ordem)
     where not exists (select 1 from information_schema.columns c
                        where c.table_schema = 'public' and c.table_name = 'journal_entry_lines'
                          and c.column_name = esperada.coluna)
    having count(*) > 0
  loop
    raise exception 'public.journal_entry_lines ja existia com OUTRA forma (faltam as colunas: %). Nada foi aplicado: esta migracao nao adota tabela que ela nao criou.', falta.colunas;
  end loop;
end $$;

-- == 3. Os bens =============================================================
create table if not exists public.fixed_assets (
  id                  uuid primary key default gen_random_uuid(),
  client_id           uuid not null references public.clients(id),
  descricao           text not null,
  categoria           text not null,     -- lib/depreciacao.ts: CATEGORIAS_DE_BEM
  em_uso_desde        date not null,
  custo               numeric(14,2) not null,
  residual            numeric(14,2) not null default 0,
  vida_meses          integer not null,
  conta_do_bem        text not null,     -- ativo: onde o custo esta
  conta_acumulada     text not null,     -- ativo: a depreciacao acumulada
  conta_despesa       text not null,     -- despesa de depreciacao
  acumulada_anterior  numeric(14,2) not null default 0,   -- depreciacao de antes do sistema
  anterior_ate        date,                               -- ate o fim de que mes ela vale
  valores_declarados  jsonb not null default '{}'::jsonb, -- ano -> centavos (o valor da declaracao)
  compra_tx_id        uuid,              -- bank_transactions.id da compra, quando esta no livro
  situacao            text not null default 'ativo',      -- ativo | baixado | excluido
  baixado_em          date,
  baixa_id            uuid references public.journal_entries(id),
  abertura_id         uuid references public.journal_entries(id),
  criado_por          uuid,
  criado_em           timestamptz not null default now(),
  atualizado_em       timestamptz not null default now()
);

do $$
declare
  falta record;
begin
  for falta in
    select string_agg(esperada.coluna, ', ' order by esperada.ordem) as colunas
      from unnest(array['id', 'client_id', 'descricao', 'categoria', 'em_uso_desde', 'custo', 'residual',
                        'vida_meses', 'conta_do_bem', 'conta_acumulada', 'conta_despesa',
                        'acumulada_anterior', 'anterior_ate', 'valores_declarados', 'compra_tx_id',
                        'situacao', 'baixado_em', 'baixa_id', 'abertura_id', 'criado_por', 'criado_em',
                        'atualizado_em'])
           with ordinality as esperada(coluna, ordem)
     where not exists (select 1 from information_schema.columns c
                        where c.table_schema = 'public' and c.table_name = 'fixed_assets'
                          and c.column_name = esperada.coluna)
    having count(*) > 0
  loop
    raise exception 'public.fixed_assets ja existia com OUTRA forma (faltam as colunas: %). Nada foi aplicado: esta migracao nao adota tabela que ela nao criou.', falta.colunas;
  end loop;
end $$;

-- == 4. A trilha dos bens ===================================================
create table if not exists public.fixed_asset_audit (
  id         uuid primary key default gen_random_uuid(),
  bem_id     uuid not null references public.fixed_assets(id),
  client_id  uuid not null references public.clients(id),
  acao       text not null,              -- cadastrado | editado | excluido | baixado | baixa_estornada
  por        uuid,
  motivo     text,
  antes      jsonb,
  depois     jsonb,
  criado_em  timestamptz not null default now()
);

do $$
declare
  falta record;
begin
  for falta in
    select string_agg(esperada.coluna, ', ' order by esperada.ordem) as colunas
      from unnest(array['id', 'bem_id', 'client_id', 'acao', 'por', 'motivo', 'antes', 'depois', 'criado_em'])
           with ordinality as esperada(coluna, ordem)
     where not exists (select 1 from information_schema.columns c
                        where c.table_schema = 'public' and c.table_name = 'fixed_asset_audit'
                          and c.column_name = esperada.coluna)
    having count(*) > 0
  loop
    raise exception 'public.fixed_asset_audit ja existia com OUTRA forma (faltam as colunas: %). Nada foi aplicado: esta migracao nao adota tabela que ela nao criou.', falta.colunas;
  end loop;
end $$;

-- == 5. As regras que o banco segura ========================================
-- Conferidas pela TABELA (conrelid): restricao de mesmo nome noutra tabela
-- faria o `if not exists` pular calado.
do $$
begin
  -- Lancamento
  if not exists (select 1 from pg_constraint where conname = 'journal_entries_tipo_ck'
                   and conrelid = 'public.journal_entries'::regclass) then
    alter table public.journal_entries add constraint journal_entries_tipo_ck
      check (tipo in ('manual', 'depreciacao', 'abertura', 'baixa', 'estorno'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'journal_entries_numero_ck'
                   and conrelid = 'public.journal_entries'::regclass) then
    alter table public.journal_entries add constraint journal_entries_numero_ck check (numero > 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'journal_entries_texto_ck'
                   and conrelid = 'public.journal_entries'::regclass) then
    alter table public.journal_entries add constraint journal_entries_texto_ck
      check (char_length(btrim(memo)) between 1 and 400 and char_length(btrim(motivo)) between 5 and 500);
  end if;
  -- Estorno, e so estorno, aponta o original
  if not exists (select 1 from pg_constraint where conname = 'journal_entries_estorno_ck'
                   and conrelid = 'public.journal_entries'::regclass) then
    alter table public.journal_entries add constraint journal_entries_estorno_ck
      check ((tipo = 'estorno') = (estorno_de is not null) and (tipo <> 'estorno' or estornado_por is null));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'journal_entries_bem_fk'
                   and conrelid = 'public.journal_entries'::regclass) then
    alter table public.journal_entries add constraint journal_entries_bem_fk
      foreign key (bem_id) references public.fixed_assets(id);
  end if;

  -- Linha: debito OU credito, maior que zero
  if not exists (select 1 from pg_constraint where conname = 'journal_entry_lines_lado_ck'
                   and conrelid = 'public.journal_entry_lines'::regclass) then
    alter table public.journal_entry_lines add constraint journal_entry_lines_lado_ck
      check ((debito > 0 and credito = 0) or (credito > 0 and debito = 0));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'journal_entry_lines_papel_ck'
                   and conrelid = 'public.journal_entry_lines'::regclass) then
    alter table public.journal_entry_lines add constraint journal_entry_lines_papel_ck
      check (papel is null or papel in ('despesa', 'acumulada', 'abertura_custo', 'abertura_acumulada',
                                        'abertura_pl', 'baixa_acumulada', 'baixa_custo', 'baixa_resultado'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'journal_entry_lines_conta_ck'
                   and conrelid = 'public.journal_entry_lines'::regclass) then
    alter table public.journal_entry_lines add constraint journal_entry_lines_conta_ck
      check (char_length(btrim(conta)) > 0);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'journal_entry_lines_bem_fk'
                   and conrelid = 'public.journal_entry_lines'::regclass) then
    alter table public.journal_entry_lines add constraint journal_entry_lines_bem_fk
      foreign key (bem_id) references public.fixed_assets(id);
  end if;

  -- Bem
  if not exists (select 1 from pg_constraint where conname = 'fixed_assets_categoria_ck'
                   and conrelid = 'public.fixed_assets'::regclass) then
    alter table public.fixed_assets add constraint fixed_assets_categoria_ck
      check (categoria in ('moveis', 'equipamentos', 'computadores', 'veiculos', 'maquinas', 'software',
                           'benfeitorias', 'imovel_residencial', 'imovel_comercial', 'outros'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'fixed_assets_situacao_ck'
                   and conrelid = 'public.fixed_assets'::regclass) then
    alter table public.fixed_assets add constraint fixed_assets_situacao_ck
      check (situacao in ('ativo', 'baixado', 'excluido')
             and (situacao <> 'baixado' or (baixado_em is not null and baixa_id is not null))
             and (situacao = 'baixado' or (baixado_em is null and baixa_id is null)));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'fixed_assets_valores_ck'
                   and conrelid = 'public.fixed_assets'::regclass) then
    alter table public.fixed_assets add constraint fixed_assets_valores_ck
      check (custo > 0 and residual >= 0 and residual < custo
             and vida_meses between 1 and 600
             and acumulada_anterior >= 0 and acumulada_anterior <= custo - residual
             and (acumulada_anterior = 0) = (anterior_ate is null)
             and jsonb_typeof(valores_declarados) = 'object'
             and char_length(btrim(descricao)) between 1 and 200);
  end if;

  if not exists (select 1 from pg_constraint where conname = 'fixed_asset_audit_acao_ck'
                   and conrelid = 'public.fixed_asset_audit'::regclass) then
    alter table public.fixed_asset_audit add constraint fixed_asset_audit_acao_ck
      check (acao in ('cadastrado', 'editado', 'excluido', 'baixado', 'baixa_estornada'));
  end if;
end $$;

-- O numero e por cliente e nao se repete; um lancamento tem um estorno so.
create unique index if not exists journal_entries_numero_uk on public.journal_entries (client_id, numero);
create unique index if not exists journal_entries_um_estorno_uk on public.journal_entries (estorno_de) where estorno_de is not null;
create index if not exists journal_entries_cliente_data_idx on public.journal_entries (client_id, data);
create index if not exists journal_entry_lines_cliente_data_idx on public.journal_entry_lines (client_id, data);
create index if not exists journal_entry_lines_entry_idx on public.journal_entry_lines (entry_id, ordem);
create index if not exists journal_entry_lines_conta_idx on public.journal_entry_lines (conta);
create index if not exists journal_entry_lines_bem_idx on public.journal_entry_lines (bem_id) where bem_id is not null;
create index if not exists fixed_assets_cliente_idx on public.fixed_assets (client_id, situacao);
create index if not exists fixed_asset_audit_bem_idx on public.fixed_asset_audit (bem_id, criado_em desc);

-- == 6. Quem enxerga e quem grava ===========================================
-- RLS ligada e SEM policy: nenhum navegador le nem escreve aqui.
alter table public.journal_entries enable row level security;
alter table public.journal_entry_lines enable row level security;
alter table public.fixed_assets enable row level security;
alter table public.fixed_asset_audit enable row level security;
revoke all on public.journal_entries from anon, authenticated;
revoke all on public.journal_entry_lines from anon, authenticated;
revoke all on public.fixed_assets from anon, authenticated;
revoke all on public.fixed_asset_audit from anon, authenticated;

-- O servidor so LE: quem grava sao as funcoes (security definer).
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'revoke all on public.journal_entries from service_role';
    execute 'revoke all on public.journal_entry_lines from service_role';
    execute 'revoke all on public.fixed_assets from service_role';
    execute 'revoke all on public.fixed_asset_audit from service_role';
    execute 'grant select on public.journal_entries to service_role';
    execute 'grant select on public.journal_entry_lines to service_role';
    execute 'grant select on public.fixed_assets to service_role';
    execute 'grant select on public.fixed_asset_audit to service_role';
  end if;
end $$;

comment on table public.journal_entries is
  'Lancamento de diario (razao geral): sem banco, linhas em contas do plano que fecham entre si. Nao se edita nem se apaga: se estorna. Gravado so por lancar_no_razao, estornar_lancamento_do_razao e as funcoes dos bens (sql/razao-geral-funcao-v1.sql).';
comment on table public.journal_entry_lines is
  'Linhas do lancamento de diario: conta do plano (pelo NOME), debito OU credito. Entram no P&L e no Balanco como valor = credito - debito, sem perna de banco.';
comment on table public.fixed_assets is
  'Bens (imobilizado) com a depreciacao em linha reta e o valor da declaracao por ano (lib/depreciacao.ts). Gravado so pelas funcoes cadastrar_bem, editar_bem, excluir_bem e lancar_no_razao (baixa).';
comment on table public.fixed_asset_audit is
  'Trilha do cadastro dos bens: quem, quando, o motivo, como estava e como ficou.';

-- == 7. As contas que o modulo usa ==========================================
-- O plano e um so para a carteira inteira. Entram so as que faltam -- sem
-- diferenca de caixa e de espaco nas pontas, para nao nascer uma segunda
-- "Opening Balance Equity" ao lado da que a importacao do QuickBooks traz.
insert into public.bookkeeping_categories (name, kind, active)
select v.name, v.kind, true
  from (values
    ('Depreciation Expense',          'expense'),
    ('Accumulated Depreciation',      'asset'),
    ('Gain (Loss) on Sale of Assets', 'other_income'),
    ('Opening Balance Equity',        'non_pnl')
  ) as v(name, kind)
 where not exists (
   select 1 from public.bookkeeping_categories c where lower(btrim(c.name)) = lower(v.name)
 );

-- == Conferencia ============================================================
-- Sem atribuicao de variavel por consulta: subconsulta dentro do if.
do $$
begin
  if (select count(*) from information_schema.tables
       where table_schema = 'public'
         and table_name in ('journal_entries', 'journal_entry_lines', 'fixed_assets', 'fixed_asset_audit')) <> 4
  then
    raise exception 'faltam tabelas do razao geral';
  end if;

  if (select count(*) from pg_constraint
       where (conrelid = 'public.journal_entries'::regclass
              and conname in ('journal_entries_tipo_ck', 'journal_entries_numero_ck', 'journal_entries_texto_ck',
                              'journal_entries_estorno_ck', 'journal_entries_bem_fk'))
          or (conrelid = 'public.journal_entry_lines'::regclass
              and conname in ('journal_entry_lines_lado_ck', 'journal_entry_lines_papel_ck',
                              'journal_entry_lines_conta_ck', 'journal_entry_lines_bem_fk'))
          or (conrelid = 'public.fixed_assets'::regclass
              and conname in ('fixed_assets_categoria_ck', 'fixed_assets_situacao_ck', 'fixed_assets_valores_ck'))
          or (conrelid = 'public.fixed_asset_audit'::regclass
              and conname in ('fixed_asset_audit_acao_ck'))) <> 13
  then
    raise exception 'faltam restricoes do razao geral (esperado 13)';
  end if;

  if (select count(*) from pg_indexes
       where schemaname = 'public'
         and ((tablename = 'journal_entries'
               and indexname in ('journal_entries_numero_uk', 'journal_entries_um_estorno_uk', 'journal_entries_cliente_data_idx'))
           or (tablename = 'journal_entry_lines'
               and indexname in ('journal_entry_lines_cliente_data_idx', 'journal_entry_lines_entry_idx',
                                 'journal_entry_lines_conta_idx', 'journal_entry_lines_bem_idx'))
           or (tablename = 'fixed_assets' and indexname in ('fixed_assets_cliente_idx'))
           or (tablename = 'fixed_asset_audit' and indexname in ('fixed_asset_audit_bem_idx')))) <> 9
  then
    raise exception 'faltam indices do razao geral (esperado 9)';
  end if;

  if (select count(*) from pg_class
       where oid in ('public.journal_entries'::regclass, 'public.journal_entry_lines'::regclass,
                     'public.fixed_assets'::regclass, 'public.fixed_asset_audit'::regclass)
         and relrowsecurity) <> 4
  then
    raise exception 'tabela do razao sem RLS -- responderia ao navegador';
  end if;

  if exists (select 1 from information_schema.role_table_grants
              where table_schema = 'public'
                and table_name in ('journal_entries', 'journal_entry_lines', 'fixed_assets', 'fixed_asset_audit')
                and grantee in ('anon', 'authenticated')) then
    raise exception 'tabela do razao ainda tem privilegio para anon/authenticated';
  end if;

  if exists (select 1 from pg_roles where rolname = 'service_role') then
    if exists (select 1 from information_schema.role_table_grants
                where table_schema = 'public'
                  and table_name in ('journal_entries', 'journal_entry_lines', 'fixed_assets', 'fixed_asset_audit')
                  and grantee = 'service_role' and privilege_type <> 'SELECT') then
      raise exception 'a service role ainda grava direto no razao -- lancamento editavel deixaria de ser livro';
    end if;
    if (select count(*) from information_schema.role_table_grants
         where table_schema = 'public'
           and table_name in ('journal_entries', 'journal_entry_lines', 'fixed_assets', 'fixed_asset_audit')
           and grantee = 'service_role' and privilege_type = 'SELECT') <> 4 then
      raise exception 'a service role nao le o razao -- os relatorios nao enxergariam o diario';
    end if;
  end if;

  if (select count(distinct lower(btrim(name))) from public.bookkeeping_categories
       where lower(btrim(name)) in ('depreciation expense', 'accumulated depreciation',
                                    'gain (loss) on sale of assets', 'opening balance equity')) <> 4
  then
    raise exception 'faltam contas do modulo de depreciacao no plano';
  end if;

  raise notice 'razao geral: 4 tabelas, 13 restricoes, 9 indices, RLS, privilegios e contas conferidos';
end $$;

-- O que aparece no fim do SQL Editor: as contas do modulo e o grupo de cada
-- uma no plano. Grupo diferente do esperado (uma "Accumulated Depreciation"
-- que ja existia como despesa, por exemplo) e para corrigir no Plano de
-- contas antes de cadastrar bens.
select c.name as conta, c.kind as grupo, coalesce(c.active, true) as ativa,
       case lower(btrim(c.name))
         when 'depreciation expense' then 'expense'
         when 'accumulated depreciation' then 'asset'
         when 'gain (loss) on sale of assets' then 'other_income'
         when 'opening balance equity' then 'non_pnl'
       end as grupo_esperado
  from public.bookkeeping_categories c
 where lower(btrim(c.name)) in ('depreciation expense', 'accumulated depreciation',
                                'gain (loss) on sale of assets', 'opening balance equity')
 order by c.name;
