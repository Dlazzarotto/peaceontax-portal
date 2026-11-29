-- sql/lancamentos-ano-fiscal-v1.sql
-- Todo lancamento com data tem `fiscal_year` -- o ano da data.
--
-- O QUE ACONTECIA
-- O seletor de ano do Banking filtra por bank_transactions.fiscal_year, e a
-- tela abre no ano corrente. O lancamento MANUAL (/api/bookkeeping/
-- manual-entry) era gravado sem fiscal_year -- o unico caminho que nao
-- gravava; as importacoes sempre gravaram ("sem isso o lancamento fica fora
-- do ano", diz o comentario delas). Sem ano, ele nao aparecia em aba nenhuma
-- nem nos cartoes das contas, a nao ser com "Todos os anos" no seletor --
-- enquanto o P&L e o Balanco, que filtram pela DATA, o contavam. A contagem
-- do ano da central e do excedente de transacoes tambem o deixava de fora.
-- Achado ao abrir o detalhe de "Transactions Awaiting Review" do Balanco
-- (lib/balanco-detalhe.ts), que diz onde cada lancamento aparece no Banking.
--
-- O conserto e nos dois lados:
--   codigo -- o lancamento manual grava fiscal_year (o ano da data);
--   banco  -- esta migracao preenche o ano de quem ficou sem ele.
--
-- So toca linha com fiscal_year NULO e data preenchida; ano gravado nunca e
-- trocado. O ano DIFERENTE da data (se houver) so e LISTADO no fim, para
-- decidir: o sistema sempre derivou o ano da data, mas trocar um ano gravado
-- muda em que ano o Banking mostra o lancamento -- e quem decide e gente.
-- Idempotente: na segunda rodada nao ha o que preencher. Nao cria tabela e
-- nao atribui variavel por consulta.

update public.bank_transactions
   set fiscal_year = extract(year from tx_date::date)::int
 where fiscal_year is null
   and tx_date is not null;

-- == Conferencia ===========================================================
do $$
begin
  if exists (select 1 from public.bank_transactions where fiscal_year is null and tx_date is not null) then
    raise exception 'ainda ha lancamento com data e sem fiscal_year';
  end if;
  raise notice 'bank_transactions: todo lancamento com data tem fiscal_year';
end $$;

-- Para conferir de olho: o que ficou sem ano (so sem data) e o ano diferente
-- da data, por cliente. A segunda linha nao e corrigida aqui (ver o cabecalho).
select 'sem data (e sem ano)' as situacao, null::text as client_id, count(*) as lancamentos
  from public.bank_transactions
 where fiscal_year is null and tx_date is null
union all
select 'ano diferente da data', client_id::text, count(*)
  from public.bank_transactions
 where tx_date is not null and fiscal_year::text <> extract(year from tx_date::date)::int::text
 group by client_id
 order by situacao, lancamentos desc;
