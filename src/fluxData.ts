import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import * as pdfjsLib from 'pdfjs-dist';
import pdfjsWorker from 'pdfjs-dist/build/pdf.worker.min.mjs?url';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfjsWorker;

export type FluxTransaction = { id?: string; user_id: string; account_id?: string | null; category_id?: string | null; kind: 'income' | 'expense' | 'transfer'; description: string; amount_cents: number; occurred_on: string; source?: 'manual' | 'ofx' | 'csv' | 'email' | 'document'; external_key?: string | null; notes?: string | null };
export type FluxAccount = { id?: string; user_id: string; name: string; institution?: string | null; account_type?: 'checking' | 'savings' | 'wallet' | 'cash' | 'other'; opening_balance_cents?: number; active?: boolean };
export type FluxCategory = { id?: string; user_id: string; name: string; kind: 'income' | 'expense'; parent_id?: string | null; slug?: string | null; color?: string | null; is_system?: boolean; sort_order?: number };
export type FluxCreditCard = { id?: string; user_id: string; name: string; institution?: string | null; last_four?: string | null; limit_cents?: number; closing_day?: number | null; due_day?: number | null; active?: boolean };
export type FluxRecurring = { id?: string; user_id: string; account_id?: string | null; category_id?: string | null; kind: 'income' | 'expense'; description: string; amount_cents: number; frequency?: 'monthly' | 'yearly'; day_of_month?: number | null; next_due_on: string; variable_amount?: boolean; active?: boolean; notes?: string | null };
export type FluxDocument = { id?: string; user_id: string; source: 'upload' | 'gmail' | 'outlook'; file_name: string; mime_type?: string | null; storage_path?: string | null; sender?: string | null; subject?: string | null; received_at?: string | null; document_type?: 'bill' | 'invoice' | 'statement' | 'receipt' | 'proof' | 'unknown'; credit_card_id?: string | null; account_id?: string | null; category_id?: string | null; subcategory_id?: string | null; institution?: string | null; document_month?: string | null; period_start?: string | null; period_end?: string | null; upload_fingerprint?: string | null; amount_cents?: number | null; due_on?: string | null; status?: 'pending' | 'review' | 'linked' | 'ignored' | 'error'; extracted_data?: Record<string, unknown> };

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;
const timeoutFetch: typeof fetch = (input, init) => {
  const controller = new AbortController(); const timer = window.setTimeout(() => controller.abort(), 60000);
  return fetch(input, { ...init, signal: controller.signal }).finally(() => window.clearTimeout(timer));
};
export const fluxSupabase = (url && key ? createClient(url, key, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }, global: { fetch: timeoutFetch } }) : null) as unknown as SupabaseClient | null;

