// Senhas de PDF por tipo de documento.
//
// Regras puras, sem rede e sem Supabase: validação do rótulo, variantes
// automáticas quando a senha parece um CPF e ordem das tentativas de
// desbloqueio. A edge function
// supabase/functions/document-passwords/index.ts repete os mesmos
// limites e variantes no servidor (ela não pode importar daqui); se
// mudar um limite, mude nos dois lugares —
// tests/document-passwords.test.mjs confere os valores-chave.
//
// Princípio: a senha é digitada uma vez em Configurações, guardada
// CIFRADA no servidor (tabela sem acesso do cliente) e usada só lá
// dentro para abrir o PDF protegido. Ela nunca volta para o app,
// nunca aparece na tela depois de salva, nunca entra no backup e
// nunca é registrada em log.

export const DOCUMENT_PASSWORD_LIMITS = {
  /** Máximo de senhas salvas por usuário (uma por tipo/rótulo). */
  maxPasswordsPerUser: 20,
  minLabelLength: 2,
  maxLabelLength: 60,
  minPasswordLength: 1,
  maxPasswordLength: 128,
  /** Teto de tentativas (senha × variante) por desbloqueio. */
  maxUnlockAttempts: 30,
  /** Páginas lidas no desbloqueio (mesmo teto da análise). */
  maxPages: 3,
  /** PDF maior que isso não é tentado (mesmo teto da análise). */
  maxPdfBytes: 20 * 1024 * 1024,
} as const;

/** Rótulos sugeridos na tela (o usuário pode escrever o dele). */
export const DOCUMENT_PASSWORD_LABEL_SUGGESTIONS = [
  'Fatura cartão',
  'Conta de luz',
  'Conta de água',
  'Boleto',
  'Extrato bancário',
  'Contracheque',
] as const;

const normalizeText = (value: string) =>
  value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();

/** Rótulo limpo para exibição: espaços colapsados, tamanho limitado. */
export function cleanPasswordLabel(label: unknown): string {
  return String(label ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, DOCUMENT_PASSWORD_LIMITS.maxLabelLength);
}

/** Chave do rótulo sem acento/caixa: "Fatura Cartão" = "fatura cartao". */
export const passwordLabelKey = (label: unknown) =>
  normalizeText(cleanPasswordLabel(label));

export function isValidPasswordLabel(label: unknown): boolean {
  const cleaned = cleanPasswordLabel(label);
  return cleaned.length >= DOCUMENT_PASSWORD_LIMITS.minLabelLength
    && cleaned.length <= DOCUMENT_PASSWORD_LIMITS.maxLabelLength;
}

export function isValidDocumentPassword(password: unknown): boolean {
  return typeof password === 'string'
    && password.length >= DOCUMENT_PASSWORD_LIMITS.minPasswordLength
    && password.length <= DOCUMENT_PASSWORD_LIMITS.maxPasswordLength;
}

/**
 * Variantes tentadas para uma senha salva.
 *
 * Bancos e concessionárias costumam proteger o PDF com o CPF, mas cada
 * um pede um formato: CPF completo só dígitos, CPF formatado
 * (000.000.000-00), primeiros 5 dígitos ou primeiros 3 dígitos. Se a
 * senha salva "parece CPF" (11 dígitos, com ou sem pontuação), essas
 * variantes entram na tentativa — a senha exatamente como digitada
 * sempre vai primeiro. Senha que não parece CPF é tentada só como foi
 * digitada, sem inventar variação.
 */
export function passwordVariants(password: string): string[] {
  const variants: string[] = [];
  const push = (value: string) => {
    if (value && !variants.includes(value)) variants.push(value);
  };
  push(password);
  const digits = password.replace(/\D/g, '');
  const looksLikeCpf = digits.length === 11
    && /^[\d.\-\s]+$/.test(password.trim());
  if (looksLikeCpf) {
    push(digits);
    push(`${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9)}`);
    push(digits.slice(0, 5));
    push(digits.slice(0, 3));
  }
  return variants;
}

export type DocumentPasswordCandidate = { id: string; label: string };

export type UnlockDocumentHint = {
  documentType?: string | null;
  institution?: string | null;
  fileName?: string | null;
  subject?: string | null;
  sender?: string | null;
};

/** Palavras que ligam o tipo do documento ao rótulo da senha. */
const TYPE_KEYWORDS: Record<string, string[]> = {
  invoice: ['fatura', 'cartao', 'credito'],
  bill: ['conta', 'boleto', 'luz', 'agua', 'energia', 'gas', 'internet', 'telefone'],
  statement: ['extrato', 'banco', 'bancario'],
  proof: ['contracheque', 'salario', 'holerite', 'folha'],
  receipt: ['comprovante', 'recibo'],
};

/**
 * Ordem das tentativas: primeiro a senha cujo rótulo combina com o
 * documento (instituição/remetente/assunto/arquivo ou palavras do
 * tipo), depois as demais na ordem cadastrada. Nenhuma senha fica de
 * fora — rótulo é dica de ordem, não trava.
 */
export function orderPasswordCandidates<T extends DocumentPasswordCandidate>(
  candidates: T[],
  hint: UnlockDocumentHint,
): T[] {
  const haystack = normalizeText([
    hint.institution, hint.fileName, hint.subject, hint.sender,
  ].filter(Boolean).join(' '));
  const typeWords = TYPE_KEYWORDS[hint.documentType ?? ''] ?? [];
  const score = (candidate: T) => {
    const label = passwordLabelKey(candidate.label);
    let points = 0;
    if (label && haystack.includes(label)) points += 4;
    for (const word of label.split(' ')) {
      if (word.length >= 3 && haystack.includes(word)) points += 1;
    }
    if (typeWords.some((word) => label.includes(word))) points += 2;
    return points;
  };
  return candidates
    .map((candidate, index) => ({ candidate, index, points: score(candidate) }))
    .sort((a, b) => b.points - a.points || a.index - b.index)
    .map((item) => item.candidate);
}

/**
 * Lista achatada de tentativas (senha × variante) já ordenada e com
 * teto: mesmo com muitas senhas salvas, o desbloqueio para no limite.
 */
export function planUnlockAttempts<T extends DocumentPasswordCandidate & { password: string }>(
  candidates: T[],
  hint: UnlockDocumentHint,
): Array<{ id: string; label: string; attempt: string }> {
  const attempts: Array<{ id: string; label: string; attempt: string }> = [];
  const seen = new Set<string>();
  for (const candidate of orderPasswordCandidates(candidates, hint)) {
    for (const attempt of passwordVariants(candidate.password)) {
      if (seen.has(attempt)) continue;
      seen.add(attempt);
      attempts.push({ id: candidate.id, label: candidate.label, attempt });
      if (attempts.length >= DOCUMENT_PASSWORD_LIMITS.maxUnlockAttempts) {
        return attempts;
      }
    }
  }
  return attempts;
}

/** Mensagem honesta quando nenhuma senha salva abre o PDF. */
export const PDF_PASSWORD_REQUIRED_MESSAGE =
  'PDF protegido — cadastre a senha em Configurações → Senhas de documentos e reanalise. O documento ficou pendente, nada foi lançado.';
