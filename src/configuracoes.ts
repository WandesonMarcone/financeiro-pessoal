// Configurações enxutas: lógica pura dos resumos de uma linha do menu
// e da busca de categorias (sem DOM, sem Supabase).
//
// A aba Configurações virou uma lista curta de itens tocáveis; cada item
// mostra um resumo honesto do estado atual e só abre a seção tocada.

export type SettingsSectionKey =
  | 'accounts'
  | 'categories'
  | 'recurring'
  | 'email'
  | 'document-passwords'
  | 'backup'
  | 'install'
  | 'integrations';

const plural = (count: number, singular: string, pluralForm: string) =>
  `${count} ${count === 1 ? singular : pluralForm}`;

/** "2 contas, 1 cartão" / "Nenhuma conta ou cartão ainda". */
export function accountsSummary(accounts: number, cards: number): string {
  if (accounts === 0 && cards === 0) return 'Nenhuma conta ou cartão ainda';
  const parts: string[] = [];
  if (accounts > 0) parts.push(plural(accounts, 'conta', 'contas'));
  if (cards > 0) parts.push(plural(cards, 'cartão', 'cartões'));
  return parts.join(', ');
}

/** "55 categorias" / "50 categorias · 5 arquivadas". */
export function categoriesSummary(active: number, archived: number): string {
  const base = plural(active, 'categoria', 'categorias');
  return archived > 0 ? `${base} · ${plural(archived, 'arquivada', 'arquivadas')}` : base;
}

/** "3 recorrências" / "Nenhuma recorrência ainda". */
export function recurringSummary(count: number): string {
  return count === 0 ? 'Nenhuma recorrência ainda' : plural(count, 'recorrência', 'recorrências');
}

export type EmailSummaryConnection = { provider: string; status: string };

/**
 * Resumo da seção E-mail a partir das conexões conhecidas.
 * Sem status consultado ainda, não inventa: "Consultando…".
 */
export function emailSummary(
  connections: EmailSummaryConnection[] | null,
  pendingReview = 0,
): string {
  if (connections === null) return 'Consultando…';
  const label = (provider: string) => (provider === 'gmail' ? 'Gmail' : 'Outlook');
  const connected = connections.filter(item => item.status === 'active');
  const needsReconnect = connections.filter(
    item => item.status === 'needs_reconnect' || item.status === 'error',
  );
  let base: string;
  if (connected.length > 0) {
    base = connected.map(item => `${label(item.provider)} conectado`).join(' · ');
  } else if (needsReconnect.length > 0) {
    base = needsReconnect.map(item => `${label(item.provider)} precisa reconectar`).join(' · ');
  } else {
    base = 'Não conectado';
  }
  return pendingReview > 0
    ? `${base} · ${plural(pendingReview, 'documento aguardando revisão', 'documentos aguardando revisão')}`
    : base;
}

/**
 * Resumo da seção Senhas de documentos. Sem status consultado ainda,
 * não inventa: "Consultando…". Nunca mostra valor de senha.
 */
export function documentPasswordsSummary(count: number | null): string {
  if (count === null) return 'Consultando…';
  if (count === 0) return 'Nenhuma senha salva ainda';
  return plural(count, 'senha salva', 'senhas salvas');
}

/** Retorno do OAuth (?email_connected= / ?email_error=) abre direto o E-mail. */
export function initialSettingsSection(search: string): SettingsSectionKey | null {
  const params = new URLSearchParams(search.replace(/^\?/, ''));
  return params.has('email_connected') || params.has('email_error') ? 'email' : null;
}

/** Normaliza para busca: sem acento, minúsculas, espaços colapsados. */
export function normalizeSearchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Busca de categoria ignora acento/caixa; busca vazia mostra tudo. */
export function matchesCategorySearch(name: string, query: string): boolean {
  const needle = normalizeSearchText(query);
  if (!needle) return true;
  return normalizeSearchText(name).includes(needle);
}