export async function listTransactions(userId: string) {
  if (!fluxSupabase) return [] as FluxTransaction[];
  const { data, error } = await fluxSupabase.from('flux_transactions').select('*').eq('user_id', userId).order('occurred_on', { ascending: false });
  if (error) throw error; return (data ?? []) as FluxTransaction[];
}
export async function saveTransaction(transaction: FluxTransaction) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const { data, error } = await fluxSupabase.from('flux_transactions').insert(transaction).select().single();
  if (error) throw error; return data as FluxTransaction;
}
export async function listAccounts(userId: string) {
  if (!fluxSupabase) return [] as FluxAccount[];
  const { data, error } = await fluxSupabase.from('flux_accounts').select('*').eq('user_id', userId).eq('active', true).order('name');
  if (error) throw error; return (data ?? []) as FluxAccount[];
}
export async function listCategories(userId: string) {
  if (!fluxSupabase) return [];
  const { data, error } = await fluxSupabase.from('flux_categories').select('*').eq('user_id', userId).order('name');
  if (error) throw error; return (data ?? []) as FluxCategory[];
}
export async function saveCategory(category: FluxCategory) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const { data, error } = await fluxSupabase.from('flux_categories').upsert(category, { onConflict: 'user_id,name,kind' }).select().single();
  if (error) throw error; return data;
}
export async function saveAccount(account: FluxAccount) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const { data, error } = await fluxSupabase.from('flux_accounts').insert(account).select().single();
  if (error) throw error; return data as FluxAccount;
}
export async function listCreditCards(userId: string) { if (!fluxSupabase) return [] as FluxCreditCard[]; const { data, error } = await fluxSupabase.from('flux_credit_cards').select('*').eq('user_id', userId).eq('active', true).order('name'); if (error) throw error; return (data ?? []) as FluxCreditCard[]; }
export async function saveCreditCard(card: FluxCreditCard) { if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.'); const { data, error } = await fluxSupabase.from('flux_credit_cards').insert(card).select().single(); if (error) throw error; return data as FluxCreditCard; }
export async function listRecurring(userId: string) { if (!fluxSupabase) return [] as FluxRecurring[]; const { data, error } = await fluxSupabase.from('flux_recurring_transactions').select('*').eq('user_id', userId).eq('active', true).order('next_due_on'); if (error) throw error; return (data ?? []) as FluxRecurring[]; }
export async function saveRecurring(item: FluxRecurring) { if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.'); const { data, error } = await fluxSupabase.from('flux_recurring_transactions').insert(item).select().single(); if (error) throw error; return data as FluxRecurring; }
export async function saveDocument(document: FluxDocument) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const { data, error } = await fluxSupabase.from('flux_documents').insert(document).select().single();
  if (error) throw error; return data as FluxDocument;
}
export async function listDocuments(userId: string) {
  if (!fluxSupabase) return [] as FluxDocument[];
  const { data, error } = await fluxSupabase.from('flux_documents').select('*').eq('user_id', userId).order('created_at', { ascending: false });
  if (error) throw error; return (data ?? []) as FluxDocument[];
}
export type DocumentUploadMetadata = { document_type: NonNullable<FluxDocument['document_type']>; credit_card_id?: string | null; credit_card_name?: string | null; account_id?: string | null; institution?: string | null; category_id?: string | null; subcategory_id?: string | null; document_month: string; period_start?: string | null; period_end?: string | null };
const monthLabel = (value: string) => new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric' }).format(new Date(`${value}-01T12:00:00`));
const safeSegment = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^_+|_+$/g, '');

export async function uploadDocument(userId: string, file: File, metadata: DocumentUploadMetadata) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const fingerprintBuffer = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
  const fingerprint = Array.from(new Uint8Array(fingerprintBuffer)).map(byte => byte.toString(16).padStart(2, '0')).join('');
  const { data: existing } = await fluxSupabase.from('flux_documents').select('*').eq('user_id', userId).eq('upload_fingerprint', fingerprint).maybeSingle();
  if (existing) return existing as FluxDocument;
  const [year, month] = metadata.document_month.split('-');
  const cardName = metadata.document_type === 'invoice' ? (metadata.credit_card_name || 'Cartão') : '';
  const generatedName = metadata.document_type === 'invoice' ? `Fatura ${cardName} ${monthLabel(metadata.document_month)}.pdf` : file.name;
  const safeName = safeSegment(generatedName);
  const storagePath = `${userId}/${year}/${month}/${crypto.randomUUID()}-${safeName}`;
  const { error: uploadError } = await fluxSupabase.storage.from('flux-financial-documents').upload(storagePath, file, { contentType: file.type || 'application/octet-stream', upsert: false });
  if (uploadError) throw uploadError;
  return saveDocument({ user_id: userId, source: 'upload', file_name: generatedName, mime_type: file.type || null, storage_path: storagePath, document_type: metadata.document_type, credit_card_id: metadata.credit_card_id ?? null, account_id: metadata.account_id ?? null, category_id: metadata.category_id ?? null, subcategory_id: metadata.subcategory_id ?? null, institution: metadata.institution ?? null, document_month: `${metadata.document_month}-01`, period_start: metadata.period_start ?? null, period_end: metadata.period_end ?? null, upload_fingerprint: fingerprint, status: 'review' });
}
export async function updateDocument(documentId: string, userId: string, patch: Partial<Pick<FluxDocument, 'extracted_data' | 'status' | 'category_id' | 'subcategory_id' | 'institution' | 'document_month' | 'period_start' | 'period_end'>>) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const { data, error } = await fluxSupabase.from('flux_documents').update(patch).eq('id', documentId).eq('user_id', userId).select().single();
  if (error) throw error;
  return data as FluxDocument;
}

