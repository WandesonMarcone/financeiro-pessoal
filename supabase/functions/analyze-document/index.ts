import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import * as XLSX from "npm:xlsx@0.18.5";

const cors = { "Access-Control-Allow-Origin": "https://wandesonmarcone.github.io", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS", "Content-Type": "application/json" };
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: cors });
const clean = (value: unknown) => String(value ?? "").replace(/Ã§/g, "ç").replace(/Ã£/g, "ã").replace(/Ã¡/g, "á").replace(/Ã©/g, "é").replace(/Ãª/g, "ê").replace(/Ã³/g, "ó").replace(/Ãº/g, "ú").replace(/Ã­/g, "í").replace(/Ã§/g, "ç").trim();
const cents = (value: unknown) => {
  if (value === null || value === undefined || String(value).trim() === "") return null;
  if (typeof value === "number" && Number.isFinite(value)) return Math.round(Math.abs(value) * 100);
  const raw = String(value).trim();
  const hasComma = raw.includes(",");
  const normalized = hasComma
    ? raw.replace(/\s/g, "").replace(/\./g, "").replace(",", ".").replace(/[^0-9.]/g, "")
    : raw.replace(/\s/g, "").replace(/[^0-9.]/g, "");
  const number = Number(normalized);
  return Number.isFinite(number) ? Math.round(Math.abs(number) * 100) : null;
};
const headerKey = (value: unknown) => clean(value).normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]/g, "");
const cell = (row: Record<string, unknown>, names: string[]) => {
  const wanted = names.map(headerKey);
  const key = Object.keys(row).find(item => wanted.includes(headerKey(item)) || wanted.some(name => headerKey(item).includes(name)));
  return key ? row[key] : null;
};
const dateValue = (value: unknown) => {
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
  if (typeof value === "number" && Number.isFinite(value)) {
    const date = new Date(Date.UTC(1899, 11, 30) + value * 86400000);
    return date.toISOString().slice(0, 10);
  }
  const raw = clean(value);
  const br = raw.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{4})$/);
  if (br) return `${br[3]}-${br[2].padStart(2, "0")}-${br[1].padStart(2, "0")}`;
  return raw;
};

