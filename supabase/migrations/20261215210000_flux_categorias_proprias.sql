-- Categorias próprias: arquivar sem apagar o histórico.
--
-- O modelo atual já basta para criar/renomear/cor/tipo/excluir:
-- flux_categories tem name, kind ('income'|'expense'), color,
-- parent_id, slug, is_system, sort_order e unique (user_id, name,
-- kind), com RLS por usuário desde a migration inicial. O catálogo
-- do sistema é semeado pelo app (is_system); categoria própria nasce
-- is_system = false.
--
-- O que faltava é arquivar: categoria com uso não pode ser excluída
-- (apagaria o vínculo do histórico) e categoria do sistema não pode
-- ser excluída (o app semearia de volta). Arquivada some dos
-- seletores e continua nos relatórios/histórico.
--
-- Esta migration é o mínimo, idempotente e sem apagar/alterar dados:
--   1. archived_at: null = ativa; preenchido = arquivada.
--   2. is_system passa a ter default false para linhas novas fora do
--      catálogo (o app já manda o valor; o default antigo era true,
--      da época do catálogo fixo). Linhas existentes não mudam.
--   3. Índice de leitura por usuário/tipo/arquivada.
--
-- Sem esta migration aplicada, o app detecta a ausência de
-- archived_at e desativa só o arquivar com aviso — criar, renomear,
-- cor, trocar tipo (sem uso) e excluir (sem uso) já funcionam.
-- Colunas do catálogo/hierarquia só se faltarem em produção (o app já
-- as usa; schema pode divergir do repo).
alter table public.flux_categories
  add column if not exists color text,
  add column if not exists parent_id uuid references public.flux_categories(id) on delete restrict,
  add column if not exists slug text,
  add column if not exists is_system boolean not null default false,
  add column if not exists sort_order integer not null default 0,
  add column if not exists archived_at timestamptz;

alter table public.flux_categories
  alter column is_system set default false;

create index if not exists flux_categories_user_kind_archived_idx
  on public.flux_categories(user_id, kind, archived_at);

comment on table public.flux_categories is 'Categorias do Fluxo: catálogo do sistema (is_system) + categorias próprias do usuário; archived_at preenchido = arquivada (fora dos seletores, dentro do histórico).';
