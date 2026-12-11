// Apelidos de documentos: mapeamento entre o formato interno do app/backup
// (raw_description -> alias de exibição) e o schema real da tabela
// public.flux_document_aliases em produção, verificado em 11/12/2026:
//   alias            = descrição bruta como veio no documento
//   alias_normalized = descrição bruta normalizada (chave do unique)
//   canonical_name   = nome de exibição escolhido pelo usuário
//   document_type    = tipo do documento (opcional, hoje não usado)
// Não existem colunas raw_description nem installment_* na tabela.
// Lógica pura, sem rede; testada em tests/aliases.test.mjs.

/** Formato interno do app e do arquivo de backup. */
export type FluxAlias = {
  id?: string;
  user_id: string;
  raw_description: string;
  alias: string;
};

/** Linha como está gravada em public.flux_document_aliases. */
export type FluxAliasDbRow = {
  id?: string;
  user_id: string;
  alias: string;
  alias_normalized: string;
  canonical_name: string;
  document_type: string | null;
};

/**
 * Normalização da descrição bruta para a chave única
 * (user_id, alias_normalized): minúsculas, sem acentos e com os espaços
 * colapsados, para "CEMIG  Distribuição" e "cemig distribuicao" caírem
 * no mesmo apelido.
 */
export function normalizeAlias(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** Interno -> banco (insert/upsert com onConflict 'user_id,alias_normalized'). */
export function aliasToDbRow(alias: FluxAlias): FluxAliasDbRow {
  return {
    user_id: alias.user_id,
    alias: alias.raw_description,
    alias_normalized: normalizeAlias(alias.raw_description),
    canonical_name: alias.alias,
    document_type: null,
  };
}

/** Banco -> interno (leitura e retorno do upsert). */
export function aliasFromDbRow(row: FluxAliasDbRow): FluxAlias {
  return {
    id: row.id,
    user_id: row.user_id,
    raw_description: row.alias,
    alias: row.canonical_name,
  };
}