const monthNames = ["Janeiro", "Fevereiro", "Março", "Abril", "Maio", "Junho", "Julho", "Agosto", "Setembro", "Outubro", "Novembro", "Dezembro"];
const googleJson = () => {
  const raw = Deno.env.get("GOOGLE_SERVICE_ACCOUNT_JSON");
  if (!raw) return null;
  try { return JSON.parse(raw) as { client_email?: string; private_key?: string }; } catch { throw new Error("GOOGLE_SERVICE_ACCOUNT_JSON inválido."); }
};
const b64url = (value: string) => btoa(value).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
function utf8b64url(value: string) { return b64url(new TextEncoder().encode(value).reduce((out, byte) => out + String.fromCharCode(byte), "")); }
function pemBytes(pem: string) {
  const binary = atob(pem.replace(/-----BEGIN PRIVATE KEY-----|-----END PRIVATE KEY-----|\s/g, ""));
  return Uint8Array.from(binary, char => char.charCodeAt(0));
}
async function googleAccessToken() {
  const account = googleJson();
  if (!account?.client_email || !account.private_key) throw new Error("Credenciais da conta de serviço não configuradas.");
  const configuredEmail = Deno.env.get("GOOGLE_SERVICE_ACCOUNT_EMAIL");
  if (configuredEmail && configuredEmail.trim() !== account.client_email.trim()) throw new Error("GOOGLE_SERVICE_ACCOUNT_EMAIL não corresponde ao client_email do JSON.");
  const header = utf8b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const claim = utf8b64url(JSON.stringify({ iss: account.client_email, scope: "https://www.googleapis.com/auth/drive https://www.googleapis.com/auth/spreadsheets", aud: "https://oauth2.googleapis.com/token", iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 }));
  const data = `${header}.${claim}`;
  const key = await crypto.subtle.importKey("pkcs8", pemBytes(account.private_key), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const signature = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(data));
  const assertion = `${data}.${b64url(String.fromCharCode(...new Uint8Array(signature)))}`;
  const response = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }) });
  if (!response.ok) throw new Error(`Google OAuth indisponível (${response.status}).`);
  const body = await response.json() as { access_token?: string };
  if (!body.access_token) throw new Error("Google não retornou access_token.");
  return body.access_token;
}
async function googleApi(path: string, token: string, init: RequestInit = {}) {
  const response = await fetch(`https://www.googleapis.com${path}`, { ...init, headers: { Authorization: `Bearer ${token}`, ...(init.headers ?? {}) } });
  if (!response.ok) throw new Error(`Google API indisponível (${response.status}).`);
  return response;
}
const driveQ = (value: string) => value.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
async function findFolder(token: string, parent: string, name: string) {
  const query = `name = '${driveQ(name)}' and '${driveQ(parent)}' in parents and mimeType = 'application/vnd.google-apps.folder' and trashed = false`;
  const response = await googleApi(`/drive/v3/files?q=${encodeURIComponent(query)}&fields=files(id,name)&pageSize=10`, token);
  const body = await response.json() as { files?: Array<{ id: string; name: string }> };
  return body.files?.[0]?.id ?? null;
}
async function ensureFolder(token: string, parent: string, name: string) {
  const found = await findFolder(token, parent, name);
  if (found) return found;
  const response = await googleApi("/drive/v3/files?fields=id,name", token, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name, mimeType: "application/vnd.google-apps.folder", parents: [parent] }) });
  return (await response.json() as { id: string }).id;
}
async function ensureMonthFolder(token: string, root: string, monthValue: string) {
  const date = new Date(`${monthValue.slice(0, 7)}-01T00:00:00Z`);
  const year = String(date.getUTCFullYear());
  const month = monthNames[date.getUTCMonth()];
  const yearFolder = await ensureFolder(token, root, year);
  const monthFolder = await ensureFolder(token, yearFolder, month);
  return { year, month, yearFolder, monthFolder };
}
async function uploadDriveFile(token: string, folder: string, document: Record<string, unknown>, bytes: Uint8Array) {
  const documentId = String(document.id);
  const query = `appProperties has { key = 'flux_document_id' and value = '${driveQ(documentId)}' } and trashed = false`;
  const existingResponse = await googleApi(`/drive/v3/files?q=${encodeURIComponent(query)}&fields=files(id,webViewLink)&pageSize=10`, token);
  const existing = (await existingResponse.json() as { files?: Array<{ id: string; webViewLink?: string }> }).files?.[0];
  if (existing) return { id: existing.id, webViewLink: existing.webViewLink ?? `https://drive.google.com/open?id=${existing.id}`, duplicate: true };
  const boundary = `flux_${crypto.randomUUID()}`;
  const metadata = { name: String(document.file_name), mimeType: String(document.mime_type || "application/pdf"), parents: [folder], appProperties: { flux_document_id: documentId, flux_source: "financeiro-pessoal" } };
  const prefix = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n--${boundary}\r\nContent-Type: ${metadata.mimeType}\r\n\r\n`;
  const suffix = `\r\n--${boundary}--`;
  const prefixBytes = new TextEncoder().encode(prefix); const suffixBytes = new TextEncoder().encode(suffix);
  const body = new Uint8Array(prefixBytes.length + bytes.length + suffixBytes.length); body.set(prefixBytes); body.set(bytes, prefixBytes.length); body.set(suffixBytes, prefixBytes.length + bytes.length);
  const response = await googleApi("/upload/drive/v3/files?uploadType=multipart&fields=id,name,webViewLink", token, { method: "POST", headers: { "Content-Type": `multipart/related; boundary=${boundary}` }, body });
  const file = await response.json() as { id: string; webViewLink?: string };
  return { id: file.id, webViewLink: file.webViewLink ?? `https://drive.google.com/open?id=${file.id}`, duplicate: false };
}
async function ensureAnnualSheet(token: string, yearFolder: string, year: string) {
  const query = `appProperties has { key = 'flux_annual_sheet' and value = '${driveQ(year)}' } and trashed = false`;
  const foundResponse = await googleApi(`/drive/v3/files?q=${encodeURIComponent(query)}&fields=files(id)&pageSize=10`, token);
  const found = (await foundResponse.json() as { files?: Array<{ id: string }> }).files?.[0]?.id;
  if (found) return found;
  const createdResponse = await googleApi("/sheets/v4/spreadsheets", token, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ properties: { title: `Fluxo Financeiro ${year}` }, sheets: [{ properties: { title: "Resumo" } }] }) });
  const created = await createdResponse.json() as { spreadsheetId: string };
  await googleApi(`/drive/v3/files/${created.spreadsheetId}?addParents=${encodeURIComponent(yearFolder)}&fields=id`, token, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ appProperties: { flux_annual_sheet: year } }) });
  return created.spreadsheetId;
}
async function appendSheetRows(token: string, spreadsheetId: string, month: string, document: Record<string, unknown>, extracted: Record<string, unknown>, driveUrl: string) {
  const spreadsheet = await (await googleApi(`/sheets/v4/spreadsheets/${spreadsheetId}?fields=sheets.properties`, token)).json() as { sheets?: Array<{ properties?: { title?: string } }> };
  const exists = spreadsheet.sheets?.some(sheet => sheet.properties?.title === month);
  if (!exists) await googleApi(`/sheets/v4/spreadsheets/${spreadsheetId}:batchUpdate`, token, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ requests: [{ addSheet: { properties: { title: month } } }] }) });
  const range = `'${month.replace(/'/g, "''")}'!A:L`;
  const valuesResponse = await googleApi(`/sheets/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(range)}?majorDimension=ROWS`, token);
  const existingRows = (await valuesResponse.json() as { values?: unknown[][] }).values ?? [];
  if (!existingRows.length) await googleApi(`/sheets/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(`'${month}'!A1:L1`)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`, token, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ values: [["Banco/Instituição", "Mês", "Tipo de documento", "Data", "Descrição", "Movimento", "Valor (centavos)", "Categoria", "Parcela", "Documento", "Drive", "Chave"]] }) });
  const documentId = String(document.id);
  const bank = String(extracted.institution ?? document.institution ?? "Não informado");
  const kind = String(extracted.document_kind ?? document.document_type ?? "unknown");
  const transactions = Array.isArray(extracted.transactions) ? extracted.transactions as Array<Record<string, unknown>> : [];
  const future = Array.isArray(extracted.future_commitments) ? extracted.future_commitments as Array<Record<string, unknown>> : [];
  const rows = transactions.length ? transactions.map((item, index) => {
    const installment = item.installment && typeof item.installment === "object" ? `${String((item.installment as Record<string, unknown>).current ?? "?")}/${String((item.installment as Record<string, unknown>).total ?? "?")}` : "";
    const key = `${documentId}|${String(item.external_key ?? `${item.date ?? ""}|${item.description ?? ""}|${item.amount_cents ?? ""}|${index}`)}`;
    return [bank, String(document.document_month ?? "").slice(0, 7), kind, String(item.date ?? ""), String(item.description ?? item.complement ?? ""), String(item.kind ?? ""), String(item.amount_cents ?? ""), String(item.suggested_category ?? item.category ?? ""), installment, String(document.file_name ?? ""), driveUrl, key];
  }) : [[bank, String(document.document_month ?? "").slice(0, 7), kind, String(extracted.due_on ?? document.due_on ?? ""), String(document.file_name ?? ""), "documento", String(extracted.amount_cents ?? document.amount_cents ?? ""), "", future.length ? `${future.length} compromissos futuros` : "", String(document.file_name ?? ""), driveUrl, `${documentId}|documento`]];
  const existingKeys = new Set(existingRows.map(row => String(row[11] ?? "")));
  const pending = rows.filter(row => !existingKeys.has(String(row[11] ?? "")));
  if (!pending.length) return;
  await googleApi(`/sheets/v4/spreadsheets/${spreadsheetId}/values/${encodeURIComponent(`'${month}'!A:L`)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`, token, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ values: pending }) });
}
async function syncDocumentToGoogle(document: Record<string, unknown>, extracted: Record<string, unknown>, bytes: Uint8Array) {
  const root = Deno.env.get("GOOGLE_DRIVE_FOLDER_ID");
  const enabled = Deno.env.get("GOOGLE_SHEETS_ENABLED")?.toLowerCase() === "true";
  if (!root) return { status: "skipped", error: "GOOGLE_DRIVE_FOLDER_ID não configurada." };
  const token = await googleAccessToken();
  const monthValue = String(document.document_month ?? new Date().toISOString().slice(0, 7));
  const folders = await ensureMonthFolder(token, root, monthValue);
  const driveFile = await uploadDriveFile(token, folders.monthFolder, document, bytes);
  let sheetId: string | null = null;
  if (enabled) { sheetId = await ensureAnnualSheet(token, folders.yearFolder, folders.year); await appendSheetRows(token, sheetId, folders.month, document, extracted, driveFile.webViewLink); }
  return { status: "synced", drive_file_id: driveFile.id, drive_folder_id: folders.monthFolder, annual_sheet_id: sheetId, duplicate: driveFile.duplicate };
}

