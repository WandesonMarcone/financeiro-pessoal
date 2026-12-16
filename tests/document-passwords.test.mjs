import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DOCUMENT_PASSWORD_LIMITS,
  PDF_PASSWORD_REQUIRED_MESSAGE,
  cleanPasswordLabel,
  isValidDocumentPassword,
  isValidPasswordLabel,
  orderPasswordCandidates,
  passwordLabelKey,
  passwordVariants,
  planUnlockAttempts,
} from '../src/documentPasswords.ts';
import { documentPasswordsSummary } from '../src/configuracoes.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => readFileSync(join(root, path), 'utf8');

// CPF fictício de teste (nunca um CPF real).
const FAKE_CPF_DIGITS = '12345678909';
const FAKE_CPF_FORMATTED = '123.456.789-09';

test('rótulo: limpa espaços, limita tamanho e chave ignora acento/caixa', () => {
  assert.equal(cleanPasswordLabel('  Fatura   cartão  '), 'Fatura cartão');
  assert.equal(passwordLabelKey('Fatura Cartão'), passwordLabelKey('fatura cartao'));
  assert.equal(isValidPasswordLabel('Boleto'), true);
  assert.equal(isValidPasswordLabel('x'), false);
  assert.equal(isValidPasswordLabel(''), false);
  assert.equal(isValidDocumentPassword('abc'), true);
  assert.equal(isValidDocumentPassword(''), false);
  assert.equal(isValidDocumentPassword('a'.repeat(129)), false);
});

test('variantes: senha comum só como digitada, sem inventar variação', () => {
  assert.deepEqual(passwordVariants('minha-senha'), ['minha-senha']);
  assert.deepEqual(passwordVariants('123456'), ['123456']);
});

test('variantes: CPF gera dígitos, formatado, primeiros 5 e 3', () => {
  assert.deepEqual(passwordVariants(FAKE_CPF_DIGITS), [
    FAKE_CPF_DIGITS,
    FAKE_CPF_FORMATTED,
    '12345',
    '123',
  ]);
  // Digitado formatado: a forma digitada vai primeiro.
  assert.deepEqual(passwordVariants(FAKE_CPF_FORMATTED), [
    FAKE_CPF_FORMATTED,
    FAKE_CPF_DIGITS,
    '12345',
    '123',
  ]);
});

test('ordem: rótulo do tipo/instituição primeiro, ninguém fica de fora', () => {
  const candidates = [
    { id: '1', label: 'Conta de luz' },
    { id: '2', label: 'Fatura cartão' },
    { id: '3', label: 'Boleto' },
  ];
  const ordered = orderPasswordCandidates(candidates, {
    documentType: 'invoice',
    institution: 'Banco Exemplo',
    fileName: 'fatura.pdf',
  });
  assert.equal(ordered[0].label, 'Fatura cartão');
  assert.equal(ordered.length, 3);

  const byInstitution = orderPasswordCandidates(
    [
      { id: '1', label: 'Fatura cartão' },
      { id: '2', label: 'Cemig' },
    ],
    { documentType: 'bill', institution: 'Cemig', fileName: 'conta.pdf' },
  );
  assert.equal(byInstitution[0].label, 'Cemig');
});

test('tentativas: achata senha × variante, sem repetir e com teto', () => {
  const attempts = planUnlockAttempts(
    [
      { id: '1', label: 'Fatura cartão', password: FAKE_CPF_DIGITS },
      { id: '2', label: 'Boleto', password: FAKE_CPF_FORMATTED },
    ],
    { documentType: 'invoice' },
  );
  // As variantes dos dois rótulos são as mesmas: tentadas uma vez só.
  assert.deepEqual(attempts.map((item) => item.attempt), [
    FAKE_CPF_DIGITS,
    FAKE_CPF_FORMATTED,
    '12345',
    '123',
  ]);

  const many = Array.from({ length: 20 }, (_, i) => ({
    id: String(i),
    label: `Tipo ${i}`,
    password: `senha-${i}`,
  }));
  assert.equal(
    planUnlockAttempts(many, {}).length,
    Math.min(20, DOCUMENT_PASSWORD_LIMITS.maxUnlockAttempts),
  );
});

test('resumo da seção nunca mostra valor, só contagem', () => {
  assert.equal(documentPasswordsSummary(null), 'Consultando…');
  assert.equal(documentPasswordsSummary(0), 'Nenhuma senha salva ainda');
  assert.equal(documentPasswordsSummary(1), '1 senha salva');
  assert.equal(documentPasswordsSummary(3), '3 senhas salvas');
  assert.match(PDF_PASSWORD_REQUIRED_MESSAGE, /Senhas de documentos/);
});

