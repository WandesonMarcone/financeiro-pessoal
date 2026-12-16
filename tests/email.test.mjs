import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_EMAIL_TERMS,
  EMAIL_LIMITS,
  clampWindowDays,
  emailDedupeKey,
  gmailSearchQuery,
  isSupportedAttachment,
  maskEmail,
  matchedTerms,
  normalizeTerms,
  outlookSearchQuery,
  parseTermsInput,
  planEmailSync,
} from '../src/email.ts';
import { createBackup, serializeBackup } from '../src/backup.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const now = new Date('2026-12-16T12:00:00Z');
const message = (overrides = {}) => ({
  messageId: 'm1',
  subject: 'Sua fatura chegou',
  sender: 'Banco <fatura@banco.example>',
  snippet: 'Vencimento em breve',
  receivedAt: '2026-12-15T10:00:00Z',
  attachments: [{
    attachmentId: 'a1', fileName: 'fatura.pdf',
    mimeType: 'application/pdf', sizeBytes: 100_000,
  }],
  ...overrides,
});

test('termos: limpa duplicados, curtos e longos; vazio volta ao padrão', () => {
  assert.deepEqual(normalizeTerms([' Fatura ', 'fatura', 'x', 'boleto']),
    ['Fatura', 'boleto']);
  assert.deepEqual(normalizeTerms([]), DEFAULT_EMAIL_TERMS);
  assert.deepEqual(normalizeTerms(null), DEFAULT_EMAIL_TERMS);
  assert.deepEqual(parseTermsInput('fatura, boleto; conta\nfatura'),
    ['fatura', 'boleto', 'conta']);
  assert.equal(normalizeTerms(Array.from({ length: 30 }, (_, i) => `termo${i}`)).length,
    EMAIL_LIMITS.maxTerms);
});

test('janela: padrão 30, trava entre 1 e 90', () => {
  assert.equal(clampWindowDays(undefined), 30);
  assert.equal(clampWindowDays(0), 30);
  assert.equal(clampWindowDays(7), 7);
  assert.equal(clampWindowDays(365), 90);
});

test('termo casa sem diferenciar acento/caixa', () => {
  assert.deepEqual(matchedTerms(['COBRANCA do mês'], ['cobrança']), ['cobrança']);
  assert.deepEqual(matchedTerms(['promoções'], DEFAULT_EMAIL_TERMS), []);
});

test('anexo suportado: PDF/imagem, tamanho e inline', () => {
  assert.equal(isSupportedAttachment({ attachmentId: '1', fileName: 'a.pdf', mimeType: 'application/pdf', sizeBytes: 10 }), true);
  assert.equal(isSupportedAttachment({ attachmentId: '1', fileName: 'a.pdf', mimeType: 'application/octet-stream', sizeBytes: 10 }), true);
  assert.equal(isSupportedAttachment({ attachmentId: '1', fileName: 'a.zip', mimeType: 'application/zip', sizeBytes: 10 }), false);
  assert.equal(isSupportedAttachment({ attachmentId: '1', fileName: 'logo.png', mimeType: 'image/png', sizeBytes: 10, isInline: true }), false);
  assert.equal(isSupportedAttachment({
    attachmentId: '1', fileName: 'grande.pdf', mimeType: 'application/pdf',
    sizeBytes: EMAIL_LIMITS.maxAttachmentBytes + 1,
  }), false);
});

test('plano: importa com termo, pula sem termo e fora da janela', () => {
  const plan = planEmailSync('gmail', [
    message(),
    message({ messageId: 'm2', subject: 'Promoção', sender: 'loja@x', snippet: 'ofertas',
      attachments: [{ attachmentId: 'a2', fileName: 'foto.png', mimeType: 'image/png', sizeBytes: 1000 }] }),
    message({ messageId: 'm3', receivedAt: '2026-10-01T10:00:00Z' }),
  ], [], DEFAULT_EMAIL_TERMS, 30, now);
  assert.equal(plan.accepted.length, 1);
  assert.equal(plan.accepted[0].dedupeKey, 'gmail:m1:a1');
  assert.equal(plan.skippedNoTerm, 2);
});