function parseWorkbook(bytes: Uint8Array) {
  const workbook = XLSX.read(bytes, { type: "array", cellDates: true });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: null });
  const transactions = rows.map((row, index) => {
    const description = clean(cell(row, ["Descrição", "Descricao", "Histórico", "Historico", "Lançamento", "Lancamento", "Operação", "Operacao"]));
    const complement = clean(cell(row, ["Descrição Complementar", "Descricao Complementar", "Complemento", "Detalhe"]));
    const date = dateValue(cell(row, ["Data", "Data do lançamento", "Data lançamento", "Data movimentação", "Data movimento"]));
    const rawAmount = cell(row, ["Valor", "Valor do lançamento", "Valor lançamento", "Valor (R$)", "Valor R$", "Montante"]);
    // Bancos frequentemente exportam a planilha com o valor numérico já em centavos.
    // Strings formatadas continuam sendo convertidas de reais para centavos.
    const amount = typeof rawAmount === "number" && Number.isFinite(rawAmount) ? Math.abs(Math.round(rawAmount)) : cents(rawAmount);
    const rawText = String(rawAmount ?? "");
    const numericAmount = amount === null ? null : amount;
    const internal = /pix enviado/i.test(description) && /wandeson marcone/i.test(complement);
    const kind = internal ? "transfer" : /-/.test(rawText) ? "expense" : "income";
    return { external_key: `${date}|${description}|${complement}|${numericAmount ?? ""}|${index}`, date, description, complement, amount_cents: numericAmount, kind, suggested_category: internal ? "Transferência interna" : clean(cell(row, ["Sub-Categoria", "Subcategoria", "Categoria", "Classificação", "Classificacao"])) };
  });
  const validRows = transactions.filter(item => item.date || item.description || item.amount_cents !== null);
  const invalidAmountRows = validRows.filter(item => item.amount_cents === null).length;
  const dates = validRows.map(item => item.date).filter(Boolean).sort();
  const institution = clean(cell(rows[0] ?? {}, ["Instituição", "Instituicao", "Banco"])) || null;
  return { document_kind: "bank_statement", parser: "xlsx", institution, period_start: dates[0] ?? null, period_end: dates.at(-1) ?? null, row_count: validRows.length, transactions: validRows, review_required: true, fields_confidence: invalidAmountRows > 0 ? "low" : "medium", review_notes: invalidAmountRows > 0 ? [`${invalidAmountRows} linha(s) não possuem valor numérico identificável e foram mantidas para conferência.`] : [], import_policy: "Never create transactions until the user confirms the preview; use external_key for deduplication." };
}

