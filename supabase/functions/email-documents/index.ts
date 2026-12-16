// E-mail (Gmail/Outlook) somente leitura para buscar documentos.
//
// Uma função, cinco ações:
//   status     (POST, autenticado)  o que está configurado + conexões
//   start      (POST, autenticado)  devolve a URL de consentimento OAuth
//   callback   (GET, provedor)      troca o code, guarda o refresh token
//   sync       (POST, autenticado)  "Buscar agora": anexos -> documentos
//   disconnect (POST, autenticado)  revoga (quando dá) e apaga o token
//
// Segurança:
// - Escopos somente leitura: Gmail gmail.readonly; Microsoft
//   Mail.Read + offline_access (+ openid/email p/ identificar a conta).
//   Nenhuma chamada apaga, marca como lido ou altera a caixa postal.
// - Refresh token guardado CIFRADO (AES-GCM, EMAIL_TOKEN_ENCRYPTION_KEY)
//   em flux_email_tokens, tabela sem políticas para o cliente: só a
//   service role daqui acessa. O cliente vê provedor, e-mail mascarado,
//   status e última sincronização — nunca token.
// - State anti-CSRF de uso único (só o hash no banco, 10 min) + PKCE.
// - Client ID/secret só em secrets da função, nunca no repo/cliente.
// - Documento importado nasce status 'pending' no mesmo bucket/fluxo
//   de revisão dos uploads; nunca vira lançamento sem confirmação.
//
// Deploy: supabase functions deploy email-documents --no-verify-jwt
// (o callback do provedor não traz JWT; todas as outras ações exigem
// o JWT do usuário e são conferidas aqui dentro.)
// Secrets: GOOGLE_OAUTH_CLIENT_ID/SECRET, MICROSOFT_OAUTH_CLIENT_ID/
// SECRET, EMAIL_TOKEN_ENCRYPTION_KEY (base64 de 32 bytes).
// Opcionais: MICROSOFT_OAUTH_TENANT_ID (padrão "common"), EMAIL_APP_URL.
// Passo a passo completo: docs/EMAIL_DOCUMENTOS.md.
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "https://wandesonmarcone.github.io",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Content-Type": "application/json",
};
const json = (value: unknown, status = 200) =>
  new Response(JSON.stringify(value), { status, headers: cors });

// Limites iguais aos de src/email.ts (a função não importa do app).
const LIMITS = {
  defaultWindowDays: 30,
  maxWindowDays: 90,
  maxMessagesPerSync: 50,
  maxAttachmentsPerSync: 20,
  maxAttachmentBytes: 10 * 1024 * 1024,
  maxTotalBytesPerSync: 50 * 1024 * 1024,
  maxTerms: 20,
};
const DEFAULT_TERMS = [
  "fatura", "boleto", "conta", "vencimento",
  "extrato", "comprovante", "nota fiscal", "cobrança",
];
const SUPPORTED_MIME = ["application/pdf", "image/jpeg", "image/png", "image/webp"];
const SUPPORTED_EXT = [".pdf", ".jpg", ".jpeg", ".png", ".webp"];
const BUCKET = "flux-financial-documents";
const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
const MICROSOFT_SCOPE = "offline_access openid email https://graph.microsoft.com/Mail.Read";

type Provider = "gmail" | "outlook";
const isProvider = (value: unknown): value is Provider =>
  value === "gmail" || value === "outlook";

// ---------------------------------------------------------------------------
// Ambiente e clientes
// ---------------------------------------------------------------------------

const env = (name: string) => Deno.env.get(name)?.trim() || null;
const supabaseUrl = () => env("SUPABASE_URL")!;
const redirectUri = () => `${supabaseUrl()}/functions/v1/email-documents/callback`;
const appUrl = () => {
  const configured = env("EMAIL_APP_URL");
  return configured && configured.startsWith("https://")
    ? configured
    : "https://wandesonmarcone.github.io/financeiro-pessoal/";
};

