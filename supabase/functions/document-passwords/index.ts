// Senhas de PDF por tipo de documento.
//
// Uma função, quatro ações (todas POST e autenticadas):
//   list    rótulos salvos (nunca o valor)
//   save    cadastra/substitui a senha de um rótulo (cifrada)
//   delete  apaga a senha de um rótulo
//   unlock  abre o PDF protegido de um documento do usuário com as
//           senhas salvas e devolve texto/imagens para a análise
//
// Segurança:
// - Senha guardada CIFRADA (AES-GCM) em flux_document_passwords,
//   tabela sem políticas para o cliente: só a service role daqui
//   acessa. Reusa o secret EMAIL_TOKEN_ENCRYPTION_KEY (base64 de 32
//   bytes, já cadastrado para os tokens de e-mail) para não exigir
//   secret novo; o nome é histórico, a chave é a mesma do servidor.
// - O valor da senha NUNCA volta ao cliente, nunca aparece em log
//   nem em mensagem de erro. O desbloqueio acontece aqui dentro: o
//   cliente recebe só o texto/imagens extraídos do documento dele.
// - JWT do usuário conferido aqui dentro em todas as ações; o
//   documento do unlock precisa ser do próprio usuário.
// - Tentativas com teto (senha × variante) e variantes automáticas
//   só quando a senha salva parece CPF (11 dígitos): como digitada,
//   só dígitos, formatado, primeiros 5 e primeiros 3 dígitos.
//
// Deploy: supabase functions deploy document-passwords
// (Verify JWT pode ficar LIGADO: nenhuma ação é pública.)
// Secrets: EMAIL_TOKEN_ENCRYPTION_KEY (já existe). Nenhum novo.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import * as mupdf from "npm:mupdf@1.28.6";

const cors = {
  "Access-Control-Allow-Origin": "https://wandesonmarcone.github.io",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Content-Type": "application/json",
};
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: cors });

// Limites iguais aos de src/documentPasswords.ts (a função não
// importa do app); tests/document-passwords.test.mjs confere.
const LIMITS = {
  maxPasswordsPerUser: 20,
  minLabelLength: 2,
  maxLabelLength: 60,
  maxPasswordLength: 128,
  maxUnlockAttempts: 30,
  maxPages: 3,
  maxPdfBytes: 20 * 1024 * 1024,
};
const BUCKET = "flux-financial-documents";
const PDF_PASSWORD_REQUIRED_MESSAGE =
  "PDF protegido — cadastre a senha em Configurações → Senhas de documentos e reanalise. O documento ficou pendente, nada foi lançado.";

// ---------------------------------------------------------------------------
// Ambiente, clientes e criptografia (mesmo padrão de email-documents)
// ---------------------------------------------------------------------------

const env = (name: string) => Deno.env.get(name)?.trim() || null;
const supabaseUrl = () => env("SUPABASE_URL")!;

