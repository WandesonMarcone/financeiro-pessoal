// Integração de e-mail (Gmail/Outlook) para buscar documentos.
//
// Regras puras, sem rede e sem Supabase: filtro de mensagens/anexos,
// dedupe, janela e limites da sincronização. A edge function
// supabase/functions/email-documents/index.ts repete os mesmos limites
// no servidor (ela não pode importar daqui); se mudar um limite, mude
// nos dois lugares — tests/email.test.mjs confere os valores-chave.
//
// Princípio: somente leitura. Nada aqui apaga, marca como lido ou
// altera a caixa postal, e documento vindo de e-mail entra pendente
// de revisão — nunca vira lançamento sem confirmação do usuário.

export type EmailProvider = 'gmail' | 'outlook';

export const EMAIL_PROVIDERS: EmailProvider[] = ['gmail', 'outlook'];

export const providerLabel = (provider: EmailProvider) =>
  provider === 'gmail' ? 'Gmail' : 'Outlook';

/** Termos padrão de busca (editáveis na tela, por conexão). */
export const DEFAULT_EMAIL_TERMS = [
  'fatura',
  'boleto',
  'conta',
  'vencimento',
  'extrato',
  'comprovante',
  'nota fiscal',
  'cobrança',
];

export const EMAIL_LIMITS = {
  /** Janela padrão de busca, em dias. */
  defaultWindowDays: 30,
  minWindowDays: 1,
  maxWindowDays: 90,
  /** Máximo de mensagens examinadas por rodada. */
  maxMessagesPerSync: 50,
  /** Máximo de anexos importados por rodada. */
  maxAttachmentsPerSync: 20,
  /** Tamanho máximo de um anexo (o pipeline de análise aceita 20 MB). */
  maxAttachmentBytes: 10 * 1024 * 1024,
  /** Soma máxima dos anexos de uma rodada. */
  maxTotalBytesPerSync: 50 * 1024 * 1024,
  maxTerms: 20,
  minTermLength: 2,
  maxTermLength: 60,
} as const;

/** Tipos de anexo que o pipeline de documentos sabe revisar. */
export const SUPPORTED_ATTACHMENT_MIME_TYPES = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
] as const;

const SUPPORTED_EXTENSIONS = ['.pdf', '.jpg', '.jpeg', '.png', '.webp'];

export const normalizeText = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

/**
 * Limpa a lista de termos digitada pelo usuário: remove vazios,
 * duplicados (sem diferenciar acento/caixa), termos curtos ou longos
 * demais e corta no máximo permitido. Lista vazia volta ao padrão —
 * buscar sem termo nenhum traria a caixa postal inteira.
 */
export function normalizeTerms(terms: string[] | null | undefined): string[] {
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const raw of terms ?? []) {
    const term = String(raw ?? '').replace(/\s+/g, ' ').trim();
    if (term.length < EMAIL_LIMITS.minTermLength) continue;
    if (term.length > EMAIL_LIMITS.maxTermLength) continue;
    const key = normalizeText(term);
    if (seen.has(key)) continue;
    seen.add(key);
    cleaned.push(term);
    if (cleaned.length >= EMAIL_LIMITS.maxTerms) break;
  }
  return cleaned.length ? cleaned : [...DEFAULT_EMAIL_TERMS];
}

/** Termos a partir do texto da tela (separados por vírgula ou quebra). */
export function parseTermsInput(text: string): string[] {
  return normalizeTerms(String(text ?? '').split(/[,\n;]+/));
}

export const termsToInput = (terms: string[]) => terms.join(', ');

export function clampWindowDays(value: unknown): number {
  const days = Math.trunc(Number(value));
  if (!Number.isFinite(days) || days <= 0) return EMAIL_LIMITS.defaultWindowDays;
  return Math.min(
    EMAIL_LIMITS.maxWindowDays,
    Math.max(EMAIL_LIMITS.minWindowDays, days),
  );
}

/** Algum termo aparece no assunto/remetente/resumo/nome do anexo? */
export function matchedTerms(
  haystacks: Array<string | null | undefined>,
  terms: string[],
): string[] {
  const text = normalizeText(haystacks.filter(Boolean).join(' \n '));
  if (!text) return [];
  return normalizeTerms(terms).filter((term) =>
    text.includes(normalizeText(term)),
  );
}

export type EmailAttachmentCandidate = {
  attachmentId: string;
  fileName: string;
  mimeType: string | null;
  sizeBytes: number | null;
  isInline?: boolean;
};

export type EmailMessageCandidate = {
  messageId: string;
  subject: string | null;
  sender: string | null;
  snippet: string | null;
  receivedAt: string | null;
  attachments: EmailAttachmentCandidate[];
};

export function isSupportedAttachment(
  attachment: EmailAttachmentCandidate,
): boolean {
  if (attachment.isInline) return false;
  const mime = (attachment.mimeType ?? '').toLowerCase().split(';')[0].trim();
  const name = attachment.fileName.toLowerCase();
  const mimeOk = (SUPPORTED_ATTACHMENT_MIME_TYPES as readonly string[]).includes(mime);
  const extensionOk = SUPPORTED_EXTENSIONS.some((ext) => name.endsWith(ext));
  // Alguns remetentes mandam octet-stream com nome .pdf; a extensão
  // salva. MIME conhecido e fora da lista (zip, docx) nunca entra.
  if (!mimeOk && !(extensionOk && (mime === '' || mime === 'application/octet-stream'))) {
    return false;
  }
  if (!extensionOk && !mimeOk) return false;
  const size = attachment.sizeBytes;
  if (size !== null && size !== undefined && size > EMAIL_LIMITS.maxAttachmentBytes) {
    return false;
  }
  return true;
}

