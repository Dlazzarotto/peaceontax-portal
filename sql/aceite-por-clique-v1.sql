-- sql/aceite-por-clique-v1.sql
-- O aceite por clique do contrato e o cartao salvo para servicos avulsos.
--
-- POR QUE
-- Decisao do socio (12/2026): o contrato recorrente deixa de passar pelo
-- DocuSign. O cliente le o contrato no portal (ou no balcao, com a equipe),
-- marca que aceita e vai direto ao Stripe. E o cartao que ele autorizar fica
-- guardado para a equipe cobrar, ao clicar em Receber, os servicos que ele
-- pedir depois. O DocuSign fica so para o Form 8879 (o IRS exige a
-- verificacao de identidade).
--
-- O aceite por clique vale como assinatura (E-SIGN Act, 15 U.S.C. 7001;
-- Massachusetts UETA, M.G.L. c. 110G) desde que se prove O QUE foi aceito,
-- QUEM aceitou e QUANDO. Esta tabela e essa prova, e por isso:
--   * guarda o TEXTO EXATO que a pessoa viu e o sha256 dele;
--   * guarda quem (o login do portal, ou a pessoa da equipe que estava no
--     balcao e o nome que o cliente digitou), quando, o IP e o navegador;
--   * NAO SE ALTERA E NAO SE APAGA: a service role perde update e delete.
--     Revogar a autorizacao e uma linha NOVA ('revogacao_avulsa'), como o
--     historico do consentimento de SMS, que nunca e sobrescrito.
--
-- O cartao (client_payment_methods) e a REFERENCIA do Stripe -- o numero
-- nunca passa por aqui (PCI): o id da forma de pagamento, a bandeira, o
-- final e a validade. Cada linha aponta o aceite que a autorizou. Do cartao
-- so se altera a REMOCAO (quem, quando, por que); o resto e imutavel.
--
-- A RLS vem ligada no proprio arquivo e nenhuma consulta atribui variavel:
-- o SQL Editor do Supabase reescreve o script quando acha uma das duas
-- coisas (ver sql/codigo-de-autorizacao-v1.sql). Nao ha funcao aqui.
--
-- Roda ANTES de o codigo subir? Nao precisa: sem as tabelas, o sistema diz
-- que falta esta migracao e o aceite por clique fica indisponivel; o resto
-- segue como estava.
--
-- Idempotente.

-- == 1. O aceite (a prova) ==================================================
create table if not exists public.client_acceptances (
  id             uuid primary key default gen_random_uuid(),
  criado_em      timestamptz not null default now(),
  client_id      uuid not null references public.clients(id),
  plan_id        uuid references public.payment_plans(id),
  documento      text not null,          -- contrato | cobranca_avulsa | revogacao_avulsa
  versao         text not null,          -- a versao do texto (lib/texto-de-aceite.ts)
  texto          text not null,          -- o texto exato que a pessoa viu
  texto_sha256   text not null,
  origem         text not null,          -- portal | balcao
  user_id        uuid,                   -- o login do cliente (portal)
  staff_id       uuid,                   -- quem da equipe estava no balcao
  nome_digitado  text,                   -- o nome que o cliente digitou no balcao
  ip             text,
  navegador      text,
  termos         jsonb not null default '{}'::jsonb   -- valor, intervalo, forma, linhas
);

create index if not exists client_acceptances_cliente_idx
  on public.client_acceptances (client_id, criado_em desc);
