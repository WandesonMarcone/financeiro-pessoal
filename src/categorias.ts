// Categorias próprias do Fluxo. Lógica pura, sem rede: quem chama
// (main.tsx/fluxData.ts) busca e grava no Supabase; aqui só as regras
// que protegem o histórico. Testado em tests/categorias-pwa.test.mjs.
//
// Modelo real de public.flux_categories: id, user_id, name,
// kind ('income'|'expense'), color, parent_id, slug, is_system,
// sort_order e unique (user_id, name, kind). O catálogo do sistema é
// semeado pelo app (is_system); categoria própria nasce is_system=false.
// Arquivar depende da migration 20261215210000 (archived_at): sem ela,
// criar/renomear/cor/tipo/excluir funcionam e só o arquivar fica
// desligado com aviso — nunca fingimos que arquivou.
//
// Regras de ouro:
// - nome duplicado no mesmo tipo é recusado sem diferenciar acento,
//   caixa ou espaços ("Alimentação" = "alimentacao");
// - trocar o tipo (receita <-> despesa) só sem nenhum lançamento ou
//   recorrente usando, senão o histórico mudaria de lado nos totais;
// - excluir de verdade só categoria própria, sem uso e sem filhas;
//   com uso, o caminho é arquivar (some dos seletores, continua nos
//   relatórios e no histórico). Categoria do sistema nunca é
//   excluída: o app semearia de volta; arquivar é o jeito de sumir
//   com ela dos seletores.

import { normalizeAlias } from './aliases.ts';

export type CategoryKind = 'income' | 'expense';

export type CategoryLike = {
  id?: string;
  name: string;
  kind: CategoryKind;
  parent_id?: string | null;
  color?: string | null;
  is_system?: boolean;
  sort_order?: number;
  archived_at?: string | null;
};

/** Paleta fechada de cores (a coluna color já existe no banco). */
export const CATEGORY_COLORS: Array<{ value: string; label: string }> = [
  { value: '#276653', label: 'Verde' },
  { value: '#5da464', label: 'Verde claro' },
  { value: '#c97e57', label: 'Terracota' },
  { value: '#d9a441', label: 'Mostarda' },
  { value: '#4a6fa5', label: 'Azul' },
  { value: '#7a5ea8', label: 'Roxo' },
  { value: '#b5546d', label: 'Rosa escuro' },
  { value: '#6b7c74', label: 'Cinza esverdeado' },
];

export const isPaletteColor = (color: string | null | undefined): boolean =>
  color == null || color === '' || CATEGORY_COLORS.some((item) => item.value === color);

/** Chave de comparação de nome: sem acento/caixa, espaços colapsados. */
export const normalizeCategoryName = (name: string): string => normalizeAlias(name);

/** Slug estável a partir do nome (sem acento, com hífens). */
export const categorySlug = (name: string): string =>
  normalizeCategoryName(name).replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

export const isArchivedCategory = (category: CategoryLike): boolean =>
  Boolean(category.archived_at);

/**
 * Outra categoria com o mesmo nome normalizado e o mesmo tipo.
 * Arquivada conta: criar de novo por cima esconderia o histórico —
 * o certo é reativar a arquivada.
 */
export function findDuplicateCategory<T extends CategoryLike>(
  categories: T[],
  input: { name: string; kind: CategoryKind; excludeId?: string | null },
): T | null {
  const key = normalizeCategoryName(input.name);
  if (!key) return null;
  return categories.find((item) =>
    item.id !== input.excludeId
    && item.kind === input.kind
    && normalizeCategoryName(item.name) === key) ?? null;
}

/** Valida nome/tipo/cor; devolve a mensagem de erro ou null se ok. */
export function validateCategoryInput(
  categories: CategoryLike[],
  input: {
    name: string;
    kind: CategoryKind;
    color?: string | null;
    excludeId?: string | null;
  },
): string | null {
  const name = input.name.trim();
  if (!name) return 'Informe o nome da categoria.';
  if (name.length > 60) return 'Nome muito longo: use no máximo 60 caracteres.';
  if (input.kind !== 'income' && input.kind !== 'expense') {
    return 'Tipo de categoria inválido.';
  }
  if (!isPaletteColor(input.color)) {
    return 'Escolha uma cor da paleta (ou nenhuma).';
  }
  const duplicate = findDuplicateCategory(categories, {
    name, kind: input.kind, excludeId: input.excludeId,
  });
  if (duplicate) {
    return isArchivedCategory(duplicate)
      ? `Já existe uma categoria ${input.kind === 'income' ? 'de receita' : 'de despesa'} arquivada chamada "${duplicate.name}". Reative ela em vez de criar outra, para o histórico continuar junto.`
      : `Já existe uma categoria ${input.kind === 'income' ? 'de receita' : 'de despesa'} chamada "${duplicate.name}" (acentos e maiúsculas não diferenciam).`;
  }
  return null;
}

