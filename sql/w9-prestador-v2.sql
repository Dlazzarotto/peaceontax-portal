-- sql/w9-prestador-v2.sql
-- O W-9 do prestador passa a ser PREENCHIDO PELO PAGADOR, no modelo do IRS:
-- o dono da empresa, pelo portal, ou a equipe. Roda DEPOIS de
-- sql/w9-prestador-v1.sql (scripts/ordem-das-migracoes.mjs, DEPENDE_DE).
--
-- POR QUE
-- Decisao do socio (12/2026): "quero que somente abra um link para W-9, onde
-- o dono da empresa tera que colocar os dados do prestador de servico no
-- mesmo modelo do IRS; ele podera imprimir e, ao salvar, fica salvo no
-- sistema". O pedido por link ao prestador (a pagina publica /w9) saiu.
--
-- O QUE MUDA
-- 1. Origem nova, 'cliente': o W-9 salvo pelo cliente empresa no portal.
--    Quem salvou fica em `user_id` (o login dele), como `staff_id` diz quem
--    da equipe salvou. Uma origem, um autor: o CHECK recusa os dois juntos.
-- 2. A data do papel deixa de ser obrigatoria. Na v1 a equipe so digitava o
--    W-9 que JA VEIO em papel; agora o W-9 se preenche ANTES de o prestador
--    assinar (imprime-se para ele assinar). Data so com assinatura: quem diz
--    que o prestador assinou diz quando (`papel_assinado` verdadeiro exige
--    `data_do_papel`). As linhas da v1 continuam valendo como estao.
-- 3. Os links abertos se encerram, com o motivo (nada se apaga).
--
-- O NUMERO continua cifrado (AES-256-GCM, chave W9_CHAVE na Vercel) e a
-- service role continua sem alterar nada da linha alem da anulacao -- a
-- coluna nova inclusive (sem grant de update por coluna).
--
-- Idempotente: rodar de novo nao muda nada (cada CHECK so se refaz se ainda
-- for o da v1). Sem funcao e sem atribuicao de variavel por consulta.

-- == 1. Quem salvou pelo portal =============================================
alter table public.payee_w9 add column if not exists user_id uuid;

-- A coluna tem de ser a esperada: `add column if not exists` pula calado se
-- ja houver uma user_id de outro tipo.
do $$
begin
  if (select data_type from information_schema.columns
       where table_schema = 'public' and table_name = 'payee_w9' and column_name = 'user_id') <> 'uuid'
  then
    raise exception 'public.payee_w9.user_id ja existia com outro tipo (esperado uuid). Nada foi aplicado.';
  end if;
end $$;

-- == 2. Os CHECKs da origem e do autor ======================================
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'payee_w9_origem_ck'
                   and conrelid = 'public.payee_w9'::regclass
                   and pg_get_constraintdef(oid) like '%cliente%') then
    alter table public.payee_w9 drop constraint if exists payee_w9_origem_ck;
    alter table public.payee_w9 add constraint payee_w9_origem_ck
      check (origem in ('link', 'equipe', 'cliente'));
  end if;

  -- Pelo link antigo: o link, o nome digitado e o instante, sem data de papel
  -- e sem autor de dentro. Preenchido pelo pagador (equipe ou cliente): sem
  -- link e sem assinatura eletronica; assinado, com a data; e um autor so --
  -- a equipe com staff_id, o cliente com user_id.
  if not exists (select 1 from pg_constraint where conname = 'payee_w9_quem_ck'
                   and conrelid = 'public.payee_w9'::regclass
                   and pg_get_constraintdef(oid) like '%user_id%') then
    alter table public.payee_w9 drop constraint if exists payee_w9_quem_ck;
    alter table public.payee_w9 add constraint payee_w9_quem_ck
      check ((origem = 'link' and link_id is not null and assinado_em is not null
              and length(btrim(coalesce(assinatura, ''))) >= 2 and data_do_papel is null
              and user_id is null)
          or (origem in ('equipe', 'cliente') and link_id is null and assinatura is null and assinado_em is null
              and (papel_assinado is distinct from true or data_do_papel is not null)
              and ((origem = 'equipe' and staff_id is not null and user_id is null)
                or (origem = 'cliente' and user_id is not null and staff_id is null))));
  end if;
end $$;

-- == 3. Os links que ficaram abertos ========================================
update public.payee_w9_links
   set encerrado_em = now(),
       motivo_encerramento = 'o pedido do W-9 por link saiu do sistema (sql/w9-prestador-v2.sql)'
 where encerrado_em is null;

comment on column public.payee_w9.user_id is
  'Quem salvou o W-9 pelo portal (origem cliente): o login do cliente empresa. Nulo nas outras origens (sql/w9-prestador-v2.sql).';
comment on table public.payee_w9 is
  'Form W-9 do prestador, por cliente e chave do prestador do 1099, preenchido pelo pagador no modelo do IRS (equipe ou cliente) ou, antes de 12/2026, pelo link. O SSN/EIN fica cifrado (AES-256-GCM, chave W9_CHAVE na Vercel); so a anulacao se altera (sql/w9-prestador-v1.sql e -v2.sql).';

