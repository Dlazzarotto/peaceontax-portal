-- sql/w9-prestador-v1.sql
-- O Form W-9 do PRESTADOR: o link pessoal que ele abre para preencher e
-- assinar, o W-9 GUARDADO para os 1099 dos anos seguintes (com o numero
-- fiscal cifrado) e a trilha de quem viu o numero inteiro.
--
-- POR QUE
-- Decisao do socio (12/2026): "na tabela de 1099, um link para preencher uma
-- W-9 que tambem sera gravada para futuros lancamentos". O W-9 e do CLIENTE
-- (quem paga e emite o 1099) e do PRESTADOR, pela mesma chave com que o 1099
-- junta o prestador (o nome no livro sem maiuscula, acento nem pontuacao --
-- lib/w9.ts, chaveDoPrestadorW9). O de 2026 aparece no 1099 de 2027 sem
-- ninguem refazer nada.
--
-- O NUMERO NUNCA FICA EM CLARO. O servidor cifra o SSN/EIN (AES-256-GCM, a
-- chave so na Vercel: W9_CHAVE) antes de gravar; aqui ficam o cifrado, a
-- versao da chave e os 4 ultimos digitos. Quem ler o banco nao le o numero.
--
-- O LINK E UMA CHAVE: a tabela guarda so a impressao digital (sha256). Vale
-- 30 dias, um aberto por prestador do cliente (o banco recusa o segundo), e
-- traz UM W-9 so (indice unico em payee_w9.link_id).
--
-- NADA SE APAGA. O W-9 nao se altera: corrigir e mandar outro (vale o
-- assinado por ultimo). Da linha do W-9 so se grava a ANULACAO (quando, por
-- quem e por que); do link, so o encerramento. A trilha de quem viu o numero
-- inteiro (payee_w9_views) e so insercao, e vem ANTES de o numero sair.
--
-- AS TRES TABELAS SAO NOVAS (nenhuma existe no painel). Se uma ja existir
-- com outra forma, a migracao para dizendo quais colunas faltam, antes de
-- qualquer indice.
--
-- Idempotente: rodar de novo nao muda nada. Sem funcao e sem atribuicao de
-- variavel por consulta (o detector de RLS do SQL Editor le `select ... into`
-- como criacao de tabela e reescreve o script). A RLS de cada tabela e
-- ligada logo depois do create, para o detector nao ter o que acrescentar.

-- == 1. Os links =============================================================
create table if not exists public.payee_w9_links (
  id                   uuid primary key default gen_random_uuid(),
  criado_em            timestamptz not null default now(),
  client_id            uuid not null references public.clients(id),
  chave_prestador      text not null,          -- a chave do 1099 (lib/w9.ts)
  prestador            text not null,          -- o nome como esta no livro
  email                text,                   -- para onde foi (nulo: a equipe copiou o link)
  token_sha256         text not null,          -- a impressao digital; o link nunca
  expira_em            timestamptz not null,
  criado_por           uuid,                   -- quem pediu (equipe ou o proprio cliente)
  encerrado_em         timestamptz,
  motivo_encerramento  text
);
alter table public.payee_w9_links enable row level security;

do $$
declare
  falta record;
begin
  for falta in
    select string_agg(esperada.coluna, ', ' order by esperada.ordem) as colunas
      from unnest(array['id', 'criado_em', 'client_id', 'chave_prestador', 'prestador', 'email',
                        'token_sha256', 'expira_em', 'criado_por', 'encerrado_em',
                        'motivo_encerramento']) with ordinality as esperada(coluna, ordem)
     where not exists (select 1 from information_schema.columns c
                        where c.table_schema = 'public' and c.table_name = 'payee_w9_links'
                          and c.column_name = esperada.coluna)
    having count(*) > 0
  loop
    raise exception 'public.payee_w9_links ja existia com OUTRA forma (faltam as colunas: %). Nada foi aplicado: esta migracao nao adota tabela que ela nao criou.', falta.colunas;
  end loop;
end $$;

