import assert from 'node:assert/strict';
import test from 'node:test';
import {
  aliasFromDbRow,
  aliasToDbRow,
  normalizeAlias,
} from '../src/aliases.ts';

// Schema real de public.flux_document_aliases (produção, 11/12/2026):
// alias / alias_normalized / canonical_name / document_type, unique
// (user_id, alias_normalized). Não há raw_description nem installment_*.

test('normalizeAlias: minúsculas, sem acentos, espaços colapsados', () => {
  assert.equal(normalizeAlias('CEMIG  Distribuição'), 'cemig distribuicao');
  assert.equal(normalizeAlias('  Água   e Esgoto\tCOPASA '), 'agua e esgoto copasa');
  assert.equal(normalizeAlias('cemig distribuicao'), 'cemig distribuicao');
  // Variações da mesma descrição caem na mesma chave do unique.
  assert.equal(
    normalizeAlias('CEMIG DISTRIBUIÇÃO'),
    normalizeAlias('cemig  distribuicao'),
  );
});

test('aliasToDbRow grava nas colunas reais da tabela', () => {
  const row = aliasToDbRow({
    user_id: 'user-1',
    raw_description: 'CEMIG DISTRIBUIÇÃO',
    alias: 'Energia (Cemig)',
  });
  assert.deepEqual(row, {
    user_id: 'user-1',
    alias: 'CEMIG DISTRIBUIÇÃO',
    alias_normalized: 'cemig distribuicao',
    canonical_name: 'Energia (Cemig)',
    document_type: null,
  });
  assert.equal('raw_description' in row, false);
  assert.equal('installment_current' in row, false);
});

test('ida e volta: interno -> banco -> interno preserva o apelido', () => {
  const original = {
    user_id: 'user-1',
    raw_description: 'PIX RECEBIDO JOÃO',
    alias: 'Pix do João',
  };
  const back = aliasFromDbRow({ id: 'alias-9', ...aliasToDbRow(original) });
  assert.deepEqual(back, { id: 'alias-9', ...original });
});

test('aliasFromDbRow lê uma linha como a de produção', () => {
  const alias = aliasFromDbRow({
    id: 'alias-1',
    user_id: 'user-1',
    alias: 'CEMIG DISTRIBUICAO',
    alias_normalized: 'cemig distribuicao',
    canonical_name: 'Energia (Cemig)',
    document_type: 'bill',
  });
  assert.deepEqual(alias, {
    id: 'alias-1',
    user_id: 'user-1',
    raw_description: 'CEMIG DISTRIBUICAO',
    alias: 'Energia (Cemig)',
  });
});
