-- sql/aceite-por-link-v1.sql
-- O aceite do contrato recorrente por um LINK PESSOAL mandado por e-mail.
--
-- POR QUE
-- Decisao do socio (12/2026): "o cliente aceita pelo e-mail, como eu tinha
-- pedido". A primeira versao do aceite por clique (sql/aceite-por-clique-v1.sql)
-- so aceitava pelo portal: o e-mail apenas avisava e levava ao login, e o
-- botao "Enviar p/ aceite" recusava quem nao tinha acesso ao portal -- a
-- carteira importada inteira, que nunca recebeu convite. Agora o botao manda
-- um link pessoal: o cliente clica, le, marca, aceita e vai direto ao Stripe
-- (debito) ou o contrato ativa (fatura). Sem senha.
--
-- QUEM ACEITOU. O link prova que a pessoa tinha acesso a caixa de e-mail para
-- onde ele foi -- a conferencia de identidade do DocuSign no padrao. O aceite
-- grava o link usado e o endereco (origem 'email'), junto com o texto exato,
-- o sha256, o IP, o navegador e a hora, como ja gravava.
--
-- O LINK E UMA CHAVE. A tabela guarda so a IMPRESSAO DIGITAL dele (sha256):
-- quem ler a tabela nao abre o aceite de ninguem. Vale 30 dias, um por
-- contrato (o reenvio encerra o anterior; o banco nao admite dois abertos),
-- e o codigo o recusa se o e-mail
-- do cadastro mudar. Do link so se altera o ENCERRAMENTO (quando e por que).
--
-- RODA DEPOIS de sql/aceite-por-clique-v1.sql: altera as duas tabelas dela
-- (a origem nova no aceite e no cartao autorizado).
--
-- ANTES DESTA MIGRACAO o codigo no ar segue como antes: o portal e o balcao
-- gravam o mesmo aceite de sempre (sem as colunas novas) e o "Enviar p/
-- aceite" avisa pelo portal quem tem login, dizendo que o link depende deste
-- arquivo.
--
-- Idempotente: rodar de novo nao muda nada. Sem funcao e sem atribuicao de
-- variavel por consulta (o detector de RLS do SQL Editor le `select ... into`
-- como criacao de tabela e reescreve o script).

-- == 1. Os links =============================================================
create table if not exists public.client_acceptance_links (
  id                   uuid primary key default gen_random_uuid(),
  criado_em            timestamptz not null default now(),
  client_id            uuid not null references public.clients(id),
  plan_id              uuid not null references public.payment_plans(id),
  email                text not null,          -- para onde o link foi
  token_sha256         text not null,          -- a impressao digital; o link nunca
  expira_em            timestamptz not null,
  criado_por           uuid,                   -- quem da equipe enviou
  encerrado_em         timestamptz,
  motivo_encerramento  text
);
-- A RLS e ligada aqui mesmo, logo depois do create: o detector do SQL Editor
-- nao tem o que acrescentar.
alter table public.client_acceptance_links enable row level security;

-- A tabela ja existia com OUTRA forma? `create table if not exists` adotaria
-- calado (foi o que derrubou a primeira versao do aceite). Para aqui, antes
-- de qualquer indice, dizendo a tabela e as colunas que faltam.
do $$
declare
  falta record;
begin
  for falta in
    select string_agg(esperada.coluna, ', ' order by esperada.ordem) as colunas
      from unnest(array['id', 'criado_em', 'client_id', 'plan_id', 'email', 'token_sha256',
                        'expira_em', 'criado_por', 'encerrado_em',
                        'motivo_encerramento']) with ordinality as esperada(coluna, ordem)
     where not exists (select 1 from information_schema.columns c
                        where c.table_schema = 'public' and c.table_name = 'client_acceptance_links'
                          and c.column_name = esperada.coluna)
    having count(*) > 0
  loop
    raise exception 'public.client_acceptance_links ja existia com OUTRA forma (faltam as colunas: %). Nada foi aplicado: esta migracao nao adota tabela que ela nao criou. Confira quem criou essa tabela antes de seguir.', falta.colunas;
  end loop;