function providerConfig(provider: Provider) {
  if (provider === "gmail") {
    return {
      clientId: env("GOOGLE_OAUTH_CLIENT_ID"),
      clientSecret: env("GOOGLE_OAUTH_CLIENT_SECRET"),
      idName: "GOOGLE_OAUTH_CLIENT_ID",
      secretName: "GOOGLE_OAUTH_CLIENT_SECRET",
    };
  }
  return {
    clientId: env("MICROSOFT_OAUTH_CLIENT_ID"),
    clientSecret: env("MICROSOFT_OAUTH_CLIENT_SECRET"),
    idName: "MICROSOFT_OAUTH_CLIENT_ID",
    secretName: "MICROSOFT_OAUTH_CLIENT_SECRET",
  };
}

function missingConfig(provider: Provider): string[] {
  const config = providerConfig(provider);
  const missing: string[] = [];
  if (!config.clientId) missing.push(config.idName);
  if (!config.clientSecret) missing.push(config.secretName);
  if (!env("EMAIL_TOKEN_ENCRYPTION_KEY")) missing.push("EMAIL_TOKEN_ENCRYPTION_KEY");
  return missing;
}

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

// ---------------------------------------------------------------------------
// Criptografia e utilidades
// ---------------------------------------------------------------------------

const b64urlEncode = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
const b64urlDecode = (value: string) => {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/") +
    "=".repeat((4 - (value.length % 4)) % 4);
  return Uint8Array.from(atob(padded), (char) => char.charCodeAt(0));
};
const randomToken = (bytes = 32) => b64urlEncode(crypto.getRandomValues(new Uint8Array(bytes)));

async function sha256Hex(value: string | Uint8Array) {
  const data = typeof value === "string" ? new TextEncoder().encode(value) : value;
  const digest = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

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

const normalizeText = (value: string) =>
  value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

function normalizeTerms(terms: unknown): string[] {
  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const raw of Array.isArray(terms) ? terms : []) {
    const term = String(raw ?? "").replace(/\s+/g, " ").trim();
    if (term.length < 2 || term.length > 60) continue;
    const key = normalizeText(term);
    if (seen.has(key)) continue;
    seen.add(key);
    cleaned.push(term);
    if (cleaned.length >= LIMITS.maxTerms) break;
  }
  return cleaned.length ? cleaned : [...DEFAULT_TERMS];
}

const clampWindowDays = (value: unknown) => {
  const days = Math.trunc(Number(value));
  if (!Number.isFinite(days) || days <= 0) return LIMITS.defaultWindowDays;
  return Math.min(LIMITS.maxWindowDays, Math.max(1, days));
};

const matchedTerms = (haystacks: Array<string | null | undefined>, terms: string[]) => {
  const text = normalizeText(haystacks.filter(Boolean).join(" \n "));
  return text ? terms.filter((term) => text.includes(normalizeText(term))) : [];
};

const maskEmail = (email: string | null | undefined) => {
  const raw = String(email ?? "").trim();
  const at = raw.lastIndexOf("@");
  if (at <= 0) return "conta conectada";
  return `${raw.slice(0, Math.min(2, at))}•••@${raw.slice(at + 1)}`;
};

const safeSegment = (value: string) =>
  value.normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9._-]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 180) || "documento.pdf";

function supportedAttachment(fileName: string, mimeType: string | null, size: number | null, isInline = false) {
  if (isInline) return false;
  const mime = (mimeType ?? "").toLowerCase().split(";")[0].trim();
  const name = fileName.toLowerCase();
  const mimeOk = SUPPORTED_MIME.includes(mime);
  const extOk = SUPPORTED_EXT.some((ext) => name.endsWith(ext));
  if (!mimeOk && !(extOk && (mime === "" || mime === "application/octet-stream"))) return false;
  if (size !== null && size > LIMITS.maxAttachmentBytes) return false;
  return true;
}

const mimeFromName = (fileName: string, mimeType: string | null) => {
  const mime = (mimeType ?? "").toLowerCase().split(";")[0].trim();
  if (SUPPORTED_MIME.includes(mime)) return mime;
  const name = fileName.toLowerCase();
  if (name.endsWith(".pdf")) return "application/pdf";
  if (name.endsWith(".png")) return "image/png";
  if (name.endsWith(".webp")) return "image/webp";
  return "image/jpeg";
};

async function fetchWithTimeout(url: string, init: RequestInit = {}, ms = 20_000) {
  return fetch(url, { ...init, signal: AbortSignal.timeout(ms) });
}

