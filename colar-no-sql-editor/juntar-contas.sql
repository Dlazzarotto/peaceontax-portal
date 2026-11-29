-- COLE ESTE ARQUIVO INTEIRO NO SQL EDITOR DO SUPABASE E APERTE RUN.
--
-- GERADO por scripts/juntar-para-colar.mjs -- nao edite a mao.
-- Junta, NA ORDEM, as migracoes abaixo e anota as 2 no livro
-- (public.schema_migrations) com o MESMO sha256 que scripts/migrar.mjs
-- calcula: depois disso `--pendentes` diz APLICADO e ninguem roda de novo.
--
-- Cada parte e idempotente: rodar duas vezes nao faz mal.
--
-- Origem: sql/juntar-contas-v1.sql, sql/juntar-contas-funcao-v1.sql

create table if not exists public.schema_migrations (
  arquivo     text primary key,
  sha256      text not null,
  aplicado_em timestamptz not null default now(),
  aplicado_por text
);
-- A RLS vai LIGADA pelo proprio arquivo, de proposito: o SQL Editor tem um
-- detector de "tabela criada sem RLS" que, quando acha uma, REESCREVE o
-- script e corta blocos no meio (o erro que sai e `unterminated
-- dollar-quoted string`, numa linha sem defeito). Sem o que acrescentar,
-- ele nao mexe. Quem trabalha nesta tabela e o servidor, com a service role.
alter table public.schema_migrations enable row level security;
revoke all on public.schema_migrations from anon, authenticated;


-- ===================================================================
-- sql/juntar-contas-v1.sql
-- ===================================================================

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


-- ===================================================================
-- sql/juntar-contas-funcao-v1.sql
-- ===================================================================

-- sql/juntar-contas-funcao-v1.sql
-- Juntar duas contas bancarias do mesmo cliente: UMA transacao.
--
-- RODA DEPOIS de sql/juntar-contas-v1.sql (a trilha), de
-- sql/conciliacao-bancaria-v1.sql (as colunas da conciliacao) e de
-- sql/caixa-saldo-da-conta-v1.sql (balance_as_of, que diz se a conta recebe
-- do Plaid). Em arquivo PROPRIO porque o detector de RLS do SQL Editor do
-- Supabase reescreve arquivo que cria tabela E define funcao no mesmo lugar.
--
-- O QUE ACONTECIA
-- "Mover todos os lancamentos para outra conta" (Banking -> Editar conta)
-- trocava so bank_transactions.account_id. A conta de origem ficava ATIVA,
-- vazia, e com o que mais era dela: a conciliacao concluida continuava
-- apontando para ela e virava o saldo dela no Balanco -- a conta "movida"
-- seguia no demonstrativo, com o saldo do extrato conciliado, e o mesmo
-- dinheiro entrava duas vezes no caixa (os lancamentos ja somavam no
-- destino). Os lancamentos que foram continuavam presos (reconciliation_id) a
-- uma conciliacao de OUTRA conta. A conta vazia seguia nas listas e no
-- seletor da importacao. E a trilha era gravada DEPOIS, com o erro descartado.
--
-- AGORA juntar_contas_bancarias(origem, destino, ator, nivel, motivo):
-- trava as duas contas (na ordem do id: duas juncoes cruzadas esperam uma
-- pela outra em vez de se travarem), recusa o que nao pode ser juntado, leva
-- os lancamentos E as conciliacoes, desativa a origem (fica no historico, sai
-- das listas) e grava a trilha -- tudo ou nada. As recusas:
--   pedido_incompleto, mesma_conta, conta_inexistente, outro_cliente,
--   destino_inativo
--   origem_no_plaid    a origem recebe os lancamentos do banco pelo Plaid. A
--                      sincronizacao (lib/plaid-sync.ts) acha a conta pelo
--                      NOME e grava o saldo do banco a cada rodada: esvaziada
--                      e desativada, ela se encheria de novo na proxima.
--   duas_em_andamento  as duas tem conciliacao em andamento (a conta tem uma)
--   mesma_data         as duas tem conciliacao do extrato da mesma data: o
--                      Balanco teria dois saldos para o mesmo dia
-- E devolve quantos lancamentos e conciliacoes foram, e quantos lancamentos
-- da origem tem o MESMO valor no MESMO dia que um do destino
-- (possiveis_duplicatas). Juntar conta em dobro e justamente quando o mesmo
-- extrato pode ter entrado nas duas -- o PDF e o Plaid escrevem a descricao de
-- jeitos diferentes, e a trava de duplicidade do livro nao pega. So avisa:
-- duas compras iguais no mesmo dia existem.
--
-- Idempotente (create or replace).