const prompt = `Analise este documento financeiro brasileiro. Retorne apenas JSON válido e em português nos textos. O tipo informado pelo usuário deve ser respeitado. Nunca invente dados: se algo estiver ilegível, use null e reduza a confiança. Diferencie sempre mês de referência/consumo de vencimento: uma conta cujo consumo é NOV/2026 e vence em DEZ/2026 deve ter document_month/period_start em novembro e due_on em dezembro. Para fatura de cartão, extraia cada compra separadamente, normalize nomes óbvios somente quando houver evidência, inclua data, valor, parcela atual e total de parcelas, e marque possíveis divergências com confidence low. Para contracheque militar, extraia mês de referência, bruto, líquido, total de descontos, adicional de férias, décimo terceiro/parcela de Natal e cada desconto individual (descrição e valor). Para conta de energia, extraia a instituição emissora, valor, vencimento, consumo_kwh, leitura atual, leitura anterior, a data da próxima leitura exatamente como impressa (next_reading_on) e percentual de economia quando houver. A instituição emissora de uma conta não é uma conta bancária e não deve ser usada para criar carteira ou lançamento pago antes da confirmação do usuário. Para extrato, extraia período de cobertura, banco, cada linha, valor exato em reais convertido para centavos, e marque transferências entre contas do próprio titular como transfer. Estrutura: {document_kind, institution, period_start, period_end, statement_total_cents, amount_cents, due_on, consumption_kwh, current_reading, previous_reading, next_reading_on, savings_percent, gross_cents, deductions_cents, net_cents, vacation_cents, thirteenth_salary_cents, payroll_items:[{description,amount_cents}], transactions:[{date,description,amount_cents,kind,installment_current,installment_total,confidence}], future_commitments:[{description,amount_cents,remaining_occurrences,frequency}], fields_confidence, review_notes}. Valores em centavos inteiros.`;