class ProviderError extends Error {
  code: string;
  constructor(code: string) { super(code); this.code = code; }
}

// ---------------------------------------------------------------------------
// OAuth: start + callback
// ---------------------------------------------------------------------------

async function actionStart(userId: string, provider: Provider) {
  const missing = missingConfig(provider);
  if (missing.length) {
    return json({ error: "Integração aguardando configuração.", code: "not_configured", missing }, 409);
  }
  const service = serviceClient();
  await service.from("flux_email_oauth_states")
    .delete().eq("user_id", userId).lt("expires_at", new Date().toISOString());
  const state = randomToken(32);
  const verifier = randomToken(48);
  const challenge = b64urlEncode(new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)),
  ));
  const { error } = await service.from("flux_email_oauth_states").insert({
    state_hash: await sha256Hex(state),
    user_id: userId,
    provider,
    code_verifier_ciphertext: await encryptText(verifier),
    expires_at: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
  });
  if (error) throw new ProviderError("state_failed");

  const config = providerConfig(provider);
  const params = new URLSearchParams({
    client_id: config.clientId!,
    response_type: "code",
    redirect_uri: redirectUri(),
    state,
    code_challenge: challenge,
    code_challenge_method: "S256",
  });
  let authUrl: string;
  if (provider === "gmail") {
    params.set("scope", GMAIL_SCOPE);
    params.set("access_type", "offline");
    // consent garante refresh token também numa reconexão.
    params.set("prompt", "consent");
    params.set("include_granted_scopes", "false");
    authUrl = `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
  } else {
    params.set("scope", MICROSOFT_SCOPE);
    params.set("response_mode", "query");
    const tenant = env("MICROSOFT_OAUTH_TENANT_ID") || "common";
    authUrl = `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/authorize?${params}`;
  }
  return json({ auth_url: authUrl, provider });
}

async function exchangeCode(provider: Provider, code: string, verifier: string) {
  const config = providerConfig(provider);
  const body = new URLSearchParams({
    client_id: config.clientId!,
    client_secret: config.clientSecret!,
    code,
    code_verifier: verifier,
    grant_type: "authorization_code",
    redirect_uri: redirectUri(),
  });
  let url: string;
  if (provider === "gmail") {
    url = "https://oauth2.googleapis.com/token";
  } else {
    const tenant = env("MICROSOFT_OAUTH_TENANT_ID") || "common";
    url = `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`;
    body.set("scope", MICROSOFT_SCOPE);
  }
  const response = await fetchWithTimeout(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  if (!response.ok) throw new ProviderError("token_exchange_failed");
  return await response.json() as {
    access_token?: string; refresh_token?: string; scope?: string; id_token?: string;
  };
}

async function accountEmail(provider: Provider, accessToken: string, idToken?: string) {
  if (provider === "gmail") {
    const response = await fetchWithTimeout(
      "https://gmail.googleapis.com/gmail/v1/users/me/profile",
      { headers: { Authorization: `Bearer ${accessToken}` } },
    );
    if (!response.ok) throw new ProviderError("profile_failed");
    const profile = await response.json() as { emailAddress?: string };
    return profile.emailAddress ?? null;
  }
  // O e-mail vem do id_token emitido direto pelo endpoint da Microsoft
  // (TLS) e serve só para exibição mascarada; o vínculo é com o
  // usuário do state, nunca com esse claim.
  try {
    const payload = JSON.parse(new TextDecoder().decode(b64urlDecode((idToken ?? "").split(".")[1] ?? "")));
    return (payload.email ?? payload.preferred_username ?? null) as string | null;
  } catch {
    return null;
  }
}

const redirectToApp = (params: Record<string, string>) => {
  const url = new URL(appUrl());
  for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
  return new Response(null, { status: 302, headers: { Location: url.toString() } });
};

async function handleCallback(url: URL) {
  const state = url.searchParams.get("state") ?? "";
  const code = url.searchParams.get("code") ?? "";
  const denied = url.searchParams.get("error");
  if (!state) return redirectToApp({ email_error: "invalid_state" });
  const service = serviceClient();
  const stateHash = await sha256Hex(state);
  const { data: row } = await service.from("flux_email_oauth_states")
    .select("*").eq("state_hash", stateHash).maybeSingle();
  if (!row || row.used_at || Date.parse(row.expires_at) < Date.now()) {
    return redirectToApp({ email_error: "invalid_state" });
  }
  // Uso único: marca antes de trocar o code.
  const { data: consumed } = await service.from("flux_email_oauth_states")
    .update({ used_at: new Date().toISOString() })
    .eq("state_hash", stateHash).is("used_at", null).select("state_hash").maybeSingle();
  if (!consumed) return redirectToApp({ email_error: "invalid_state" });
  if (denied || !code) return redirectToApp({ email_error: "consent_denied" });

  const provider = row.provider as Provider;
  try {
    const verifier = await decryptText(row.code_verifier_ciphertext);
    const tokens = await exchangeCode(provider, code, verifier);
    if (!tokens.access_token || !tokens.refresh_token) {
      return redirectToApp({ email_error: "no_refresh_token" });
    }
    const email = await accountEmail(provider, tokens.access_token, tokens.id_token);
    const masked = maskEmail(email);
    const { data: connection, error: connectionError } = await service
      .from("flux_email_connections")
      .upsert({
        user_id: row.user_id,
        provider,
        email: masked,
        email_masked: masked,
        provider_account_id: email
          ? await sha256Hex(`${provider}:${email.toLowerCase()}`)
          : null,
        status: "active",
        last_error: null,
        updated_at: new Date().toISOString(),
      }, { onConflict: "user_id,provider" })
      .select("id").single();
    if (connectionError || !connection) throw new ProviderError("connection_failed");
    const { error: tokenError } = await service.from("flux_email_tokens").upsert({
      connection_id: connection.id,
      user_id: row.user_id,
      refresh_token_ciphertext: await encryptText(tokens.refresh_token),
      token_scope: tokens.scope ?? (provider === "gmail" ? GMAIL_SCOPE : MICROSOFT_SCOPE),
      updated_at: new Date().toISOString(),
    }, { onConflict: "connection_id" });
    if (tokenError) throw new ProviderError("token_store_failed");
    return redirectToApp({ email_connected: provider });
  } catch (error) {
    console.error("email callback failed", error instanceof ProviderError ? error.code : "unknown");
    return redirectToApp({ email_error: "connect_failed" });
  }
}

// ---------------------------------------------------------------------------
// Sincronização ("Buscar agora") — somente leitura
// ---------------------------------------------------------------------------

type CandidateAttachment = {
  attachmentId: string; fileName: string; mimeType: string | null;
  sizeBytes: number | null; isInline?: boolean;
};
type CandidateMessage = {
  messageId: string; subject: string | null; sender: string | null;
  snippet: string | null; receivedAt: string | null;
  attachments: CandidateAttachment[];
};

async function refreshAccessToken(provider: Provider, refreshToken: string) {
  const config = providerConfig(provider);
  const body = new URLSearchParams({
    client_id: config.clientId!,
    client_secret: config.clientSecret!,
    refresh_token: refreshToken,
    grant_type: "refresh_token",
  });
  let url: string;
  if (provider === "gmail") {
    url = "https://oauth2.googleapis.com/token";
  } else {
    const tenant = env("MICROSOFT_OAUTH_TENANT_ID") || "common";
    url = `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`;
    body.set("scope", MICROSOFT_SCOPE);
  }
  const response = await fetchWithTimeout(url, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body,
  });
  const payload = await response.json().catch(() => ({})) as {
    access_token?: string; refresh_token?: string; error?: string;
  };
  if (!response.ok || !payload.access_token) {
    throw new ProviderError(
      payload.error === "invalid_grant" ? "needs_reconnect" : "provider_unavailable",
    );
  }
  return { accessToken: payload.access_token, rotatedRefresh: payload.refresh_token ?? null };
}

// --- Gmail -----------------------------------------------------------------

type GmailPart = {
  filename?: string; mimeType?: string;
  body?: { attachmentId?: string; size?: number };
  parts?: GmailPart[];
};

function collectGmailParts(part: GmailPart | undefined, out: CandidateAttachment[]) {
  if (!part) return;
  if (part.filename && part.body?.attachmentId) {
    out.push({
      attachmentId: part.body.attachmentId,
      fileName: part.filename,
      mimeType: part.mimeType ?? null,
      sizeBytes: typeof part.body.size === "number" ? part.body.size : null,
    });
  }
  for (const child of part.parts ?? []) collectGmailParts(child, out);
}

async function listGmailMessages(accessToken: string, terms: string[], windowDays: number) {
  const quoted = terms.map((term) =>
    term.includes(" ") ? `"${term.replace(/"/g, "")}"` : term.replace(/"/g, ""));
  const query = `newer_than:${windowDays}d has:attachment (${quoted.join(" OR ")})`;
  const headers = { Authorization: `Bearer ${accessToken}` };
  const listResponse = await fetchWithTimeout(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages?maxResults=${LIMITS.maxMessagesPerSync}&q=${encodeURIComponent(query)}`,
    { headers },
  );
  if (!listResponse.ok) throw new ProviderError("provider_unavailable");
  const list = await listResponse.json() as { messages?: Array<{ id: string }> };
  const messages: CandidateMessage[] = [];
  for (const item of list.messages ?? []) {
    const response = await fetchWithTimeout(
      `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(item.id)}?format=full`,
      { headers },
    );
    if (!response.ok) continue;
    const message = await response.json() as {
      id: string; snippet?: string; internalDate?: string;
      payload?: GmailPart & { headers?: Array<{ name: string; value: string }> };
    };
    const header = (name: string) =>
      message.payload?.headers?.find((h) => h.name.toLowerCase() === name)?.value ?? null;
    const attachments: CandidateAttachment[] = [];
    collectGmailParts(message.payload, attachments);
    messages.push({
      messageId: message.id,
      subject: header("subject"),
      sender: header("from"),
      snippet: message.snippet ?? null,
      receivedAt: message.internalDate
        ? new Date(Number(message.internalDate)).toISOString()
        : null,
      attachments,
    });
  }
  return messages;
}

async function downloadGmailAttachment(accessToken: string, messageId: string, attachmentId: string) {
  const response = await fetchWithTimeout(
    `https://gmail.googleapis.com/gmail/v1/users/me/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
    30_000,
  );
  if (!response.ok) throw new ProviderError("attachment_failed");
  const payload = await response.json() as { data?: string };
  if (!payload.data) throw new ProviderError("attachment_failed");
  return b64urlDecode(payload.data);
}

