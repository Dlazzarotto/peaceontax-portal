-- sql/razao-geral-funcao-v1.sql
-- As funcoes que GRAVAM no razao geral e nos bens. Sao as unicas: o servidor
-- (service role) so le as tabelas (sql/razao-geral-v1.sql).
--
-- RODA DEPOIS de sql/razao-geral-v1.sql (as tabelas) e de
-- sql/plano-de-contas-edicao-funcao-v2.sql (renomear e apagar conta levando
-- as linhas do diario): sem a v2 do plano, a primeira conta renomeada
-- deixaria linhas do diario com o nome velho -- e conta que o plano nao tem o
-- P&L trata como despesa. Em arquivo PROPRIO porque o detector de RLS do SQL
-- Editor do Supabase reescreve arquivo que cria tabela e define funcao.
--
-- AS FUNCOES
--   lancar_no_razao(p)               lancamento manual, depreciacao e baixa
--   estornar_lancamento_do_razao(p)  o estorno: outro lancamento, na mesma
--                                    data, com os lados trocados
--   cadastrar_bem(p)                 o bem e, se houver, o saldo de abertura
--   editar_bem(p)                    o cadastro (o que ja esta no livro trava)
--   excluir_bem(p)                   so sem depreciacao lancada
-- Todas recebem um jsonb e devolvem {ok, ...} ou {ok: false, erro}: a rota
-- traduz o codigo do erro (lib/razao.ts, mensagemDoRazao).
--
-- O QUE O BANCO CONFERE, MESMO QUE A ROTA JA TENHA CONFERIDO
--   * debito igual a credito, cada linha com debito OU credito, em centavos;
--   * a conta existe no plano, esta ativa e nao e do sistema (as que o codigo
--     grava pelo nome -- lib/plano-de-contas.ts, CONTAS_DO_SISTEMA -- nem as
--     sub-contas delas);
--   * o bem e do mesmo cliente, esta ativo e nao tem lancamento vivo DEPOIS
--     da data (o acumulado dos meses de depois ficaria contado duas vezes);
--   * nada mudou desde que a rota leu: o ultimo numero do razao do cliente e
--     a versao de cada bem -- a depreciacao e "o que o calculo manda menos o
--     que ja foi lancado", e com a leitura velha lancaria em dobro.
-- O numero e sequencial por cliente, sob uma trava por cliente
-- (pg_advisory_xact_lock): dois lancamentos ao mesmo tempo esperam um pelo
-- outro e saem com numeros seguidos.
--
-- Idempotente (create or replace).

-- == Interna: o estorno de um lancamento (sem as recusas de quem pede) =====
-- Usada por estornar_lancamento_do_razao e por excluir_bem (que estorna o
-- saldo de abertura). Sem security definer e sem execute para ninguem: so
-- roda de dentro das outras, que rodam como o dono.
create or replace function public.razao_inserir_estorno(p_id uuid, p_cliente uuid, p_por uuid, p_motivo text)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  e        record;
  v_numero integer;
  v_novo   uuid;
begin
  select id, numero, data, memo, bem_id into e
    from journal_entries where id = p_id and client_id = p_cliente for update;
  if not found then
    return jsonb_build_object('ok', false, 'erro', 'inexistente');
  end if;
  select coalesce(max(numero), 0) + 1 into v_numero from journal_entries where client_id = p_cliente;
  insert into journal_entries (client_id, numero, data, tipo, memo, motivo, criado_por, estorno_de, bem_id)
  values (p_cliente, v_numero, e.data, 'estorno', left('Reversal of #' || e.numero || ' — ' || e.memo, 400),
          p_motivo, p_por, e.id, e.bem_id)
  returning id into v_novo;
  insert into journal_entry_lines (entry_id, client_id, data, ordem, conta, debito, credito, memo, bem_id, papel)
  select v_novo, client_id, data, ordem, conta, credito, debito, memo, bem_id, papel
    from journal_entry_lines where entry_id = e.id;
  update journal_entries set estornado_por = v_novo where id = e.id;
  return jsonb_build_object('ok', true, 'id', v_novo, 'numero', v_numero, 'estornado', e.numero);
end $$;