const serviceClient = () =>
  createClient(supabaseUrl(), env("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

async function requireUser(req: Request) {
  const authorization = req.headers.get("Authorization");
  if (!authorization) return null;
  const keys = JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") ?? "{}");
  const client = createClient(
    supabaseUrl(),
    keys.default ?? Deno.env.get("SUPABASE_ANON_KEY")!,
    { global: { headers: { Authorization: authorization } } },
  );
  const { data: { user }, error } = await client.auth.getUser();
  return error || !user ? null : user;
}

const b64urlEncode = (bytes: Uint8Array) => {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
};
const b64urlDecode = (value: string) => {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") +
    "=".repeat((4 - (value.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
};
const base64Encode = (bytes: Uint8Array) => {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
};

async function encryptionKey() {
  const raw = env("EMAIL_TOKEN_ENCRYPTION_KEY");
  if (!raw) throw new Error("not_configured");
  const bytes = b64urlDecode(raw.replace(/\s/g, ""));
  if (bytes.length !== 32) throw new Error("not_configured");
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}

async function encryptText(plain: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await encryptionKey(),
    new TextEncoder().encode(plain),
  );
  return `${b64urlEncode(iv)}.${b64urlEncode(new Uint8Array(cipher))}`;
}

async function decryptText(payload: string) {
  const [ivPart, cipherPart] = payload.split(".");
  if (!ivPart || !cipherPart) throw new Error("decrypt_failed");
  const plain = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: b64urlDecode(ivPart) },
    await encryptionKey(),
    b64urlDecode(cipherPart),
  );
  return new TextDecoder().decode(plain);
}

// ---------------------------------------------------------------------------
// Regras puras repetidas do app (rótulo, variantes, ordem)
// ---------------------------------------------------------------------------

const normalizeText = (value: string) =>
  value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

const cleanLabel = (label: unknown) =>
  String(label ?? "").replace(/\s+/g, " ").trim().slice(0, LIMITS.maxLabelLength);

function passwordVariants(password: string): string[] {
  const variants: string[] = [];
  const push = (value: string) => {
    if (value && !variants.includes(value)) variants.push(value);
  };
  push(password);
  const digits = password.replace(/\D/g, "");
  const looksLikeCpf = digits.length === 11 && /^[\d.\-\s]+$/.test(password.trim());
  if (looksLikeCpf) {
    push(digits);
    push(`${digits.slice(0, 3)}.${digits.slice(3, 6)}.${digits.slice(6, 9)}-${digits.slice(9)}`);
    push(digits.slice(0, 5));
    push(digits.slice(0, 3));
  }
  return variants;
}

const TYPE_KEYWORDS: Record<string, string[]> = {
  invoice: ["fatura", "cartao", "credito"],
  bill: ["conta", "boleto", "luz", "agua", "energia", "gas", "internet", "telefone"],
  statement: ["extrato", "banco", "bancario"],
  proof: ["contracheque", "salario", "holerite", "folha"],
  receipt: ["comprovante", "recibo"],
};

type Candidate = { id: string; label: string; password: string };
type Hint = {
  documentType?: string | null;
  institution?: string | null;
  fileName?: string | null;
  subject?: string | null;
  sender?: string | null;
};

function planAttempts(candidates: Candidate[], hint: Hint): string[] {
  const haystack = normalizeText(
    [hint.institution, hint.fileName, hint.subject, hint.sender].filter(Boolean).join(" "),
  );
  const typeWords = TYPE_KEYWORDS[hint.documentType ?? ""] ?? [];
  const score = (candidate: Candidate) => {
    const label = normalizeText(candidate.label);
    let points = 0;
    if (label && haystack.includes(label)) points += 4;
    for (const word of label.split(" ")) {
      if (word.length >= 3 && haystack.includes(word)) points += 1;
    }
    if (typeWords.some((word) => label.includes(word))) points += 2;
    return points;
  };
  const ordered = candidates
    .map((candidate, index) => ({ candidate, index, points: score(candidate) }))
    .sort((a, b) => b.points - a.points || a.index - b.index)
    .map((item) => item.candidate);
  const attempts: string[] = [];
  const seen = new Set<string>();
  for (const candidate of ordered) {
    for (const attempt of passwordVariants(candidate.password)) {
      if (seen.has(attempt)) continue;
      seen.add(attempt);
      attempts.push(attempt);
      if (attempts.length >= LIMITS.maxUnlockAttempts) return attempts;
    }
  }
  return attempts;
}

// ---------------------------------------------------------------------------
// Ações: listar, salvar, excluir
// ---------------------------------------------------------------------------

const migrationMissing = (error: unknown) => {
  const code = (error as { code?: string } | null)?.code;
  const message = String((error as { message?: string } | null)?.message ?? "");
  return code === "42P01" || code === "PGRST205" || /does not exist|schema cache/i.test(message);
};

async function actionList(userId: string) {
  const service = serviceClient();
  const { data, error } = await service.from("flux_document_passwords")
    .select("id, label, created_at, updated_at")
    .eq("user_id", userId)
    .order("created_at", { ascending: true });
  if (error) {
    if (migrationMissing(error)) {
      return json({
        configured: Boolean(env("EMAIL_TOKEN_ENCRYPTION_KEY")),
        migration_applied: false,
        passwords: [],
      });
    }
    throw error;
  }
  return json({
    configured: Boolean(env("EMAIL_TOKEN_ENCRYPTION_KEY")),
    migration_applied: true,
    // Só rótulo e datas: o valor nunca sai daqui.
    passwords: (data ?? []).map((row) => ({ ...row, saved: true })),
  });
}

async function actionSave(userId: string, payload: { label?: unknown; password?: unknown }) {
  const label = cleanLabel(payload.label);
  const password = payload.password;
  if (label.length < LIMITS.minLabelLength) {
    return json({ error: "Dê um nome/tipo para a senha (ex.: Fatura cartão).", code: "invalid_label" }, 400);
  }
  if (typeof password !== "string" || password.length < 1 || password.length > LIMITS.maxPasswordLength) {
    return json({ error: "Senha inválida.", code: "invalid_password" }, 400);
  }
  if (!env("EMAIL_TOKEN_ENCRYPTION_KEY")) {
    return json({ error: "Senhas de documentos aguardando configuração no servidor.", code: "not_configured" }, 409);
  }
  const service = serviceClient();
  const labelNormalized = normalizeText(label);
  const { data: existing, error: listError } = await service
    .from("flux_document_passwords")
    .select("id, label_normalized")
    .eq("user_id", userId);
  if (listError) {
    if (migrationMissing(listError)) {
      return json({ error: "Falta aplicar a migration das senhas de documentos no Supabase.", code: "migration_missing" }, 409);
    }
    throw listError;
  }
  const isNew = !(existing ?? []).some((row) => row.label_normalized === labelNormalized);
  if (isNew && (existing ?? []).length >= LIMITS.maxPasswordsPerUser) {
    return json({
      error: `Limite de ${LIMITS.maxPasswordsPerUser} senhas salvas. Exclua uma para cadastrar outra.`,
      code: "too_many_passwords",
    }, 409);
  }
  const nowIso = new Date().toISOString();
  const { data, error } = await service.from("flux_document_passwords")
    .upsert({
      user_id: userId,
      label,
      label_normalized: labelNormalized,
      password_ciphertext: await encryptText(password),
      updated_at: nowIso,
    }, { onConflict: "user_id,label_normalized" })
    .select("id, label, created_at, updated_at")
    .single();
  if (error) throw error;
  return json({ password: { ...data, saved: true }, replaced: !isNew });
}

async function actionDelete(userId: string, payload: { id?: unknown }) {
  if (typeof payload.id !== "string" || !payload.id) {
    return json({ error: "Senha não informada.", code: "invalid_id" }, 400);
  }
  const service = serviceClient();
  const { error } = await service.from("flux_document_passwords")
    .delete()
    .eq("id", payload.id)
    .eq("user_id", userId);
  if (error) {
    if (migrationMissing(error)) {
      return json({ error: "Falta aplicar a migration das senhas de documentos no Supabase.", code: "migration_missing" }, 409);
    }
    throw error;
  }
  return json({ deleted: true });
}

// ---------------------------------------------------------------------------
// Desbloqueio: abre o PDF no servidor e extrai texto/imagens
// ---------------------------------------------------------------------------

function extractPdfInput(doc: InstanceType<typeof mupdf.Document>) {
  const pageCount = Math.min(doc.countPages(), LIMITS.maxPages);
  const texts: string[] = [];
  for (let index = 0; index < pageCount; index += 1) {
    const page = doc.loadPage(index);
    texts.push(page.toStructuredText().asText());
    page.destroy();
  }
  const extractedText = texts.join("\n").replace(/\s+/g, " ").trim().slice(0, 200_000);
  const pageImages: Array<{ page: number; data_url: string }> = [];
  if (extractedText.length < 120) {
    for (let index = 0; index < pageCount; index += 1) {
      const page = doc.loadPage(index);
      const bounds = page.getBounds();
      const width = Math.max(1, bounds[2] - bounds[0]);
      const scale = Math.min(2, 1600 / width);
      const pixmap = page.toPixmap(
        mupdf.Matrix.scale(scale, scale),
        mupdf.ColorSpace.DeviceRGB,
        false,
      );
      const jpeg = pixmap.asJPEG(78);
      pixmap.destroy();
      page.destroy();
      const dataUrl = `data:image/jpeg;base64,${base64Encode(jpeg)}`;
      // Mesmo teto que analyze-document aceita por imagem.
      if (dataUrl.length <= 3_000_000) {
        pageImages.push({ page: index + 1, data_url: dataUrl });
      }
    }
  }
  return { extracted_text: extractedText, page_images: pageImages };
}

async function actionUnlock(userId: string, payload: { document_id?: unknown }) {
  if (typeof payload.document_id !== "string" || !payload.document_id) {
    return json({ error: "Documento não informado.", code: "invalid_document" }, 400);
  }
  const service = serviceClient();
  const { data: document, error: documentError } = await service
    .from("flux_documents")
    .select("id, user_id, file_name, mime_type, storage_path, document_type, institution, subject, sender")
    .eq("id", payload.document_id)
    .eq("user_id", userId)
    .maybeSingle();
  if (documentError || !document?.storage_path) {
    return json({ error: "Documento não encontrado.", code: "document_not_found" }, 404);
  }
  const isPdf = (document.mime_type ?? "").includes("pdf")
    || String(document.file_name ?? "").toLowerCase().endsWith(".pdf");
  if (!isPdf) {
    return json({ error: "Este documento não é um PDF.", code: "not_pdf" }, 422);
  }
  const { data: blob, error: downloadError } = await service.storage
    .from(BUCKET)
    .download(document.storage_path);
  if (downloadError || !blob) {
    return json({ error: "Não foi possível ler o arquivo privado.", code: "file_unreadable" }, 502);
  }
  if (blob.size > LIMITS.maxPdfBytes) {
    return json({ error: "Arquivo grande demais para análise (limite de 20 MB).", code: "file_too_large" }, 413);
  }
  const bytes = new Uint8Array(await blob.arrayBuffer());

  let doc: InstanceType<typeof mupdf.Document>;
  try {
    doc = mupdf.Document.openDocument(bytes, "application/pdf");
  } catch {
    return json({ error: "Não foi possível abrir este PDF.", code: "pdf_unreadable" }, 422);
  }
  try {
    if (!doc.needsPassword()) {
      return json({ protected: false, unlocked: true, ...extractPdfInput(doc) });
    }
    const { data: rows, error: rowsError } = await service
      .from("flux_document_passwords")
      .select("id, label, password_ciphertext")
      .eq("user_id", userId)
      .order("created_at", { ascending: true });
    if (rowsError) {
      if (migrationMissing(rowsError)) {
        return json({ error: PDF_PASSWORD_REQUIRED_MESSAGE, code: "pdf_password_required" }, 422);
      }
      throw rowsError;
    }
    const candidates: Candidate[] = [];
    for (const row of rows ?? []) {
      try {
        candidates.push({
          id: row.id,
          label: row.label,
          password: await decryptText(row.password_ciphertext),
        });
      } catch {
        // Senha ilegível (chave trocada) é ignorada, sem vazar detalhe.
      }
    }
    const attempts = planAttempts(candidates, {
      documentType: document.document_type,
      institution: document.institution,
      fileName: document.file_name,
      subject: document.subject,
      sender: document.sender,
    });
    for (const attempt of attempts) {
      // authenticatePassword: 0 = senha errada; >0 = abriu.
      if (doc.authenticatePassword(attempt) > 0) {
        return json({ protected: true, unlocked: true, ...extractPdfInput(doc) });
      }
    }
    return json({ error: PDF_PASSWORD_REQUIRED_MESSAGE, code: "pdf_password_required" }, 422);
  } finally {
    doc.destroy();
  }
}

// ---------------------------------------------------------------------------

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Método não permitido." }, 405);
  const user = await requireUser(req);
  if (!user) return json({ error: "Sessão inválida." }, 401);
  const payload = await req.json().catch(() => null) as {
    action?: unknown; label?: unknown; password?: unknown;
    id?: unknown; document_id?: unknown;
  } | null;
  if (!payload || typeof payload.action !== "string") {
    return json({ error: "Ação não informada." }, 400);
  }
  try {
    if (payload.action === "list") return await actionList(user.id);
    if (payload.action === "save") return await actionSave(user.id, payload);
    if (payload.action === "delete") return await actionDelete(user.id, payload);
    if (payload.action === "unlock") return await actionUnlock(user.id, payload);
    return json({ error: "Ação não suportada." }, 400);
  } catch (error) {
    // Detalhe só no log do servidor, sem valor de senha; a resposta
    // não expõe erro interno.
    console.error(
      "document-passwords failed",
      error instanceof Error && error.message === "not_configured"
        ? "not_configured"
        : "unknown",
    );
    return json({ error: "Não foi possível concluir a ação de senhas de documentos.", code: "document_passwords_failed" }, 502);
  }
});