// --- Outlook / Microsoft Graph ----------------------------------------------

async function listOutlookMessages(accessToken: string, terms: string[], windowDays: number) {
  const since = new Date(Date.now() - windowDays * 24 * 60 * 60 * 1000)
    .toISOString().slice(0, 10);
  const quoted = terms.map((term) => `"${term.replace(/"/g, "")}"`);
  const search = `received>=${since} AND hasattachment:true AND (${quoted.join(" OR ")})`;
  const headers = { Authorization: `Bearer ${accessToken}` };
  const select = "id,subject,from,receivedDateTime,hasAttachments,bodyPreview";
  const response = await fetchWithTimeout(
    `https://graph.microsoft.com/v1.0/me/messages?$search=${encodeURIComponent(`"${search}"`)}&$top=${LIMITS.maxMessagesPerSync}&$select=${select}`,
    { headers },
  );
  if (!response.ok) throw new ProviderError("provider_unavailable");
  const payload = await response.json() as {
    value?: Array<{
      id: string; subject?: string; receivedDateTime?: string;
      bodyPreview?: string; hasAttachments?: boolean;
      from?: { emailAddress?: { name?: string; address?: string } };
    }>;
  };
  const messages: CandidateMessage[] = [];
  for (const item of payload.value ?? []) {
    if (!item.hasAttachments) continue;
    const attResponse = await fetchWithTimeout(
      `https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(item.id)}/attachments?$select=id,name,contentType,size,isInline`,
      { headers },
    );
    if (!attResponse.ok) continue;
    const attPayload = await attResponse.json() as {
      value?: Array<{ id: string; name?: string; contentType?: string; size?: number; isInline?: boolean; "@odata.type"?: string }>;
    };
    const from = item.from?.emailAddress;
    messages.push({
      messageId: item.id,
      subject: item.subject ?? null,
      sender: from ? `${from.name ?? ""} <${from.address ?? ""}>`.trim() : null,
      snippet: item.bodyPreview ?? null,
      receivedAt: item.receivedDateTime ?? null,
      attachments: (attPayload.value ?? [])
        .filter((att) => (att["@odata.type"] ?? "").includes("fileAttachment") || att.name)
        .map((att) => ({
          attachmentId: att.id,
          fileName: att.name ?? "anexo",
          mimeType: att.contentType ?? null,
          sizeBytes: typeof att.size === "number" ? att.size : null,
          isInline: Boolean(att.isInline),
        })),
    });
  }
  return messages;
}