test('plano: dedupe contra já importado e dentro da rodada', () => {
  const existing = [emailDedupeKey('outlook', 'm1', 'a1')];
  const plan = planEmailSync('outlook', [message(), message()], existing,
    DEFAULT_EMAIL_TERMS, 30, now);
  assert.equal(plan.accepted.length, 0);
  assert.equal(plan.duplicates, 2);
});

test('plano: tetos de anexos e bytes por rodada', () => {
  const many = Array.from({ length: 30 }, (_, i) => message({
    messageId: `m${i}`,
    attachments: [{
      attachmentId: `a${i}`, fileName: 'fatura.pdf',
      mimeType: 'application/pdf', sizeBytes: 1024,
    }],
  }));
  const plan = planEmailSync('gmail', many, [], DEFAULT_EMAIL_TERMS, 30, now);
  assert.equal(plan.accepted.length, EMAIL_LIMITS.maxAttachmentsPerSync);
  assert.equal(plan.skippedLimit, 10);
});

test('consultas dos provedores são somente leitura e com janela/termos', () => {
  assert.match(gmailSearchQuery(['fatura', 'nota fiscal'], 30),
    /newer_than:30d has:attachment \(fatura OR "nota fiscal"\)/);
  assert.match(outlookSearchQuery(['boleto'], 7, now),
    /received>=2026-12-09 AND hasattachment:true AND \("boleto"\)/);
});

test('e-mail mascarado para exibição', () => {
  assert.equal(maskEmail('wandeson@gmail.com'), 'wa•••@gmail.com');
  assert.equal(maskEmail(null), 'conta conectada');
});

test('backup nunca leva conexão/token nem ids da caixa postal', () => {
  const backup = createBackup({
    accounts: [], categories: [], creditCards: [], recurring: [],
    transactions: [], aliases: [],
    documents: [{
      id: 'doc1', user_id: 'u1', source: 'gmail', file_name: 'fatura.pdf',
      sender: 'Banco', subject: 'Fatura', status: 'pending',
      email_connection_id: 'conn1', email_message_id: 'msg1',
      email_attachment_id: 'att1', storage_path: 'u1/email/gmail/fatura.pdf',
    }],
  }, '2026-12-16T12:00:00Z');
  const text = serializeBackup(backup);
  assert.ok(!text.includes('conn1'));
  assert.ok(!text.includes('msg1'));
  assert.ok(!text.includes('att1'));
  assert.ok(!text.includes('storage_path'));
  assert.ok(text.includes('fatura.pdf'));
  assert.ok(!('emailConnections' in backup.data));
});

test('edge function: escopos somente leitura e nenhuma escrita na caixa postal', () => {
  const edge = readFileSync(
    join(root, 'supabase/functions/email-documents/index.ts'), 'utf8');
  assert.ok(edge.includes('gmail.readonly'));
  assert.ok(edge.includes('Mail.Read'));
  assert.ok(edge.includes('offline_access'));
  // Nada de apagar/marcar lido/mover mensagem nos provedores.
  assert.ok(!/method:\s*"(PATCH|PUT|DELETE)"/.test(edge));
  assert.ok(!edge.includes('isRead'));
  assert.ok(!edge.includes('gmail.modify'));
  assert.ok(!edge.includes('Mail.ReadWrite'));
  // Limites do servidor iguais aos da lógica pura.
  assert.ok(edge.includes(`maxMessagesPerSync: ${EMAIL_LIMITS.maxMessagesPerSync}`));
  assert.ok(edge.includes(`maxAttachmentsPerSync: ${EMAIL_LIMITS.maxAttachmentsPerSync}`));
  // Token cifrado e state de uso único.
  assert.ok(edge.includes('AES-GCM'));
  assert.ok(edge.includes('flux_email_tokens'));
  assert.ok(edge.includes('code_challenge_method'));
});