export type CategoryUsage = {
  transactions: number;
  recurring: number;
  documents: number;
  children: number;
  total: number;
};

/**
 * Uso visível a partir das linhas que a tela já tem. A conferência
 * definitiva antes de excluir/trocar tipo é no banco
 * (countCategoryUsage em fluxData.ts), porque a tela não carrega
 * ocorrência descartada nem documento.
 */
export function categoryUsage(
  categoryId: string | null | undefined,
  transactions: Array<{ categoryId?: string | null; category_id?: string | null }>,
  recurring: Array<{ category_id?: string | null }> = [],
  categories: CategoryLike[] = [],
): CategoryUsage {
  if (!categoryId) {
    return { transactions: 0, recurring: 0, documents: 0, children: 0, total: 0 };
  }
  const txCount = transactions.filter(
    (row) => (row.categoryId ?? row.category_id) === categoryId,
  ).length;
  const recurringCount = recurring.filter((row) => row.category_id === categoryId).length;
  const children = categories.filter((item) => item.parent_id === categoryId).length;
  return {
    transactions: txCount,
    recurring: recurringCount,
    documents: 0,
    children,
    total: txCount + recurringCount + children,
  };
}

/** Trocar receita<->despesa só sem uso: com uso, o histórico viraria. */
export function kindChangeBlock(
  category: CategoryLike,
  nextKind: CategoryKind,
  usage: CategoryUsage,
): string | null {
  if (category.kind === nextKind) return null;
  if (usage.transactions > 0 || usage.recurring > 0 || usage.documents > 0) {
    return `"${category.name}" já tem ${usage.transactions + usage.recurring + usage.documents} uso(s) e não pode trocar de tipo, senão o histórico mudaria de lado nos totais. Crie uma categoria nova no outro tipo e arquive esta se não quiser mais usar.`;
  }
  if (usage.children > 0) {
    return `"${category.name}" tem subcategorias e não pode trocar de tipo sozinha. Mova ou arquive as subcategorias primeiro.`;
  }
  return null;
}

/**
 * Excluir de verdade só categoria própria, sem uso e sem filhas.
 * Devolve o motivo do bloqueio ou null se pode excluir.
 */
export function deleteCategoryBlock(
  category: CategoryLike,
  usage: CategoryUsage,
): string | null {
  if (category.is_system) {
    return `"${category.name}" é do catálogo do Fluxo e não é excluída (o app a traria de volta). Arquive para ela sumir dos seletores; o histórico continua.`;
  }
  if (usage.children > 0) {
    return `"${category.name}" tem ${usage.children} subcategoria(s). Exclua ou mova as subcategorias primeiro.`;
  }
  if (usage.transactions > 0 || usage.recurring > 0 || usage.documents > 0) {
    return `"${category.name}" já foi usada e não pode ser excluída sem apagar o vínculo do histórico. Arquive: ela some dos seletores e continua nos relatórios.`;
  }
  return null;
}

const byOrderThenName = (a: CategoryLike, b: CategoryLike) =>
  (a.sort_order ?? 0) - (b.sort_order ?? 0)
  || a.name.localeCompare(b.name, 'pt-BR');

/**
 * Categorias que podem ser ESCOLHIDAS num formulário: do tipo pedido,
 * não arquivadas, na ordem do catálogo. `includeId` mantém a categoria
 * atual de um lançamento em edição mesmo arquivada, para editar sem
 * perder o vínculo. Relatórios/histórico NÃO usam isto: lá a
 * arquivada continua aparecendo pelo rótulo do lançamento.
 */
export function selectableCategories<T extends CategoryLike>(
  categories: T[],
  kind: CategoryKind,
  includeId?: string | null,
): T[] {
  return categories
    .filter((item) => item.kind === kind
      && (!isArchivedCategory(item) || (includeId != null && item.id === includeId)))
    .sort(byOrderThenName);
}

/** Rótulo com a mãe ("Moradia · Energia"); arquivada ganha sufixo. */
export function categoryDisplayLabel(
  category: CategoryLike | null | undefined,
  categories: CategoryLike[],
  options: { markArchived?: boolean } = {},
): string {
  if (!category) return 'Sem categoria';
  const parent = categories.find((item) => item.id === category.parent_id);
  const base = parent ? `${parent.name} · ${category.name}` : category.name;
  return options.markArchived && isArchivedCategory(category)
    ? `${base} (arquivada)`
    : base;
}
