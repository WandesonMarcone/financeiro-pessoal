import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import * as XLSX from "npm:xlsx@0.18.5";

const cors = { "Access-Control-Allow-Origin": "https://wandesonmarcone.github.io", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Access-Control-Allow-Methods": "POST, OPTIONS", "Content-Type": "application/json" };
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: cors });
const clean = (value: unknown) => String(value ?? "").replace(/Ã§/g, "ç").replace(/Ã£/g, "ã").replace(/Ã¡/g, "á").replace(/Ã©/g, "é").replace(/Ãª/g, "ê").replace(/Ã³/g, "ó").replace(/Ãº/g, "ú").replace(/Ã­/g, "í").replace(/Ã§/g, "ç").trim();
const cents = (value: unknown) => Math.round(Math.abs(Number(String(value ?? "").replace(/\./g, "").replace(",", ".").replace(/[^0-9.-]/g, ""))) * 100);
function base64(bytes: Uint8Array) { let text = ""; for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(text); }
function fileData(type: string, bytes: Uint8Array) { return `data:${type || "application/octet-stream"};base64,${base64(bytes)}`; }

function parseWorkbook(bytes: Uint8Array) {
  const workbook = XLSX.read(bytes, { type: "array", cellDates: true });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, { defval: null });
  const transactions = rows.map((row, index) => {
    const description = clean(row["Descrição"] ?? row["Descricao"]);
    const complement = clean(row["Descrição Complementar"] ?? row["Descricao Complementar"]);
    const date = row["Data"] instanceof Date ? (row["Data"] as Date).toISOString().slice(0, 10) : clean(row["Data"]);
    const amount = cents(row["Valor"]);
    const internal = /pix enviado/i.test(description) && /wandeson marcone/i.test(complement);
    return { external_key: `${date}|${description}|${complement}|${amount}|${index}`, date, description, complement, amount_cents: amount, kind: internal ? "transfer" : amount && String(row["Valor"]).includes("-") ? "expense" : "income", suggested_category: internal ? "Transferência interna" : clean(row["Sub-Categoria"] ?? row["Categoria"]) };
  });
  return { document_kind: "bank_statement", parser: "xlsx", row_count: transactions.length, transactions, review_required: true, import_policy: "Never create transactions until the user confirms the preview; use external_key for deduplication." };
}

const prompt = `Analise este documento financeiro brasileiro. Retorne apenas JSON válido. Identifique o tipo do documento e extraia somente informações legíveis. Para fatura de cartão, extraia cada compra separadamente, incluindo descrição, data, valor, parcela atual e total de parcelas quando houver. Para contracheque, extraia bruto, descontos, líquido e itens. Para conta, extraia valor, vencimento, consumo e unidade de medida. Para extrato, extraia cada linha e marque transferências entre contas do próprio titular como transfer. Nunca invente dados. Estrutura: {document_kind, institution, statement_total_cents, amount_cents, due_on, gross_cents, deductions_cents, net_cents, transactions:[{date,description,amount_cents,kind,installment_current,installment_total}], future_commitments:[{description,amount_cents,remaining_occurrences,frequency}], fields_confidence, review_notes}. Valores em centavos inteiros.`;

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
  if (!response.ok) throw new Error(`Groq ${response.status}: ${(await response.text()).slice(0, 180)}`);
  const body = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
  const content = body.choices?.[0]?.message?.content;
  if (!content) throw new Error("Groq não retornou análise.");
  return parseAiJson(content);
}

async function analyzeWithOpenRouter(key: string, images: PageImage[], text: string) {
  const response = await providerFetch("https://openrouter.ai/api/v1/chat/completions", { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "HTTP-Referer": "https://wandesonmarcone.github.io/financeiro-pessoal/", "X-Title": "Fluxo - Finanças pessoais" }, body: JSON.stringify({ model: "openrouter/free", temperature: 0, max_tokens: 3000, response_format: { type: "json_object" }, messages: [{ role: "system", content: prompt }, { role: "user", content: [{ type: "text", text: text || "Leia cuidadosamente as páginas anexadas." }, ...imageContent(images)] }] }) });
  if (!response.ok) throw new Error(`OpenRouter ${response.status}: ${(await response.text()).slice(0, 180)}`);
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
  const result: Record<string, unknown> = { document_kind: documentKind, parser: "local-rules", ai_provider: "none", statement_total_cents: amounts.length ? Math.max(...amounts) : null, amount_cents: amounts.length ? Math.max(...amounts) : null, due_on: dates[0] ?? null, transactions: [], future_commitments: [], fields_confidence: "low", review_notes: [`Análise local de contingência para ${fileName}. Nenhuma IA estava disponível.`, ...providerErrors], review_required: true };
  if (!text.trim()) { result.parser = "safe-hold-no-ai"; result.review_notes = ["PDF escaneado retido para revisão manual: OCR local não identificou texto e as IAs estavam indisponíveis.", ...providerErrors]; }
  return result;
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
    const { document_id, page_images = [], extracted_text = "" } = await req.json() as { document_id?: string; page_images?: PageImage[]; extracted_text?: string };
    if (!document_id) return json({ error: "Documento não informado." }, 400);
    const { data: document, error: documentError } = await client.from("flux_documents").select("*").eq("id", document_id).eq("user_id", user.id).single();
    if (documentError || !document?.storage_path) return json({ error: "Documento não encontrado." }, 404);
    const { data: blob, error: downloadError } = await client.storage.from("flux-financial-documents").download(document.storage_path);
    if (downloadError || !blob) return json({ error: "Não foi possível ler o arquivo privado." }, 502);
    const bytes = new Uint8Array(await blob.arrayBuffer());
    let extracted: Record<string, unknown>;
    if ((document.mime_type ?? "").includes("spreadsheet") || document.file_name.toLowerCase().endsWith(".xlsx")) {
      extracted = parseWorkbook(bytes);
    } else {
      if ((!Array.isArray(page_images) || page_images.length === 0) && !extracted_text.trim()) return json({ error: "Este PDF não trouxe texto nem imagens temporárias para análise.", code: "pdf_content_required" }, 422);
      if (page_images.length > 3) return json({ error: "O documento excede o limite seguro de três páginas por análise.", code: "too_many_pages" }, 422);
      extracted = await analyzePdfFromTemporaryImages(page_images, extracted_text, document.file_name);
      extracted = { ...extracted, review_required: true, import_policy: "Never create transactions until the user confirms the preview; use external_key for deduplication.", temporary_images: { pages_sent: page_images.length, persisted: false, deleted_after_analysis: true } };
    }
    const { error: updateError } = await client.from("flux_documents").update({ extracted_data: extracted, status: "review" }).eq("id", document_id).eq("user_id", user.id);
    if (updateError) throw updateError;
    return json({ document_id, status: "review", extracted_data: extracted });
  } catch (error) {
    console.error("Document analysis error", error instanceof Error ? error.message : "unknown");
    const detail = error instanceof Error ? error.message : "erro desconhecido";
    console.error("Document analysis error", detail);
    return json({ error: "Não foi possível analisar o documento.", code: "analysis_failed", detail }, 502);
  }
});