-- == 2. Os W-9 ===============================================================
create table if not exists public.payee_w9 (
  id                   uuid primary key default gen_random_uuid(),
  criado_em            timestamptz not null default now(),
  client_id            uuid not null references public.clients(id),
  chave_prestador      text not null,
  prestador            text not null,
  origem               text not null,          -- 'link' (o prestador) ou 'equipe' (papel)
  link_id              uuid references public.payee_w9_links(id),
  staff_id             uuid,                   -- quem digitou o papel
  nome                 text not null,          -- linha 1
  nome_empresa         text,                   -- linha 2
  classificacao        text not null,          -- linha 3a
  llc_tipo             text,
  outra_classificacao  text,
  socios_estrangeiros  boolean not null default false,  -- linha 3b
  codigo_isencao       text,                   -- linha 4
  codigo_fatca         text,
  endereco             text not null,          -- linha 5
  cidade_estado_cep    text not null,          -- linha 6
  numeros_conta        text,                   -- linha 7
  tin_tipo             text not null,          -- 'ssn' (SSN ou ITIN) ou 'ein'
  tin_cifrado          text not null,          -- AES-256-GCM; nunca o numero
  tin_chave_versao     integer not null,
  tin_final            text not null,          -- os 4 ultimos digitos
  retencao_backup      boolean not null default false,  -- item 2 riscado
  assinatura           text,                   -- o nome digitado (link)
  assinado_em          timestamptz,            -- o instante da assinatura (link)
  data_do_papel        date,                   -- a data do papel (equipe)
  papel_assinado       boolean,                -- o papel veio assinado? (equipe)
  ip                   text,
  navegador            text,
  texto_versao         text not null,
  texto_sha256         text not null,
  documento_sha256     text not null,          -- lib/w9-prova.ts: cobre o cifrado, nao o numero
  anulado_em           timestamptz,
  anulado_por          uuid,
  motivo_anulacao      text
);
alter table public.payee_w9 enable row level security;

do $$
declare
  falta record;
begin
  for falta in
    select string_agg(esperada.coluna, ', ' order by esperada.ordem) as colunas
      from unnest(array['id', 'criado_em', 'client_id', 'chave_prestador', 'prestador', 'origem',
                        'link_id', 'staff_id', 'nome', 'nome_empresa', 'classificacao', 'llc_tipo',
                        'outra_classificacao', 'socios_estrangeiros', 'codigo_isencao', 'codigo_fatca',
                        'endereco', 'cidade_estado_cep', 'numeros_conta', 'tin_tipo', 'tin_cifrado',
                        'tin_chave_versao', 'tin_final', 'retencao_backup', 'assinatura', 'assinado_em',
                        'data_do_papel', 'papel_assinado', 'ip', 'navegador', 'texto_versao',
                        'texto_sha256', 'documento_sha256', 'anulado_em', 'anulado_por',
                        'motivo_anulacao']) with ordinality as esperada(coluna, ordem)
     where not exists (select 1 from information_schema.columns c
                        where c.table_schema = 'public' and c.table_name = 'payee_w9'
                          and c.column_name = esperada.coluna)
    having count(*) > 0
  loop
    raise exception 'public.payee_w9 ja existia com OUTRA forma (faltam as colunas: %). Nada foi aplicado: esta migracao nao adota tabela que ela nao criou.', falta.colunas;
  end loop;
end $$;

-- == 3. Quem viu o numero inteiro ===========================================
create table if not exists public.payee_w9_views (
  id         uuid primary key default gen_random_uuid(),
  criado_em  timestamptz not null default now(),
  w9_id      uuid not null references public.payee_w9(id),
  client_id  uuid not null references public.clients(id),
  staff_id   uuid not null,
  acao       text not null,                    -- 'revelar' (na tela) ou 'imprimir'
  motivo     text not null
);
alter table public.payee_w9_views enable row level security;

do $$
declare
  falta record;
begin
  for falta in
    select string_agg(esperada.coluna, ', ' order by esperada.ordem) as colunas
      from unnest(array['id', 'criado_em', 'w9_id', 'client_id', 'staff_id', 'acao',
                        'motivo']) with ordinality as esperada(coluna, ordem)
     where not exists (select 1 from information_schema.columns c
                        where c.table_schema = 'public' and c.table_name = 'payee_w9_views'
                          and c.column_name = esperada.coluna)
    having count(*) > 0
  loop
    raise exception 'public.payee_w9_views ja existia com OUTRA forma (faltam as colunas: %). Nada foi aplicado: esta migracao nao adota tabela que ela nao criou.', falta.colunas;
  end loop;