async function downloadOutlookAttachment(accessToken: string, messageId: string, attachmentId: string) {
  const response = await fetchWithTimeout(
    `https://graph.microsoft.com/v1.0/me/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}/$value`,
    { headers: { Authorization: `Bearer ${accessToken}` } },
    30_000,
  );
  if (!response.ok) throw new ProviderError("attachment_failed");
  return new Uint8Array(await response.arrayBuffer());
}

// --- Rodada ------------------------------------------------------------------

async function actionSync(
  userId: string,
  provider: Provider,
  payload: { terms?: unknown; window_days?: unknown },
) {
  const missing = missingConfig(provider);
  if (missing.length) {
    return json({ error: "Integração aguardando configuração.", code: "not_configured", missing }, 409);
  }
  const service = serviceClient();
  const { data: connection } = await service.from("flux_email_connections")
    .select("*").eq("user_id", userId).eq("provider", provider).maybeSingle();
  if (!connection || connection.status === "revoked") {
    return json({ error: "Conecte o e-mail antes de buscar.", code: "not_connected" }, 409);
  }
  if (connection.status === "needs_reconnect") {
    return json({ error: "A autorização expirou. Reconecte o e-mail.", code: "needs_reconnect" }, 409);
  }
  if (connection.last_sync_at && Date.now() - Date.parse(connection.last_sync_at) < 60_000) {
    return json({ error: "Busca feita há pouco. Aguarde um minuto.", code: "too_soon" }, 429);
  }
  const { data: tokenRow } = await service.from("flux_email_tokens")
    .select("refresh_token_ciphertext").eq("connection_id", connection.id).maybeSingle();
  if (!tokenRow) {
    await service.from("flux_email_connections")
      .update({ status: "needs_reconnect", last_error: "needs_reconnect", updated_at: new Date().toISOString() })
      .eq("id", connection.id);
    return json({ error: "A autorização expirou. Reconecte o e-mail.", code: "needs_reconnect" }, 409);
  }

  const terms = normalizeTerms(payload.terms ?? connection.search_terms);
  const windowDays = clampWindowDays(payload.window_days ?? connection.window_days);

  let accessToken: string;
  try {
    const refreshToken = await decryptText(tokenRow.refresh_token_ciphertext);
    const refreshed = await refreshAccessToken(provider, refreshToken);
    accessToken = refreshed.accessToken;
    if (refreshed.rotatedRefresh && refreshed.rotatedRefresh !== refreshToken) {
      await service.from("flux_email_tokens").update({
        refresh_token_ciphertext: await encryptText(refreshed.rotatedRefresh),
        updated_at: new Date().toISOString(),
      }).eq("connection_id", connection.id);
    }
  } catch (error) {
    const code = error instanceof ProviderError ? error.code : "provider_unavailable";
    if (code === "needs_reconnect") {
      await service.from("flux_email_connections").update({
        status: "needs_reconnect", last_error: code, updated_at: new Date().toISOString(),
      }).eq("id", connection.id);
      return json({ error: "A autorização expirou. Reconecte o e-mail.", code }, 409);
    }
    return json({ error: "O provedor de e-mail não respondeu. Tente de novo.", code }, 502);
  }

  let messages: CandidateMessage[];
  try {
    messages = provider === "gmail"
      ? await listGmailMessages(accessToken, terms, windowDays)
      : await listOutlookMessages(accessToken, terms, windowDays);
  } catch {
    return json({ error: "O provedor de e-mail não respondeu. Tente de novo.", code: "provider_unavailable" }, 502);
  }

  const cutoff = Date.now() - windowDays * 24 * 60 * 60 * 1000;
  const summary = {
    messages_examined: 0, imported: 0, duplicates: 0,
    skipped: 0, errors: 0,
  };
  let totalBytes = 0;

  for (const message of messages.slice(0, LIMITS.maxMessagesPerSync)) {
    summary.messages_examined += 1;
    if (message.receivedAt && Date.parse(message.receivedAt) < cutoff) {
      summary.skipped += message.attachments.length;
      continue;
    }
    const messageTerms = matchedTerms([message.subject, message.sender, message.snippet], terms);
    for (const attachment of message.attachments) {
      const termsMatched = messageTerms.length
        ? messageTerms
        : matchedTerms([attachment.fileName], terms);
      if (!termsMatched.length || !supportedAttachment(
        attachment.fileName, attachment.mimeType, attachment.sizeBytes, attachment.isInline,
      )) {
        summary.skipped += 1;
        continue;
      }
      if (summary.imported >= LIMITS.maxAttachmentsPerSync ||
          totalBytes + (attachment.sizeBytes ?? 0) > LIMITS.maxTotalBytesPerSync) {
        summary.skipped += 1;
        continue;
      }
      // Dedupe antes de baixar: mesmo anexo nunca entra duas vezes.
      const { data: existing } = await service.from("flux_documents")
        .select("id").eq("user_id", userId).eq("source", provider)
        .eq("email_message_id", message.messageId)
        .eq("email_attachment_id", attachment.attachmentId).maybeSingle();
      if (existing) { summary.duplicates += 1; continue; }

      try {
        const bytes = provider === "gmail"
          ? await downloadGmailAttachment(accessToken, message.messageId, attachment.attachmentId)
          : await downloadOutlookAttachment(accessToken, message.messageId, attachment.attachmentId);
        if (!bytes.length || bytes.length > LIMITS.maxAttachmentBytes ||
            totalBytes + bytes.length > LIMITS.maxTotalBytesPerSync) {
          summary.skipped += 1;
          continue;
        }
        const fingerprint = await sha256Hex(bytes);
        const { data: sameFile } = await service.from("flux_documents")
          .select("id").eq("user_id", userId)
          .eq("upload_fingerprint", fingerprint).maybeSingle();
        if (sameFile) { summary.duplicates += 1; continue; }

        const received = message.receivedAt ? new Date(message.receivedAt) : new Date();
        const year = String(received.getUTCFullYear());
        const month = String(received.getUTCMonth() + 1).padStart(2, "0");
        const mimeType = mimeFromName(attachment.fileName, attachment.mimeType);
        const storagePath =
          `${userId}/email/${provider}/${year}/${month}/${crypto.randomUUID()}-${safeSegment(attachment.fileName)}`;
        const { error: uploadError } = await service.storage.from(BUCKET)
          .upload(storagePath, bytes, { contentType: mimeType, upsert: false });
        if (uploadError) throw new ProviderError("storage_failed");

        const { error: insertError } = await service.from("flux_documents").insert({
          user_id: userId,
          email_connection_id: connection.id,
          source: provider,
          storage_path: storagePath,
          file_name: attachment.fileName.slice(0, 180),
          mime_type: mimeType,
          sender: message.sender?.slice(0, 200) ?? null,
          subject: message.subject?.slice(0, 300) ?? null,
          received_at: message.receivedAt,
          document_type: "unknown",
          document_month: `${year}-${month}-01`,
          status: "pending",
          upload_fingerprint: fingerprint,
          email_message_id: message.messageId,
          email_attachment_id: attachment.attachmentId,
          extracted_data: {
            email: {
              provider,
              terms_matched: termsMatched,
              needs_analysis: true,
              import_policy: "Documento de e-mail aguardando revisão; nunca vira lançamento sem confirmação.",
            },
          },
        });
        if (insertError) {
          await service.storage.from(BUCKET).remove([storagePath]);
          if ((insertError as { code?: string }).code === "23505") {
            summary.duplicates += 1;
          } else {
            summary.errors += 1;
          }
          continue;
        }
        totalBytes += bytes.length;
        summary.imported += 1;
      } catch (error) {
        console.error("email attachment failed", error instanceof ProviderError ? error.code : "unknown");
        summary.errors += 1;
      }
    }
  }

  const nowIso = new Date().toISOString();
  await service.from("flux_email_connections").update({
    status: "active",
    last_sync_at: nowIso,
    last_sync_summary: summary,
    search_terms: terms,
    window_days: windowDays,
    last_error: summary.errors ? "partial_errors" : null,
    updated_at: nowIso,
  }).eq("id", connection.id);

  return json({ provider, terms, window_days: windowDays, ...summary });
}

