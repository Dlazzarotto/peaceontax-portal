-- sql/w9-prestador-v3.sql
-- O DONO da empresa imprime o W-9 guardado COMPLETO, com o numero inteiro, e
-- cada impressao fica na trilha. Roda DEPOIS de sql/w9-prestador-v2.sql
-- (scripts/ordem-das-migracoes.mjs, DEPENDE_DE).
--
-- POR QUE
-- Decisao do socio (12/2026): "o dono devera ter a impressao sem supressao de
-- informacao". O W-9 e do PAGADOR: e ele quem o guarda (o IRS pede que fique
-- com ele) e quem precisa do numero para o 1099. Ate aqui a copia guardada
-- saia mascarada tambem para ele, que digitou o numero.
--
-- O QUE MUDA
-- A trilha de quem viu o numero inteiro (payee_w9_views) so aceitava a
-- equipe: staff_id e motivo obrigatorios. Passa a aceitar tambem o cliente
-- empresa, pelo portal, que confirma a PROPRIA senha e nao da motivo (o W-9
-- e dele):
--   * origem ('equipe' | 'cliente'); as linhas que ja existem ficam 'equipe';
--   * user_id (o login do cliente), ip e navegador -- como o W-9 salvo pelo
--     portal ja guarda;
--   * staff_id e motivo deixam de ser obrigatorios na COLUNA e passam a ser
--     no CHECK, so para a equipe.
-- Uma origem, um autor (como payee_w9_quem_ck): a equipe com staff_id e o
-- motivo; o cliente com user_id, e so IMPRIME (a tela dele nao revela).
-- A linha da equipe nao muda: o codigo continua gravando sem as colunas
-- novas, e o padrao diz 'equipe'.
--
-- A trilha continua so insercao (a service role nao altera nem apaga) e
-- fechada para o navegador.
--
-- Idempotente: rodar de novo nao muda nada (o CHECK so se refaz se ainda for
-- o da v1). Sem funcao e sem atribuicao de variavel por consulta.

-- == 1. Quem imprimiu pelo portal ===========================================
alter table public.payee_w9_views add column if not exists origem text not null default 'equipe';
alter table public.payee_w9_views add column if not exists user_id uuid;
alter table public.payee_w9_views add column if not exists ip text;
alter table public.payee_w9_views add column if not exists navegador text;

-- As colunas tem de ser as esperadas: `add column if not exists` pula calado
-- se ja houver uma de mesmo nome com outro tipo.
do $$
declare
  torta record;
begin
  for torta in
    select string_agg(format('%s (esperado %s)', esperada.coluna, esperada.tipo), ', ' order by esperada.ordem) as colunas
      from unnest(array['origem', 'user_id', 'ip', 'navegador'], array['text', 'uuid', 'text', 'text'])
             with ordinality as esperada(coluna, tipo, ordem)
     where not exists (select 1 from information_schema.columns c
                        where c.table_schema = 'public' and c.table_name = 'payee_w9_views'
                          and c.column_name = esperada.coluna and c.data_type = esperada.tipo)
    having count(*) > 0
  loop
    raise exception 'public.payee_w9_views ja tinha coluna de mesmo nome com outro tipo: %. Nada foi aplicado.', torta.colunas;
  end loop;
end $$;

-- == 2. O autor passa ao CHECK ==============================================
alter table public.payee_w9_views alter column staff_id drop not null;
alter table public.payee_w9_views alter column motivo drop not null;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'payee_w9_views_acao_ck'
                   and conrelid = 'public.payee_w9_views'::regclass
                   and pg_get_constraintdef(oid) like '%cliente%') then
    alter table public.payee_w9_views drop constraint if exists payee_w9_views_acao_ck;
    alter table public.payee_w9_views add constraint payee_w9_views_acao_ck
      check ((origem = 'equipe' and staff_id is not null and user_id is null
              and acao in ('revelar', 'imprimir') and length(btrim(coalesce(motivo, ''))) >= 3)
          or (origem = 'cliente' and user_id is not null and staff_id is null
              and acao = 'imprimir'));
  end if;
end $$;

comment on column public.payee_w9_views.origem is
  'Quem viu o numero inteiro: a equipe (staff_id e motivo) ou o cliente empresa pelo portal (user_id, so impressao) (sql/w9-prestador-v3.sql).';
comment on column public.payee_w9_views.user_id is
  'O login do cliente empresa que imprimiu o W-9 completo pelo portal. Nulo para a equipe (sql/w9-prestador-v3.sql).';
comment on table public.payee_w9_views is
  'Quem viu ou imprimiu o numero inteiro de um W-9: a equipe, com o motivo, ou o dono da empresa pelo portal, com a propria senha. So insercao (sql/w9-prestador-v1.sql e -v3.sql).';

