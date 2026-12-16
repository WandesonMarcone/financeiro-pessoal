import assert from 'node:assert/strict';
import test from 'node:test';
import { appUrl, isRecoveryReturn, recoveryErrorMessage, validateNewPassword } from '../src/senha.ts';

test('appUrl junta origem e base do GitHub Pages', () => {
  assert.equal(
    appUrl('https://wandesonmarcone.github.io', '/financeiro-pessoal/'),
    'https://wandesonmarcone.github.io/financeiro-pessoal/',
  );
  assert.equal(appUrl('https://wandesonmarcone.github.io/', 'financeiro-pessoal'), 'https://wandesonmarcone.github.io/financeiro-pessoal/');
  assert.equal(appUrl('http://localhost:5173', '/'), 'http://localhost:5173/');
  assert.equal(appUrl('http://localhost:5173', undefined), 'http://localhost:5173/');
});

test('isRecoveryReturn detecta type=recovery no hash e na query', () => {
  assert.equal(isRecoveryReturn('#access_token=x&type=recovery', ''), true);
  assert.equal(isRecoveryReturn('', '?type=recovery'), true);
  assert.equal(isRecoveryReturn('#access_token=x&type=signup', ''), false);
  assert.equal(isRecoveryReturn('', ''), false);
});

test('recoveryErrorMessage traduz link expirado e ignora URL limpa', () => {
  assert.match(recoveryErrorMessage('#error=access_denied&error_code=otp_expired', ''), /expirou ou já foi usado/);
  assert.match(recoveryErrorMessage('', '?error=server_error&error_description=Algo+falhou'), /Algo falhou/);
  assert.equal(recoveryErrorMessage('#access_token=x&type=recovery', ''), null);
  assert.equal(recoveryErrorMessage('', ''), null);
});

test('validateNewPassword exige 8+ caracteres e confirmação igual', () => {
  assert.match(validateNewPassword('curta', 'curta'), /pelo menos 8/);
  assert.match(validateNewPassword('senha-longa', 'outra-senha'), /não bate/);
  assert.equal(validateNewPassword('senha-longa', 'senha-longa'), null);
});