// ---------------------------------------------------------------------------
// Status e desconectar
// ---------------------------------------------------------------------------

async function actionStatus(userId: string) {
  const service = serviceClient();
  const { data: connections, error } = await service.from("flux_email_connections")
    .select("id, provider, email_masked, status, last_sync_at, last_sync_summary, last_error, search_terms, window_days")
    .eq("user_id", userId);
  if (error) {
    // Migration ainda não aplicada: estado honesto, sem fingir conexão.
    return json({
      configured: { gmail: false, outlook: false },
      missing: { gmail: ["migration"], outlook: ["migration"] },
      migration_applied: false,
      connections: [],
      pending_review: 0,
      redirect_uri: redirectUri(),
    });
  }
  const { count } = await service.from("flux_documents")
    .select("id", { count: "exact", head: true })
    .eq("user_id", userId)
    .in("source", ["gmail", "outlook"])
    .in("status", ["pending", "review"]);
  return json({
    configured: {
      gmail: missingConfig("gmail").length === 0,
      outlook: missingConfig("outlook").length === 0,
    },
    missing: { gmail: missingConfig("gmail"), outlook: missingConfig("outlook") },
    migration_applied: true,
    connections: connections ?? [],
    pending_review: count ?? 0,
    redirect_uri: redirectUri(),
  });
}