type PendingUpload = { file: File; metadata: DocumentUploadMetadata; userId: string };
const pendingUploadDb = 'flux-pending-upload-v1';
export async function savePendingUpload(item: PendingUpload) {
  if (!('indexedDB' in window)) return;
  await new Promise<void>((resolve, reject) => { const request = indexedDB.open(pendingUploadDb, 1); request.onupgradeneeded = () => request.result.createObjectStore('queue'); request.onerror = () => reject(request.error); request.onsuccess = () => { const tx = request.result.transaction('queue', 'readwrite'); tx.objectStore('queue').put(item, 'active'); tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); }; });
}
export async function loadPendingUpload(): Promise<PendingUpload | null> {
  if (!('indexedDB' in window)) return null;
  return new Promise((resolve, reject) => { const request = indexedDB.open(pendingUploadDb, 1); request.onupgradeneeded = () => request.result.createObjectStore('queue'); request.onerror = () => reject(request.error); request.onsuccess = () => { const tx = request.result.transaction('queue', 'readonly'); const get = tx.objectStore('queue').get('active'); get.onsuccess = () => resolve((get.result as PendingUpload | undefined) ?? null); get.onerror = () => reject(get.error); }; });
}
export async function clearPendingUpload() {
  if (!('indexedDB' in window)) return;
  await new Promise<void>((resolve, reject) => { const request = indexedDB.open(pendingUploadDb, 1); request.onerror = () => reject(request.error); request.onsuccess = () => { const tx = request.result.transaction('queue', 'readwrite'); tx.objectStore('queue').delete('active'); tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); }; });
}
export async function downloadDocument(document: FluxDocument) {
  if (!fluxSupabase || !document.storage_path) throw new Error('Arquivo privado não encontrado.');
  const { data, error } = await fluxSupabase.storage.from('flux-financial-documents').download(document.storage_path);
  if (error || !data) throw error ?? new Error('Não foi possível baixar o arquivo privado.');
  return new File([data], document.file_name, { type: document.mime_type ?? data.type ?? 'application/octet-stream' });
}
export type PdfAnalysisInput = { extracted_text: string; page_images: Array<{ page: number; data_url: string }> };

export async function preparePdfForAnalysis(file: File): Promise<PdfAnalysisInput> {
  const pdf = await pdfjsLib.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
  const texts: string[] = [];
  const pages: Array<{ page: number; data_url: string }> = [];
  const pageCount = Math.min(pdf.numPages, 3);
  for (let index = 1; index <= pageCount; index += 1) {
    const page = await pdf.getPage(index);
    const content = await page.getTextContent();
    texts.push(content.items.map(item => 'str' in item ? item.str : '').join(' '));
  }
  const extracted_text = texts.join('\n').replace(/\s+/g, ' ').trim();
  if (extracted_text.length < 120) {
    for (let index = 1; index <= pageCount; index += 1) {
      const page = await pdf.getPage(index);
      const baseViewport = page.getViewport({ scale: 1 });
      const scale = Math.min(2, 1600 / baseViewport.width);
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.ceil(viewport.width);
      canvas.height = Math.ceil(viewport.height);
      const context = canvas.getContext('2d');
      if (!context) throw new Error('Não foi possível preparar a página do PDF.');
      await page.render({ canvasContext: context, viewport }).promise;
      pages.push({ page: index, data_url: canvas.toDataURL('image/jpeg', 0.78) });
      canvas.width = 1;
      canvas.height = 1;
    }
  }
  return { extracted_text, page_images: pages };
}

export async function analyzeDocument(documentId: string, input?: PdfAnalysisInput) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const { data, error } = await fluxSupabase.functions.invoke('analyze-document', { body: { document_id: documentId, ...(input ?? {}) } });
  if (error) {
    const context = (error as { context?: Response }).context;
    if (context) {
      try { const body = await context.clone().json() as { detail?: string; error?: string }; throw new Error(body.detail || body.error || error.message); } catch (contextError) { if (contextError instanceof Error && contextError.message !== error.message) throw contextError; }
    }
    throw error;
  }
  return data as { document_id: string; status: 'review'; extracted_data: Record<string, unknown> };
}