end $$;

-- == 4. As regras ============================================================
do $$
begin
  -- O link
  if not exists (select 1 from pg_constraint where conname = 'payee_w9_links_sha_ck'
                   and conrelid = 'public.payee_w9_links'::regclass) then
    alter table public.payee_w9_links add constraint payee_w9_links_sha_ck
      check (token_sha256 ~ '^[0-9a-f]{64}$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'payee_w9_links_email_ck'
                   and conrelid = 'public.payee_w9_links'::regclass) then
    alter table public.payee_w9_links add constraint payee_w9_links_email_ck
      check (email is null or email ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'payee_w9_links_prazo_ck'
                   and conrelid = 'public.payee_w9_links'::regclass) then
    alter table public.payee_w9_links add constraint payee_w9_links_prazo_ck
      check (expira_em > criado_em);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'payee_w9_links_encerra_ck'
                   and conrelid = 'public.payee_w9_links'::regclass) then
    alter table public.payee_w9_links add constraint payee_w9_links_encerra_ck
      check ((encerrado_em is null) = (motivo_encerramento is null));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'payee_w9_links_chave_ck'
                   and conrelid = 'public.payee_w9_links'::regclass) then
    alter table public.payee_w9_links add constraint payee_w9_links_chave_ck
      check (length(btrim(chave_prestador)) > 0 and length(btrim(prestador)) > 0);
  end if;

  -- O W-9
  if not exists (select 1 from pg_constraint where conname = 'payee_w9_origem_ck'
                   and conrelid = 'public.payee_w9'::regclass) then
    alter table public.payee_w9 add constraint payee_w9_origem_ck
      check (origem in ('link', 'equipe'));
  end if;
  -- Quem assinou tem de estar provado: o link, o nome digitado e o instante;
  -- ou, no papel, quem digitou e a data do papel. Uma origem, um conjunto.
  if not exists (select 1 from pg_constraint where conname = 'payee_w9_quem_ck'
                   and conrelid = 'public.payee_w9'::regclass) then
    alter table public.payee_w9 add constraint payee_w9_quem_ck
      check ((origem = 'link' and link_id is not null and assinado_em is not null
              and length(btrim(coalesce(assinatura, ''))) >= 2 and data_do_papel is null)
          or (origem = 'equipe' and staff_id is not null and data_do_papel is not null
              and link_id is null and assinatura is null and assinado_em is null));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'payee_w9_classificacao_ck'
                   and conrelid = 'public.payee_w9'::regclass) then
    alter table public.payee_w9 add constraint payee_w9_classificacao_ck
      check (classificacao in ('individual', 'c_corp', 's_corp', 'partnership', 'trust_estate', 'llc', 'outra'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'payee_w9_llc_ck'
                   and conrelid = 'public.payee_w9'::regclass) then
    alter table public.payee_w9 add constraint payee_w9_llc_ck
      check ((classificacao = 'llc') = (llc_tipo is not null)
         and (llc_tipo is null or llc_tipo in ('C', 'S', 'P')));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'payee_w9_tin_ck'
                   and conrelid = 'public.payee_w9'::regclass) then
    alter table public.payee_w9 add constraint payee_w9_tin_ck
      check (tin_tipo in ('ssn', 'ein') and tin_final ~ '^[0-9]{4}$'
         and length(tin_cifrado) >= 40 and tin_chave_versao >= 1);
  end if;
  if not exists (select 1 from pg_constraint where conname = 'payee_w9_codigos_ck'
                   and conrelid = 'public.payee_w9'::regclass) then
    alter table public.payee_w9 add constraint payee_w9_codigos_ck
      check ((codigo_isencao is null or codigo_isencao ~ '^([1-9]|1[0-3])$')
         and (codigo_fatca is null or codigo_fatca ~ '^[A-M]$'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'payee_w9_sha_ck'
                   and conrelid = 'public.payee_w9'::regclass) then
    alter table public.payee_w9 add constraint payee_w9_sha_ck
      check (texto_sha256 ~ '^[0-9a-f]{64}$' and documento_sha256 ~ '^[0-9a-f]{64}$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'payee_w9_anula_ck'
                   and conrelid = 'public.payee_w9'::regclass) then
    alter table public.payee_w9 add constraint payee_w9_anula_ck
      check ((anulado_em is null) = (motivo_anulacao is null)
         and (motivo_anulacao is null or length(btrim(motivo_anulacao)) >= 3));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'payee_w9_chave_ck'
                   and conrelid = 'public.payee_w9'::regclass) then
    alter table public.payee_w9 add constraint payee_w9_chave_ck
      check (length(btrim(chave_prestador)) > 0 and length(btrim(nome)) > 0);
  end if;

  -- A trilha
  if not exists (select 1 from pg_constraint where conname = 'payee_w9_views_acao_ck'
                   and conrelid = 'public.payee_w9_views'::regclass) then
    alter table public.payee_w9_views add constraint payee_w9_views_acao_ck
      check (acao in ('revelar', 'imprimir') and length(btrim(motivo)) >= 3);
  end if;