-- == Conferencia ============================================================
-- Sem atribuicao de variavel por consulta: subconsulta dentro do if.
do $$
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'payee_w9' and column_name = 'user_id') then
    raise exception 'falta a coluna payee_w9.user_id';
  end if;
  if (select count(*) from pg_constraint
       where conrelid = 'public.payee_w9'::regclass
         and conname in ('payee_w9_origem_ck', 'payee_w9_quem_ck')) <> 2
  then
    raise exception 'faltam os CHECKs da origem e do autor do W-9';
  end if;
  if exists (select 1 from public.payee_w9_links where encerrado_em is null) then
    raise exception 'ainda ha link do W-9 aberto';
  end if;
  if not (select relrowsecurity from pg_class where oid = 'public.payee_w9'::regclass) then
    raise exception 'payee_w9 sem RLS -- responderia ao navegador';
  end if;

  -- Os CHECKs se conferem DE VERDADE: o predicado real copiado para uma
  -- tabela temporaria, com as colunas que ele le, e testado la.
  execute format('create temp table _conferir_w9_v2 (origem text, link_id uuid, staff_id uuid, user_id uuid, assinatura text, assinado_em timestamptz, data_do_papel date, papel_assinado boolean, constraint c1 %s, constraint c2 %s)',
    (select pg_get_constraintdef(oid) from pg_constraint
      where conname = 'payee_w9_origem_ck' and conrelid = 'public.payee_w9'::regclass),
    (select pg_get_constraintdef(oid) from pg_constraint
      where conname = 'payee_w9_quem_ck' and conrelid = 'public.payee_w9'::regclass));
  -- O que tem de passar: o cliente, sem e com assinatura; a equipe, sem data
  -- (nova) e com a data do papel (as linhas da v1); o link antigo.
  insert into _conferir_w9_v2 (origem, user_id) values ('cliente', gen_random_uuid());
  insert into _conferir_w9_v2 (origem, user_id, papel_assinado, data_do_papel) values ('cliente', gen_random_uuid(), true, current_date);
  insert into _conferir_w9_v2 (origem, staff_id, papel_assinado) values ('equipe', gen_random_uuid(), false);
  insert into _conferir_w9_v2 (origem, staff_id, data_do_papel) values ('equipe', gen_random_uuid(), current_date);
  insert into _conferir_w9_v2 (origem, link_id, assinatura, assinado_em) values ('link', gen_random_uuid(), 'Maria Souza', now());
  begin
    insert into _conferir_w9_v2 (origem) values ('cliente');
    raise exception 'o CHECK aceitou um W-9 do portal sem quem salvou';
  exception when check_violation then null;
  end;
  begin
    insert into _conferir_w9_v2 (origem, user_id, staff_id) values ('cliente', gen_random_uuid(), gen_random_uuid());
    raise exception 'o CHECK aceitou um W-9 com dois autores';
  exception when check_violation then null;
  end;
  begin
    insert into _conferir_w9_v2 (origem, staff_id, user_id) values ('equipe', gen_random_uuid(), gen_random_uuid());
    raise exception 'o CHECK aceitou um W-9 da equipe com o login de um cliente';
  exception when check_violation then null;
  end;
  begin
    insert into _conferir_w9_v2 (origem, user_id, papel_assinado) values ('cliente', gen_random_uuid(), true);
    raise exception 'o CHECK aceitou um W-9 assinado sem a data da assinatura';
  exception when check_violation then null;
  end;
  begin
    insert into _conferir_w9_v2 (origem, user_id, link_id) values ('cliente', gen_random_uuid(), gen_random_uuid());
    raise exception 'o CHECK aceitou um W-9 do portal com link';
  exception when check_violation then null;
  end;
  begin
    insert into _conferir_w9_v2 (origem, link_id, assinatura, assinado_em, user_id) values ('link', gen_random_uuid(), 'Maria Souza', now(), gen_random_uuid());
    raise exception 'o CHECK aceitou um W-9 pelo link com o login de um cliente';
  exception when check_violation then null;
  end;
  begin
    insert into _conferir_w9_v2 (origem, staff_id) values ('outra', gen_random_uuid());
    raise exception 'o CHECK aceitou uma origem fora da lista';
  exception when check_violation then null;
  end;
  drop table _conferir_w9_v2;

  -- A lista das origens SOZINHA: acima, o CHECK do autor tambem recusa uma
  -- origem fora da lista, e esconderia uma lista que tivesse aberto demais.
  execute format('create temp table _conferir_w9_origem (origem text, constraint c1 %s)',
    (select pg_get_constraintdef(oid) from pg_constraint
      where conname = 'payee_w9_origem_ck' and conrelid = 'public.payee_w9'::regclass));
  insert into _conferir_w9_origem values ('link'), ('equipe'), ('cliente');
  begin
    insert into _conferir_w9_origem values ('outra');
    raise exception 'a lista das origens do W-9 aceitou uma origem que o codigo nao grava';
  exception when check_violation then null;
  end;
  drop table _conferir_w9_origem;

  if exists (select 1 from pg_roles where rolname = 'service_role') then
    if not has_column_privilege('service_role', 'public.payee_w9', 'user_id', 'INSERT') then
      raise exception 'a service role nao grava quem salvou pelo portal -- o cliente nao conseguiria salvar';
    end if;
    if has_column_privilege('service_role', 'public.payee_w9', 'user_id', 'UPDATE')
       or has_column_privilege('service_role', 'public.payee_w9', 'tin_cifrado', 'UPDATE')
       or has_table_privilege('service_role', 'public.payee_w9', 'DELETE')
    then
      raise exception 'a service role altera quem salvou ou o numero do W-9, ou o apaga';
    end if;
  end if;
  if has_column_privilege('anon', 'public.payee_w9', 'user_id', 'SELECT')
     or has_column_privilege('authenticated', 'public.payee_w9', 'user_id', 'SELECT')
  then
    raise exception 'o navegador le uma coluna do W-9';
  end if;
end $$;

-- O que ficou: as origens e o autor de cada linha, e os links encerrados.
select origem, count(*) as w9,
       count(*) filter (where papel_assinado is true or origem = 'link') as assinados,
       count(*) filter (where anulado_em is not null) as anulados
  from public.payee_w9
 group by origem
 order by origem;
