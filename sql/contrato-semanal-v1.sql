-- sql/contrato-semanal-v1.sql
-- Contrato recorrente SEMANAL e QUINZENAL: deixar o intervalo caber no CHECK.
--
-- POR QUE
-- O socio pediu (12/2026) cobranca semanal, quinzenal ou mensal nos contratos
-- recorrentes. O CHECK de payment_plans.billing_interval nasceu em
-- sql/contrato-unico-v1.sql com ('monthly', 'quarterly', 'annual'), e o codigo
-- passa a gravar tambem 'weekly' (a cada 7 dias) e 'biweekly' (a cada 14
-- dias -- "quinzenal" aqui e a cada DUAS SEMANAS, o mesmo dia da semana, como
-- o `biweekly` do parcelamento; nao e "dia 1 e dia 15").
-- Sem esta migracao o banco recusa o contrato semanal, e a rota
-- (/api/billing/contratos) traduz a recusa apontando este arquivo.
--
-- A lista e a de INTERVALOS em lib/contrato-recorrente.ts; a auditoria
-- confere que as duas sao iguais. Mudou uma, muda a outra.
--
-- NADA MUDA NO QUE JA EXISTE
-- So se ACRESCENTAM dois valores. Antes de trocar o CHECK, confere-se que
-- nenhum contrato tem intervalo fora da lista nova (nao deveria: o CHECK
-- antigo nao deixava) e, se tiver, a migracao para e diz quais -- em vez de
-- falhar no meio da troca com a mensagem crua do Postgres.
--
-- E A FATURA DE CADA SEMANA?
-- `invoices.competencia` (o periodo da fatura) e um DATE, e o indice unico
-- invoices_plano_competencia_key (plan_id, competencia) segura UMA fatura por
-- contrato e periodo. No mensal a competencia e o dia 1 do mes; no semanal e
-- no quinzenal e a DATA da cobranca (competenciaDoPeriodo, em
-- lib/contrato-unico.ts) -- com o dia 1 do mes, a segunda sexta-feira bateria
-- na primeira e nao sairia fatura, e no debito o pagamento da segunda semana
-- seria tomado pelo da primeira. O indice nao muda: ele ja e por data.
--
-- Idempotente. Nao cria tabela (a da conferencia e TEMPORARIA, dentro de
-- `execute`), nao define funcao e nao atribui variavel por consulta -- o SQL
-- Editor nao tem o que reescrever.

-- == Antes de trocar: nada pode ficar de fora ===============================
do $$
begin
  if exists (select 1 from public.payment_plans
              where billing_interval not in ('weekly', 'biweekly', 'monthly', 'quarterly', 'annual')) then
    raise exception 'ha contrato com intervalo fora da lista nova: %. Acerte esses contratos antes de rodar de novo.',
      (select string_agg(distinct billing_interval, ', ' order by billing_interval)
         from public.payment_plans
        where billing_interval not in ('weekly', 'biweekly', 'monthly', 'quarterly', 'annual'));
  end if;
end $$;

-- == A troca ===============================================================
alter table public.payment_plans
  drop constraint if exists payment_plans_billing_interval_check;
alter table public.payment_plans
  add constraint payment_plans_billing_interval_check
  check (billing_interval in ('weekly', 'biweekly', 'monthly', 'quarterly', 'annual'));

comment on column public.payment_plans.billing_interval is
  'De quanto em quanto tempo o contrato cobra: weekly (7 dias), biweekly (14 dias), monthly, quarterly, annual. No semanal e no quinzenal a regua anda em dias a partir de start_date (o dia da semana do inicio) e due_day nao e usado.';
comment on column public.payment_plans.monthly_amount is
  'O VALOR DE CADA COBRANCA (num trimestral, o do trimestre; num semanal, o da semana): soma dos itens menos o desconto, recalculada no banco (salvar_itens_do_plano). A receita mensal equivalente traz para o mes: x 52 / 12 no semanal, x 26 / 12 no quinzenal, / 3 no trimestral, / 12 no anual.';

-- == Conferencia ===========================================================
-- O CHECK de verdade, copiado para uma tabela TEMPORARIA de uma coluna (o
-- mesmo jeito de sql/caixa-origens-v1.sql): ler o texto do CHECK nao prova
-- nada, e inserir em payment_plans dependeria de colunas que a conferencia
-- nao conhece. Os cinco intervalos tem de caber e um inventado tem de ser
-- recusado -- um CHECK que aceita tudo tambem "deixa o semanal passar".
do $$
begin
  if not exists (
    select 1 from pg_constraint
     where conname = 'payment_plans_billing_interval_check'
       and conrelid = 'public.payment_plans'::regclass)
  then
    raise exception 'o CHECK de billing_interval nao foi recriado';
  end if;

  execute format('create temp table _conferir_intervalo (billing_interval text, constraint c %s)',
    (select pg_get_constraintdef(oid) from pg_constraint
      where conname = 'payment_plans_billing_interval_check'
        and conrelid = 'public.payment_plans'::regclass));
  insert into _conferir_intervalo (billing_interval)
    values ('weekly'), ('biweekly'), ('monthly'), ('quarterly'), ('annual');
  begin
    insert into _conferir_intervalo (billing_interval) values ('daily');
    raise exception 'o CHECK aceitou um intervalo que nao existe (daily)';
  exception when check_violation then
    null;
  end;
  drop table _conferir_intervalo;

  raise notice 'payment_plans.billing_interval: weekly, biweekly, monthly, quarterly e annual cabem; daily e recusado';
end $$;

-- Como estao os contratos hoje (parcelamento fora: ele tem o intervalo dele)
select billing_interval, collection_method, status, count(*) as contratos
  from public.payment_plans
 where kind is distinct from 'installment'
 group by billing_interval, collection_method, status
 order by billing_interval, collection_method, status;