end $$;

-- A impressao digital acha o link (e nunca duas linhas para a mesma chave).
create unique index if not exists payee_w9_links_sha_uk
  on public.payee_w9_links (token_sha256);
-- UM link aberto por prestador do cliente. Parcial de proposito -- nunca e
-- alvo de `on conflict`, que nao infere indice parcial.
create unique index if not exists payee_w9_links_aberto_uk
  on public.payee_w9_links (client_id, chave_prestador) where encerrado_em is null;
-- UM W-9 por link: dois envios ao mesmo tempo, o segundo recebe 23505.
create unique index if not exists payee_w9_link_uk
  on public.payee_w9 (link_id) where link_id is not null;
create index if not exists payee_w9_cliente_idx
  on public.payee_w9 (client_id, chave_prestador);
create index if not exists payee_w9_views_w9_idx
  on public.payee_w9_views (w9_id);

-- == 5. Quem enxerga e quem altera ==========================================
-- RLS ligada e SEM policy: nenhum navegador le nem escreve aqui. Quem
-- trabalha nestas tabelas e o servidor, com a service role key.
revoke all on public.payee_w9_links from anon, authenticated;
revoke all on public.payee_w9 from anon, authenticated;
revoke all on public.payee_w9_views from anon, authenticated;

-- Do link so o encerramento se altera; do W-9 so a anulacao; a trilha so
-- recebe linhas. Nada se apaga.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant select, insert on public.payee_w9_links to service_role';
    execute 'revoke update, delete, truncate on public.payee_w9_links from service_role';
    execute 'grant update (encerrado_em, motivo_encerramento) on public.payee_w9_links to service_role';

    execute 'grant select, insert on public.payee_w9 to service_role';
    execute 'revoke update, delete, truncate on public.payee_w9 from service_role';
    execute 'grant update (anulado_em, anulado_por, motivo_anulacao) on public.payee_w9 to service_role';

    execute 'grant select, insert on public.payee_w9_views to service_role';
    execute 'revoke update, delete, truncate on public.payee_w9_views from service_role';
  end if;
end $$;

comment on table public.payee_w9_links is
  'Link pessoal do Form W-9 do prestador. Guarda so a impressao digital (sha256) do link; so o encerramento se altera (sql/w9-prestador-v1.sql).';
comment on table public.payee_w9 is
  'Form W-9 do prestador, por cliente e chave do prestador do 1099. O SSN/EIN fica cifrado (AES-256-GCM, chave W9_CHAVE na Vercel); so a anulacao se altera (sql/w9-prestador-v1.sql).';
comment on table public.payee_w9_views is
  'Quem viu ou imprimiu o numero inteiro de um W-9, com o motivo. So insercao (sql/w9-prestador-v1.sql).';