-- == Lancar =================================================================
create or replace function public.lancar_no_razao(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_cliente   uuid;
  v_data      date;
  v_por       uuid;
  v_bem       uuid;
  v_tipo      text := coalesce(p->>'tipo', '');
  v_memo      text := btrim(coalesce(p->>'memo', ''));
  v_motivo    text := btrim(coalesce(p->>'motivo', ''));
  v_linhas    jsonb := p->'linhas';
  v_hoje      date := (now() at time zone 'America/New_York')::date;
  v_sistema   text[] := array['Transfer', 'Credit Card Payment', 'Receita de serviços',
                              'Taxas de processamento', 'Depósito de recebimentos'];
  v_uuid      text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_n         integer;
  v_i         integer := 0;
  v_l         jsonb;
  v_conta     text;
  v_deb       bigint;
  v_cred      bigint;
  v_tdeb      bigint := 0;
  v_tcred     bigint := 0;
  v_kind      text;
  v_ativa     boolean;
  v_papel     text;
  v_bem_linha text;
  v_ultimo    integer;
  v_numero    integer;
  v_id        uuid;
  v_baixa_tem boolean := false;
  v_ts        text := '^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}(:?\d{2})?)?$';
  v_versao    text;
  v_mesma     boolean;
  b           record;
begin
  if coalesce(p->>'client_id', '') !~ v_uuid or coalesce(p->>'data', '') !~ '^\d{4}-\d{2}-\d{2}$'
     or v_linhas is null or jsonb_typeof(v_linhas) <> 'array'
     or (nullif(p->>'por', '') is not null and p->>'por' !~ v_uuid)
     or (nullif(p->>'bem_id', '') is not null and p->>'bem_id' !~ v_uuid) then
    return jsonb_build_object('ok', false, 'erro', 'pedido_incompleto');
  end if;
  begin
    v_data := (p->>'data')::date;
  exception when others then
    return jsonb_build_object('ok', false, 'erro', 'data_invalida');
  end;
  v_cliente := (p->>'client_id')::uuid;
  v_por := nullif(p->>'por', '')::uuid;
  v_bem := nullif(p->>'bem_id', '')::uuid;

  if v_data < date '1990-01-01'
     or v_data > (date_trunc('month', v_hoje) + interval '1 month' - interval '1 day')::date then
    return jsonb_build_object('ok', false, 'erro', 'data_invalida');
  end if;
  -- O saldo de abertura nasce com o bem (cadastrar_bem); o estorno, com o
  -- original (estornar_lancamento_do_razao).
  if v_tipo not in ('manual', 'depreciacao', 'baixa') then
    return jsonb_build_object('ok', false, 'erro', 'tipo_invalido');
  end if;
  -- A depreciacao se lanca no fim do mes
  if v_tipo = 'depreciacao' and v_data <> (date_trunc('month', v_data) + interval '1 month' - interval '1 day')::date then
    return jsonb_build_object('ok', false, 'erro', 'data_invalida');
  end if;
  if v_tipo = 'baixa' and v_bem is null then
    return jsonb_build_object('ok', false, 'erro', 'pedido_incompleto');
  end if;
  if v_memo = '' or char_length(v_memo) > 300 then
    return jsonb_build_object('ok', false, 'erro', 'sem_historico');
  end if;
  if char_length(v_motivo) < 5 or char_length(v_motivo) > 500 then
    return jsonb_build_object('ok', false, 'erro', 'motivo_obrigatorio');
  end if;
  v_n := jsonb_array_length(v_linhas);
  if v_n < 2 or v_n > 400 then
    return jsonb_build_object('ok', false, 'erro', 'poucas_linhas');
  end if;
  if not exists (select 1 from clients where id = v_cliente) then
    return jsonb_build_object('ok', false, 'erro', 'cliente_inexistente');
  end if;

  -- As linhas
  for v_l in select value from jsonb_array_elements(v_linhas) loop
    v_i := v_i + 1;
    if jsonb_typeof(v_l) <> 'object' then
      return jsonb_build_object('ok', false, 'erro', 'linha_invalida', 'linha', v_i);
    end if;
    v_conta := btrim(coalesce(v_l->>'conta', ''));
    if v_conta = '' or coalesce(v_l->>'debito', '') !~ '^\d{1,13}$' or coalesce(v_l->>'credito', '') !~ '^\d{1,13}$' then
      return jsonb_build_object('ok', false, 'erro', 'linha_invalida', 'linha', v_i);
    end if;
    v_deb := (v_l->>'debito')::bigint;
    v_cred := (v_l->>'credito')::bigint;
    if (v_deb > 0) = (v_cred > 0) or v_deb > 10000000000 or v_cred > 10000000000 then
      return jsonb_build_object('ok', false, 'erro', 'linha_invalida', 'linha', v_i);
    end if;
    -- A do sistema e as sub-contas dela ("Transfer: X")
    if btrim(split_part(v_conta, ':', 1)) = any(v_sistema) then
      return jsonb_build_object('ok', false, 'erro', 'conta_do_sistema', 'conta', v_conta);
    end if;
    -- Travada (for share) ate o fim: renomeada no meio, a linha nasceria com o
    -- nome velho, que o P&L trataria como despesa.
    select kind, coalesce(active, true) into v_kind, v_ativa
      from bookkeeping_categories where name = v_conta
     order by coalesce(active, true) desc limit 1
       for share;
    if not found then
      return jsonb_build_object('ok', false, 'erro', 'conta_inexistente', 'conta', v_conta);
    end if;
    if not v_ativa then
      return jsonb_build_object('ok', false, 'erro', 'conta_inativa', 'conta', v_conta);
    end if;
    v_papel := nullif(v_l->>'papel', '');
    v_bem_linha := nullif(v_l->>'bem_id', '');
    if v_bem_linha is not null and v_bem_linha !~ v_uuid then
      return jsonb_build_object('ok', false, 'erro', 'linha_invalida', 'linha', v_i);
    end if;
    -- Cada tipo, as suas linhas: o manual nao finge ser depreciacao de bem
    -- (contaria como lancada); a depreciacao e a baixa dizem o bem e o papel.
    if (v_tipo = 'manual' and (v_papel is not null or v_bem_linha is not null))
       or (v_tipo = 'depreciacao' and (v_bem_linha is null or coalesce(v_papel, '') not in ('despesa', 'acumulada')))
       or (v_tipo = 'baixa' and (v_bem_linha is distinct from v_bem::text
                                 or coalesce(v_papel, '') not in ('despesa', 'acumulada', 'baixa_acumulada',
                                                                  'baixa_custo', 'baixa_resultado'))) then
      return jsonb_build_object('ok', false, 'erro', 'linha_invalida', 'linha', v_i);
    end if;
    if v_papel = 'baixa_custo' then v_baixa_tem := true; end if;
    v_tdeb := v_tdeb + v_deb;
    v_tcred := v_tcred + v_cred;
  end loop;
  if v_tdeb <> v_tcred then
    return jsonb_build_object('ok', false, 'erro', 'nao_fecha', 'debito', v_tdeb, 'credito', v_tcred);
  end if;
  if v_tipo = 'baixa' and not v_baixa_tem then
    return jsonb_build_object('ok', false, 'erro', 'pedido_incompleto');
  end if;

  -- Uma trava por cliente: o numero e o "nada mudou" valem ate o fim.
  perform pg_advisory_xact_lock(hashtext('razao:' || v_cliente::text));
  select coalesce(max(numero), 0) into v_ultimo from journal_entries where client_id = v_cliente;
  if nullif(p->>'ultimo_numero', '') is not null and p->>'ultimo_numero' <> v_ultimo::text then
    return jsonb_build_object('ok', false, 'erro', 'mudou_no_meio', 'ultimo_numero', v_ultimo);
  end if;

  -- Os bens das linhas
  for b in
    select fa.id, fa.client_id, fa.situacao, fa.descricao, fa.atualizado_em
      from fixed_assets fa
     where fa.id in (select (l->>'bem_id')::uuid from jsonb_array_elements(v_linhas) l
                      where nullif(l->>'bem_id', '') is not null)
     order by fa.id
       for update
  loop
    if b.client_id <> v_cliente then
      return jsonb_build_object('ok', false, 'erro', 'bem_de_outro_cliente');
    end if;
    if b.situacao <> 'ativo' then
      return jsonb_build_object('ok', false, 'erro', 'bem_nao_ativo', 'bem', b.descricao);
    end if;
    -- A versao que a rota leu (atualizado_em, como o PostgREST devolve)
    if jsonb_typeof(p->'versoes') = 'object' and (p->'versoes') ? b.id::text then
      v_versao := coalesce(p->'versoes'->>b.id::text, '');
      v_mesma := false;
      if v_versao ~ v_ts then
        begin
          v_mesma := v_versao::timestamptz = b.atualizado_em;
        exception when others then
          v_mesma := false;
        end;
      end if;
      if not v_mesma then
        return jsonb_build_object('ok', false, 'erro', 'mudou_no_meio', 'bem', b.descricao);
      end if;
    end if;
    if v_tipo = 'depreciacao' and exists (
         select 1 from journal_entry_lines jl join journal_entries je on je.id = jl.entry_id
          where jl.bem_id = b.id and je.tipo in ('depreciacao', 'abertura', 'baixa')
            and je.estornado_por is null and je.data > v_data) then
      return jsonb_build_object('ok', false, 'erro', 'lancamento_posterior', 'bem', b.descricao);
    end if;
    -- A baixa lanca a depreciacao ate o mes ANTERIOR: nenhuma depreciacao
    -- viva no mes dela ou depois, e nenhuma abertura depois da data.
    if v_tipo = 'baixa' and exists (
         select 1 from journal_entry_lines jl join journal_entries je on je.id = jl.entry_id
          where jl.bem_id = b.id and je.estornado_por is null
            and ((je.tipo in ('depreciacao', 'baixa') and je.data >= date_trunc('month', v_data)::date)
              or (je.tipo = 'abertura' and je.data > v_data))) then
      return jsonb_build_object('ok', false, 'erro', 'lancamento_posterior', 'bem', b.descricao);
    end if;
  end loop;
  -- Bem citado que nao existe (o laco acima so ve os que existem)
  if exists (select 1 from jsonb_array_elements(v_linhas) l
              where nullif(l->>'bem_id', '') is not null
                and not exists (select 1 from fixed_assets fa where fa.id = (l->>'bem_id')::uuid)) then
    return jsonb_build_object('ok', false, 'erro', 'bem_inexistente');
  end if;
  -- Cada linha de bem na conta DELE: a despesa na despesa, a acumulada na
  -- acumulada, o custo na conta do bem.
  if exists (select 1 from jsonb_array_elements(v_linhas) l
               join fixed_assets fa on fa.id = (l->>'bem_id')::uuid
              where (l->>'papel' = 'despesa' and btrim(l->>'conta') <> fa.conta_despesa)
                 or (l->>'papel' in ('acumulada', 'baixa_acumulada') and btrim(l->>'conta') <> fa.conta_acumulada)
                 or (l->>'papel' = 'baixa_custo' and btrim(l->>'conta') <> fa.conta_do_bem)) then
    return jsonb_build_object('ok', false, 'erro', 'conta_do_bem_errada');
  end if;
  -- A baixa tira o bem do livro: o custo inteiro sai, e a acumulada do bem
  -- (a do livro, mais a depreciacao ate a baixa) vai a zero.
  if v_tipo = 'baixa' then
    if (select coalesce(sum((l->>'credito')::bigint - (l->>'debito')::bigint), 0)
          from jsonb_array_elements(v_linhas) l where l->>'papel' = 'baixa_custo')
       <> (select round(custo * 100)::bigint from fixed_assets where id = v_bem) then
      return jsonb_build_object('ok', false, 'erro', 'baixa_nao_zera');
    end if;
    if (select coalesce(sum(round((credito - debito) * 100)::bigint), 0) from journal_entry_lines
         where bem_id = v_bem and papel in ('acumulada', 'abertura_acumulada', 'baixa_acumulada'))
       + (select coalesce(sum((l->>'credito')::bigint - (l->>'debito')::bigint), 0)
            from jsonb_array_elements(v_linhas) l where l->>'papel' in ('acumulada', 'baixa_acumulada')) <> 0 then
      return jsonb_build_object('ok', false, 'erro', 'baixa_nao_zera');
    end if;
  end if;

  v_numero := v_ultimo + 1;
  insert into journal_entries (client_id, numero, data, tipo, memo, motivo, criado_por, bem_id, ate)
  values (v_cliente, v_numero, v_data, v_tipo, v_memo, v_motivo, v_por,
          case when v_tipo = 'baixa' then v_bem end,
          case when v_tipo = 'depreciacao' then v_data end)
  returning id into v_id;

  insert into journal_entry_lines (entry_id, client_id, data, ordem, conta, debito, credito, memo, bem_id, papel)
  select v_id, v_cliente, v_data, x.ordem::integer, btrim(x.l->>'conta'),
         (x.l->>'debito')::bigint / 100.0, (x.l->>'credito')::bigint / 100.0,
         nullif(left(btrim(coalesce(x.l->>'memo', '')), 300), ''),
         nullif(x.l->>'bem_id', '')::uuid, nullif(x.l->>'papel', '')
    from jsonb_array_elements(v_linhas) with ordinality as x(l, ordem);

  if v_tipo = 'baixa' then
    update fixed_assets
       set situacao = 'baixado', baixado_em = v_data, baixa_id = v_id, atualizado_em = now()
     where id = v_bem;
    insert into fixed_asset_audit (bem_id, client_id, acao, por, motivo, antes, depois)
    values (v_bem, v_cliente, 'baixado', v_por, v_motivo,
            jsonb_build_object('situacao', 'ativo'),
            jsonb_build_object('situacao', 'baixado', 'baixado_em', v_data, 'lancamento', v_numero));
  end if;

  return jsonb_build_object('ok', true, 'id', v_id, 'numero', v_numero, 'total', v_tdeb);
end $$;

-- == Estornar ===============================================================
create or replace function public.estornar_lancamento_do_razao(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uuid    text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_cliente uuid;
  v_id      uuid;
  v_por     uuid;
  v_motivo  text := btrim(coalesce(p->>'motivo', ''));
  v_desc    text;
  e         record;
  r         jsonb;
begin
  if coalesce(p->>'client_id', '') !~ v_uuid or coalesce(p->>'id', '') !~ v_uuid
     or (nullif(p->>'por', '') is not null and p->>'por' !~ v_uuid) then
    return jsonb_build_object('ok', false, 'erro', 'pedido_incompleto');
  end if;
  v_cliente := (p->>'client_id')::uuid;
  v_id := (p->>'id')::uuid;
  v_por := nullif(p->>'por', '')::uuid;
  if char_length(v_motivo) < 5 or char_length(v_motivo) > 500 then
    return jsonb_build_object('ok', false, 'erro', 'motivo_obrigatorio');
  end if;

  perform pg_advisory_xact_lock(hashtext('razao:' || v_cliente::text));
  select id, numero, tipo, estornado_por, bem_id into e
    from journal_entries where id = v_id and client_id = v_cliente for update;
  if not found then
    return jsonb_build_object('ok', false, 'erro', 'inexistente');
  end if;
  if e.tipo = 'estorno' then
    return jsonb_build_object('ok', false, 'erro', 'estorno_nao_se_estorna');
  end if;
  if e.estornado_por is not null then
    return jsonb_build_object('ok', false, 'erro', 'ja_estornado');
  end if;
  if e.tipo = 'abertura' then
    return jsonb_build_object('ok', false, 'erro', 'abertura_so_com_o_bem');
  end if;
  -- Depreciacao de bem ja baixado: a baixa zerou a acumulada com este valor
  -- dentro; tirar daqui deixaria a acumulada do bem negativa. Estorne a baixa.
  if e.tipo = 'depreciacao' then
    select fa.descricao into v_desc
      from journal_entry_lines jl join fixed_assets fa on fa.id = jl.bem_id
     where jl.entry_id = e.id and fa.situacao = 'baixado'
     limit 1;
    if v_desc is not null then
      return jsonb_build_object('ok', false, 'erro', 'bem_baixado', 'bem', v_desc);
    end if;
  end if;

  r := razao_inserir_estorno(e.id, v_cliente, v_por, v_motivo);
  if not coalesce((r->>'ok')::boolean, false) then
    return r;
  end if;

  -- Estornar a baixa devolve o bem a ativo
  if e.tipo = 'baixa' then
    update fixed_assets
       set situacao = 'ativo', baixado_em = null, baixa_id = null, atualizado_em = now()
     where id = e.bem_id and baixa_id = e.id;
    if found then
      insert into fixed_asset_audit (bem_id, client_id, acao, por, motivo, antes, depois)
      values (e.bem_id, v_cliente, 'baixa_estornada', v_por, v_motivo,
              jsonb_build_object('situacao', 'baixado', 'lancamento', e.numero),
              jsonb_build_object('situacao', 'ativo', 'estorno', r->'numero'));
    end if;
  end if;
  return r;
end $$;

-- == Os bens ================================================================
create or replace function public.cadastrar_bem(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uuid      text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_centavos  text := '^\d{1,13}$';
  v_sistema   text[] := array['Transfer', 'Credit Card Payment', 'Receita de serviços',
                              'Taxas de processamento', 'Depósito de recebimentos'];
  v_hoje      date := (now() at time zone 'America/New_York')::date;
  v_cliente   uuid;
  v_por       uuid;
  v_desc      text := btrim(coalesce(p->>'descricao', ''));
  v_motivo    text := btrim(coalesce(p->>'motivo', ''));
  v_desde     date;
  v_ate       date;
  v_custo     bigint;
  v_residual  bigint;
  v_anterior  bigint;
  v_vida      integer;
  v_custo_ab  boolean := coalesce(p->>'lancar_custo', 'false') = 'true';
  v_obe       text;
  v_conta     text;
  v_kind      text;
  v_ativa     boolean;
  v_grupos    text[];
  v_i         integer;
  v_bem       uuid;
  v_numero    integer;
  v_entry     uuid;
  v_data_ab   date;
  v_ordem     integer := 0;
  v_memo      text;
begin
  if coalesce(p->>'client_id', '') !~ v_uuid
     or (nullif(p->>'por', '') is not null and p->>'por' !~ v_uuid)
     or (nullif(p->>'compra_tx_id', '') is not null and p->>'compra_tx_id' !~ v_uuid)
     or coalesce(p->>'em_uso_desde', '') !~ '^\d{4}-\d{2}-\d{2}$'
     or (nullif(p->>'anterior_ate', '') is not null and p->>'anterior_ate' !~ '^\d{4}-\d{2}-\d{2}$')
     or coalesce(p->>'custo', '') !~ v_centavos or coalesce(p->>'residual', '') !~ v_centavos
     or coalesce(p->>'acumulada_anterior', '') !~ v_centavos
     or coalesce(p->>'vida_meses', '') !~ '^\d{1,3}$'
     or (p ? 'valores_declarados' and jsonb_typeof(p->'valores_declarados') <> 'object') then
    return jsonb_build_object('ok', false, 'erro', 'pedido_incompleto');
  end if;
  begin
    v_desde := (p->>'em_uso_desde')::date;
    v_ate := nullif(p->>'anterior_ate', '')::date;
  exception when others then
    return jsonb_build_object('ok', false, 'erro', 'data_invalida');
  end;
  v_cliente := (p->>'client_id')::uuid;
  v_por := nullif(p->>'por', '')::uuid;
  v_custo := (p->>'custo')::bigint;
  v_residual := (p->>'residual')::bigint;
  v_anterior := (p->>'acumulada_anterior')::bigint;
  v_vida := (p->>'vida_meses')::integer;

  if not exists (select 1 from clients where id = v_cliente) then
    return jsonb_build_object('ok', false, 'erro', 'cliente_inexistente');
  end if;
  -- A mesma lista do CHECK da tabela (e de CATEGORIAS_DE_BEM): recusa com
  -- codigo, em vez de estourar no insert.
  if coalesce(p->>'categoria', '') not in ('moveis', 'equipamentos', 'computadores', 'veiculos', 'maquinas', 'software',
                                                'benfeitorias', 'imovel_residencial', 'imovel_comercial', 'outros') then
    return jsonb_build_object('ok', false, 'erro', 'categoria_invalida');
  end if;
  if v_desc = '' or char_length(v_desc) > 200 or char_length(v_motivo) < 5 or char_length(v_motivo) > 500 then
    return jsonb_build_object('ok', false, 'erro', case when v_desc = '' or char_length(v_desc) > 200 then 'pedido_incompleto' else 'motivo_obrigatorio' end);
  end if;
  if v_desde < date '1900-01-01' or v_desde > v_hoje then
    return jsonb_build_object('ok', false, 'erro', 'data_invalida');
  end if;
  if v_custo <= 0 or v_custo > 10000000000 or v_residual >= v_custo or v_vida < 1 or v_vida > 600
     or v_anterior > v_custo - v_residual or (v_anterior > 0) <> (v_ate is not null) then
    return jsonb_build_object('ok', false, 'erro', 'pedido_incompleto');
  end if;
  if v_ate is not null and (v_ate <> (date_trunc('month', v_ate) + interval '1 month' - interval '1 day')::date
                            or v_ate < date_trunc('month', v_desde)::date
                            or v_ate > (date_trunc('month', v_hoje) + interval '1 month' - interval '1 day')::date) then
    return jsonb_build_object('ok', false, 'erro', 'data_invalida');
  end if;

  -- As tres contas: existem, ativas, do grupo certo e fora do sistema. Cada
  -- uma pelo seu papel (a despesa e despesa; o bem e a acumulada, ativo) e
  -- travada ate o fim, como no lancamento.
  for v_i in 1..3 loop
    v_conta := btrim(coalesce(p->>(array['conta_do_bem', 'conta_acumulada', 'conta_despesa'])[v_i], ''));
    v_grupos := case when v_i = 3 then array['expense', 'cogs', 'other_expense'] else array['asset'] end;
    if v_conta = '' then
      return jsonb_build_object('ok', false, 'erro', 'pedido_incompleto');
    end if;
    if btrim(split_part(v_conta, ':', 1)) = any(v_sistema) then
      return jsonb_build_object('ok', false, 'erro', 'conta_do_sistema', 'conta', v_conta);
    end if;
    select kind, coalesce(active, true) into v_kind, v_ativa
      from bookkeeping_categories where name = v_conta
     order by coalesce(active, true) desc limit 1
       for share;
    if not found then
      return jsonb_build_object('ok', false, 'erro', 'conta_inexistente', 'conta', v_conta);
    end if;
    if not v_ativa then
      return jsonb_build_object('ok', false, 'erro', 'conta_inativa', 'conta', v_conta);
    end if;
    if v_kind is null or not (v_kind = any(v_grupos)) then
      return jsonb_build_object('ok', false, 'erro', 'conta_de_outro_grupo', 'conta', v_conta);
    end if;
  end loop;
  if btrim(p->>'conta_do_bem') = btrim(p->>'conta_acumulada') then
    return jsonb_build_object('ok', false, 'erro', 'pedido_incompleto');
  end if;

  -- O saldo de abertura pede a conta de abertura no plano
  if v_custo_ab or v_anterior > 0 then
    select name into v_obe from bookkeeping_categories
     where lower(btrim(name)) = 'opening balance equity' and coalesce(active, true)
     order by name limit 1;
    if v_obe is null then
      return jsonb_build_object('ok', false, 'erro', 'falta_conta_de_abertura');
    end if;
  end if;

  perform pg_advisory_xact_lock(hashtext('razao:' || v_cliente::text));

  insert into fixed_assets (client_id, descricao, categoria, em_uso_desde, custo, residual, vida_meses,
                            conta_do_bem, conta_acumulada, conta_despesa, acumulada_anterior, anterior_ate,
                            valores_declarados, compra_tx_id, criado_por)
  values (v_cliente, v_desc, coalesce(p->>'categoria', ''), v_desde, v_custo / 100.0, v_residual / 100.0, v_vida,
          btrim(p->>'conta_do_bem'), btrim(p->>'conta_acumulada'), btrim(p->>'conta_despesa'),
          v_anterior / 100.0, v_ate, coalesce(p->'valores_declarados', '{}'::jsonb),
          nullif(p->>'compra_tx_id', '')::uuid, v_por)
  returning id into v_bem;

  -- O saldo de abertura: o custo (quando a compra nao esta no livro) e a
  -- depreciacao de antes do sistema, contra a conta de abertura -- a mesma
  -- montagem de linhasDaAbertura (lib/depreciacao.ts).
  if v_custo_ab or v_anterior > 0 then
    v_data_ab := case when v_anterior > 0 then v_ate else v_desde end;
    v_memo := left('Opening balance: ' || v_desc, 300);
    select coalesce(max(numero), 0) + 1 into v_numero from journal_entries where client_id = v_cliente;
    insert into journal_entries (client_id, numero, data, tipo, memo, motivo, criado_por, bem_id)
    values (v_cliente, v_numero, v_data_ab, 'abertura', v_memo, v_motivo, v_por, v_bem)
    returning id into v_entry;
    if v_custo_ab then
      insert into journal_entry_lines (entry_id, client_id, data, ordem, conta, debito, credito, memo, bem_id, papel)
      values (v_entry, v_cliente, v_data_ab, 1, btrim(p->>'conta_do_bem'), v_custo / 100.0, 0, v_memo, v_bem, 'abertura_custo'),
             (v_entry, v_cliente, v_data_ab, 2, v_obe, 0, v_custo / 100.0, v_memo, v_bem, 'abertura_pl');
      v_ordem := 2;
    end if;
    if v_anterior > 0 then
      insert into journal_entry_lines (entry_id, client_id, data, ordem, conta, debito, credito, memo, bem_id, papel)
      values (v_entry, v_cliente, v_data_ab, v_ordem + 1, v_obe, v_anterior / 100.0, 0, v_memo, v_bem, 'abertura_pl'),
             (v_entry, v_cliente, v_data_ab, v_ordem + 2, btrim(p->>'conta_acumulada'), 0, v_anterior / 100.0, v_memo, v_bem, 'abertura_acumulada');
    end if;
    update fixed_assets set abertura_id = v_entry where id = v_bem;
  end if;

  insert into fixed_asset_audit (bem_id, client_id, acao, por, motivo, antes, depois)
  select v_bem, v_cliente, 'cadastrado', v_por, v_motivo, null, to_jsonb(fa) from fixed_assets fa where fa.id = v_bem;

  return jsonb_build_object('ok', true, 'id', v_bem, 'abertura', v_numero);
end $$;

create or replace function public.editar_bem(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uuid      text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_centavos  text := '^\d{1,13}$';
  v_sistema   text[] := array['Transfer', 'Credit Card Payment', 'Receita de serviços',
                              'Taxas de processamento', 'Depósito de recebimentos'];
  v_hoje      date := (now() at time zone 'America/New_York')::date;
  v_cliente   uuid;
  v_id        uuid;
  v_por       uuid;
  v_motivo    text := btrim(coalesce(p->>'motivo', ''));
  v_novo      jsonb := p->'bem';
  a           record;
  v_antes     jsonb;
  v_abertura  boolean;
  v_lancado   boolean;
  v_desde     date;
  v_ate       date;
  v_custo     bigint;
  v_residual  bigint;
  v_anterior  bigint;
  v_vida      integer;
  v_desc      text;
  v_conta     text;
  v_kind      text;
  v_ativa     boolean;
  v_grupos    text[];
  v_i         integer;
  v_campo     text;
  v_ts        text := '^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}(:?\d{2})?)?$';
  v_mesma     boolean := false;
begin
  if coalesce(p->>'client_id', '') !~ v_uuid or coalesce(p->>'id', '') !~ v_uuid
     or (nullif(p->>'por', '') is not null and p->>'por' !~ v_uuid)
     or v_novo is null or jsonb_typeof(v_novo) <> 'object'
     or coalesce(v_novo->>'em_uso_desde', '') !~ '^\d{4}-\d{2}-\d{2}$'
     or (nullif(v_novo->>'anterior_ate', '') is not null and v_novo->>'anterior_ate' !~ '^\d{4}-\d{2}-\d{2}$')
     or (nullif(v_novo->>'compra_tx_id', '') is not null and v_novo->>'compra_tx_id' !~ v_uuid)
     or coalesce(v_novo->>'custo', '') !~ v_centavos or coalesce(v_novo->>'residual', '') !~ v_centavos
     or coalesce(v_novo->>'acumulada_anterior', '') !~ v_centavos
     or coalesce(v_novo->>'vida_meses', '') !~ '^\d{1,3}$'
     or jsonb_typeof(coalesce(v_novo->'valores_declarados', '{}'::jsonb)) <> 'object' then
    return jsonb_build_object('ok', false, 'erro', 'pedido_incompleto');
  end if;
  begin
    v_desde := (v_novo->>'em_uso_desde')::date;
    v_ate := nullif(v_novo->>'anterior_ate', '')::date;
  exception when others then
    return jsonb_build_object('ok', false, 'erro', 'data_invalida');
  end;
  v_cliente := (p->>'client_id')::uuid;
  v_id := (p->>'id')::uuid;
  v_por := nullif(p->>'por', '')::uuid;
  v_custo := (v_novo->>'custo')::bigint;
  v_residual := (v_novo->>'residual')::bigint;
  v_anterior := (v_novo->>'acumulada_anterior')::bigint;
  v_vida := (v_novo->>'vida_meses')::integer;
  v_desc := btrim(coalesce(v_novo->>'descricao', ''));
  if char_length(v_motivo) < 5 or char_length(v_motivo) > 500 then
    return jsonb_build_object('ok', false, 'erro', 'motivo_obrigatorio');
  end if;

  perform pg_advisory_xact_lock(hashtext('razao:' || v_cliente::text));
  select * into a from fixed_assets where id = v_id for update;
  if not found or a.client_id <> v_cliente then
    return jsonb_build_object('ok', false, 'erro', 'bem_inexistente');
  end if;
  if a.situacao <> 'ativo' then
    return jsonb_build_object('ok', false, 'erro', 'bem_nao_ativo', 'bem', a.descricao);
  end if;
  -- A versao que a rota leu (atualizado_em, como o PostgREST devolve)
  if coalesce(p->>'atualizado_em', '') ~ v_ts then
    begin
      v_mesma := (p->>'atualizado_em')::timestamptz = a.atualizado_em;
    exception when others then
      v_mesma := false;
    end;
  end if;
  if not v_mesma then
    return jsonb_build_object('ok', false, 'erro', 'mudou_no_meio', 'bem', a.descricao);
  end if;

  if coalesce(v_novo->>'categoria', '') not in ('moveis', 'equipamentos', 'computadores', 'veiculos', 'maquinas', 'software',
                                                'benfeitorias', 'imovel_residencial', 'imovel_comercial', 'outros') then
    return jsonb_build_object('ok', false, 'erro', 'categoria_invalida');
  end if;
  if v_desc = '' or char_length(v_desc) > 200 or v_desde > v_hoje
     or v_custo <= 0 or v_custo > 10000000000 or v_residual >= v_custo or v_vida < 1 or v_vida > 600
     or v_anterior > v_custo - v_residual or (v_anterior > 0) <> (v_ate is not null) then
    return jsonb_build_object('ok', false, 'erro', 'pedido_incompleto');
  end if;
  if v_ate is not null and (v_ate <> (date_trunc('month', v_ate) + interval '1 month' - interval '1 day')::date
                            or v_ate < date_trunc('month', v_desde)::date) then
    return jsonb_build_object('ok', false, 'erro', 'data_invalida');
  end if;

  -- O que ja esta no livro trava: o saldo de abertura levou o custo, a data
  -- e a depreciacao anterior; depreciacao lancada amarrou as contas do bem.
  v_abertura := a.abertura_id is not null and exists (select 1 from journal_entries
                                                       where id = a.abertura_id and estornado_por is null);
  v_lancado := exists (select 1 from journal_entry_lines jl join journal_entries je on je.id = jl.entry_id
                        where jl.bem_id = a.id and je.tipo = 'depreciacao' and je.estornado_por is null);
  v_campo := case
    when v_abertura and v_custo <> round(a.custo * 100) then 'custo'
    when v_abertura and v_desde <> a.em_uso_desde then 'em_uso_desde'
    when v_abertura and v_anterior <> round(a.acumulada_anterior * 100) then 'acumulada_anterior'
    when v_abertura and v_ate is distinct from a.anterior_ate then 'anterior_ate'
    when (v_abertura or v_lancado) and btrim(coalesce(v_novo->>'conta_do_bem', '')) <> a.conta_do_bem then 'conta_do_bem'
    when (v_abertura or v_lancado) and btrim(coalesce(v_novo->>'conta_acumulada', '')) <> a.conta_acumulada then 'conta_acumulada'
  end;
  if v_campo is not null then
    return jsonb_build_object('ok', false, 'erro', 'campo_travado', 'campo', v_campo);
  end if;

  -- As tres contas: existem, ativas, do grupo certo e fora do sistema. Cada
  -- uma pelo seu papel (a despesa e despesa; o bem e a acumulada, ativo) e
  -- travada ate o fim, como no lancamento.
  for v_i in 1..3 loop
    v_conta := btrim(coalesce(v_novo->>(array['conta_do_bem', 'conta_acumulada', 'conta_despesa'])[v_i], ''));
    v_grupos := case when v_i = 3 then array['expense', 'cogs', 'other_expense'] else array['asset'] end;
    if v_conta = '' then
      return jsonb_build_object('ok', false, 'erro', 'pedido_incompleto');
    end if;
    if btrim(split_part(v_conta, ':', 1)) = any(v_sistema) then
      return jsonb_build_object('ok', false, 'erro', 'conta_do_sistema', 'conta', v_conta);
    end if;
    select kind, coalesce(active, true) into v_kind, v_ativa
      from bookkeeping_categories where name = v_conta
     order by coalesce(active, true) desc limit 1
       for share;
    if not found then
      return jsonb_build_object('ok', false, 'erro', 'conta_inexistente', 'conta', v_conta);
    end if;
    if not v_ativa then
      return jsonb_build_object('ok', false, 'erro', 'conta_inativa', 'conta', v_conta);
    end if;
    if v_kind is null or not (v_kind = any(v_grupos)) then
      return jsonb_build_object('ok', false, 'erro', 'conta_de_outro_grupo', 'conta', v_conta);
    end if;
  end loop;
  if btrim(v_novo->>'conta_do_bem') = btrim(v_novo->>'conta_acumulada') then
    return jsonb_build_object('ok', false, 'erro', 'pedido_incompleto');
  end if;

  v_antes := to_jsonb(a);
  update fixed_assets
     set descricao = v_desc,
         categoria = v_novo->>'categoria',
         em_uso_desde = v_desde,
         custo = v_custo / 100.0,
         residual = v_residual / 100.0,
         vida_meses = v_vida,
         conta_do_bem = btrim(v_novo->>'conta_do_bem'),
         conta_acumulada = btrim(v_novo->>'conta_acumulada'),
         conta_despesa = btrim(v_novo->>'conta_despesa'),
         acumulada_anterior = v_anterior / 100.0,
         anterior_ate = v_ate,
         valores_declarados = coalesce(v_novo->'valores_declarados', '{}'::jsonb),
         compra_tx_id = nullif(v_novo->>'compra_tx_id', '')::uuid,
         atualizado_em = now()
   where id = v_id;

  insert into fixed_asset_audit (bem_id, client_id, acao, por, motivo, antes, depois)
  select v_id, v_cliente, 'editado', v_por, v_motivo, v_antes, to_jsonb(fa) from fixed_assets fa where fa.id = v_id;

  return jsonb_build_object('ok', true, 'id', v_id);
end $$;

create or replace function public.excluir_bem(p jsonb)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uuid     text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_cliente  uuid;
  v_id       uuid;
  v_por      uuid;
  v_motivo   text := btrim(coalesce(p->>'motivo', ''));
  a          record;
  v_antes    jsonb;
  r          jsonb;
begin
  if coalesce(p->>'client_id', '') !~ v_uuid or coalesce(p->>'id', '') !~ v_uuid
     or (nullif(p->>'por', '') is not null and p->>'por' !~ v_uuid) then
    return jsonb_build_object('ok', false, 'erro', 'pedido_incompleto');
  end if;
  v_cliente := (p->>'client_id')::uuid;
  v_id := (p->>'id')::uuid;
  v_por := nullif(p->>'por', '')::uuid;
  if char_length(v_motivo) < 5 or char_length(v_motivo) > 500 then
    return jsonb_build_object('ok', false, 'erro', 'motivo_obrigatorio');
  end if;

  perform pg_advisory_xact_lock(hashtext('razao:' || v_cliente::text));
  select * into a from fixed_assets where id = v_id for update;
  if not found or a.client_id <> v_cliente then
    return jsonb_build_object('ok', false, 'erro', 'bem_inexistente');
  end if;
  if a.situacao <> 'ativo' then
    return jsonb_build_object('ok', false, 'erro', 'bem_nao_ativo', 'bem', a.descricao);
  end if;
  if exists (select 1 from journal_entry_lines jl join journal_entries je on je.id = jl.entry_id
              where jl.bem_id = a.id and je.tipo in ('depreciacao', 'baixa') and je.estornado_por is null) then
    return jsonb_build_object('ok', false, 'erro', 'tem_depreciacao', 'bem', a.descricao);
  end if;

  v_antes := to_jsonb(a);
  -- O saldo de abertura sai junto: estornado, nao apagado.
  if a.abertura_id is not null and exists (select 1 from journal_entries where id = a.abertura_id and estornado_por is null) then
    r := razao_inserir_estorno(a.abertura_id, v_cliente, v_por, v_motivo);
    if not coalesce((r->>'ok')::boolean, false) then
      return r;
    end if;
  end if;

  update fixed_assets set situacao = 'excluido', atualizado_em = now() where id = v_id;
  insert into fixed_asset_audit (bem_id, client_id, acao, por, motivo, antes, depois)
  select v_id, v_cliente, 'excluido', v_por, v_motivo, v_antes, to_jsonb(fa) from fixed_assets fa where fa.id = v_id;

  return jsonb_build_object('ok', true, 'id', v_id, 'estorno_da_abertura', r->'numero');
end $$;

-- == Quem chama =============================================================
-- Fechadas para o navegador, abertas so para o servidor. A interna, para
-- ninguem: so roda de dentro das outras.
revoke all on function public.razao_inserir_estorno(uuid, uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.lancar_no_razao(jsonb) from public, anon, authenticated;
revoke all on function public.estornar_lancamento_do_razao(jsonb) from public, anon, authenticated;
revoke all on function public.cadastrar_bem(jsonb) from public, anon, authenticated;
revoke all on function public.editar_bem(jsonb) from public, anon, authenticated;
revoke all on function public.excluir_bem(jsonb) from public, anon, authenticated;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'revoke all on function public.razao_inserir_estorno(uuid, uuid, uuid, text) from service_role';
    execute 'grant execute on function public.lancar_no_razao(jsonb) to service_role';
    execute 'grant execute on function public.estornar_lancamento_do_razao(jsonb) to service_role';
    execute 'grant execute on function public.cadastrar_bem(jsonb) to service_role';
    execute 'grant execute on function public.editar_bem(jsonb) to service_role';
    execute 'grant execute on function public.excluir_bem(jsonb) to service_role';
  end if;
end $$;

comment on function public.lancar_no_razao(jsonb) is
  'Lanca no razao geral (manual, depreciacao, baixa): confere linhas, contas, bens e o "nada mudou", numera sob trava por cliente e grava numa transacao so.';
comment on function public.estornar_lancamento_do_razao(jsonb) is
  'Estorna um lancamento do razao: outro, na mesma data, com os lados trocados. Estornar a baixa devolve o bem a ativo.';
comment on function public.cadastrar_bem(jsonb) is
  'Cadastra um bem e, se houver, o saldo de abertura (custo fora do livro e depreciacao de antes do sistema), com trilha.';
comment on function public.editar_bem(jsonb) is
  'Edita o cadastro de um bem ativo; o que ja esta no livro (saldo de abertura, contas com depreciacao lancada) trava.';
comment on function public.excluir_bem(jsonb) is
  'Exclui o cadastro de um bem sem depreciacao lancada, estornando o saldo de abertura.';

-- == Conferencia ============================================================
do $$
declare
  f text;
begin
  if (select count(*) from information_schema.tables
       where table_schema = 'public'
         and table_name in ('journal_entries', 'journal_entry_lines', 'fixed_assets', 'fixed_asset_audit')) <> 4 then
    raise exception 'faltam as tabelas do razao: rode antes sql/razao-geral-v1.sql';
  end if;
  foreach f in array array[
    'public.lancar_no_razao(jsonb)',
    'public.estornar_lancamento_do_razao(jsonb)',
    'public.cadastrar_bem(jsonb)',
    'public.editar_bem(jsonb)',
    'public.excluir_bem(jsonb)'
  ] loop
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
  end loop;
  if to_regprocedure('public.razao_inserir_estorno(uuid, uuid, uuid, text)') is null then
    raise exception 'razao_inserir_estorno nao foi criada';
  end if;
  if exists (select 1 from pg_roles where rolname = 'service_role')
     and has_function_privilege('service_role', 'public.razao_inserir_estorno(uuid, uuid, uuid, text)', 'EXECUTE') then
    raise exception 'razao_inserir_estorno aberta ao servidor -- estornaria sem as recusas';
  end if;
  raise notice 'razao-geral-funcao-v1: cinco funcoes criadas, fechadas para o navegador, e a interna fechada para todos';
end $$;