function parseAiJson(value: string) {
  const fenced = value.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const start = fenced.indexOf("{");
  const end = fenced.lastIndexOf("}");
  if (start < 0 || end <= start) throw new Error("A IA não retornou JSON válido.");
  return JSON.parse(fenced.slice(start, end + 1));
}

type PageImage = { data_url: string; page: number };

function imageContent(images: PageImage[]) {
  return images.map(image => ({ type: "image_url", image_url: { url: image.data_url, detail: "high" } }));
}

async function providerFetch(url: string, init: RequestInit) {
  return fetch(url, { ...init, signal: AbortSignal.timeout(12000) });
}

async function analyzeWithGroq(key: string, images: PageImage[], text: string) {
  const response = await providerFetch("https://api.groq.com/openai/v1/chat/completions", { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify({ model: "qwen/qwen3.8-27b", temperature: 0, max_completion_tokens: 3000, response_format: { type: "json_object" }, messages: [{ role: "system", content: prompt }, { role: "user", content: [{ type: "text", text: text || "Leia cuidadosamente as páginas anexadas." }, ...imageContent(images)] }] }) });
  if (!response.ok) throw new Error(`Groq indisponível (${response.status}).`);
  const body = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
  const content = body.choices?.[0]?.message?.content;
  if (!content) throw new Error("Groq não retornou análise.");
  return parseAiJson(content);
}

async function analyzeWithOpenRouter(key: string, images: PageImage[], text: string) {
  const response = await providerFetch("https://openrouter.ai/api/v1/chat/completions", { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "HTTP-Referer": "https://wandesonmarcone.github.io/financeiro-pessoal/", "X-Title": "Fluxo - Finanças pessoais" }, body: JSON.stringify({ model: "openrouter/free", temperature: 0, max_tokens: 3000, response_format: { type: "json_object" }, messages: [{ role: "system", content: prompt }, { role: "user", content: [{ type: "text", text: text || "Leia cuidadosamente as páginas anexadas." }, ...imageContent(images)] }] }) });
  if (!response.ok) throw new Error(`OpenRouter indisponível (${response.status}).`);
  const body = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
  const content = body.choices?.[0]?.message?.content;
  if (!content) throw new Error("OpenRouter não retornou análise.");
  return parseAiJson(content);
}

function parseMoneyCandidates(text: string) {
  return [...text.matchAll(/R\$?\s*([0-9]{1,3}(?:\.[0-9]{3})*,[0-9]{2})/gi)].map(match => cents(match[1])).filter(value => value > 0);
}