/** Chave de dedupe: mesmo anexo da mesma mensagem nunca entra 2x. */
export const emailDedupeKey = (
  provider: EmailProvider,
  messageId: string,
  attachmentId: string,
) => `${provider}:${messageId}:${attachmentId}`;

export type PlannedEmailDocument = {
  message: EmailMessageCandidate;
  attachment: EmailAttachmentCandidate;
  dedupeKey: string;
  termsMatched: string[];
};

export type EmailSyncPlan = {
  accepted: PlannedEmailDocument[];
  duplicates: number;
  skippedNoTerm: number;
  skippedUnsupported: number;
  skippedLimit: number;
  messagesExamined: number;
};

/**
 * Decide, sem rede, o que uma rodada importaria: mensagem precisa de
 * termo conhecido, anexo precisa ser PDF/imagem dentro do tamanho,
 * duplicado (já importado antes) não entra de novo e os tetos da
 * rodada são respeitados. A edge function aplica o mesmo plano antes
 * de baixar qualquer anexo.
 */
export function planEmailSync(
  provider: EmailProvider,
  messages: EmailMessageCandidate[],
  existingDedupeKeys: Iterable<string>,
  terms: string[],
  windowDays: number,
  now: Date = new Date(),
): EmailSyncPlan {
  const cleanTerms = normalizeTerms(terms);
  const days = clampWindowDays(windowDays);
  const cutoff = now.getTime() - days * 24 * 60 * 60 * 1000;
  const existing = new Set(existingDedupeKeys);
  const plan: EmailSyncPlan = {
    accepted: [],
    duplicates: 0,
    skippedNoTerm: 0,
    skippedUnsupported: 0,
    skippedLimit: 0,
    messagesExamined: 0,
  };
  let totalBytes = 0;

  for (const message of messages.slice(0, EMAIL_LIMITS.maxMessagesPerSync)) {
    plan.messagesExamined += 1;
    if (message.receivedAt) {
      const received = Date.parse(message.receivedAt);
      if (Number.isFinite(received) && received < cutoff) {
        plan.skippedNoTerm += 1;
        continue;
      }
    }
    const messageTerms = matchedTerms(
      [message.subject, message.sender, message.snippet],
      cleanTerms,
    );
    for (const attachment of message.attachments) {
      const termsMatched = messageTerms.length
        ? messageTerms
        : matchedTerms([attachment.fileName], cleanTerms);
      if (!termsMatched.length) {
        plan.skippedNoTerm += 1;
        continue;
      }
      if (!isSupportedAttachment(attachment)) {
        plan.skippedUnsupported += 1;
        continue;
      }
      const dedupeKey = emailDedupeKey(provider, message.messageId, attachment.attachmentId);
      if (existing.has(dedupeKey)) {
        plan.duplicates += 1;
        continue;
      }
      const size = attachment.sizeBytes ?? 0;
      if (
        plan.accepted.length >= EMAIL_LIMITS.maxAttachmentsPerSync ||
        totalBytes + size > EMAIL_LIMITS.maxTotalBytesPerSync
      ) {
        plan.skippedLimit += 1;
        continue;
      }
      existing.add(dedupeKey);
      totalBytes += size;
      plan.accepted.push({ message, attachment, dedupeKey, termsMatched });
    }
  }
  return plan;
}

/** Consulta do Gmail (somente leitura): janela + anexo + termos. */
export function gmailSearchQuery(terms: string[], windowDays: number): string {
  const cleanTerms = normalizeTerms(terms);
  const quoted = cleanTerms.map((term) =>
    term.includes(' ') ? `"${term.replace(/"/g, '')}"` : term.replace(/"/g, ''),
  );
  return `newer_than:${clampWindowDays(windowDays)}d has:attachment (${quoted.join(' OR ')})`;
}

/** Busca do Microsoft Graph ($search, somente leitura). */
export function outlookSearchQuery(
  terms: string[],
  windowDays: number,
  now: Date = new Date(),
): string {
  const cleanTerms = normalizeTerms(terms);
  const since = new Date(now.getTime() - clampWindowDays(windowDays) * 24 * 60 * 60 * 1000);
  const sinceKey = since.toISOString().slice(0, 10);
  const quoted = cleanTerms.map((term) => `"${term.replace(/"/g, '')}"`);
  return `received>=${sinceKey} AND hasattachment:true AND (${quoted.join(' OR ')})`;
}

/** Mascara o e-mail para exibição: wa•••@gmail.com. */
export function maskEmail(email: string | null | undefined): string {
  const raw = String(email ?? '').trim();
  const at = raw.lastIndexOf('@');
  if (at <= 0) return 'conta conectada';
  const local = raw.slice(0, at);
  const domain = raw.slice(at + 1);
  const visible = local.slice(0, Math.min(2, local.length));
  return `${visible}•••@${domain}`;
}

export type EmailConnectionStatus =
  | 'pending'
  | 'active'
  | 'needs_reconnect'
  | 'revoked'
  | 'error';

export const connectionStatusLabel = (status: string | null | undefined) =>
  ({
    active: 'Conectado (somente leitura)',
    needs_reconnect: 'Precisa reconectar',
    revoked: 'Desconectado',
    error: 'Erro na última sincronização',
    pending: 'Conexão pendente',
  })[status ?? ''] ?? 'Não conectado';
