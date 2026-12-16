import assert from 'node:assert/strict';
import test from 'node:test';
import {
  accountsSummary,
  categoriesSummary,
  emailSummary,
  initialSettingsSection,
  matchesCategorySearch,
  recurringSummary,
} from '../src/configuracoes.ts';

test('accountsSummary resume contas e cartões sem inventar', () => {
  assert.equal(accountsSummary(2, 1), '2 contas, 1 cartão');
  assert.equal(accountsSummary(1, 0), '1 conta');
  assert.equal(accountsSummary(0, 2), '2 cartões');
  assert.equal(accountsSummary(0, 0), 'Nenhuma conta ou cartão ainda');
});

test('categoriesSummary separa ativas de arquivadas', () => {
  assert.equal(categoriesSummary(55, 0), '55 categorias');
  assert.equal(categoriesSummary(50, 5), '50 categorias · 5 arquivadas');
  assert.equal(categoriesSummary(1, 1), '1 categoria · 1 arquivada');
});

test('recurringSummary cobre zero e plural', () => {
  assert.equal(recurringSummary(0), 'Nenhuma recorrência ainda');
  assert.equal(recurringSummary(1), '1 recorrência');
  assert.equal(recurringSummary(3), '3 recorrências');
});

test('emailSummary mostra conectado, reconectar e pendentes', () => {
  assert.equal(emailSummary(null), 'Consultando…');
  assert.equal(emailSummary([]), 'Não conectado');
  assert.equal(emailSummary([{ provider: 'gmail', status: 'active' }]), 'Gmail conectado');
  assert.equal(
    emailSummary([
      { provider: 'gmail', status: 'active' },
      { provider: 'outlook', status: 'active' },
    ], 2),
    'Gmail conectado · Outlook conectado · 2 documentos aguardando revisão',
  );
  assert.equal(
    emailSummary([{ provider: 'gmail', status: 'needs_reconnect' }]),
    'Gmail precisa reconectar',
  );
  assert.equal(emailSummary([{ provider: 'gmail', status: 'revoked' }]), 'Não conectado');
});

test('initialSettingsSection abre o E-mail no retorno do OAuth', () => {
  assert.equal(initialSettingsSection('?email_connected=gmail'), 'email');
  assert.equal(initialSettingsSection('?email_error=consent_denied'), 'email');
  assert.equal(initialSettingsSection(''), null);
  assert.equal(initialSettingsSection('?outra=coisa'), null);
});

test('matchesCategorySearch ignora acento e caixa', () => {
  assert.equal(matchesCategorySearch('Alimentação', 'alimentacao'), true);
  assert.equal(matchesCategorySearch('Alimentação', 'ALIM'), true);
  assert.equal(matchesCategorySearch('Transporte', 'alimentacao'), false);
  assert.equal(matchesCategorySearch('Transporte', ''), true);
  assert.equal(matchesCategorySearch('Transporte', '  '), true);
});