-- == Conferencia ============================================================
-- Sem atribuicao de variavel por consulta: subconsulta dentro do if.
do $$
begin
  if (select count(*) from pg_constraint
       where conrelid = 'public.payee_w9_links'::regclass
         and conname in ('payee_w9_links_sha_ck', 'payee_w9_links_email_ck', 'payee_w9_links_prazo_ck',
                         'payee_w9_links_encerra_ck', 'payee_w9_links_chave_ck')) <> 5
  then
    raise exception 'faltam CHECKs do link do W-9 (esperado 5)';
  end if;
  if (select count(*) from pg_constraint
       where conrelid = 'public.payee_w9'::regclass
         and conname in ('payee_w9_origem_ck', 'payee_w9_quem_ck', 'payee_w9_classificacao_ck', 'payee_w9_llc_ck',
                         'payee_w9_tin_ck', 'payee_w9_codigos_ck', 'payee_w9_sha_ck', 'payee_w9_anula_ck',
                         'payee_w9_chave_ck')) <> 9
  then
    raise exception 'faltam CHECKs do W-9 (esperado 9)';
  end if;
  if not exists (select 1 from pg_constraint where conname = 'payee_w9_views_acao_ck'
                   and conrelid = 'public.payee_w9_views'::regclass) then
    raise exception 'falta o CHECK da trilha do W-9';
  end if;

  -- Pela tabela: indice de mesmo nome noutra tabela faria o
  -- `create index if not exists` pular calado.
  if (select count(*) from pg_indexes where schemaname = 'public' and tablename = 'payee_w9_links'
         and indexname in ('payee_w9_links_sha_uk', 'payee_w9_links_aberto_uk')) <> 2
     or (select count(*) from pg_indexes where schemaname = 'public' and tablename = 'payee_w9'
         and indexname in ('payee_w9_link_uk', 'payee_w9_cliente_idx')) <> 2
     or (select count(*) from pg_indexes where schemaname = 'public' and tablename = 'payee_w9_views'
         and indexname = 'payee_w9_views_w9_idx') <> 1
  then
    raise exception 'faltam indices do W-9 (esperado 5, nas tabelas certas)';
  end if;

  if not (select relrowsecurity from pg_class where oid = 'public.payee_w9_links'::regclass)
     or not (select relrowsecurity from pg_class where oid = 'public.payee_w9'::regclass)
     or not (select relrowsecurity from pg_class where oid = 'public.payee_w9_views'::regclass)
  then
    raise exception 'tabela do W-9 sem RLS -- responderia ao navegador';
  end if;

  -- Os CHECKs se conferem DE VERDADE: o predicado real copiado para uma
  -- tabela temporaria, com as colunas que ele le, e testado la.
  execute format('create temp table _conferir_w9 (origem text, link_id uuid, staff_id uuid, assinatura text, assinado_em timestamptz, data_do_papel date, classificacao text, llc_tipo text, constraint c1 %s, constraint c2 %s)',
    (select pg_get_constraintdef(oid) from pg_constraint
      where conname = 'payee_w9_quem_ck' and conrelid = 'public.payee_w9'::regclass),
    (select pg_get_constraintdef(oid) from pg_constraint
      where conname = 'payee_w9_llc_ck' and conrelid = 'public.payee_w9'::regclass));
  insert into _conferir_w9 (origem, link_id, assinatura, assinado_em, classificacao)
    values ('link', gen_random_uuid(), 'Maria Souza', now(), 'individual');
  insert into _conferir_w9 (origem, staff_id, data_do_papel, classificacao, llc_tipo)
    values ('equipe', gen_random_uuid(), current_date, 'llc', 'P');
  begin
    insert into _conferir_w9 (origem, link_id, assinado_em, classificacao)
      values ('link', gen_random_uuid(), now(), 'individual');
    raise exception 'o CHECK aceitou um W-9 pelo link SEM a assinatura';
  exception when check_violation then null;
  end;
  begin
    insert into _conferir_w9 (origem, staff_id, classificacao)
      values ('equipe', gen_random_uuid(), 'individual');
    raise exception 'o CHECK aceitou um W-9 em papel SEM a data';
  exception when check_violation then null;
  end;
  begin
    insert into _conferir_w9 (origem, staff_id, data_do_papel, link_id, classificacao)
      values ('equipe', gen_random_uuid(), current_date, gen_random_uuid(), 'individual');
    raise exception 'o CHECK aceitou um W-9 em papel com link';
  exception when check_violation then null;
  end;
  begin
    insert into _conferir_w9 (origem, link_id, assinatura, assinado_em, classificacao)
      values ('link', gen_random_uuid(), 'Maria Souza', now(), 'llc');
    raise exception 'o CHECK aceitou uma LLC sem C, S ou P';
  exception when check_violation then null;
  end;
  begin
    insert into _conferir_w9 (origem, link_id, assinatura, assinado_em, classificacao, llc_tipo)
      values ('link', gen_random_uuid(), 'Maria Souza', now(), 'individual', 'C');
    raise exception 'o CHECK aceitou C/S/P em quem nao e LLC';
  exception when check_violation then null;
  end;
  drop table _conferir_w9;

  if exists (select 1 from pg_roles where rolname = 'service_role') then
    if not has_table_privilege('service_role', 'public.payee_w9', 'INSERT')
       or not has_table_privilege('service_role', 'public.payee_w9_links', 'INSERT')
       or not has_table_privilege('service_role', 'public.payee_w9_views', 'INSERT')
    then
      raise exception 'a service role nao grava o W-9, o link ou a trilha -- o recurso nao funcionaria';
    end if;
    if has_column_privilege('service_role', 'public.payee_w9', 'tin_cifrado', 'UPDATE')
       or has_column_privilege('service_role', 'public.payee_w9', 'nome', 'UPDATE')
       or has_column_privilege('service_role', 'public.payee_w9', 'documento_sha256', 'UPDATE')
       or has_table_privilege('service_role', 'public.payee_w9', 'DELETE')
    then
      raise exception 'a service role ainda altera o numero, o nome ou o sha256 do W-9, ou o apaga';
    end if;
    if not has_column_privilege('service_role', 'public.payee_w9', 'anulado_em', 'UPDATE') then
      raise exception 'a service role nao anula o W-9 -- a equipe nao teria como tirar um W-9 errado';
    end if;
    if has_column_privilege('service_role', 'public.payee_w9_links', 'token_sha256', 'UPDATE')
       or has_column_privilege('service_role', 'public.payee_w9_links', 'expira_em', 'UPDATE')
       or has_table_privilege('service_role', 'public.payee_w9_links', 'DELETE')
    then
      raise exception 'a service role ainda troca a chave ou o prazo do link do W-9, ou o apaga';
    end if;
    if not has_column_privilege('service_role', 'public.payee_w9_links', 'encerrado_em', 'UPDATE') then
      raise exception 'a service role nao encerra o link -- o pedido novo deixaria dois links valendo';
    end if;
    if has_table_privilege('service_role', 'public.payee_w9_views', 'UPDATE')
       or has_table_privilege('service_role', 'public.payee_w9_views', 'DELETE')
    then
      raise exception 'a service role ainda altera ou apaga a trilha de quem viu o numero';
    end if;
  end if;

  if has_table_privilege('anon', 'public.payee_w9', 'SELECT')
     or has_table_privilege('authenticated', 'public.payee_w9', 'SELECT')
     or has_table_privilege('anon', 'public.payee_w9_links', 'SELECT')
     or has_table_privilege('authenticated', 'public.payee_w9_links', 'SELECT')
     or has_table_privilege('anon', 'public.payee_w9_views', 'SELECT')
     or has_table_privilege('authenticated', 'public.payee_w9_views', 'SELECT')
  then
    raise exception 'o navegador ainda le uma tabela do W-9';
  end if;
end $$;

-- O que ficou (as tres tabelas, as linhas e os privilegios da service role):
select t.tabela,
       (select relrowsecurity from pg_class where oid = ('public.' || t.tabela)::regclass) as rls_ligada,
       (select count(*) from information_schema.columns c where c.table_schema = 'public' and c.table_name = t.tabela) as colunas,
       (select count(*) from pg_indexes i where i.schemaname = 'public' and i.tablename = t.tabela) as indices
  from (values ('payee_w9_links'), ('payee_w9'), ('payee_w9_views')) as t(tabela)
 order by t.tabela;