function parseLocally(text: string, fileName: string, providerErrors: string[]) {
  const normalized = text.toLowerCase();
  const amounts = parseMoneyCandidates(text);
  const dates = [...text.matchAll(/\b(\d{2})[\/.-](\d{2})[\/.-](\d{4})\b/g)].map(match => `${match[3]}-${match[2]}-${match[1]}`);
  const documentKind = /cart[aã]o|fatura|mastercard|visa|elo/.test(normalized) ? "credit_card_statement" : /contracheque|sal[aá]rio|proventos/.test(normalized) ? "payslip" : /cemig|energia|kwh|quilowatt/.test(normalized) ? "utility_bill" : /extrato|saldo|pix|ag[eê]ncia/.test(normalized) ? "bank_statement" : "unknown";
  const result: Record<string, unknown> = { document_kind: documentKind, parser: "local-rules", ai_provider: "none", statement_total_cents: amounts.length ? Math.max(...amounts) : null, amount_cents: amounts.length ? Math.max(...amounts) : null, due_on: dates[0] ?? null, transactions: [], future_commitments: [], fields_confidence: "low", review_notes: [`Leitura local concluída para ${fileName}.`, ...providerErrors], review_required: true };
  if (documentKind === "payslip") {
    const moneyPattern = "([0-9]{1,3}(?:\\.[0-9]{3})*,[0-9]{2})";
    const summaryAmounts = [...text.matchAll(new RegExp(`R\\$\\s*${moneyPattern}`, "gi"))].map(match => cents(match[1]));
    const summary = summaryAmounts.slice(-3);
    result.gross_cents = summary[0] ?? null;
    result.deductions_cents = summary[1] ?? null;
    result.net_cents = summary[2] ?? null;
    const monthMatch = text.match(/MÊS\s+([A-ZÀ-ÿ]+)\s*\/\s*(\d{4})/i);
    if (monthMatch) result.reference_month = `${monthMatch[1].toLowerCase()} / ${monthMatch[2]}`;
    result.institution = /EXÉRCITO BRASILEIRO|CENTRO DE PAGAMENTO DO EXÉRCITO|CPEx/i.test(text) ? "Exército Brasileiro" : null;
    const payrollItems = [...text.matchAll(new RegExp(`((?:NR|ND|DR)[0-9O]{2,6})\\s+([A-Za-zÀ-ÿ][A-Za-zÀ-ÿ0-9 /.*%'-]{2,80}?)\\s+${moneyPattern}`, "gi"))].map(match => { const code = match[1].replace(/O/g, "0").toUpperCase(); return { code, description: clean(match[2]), amount_cents: cents(match[3]), kind: /^NR/i.test(code) ? "income" : "expense" }; });
    result.payroll_items = payrollItems;
    result.thirteenth_salary_cents = payrollItems.filter(item => /adicional natal|décimo terceiro|decimo terceiro/i.test(item.description)).reduce((total, item) => total + item.amount_cents, 0) || null;
    const vacation = payrollItems.find(item => /férias|ferias/i.test(item.description));
    result.vacation_cents = vacation?.amount_cents ?? null;
    result.amount_cents = result.net_cents;
    if (result.gross_cents != null && result.net_cents != null && result.deductions_cents != null && payrollItems.length > 0) { result.fields_confidence = "high"; result.review_required = false; }
  }
  if (!text.trim()) { result.parser = "safe-hold-no-ai"; result.review_notes = ["PDF escaneado retido para revisão manual: OCR local não identificou texto e as IAs estavam indisponíveis.", ...providerErrors]; }
  return result;
}

function normalizeDocumentKind(extracted: Record<string, unknown>, documentType: string) {
  const forced: Record<string, string> = { invoice: "credit_card_statement", bill: "utility_bill", statement: "bank_statement", proof: "payslip", receipt: "receipt" };
  const documentKind = forced[documentType] ?? String(extracted.document_kind ?? "unknown");
  const transactionCount = Array.isArray(extracted.transactions) ? extracted.transactions.length : 0;
  const futureCount = Array.isArray(extracted.future_commitments) ? extracted.future_commitments.length : 0;
  const confidence = documentType !== "unknown" && (extracted.fields_confidence === "high" || documentType === "bill") ? "high" : extracted.fields_confidence ?? "medium";
  return { ...extracted, document_kind: documentKind, fields_confidence: confidence, review_required: confidence !== "high" };
}

