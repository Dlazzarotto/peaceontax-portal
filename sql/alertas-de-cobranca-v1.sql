-- sql/alertas-de-cobranca-v1.sql
-- OS ALERTAS DE COBRANCA PASSAM A SER RESOLVIDOS -- e a resolucao fica gravada.
--
-- plan_alerts nasceu no PAINEL (esta na lista de sql/rls-tabelas-expostas-v3.sql).
-- A coluna `resolved` existia e as telas liam `resolved = false`, mas nenhum
-- codigo gravava `true`: todo alerta ficava em aberto para sempre, e o debito
-- que falha grava um alerta por tentativa do Stripe -- a central mostrava
-- quatro avisos do mesmo debito depois de o cliente ter pago. Quem decide
-- quando um alerta deixa de valer e o codigo (lib/alertas-de-cobranca.ts, lido
-- por lib/alertas-servidor.ts); esta migracao da onde guardar:
--   stripe_invoice  a cobranca do Stripe de que o aviso de debito fala: as
--                   tentativas da mesma cobranca viram um aviso so, e o aviso
--                   sai quando ESTA cobranca e paga (e nao quando outra e);
--   resolved_at     quando saiu;
--   resolved_by     quem marcou "Resolvido" (nulo na resolucao automatica);
--   resolution      por que: 'manual' ou 'automatico: <motivo>'.
-- Nada se apaga: o alerta resolvido fica na tabela, marcado.
--
-- O QUE FAZ
--   1) confere que plan_alerts existe com as colunas que o codigo le (tabela
--      do painel: o repositorio nao a conhece inteira);
--   2) confere o TIPO de qualquer coluna que ja exista com um dos nomes novos
--      -- `add column if not exists` adotaria calado uma coluna do painel com
--      outro tipo, e o erro sairia longe daqui, numa gravacao sem defeito;
--   3) acrescenta as quatro colunas e da a `resolved` o padrao `false` (os
--      alertas nascem sem dizer `resolved`; e o padrao que os faz aparecer);
--   4) cria o indice dos alertas em aberto, conferido pela TABELA (indice de
--      mesmo nome noutra tabela faria o `if not exists` pular calado);
--   5) confere e lista o que esta em aberto hoje, por tipo -- na primeira
--      leitura da central, o codigo resolve o que ja nao vale.
--
-- Nao cria tabela nem funcao e nao atribui variavel por consulta. Idempotente.
-- Pode rodar antes ou depois do codigo: sem ela, o codigo aplica a regra so na
-- LEITURA (nada se grava) e o botao "Resolvido" fica desligado.

-- == 1) A forma que o codigo le ===============================================
do $$
declare r record;
begin
  if to_regclass('public.plan_alerts') is null then
    raise exception 'plan_alerts nao existe neste banco -- confira se e o projeto certo';
  end if;
  for r in
    select string_agg(c, ', ') as faltam
      from unnest(array['id', 'plan_id', 'client_id', 'type', 'message', 'resolved', 'created_at']) as c
     where not exists (select 1 from information_schema.columns
                        where table_schema = 'public' and table_name = 'plan_alerts' and column_name = c)
    having count(*) > 0
  loop
    raise exception 'plan_alerts sem as colunas que o codigo le: %', r.faltam;
  end loop;
end $$;

-- == 2) Coluna de mesmo nome com outro tipo: recusa, antes de mexer em nada ==
do $$
declare r record;
begin
  for r in
    select string_agg(column_name || ' (' || data_type || ')', ', ') as erradas
      from information_schema.columns
     where table_schema = 'public' and table_name = 'plan_alerts'
       and (   (column_name in ('stripe_invoice', 'resolution') and data_type not in ('text', 'character varying'))
            or (column_name = 'resolved_at' and data_type <> 'timestamp with time zone')
            or (column_name = 'resolved_by' and data_type <> 'uuid')
            or (column_name = 'resolved'    and data_type <> 'boolean'))
    having count(*) > 0
  loop
    raise exception 'plan_alerts tem coluna com outro tipo: % -- o codigo grava texto, instante, uuid e booleano', r.erradas;
  end loop;
end $$;

-- == 3) As colunas ============================================================
alter table public.plan_alerts add column if not exists stripe_invoice text;
alter table public.plan_alerts add column if not exists resolved_at    timestamptz;
alter table public.plan_alerts add column if not exists resolved_by    uuid;
alter table public.plan_alerts add column if not exists resolution     text;
alter table public.plan_alerts alter column resolved set default false;

comment on column public.plan_alerts.stripe_invoice is
  'Cobranca do Stripe (in_...) de que o aviso de debito fala: as tentativas da mesma cobranca viram um aviso so, que sai quando ela e paga.';
comment on column public.plan_alerts.resolution is
  'Por que o alerta saiu da lista: manual (quem: resolved_by) ou automatico: <motivo> (lib/alertas-de-cobranca.ts).';

-- == 4) O indice dos alertas em aberto ========================================
do $$
begin
  if exists (select 1 from pg_indexes
              where schemaname = 'public' and indexname = 'plan_alerts_abertos_idx'
                and tablename <> 'plan_alerts') then
    raise exception 'ja existe um indice plan_alerts_abertos_idx em OUTRA tabela -- o if not exists pularia calado';
  end if;
end $$;

create index if not exists plan_alerts_abertos_idx
  on public.plan_alerts (id) where resolved = false;

-- == 5) Conferencia ===========================================================
do $$
begin
  if (select count(*) from information_schema.columns
       where table_schema = 'public' and table_name = 'plan_alerts'
         and column_name in ('stripe_invoice', 'resolved_at', 'resolved_by', 'resolution')) <> 4 then
    raise exception 'plan_alerts sem alguma das quatro colunas novas';
  end if;
  if not exists (select 1 from pg_indexes
                  where schemaname = 'public' and tablename = 'plan_alerts'
                    and indexname = 'plan_alerts_abertos_idx') then
    raise exception 'o indice dos alertas em aberto nao foi criado em plan_alerts';
  end if;
  if (select column_default from information_schema.columns
       where table_schema = 'public' and table_name = 'plan_alerts' and column_name = 'resolved') is null then
    raise exception 'plan_alerts.resolved sem valor padrao: alerta novo nasceria sem dizer se esta resolvido';
  end if;
  raise notice 'alertas-de-cobranca-v1: conferencia ok';
end $$;

-- O que esta em aberto hoje, por tipo. Na primeira vez que a central abrir
-- depois do deploy, o codigo resolve o que ja nao vale (debito pago, plano
-- encerrado, aviso repetido) -- rode de novo depois para ver o que sobrou.
select type, count(*) as em_aberto, min(created_at) as o_mais_antigo, max(created_at) as o_mais_novo
  from public.plan_alerts
 where resolved = false
 group by type
 order by count(*) desc;