create or replace function public.juntar_contas_bancarias(
  p_origem  uuid,
  p_destino uuid,
  p_ator    uuid,
  p_nivel   text,
  p_motivo  text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_motivo         text := nullif(btrim(coalesce(p_motivo, '')), '');
  v_cliente        uuid;
  v_nome           text;
  v_tipo           text;
  v_ativa          boolean;
  v_saldo_em       timestamptz;
  v_cliente_dest   uuid;
  v_nome_dest      text;
  v_ativa_dest     boolean;
  v_datas          text;
  v_duplicatas     integer := 0;
  v_lanc           integer := 0;
  v_conc           integer := 0;
begin
  if p_origem is null or p_destino is null or v_motivo is null then
    return jsonb_build_object('ok', false, 'erro', 'pedido_incompleto');
  end if;
  if p_origem = p_destino then
    return jsonb_build_object('ok', false, 'erro', 'mesma_conta');
  end if;

  -- As duas, travadas na ordem do id: A->B e B->A ao mesmo tempo esperam uma
  -- pela outra; a segunda encontra a origem da primeira ja desativada.
  perform 1 from bank_accounts where id in (p_origem, p_destino) order by id for update;

  -- Sem `select ... into`: o detector de RLS do SQL Editor le a variavel como
  -- tabela criada e reescreve o script (ver CLAUDE.md). Subconsulta resolve.
  if not exists (select 1 from bank_accounts where id = p_origem)
     or not exists (select 1 from bank_accounts where id = p_destino) then
    return jsonb_build_object('ok', false, 'erro', 'conta_inexistente');
  end if;
  v_cliente      := (select client_id     from bank_accounts where id = p_origem);
  v_nome         := (select name          from bank_accounts where id = p_origem);
  v_tipo         := (select type          from bank_accounts where id = p_origem);
  v_ativa        := (select active        from bank_accounts where id = p_origem);
  v_saldo_em     := (select balance_as_of from bank_accounts where id = p_origem);
  v_cliente_dest := (select client_id     from bank_accounts where id = p_destino);
  v_nome_dest    := (select name          from bank_accounts where id = p_destino);
  v_ativa_dest   := (select active        from bank_accounts where id = p_destino);
  if v_cliente is distinct from v_cliente_dest then
    return jsonb_build_object('ok', false, 'erro', 'outro_cliente');
  end if;
  if v_ativa_dest is false then
    return jsonb_build_object('ok', false, 'erro', 'destino_inativo', 'destino', v_nome_dest);
  end if;

  -- A origem recebe do Plaid: tem o saldo que so a sincronizacao grava e uma
  -- conexao da mesma instituicao que nao foi desconectada (o nome que a
  -- sincronizacao da a conta comeca pelo da instituicao).
  if v_saldo_em is not null and exists (
       select 1 from plaid_items i
        where i.client_id = v_cliente
          and i.status is distinct from 'disconnected'
          and left(v_nome, length(coalesce(i.institution_name, 'Bank')) + 1)
              = coalesce(i.institution_name, 'Bank') || ' ') then
    return jsonb_build_object('ok', false, 'erro', 'origem_no_plaid', 'origem', v_nome);
  end if;

  -- Conciliacao: a conta tem UMA em andamento, e duas do extrato da mesma
  -- data dariam dois saldos para o mesmo dia. statement_date pode ser
  -- timestamptz na tabela que nasceu no painel: compara-se o DIA.
  if exists (select 1 from bank_reconciliations where account_id = p_origem and status = 'in_progress')
     and exists (select 1 from bank_reconciliations where account_id = p_destino and status = 'in_progress') then
    return jsonb_build_object('ok', false, 'erro', 'duas_em_andamento');
  end if;
  v_datas := (select string_agg(to_char(x.dia, 'MM/DD/YYYY'), ', ' order by x.dia)
                from (select distinct o.statement_date::date as dia
                        from bank_reconciliations o
                        join bank_reconciliations d
                          on d.account_id = p_destino and d.statement_date::date = o.statement_date::date
                       where o.account_id = p_origem) x);
  if v_datas is not null then
    return jsonb_build_object('ok', false, 'erro', 'mesma_data', 'datas', v_datas);
  end if;

  v_duplicatas := (select count(*)
                     from bank_transactions o
                    where o.account_id = p_origem and o.status is distinct from 'excluded'
                      and exists (select 1 from bank_transactions d
                                   where d.client_id = v_cliente and d.account_id = p_destino
                                     and d.status is distinct from 'excluded'
                                     and d.tx_date = o.tx_date and d.amount = o.amount));

  -- A conciliacao vai com os lancamentos que ela conciliou: sem isso ela
  -- continuaria dando saldo a conta de origem no Balanco.
  update bank_reconciliations set account_id = p_destino, updated_at = now() where account_id = p_origem;
  get diagnostics v_conc = row_count;
  update bank_transactions set account_id = p_destino, updated_at = now() where account_id = p_origem;
  get diagnostics v_lanc = row_count;
  -- Desativar, nunca apagar: a conta fica no historico (e a trilha aponta
  -- para ela); sai das listas e do seletor da importacao.
  update bank_accounts set active = false where id = p_origem;

  -- A trilha, na mesma transacao: se qualquer passo acima falhar, nem a
  -- juncao nem ela ficam. Vai no fim porque leva o que foi alcancado.
  insert into bank_account_audit (account_id, client_id, action, performed_by, staff_level, reason,
                                  previous_state, new_state, details)
  values (p_origem, v_cliente, 'transactions_moved', p_ator, p_nivel, v_motivo,
          jsonb_build_object('name', v_nome, 'type', v_tipo, 'active', v_ativa),
          jsonb_build_object('moved_to', v_nome_dest, 'active', false),
          jsonb_build_object('account_id_destino', p_destino, 'lancamentos', v_lanc,
                             'conciliacoes', v_conc, 'possiveis_duplicatas', v_duplicatas));

  return jsonb_build_object('ok', true, 'origem', v_nome, 'destino', v_nome_dest,
                            'lancamentos', v_lanc, 'conciliacoes', v_conc,
                            'possiveis_duplicatas', v_duplicatas,
                            'ja_estava_inativa', v_ativa is false);
end $$;

-- Fechada para o navegador, aberta so para quem trabalha nela (a rota, com a
-- service role key). Explicito: sem depender do privilegio padrao do schema,
-- que muda de projeto para projeto.
revoke all on function public.juntar_contas_bancarias(uuid, uuid, uuid, text, text) from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant execute on function public.juntar_contas_bancarias(uuid, uuid, uuid, text, text) to service_role';
  end if;
end $$;

comment on function public.juntar_contas_bancarias(uuid, uuid, uuid, text, text) is
  'Junta duas contas bancarias do mesmo cliente: lancamentos e conciliacoes vao para o destino, a origem e desativada e a trilha e gravada, numa transacao so.';

-- == Conferencia ============================================================
do $$
declare
  f text := 'public.juntar_contas_bancarias(uuid, uuid, uuid, text, text)';
begin
  if to_regclass('public.bank_account_audit') is null then
    raise exception 'falta a trilha: rode antes sql/juntar-contas-v1.sql';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'bank_accounts'
                    and column_name = 'balance_as_of') then
    raise exception 'falta bank_accounts.balance_as_of: rode antes sql/caixa-saldo-da-conta-v1.sql';
  end if;
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'bank_reconciliations'
                    and column_name = 'updated_at') then
    raise exception 'falta bank_reconciliations.updated_at: rode antes sql/conciliacao-bancaria-v1.sql';
  end if;
  if to_regclass('public.plaid_items') is null then
    raise exception 'falta a tabela plaid_items (a conexao do Plaid)';
  end if;
  if to_regprocedure(f) is null then
    raise exception '% nao foi criada', f;
  end if;
  if (exists (select 1 from pg_roles where rolname = 'anon') and has_function_privilege('anon', f, 'EXECUTE'))
     or (exists (select 1 from pg_roles where rolname = 'authenticated') and has_function_privilege('authenticated', f, 'EXECUTE')) then
    raise exception '% ainda pode ser chamada pelo navegador', f;
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role')
     and not has_function_privilege('service_role', f, 'EXECUTE') then
    raise exception '% fechada tambem para o servidor (service_role)', f;
  end if;
  raise notice 'juntar-contas-funcao-v1: funcao criada e fechada para anon/authenticated';
end $$;


-- ===================================================================
-- Anotar no livro de migracoes
-- ===================================================================

insert into public.schema_migrations (arquivo, sha256, aplicado_por)
values
  ('sql/juntar-contas-v1.sql', 'fb07a1bce848a1713dc643b573f0773d3126df90a56bff979630c882f64e35dc', 'sql-editor'),
  ('sql/juntar-contas-funcao-v1.sql', '9f6b3c43036ae7254f4612e0db5612fa5910aee9aa584882db8ced52096ecf31', 'sql-editor')
on conflict (arquivo) do update
  set sha256 = excluded.sha256, aplicado_em = now(), aplicado_por = excluded.aplicado_por;

select arquivo, left(sha256, 12) as sha, aplicado_em
  from public.schema_migrations
 where arquivo in ('sql/juntar-contas-v1.sql', 'sql/juntar-contas-funcao-v1.sql')
 order by arquivo;