-- == Conferencia ============================================================
-- Sem atribuicao de variavel por consulta: subconsulta dentro do if.
do $$
begin
  if (select count(*) from information_schema.columns
       where table_schema = 'public' and table_name = 'payee_w9_views'
         and column_name in ('origem', 'user_id', 'ip', 'navegador')) <> 4
  then
    raise exception 'faltam colunas novas em payee_w9_views';
  end if;
  if (select is_nullable from information_schema.columns
       where table_schema = 'public' and table_name = 'payee_w9_views' and column_name = 'origem') <> 'NO'
     or (select is_nullable from information_schema.columns
          where table_schema = 'public' and table_name = 'payee_w9_views' and column_name = 'staff_id') <> 'YES'
     or (select is_nullable from information_schema.columns
          where table_schema = 'public' and table_name = 'payee_w9_views' and column_name = 'motivo') <> 'YES'
  then
    raise exception 'payee_w9_views: origem tem de ser obrigatoria, e staff_id e motivo opcionais na coluna';
  end if;
  if exists (select 1 from public.payee_w9_views where origem <> 'equipe' and user_id is null) then
    raise exception 'ha linha da trilha sem autor';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.payee_w9_views'::regclass) then
    raise exception 'payee_w9_views sem RLS -- responderia ao navegador';
  end if;

  -- O CHECK se confere DE VERDADE: o predicado real copiado para uma tabela
  -- temporaria, com as colunas que ele le, e testado la.
  execute format('create temp table _conferir_w9_v3 (origem text, staff_id uuid, user_id uuid, acao text, motivo text, constraint c1 %s)',
    (select pg_get_constraintdef(oid) from pg_constraint
      where conname = 'payee_w9_views_acao_ck' and conrelid = 'public.payee_w9_views'::regclass));
  -- O que tem de passar: a equipe, na tela e no impresso, com o motivo (as
  -- linhas de antes); o cliente imprimindo, sem motivo.
  insert into _conferir_w9_v3 (origem, staff_id, acao, motivo) values ('equipe', gen_random_uuid(), 'revelar', 'preparar o 1099');
  insert into _conferir_w9_v3 (origem, staff_id, acao, motivo) values ('equipe', gen_random_uuid(), 'imprimir', 'preparar o 1099');
  insert into _conferir_w9_v3 (origem, user_id, acao) values ('cliente', gen_random_uuid(), 'imprimir');
  begin
    insert into _conferir_w9_v3 (origem, user_id, acao) values ('cliente', gen_random_uuid(), 'revelar');
    raise exception 'o CHECK aceitou o cliente revelando o numero na tela';
  exception when check_violation then null;
  end;
  begin
    insert into _conferir_w9_v3 (origem, acao) values ('cliente', 'imprimir');
    raise exception 'o CHECK aceitou uma impressao do portal sem quem imprimiu';
  exception when check_violation then null;
  end;
  begin
    insert into _conferir_w9_v3 (origem, user_id, staff_id, acao) values ('cliente', gen_random_uuid(), gen_random_uuid(), 'imprimir');
    raise exception 'o CHECK aceitou uma impressao com dois autores';
  exception when check_violation then null;
  end;
  begin
    insert into _conferir_w9_v3 (origem, staff_id, acao) values ('equipe', gen_random_uuid(), 'revelar');
    raise exception 'o CHECK aceitou a equipe vendo o numero sem motivo';
  exception when check_violation then null;
  end;
  begin
    insert into _conferir_w9_v3 (origem, staff_id, acao, motivo) values ('equipe', gen_random_uuid(), 'imprimir', 'ab');
    raise exception 'o CHECK aceitou um motivo de duas letras';
  exception when check_violation then null;
  end;
  begin
    insert into _conferir_w9_v3 (origem, acao, motivo) values ('equipe', 'imprimir', 'preparar o 1099');
    raise exception 'o CHECK aceitou a equipe sem quem viu';
  exception when check_violation then null;
  end;
  begin
    insert into _conferir_w9_v3 (origem, staff_id, user_id, acao, motivo) values ('equipe', gen_random_uuid(), gen_random_uuid(), 'imprimir', 'preparar o 1099');
    raise exception 'o CHECK aceitou a equipe com o login de um cliente';
  exception when check_violation then null;
  end;
  begin
    insert into _conferir_w9_v3 (origem, staff_id, acao, motivo) values ('equipe', gen_random_uuid(), 'baixar', 'preparar o 1099');
    raise exception 'o CHECK aceitou uma acao fora da lista';
  exception when check_violation then null;
  end;
  begin
    insert into _conferir_w9_v3 (origem, user_id, acao) values ('outra', gen_random_uuid(), 'imprimir');
    raise exception 'o CHECK aceitou uma origem fora da lista';
  exception when check_violation then null;
  end;
  drop table _conferir_w9_v3;

  if exists (select 1 from pg_roles where rolname = 'service_role') then
    if not has_column_privilege('service_role', 'public.payee_w9_views', 'user_id', 'INSERT')
       or not has_column_privilege('service_role', 'public.payee_w9_views', 'origem', 'INSERT')
       or not has_column_privilege('service_role', 'public.payee_w9_views', 'ip', 'INSERT')
       or not has_column_privilege('service_role', 'public.payee_w9_views', 'navegador', 'INSERT')
    then
      raise exception 'a service role nao grava a impressao do dono -- o numero nao sairia para ele';
    end if;
    if has_table_privilege('service_role', 'public.payee_w9_views', 'UPDATE')
       or has_table_privilege('service_role', 'public.payee_w9_views', 'DELETE')
       or has_column_privilege('service_role', 'public.payee_w9_views', 'user_id', 'UPDATE')
    then
      raise exception 'a service role altera ou apaga a trilha do W-9';
    end if;
  end if;
  if has_column_privilege('anon', 'public.payee_w9_views', 'user_id', 'SELECT')
     or has_column_privilege('authenticated', 'public.payee_w9_views', 'user_id', 'SELECT')
  then
    raise exception 'o navegador le a trilha do W-9';
  end if;
end $$;

-- O que ficou: quem viu ou imprimiu o numero inteiro, por origem e acao.
select origem, acao, count(*) as vezes
  from public.payee_w9_views
 group by origem, acao
 order by origem, acao;