test('limites e variantes iguais no app e na edge function', () => {
  const edge = read('supabase/functions/document-passwords/index.ts');
  for (const value of [
    DOCUMENT_PASSWORD_LIMITS.maxPasswordsPerUser,
    DOCUMENT_PASSWORD_LIMITS.maxLabelLength,
    DOCUMENT_PASSWORD_LIMITS.maxPasswordLength,
    DOCUMENT_PASSWORD_LIMITS.maxUnlockAttempts,
    DOCUMENT_PASSWORD_LIMITS.maxPages,
  ]) {
    assert.ok(edge.includes(String(value)), `edge sem limite ${value}`);
  }
  assert.ok(edge.includes('20 * 1024 * 1024'));
  assert.ok(edge.includes('digits.slice(0, 5)'));
  assert.ok(edge.includes('digits.slice(0, 3)'));
  // Cifragem reusando o secret já cadastrado, sem secret novo.
  assert.ok(edge.includes('EMAIL_TOKEN_ENCRYPTION_KEY'));
  assert.ok(edge.includes('AES-GCM'));
});

test('edge nunca devolve senha/ciphertext nem registra valor em log', () => {
  const edge = read('supabase/functions/document-passwords/index.ts');
  // list/save selecionam só rótulo e datas.
  assert.ok(edge.includes('.select("id, label, created_at, updated_at")'));
  // Nenhum json(...) carrega password_ciphertext.
  assert.ok(!/json\([^)]*password_ciphertext/.test(edge));
  // Log só com código genérico, sem payload/senha interpolados.
  const consoleLines = edge.split('\n').filter((line) => line.includes('console.'));
  assert.ok(consoleLines.every((line) => !/payload|password_ciphertext|\$\{/.test(line)));
  // JWT conferido dentro e documento do próprio usuário.
  assert.ok(edge.includes('requireUser'));
  assert.ok(edge.includes('.eq("user_id", userId)'));
});

test('senha não entra no backup', () => {
  const backup = read('src/backup.ts');
  const fluxData = read('src/fluxData.ts');
  assert.ok(!backup.includes('flux_document_passwords'));
  assert.ok(!backup.includes('password_ciphertext'));
  // fetchBackupData lê tabelas explícitas; a de senhas não está lá.
  const fetchBlock = fluxData.slice(
    fluxData.indexOf('fetchBackupData'),
    fluxData.indexOf('exportBackup'),
  );
  assert.ok(!fetchBlock.includes('flux_document_passwords'));
});

test('mupdf abre PDF protegido de teste com variante de CPF e extrai texto', async () => {
  const mupdf = await import('mupdf');
  const doc = new mupdf.PDFDocument();
  const resources = doc.newDictionary();
  const fonts = doc.newDictionary();
  fonts.put('F1', doc.addSimpleFont(new mupdf.Font('Helvetica')));
  resources.put('Font', fonts);
  const page = doc.addPage(
    [0, 0, 595, 842],
    0,
    resources,
    'BT /F1 24 Tf 72 720 Td (Fatura teste vencimento 10/01) Tj ET',
  );
  doc.insertPage(-1, page);
  // Banco fictício que protege com os primeiros 5 dígitos do CPF.
  const encrypted = doc.saveToBuffer(
    'encrypt=aes-256,user-password=12345,owner-password=dono-teste',
  ).asUint8Array();
  doc.destroy();

  const opened = mupdf.Document.openDocument(encrypted, 'application/pdf');
  assert.equal(opened.needsPassword(), true);
  const attempts = planUnlockAttempts(
    [{ id: '1', label: 'Fatura cartão', password: FAKE_CPF_DIGITS }],
    { documentType: 'invoice' },
  ).map((item) => item.attempt);
  let unlocked = false;
  for (const attempt of attempts) {
    if (opened.authenticatePassword(attempt) > 0) { unlocked = true; break; }
  }
  assert.equal(unlocked, true);
  const text = opened.loadPage(0).toStructuredText().asText();
  assert.match(text, /Fatura teste/);
  opened.destroy();

  // Senha errada não abre.
  const locked = mupdf.Document.openDocument(encrypted, 'application/pdf');
  assert.equal(locked.authenticatePassword('senha-errada'), 0);
  locked.destroy();
});