end $$;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'client_acceptance_links_sha_ck'
                   and conrelid = 'public.client_acceptance_links'::regclass) then
    alter table public.client_acceptance_links add constraint client_acceptance_links_sha_ck
      check (token_sha256 ~ '^[0-9a-f]{64}$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'client_acceptance_links_email_ck'
                   and conrelid = 'public.client_acceptance_links'::regclass) then
    alter table public.client_acceptance_links add constraint client_acceptance_links_email_ck
      check (email ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$');
  end if;
  if not exists (select 1 from pg_constraint where conname = 'client_acceptance_links_prazo_ck'
                   and conrelid = 'public.client_acceptance_links'::regclass) then
    alter table public.client_acceptance_links add constraint client_acceptance_links_prazo_ck
      check (expira_em > criado_em);
  end if;
  -- Encerrado tem motivo; aberto nao tem.
  if not exists (select 1 from pg_constraint where conname = 'client_acceptance_links_encerra_ck'
                   and conrelid = 'public.client_acceptance_links'::regclass) then
    alter table public.client_acceptance_links add constraint client_acceptance_links_encerra_ck
      check ((encerrado_em is null) = (motivo_encerramento is null));
  end if;
end $$;

-- A impressao digital acha o link (e nunca duas linhas para a mesma chave).
create unique index if not exists client_acceptance_links_sha_uk
  on public.client_acceptance_links (token_sha256);
-- UM link aberto por contrato, garantido pelo banco: o reenvio encerra o
-- anterior antes de gravar o novo, e dois envios ao mesmo tempo nao deixam
-- dois links valendo (o segundo recebe 23505). Parcial de proposito -- nunca
-- e alvo de `on conflict`, que nao infere indice parcial.
create unique index if not exists client_acceptance_links_aberto_uk
  on public.client_acceptance_links (plan_id) where encerrado_em is null;

-- == 2. O aceite pelo link ===================================================
alter table public.client_acceptances add column if not exists link_id uuid
  references public.client_acceptance_links(id);
alter table public.client_acceptances add column if not exists email_destino text;

-- As origens: 'email' entra. O CHECK antigo nao a conhece; troca-se so
-- quando falta (rodar de novo nao mexe).
do $$
begin
  if exists (select 1 from pg_constraint where conname = 'client_acceptances_origem_ck'
               and conrelid = 'public.client_acceptances'::regclass
               and pg_get_constraintdef(oid) not like '%email%') then
    alter table public.client_acceptances drop constraint client_acceptances_origem_ck;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'client_acceptances_origem_ck'
                   and conrelid = 'public.client_acceptances'::regclass) then
    alter table public.client_acceptances add constraint client_acceptances_origem_ck
      check (origem in ('portal', 'balcao', 'email'));
  end if;

  -- Quem aceitou tem de estar provado: o login no portal; a pessoa da equipe
  -- E o nome digitado no balcao; ou o LINK e o e-mail para onde ele foi.
  if exists (select 1 from pg_constraint where conname = 'client_acceptances_quem_ck'
               and conrelid = 'public.client_acceptances'::regclass
               and pg_get_constraintdef(oid) not like '%link_id%') then
    alter table public.client_acceptances drop constraint client_acceptances_quem_ck;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'client_acceptances_quem_ck'
                   and conrelid = 'public.client_acceptances'::regclass) then
    alter table public.client_acceptances add constraint client_acceptances_quem_ck
      check ((origem = 'portal' and user_id is not null)
          or (origem = 'balcao' and staff_id is not null
              and length(btrim(coalesce(nome_digitado, ''))) >= 3)
          or (origem = 'email' and link_id is not null
              and length(btrim(coalesce(email_destino, ''))) >= 3));
  end if;

  -- O cartao cadastrado depois do aceite pelo link (contrato por fatura com
  -- a caixa dos avulsos) tem a origem 'email'.
  if exists (select 1 from pg_constraint where conname = 'client_authorized_methods_origem_ck'
               and conrelid = 'public.client_authorized_methods'::regclass
               and pg_get_constraintdef(oid) not like '%email%') then
    alter table public.client_authorized_methods drop constraint client_authorized_methods_origem_ck;
  end if;
  if not exists (select 1 from pg_constraint where conname = 'client_authorized_methods_origem_ck'
                   and conrelid = 'public.client_authorized_methods'::regclass) then
    alter table public.client_authorized_methods add constraint client_authorized_methods_origem_ck
      check (origem in ('portal', 'balcao', 'contrato', 'email'));
  end if;
end $$;

-- == 3. Quem enxerga e quem altera ==========================================
-- RLS ligada e SEM policy: nenhum navegador le nem escreve aqui. Quem
-- trabalha nesta tabela e o servidor, com a service role key.
revoke all on public.client_acceptance_links from anon, authenticated;

-- Do link so se altera o encerramento (privilegio por COLUNA); nao se apaga.
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant select, insert on public.client_acceptance_links to service_role';
    execute 'revoke update, delete, truncate on public.client_acceptance_links from service_role';
    execute 'grant update (encerrado_em, motivo_encerramento) on public.client_acceptance_links to service_role';
  end if;
end $$;

comment on table public.client_acceptance_links is
  'Link pessoal do aceite do contrato, mandado por e-mail. Guarda so a impressao digital (sha256) do link; so o encerramento se altera (sql/aceite-por-link-v1.sql).';