create index if not exists client_acceptances_plano_idx
  on public.client_acceptances (plan_id, criado_em desc) where plan_id is not null;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'client_acceptances_documento_ck') then
    alter table public.client_acceptances add constraint client_acceptances_documento_ck
      check (documento in ('contrato', 'cobranca_avulsa', 'revogacao_avulsa'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'client_acceptances_origem_ck') then
    alter table public.client_acceptances add constraint client_acceptances_origem_ck
      check (origem in ('portal', 'balcao'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'client_acceptances_sha_ck') then
    alter table public.client_acceptances add constraint client_acceptances_sha_ck
      check (texto_sha256 ~ '^[0-9a-f]{64}$');
  end if;
  -- Quem aceitou tem de estar provado: o login no portal, ou a pessoa da
  -- equipe E o nome que o cliente digitou no balcao.
  if not exists (select 1 from pg_constraint where conname = 'client_acceptances_quem_ck') then
    alter table public.client_acceptances add constraint client_acceptances_quem_ck
      check ((origem = 'portal' and user_id is not null)
          or (origem = 'balcao' and staff_id is not null
              and length(btrim(coalesce(nome_digitado, ''))) >= 3));
  end if;
  -- Aceite de contrato sem contrato nao prova nada
  if not exists (select 1 from pg_constraint where conname = 'client_acceptances_plano_ck') then
    alter table public.client_acceptances add constraint client_acceptances_plano_ck
      check (documento <> 'contrato' or plan_id is not null);
  end if;
end $$;

-- == 2. O cartao autorizado (a referencia do Stripe) ========================
create table if not exists public.client_payment_methods (
  id                     uuid primary key default gen_random_uuid(),
  criado_em              timestamptz not null default now(),
  client_id              uuid not null references public.clients(id),
  aceite_id              uuid not null references public.client_acceptances(id),
  stripe_customer        text not null,
  stripe_payment_method  text not null,
  tipo                   text not null,          -- card | us_bank_account
  marca                  text,                   -- visa, mastercard... ou o banco
  final                  text,                   -- os 4 ultimos
  validade_mes           int,
  validade_ano           int,
  origem                 text not null,          -- portal | balcao | contrato
  removido_em            timestamptz,
  removido_por           uuid,
  motivo_remocao         text
);

-- Uma forma de pagamento do Stripe vira UMA linha: o webhook entregue duas
-- vezes recebe 23505 e sabe que ja gravou.
create unique index if not exists client_payment_methods_pm_uk
  on public.client_payment_methods (stripe_payment_method);
create index if not exists client_payment_methods_cliente_idx
  on public.client_payment_methods (client_id, criado_em desc);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'client_payment_methods_tipo_ck') then
    alter table public.client_payment_methods add constraint client_payment_methods_tipo_ck
      check (tipo in ('card', 'us_bank_account'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'client_payment_methods_origem_ck') then
    alter table public.client_payment_methods add constraint client_payment_methods_origem_ck
      check (origem in ('portal', 'balcao', 'contrato'));
  end if;
  -- Remover pede o motivo: sem ele, "por que este cartao parou de ser
  -- cobrado?" nao tem resposta.
  if not exists (select 1 from pg_constraint where conname = 'client_payment_methods_remocao_ck') then
    alter table public.client_payment_methods add constraint client_payment_methods_remocao_ck
      check (removido_em is null or length(btrim(coalesce(motivo_remocao, ''))) > 0);
  end if;
end $$;

-- == 3. Quem enxerga e quem altera ==========================================
-- RLS ligada e SEM policy: nenhum navegador le nem escreve aqui. Quem
-- trabalha nestas tabelas e o servidor, com a service role key.
alter table public.client_acceptances enable row level security;
alter table public.client_payment_methods enable row level security;
revoke all on public.client_acceptances from anon, authenticated;
revoke all on public.client_payment_methods from anon, authenticated;

-- A prova nao se altera nem se apaga -- nem pelo servidor. Do cartao, so a
-- remocao se altera (privilegio por COLUNA).
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'revoke update, delete, truncate on public.client_acceptances from service_role';
    execute 'revoke update, delete, truncate on public.client_payment_methods from service_role';
    execute 'grant update (removido_em, removido_por, motivo_remocao) on public.client_payment_methods to service_role';
  end if;
end $$;

comment on table public.client_acceptances is
  'Aceite por clique (contrato e autorizacao de cobranca avulsa): texto exato, sha256, quem, quando, IP. Nao se altera nem se apaga (sql/aceite-por-clique-v1.sql).';
comment on table public.client_payment_methods is
  'Forma de pagamento do Stripe que o cliente autorizou para cobranca avulsa. So a remocao se altera (sql/aceite-por-clique-v1.sql).';

-- == Conferencia ============================================================
-- Sem atribuicao de variavel por consulta: subconsulta dentro do if.
do $$
begin
  if (select count(*) from information_schema.tables
       where table_schema = 'public'
         and table_name in ('client_acceptances', 'client_payment_methods')) <> 2
  then
    raise exception 'faltam as tabelas do aceite por clique';
  end if;

  if (select count(*) from pg_constraint
       where conname in ('client_acceptances_documento_ck', 'client_acceptances_origem_ck',
                         'client_acceptances_sha_ck', 'client_acceptances_quem_ck',
                         'client_acceptances_plano_ck', 'client_payment_methods_tipo_ck',
                         'client_payment_methods_origem_ck', 'client_payment_methods_remocao_ck')) <> 8
  then
    raise exception 'faltam CHECKs do aceite por clique (esperado 8)';
  end if;

  if (select count(*) from pg_indexes
       where schemaname = 'public'
         and indexname in ('client_acceptances_cliente_idx', 'client_acceptances_plano_idx',
                           'client_payment_methods_pm_uk', 'client_payment_methods_cliente_idx')) <> 4
  then
    raise exception 'faltam indices do aceite por clique (esperado 4)';
  end if;

  if (select count(*) from pg_class
       where oid in ('public.client_acceptances'::regclass, 'public.client_payment_methods'::regclass)
         and relrowsecurity) <> 2
  then
    raise exception 'tabela do aceite sem RLS -- responderia ao navegador';
  end if;

  if exists (select 1 from pg_roles where rolname = 'service_role') then
    if has_table_privilege('service_role', 'public.client_acceptances', 'UPDATE')
       or has_table_privilege('service_role', 'public.client_acceptances', 'DELETE')
    then
      raise exception 'a service role ainda altera ou apaga o aceite -- a prova deixaria de ser prova';
    end if;
    if not has_table_privilege('service_role', 'public.client_acceptances', 'INSERT') then
      raise exception 'a service role nao grava o aceite -- o portal nao conseguiria registrar';
    end if;
    if has_column_privilege('service_role', 'public.client_payment_methods', 'stripe_payment_method', 'UPDATE')
       or has_table_privilege('service_role', 'public.client_payment_methods', 'DELETE')
    then
      raise exception 'a service role ainda troca ou apaga o cartao autorizado';
    end if;
    if not has_column_privilege('service_role', 'public.client_payment_methods', 'removido_em', 'UPDATE') then
      raise exception 'a service role nao consegue remover o cartao -- a revogacao nao funcionaria';
    end if;
  end if;

  raise notice 'aceite por clique: 2 tabelas, 8 CHECKs, 4 indices, RLS e privilegios conferidos';
end $$;
