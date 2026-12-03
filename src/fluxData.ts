import { createClient, type SupabaseClient } from '@supabase/supabase-js';

export type FluxTransaction = { id?: string; user_id: string; account_id?: string | null; category_id?: string | null; kind: 'income' | 'expense' | 'transfer'; description: string; amount_cents: number; occurred_on: string; source?: 'manual' | 'ofx' | 'csv' | 'email' | 'document'; external_key?: string | null; notes?: string | null };
export type FluxAccount = { id?: string; user_id: string; name: string; institution?: string | null; account_type?: 'checking' | 'savings' | 'wallet' | 'cash' | 'other'; opening_balance_cents?: number; active?: boolean };
export type FluxCategory = { id?: string; user_id: string; name: string; kind: 'income' | 'expense'; parent_id?: string | null; slug?: string | null; color?: string | null; is_system?: boolean; sort_order?: number };
export type FluxCreditCard = { id?: string; user_id: string; name: string; institution?: string | null; last_four?: string | null; limit_cents?: number; closing_day?: number | null; due_day?: number | null; active?: boolean };
export type FluxRecurring = { id?: string; user_id: string; account_id?: string | null; category_id?: string | null; kind: 'income' | 'expense'; description: string; amount_cents: number; frequency?: 'monthly' | 'yearly'; day_of_month?: number | null; next_due_on: string; variable_amount?: boolean; active?: boolean; notes?: string | null };
export type FluxDocument = { id?: string; user_id: string; source: 'upload' | 'gmail' | 'outlook'; file_name: string; mime_type?: string | null; storage_path?: string | null; sender?: string | null; subject?: string | null; received_at?: string | null; document_type?: 'bill' | 'invoice' | 'statement' | 'receipt' | 'proof' | 'unknown'; amount_cents?: number | null; due_on?: string | null; status?: 'pending' | 'review' | 'linked' | 'ignored' | 'error'; extracted_data?: Record<string, unknown> };

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined;
const timeoutFetch: typeof fetch = (input, init) => {
  const controller = new AbortController(); const timer = window.setTimeout(() => controller.abort(), 15000);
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
export async function uploadDocument(userId: string, file: File) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const safeName = file.name.replace(/[^a-zA-Z0-9._-]/g, '_');
  const storagePath = `${userId}/${crypto.randomUUID()}-${safeName}`;
  const { error: uploadError } = await fluxSupabase.storage.from('flux-financial-documents').upload(storagePath, file, { contentType: file.type || 'application/octet-stream', upsert: false });
  if (uploadError) throw uploadError;
  return saveDocument({ user_id: userId, source: 'upload', file_name: file.name, mime_type: file.type || null, storage_path: storagePath, status: 'review' });
}
export async function analyzeDocument(documentId: string) {
  if (!fluxSupabase) throw new Error('Supabase ainda não está configurado.');
  const { data, error } = await fluxSupabase.functions.invoke('analyze-document', { body: { document_id: documentId } });
  if (error) throw error;
  return data as { document_id: string; status: 'review'; extracted_data: Record<string, unknown> };
}