-- == Conferencia ============================================================
-- Sem atribuicao de variavel por consulta: subconsulta dentro do if.
do $$
begin
  if (select count(*) from information_schema.columns
       where table_schema = 'public' and table_name = 'client_acceptances'
         and column_name in ('link_id', 'email_destino')) <> 2
  then
    raise exception 'faltam as colunas do link no aceite (link_id, email_destino)';
  end if;

  if (select count(*) from pg_constraint
       where conrelid = 'public.client_acceptance_links'::regclass
         and conname in ('client_acceptance_links_sha_ck', 'client_acceptance_links_email_ck',
                         'client_acceptance_links_prazo_ck', 'client_acceptance_links_encerra_ck')) <> 4
  then
    raise exception 'faltam CHECKs do link do aceite (esperado 4)';
  end if;

  -- Pela tabela: indice de mesmo nome noutra tabela faria o
  -- `create index if not exists` pular calado.
  if (select count(*) from pg_indexes
       where schemaname = 'public' and tablename = 'client_acceptance_links'
         and indexname in ('client_acceptance_links_sha_uk', 'client_acceptance_links_aberto_uk')) <> 2
  then
    raise exception 'faltam indices do link do aceite (esperado 2)';
  end if;

  if not (select relrowsecurity from pg_class where oid = 'public.client_acceptance_links'::regclass) then
    raise exception 'tabela do link sem RLS -- responderia ao navegador';
  end if;

  -- Os CHECKs trocados se conferem DE VERDADE: o predicado real copiado para
  -- uma tabela temporaria, com as colunas que ele le, e testado la. Ler o
  -- texto do CHECK nao prova nada; inserir no aceite tambem nao serviria
  -- (ele nao se apaga).
  execute format('create temp table _conferir_quem (origem text, user_id uuid, staff_id uuid, nome_digitado text, link_id uuid, email_destino text, constraint c1 %s, constraint c2 %s)',
    (select pg_get_constraintdef(oid) from pg_constraint
      where conname = 'client_acceptances_quem_ck' and conrelid = 'public.client_acceptances'::regclass),
    (select pg_get_constraintdef(oid) from pg_constraint
      where conname = 'client_acceptances_origem_ck' and conrelid = 'public.client_acceptances'::regclass));
  insert into _conferir_quem (origem, link_id, email_destino)
    values ('email', gen_random_uuid(), 'maria@exemplo.com');
  insert into _conferir_quem (origem, user_id) values ('portal', gen_random_uuid());
  insert into _conferir_quem (origem, staff_id, nome_digitado) values ('balcao', gen_random_uuid(), 'Maria Souza');
  begin
    insert into _conferir_quem (origem, email_destino) values ('email', 'maria@exemplo.com');
    raise exception 'o CHECK aceitou um aceite pelo e-mail SEM o link';
  exception when check_violation then null;
  end;
  begin
    insert into _conferir_quem (origem, link_id) values ('email', gen_random_uuid());
    raise exception 'o CHECK aceitou um aceite pelo e-mail SEM o endereco';
  exception when check_violation then null;
  end;
  begin
    insert into _conferir_quem (origem, user_id) values ('whatsapp', gen_random_uuid());
    raise exception 'o CHECK aceitou uma origem desconhecida';
  exception when check_violation then null;
  end;
  drop table _conferir_quem;

  execute format('create temp table _conferir_cartao (origem text, constraint c %s)',
    (select pg_get_constraintdef(oid) from pg_constraint
      where conname = 'client_authorized_methods_origem_ck' and conrelid = 'public.client_authorized_methods'::regclass));
  insert into _conferir_cartao (origem) values ('portal'), ('balcao'), ('contrato'), ('email');
  drop table _conferir_cartao;

  if exists (select 1 from pg_roles where rolname = 'service_role') then
    if not has_table_privilege('service_role', 'public.client_acceptance_links', 'INSERT') then
      raise exception 'a service role nao grava o link -- o "Enviar p/ aceite" nao funcionaria';
    end if;
    if has_column_privilege('service_role', 'public.client_acceptance_links', 'token_sha256', 'UPDATE')
       or has_column_privilege('service_role', 'public.client_acceptance_links', 'email', 'UPDATE')
       or has_column_privilege('service_role', 'public.client_acceptance_links', 'expira_em', 'UPDATE')
       or has_table_privilege('service_role', 'public.client_acceptance_links', 'DELETE')
    then
      raise exception 'a service role ainda troca a chave, o e-mail ou o prazo do link, ou o apaga';
    end if;
    if not has_column_privilege('service_role', 'public.client_acceptance_links', 'encerrado_em', 'UPDATE') then
      raise exception 'a service role nao encerra o link -- o reenvio deixaria dois links valendo';
    end if;
    if has_table_privilege('service_role', 'public.client_acceptances', 'UPDATE')
       or has_table_privilege('service_role', 'public.client_acceptances', 'DELETE')
    then
      raise exception 'a service role altera ou apaga o aceite -- a prova deixaria de ser prova';
    end if;
  end if;

  raise notice 'aceite por link: tabela, 4 CHECKs, 2 indices, RLS, as origens novas e os privilegios conferidos';
end $$;

-- O que aparece no fim do SQL Editor: a tabela nova e as origens que cada
-- CHECK aceita agora.
select 'client_acceptance_links' as objeto,
       (select relrowsecurity from pg_class where oid = 'public.client_acceptance_links'::regclass)::text as rls_ligada,
       (select count(*) from information_schema.columns
         where table_schema = 'public' and table_name = 'client_acceptance_links')::text as detalhe
union all
select conname, null, pg_get_constraintdef(oid)
  from pg_constraint
 where (conrelid = 'public.client_acceptances'::regclass and conname in ('client_acceptances_origem_ck', 'client_acceptances_quem_ck'))
    or (conrelid = 'public.client_authorized_methods'::regclass and conname = 'client_authorized_methods_origem_ck');
