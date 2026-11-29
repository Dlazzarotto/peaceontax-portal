-- sql/juntar-contas-v1.sql
-- A TRILHA DAS CONTAS BANCARIAS, trazida para o repositorio. A tabela
-- bank_account_audit nasceu no PAINEL: a rota de contas
-- (app/api/bookkeeping/accounts) grava nela renomear, trocar o tipo e mover
-- lancamentos, mas descartava o erro da gravacao -- nao ha como saber, pelo
-- repositorio, se ela tem as colunas que a rota manda.
--
-- A juncao de contas (sql/juntar-contas-funcao-v1.sql, que RODA DEPOIS deste
-- arquivo) grava a trilha na MESMA transacao da mudanca, e a rota passou a
-- gravar a trilha da edicao ANTES de editar: se a tabela nao aceitar a linha,
-- nada muda. Por isso as colunas ficam garantidas aqui.
--
-- O QUE FAZ
--   1) cria bank_account_audit, se ela nao existir;
--   2) acrescenta as colunas que a rota e a funcao gravam, se faltarem;
--   3) fecha a tabela para o navegador (RLS sem policy, revoke);
--   4) confere: as colunas existem, a RLS esta ligada e nenhuma coluna
--      obrigatoria sem valor padrao fica fora do que se grava.
--
-- Idempotente. Cria tabela: liga a RLS aqui mesmo, nao atribui variavel por
-- consulta e nao define funcao -- as tres coisas que fazem o SQL Editor do
-- Supabase reescrever o arquivo.

create table if not exists public.bank_account_audit (
  id             uuid primary key default gen_random_uuid(),
  account_id     uuid,                          -- bank_accounts.id
  client_id      uuid,                          -- clients.id
  action         text not null,                 -- account_edited | transactions_moved
  performed_by   uuid,                          -- auth.users.id de quem fez
  staff_level    text,                          -- owner | manager, no momento
  reason         text,                          -- o motivo digitado
  previous_state jsonb,                         -- a conta como estava
  new_state      jsonb,                         -- como ficou
  details        jsonb,                         -- o que a mudanca alcancou
  created_at     timestamptz not null default now()
);

alter table public.bank_account_audit add column if not exists account_id     uuid;
alter table public.bank_account_audit add column if not exists client_id      uuid;
alter table public.bank_account_audit add column if not exists action         text;
alter table public.bank_account_audit add column if not exists performed_by   uuid;
alter table public.bank_account_audit add column if not exists staff_level    text;
alter table public.bank_account_audit add column if not exists reason         text;
alter table public.bank_account_audit add column if not exists previous_state jsonb;
alter table public.bank_account_audit add column if not exists new_state      jsonb;
alter table public.bank_account_audit add column if not exists details        jsonb;
alter table public.bank_account_audit add column if not exists created_at     timestamptz default now();

alter table public.bank_account_audit enable row level security;
revoke all on public.bank_account_audit from anon, authenticated;

create index if not exists bank_account_audit_por_conta
  on public.bank_account_audit (account_id, created_at desc);

comment on table public.bank_account_audit is
  'Trilha das contas bancarias: editar nome e tipo (gravada ANTES da edicao) e juntar duas contas (juntar_contas_bancarias, na mesma transacao da juncao).';

-- == Conferencia ============================================================
do $$
begin
  if to_regclass('public.bank_account_audit') is null then
    raise exception 'bank_account_audit nao foi criada';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.bank_account_audit'::regclass) then
    raise exception 'bank_account_audit sem RLS -- responderia ao navegador';
  end if;
  if exists (select 1 from information_schema.role_table_grants
              where table_schema = 'public' and table_name = 'bank_account_audit'
                and grantee in ('anon', 'authenticated')) then
    raise exception 'bank_account_audit ainda tem privilegio para anon/authenticated';
  end if;
  if (select count(*) from information_schema.columns
       where table_schema = 'public' and table_name = 'bank_account_audit'
         and column_name in ('account_id', 'client_id', 'action', 'performed_by', 'staff_level',
                             'reason', 'previous_state', 'new_state', 'details', 'created_at')) <> 10 then
    raise exception 'bank_account_audit sem alguma das dez colunas que a rota e a funcao gravam';
  end if;
  -- Coluna obrigatoria, sem valor padrao e fora do que se grava: toda linha
  -- da trilha seria recusada -- e, com a trilha na mesma transacao, a juncao
  -- inteira tambem.
  if exists (select 1 from information_schema.columns
              where table_schema = 'public' and table_name = 'bank_account_audit'
                and is_nullable = 'NO' and column_default is null and is_identity = 'NO'
                and column_name not in ('account_id', 'client_id', 'action', 'performed_by', 'staff_level',
                                        'reason', 'previous_state', 'new_state', 'details', 'created_at')) then
    raise exception 'bank_account_audit tem coluna obrigatoria que ninguem grava: %',
      (select string_agg(column_name, ', ') from information_schema.columns
        where table_schema = 'public' and table_name = 'bank_account_audit'
          and is_nullable = 'NO' and column_default is null and is_identity = 'NO'
          and column_name not in ('account_id', 'client_id', 'action', 'performed_by', 'staff_level',
                                  'reason', 'previous_state', 'new_state', 'details', 'created_at'));
  end if;
  raise notice 'juntar-contas-v1: conferencia ok';
end $$;
