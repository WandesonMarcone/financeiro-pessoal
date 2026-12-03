import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import * as XLSX from "npm:xlsx@0.18.5";

const cors = { "Access-Control-Allow-Origin": "https://wandesonmarcone.github.io", "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type", "Content-Type": "application/json" };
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

async function analyzePdfWithOpenRouter(key: string, type: string, bytes: Uint8Array) {
  const response = await fetch("https://openrouter.ai/api/v1/responses", { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json", "HTTP-Referer": "https://wandesonmarcone.github.io/financeiro-pessoal/", "X-Title": "Fluxo - Finanças pessoais" }, body: JSON.stringify({ model: "google/gemini-2.5-flash-lite", max_output_tokens: 3000, input: [{ role: "user", content: [{ type: "input_text", text: prompt }, { type: "input_file", filename: "document.pdf", file_data: fileData(type, bytes) }] }], text: { format: { type: "json_object" } } }) });
  if (!response.ok) throw new Error(`OpenRouter ${response.status}`);
  const body = await response.json() as { output_text?: string };
  if (!body.output_text) throw new Error("A IA não retornou análise.");
  return JSON.parse(body.output_text);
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
    const { document_id } = await req.json() as { document_id?: string };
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
      const key = Deno.env.get("OPENROUTER_API_KEY");
      if (!key) return json({ error: "A variável OPENROUTER_API_KEY não está configurada para análise de PDF.", code: "ai_unavailable" }, 503);
      extracted = await analyzePdfWithOpenRouter(key, document.mime_type ?? "application/pdf", bytes);
      extracted = { ...extracted, parser: "openrouter-vision", review_required: true, import_policy: "Never create transactions until the user confirms the preview; use external_key for deduplication." };
    }
    const { error: updateError } = await client.from("flux_documents").update({ extracted_data: extracted, status: "review" }).eq("id", document_id).eq("user_id", user.id);
    if (updateError) throw updateError;
    return json({ document_id, status: "review", extracted_data: extracted });
  } catch (error) {
    console.error("Document analysis error", error instanceof Error ? error.message : "unknown");
    return json({ error: "Não foi possível analisar o documento.", code: "analysis_failed" }, 500);
  }
});