async function actionDisconnect(userId: string, provider: Provider) {
  const service = serviceClient();
  const { data: connection } = await service.from("flux_email_connections")
    .select("id").eq("user_id", userId).eq("provider", provider).maybeSingle();
  if (!connection) return json({ provider, disconnected: true, revoked_at_provider: false });
  let revokedAtProvider = false;
  const { data: tokenRow } = await service.from("flux_email_tokens")
    .select("refresh_token_ciphertext").eq("connection_id", connection.id).maybeSingle();
  if (tokenRow && provider === "gmail") {
    try {
      const refreshToken = await decryptText(tokenRow.refresh_token_ciphertext);
      const response = await fetchWithTimeout("https://oauth2.googleapis.com/revoke", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: refreshToken }),
      });
      revokedAtProvider = response.ok;
    } catch {
      revokedAtProvider = false;
    }
  }
  // Microsoft não oferece revogação simples de refresh token por API:
  // apaga-se o token daqui e a tela orienta remover o consentimento
  // na conta Microsoft, se ele quiser.
  await service.from("flux_email_tokens").delete().eq("connection_id", connection.id);
  await service.from("flux_email_connections").update({
    status: "revoked", last_error: null, updated_at: new Date().toISOString(),
  }).eq("id", connection.id);
  return json({ provider, disconnected: true, revoked_at_provider: revokedAtProvider });
}