async function analyzePdfFromTemporaryImages(images: PageImage[], text: string, fileName: string) {
  const errors: string[] = [];
  const groqKey = Deno.env.get("GROQ_API_KEY");
  if (groqKey) {
    try { return { ...(await analyzeWithGroq(groqKey, images, text)), ai_provider: "groq", parser: "pdfjs-temporary-images" }; } catch (error) { errors.push(error instanceof Error ? error.message : "Groq indisponível"); }
  }
  const routerKey = Deno.env.get("OPENROUTER_API_KEY");
  if (routerKey) {
    try { return { ...(await analyzeWithOpenRouter(routerKey, images, text)), ai_provider: "openrouter-free", parser: "pdfjs-temporary-images" }; } catch (error) { errors.push(error instanceof Error ? error.message : "OpenRouter indisponível"); }
  }
  return parseLocally(text, fileName, errors.length ? errors : ["Nenhuma IA gratuita está configurada."]);
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "Método não permitido." }, 405);
  const authorization = req.headers.get("Authorization");
  if (!authorization) return json({ error: "Sessão inválida." }, 401);
  try {
    const keys = JSON.parse(Deno.env.get("SUPABASE_PUBLISHABLE_KEYS") ?? "{}");
    const client = createClient(Deno.env.get("SUPABASE_URL")!, keys.default ?? Deno.env.get("SUPABASE_ANON_KEY")!, { global: { headers: { Authorization: authorization } } });
    const { data: { user }, error: userError } = await client.auth.getUser();
    if (userError || !user) return json({ error: "Sessão inválida." }, 401);
    const payload = await req.json().catch(() => null) as { document_id?: unknown; page_images?: unknown; extracted_text?: unknown; action?: unknown } | null;
    if (!payload || typeof payload.document_id !== "string" || !payload.document_id) return json({ error: "Documento não informado." }, 400);
    const document_id = payload.document_id;
    const action = payload.action;
    if (action !== undefined && action !== "sync_only") return json({ error: "Ação não suportada." }, 400);
    const extracted_text = typeof payload.extracted_text === "string" ? payload.extracted_text : "";
    if (extracted_text.length > 200_000) return json({ error: "Texto extraído grande demais para análise.", code: "text_too_large" }, 413);
    const rawImages = Array.isArray(payload.page_images) ? payload.page_images : [];
    if (rawImages.length > 3) return json({ error: "O documento excede o limite seguro de três páginas por análise.", code: "too_many_pages" }, 422);
    const page_images: PageImage[] = [];
    for (const image of rawImages) {
      const dataUrl = (image as PageImage)?.data_url;
      const page = (image as PageImage)?.page;
      if (typeof dataUrl !== "string" || !/^data:image\/(jpeg|png|webp);base64,/.test(dataUrl) || dataUrl.length > 3_000_000 || !Number.isInteger(page) || page < 1 || page > 50) {
        return json({ error: "Imagem de página inválida ou grande demais.", code: "invalid_page_image" }, 422);
      }
      page_images.push({ data_url: dataUrl, page });
    }
    const { data: document, error: documentError } = await client.from("flux_documents").select("*").eq("id", document_id).eq("user_id", user.id).single();
    if (documentError || !document?.storage_path) return json({ error: "Documento não encontrado." }, 404);
    const { data: blob, error: downloadError } = await client.storage.from("flux-financial-documents").download(document.storage_path);
    if (downloadError || !blob) return json({ error: "Não foi possível ler o arquivo privado." }, 502);
    if (blob.size > 20 * 1024 * 1024) return json({ error: "Arquivo grande demais para análise (limite de 20 MB).", code: "file_too_large" }, 413);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    if (action === "sync_only") {
      const extracted = (document.extracted_data ?? {}) as Record<string, unknown>;
      if (!extracted.document_kind) return json({ error: "Analise o documento antes de sincronizar com o Drive." }, 409);
      let sync: Record<string, unknown>;
      try { sync = await syncDocumentToGoogle(document as Record<string, unknown>, extracted, bytes); }
      catch (error) { sync = { status: "error", error: error instanceof Error ? error.message : "Falha na sincronização." }; }
      const { error: syncError } = await client.from("flux_documents").update({
        extracted_data: { ...extracted, google_sync: sync },
        drive_sync_status: sync.status,
        drive_sync_error: sync.error ?? null,
        drive_file_id: sync.drive_file_id ?? document.drive_file_id ?? null,
        drive_folder_id: sync.drive_folder_id ?? document.drive_folder_id ?? null,
        annual_sheet_id: sync.annual_sheet_id ?? document.annual_sheet_id ?? null,
        drive_synced_at: sync.status === "synced" ? new Date().toISOString() : document.drive_synced_at,
      }).eq("id", document_id).eq("user_id", user.id);
      if (syncError) throw syncError;
      return json({ document_id, google_sync: sync });
    }
    let extracted: Record<string, unknown>;
    if ((document.mime_type ?? "").includes("spreadsheet") || document.file_name.toLowerCase().endsWith(".xlsx")) {
      extracted = parseWorkbook(bytes);
    } else {
      if ((!Array.isArray(page_images) || page_images.length === 0) && !extracted_text.trim()) return json({ error: "Este PDF não trouxe texto nem imagens temporárias para análise.", code: "pdf_content_required" }, 422);
      if (page_images.length > 3) return json({ error: "O documento excede o limite seguro de três páginas por análise.", code: "too_many_pages" }, 422);
      if (page_images.length === 0 && extracted_text.trim().length >= 120) {
        extracted = parseLocally(extracted_text, document.file_name, []);
        extracted = { ...extracted, parser: "text-rules", ai_provider: "none", fields_confidence: document.document_type === "bill" || document.document_type === "proof" ? "high" : "medium" };
      } else {
        extracted = await analyzePdfFromTemporaryImages(page_images, extracted_text, document.file_name);
      }
      extracted = { ...extracted, review_required: true, import_policy: "Never create transactions until the user confirms the preview; use external_key for deduplication.", temporary_images: { pages_sent: page_images.length, persisted: false, deleted_after_analysis: true } };
    }
    extracted = { ...normalizeDocumentKind(extracted, String(document.document_type ?? "unknown")), institution: document.institution ?? extracted.institution ?? null, period_start: document.period_start ?? extracted.period_start ?? null, period_end: document.period_end ?? extracted.period_end ?? null };
    let googleSync: Record<string, unknown> = { status: "skipped", error: "Integração Google não configurada." };
    try {
      googleSync = await syncDocumentToGoogle(document as Record<string, unknown>, extracted, bytes);
    } catch (error) {
      googleSync = { status: "error", error: error instanceof Error ? error.message : "Falha desconhecida no Google Drive/Sheets." };
      console.error("Google document sync error", googleSync.error);
    }
    const updatePayload: Record<string, unknown> = {
      extracted_data: { ...extracted, google_sync: googleSync },
      status: "review",
      drive_sync_status: googleSync.status,
      drive_sync_error: googleSync.error ?? null,
      drive_file_id: googleSync.drive_file_id ?? null,
      drive_folder_id: googleSync.drive_folder_id ?? null,
      annual_sheet_id: googleSync.annual_sheet_id ?? null,
      drive_synced_at: googleSync.status === "synced" ? new Date().toISOString() : null,
    };
    const { error: updateError } = await client.from("flux_documents").update(updatePayload).eq("id", document_id).eq("user_id", user.id);
    if (updateError) throw updateError;
    return json({ document_id, status: "review", extracted_data: { ...extracted, google_sync: googleSync } });
  } catch (error) {
    // Detalhe só no log do servidor; a resposta não expõe erro interno.
    console.error("Document analysis error", error instanceof Error ? error.message : "unknown");
    return json({ error: "Não foi possível analisar o documento.", code: "analysis_failed" }, 502);
  }
});
