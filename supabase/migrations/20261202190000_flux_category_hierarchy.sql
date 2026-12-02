-- Fase 3: catálogo fixo e hierárquico de categorias.
-- A aplicação fornece o catálogo; o usuário não cria categorias livres.
alter table public.flux_categories
  add column if not exists parent_id uuid references public.flux_categories(id) on delete restrict,
  add column if not exists slug text,
  add column if not exists is_system boolean not null default true,
  add column if not exists sort_order integer not null default 0;

create index if not exists flux_categories_parent_id_idx on public.flux_categories(parent_id);
create index if not exists flux_categories_user_kind_order_idx on public.flux_categories(user_id, kind, sort_order, name);

comment on table public.flux_categories is 'Catálogo fixo e hierárquico do Fluxo; a classificação de itens de cupom será adicionada em fase futura.';