// ---------------------------------------------------------------------------

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  const url = new URL(req.url);
  if (req.method === "GET" && url.pathname.endsWith("/callback")) {
    return handleCallback(url);
  }
  if (req.method !== "POST") return json({ error: "Método não permitido." }, 405);
  const user = await requireUser(req);
  if (!user) return json({ error: "Sessão inválida." }, 401);
  const payload = await req.json().catch(() => null) as {
    action?: unknown; provider?: unknown; terms?: unknown; window_days?: unknown;
  } | null;
  if (!payload || typeof payload.action !== "string") {
    return json({ error: "Ação não informada." }, 400);
  }
  try {
    if (payload.action === "status") return await actionStatus(user.id);
    if (!isProvider(payload.provider)) {
      return json({ error: "Provedor inválido." }, 400);
    }
    if (payload.action === "start") return await actionStart(user.id, payload.provider);
    if (payload.action === "sync") return await actionSync(user.id, payload.provider, payload);
    if (payload.action === "disconnect") return await actionDisconnect(user.id, payload.provider);
    return json({ error: "Ação não suportada." }, 400);
  } catch (error) {
    console.error("email-documents failed", error instanceof ProviderError ? error.code : "unknown");
    return json({ error: "Não foi possível concluir a ação de e-mail.", code: "email_failed" }, 502);
  }
});
