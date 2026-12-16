import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';
import './auth.css';
import { accountBalance, addMonths, currentMonthKey, formatDateKey, formatMoneyCents, fromCents, localDateKey, monthKeyFromDateKey, monthLabel, suggestedDateForMonth, toCents, totalsForMonth } from './finance';
import { serializeBackup, transactionsToCsv, type FluxoBackup, type RestoreSummary } from './backup';
import { MAX_IMPORT_FILE_BYTES, decodeStatementText, parseStatement, planImport, summarizeImport, type ImportParseResult, type PlannedImportRow } from './importacao';
import { classifyDue, nextOccurrences, todayInSaoPaulo } from './recorrencias';
import { buildInvoices, cardUsageCents, currentCycle, invoiceCycleForDate, invoiceDues, planInstallments, validDay, type Invoice, type InvoiceDue } from './cartao';
import { collapseTransferLegs, planTransfer } from './transferencia';
import { categoryReport, type CategoryReportLine, type CategoryReportSide } from './relatorios';
import { CATEGORY_COLORS, categoryDisplayLabel, categorySlug, categoryUsage, deleteCategoryBlock, isArchivedCategory, kindChangeBlock, selectableCategories, validateCategoryInput } from './categorias';
import { INSTALL_DISMISS_KEY, installInviteDismissed, isIosDevice, isStandaloneDisplay, registerServiceWorker, type BeforeInstallPromptEvent } from './pwa';
import { DEFAULT_EMAIL_TERMS, connectionStatusLabel, parseTermsInput, providerLabel, termsToInput, type EmailProvider } from './email';
import { appUrl, isRecoveryReturn, recoveryErrorMessage, validateNewPassword } from './senha';
import { accountsSummary, categoriesSummary, documentPasswordsSummary, emailSummary, initialSettingsSection, matchesCategorySearch, recurringSummary, type SettingsSectionKey } from './configuracoes';
import { DOCUMENT_PASSWORD_LABEL_SUGGESTIONS, PDF_PASSWORD_REQUIRED_MESSAGE } from './documentPasswords';
import { analyzeDocument, clearPendingUpload, downloadDocument, exportBackup, fluxSupabase, importDocumentTransactions, importStatementTransactions, prepareRestore, restoreBackup, listAccounts, listAliases, listCategories, listCreditCards, listDocuments, listRecurring, listTransactions, loadPendingUpload, preparePdfForAnalysis, saveAccount, saveAlias, saveCategory, saveCreditCard, saveRecurring, saveTransaction, savePendingUpload, syncDocumentDrive, updateAccount, updateCreditCard, updateDocument, updateTransaction, deleteTransaction, uploadDocument, generateRecurringTransactions, markTransactionPaid, ignoreTransaction, checkCardSchema, saveInstallmentPurchase, deleteInstallmentsFrom, payInvoice, checkTransferSchema, saveTransfer, updateTransferGroup, deleteTransferGroup, checkCategoryArchiveSchema, createCategory, updateCategory, deleteCategory, countCategoryUsage, getEmailStatus, startEmailConnect, syncEmailDocuments, disconnectEmail, EmailFunctionError, listDocumentPasswords, saveDocumentPassword, deleteDocumentPassword, unlockDocumentPdf, PdfPasswordProtectedError, DocumentPasswordsFunctionError, type DocumentPasswordsStatus, type EmailStatus, type FluxAccount, type FluxAlias, type FluxCategory, type FluxCreditCard, type FluxDocument, type FluxRecurring } from './fluxData';

type Section = 'overview' | 'transactions' | 'documents' | 'deliveries' | 'settings';
type Transaction = { id: string; description: string; category: string; categoryId: string | null; accountId: string | null; date: string; amountCents: number; kind: 'income' | 'expense' | 'transfer'; transferGroupId?: string | null; transferLeg?: string | null; transferCounterpartAccountId?: string | null; status?: 'paid' | 'pending' | 'ignored' | string | null; source?: string | null; creditCardId?: string | null; installmentGroupId?: string | null; installmentNumber?: number | null; installmentCount?: number | null; invoiceCycle?: string | null; isInvoicePayment?: boolean | null };
const money = (value: number) => formatMoneyCents(toCents(value));
const moneyCents = formatMoneyCents;
const categoryCatalog = [
  { name: 'Mercado', kind: 'expense' as const, children: ['Alimentação', 'Higiene pessoal', 'Limpeza doméstica', 'Bebidas', 'Utilidades'] },
  { name: 'Moradia', kind: 'expense' as const, children: ['Aluguel', 'Condomínio', 'Energia', 'Água', 'Gás', 'Internet e telefone', 'Manutenção'] },
  { name: 'Transporte', kind: 'expense' as const, children: ['Combustível', 'Uber e aplicativos', 'Transporte público', 'Estacionamento', 'Manutenção do veículo', 'Seguro e IPVA'] },
  { name: 'Saúde', kind: 'expense' as const, children: ['Consultas', 'Exames', 'Medicamentos', 'Plano de saúde', 'Odontologia'] },
  { name: 'Educação', kind: 'expense' as const, children: ['Cursos', 'Livros e materiais', 'Mensalidade'] },
  { name: 'Lazer e estilo de vida', kind: 'expense' as const, children: ['Restaurantes', 'Lanches e delivery', 'Entretenimento', 'Viagens', 'Roupas e acessórios'] },
  { name: 'Família e pessoais', kind: 'expense' as const, children: ['Cuidados pessoais', 'Presentes', 'Pets', 'Doações'] },
  { name: 'Serviços financeiros', kind: 'expense' as const, children: ['Tarifas bancárias', 'Juros e multas', 'Seguros', 'Impostos'] },
  { name: 'Receitas', kind: 'income' as const, children: ['Salário', 'Rendimentos', 'Freelance', 'Vendas', 'Reembolsos', 'Outras receitas'] },
];
const flattenCatalog = (userId: string): FluxCategory[] => categoryCatalog.flatMap((group, groupIndex) => [{ user_id: userId, name: group.name, kind: group.kind, slug: group.name.toLowerCase().replace(/[^a-z0-9]+/g, '-'), is_system: true, sort_order: groupIndex * 100 }, ...group.children.map((child, childIndex) => ({ user_id: userId, name: child, kind: group.kind, slug: `${group.name}-${child}`.toLowerCase().replace(/[^a-z0-9]+/g, '-'), is_system: true, sort_order: groupIndex * 100 + childIndex + 1 }))]);
const categoryLabel = (categoryId: string | null | undefined, categories: FluxCategory[]) => categoryDisplayLabel(categories.find(item => item.id === categoryId), categories);
const categoryOptionLabel = (category: FluxCategory, categories: FluxCategory[]) => categoryDisplayLabel(category, categories, { markArchived: true });

function App() {
  const [authenticated, setAuthenticated] = useState<boolean | null>(fluxSupabase ? null : true);
  // Retorno do link "Esqueci minha senha": mostra a tela de definir nova
  // senha antes de entrar, mesmo já havendo sessão criada pelo link.
  const [recoveringPassword, setRecoveringPassword] = useState(() => Boolean(fluxSupabase) && isRecoveryReturn(window.location.hash, window.location.search));
  const [authNotice] = useState(() => recoveryErrorMessage(window.location.hash, window.location.search) ?? '');
  const [section, setSection] = useState<Section>('overview');
  const [transactions, setTransactions] = useState<Transaction[]>([]);
  const [accounts, setAccounts] = useState<FluxAccount[]>([]);
  const [categories, setCategories] = useState<FluxCategory[]>([]);
  const [creditCards, setCreditCards] = useState<FluxCreditCard[]>([]);
  const [recurring, setRecurring] = useState<FluxRecurring[]>([]);
  const [userId, setUserId] = useState<string | null>(null);
  const [loadingData, setLoadingData] = useState(false);
  const [showForm, setShowForm] = useState(false);
  const [editingTransaction, setEditingTransaction] = useState<Transaction | null>(null);
  const [notice, setNotice] = useState('');
  const [reloadNonce, setReloadNonce] = useState(0);
  const [recurringSchemaMissing, setRecurringSchemaMissing] = useState(false);
  const [cardSchemaMissing, setCardSchemaMissing] = useState(false);
  const [transferSchemaMissing, setTransferSchemaMissing] = useState(false);
  const [categoryArchiveSchemaMissing, setCategoryArchiveSchemaMissing] = useState(false);
  const [formCategoryId, setFormCategoryId] = useState('');
  const [showNewCategory, setShowNewCategory] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState('');
  const [newCategoryColor, setNewCategoryColor] = useState('');
  const [creatingCategory, setCreatingCategory] = useState(false);
  const [updateApply, setUpdateApply] = useState<(() => void) | null>(null);
  const [installPrompt, setInstallPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const connected = params.get('email_connected');
    const emailError = params.get('email_error');
    if (!connected && !emailError) return;
    params.delete('email_connected'); params.delete('email_error');
    const clean = `${window.location.pathname}${params.toString() ? `?${params}` : ''}${window.location.hash}`;
    window.history.replaceState(null, '', clean);
    setSection('settings');
    setSettingsInitialSection(initialSettingsSection(window.location.search));
    setNotice(connected
      ? `${connected === 'gmail' ? 'Gmail' : 'Outlook'} conectado (somente leitura). Use "Buscar agora" em Configurações → E-mail para trazer os documentos.`
      : emailError === 'consent_denied'
        ? 'Conexão de e-mail cancelada no provedor. Nada foi conectado.'
        : 'Não foi possível conectar o e-mail. Confira a configuração e tente de novo.');
  }, []);
  const [installDismissed, setInstallDismissed] = useState(() => { try { return installInviteDismissed(window.localStorage.getItem(INSTALL_DISMISS_KEY), Date.now()); } catch { return false; } });
  const [online, setOnline] = useState(() => typeof navigator === 'undefined' || navigator.onLine);
  const standalone = isStandaloneDisplay({ displayModeStandalone: typeof window !== 'undefined' && window.matchMedia?.('(display-mode: standalone)').matches, navigatorStandalone: (navigator as { standalone?: boolean }).standalone });
  const iosDevice = isIosDevice({ userAgent: navigator.userAgent, platform: navigator.platform, maxTouchPoints: navigator.maxTouchPoints });
  const [txCategoryId, setTxCategoryId] = useState('');
  const [settingsInitialSection, setSettingsInitialSection] = useState<SettingsSectionKey | null>(null);
  const [formKind, setFormKind] = useState<'income' | 'expense' | 'transfer'>('expense');
  const [formMethod, setFormMethod] = useState<'account' | 'card'>('account');
  const [formParcelado, setFormParcelado] = useState(false);
  const [formInstallments, setFormInstallments] = useState(2);
  const [formAmountMode, setFormAmountMode] = useState<'total' | 'installment'>('total');
  // Mês navegado (padrão: mês atual em America/Sao_Paulo).
  const [selectedMonth, setSelectedMonth] = useState(() => monthKeyFromDateKey(todayInSaoPaulo()));
  useEffect(() => {
    // PWA: service worker só em produção HTTPS; versão nova avisa e só
    // troca quando tocar em Atualizar (nunca prende em versão velha).
    registerServiceWorker(apply => setUpdateApply(() => apply));
    const onPrompt = (event: Event) => { event.preventDefault(); setInstallPrompt(event as BeforeInstallPromptEvent); };
    const onInstalled = () => setInstallPrompt(null);
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener('beforeinstallprompt', onPrompt);
    window.addEventListener('appinstalled', onInstalled);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => { window.removeEventListener('beforeinstallprompt', onPrompt); window.removeEventListener('appinstalled', onInstalled); window.removeEventListener('online', onOnline); window.removeEventListener('offline', onOffline); };
  }, []);
  useEffect(() => {
    if (!fluxSupabase) return;
    void fluxSupabase.auth.getSession().then(({ data }) => setAuthenticated(Boolean(data.session)));
    const { data } = fluxSupabase.auth.onAuthStateChange((event, session) => { setAuthenticated(Boolean(session)); if (event === 'PASSWORD_RECOVERY') setRecoveringPassword(true); });
    return () => data.subscription.unsubscribe();
  }, []);
  useEffect(() => {
    if (!fluxSupabase || authenticated !== true) return;
    let cancelled = false;
    setLoadingData(true);
    void (async () => {
      try {
        const { data: userData } = await fluxSupabase.auth.getUser();
        const currentUser = userData.user;
        if (!currentUser || cancelled) return;
        setUserId(currentUser.id);
        const [dbTransactions, dbAccounts, dbCategories, dbCards, dbRecurring] = await Promise.all([
          listTransactions(currentUser.id), listAccounts(currentUser.id), listCategories(currentUser.id), listCreditCards(currentUser.id), listRecurring(currentUser.id),
        ]);
        if (cancelled) return;
        const nextAccounts = dbAccounts.length ? dbAccounts : [await saveAccount({ user_id: currentUser.id, name: 'Carteira principal', account_type: 'cash', opening_balance_cents: 0, active: true })];
        setAccounts(nextAccounts);
        setCreditCards(dbCards); setRecurring(dbRecurring);
        let allCategories = dbCategories;
        const catalog = flattenCatalog(currentUser.id);
        if (dbCategories.length < catalog.length) {
          const missing = catalog.filter(item => !dbCategories.some(existing => (existing.name === item.name && existing.kind === item.kind) || (item.slug && existing.slug === item.slug)));
          if (missing.length) await Promise.all(missing.map(item => saveCategory(item)));
          allCategories = await listCategories(currentUser.id);
        }
        const mainByName = new Map(allCategories.filter(item => !item.parent_id).map(item => [item.name, item.id]));
        const childrenWithoutParent = allCategories.filter(item => item.parent_id == null && categoryCatalog.some(group => group.name === item.name));
        if (childrenWithoutParent.length) {
          const childUpdates = catalog.filter(item => item.parent_id == null && categoryCatalog.some(group => group.children.includes(item.name))).map(item => ({ ...item, parent_id: mainByName.get(categoryCatalog.find(group => group.children.includes(item.name))?.name ?? '') ?? null }));
          await Promise.all(childUpdates.filter(item => item.parent_id).map(item => saveCategory(item)));
          allCategories = await listCategories(currentUser.id);
        }
        setCategories(allCategories);
        const mapRows = (rows: typeof dbTransactions) => rows.filter(row => row.status !== 'ignored').map(row => ({ id: row.id ?? crypto.randomUUID(), description: row.description, category: categoryLabel(row.category_id, allCategories), categoryId: row.category_id ?? null, accountId: row.account_id ?? null, date: row.occurred_on, amountCents: row.amount_cents, kind: row.kind, status: row.status ?? 'paid', source: row.source ?? null, creditCardId: row.credit_card_id ?? null, installmentGroupId: row.installment_group_id ?? null, installmentNumber: row.installment_number ?? null, installmentCount: row.installment_count ?? null, invoiceCycle: row.invoice_cycle ?? null, isInvoicePayment: Boolean(row.is_invoice_payment), transferGroupId: row.transfer_group_id ?? null, transferLeg: row.transfer_leg ?? null, transferCounterpartAccountId: row.transfer_counterpart_account_id ?? null }));
        setTransactions(mapRows(dbTransactions));
        // Cartão: sem a migration 20261214170000, compra no cartão e
        // fatura ficam desativados com aviso (nunca viram despesa de conta).
        try { setCardSchemaMissing(!(await checkCardSchema(currentUser.id))); } catch { /* sonda oportunista */ }
        // Transferência: sem a migration 20261214220000, fica desativada
        // com aviso (nunca vira despesa/receita disfarçada).
        try { setTransferSchemaMissing(!(await checkTransferSchema(currentUser.id))); } catch { /* sonda oportunista */ }
        // Categorias: sem a migration 20261215210000, só o arquivar fica
        // desligado com aviso; criar/renomear/cor/excluir já funcionam.
        try { setCategoryArchiveSchemaMissing(!(await checkCategoryArchiveSchema(currentUser.id))); } catch { /* sonda oportunista */ }
        // Recorrências: gera as ocorrências vencidas/de hoje ao abrir.
        // Idempotente (external_key estável); sem a migration de status,
        // não gera nada e avisa em Configurações.
        try {
          const generation = await generateRecurringTransactions(currentUser.id, dbRecurring, dbTransactions);
          if (!cancelled && generation.schemaMissing) setRecurringSchemaMissing(true);
          if (!cancelled && generation.generated > 0) {
            setTransactions(mapRows(await listTransactions(currentUser.id)));
            setNotice(`${generation.generated} lançamento(s) de recorrência gerado(s) como a vencer. Confira em Vencimentos na visão geral.`);
          }
        } catch { /* geração é oportunista; o botão manual mostra o erro */ }
      } catch (error) { if (!cancelled) setNotice(error instanceof Error ? `Não foi possível carregar seus dados: ${error.message}` : 'Não foi possível carregar seus dados.'); }
      finally { if (!cancelled) setLoadingData(false); }
    })();
    return () => { cancelled = true; };
  }, [authenticated, reloadNonce]);
  const todayKey = todayInSaoPaulo();
  const currentMonth = monthKeyFromDateKey(todayKey);
  const monthKey = selectedMonth;
  const totals = useMemo(() => totalsForMonth(transactions, monthKey), [transactions, monthKey]);
  const monthTransactions = useMemo(
    () => transactions.filter(row => monthKeyFromDateKey(row.date) === monthKey),
    [transactions, monthKey],
  );
  const balances = useMemo(
    () => accounts.map(account => ({
      account,
      balance: accountBalance(account.opening_balance_cents ?? 0, account.id ?? '', transactions, todayKey, monthKey),
    })),
    [accounts, transactions, todayKey, monthKey],
  );
  const unassignedCount = useMemo(
    () => transactions.filter(row => !row.accountId && !row.creditCardId && !row.isInvoicePayment && row.kind !== 'transfer' && row.status !== 'ignored').length,
    [transactions],
  );
  const due = useMemo(
    () => classifyDue(transactions.filter((row): row is Transaction & { kind: 'income' | 'expense' } => row.status === 'pending' && row.kind !== 'transfer'), todayInSaoPaulo()),
    [transactions],
  );
  // Faturas fechadas com saldo restante entram nos mesmos Vencimentos.
  const invoiceDue = useMemo(
    () => classifyDue(invoiceDues(creditCards, transactions, todayKey), todayKey),
    [creditCards, transactions, todayKey],
  );
  const dueAlertCount = due.overdue.length + due.today.length
    + invoiceDue.overdue.length + invoiceDue.today.length;
  if (fluxSupabase && recoveringPassword) return <NewPasswordScreen onDone={() => setRecoveringPassword(false)} />;
  if (authenticated === null) return <div className="auth-loading">Carregando sua sessão…</div>;
  if (fluxSupabase && !authenticated) return <AuthScreen initialMessage={authNotice} />;
  function openNewForm() {
    setEditingTransaction(null); setFormKind('expense'); setFormMethod('account');
    setFormParcelado(false); setFormInstallments(2); setFormAmountMode('total');
    setFormCategoryId(''); setShowNewCategory(false); setNewCategoryName(''); setNewCategoryColor('');
    setShowForm(true);
  }
  function openEditForm(row: Transaction) {
    setEditingTransaction(row); setFormKind(row.kind);
    setFormMethod(row.creditCardId ? 'card' : 'account');
    setFormParcelado(false); setFormCategoryId(row.categoryId ?? '');
    setShowNewCategory(false); setNewCategoryName(''); setNewCategoryColor('');
    setShowForm(true);
  }
  // Criar categoria sem sair do lançamento e sem perder o digitado:
  // o formulário continua aberto, a nova já nasce selecionada.
  async function createCategoryFromForm() {
    if (formKind === 'transfer') return;
    const error = validateCategoryInput(categories, { name: newCategoryName, kind: formKind, color: newCategoryColor || null });
    if (error) { setNotice(error); return; }
    const name = newCategoryName.trim();
    setCreatingCategory(true);
    try {
      const saved = fluxSupabase && userId
        ? await createCategory({ user_id: userId, name, kind: formKind, parent_id: null, slug: categorySlug(name), color: newCategoryColor || null, sort_order: 900 })
        : { id: crypto.randomUUID(), user_id: userId ?? 'local', name, kind: formKind, parent_id: null, slug: categorySlug(name), color: newCategoryColor || null, is_system: false, sort_order: 900 };
      setCategories(current => [...current, saved]);
      setFormCategoryId(saved.id ?? '');
      setShowNewCategory(false); setNewCategoryName(''); setNewCategoryColor('');
      setNotice(`Categoria "${name}" criada e já selecionada neste lançamento.`);
    } catch (err) { setNotice(err instanceof Error ? err.message : 'Não foi possível criar a categoria.'); }
    finally { setCreatingCategory(false); }
  }
  async function promptInstall() {
    if (!installPrompt) return;
    await installPrompt.prompt();
    const choice = await installPrompt.userChoice.catch(() => null);
    if (choice?.outcome === 'accepted') setInstallPrompt(null);
  }
  function dismissInstall() {
    setInstallDismissed(true);
    try { window.localStorage.setItem(INSTALL_DISMISS_KEY, String(Date.now())); } catch { /* sem storage, só nesta visita */ }
  }
  // Origem/destino de uma transferência a partir de qualquer perna.
  function transferAccounts(row: Transaction) {
    const fromId = row.transferLeg === 'in' ? row.transferCounterpartAccountId : row.accountId;
    const toId = row.transferLeg === 'in' ? row.accountId : row.transferCounterpartAccountId;
    return { fromId: fromId ?? '', toId: toId ?? '' };
  }
  async function saveTransactionForm(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault(); const form = event.currentTarget; const data = new FormData(form);
    const kind = formKind;
    const amountCents = toCents(Number(data.get('amount')));
    const description = String(data.get('description')).trim();
    const date = String(data.get('date'));
    if (kind === 'transfer') {
      // Transferência não é receita nem despesa: duas pernas ligadas
      // pelo grupo, fora dos totais/relatórios, dentro dos dois saldos.
      const fromAccount = accounts.find(item => item.id === String(data.get('from_account_id') || ''));
      const toAccount = accounts.find(item => item.id === String(data.get('to_account_id') || ''));
      if (editingTransaction && !editingTransaction.transferGroupId) { setNotice('Esta transferência antiga não tem a outra perna registrada, então não dá para editar o par. Exclua ela e registre a transferência de novo.'); return; }
      if (fluxSupabase && transferSchemaMissing) { setNotice('Transferência ainda não está ativa: falta aplicar a migration da transferência (20261214220000) no Supabase. Nada foi gravado — ela não virou despesa/receita.'); return; }
      try {
        const groupId = editingTransaction?.transferGroupId ?? crypto.randomUUID();
        const planned = planTransfer({
          fromAccountId: fromAccount?.id ?? '', toAccountId: toAccount?.id ?? '',
          fromName: fromAccount?.name, toName: toAccount?.name,
          amountCents, date, description, groupId,
        });
        const localLegs: Transaction[] = planned.map(leg => ({
          id: crypto.randomUUID(), description: leg.description, category: 'Transferência',
          categoryId: null, accountId: leg.accountId, date: leg.date,
          amountCents: leg.amountCents, kind: 'transfer', status: 'paid',
          transferGroupId: groupId, transferLeg: leg.leg,
          transferCounterpartAccountId: leg.counterpartAccountId,
        }));
        if (fluxSupabase && userId) {
          if (editingTransaction?.transferGroupId) {
            await updateTransferGroup({
              groupId, userId, fromAccountId: fromAccount!.id!, toAccountId: toAccount!.id!,
              description: planned[0].description, amountCents, date,
            });
            setNotice(`Transferência atualizada: ${moneyCents(amountCents)} de ${fromAccount!.name} para ${toAccount!.name}. As duas pernas foram alteradas juntas.`);
          } else {
            const result = await saveTransfer(planned.map(leg => ({
              user_id: userId, account_id: leg.accountId, category_id: null,
              kind: 'transfer' as const, description: leg.description,
              amount_cents: leg.amountCents, occurred_on: leg.date, source: 'manual' as const,
              external_key: leg.externalKey, status: 'paid' as const,
              transfer_group_id: groupId, transfer_leg: leg.leg,
              transfer_counterpart_account_id: leg.counterpartAccountId,
            })));
            setNotice(result.skipped
              ? 'Essa transferência já existia; nada foi duplicado.'
              : `Transferência salva: ${moneyCents(amountCents)} de ${fromAccount!.name} para ${toAccount!.name}. Ela move o saldo das duas contas e não conta como receita nem despesa.`);
          }
          setReloadNonce(value => value + 1);
        } else if (editingTransaction?.transferGroupId) {
          setTransactions(current => [...localLegs, ...current.filter(row => row.transferGroupId !== groupId)]);
          setNotice('Transferência atualizada nesta versão local.');
        } else {
          setTransactions(current => [...localLegs, ...current]);
          setNotice('Transferência salva nesta versão local.');
        }
        setShowForm(false); setEditingTransaction(null); form.reset();
      } catch (error) { setNotice(error instanceof Error ? error.message : 'Não foi possível salvar a transferência.'); }
      return;
    }
    const categoryId = formCategoryId;
    const selectedCategory = categories.find(item => item.id === categoryId && item.kind === kind);
    if (!selectedCategory) { setNotice('Selecione uma categoria válida para o tipo de lançamento.'); return; }
    if (!(amountCents > 0)) { setNotice('Informe um valor maior que zero.'); return; }
    // Compra no cartão é despesa sem conta: entra nos totais do mês da
    // compra/parcela e só sai da conta quando a fatura for paga.
    const useCard = kind === 'expense' && formMethod === 'card';
    const card = useCard ? creditCards.find(item => item.id === String(data.get('credit_card_id') || '')) : undefined;
    if (useCard && !card?.id) { setNotice('Selecione o cartão da compra (cadastre em Configurações se ainda não tiver).'); return; }
    const closingDay = card ? validDay(card.closing_day) : null;
    if (useCard && closingDay == null) { setNotice(`Configure o dia de fechamento e de vencimento do cartão ${card?.name} em Configurações antes de lançar compra nele.`); return; }
    if (useCard && fluxSupabase && cardSchemaMissing) { setNotice('Compra no cartão ainda não está ativa: falta aplicar a migration do cartão (20261214170000) no Supabase. Nada foi gravado — a compra não virou despesa de conta.'); return; }
    const accountId = useCard ? null : String(data.get('account_id') || '') || null;
    const invoiceCycle = useCard && closingDay != null ? invoiceCycleForDate(date, closingDay) : null;
    const patch = { account_id: accountId, category_id: selectedCategory.id, kind, description, amount_cents: amountCents, occurred_on: date, credit_card_id: useCard ? card!.id! : null, invoice_cycle: invoiceCycle };
    const localRow = (id: string): Transaction => ({ id, description, category: categoryLabel(selectedCategory.id, categories), categoryId: selectedCategory.id ?? null, accountId, date, amountCents, kind, creditCardId: patch.credit_card_id, invoiceCycle, installmentGroupId: editingTransaction?.installmentGroupId ?? null, installmentNumber: editingTransaction?.installmentNumber ?? null, installmentCount: editingTransaction?.installmentCount ?? null });
    try {
      if (!editingTransaction && useCard && formParcelado) {
        // Parcelado: N lançamentos mensais, resto na primeira parcela,
        // cada um na fatura do ciclo dele. Grupo + external_key estável
        // impedem duplicar ao gerar de novo.
        const groupId = crypto.randomUUID();
        const planned = planInstallments({
          description, count: formInstallments, firstDate: date,
          closingDay: closingDay!, groupId,
          ...(formAmountMode === 'total' ? { totalCents: amountCents } : { installmentCents: amountCents }),
        });
        const rows = planned.map(item => ({
          user_id: userId ?? 'local', account_id: null, category_id: selectedCategory.id,
          credit_card_id: card!.id!, kind: 'expense' as const, description: item.description,
          amount_cents: item.amountCents, occurred_on: item.date, source: 'manual' as const,
          external_key: item.externalKey, installment_group_id: groupId,
          installment_number: item.number, installment_count: item.count,
          invoice_cycle: item.invoiceCycle, status: 'paid' as const,
        }));
        if (fluxSupabase && userId) {
          const result = await saveInstallmentPurchase(rows);
          setNotice(`Compra parcelada salva: ${result.inserted} parcela(s) em ${formInstallments}x no cartão ${card!.name}${result.skipped ? `, ${result.skipped} já existia(m)` : ''}. Cada parcela entra na fatura do mês dela.`);
          setReloadNonce(value => value + 1);
        } else {
          setTransactions(current => [...rows.map(row => ({ id: crypto.randomUUID(), description: row.description, category: categoryLabel(selectedCategory.id, categories), categoryId: selectedCategory.id ?? null, accountId: null, date: row.occurred_on, amountCents: row.amount_cents, kind: 'expense' as const, creditCardId: row.credit_card_id, invoiceCycle: row.invoice_cycle, installmentGroupId: groupId, installmentNumber: row.installment_number, installmentCount: row.installment_count })), ...current]);
          setNotice('Compra parcelada salva nesta versão local.');
        }
      } else if (fluxSupabase && userId) {
        if (editingTransaction) {
          // Editar uma parcela muda só ela; as outras do grupo ficam.
          await updateTransaction(editingTransaction.id, userId, patch);
          setTransactions(current => current.map(row => row.id === editingTransaction.id ? localRow(row.id) : row));
          setNotice(editingTransaction.installmentGroupId ? 'Parcela atualizada. As outras parcelas do grupo não foram alteradas.' : 'Lançamento atualizado.');
        } else {
          const saved = await saveTransaction({ user_id: userId, ...patch, source: 'manual' });
          setTransactions(current => [localRow(saved.id ?? crypto.randomUUID()), ...current]);
          setNotice(useCard ? `Compra salva no cartão ${card!.name}, na fatura de ${monthLabel(invoiceCycle!)}. Ela não mexe no saldo da conta até a fatura ser paga.` : 'Lançamento salvo no Supabase.');
        }
      } else if (editingTransaction) {
        setTransactions(current => current.map(row => row.id === editingTransaction.id ? localRow(row.id) : row));
        setNotice('Lançamento atualizado nesta versão local.');
      } else {
        setTransactions(current => [localRow(crypto.randomUUID()), ...current]);
        setNotice('Lançamento salvo nesta versão local.');
      }
      setShowForm(false); setEditingTransaction(null); form.reset();
    } catch (error) { setNotice(error instanceof Error ? `Não foi possível salvar: ${error.message}` : 'Não foi possível salvar o lançamento.'); }
  }
  async function removeTransaction(row: Transaction) {
    // Transferência: exclui as duas pernas juntas, nunca uma só.
    if (row.kind === 'transfer') {
      const { fromId, toId } = transferAccounts(row);
      const fromName = accounts.find(item => item.id === fromId)?.name ?? 'origem';
      const toName = accounts.find(item => item.id === toId)?.name ?? 'destino';
      const question = row.transferGroupId
        ? `Excluir a transferência de ${moneyCents(row.amountCents)} de ${fromName} para ${toName}? As duas pernas são excluídas juntas e os saldos voltam.`
        : `Excluir esta transferência de ${moneyCents(row.amountCents)}? Ela não tem a outra perna registrada (veio de documento/backup antigo).`;
      if (!window.confirm(question)) return;
      try {
        if (fluxSupabase && userId) {
          if (row.transferGroupId) await deleteTransferGroup(row.transferGroupId, userId);
          else await deleteTransaction(row.id, userId);
        }
        setTransactions(current => row.transferGroupId
          ? current.filter(item => item.transferGroupId !== row.transferGroupId)
          : current.filter(item => item.id !== row.id));
        setNotice('Transferência excluída (as duas pernas).');
      } catch (error) { setNotice(error instanceof Error ? `Não foi possível excluir: ${error.message}` : 'Não foi possível excluir a transferência.'); }
      return;
    }
    const generated = row.source === 'recurring';
    // Parcela: pergunta se exclui só ela ou também as restantes do grupo.
    let deleteRest = false;
    if (row.installmentGroupId && row.installmentNumber) {
      deleteRest = window.confirm(`"${row.description}" é a parcela ${row.installmentNumber}/${row.installmentCount ?? '?'} de uma compra parcelada.\n\nOK = excluir esta e as parcelas restantes do grupo.\nCancelar = excluir só esta parcela.`);
      if (!deleteRest && !window.confirm(`Excluir só a parcela "${row.description}" de ${moneyCents(row.amountCents)}? As outras parcelas continuam.`)) return;
    } else {
      const question = row.isInvoicePayment
        ? `Desfazer o pagamento "${row.description}" de ${moneyCents(row.amountCents)}? O valor volta para a conta e a fatura volta a aguardar pagamento. Nenhuma compra é apagada.`
        : generated
          ? `Descartar a ocorrência "${row.description}" de ${moneyCents(row.amountCents)}? Ela sai dos vencimentos e não volta a ser gerada.`
          : `Excluir o lançamento "${row.description}" de ${moneyCents(row.amountCents)}? Essa ação não pode ser desfeita.`;
      if (!window.confirm(question)) return;
    }
    try {
      // Ocorrência gerada: ignora sem apagar, para não renascer.
      if (fluxSupabase && userId) {
        if (generated) await ignoreTransaction(row.id, userId);
        else if (deleteRest && row.installmentGroupId && row.installmentNumber) await deleteInstallmentsFrom(row.installmentGroupId, row.installmentNumber, userId);
        else await deleteTransaction(row.id, userId);
      }
      setTransactions(current => deleteRest && row.installmentGroupId
        ? current.filter(item => !(item.installmentGroupId === row.installmentGroupId && (item.installmentNumber ?? 0) >= (row.installmentNumber ?? 0)))
        : current.filter(item => item.id !== row.id));
      setNotice(row.isInvoicePayment ? 'Pagamento desfeito: a fatura voltou a aguardar pagamento.' : generated ? 'Ocorrência descartada; ela não será gerada de novo.' : deleteRest ? 'Parcelas restantes excluídas.' : 'Lançamento excluído.');
    } catch (error) { setNotice(error instanceof Error ? `Não foi possível excluir: ${error.message}` : 'Não foi possível excluir o lançamento.'); }
  }
  async function markPaid(row: Transaction) {
    try {
      if (fluxSupabase && userId) await markTransactionPaid(row.id, userId);
      setTransactions(current => current.map(item => item.id === row.id ? { ...item, status: 'paid' } : item));
      setNotice(row.kind === 'income' ? 'Marcado como recebido.' : 'Marcado como pago.');
    } catch (error) { setNotice(error instanceof Error ? `Não foi possível marcar: ${error.message}` : 'Não foi possível marcar como pago.'); }
  }
  async function generateNow() {
    if (!userId) return 'Entre para gerar os lançamentos das recorrências.';
    const [dbTransactions, dbRecurring] = await Promise.all([listTransactions(userId), listRecurring(userId)]);
    const generation = await generateRecurringTransactions(userId, dbRecurring, dbTransactions);
    if (generation.schemaMissing) {
      setRecurringSchemaMissing(true);
      return 'A geração ainda não está ativa: falta aplicar a migration de status (20261211140000) no Supabase. Nada foi gerado.';
    }
    setRecurringSchemaMissing(false);
    if (generation.generated > 0) setReloadNonce(value => value + 1);
    return generation.generated > 0
      ? `${generation.generated} lançamento(s) gerado(s) como a vencer${generation.skipped ? `, ${generation.skipped} já existia(m)` : ''}${generation.capped ? ' (teto da rodada atingido; rode de novo para o restante)' : ''}.`
      : 'Nada novo para gerar: as ocorrências vencidas já existem.';
  }
  const nav = (next: Section) => { setSection(next); setNotice(''); };
  // A sessão é opcional durante o desenvolvimento local; o build publicado exige Supabase.
  // @ts-ignore JSX narrows the configured client at runtime.
  return <div className="app-shell"><aside className="sidebar"><div className="brand"><div className="brand-mark">F</div><div><strong>Fluxo</strong><span>finanças pessoais</span></div></div><nav aria-label="Navegação principal"><button className={section === 'overview' ? 'active' : ''} onClick={() => nav('overview')}>Visão geral{dueAlertCount > 0 ? ` (${dueAlertCount})` : ''}</button><button className={section === 'transactions' ? 'active' : ''} onClick={() => nav('transactions')}>Lançamentos</button><button className={section === 'documents' ? 'active' : ''} onClick={() => nav('documents')}>Documentos</button></nav><button className="settings-link" onClick={() => nav('settings')}>Configurações</button>{fluxSupabase && <button className="quiet-sidebar" onClick={() => void fluxSupabase.auth.signOut()}>Sair</button>}<div className="sidebar-footer"><span className="status-dot"/>Modo gratuito · dados protegidos</div></aside><main className="content"><header className="topbar"><div><p className="eyebrow">{monthLabel(monthKey).toLocaleUpperCase('pt-BR')}{monthKey !== currentMonth ? ' · MÊS NAVEGADO' : ''}</p><h1>{sectionTitle(section)}</h1></div><button className="primary" onClick={openNewForm}>+ Novo lançamento</button></header>{(section === 'overview' || section === 'transactions') && <div className="month-nav" aria-label="Navegação por mês"><button type="button" className="secondary" aria-label="Mês anterior" onClick={() => setSelectedMonth(value => addMonths(value, -1))}>‹</button><strong>{monthLabel(monthKey)}</strong><button type="button" className="secondary" aria-label="Próximo mês" onClick={() => setSelectedMonth(value => addMonths(value, 1))}>›</button>{monthKey !== currentMonth && <button type="button" className="text-button" onClick={() => setSelectedMonth(currentMonth)}>Hoje</button>}</div>}{loadingData && <div className="notice">Sincronizando seus dados…</div>}{!online && <div className="notice offline-notice">Sem internet: o app abriu do aparelho, mas seus dados vivem no Supabase e precisam de conexão para carregar e salvar. Nada é fingido como salvo offline.</div>}{updateApply && <div className="notice update-notice"><span>Nova versão do Fluxo disponível.</span><button type="button" className="secondary" onClick={() => updateApply()}>Atualizar agora</button><button type="button" className="text-button" onClick={() => setUpdateApply(null)}>Depois</button></div>}{!standalone && !installDismissed && installPrompt && <div className="notice install-notice"><span>Instale o Fluxo no celular para abrir como aplicativo, sem passar pelo navegador.</span><button type="button" className="secondary" onClick={() => void promptInstall()}>Instalar no celular</button><button type="button" className="text-button" onClick={dismissInstall}>Agora não</button></div>}{notice && <div className="notice">{notice}</div>}{section === 'overview' && <Overview totals={totals} monthKey={monthKey} isCurrentMonth={monthKey === currentMonth} transactions={monthTransactions} allTransactions={transactions} balances={balances} unassignedCount={unassignedCount} due={due} invoiceDue={invoiceDue} creditCards={creditCards} accounts={accounts} userId={userId} todayKey={todayKey} cardSchemaMissing={cardSchemaMissing} onNavigate={target => { if (target === 'settings') setSettingsInitialSection('email'); nav(target); }} onMarkPaid={row => void markPaid(row)} onChanged={() => setReloadNonce(value => value + 1)} onNotice={setNotice} onLocalAdd={row => setTransactions(current => [row, ...current])} onLocalRemove={id => setTransactions(current => current.filter(item => item.id !== id))} onCategoryFilter={categoryId => { setTxCategoryId(categoryId); nav('transactions'); }} categories={categories} />}{section === 'transactions' && <Transactions rows={monthTransactions} monthKey={monthKey} categories={categories} userId={userId} accounts={accounts} categoryId={txCategoryId} onCategoryIdChange={setTxCategoryId} onImported={() => setReloadNonce(value => value + 1)} onEdit={openEditForm} onDelete={row => void removeTransaction(row)} onMarkPaid={row => void markPaid(row)} />}{section === 'documents' && <DocumentsV3 userId={userId} accounts={accounts} cards={creditCards} categories={categories} onNotice={setNotice} />}{section === 'deliveries' && <Deliveries />}{section === 'settings' && <Settings initialSection={settingsInitialSection} onNavigate={nav} userId={userId} accounts={accounts} categories={categories} creditCards={creditCards} recurring={recurring} onAccountSaved={account => setAccounts(items => items.some(item => item.id === account.id) ? items.map(item => item.id === account.id ? account : item) : [...items, account])} onCardSaved={card => setCreditCards(items => items.some(item => item.id === card.id) ? items.map(item => item.id === card.id ? card : item) : [...items, card])} onRecurringSaved={item => setRecurring(items => [...items, item])} onDataRestored={() => setReloadNonce(value => value + 1)} onGenerateNow={generateNow} recurringSchemaMissing={recurringSchemaMissing} cardSchemaMissing={cardSchemaMissing} transferSchemaMissing={transferSchemaMissing} transactions={transactions} categoryArchiveSchemaMissing={categoryArchiveSchemaMissing} onCategorySaved={category => setCategories(items => items.some(item => item.id === category.id) ? items.map(item => item.id === category.id ? category : item) : [...items, category])} onCategoryDeleted={id => setCategories(items => items.filter(item => item.id !== id))} installPromptAvailable={Boolean(installPrompt)} onInstall={() => void promptInstall()} iosDevice={iosDevice} standalone={standalone} />}</main>{showForm && <div className="modal-backdrop"><form className="modal" onSubmit={saveTransactionForm}><div className="modal-head"><div><p className="eyebrow">REGISTRO MANUAL</p><h2>{editingTransaction ? 'Editar lançamento' : 'Novo lançamento'}</h2></div><button type="button" className="icon-button" onClick={() => { setShowForm(false); setEditingTransaction(null); }}>×</button></div>
<label>{formKind === 'transfer' ? 'Descrição (opcional)' : 'Descrição'}<input name="description" required={formKind !== 'transfer'} placeholder={formKind === 'transfer' ? 'Ex.: guardar para a viagem' : 'Ex.: compra no mercado'} defaultValue={editingTransaction?.description ?? ''} /></label>
<div className="form-grid"><label>Tipo<select name="kind" value={formKind} disabled={editingTransaction?.kind === 'transfer'} onChange={event => { const next = event.target.value as 'income' | 'expense' | 'transfer'; setFormKind(next); if (next !== 'expense') { setFormMethod('account'); setFormParcelado(false); } if (next !== 'transfer' && !categories.some(item => item.id === formCategoryId && item.kind === next)) setFormCategoryId(''); setShowNewCategory(false); }}><option value="expense">Despesa</option><option value="income">Receita</option>{(!editingTransaction || editingTransaction.kind === 'transfer') && <option value="transfer">Transferência entre contas</option>}</select></label>{formKind !== 'transfer' && <label>Categoria<select name="category_id" required value={formCategoryId} onChange={event => setFormCategoryId(event.target.value)}><option value="">Selecione uma categoria</option>{selectableCategories(categories, formKind, editingTransaction?.categoryId).map(item => <option key={item.id} value={item.id}>{categoryOptionLabel(item, categories)}</option>)}</select><button type="button" className="text-button new-category-toggle" onClick={() => setShowNewCategory(value => !value)}>{showNewCategory ? 'Cancelar nova categoria' : '+ Nova categoria'}</button></label>}</div>
{formKind !== 'transfer' && showNewCategory && <div className="new-category-box"><label>Nome da nova categoria de {formKind === 'income' ? 'receita' : 'despesa'}<input value={newCategoryName} onChange={event => setNewCategoryName(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); void createCategoryFromForm(); } }} placeholder={formKind === 'income' ? 'Ex.: Aluguel recebido' : 'Ex.: Academia'} maxLength={60} /></label><div className="color-palette" role="radiogroup" aria-label="Cor da categoria"><button type="button" className={`color-swatch none${newCategoryColor === '' ? ' selected' : ''}`} title="Sem cor" aria-label="Sem cor" onClick={() => setNewCategoryColor('')} />{CATEGORY_COLORS.map(color => <button type="button" key={color.value} className={`color-swatch${newCategoryColor === color.value ? ' selected' : ''}`} style={{ background: color.value }} title={color.label} aria-label={color.label} onClick={() => setNewCategoryColor(color.value)} />)}</div><button type="button" className="secondary" disabled={creatingCategory || !newCategoryName.trim()} onClick={() => void createCategoryFromForm()}>{creatingCategory ? 'Criando…' : 'Criar e selecionar'}</button><p className="muted">O que você já digitou neste lançamento continua aqui.</p></div>}
{formKind === 'transfer' && <>
  <div className="form-grid"><label>Conta de origem<select name="from_account_id" required defaultValue={editingTransaction?.kind === 'transfer' ? transferAccounts(editingTransaction).fromId : accounts[0]?.id ?? ''}>{accounts.length === 0 && <option value="">Sem conta cadastrada</option>}{accounts.map(account => <option key={account.id} value={account.id}>{account.name}{account.institution ? ` · ${account.institution}` : ''}</option>)}</select></label><label>Conta de destino<select name="to_account_id" required defaultValue={editingTransaction?.kind === 'transfer' ? transferAccounts(editingTransaction).toId : accounts[1]?.id ?? ''}>{accounts.length < 2 && <option value="">Cadastre outra conta em Configurações</option>}{accounts.map(account => <option key={account.id} value={account.id}>{account.name}{account.institution ? ` · ${account.institution}` : ''}</option>)}</select></label></div>
  {transferSchemaMissing && fluxSupabase && <div className="notice">Transferência ainda não está ativa: falta aplicar a migration da transferência (20261214220000) no Supabase. Até lá, nada é gravado como transferência.</div>}
  <p className="muted">A transferência só move o saldo de uma conta para outra: não conta como receita nem despesa nos totais do mês e nos relatórios. Editar ou excluir mexe nas duas pernas juntas.</p>
</>}
{formKind === 'expense' && <label>Pagar com<select value={formMethod} onChange={event => { const next = event.target.value as 'account' | 'card'; setFormMethod(next); if (next === 'account') setFormParcelado(false); }}><option value="account">Conta (sai do saldo)</option><option value="card">Cartão de crédito (vai para a fatura)</option></select></label>}
{formKind === 'expense' && formMethod === 'card' ? <>
  <label>Cartão<select name="credit_card_id" required defaultValue={editingTransaction?.creditCardId ?? creditCards[0]?.id ?? ''}>{creditCards.length === 0 && <option value="">Sem cartão cadastrado — cadastre em Configurações</option>}{creditCards.map(card => <option key={card.id} value={card.id}>{card.name}{card.institution ? ` · ${card.institution}` : ''}{validDay(card.closing_day) == null || validDay(card.due_day) == null ? ' · configure fechamento/vencimento' : ` · fecha dia ${card.closing_day}, vence dia ${card.due_day}`}</option>)}</select></label>
  {cardSchemaMissing && fluxSupabase && <div className="notice">Compra no cartão ainda não está ativa: falta aplicar a migration do cartão (20261214170000) no Supabase. Até lá, nada é gravado como cartão.</div>}
  {!editingTransaction && <label className="checkbox-label"><input type="checkbox" checked={formParcelado} onChange={event => setFormParcelado(event.target.checked)} /> Compra parcelada</label>}
  {!editingTransaction && formParcelado && <div className="form-grid"><label>Parcelas<select value={formInstallments} onChange={event => setFormInstallments(Number(event.target.value))}>{Array.from({ length: 23 }, (_, index) => index + 2).map(n => <option key={n} value={n}>{n}x</option>)}</select></label><label>Valor informado<select value={formAmountMode} onChange={event => setFormAmountMode(event.target.value as 'total' | 'installment')}><option value="total">Valor total da compra</option><option value="installment">Valor de cada parcela</option></select></label></div>}
  {editingTransaction?.installmentGroupId && <p className="muted">Editando só a parcela {editingTransaction.installmentNumber}/{editingTransaction.installmentCount}. As outras parcelas do grupo não mudam.</p>}
  <p className="muted">A compra conta como despesa no mês dela{formParcelado && !editingTransaction ? ' (cada parcela no mês dela)' : ''} e não mexe no saldo da conta. O dinheiro só sai da conta quando você pagar a fatura — e esse pagamento não conta como despesa de novo.</p>
</> : formKind === 'transfer' ? null : <label>Conta<select name="account_id" defaultValue={editingTransaction?.accountId ?? accounts[0]?.id ?? ''}>{accounts.length === 0 && <option value="">Sem conta cadastrada</option>}{accounts.map(account => <option key={account.id} value={account.id}>{account.name}{account.institution ? ` · ${account.institution}` : ''}</option>)}</select></label>}
<div className="form-grid"><label>Data<input name="date" type="date" required defaultValue={editingTransaction?.date ?? suggestedDateForMonth(monthKey, todayKey)} /></label><label>{formParcelado && !editingTransaction ? (formAmountMode === 'total' ? 'Valor total' : 'Valor da parcela') : 'Valor'}<input name="amount" type="number" step="0.01" min="0.01" required placeholder="0,00" defaultValue={editingTransaction ? fromCents(editingTransaction.amountCents) : undefined} /></label></div>
<button className="primary" type="submit">{editingTransaction ? 'Salvar alterações' : formKind === 'transfer' ? 'Salvar transferência' : formParcelado && formMethod === 'card' ? `Salvar em ${formInstallments}x no cartão` : 'Salvar lançamento'}</button></form></div>}</div>;
}
const sectionTitle = (section: Section) => ({ overview: 'Visão geral', transactions: 'Lançamentos', documents: 'Documentos', deliveries: 'Controle de entregas', settings: 'Configurações' }[section]);
function AuthScreen({ initialMessage = '' }: { initialMessage?: string }) {
  const [email, setEmail] = useState(''); const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false); const [message, setMessage] = useState(initialMessage);
  async function submit(event: React.FormEvent) {
    event.preventDefault(); if (!fluxSupabase) return; setBusy(true); setMessage('');
    try {
      const result = await fluxSupabase.auth.signInWithPassword({ email, password });
      if (result.error) throw result.error;
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Não foi possível entrar.'); }
    finally { setBusy(false); }
  }
  async function recover() {
    if (!fluxSupabase || !email) { setMessage('Informe seu e-mail para recuperar a senha.'); return; }
    setBusy(true); setMessage(''); const { error } = await fluxSupabase.auth.resetPasswordForEmail(email, { redirectTo: appUrl(window.location.origin, import.meta.env.BASE_URL) }); setBusy(false); setMessage(error ? error.message : 'Enviamos as instruções de recuperação para o seu e-mail.');
  }
  return <div className="auth-shell"><div className="auth-card"><div className="brand auth-brand"><div className="brand-mark">F</div><div><strong>Fluxo</strong><span>finanças pessoais</span></div></div><p className="eyebrow">ÁREA PRIVADA</p><h1>Bem-vindo de volta.</h1><p className="auth-copy">Acesso somente para usuários já cadastrados. Novos cadastros estão fechados.</p><form onSubmit={submit}><label>E-mail<input type="email" value={email} onChange={event => setEmail(event.target.value)} required placeholder="seu@email.com" autoComplete="email" /></label><label>Senha<input type="password" value={password} onChange={event => setPassword(event.target.value)} required minLength={8} placeholder="Mínimo de 8 caracteres" autoComplete="current-password" /></label><button className="primary" disabled={busy}>{busy ? 'Aguarde…' : 'Entrar'}</button></form>{message && <p className="auth-message">{message}</p>}<div className="auth-actions"><button className="text-button" onClick={() => void recover()} disabled={busy}>Esqueci minha senha</button></div></div></div>;
}
function NewPasswordScreen({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState(''); const [confirmation, setConfirmation] = useState('');
  const [busy, setBusy] = useState(false); const [message, setMessage] = useState('');
  function leave() {
    // Limpa o retorno de recuperação da URL para não reabrir esta tela.
    window.history.replaceState(null, '', appUrl(window.location.origin, import.meta.env.BASE_URL));
    onDone();
  }
  async function backToLogin() {
    // Sem trocar a senha, encerra a sessão criada pelo link.
    if (fluxSupabase) await fluxSupabase.auth.signOut();
    leave();
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault(); if (!fluxSupabase) return;
    const problem = validateNewPassword(password, confirmation);
    if (problem) { setMessage(problem); return; }
    setBusy(true); setMessage('');
    try {
      const { error } = await fluxSupabase.auth.updateUser({ password });
      if (error) throw error;
      leave();
    } catch (error) {
      const text = error instanceof Error ? error.message : '';
      setMessage(/session|token|expired/i.test(text)
        ? 'Esse link de recuperação expirou ou já foi usado. Volte ao login e toque em "Esqueci minha senha" para receber um novo.'
        : text || 'Não foi possível salvar a nova senha.');
    } finally { setBusy(false); }
  }
  return <div className="auth-shell"><div className="auth-card"><div className="brand auth-brand"><div className="brand-mark">F</div><div><strong>Fluxo</strong><span>finanças pessoais</span></div></div><p className="eyebrow">RECUPERAÇÃO DE SENHA</p><h1>Definir nova senha.</h1><p className="auth-copy">Você chegou pelo link do e-mail. Escolha a nova senha para entrar.</p><form onSubmit={submit}><label>Nova senha<input type="password" value={password} onChange={event => setPassword(event.target.value)} required minLength={8} placeholder="Mínimo de 8 caracteres" autoComplete="new-password" /></label><label>Confirmar nova senha<input type="password" value={confirmation} onChange={event => setConfirmation(event.target.value)} required minLength={8} placeholder="Repita a nova senha" autoComplete="new-password" /></label><button className="primary" disabled={busy}>{busy ? 'Aguarde…' : 'Salvar nova senha e entrar'}</button></form>{message && <p className="auth-message">{message}</p>}<div className="auth-actions"><button className="text-button" onClick={() => void backToLogin()} disabled={busy}>Voltar ao login</button></div></div></div>;
}
function Overview({ totals, monthKey, isCurrentMonth, transactions, allTransactions, balances, unassignedCount, due, invoiceDue, creditCards, accounts, userId, todayKey, cardSchemaMissing, onNavigate, onMarkPaid, onChanged, onNotice, onLocalAdd, onLocalRemove, onCategoryFilter, categories }: { totals: ReturnType<typeof totalsForMonth>; monthKey: string; isCurrentMonth: boolean; transactions: Transaction[]; allTransactions: Transaction[]; balances: Array<{ account: FluxAccount; balance: ReturnType<typeof accountBalance> }>; unassignedCount: number; due: ReturnType<typeof classifyDue<Transaction & { kind: 'income' | 'expense' }>>; invoiceDue: ReturnType<typeof classifyDue<InvoiceDue>>; creditCards: FluxCreditCard[]; accounts: FluxAccount[]; userId: string | null; todayKey: string; cardSchemaMissing: boolean; onNavigate: (section: Section) => void; onMarkPaid: (row: Transaction) => void; onChanged: () => void; onNotice: (text: string) => void; onLocalAdd: (row: Transaction) => void; onLocalRemove: (id: string) => void; onCategoryFilter: (categoryId: string) => void; categories: FluxCategory[] }) {
  const label = monthLabel(monthKey);
  const dueGroup = (title: string, rows: Transaction[]) => rows.length > 0 && <>
    <p className="eyebrow">{title}</p>
    {rows.map(row => <div className="transaction-row" key={row.id}><div className={`transaction-icon ${row.kind}`}>{row.kind === 'income' ? '↑' : '↓'}</div><div className="transaction-info"><strong>{row.description}</strong><span>{row.category} · vence {formatDateKey(row.date)}</span></div><strong className={row.kind === 'income' ? 'positive' : 'negative'}>{moneyCents(row.amountCents)}</strong><button type="button" className="secondary" onClick={() => onMarkPaid(row)}>{row.kind === 'income' ? 'Recebido' : 'Pago'}</button></div>)}
  </>;
  const invoiceDueGroup = (title: string, rows: InvoiceDue[]) => rows.length > 0 && <>
    <p className="eyebrow">{title}</p>
    {rows.map(row => <div className="transaction-row" key={`${row.cardId}-${row.cycle}`}><div className="transaction-icon expense">↓</div><div className="transaction-info"><strong>Fatura {row.cardName} · {monthLabel(row.cycle)}</strong><span>{row.overdue ? 'vencida em' : 'vence'} {formatDateKey(row.date)} · pague no bloco Cartões abaixo</span></div><strong className="negative">{moneyCents(row.amountCents)}</strong></div>)}
  </>;
  const hasDue = due.totalPending + invoiceDue.totalPending > 0;
  return <><section className="hero-card"><div><p className="eyebrow light">SEU DINHEIRO, MAIS CLARO</p><h2>Uma visão simples do que entra, sai e precisa de atenção.</h2><p>Os totais abaixo são só de {label} e contam apenas o realizado; o que está a vencer aparece separado.</p></div><div className="hero-orb">↗</div></section><section className="panel full-panel balance-panel"><div className="panel-title"><div><p className="eyebrow">CONTAS</p><h2>Saldo por conta</h2></div><span className="tag ready">Total atual {moneyCents(balances.reduce((sum, item) => sum + item.balance.currentCents, 0))}</span></div>{balances.length === 0 ? <p className="muted">Nenhuma conta cadastrada. Cadastre em Configurações para ver o saldo.</p> : balances.map(({ account, balance }) => <div className="setting-row" key={account.id}><div><strong>{account.name}</strong><span>{account.institution || 'Conta'} · saldo inicial {moneyCents(account.opening_balance_cents ?? 0)}</span>{(balance.pendingIncomeCents > 0 || balance.pendingExpenseCents > 0) && <span>Projeção com pendentes: {moneyCents(balance.projectedCents)} (a receber {moneyCents(balance.pendingIncomeCents)} · a vencer {moneyCents(balance.pendingExpenseCents)})</span>}{!isCurrentMonth && <span>Fechamento de {label}: {moneyCents(balance.monthClosingCents)}</span>}</div><strong className={balance.currentCents >= 0 ? 'positive' : 'negative'}>{moneyCents(balance.currentCents)}</strong></div>)}<p className="muted">Saldo atual = saldo inicial + receitas pagas − despesas pagas até hoje. Pendentes entram só na projeção, nunca no saldo. Compra no cartão não mexe no saldo da conta até a fatura ser paga.{unassignedCount > 0 ? ` ${unassignedCount} lançamento(s) sem conta não entram em nenhum saldo.` : ''}</p></section><section className="metric-grid"><Metric label="Saldo realizado do mês" value={moneyCents(totals.balanceCents)} tone="dark" monthLabel={label} /><Metric label="Receitas realizadas" value={moneyCents(totals.incomeCents)} tone="green" monthLabel={totals.pendingIncomeCents ? `${label} · a receber ${moneyCents(totals.pendingIncomeCents)}` : label} /><Metric label="Despesas realizadas" value={moneyCents(totals.expenseCents)} tone="cream" monthLabel={totals.pendingExpenseCents ? `${label} · a vencer ${moneyCents(totals.pendingExpenseCents)}` : label} /></section><CategoryReportPanel transactions={allTransactions} monthKey={monthKey} onCategoryFilter={onCategoryFilter} categories={categories} />{creditCards.length > 0 && <CardsPanel creditCards={creditCards} transactions={allTransactions} accounts={accounts} userId={userId} todayKey={todayKey} cardSchemaMissing={cardSchemaMissing} onChanged={onChanged} onNotice={onNotice} onLocalAdd={onLocalAdd} onLocalRemove={onLocalRemove} />}{hasDue && <section className="panel full-panel"><div className="panel-title"><div><p className="eyebrow">RECORRÊNCIAS E FATURAS</p><h2>Vencimentos</h2></div><span className="tag planned">{due.totalPending + invoiceDue.totalPending} pendente(s)</span></div>{dueGroup(`ATRASADOS${due.overdueExpenseCents ? ` · ${moneyCents(due.overdueExpenseCents)} em despesas` : ''}`, due.overdue)}{dueGroup(`VENCE HOJE${due.todayExpenseCents ? ` · ${moneyCents(due.todayExpenseCents)} em despesas` : ''}`, due.today)}{dueGroup(`PRÓXIMOS 7 DIAS${due.next7ExpenseCents ? ` · ${moneyCents(due.next7ExpenseCents)} em despesas` : ''}`, due.next7)}{invoiceDueGroup(`FATURAS VENCIDAS${invoiceDue.overdueExpenseCents ? ` · ${moneyCents(invoiceDue.overdueExpenseCents)}` : ''}`, invoiceDue.overdue)}{invoiceDueGroup('FATURA VENCE HOJE', invoiceDue.today)}{invoiceDueGroup(`FATURAS NOS PRÓXIMOS 7 DIAS${invoiceDue.next7ExpenseCents ? ` · ${moneyCents(invoiceDue.next7ExpenseCents)}` : ''}`, invoiceDue.next7)}<p className="muted">Alertas só dentro do app (sem push/e-mail). Marque como pago/recebido quando acontecer; a data do lançamento continua sendo a do vencimento.</p></section>}<div className="two-columns"><section className="panel"><div className="panel-title"><div><p className="eyebrow">MOVIMENTAÇÃO</p><h2>Lançamentos de {label}</h2></div><button className="text-button" onClick={() => onNavigate('transactions')}>Ver todos →</button></div>{transactions.length === 0 ? <p className="muted">Nenhum lançamento em {label}.</p> : collapseTransferLegs(transactions).slice(0, 5).map(row => <TransactionRow key={row.id} row={row} accounts={accounts} />)}</section><section className="panel automation-panel"><p className="eyebrow">PRÓXIMA AUTOMAÇÃO</p><h2>Conecte seu e-mail</h2><p>Encontre faturas, boletos e contas recebidos por e-mail (somente leitura) e revise em Documentos antes de virar lançamento.</p><button className="secondary" onClick={() => onNavigate('settings')}>Configurar conexão</button></section></div></>;
}
function CardsPanel({ creditCards, transactions, accounts, userId, todayKey, cardSchemaMissing, onChanged, onNotice, onLocalAdd, onLocalRemove }: { creditCards: FluxCreditCard[]; transactions: Transaction[]; accounts: FluxAccount[]; userId: string | null; todayKey: string; cardSchemaMissing: boolean; onChanged: () => void; onNotice: (text: string) => void; onLocalAdd: (row: Transaction) => void; onLocalRemove: (id: string) => void }) {
  const [cycleByCard, setCycleByCard] = useState<Record<string, string>>({});
  const [payingCycle, setPayingCycle] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const statusLabel: Record<Invoice['status'], string> = { aberta: 'Aberta (parcial)', fechada: 'Fechada · aguardando pagamento', parcial: 'Parcialmente paga', paga: 'Paga' };

  async function submitPayment(event: React.FormEvent<HTMLFormElement>, card: FluxCreditCard, invoice: Invoice) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const accountId = String(data.get('account_id') || '');
    const amountCents = toCents(Number(data.get('amount')));
    const date = String(data.get('date'));
    if (!accountId) { onNotice('Selecione a conta de onde sai o pagamento da fatura.'); return; }
    if (!(amountCents > 0)) { onNotice('Informe um valor de pagamento maior que zero.'); return; }
    if (amountCents > invoice.remainingCents && !window.confirm(`O valor (${moneyCents(amountCents)}) é maior que o restante da fatura (${moneyCents(invoice.remainingCents)}). Registrar mesmo assim?`)) return;
    setBusy(true);
    try {
      if (fluxSupabase && userId) {
        await payInvoice({ userId, accountId, creditCardId: card.id!, cardName: card.name, cycle: invoice.cycle, amountCents, date });
        onChanged();
      } else {
        onLocalAdd({ id: crypto.randomUUID(), description: `Pagamento fatura ${card.name} ${invoice.cycle}`, category: 'Sem categoria', categoryId: null, accountId, date, amountCents, kind: 'expense', creditCardId: card.id, invoiceCycle: invoice.cycle, isInvoicePayment: true });
      }
      setPayingCycle(null);
      onNotice(amountCents >= invoice.remainingCents
        ? `Fatura de ${monthLabel(invoice.cycle)} do cartão ${card.name} paga. O valor saiu da conta e não contou como despesa de novo.`
        : `Pagamento parcial registrado. Restam ${moneyCents(invoice.remainingCents - amountCents)} na fatura de ${monthLabel(invoice.cycle)} do cartão ${card.name}.`);
    } catch (error) { onNotice(error instanceof Error ? `Não foi possível pagar a fatura: ${error.message}` : 'Não foi possível pagar a fatura.'); }
    finally { setBusy(false); }
  }

  async function undoPayment(payment: Transaction, card: FluxCreditCard, invoice: Invoice) {
    if (!window.confirm(`Desfazer o pagamento de ${moneyCents(payment.amountCents)} da fatura de ${monthLabel(invoice.cycle)} (${card.name})? O valor volta para a conta e a fatura volta a aguardar pagamento.`)) return;
    setBusy(true);
    try {
      if (fluxSupabase && userId) { await deleteTransaction(payment.id, userId); onChanged(); }
      else onLocalRemove(payment.id);
      onNotice('Pagamento desfeito: a fatura voltou a aguardar pagamento.');
    } catch (error) { onNotice(error instanceof Error ? `Não foi possível desfazer: ${error.message}` : 'Não foi possível desfazer o pagamento.'); }
    finally { setBusy(false); }
  }

  return <section className="panel full-panel">
    <div className="panel-title"><div><p className="eyebrow">CARTÕES</p><h2>Faturas</h2></div></div>
    {cardSchemaMissing && fluxSupabase && <div className="notice">Fatura e compra no cartão ainda não estão ativas: falta aplicar a migration do cartão (20261214170000) no Supabase. Até lá, compras não são gravadas como cartão.</div>}
    {creditCards.map(card => {
      const configured = validDay(card.closing_day) != null && validDay(card.due_day) != null;
      const invoices = buildInvoices(card, transactions, todayKey);
      const openCycle = currentCycle(card, todayKey);
      const oldestUnpaid = invoices.find(invoice => invoice.remainingCents > 0 && todayKey > invoice.closingDate);
      const defaultCycle = oldestUnpaid?.cycle ?? openCycle ?? monthKeyFromDateKey(todayKey);
      const cycle = cycleByCard[card.id ?? card.name] ?? defaultCycle;
      const invoice = invoices.find(item => item.cycle === cycle) ?? null;
      const used = cardUsageCents(card, transactions, todayKey);
      const limit = card.limit_cents ?? 0;
      const payKey = `${card.id}-${cycle}`;
      return <div key={card.id ?? card.name} className="card-invoice">
        <div className="setting-row"><div><strong>{card.name}</strong><span>{card.institution || 'Cartão'}{card.last_four ? ` · final ${card.last_four}` : ''}{configured ? ` · fecha dia ${card.closing_day} · vence dia ${card.due_day}` : ' · configure fechamento/vencimento em Configurações'}</span>{limit > 0 && <span>Limite {moneyCents(limit)} · usado {moneyCents(used)} · disponível {moneyCents(limit - used)}</span>}</div></div>
        {configured && <>
          <div className="month-nav" aria-label={`Fatura do cartão ${card.name}`}>
            <button type="button" className="secondary" aria-label="Fatura anterior" onClick={() => setCycleByCard(current => ({ ...current, [card.id ?? card.name]: addMonths(cycle, -1) }))}>‹</button>
            <strong>Fatura de {monthLabel(cycle)}</strong>
            <button type="button" className="secondary" aria-label="Próxima fatura" onClick={() => setCycleByCard(current => ({ ...current, [card.id ?? card.name]: addMonths(cycle, 1) }))}>›</button>
            {cycle !== defaultCycle && <button type="button" className="text-button" onClick={() => setCycleByCard(current => ({ ...current, [card.id ?? card.name]: defaultCycle }))}>Atual</button>}
          </div>
          {!invoice || invoice.items.length === 0 ? <p className="muted">Nenhuma compra nesta fatura.</p> : <>
            <p className="muted"><span className={`tag ${invoice.status === 'paga' ? 'ready' : 'planned'}`}>{statusLabel[invoice.status]}{invoice.overdue ? ' · vencida' : ''}</span> Fecha {formatDateKey(invoice.closingDate)} · vence {formatDateKey(invoice.dueDate)} · total {moneyCents(invoice.totalCents)}{invoice.paidCents > 0 ? ` · pago ${moneyCents(invoice.paidCents)} · resta ${moneyCents(invoice.remainingCents)}` : ''}</p>
            {invoice.items.map(item => <div className="transaction-row" key={item.id}><div className="transaction-info"><strong>{item.description}</strong><span>{formatDateKey(item.date)}{item.installmentNumber ? ` · parcela ${item.installmentNumber}/${item.installmentCount ?? '?'}` : ''}</span></div><strong className={item.kind === 'income' ? 'positive' : 'negative'}>{item.kind === 'income' ? '+' : '-'} {moneyCents(item.amountCents)}</strong></div>)}
            {invoice.payments.map(payment => <div className="transaction-row" key={payment.id}><div className="transaction-info"><strong>Pagamento registrado</strong><span>{formatDateKey(payment.date)} · sai da conta, fora dos totais de despesa</span></div><strong>{moneyCents(payment.amountCents)}</strong><button type="button" className="text-button" disabled={busy} onClick={() => void undoPayment(payment as Transaction, card, invoice)}>Desfazer</button></div>)}
            {invoice.remainingCents > 0 && (payingCycle === payKey ? <form className="compact-form" onSubmit={event => void submitPayment(event, card, invoice)}>
              <p className="eyebrow">PAGAR FATURA DE {monthLabel(cycle).toLocaleUpperCase('pt-BR')}</p>
              <div className="form-grid"><label>Conta de onde sai<select name="account_id" required defaultValue={accounts[0]?.id ?? ''}>{accounts.length === 0 && <option value="">Sem conta cadastrada</option>}{accounts.map(account => <option key={account.id} value={account.id}>{account.name}{account.institution ? ` · ${account.institution}` : ''}</option>)}</select></label><label>Data do pagamento<input name="date" type="date" required defaultValue={todayKey} /></label></div>
              <label>Valor (restante: {moneyCents(invoice.remainingCents)})<input name="amount" type="number" step="0.01" min="0.01" required defaultValue={fromCents(invoice.remainingCents)} /></label>
              <p className="muted">Valor menor que o restante registra pagamento parcial e a fatura continua com saldo. O pagamento sai da conta escolhida e não conta como despesa de novo — a compra já contou.</p>
              <button className="primary" type="submit" disabled={busy}>{busy ? 'Registrando…' : 'Registrar pagamento'}</button>
              <button className="text-button" type="button" disabled={busy} onClick={() => setPayingCycle(null)}>Cancelar</button>
            </form> : <button type="button" className="secondary" disabled={busy || (cardSchemaMissing && Boolean(fluxSupabase))} onClick={() => setPayingCycle(payKey)}>Pagar fatura ({moneyCents(invoice.remainingCents)})</button>)}
          </>}
        </>}
      </div>;
    })}
    <p className="muted">A compra é a despesa (conta no mês da compra/parcela). Pagar a fatura só tira o dinheiro da conta — nunca conta a despesa duas vezes. Fatura sem conta vinculada é compromisso separado e não entra na projeção de nenhuma conta até você registrar o pagamento escolhendo a conta.</p>
  </section>;
}

function Metric({ label, value, tone, monthLabel: labelMes }: { label: string; value: string; tone: string; monthLabel?: string }) { return <div className={`metric ${tone}`}><span>{label}</span><strong>{value}</strong>{labelMes && <small>{labelMes}</small>}</div>; }
function transferLabel(row: Transaction, accounts: FluxAccount[]) {
  const name = (id: string | null | undefined) => accounts.find(item => item.id === id)?.name;
  const fromId = row.transferLeg === 'in' ? row.transferCounterpartAccountId : row.accountId;
  const toId = row.transferLeg === 'in' ? row.accountId : row.transferCounterpartAccountId;
  const from = name(fromId); const to = name(toId);
  return from && to ? `${from} → ${to}` : 'Transferência entre contas';
}
function TransactionRow({ row, accounts = [] }: { row: Transaction; accounts?: FluxAccount[] }) { const isTransfer = row.kind === 'transfer'; return <div className="transaction-row"><div className={`transaction-icon ${row.kind}`}>{row.kind === 'income' ? '↑' : row.kind === 'transfer' ? '⇄' : '↓'}</div><div className="transaction-info"><strong>{row.description}</strong><span>{row.isInvoicePayment ? 'Pagamento de fatura (fora dos totais)' : isTransfer ? `${transferLabel(row, accounts)} · fora dos totais` : row.category} · {formatDateKey(row.date)}{row.creditCardId && !row.isInvoicePayment ? ' · cartão' : ''}{row.status === 'pending' ? ' · a vencer' : ''}</span></div><strong className={row.kind === 'income' ? 'positive' : row.kind === 'expense' ? 'negative' : ''}>{row.kind === 'income' ? '+' : row.kind === 'expense' ? '-' : ''} {moneyCents(row.amountCents)}</strong></div>; }
function CategoryReportPanel({ transactions, monthKey, onCategoryFilter, categories }: { transactions: Transaction[]; monthKey: string; onCategoryFilter: (categoryId: string) => void; categories: FluxCategory[] }) {
  const report = useMemo(
    () => categoryReport(transactions.map(row => ({ ...row, categoryLabel: row.category })), monthKey),
    [transactions, monthKey],
  );
  const label = monthLabel(monthKey);
  const previousLabel = monthLabel(report.previousMonthKey);
  const deltaText = (line: CategoryReportLine) => {
    if (line.deltaCents === 0) return `igual a ${previousLabel}`;
    const arrow = line.deltaCents > 0 ? '▲' : '▼';
    const value = `${arrow} ${moneyCents(Math.abs(line.deltaCents))}`;
    return line.deltaPercent == null
      ? `${value} · sem base em ${previousLabel}`
      : `${value} (${line.deltaPercent > 0 ? '+' : ''}${line.deltaPercent.toLocaleString('pt-BR')}%) vs ${previousLabel}`;
  };
  const side = (title: string, data: CategoryReportSide, tone: 'expense' | 'income') => <div className="report-side">
    <div className="report-side-head"><h3>{title}</h3><strong>{moneyCents(data.totalCents)}</strong></div>
    {data.pendingCents > 0 && <p className="muted">A vencer no mês (fora do realizado): {moneyCents(data.pendingCents)}</p>}
    {data.lines.length === 0 ? <p className="muted">Nada realizado nem a vencer em {label}.</p> : data.lines.map(line => <button type="button" key={line.categoryId ?? '__sem__'} className="report-line" title={`Ver lançamentos de ${line.label} em ${label}`} onClick={() => onCategoryFilter(line.categoryId ?? '__sem__')}>
      <span className="report-line-top"><span className="report-line-label">{categories.find(item => item.id === line.categoryId)?.color && <span className="category-dot" style={{ background: categories.find(item => item.id === line.categoryId)?.color ?? undefined }} />}{line.label}</span><strong>{moneyCents(line.totalCents)}</strong><span className="report-line-percent">{line.percent.toLocaleString('pt-BR')}%</span></span>
      <span className="report-bar"><span className={`report-bar-fill ${tone}`} style={{ width: `${Math.min(100, line.percent)}%`, ...(categories.find(item => item.id === line.categoryId)?.color ? { background: categories.find(item => item.id === line.categoryId)?.color ?? undefined } : {}) }} /></span>
      <span className="report-line-meta">{deltaText(line)}{line.pendingCents > 0 ? ` · a vencer ${moneyCents(line.pendingCents)}` : ''}</span>
    </button>)}
  </div>;
  return <section className="panel full-panel report-panel">
    <div className="panel-title"><div><p className="eyebrow">RELATÓRIOS</p><h2>Por categoria · {label}</h2></div></div>
    {!report.hasData
      ? <p className="muted">Nenhum lançamento realizado ou a vencer em {label} para relatar. Transferências entre contas e pagamentos de fatura não entram aqui.</p>
      : <><div className="report-grid">{side('Despesas', report.expense, 'expense')}{side('Receitas', report.income, 'income')}</div>
        <p className="muted">Percentual sobre o total realizado do mês; pendente aparece separado e não entra na conta. Transferência entre contas, pagamento de fatura e ocorrência descartada ficam fora. Toque numa categoria para ver os lançamentos dela no mês.</p></>}
  </section>;
}
function Transactions({ rows, monthKey, categories, userId, accounts, categoryId, onCategoryIdChange, onImported, onEdit, onDelete, onMarkPaid }: { rows: Transaction[]; monthKey: string; categories: FluxCategory[]; userId: string | null; accounts: FluxAccount[]; categoryId: string; onCategoryIdChange: (categoryId: string) => void; onImported: () => void; onEdit: (row: Transaction) => void; onDelete: (row: Transaction) => void; onMarkPaid: (row: Transaction) => void }) {
  const [search, setSearch] = useState('');
  // O par de transferência aparece uma vez (origem → destino).
  const visible = collapseTransferLegs(rows).filter(row => (!search || `${row.description} ${row.category} ${row.kind === 'transfer' ? transferLabel(row, accounts) : ''}`.toLowerCase().includes(search.toLowerCase())) && (!categoryId || (categoryId === '__sem__' ? !row.categoryId && row.kind !== 'transfer' : row.categoryId === categoryId)));
  return <><ImportStatement userId={userId} accounts={accounts} categories={categories} onImported={onImported} /><section className="panel full-panel"><div className="panel-title"><div><p className="eyebrow">HISTÓRICO</p><h2>Lançamentos de {monthLabel(monthKey)}</h2></div></div><div className="form-grid"><input placeholder="Buscar lançamento" value={search} onChange={event => setSearch(event.target.value)} /><select value={categoryId} onChange={event => onCategoryIdChange(event.target.value)}><option value="">Todas as categorias</option><option value="__sem__">Sem categoria</option>{categories.map(item => <option key={item.id} value={item.id}>{categoryOptionLabel(item, categories)}{item.kind === 'income' ? ' (receita)' : ''}</option>)}</select></div>{rows.length === 0 ? <p className="muted">Nenhum lançamento em {monthLabel(monthKey)}. Use as setas acima para navegar ou “+ Novo lançamento” para registrar.</p> : visible.length === 0 ? <p className="muted">Nenhum lançamento encontrado com esse filtro.</p> : <div className="table-wrap"><table><thead><tr><th>Data</th><th>Descrição</th><th>Categoria</th><th>Tipo</th><th>Valor</th><th>Ações</th></tr></thead><tbody>{visible.map(row => <tr key={row.id}><td>{formatDateKey(row.date)}</td><td><strong>{row.description}</strong></td><td>{row.kind === 'transfer' ? transferLabel(row, accounts) : row.category}</td><td>{row.isInvoicePayment ? <span className="tag planned">Pagamento de fatura</span> : <span className={`tag ${row.kind}`}>{row.kind === 'income' ? 'Receita' : row.kind === 'transfer' ? 'Transferência' : 'Despesa'}</span>}{row.creditCardId && !row.isInvoicePayment && <> <span className="tag planned">Cartão{row.installmentNumber ? ` ${row.installmentNumber}/${row.installmentCount ?? '?'}` : ''}</span></>}{row.status === 'pending' && <> <span className="tag planned">A vencer</span></>}</td><td className={row.kind === 'income' ? 'positive' : row.kind === 'expense' ? 'negative' : ''}>{moneyCents(row.amountCents)}</td><td>{row.status === 'pending' && row.kind !== 'transfer' && <><button type="button" className="text-button" onClick={() => onMarkPaid(row)}>{row.kind === 'income' ? 'Recebido' : 'Pago'}</button>{' '}</>}{!row.isInvoicePayment && <><button type="button" className="text-button" onClick={() => onEdit(row)}>Editar</button>{' '}</>}<button type="button" className="text-button" onClick={() => onDelete(row)}>{row.isInvoicePayment ? 'Desfazer pagamento' : row.source === 'recurring' ? 'Descartar' : 'Excluir'}</button></td></tr>)}</tbody></table></div>}</section></>;
}
function ImportStatement({ userId, accounts, categories, onImported }: { userId: string | null; accounts: FluxAccount[]; categories: FluxCategory[]; onImported: () => void }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [fileName, setFileName] = useState('');
  const [parsed, setParsed] = useState<ImportParseResult | null>(null);
  const [accountId, setAccountId] = useState('');
  const [preview, setPreview] = useState<PlannedImportRow[]>([]);
  const [existing, setExisting] = useState<Awaited<ReturnType<typeof listTransactions>>>([]);
  const [aliases, setAliases] = useState<FluxAlias[]>([]);
  const summary = useMemo(() => summarizeImport(preview), [preview]);
  const duplicateLabel = (row: PlannedImportRow) => row.duplicateReason === 'external_key' ? 'Já importado'
    : row.duplicateReason === 'file_fitid' ? 'Repetido no arquivo'
    : row.duplicateReason === 'file_content' ? 'Igual a outra linha do arquivo'
    : 'Já existe igual';

  function replan(nextParsed: ImportParseResult, nextAccountId: string, nextExisting: typeof existing, nextAliases: FluxAlias[]) {
    setPreview(nextAccountId ? planImport(nextParsed, nextExisting, nextAccountId, nextAliases) : []);
  }

  async function chooseFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !userId) return;
    setMessage(''); setParsed(null); setPreview([]);
    if (file.size > MAX_IMPORT_FILE_BYTES) {
      setMessage(`Arquivo muito grande (${(file.size / 1024 / 1024).toFixed(1)} MB). O limite é 5 MB — exporte um período menor do banco.`);
      return;
    }
    setBusy(true);
    try {
      const text = decodeStatementText(new Uint8Array(await file.arrayBuffer()));
      const result = parseStatement(text, file.name);
      const [dbTransactions, dbAliases] = await Promise.all([listTransactions(userId), listAliases(userId)]);
      const destination = accountId || accounts[0]?.id || '';
      setFileName(file.name);
      setParsed(result);
      setExisting(dbTransactions);
      setAliases(dbAliases);
      setAccountId(destination);
      replan(result, destination, dbTransactions, dbAliases);
      setMessage(result.errors.length
        ? `Arquivo lido: ${result.rows.length} movimentação(ões) e ${result.errors.length} linha(s) com erro (listadas abaixo, fora da importação). Confira a prévia — nada foi gravado ainda.`
        : 'Arquivo lido. Confira a prévia e confirme — nada foi gravado ainda.');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Não foi possível ler o arquivo de extrato.');
    } finally { setBusy(false); }
  }

  function changeAccount(nextAccountId: string) {
    setAccountId(nextAccountId);
    if (parsed) replan(parsed, nextAccountId, existing, aliases);
  }

  async function confirmImport() {
    if (!userId || !parsed || !accountId) return;
    const selected = preview.filter(row => row.selected && row.selectable);
    if (!selected.length) { setMessage('Nenhuma movimentação selecionada para importar.'); return; }
    setBusy(true);
    try {
      const result = await importStatementTransactions(userId, accountId, parsed.source, preview, fileName);
      const ignored = preview.length - selected.length + result.skipped;
      setMessage(`Importação concluída: ${result.inserted} lançamento(s) importado(s), ${ignored} ignorado(s) (duplicados ou desmarcados)${result.errors ? ` e ${result.errors} com erro` : ''}. Reimportar o mesmo arquivo não duplica.`);
      setParsed(null); setPreview([]); setFileName('');
      onImported();
    } catch (error) {
      setMessage(error instanceof Error ? `Não foi possível importar: ${error.message}` : 'Não foi possível importar o extrato.');
    } finally { setBusy(false); }
  }

  const accountInfoText = parsed?.accountInfo && (parsed.accountInfo.bankId || parsed.accountInfo.accountId)
    ? `Conta no arquivo: ${[parsed.accountInfo.bankId && `banco ${parsed.accountInfo.bankId}`, parsed.accountInfo.branchId && `agência ${parsed.accountInfo.branchId}`, parsed.accountInfo.accountId && `conta ${parsed.accountInfo.accountId}`].filter(Boolean).join(' · ')} — confira se a conta destino é essa.`
    : '';

  return <section className="panel full-panel import-panel">
    <div className="panel-title"><div><p className="eyebrow">EXTRATO DO BANCO</p><h2>Importar OFX/CSV</h2></div></div>
    <p className="muted">Exporte o extrato no seu banco (OFX ou CSV, até 5 MB e 5.000 movimentações) e escolha o arquivo. Você confere tudo numa prévia antes de gravar: duplicados vêm desmarcados e nada existente é apagado ou alterado.</p>
    <div className="form-grid">
      <label>Conta destino (obrigatório)<select value={accountId} disabled={busy || !accounts.length} onChange={event => changeAccount(event.target.value)}><option value="">Selecione a conta</option>{accounts.map(account => <option key={account.id} value={account.id}>{account.name}{account.institution ? ` · ${account.institution}` : ''}</option>)}</select></label>
      <label className={`dropzone ${busy || !userId ? 'disabled' : ''}`}><input type="file" accept=".ofx,.csv,text/csv" disabled={busy || !userId} onChange={event => void chooseFile(event)} /><span>{busy ? 'Lendo arquivo…' : fileName || 'Escolher extrato OFX ou CSV'}</span><small>OFX do banco ou CSV com cabeçalho Data;Descrição;Valor</small></label>
    </div>
    {message && <div className="notice">{message}</div>}
    {parsed && <>
      {accountInfoText && <p className="muted">{accountInfoText}</p>}
      {!accountId && <p className="muted">Selecione a conta destino para ver a prévia e os duplicados.</p>}
      {accountId && <>
        <p className="muted">Prévia de {fileName}: <strong>{summary.newCount} novo(s)</strong>, {summary.duplicateCount} duplicado(s)/já importado(s). Selecionados para entrar: {summary.selectedCount} — receitas {moneyCents(summary.incomeCents)}, despesas {moneyCents(summary.expenseCents)}.</p>
        <div className="form-grid">
          <button type="button" className="secondary" disabled={busy} onClick={() => setPreview(rows => rows.map(row => ({ ...row, selected: row.selectable })))}>Marcar todos</button>
          <button type="button" className="secondary" disabled={busy} onClick={() => setPreview(rows => rows.map(row => ({ ...row, selected: false })))}>Desmarcar todos</button>
        </div>
        <div className="table-wrap import-table"><table><thead><tr><th>Importar</th><th>Data</th><th>Descrição</th><th>Categoria</th><th>Tipo</th><th>Valor</th><th>Situação</th></tr></thead><tbody>
          {preview.map((row, index) => <tr key={`${row.external_key}-${index}`} className={row.status === 'duplicate' ? 'import-duplicate' : ''}>
            <td><input type="checkbox" checked={row.selected} disabled={busy || !row.selectable} onChange={event => setPreview(rows => rows.map((item, itemIndex) => itemIndex === index ? { ...item, selected: event.target.checked } : item))} aria-label={`Importar ${row.displayDescription}`} /></td>
            <td>{formatDateKey(row.occurred_on)}</td>
            <td><strong>{row.displayDescription}</strong>{row.description !== row.displayDescription && <span className="import-original">original: {row.description}</span>}</td>
            <td><select value={row.category_id ?? ''} disabled={busy} onChange={event => setPreview(rows => rows.map((item, itemIndex) => itemIndex === index ? { ...item, category_id: event.target.value || null } : item))}><option value="">Sem categoria</option>{selectableCategories(categories, row.kind, row.category_id).map(item => <option key={item.id} value={item.id}>{categoryOptionLabel(item, categories)}</option>)}</select>{row.categorySource === 'history' && <span className="import-original">sugerida pelo histórico</span>}</td>
            <td><span className={`tag ${row.kind}`}>{row.kind === 'income' ? 'Receita' : 'Despesa'}</span></td>
            <td className={row.kind === 'income' ? 'positive' : 'negative'}>{moneyCents(row.amount_cents)}</td>
            <td>{row.status === 'new' ? 'Novo' : duplicateLabel(row)}</td>
          </tr>)}
        </tbody></table></div>
        {parsed.errors.length > 0 && <div className="notice">Linhas ignoradas por erro: {parsed.errors.slice(0, 10).map(error => `linha ${error.line}: ${error.message}`).join(' · ')}{parsed.errors.length > 10 ? ` · e mais ${parsed.errors.length - 10}` : ''}</div>}
        <div className="form-grid">
          <button type="button" className="primary" disabled={busy || !summary.selectedCount} onClick={() => void confirmImport()}>{busy ? 'Importando…' : `Importar ${summary.selectedCount} lançamento(s)`}</button>
          <button type="button" className="text-button" disabled={busy} onClick={() => { setParsed(null); setPreview([]); setFileName(''); setMessage(''); }}>Cancelar</button>
        </div>
      </>}
    </>}
  </section>;
}
function DocumentsV3({ userId, accounts, cards, categories, onNotice }: { userId: string | null; accounts: FluxAccount[]; cards: FluxCreditCard[]; categories: FluxCategory[]; onNotice: (text: string) => void }) {
  const [busy, setBusy] = useState(false);
  const [documents, setDocuments] = useState<FluxDocument[]>([]);
  const [aliases, setAliases] = useState<FluxAlias[]>([]);
  const [selected, setSelected] = useState<FluxDocument | null>(null);
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [editingDescription, setEditingDescription] = useState('');
  const [editingAmount, setEditingAmount] = useState('');
  const [documentType, setDocumentType] = useState<NonNullable<FluxDocument['document_type']>>('unknown');
  const [cardId, setCardId] = useState('');
  const [accountId, setAccountId] = useState('');
  const [institution, setInstitution] = useState('');
  const [categoryId, setCategoryId] = useState('');
  const [subcategoryId, setSubcategoryId] = useState('');
  const [month, setMonth] = useState(currentMonthKey());
  const [periodStart, setPeriodStart] = useState('');
  const [periodEnd, setPeriodEnd] = useState('');
  const canUpload = Boolean(month) && (documentType === 'invoice'
    ? Boolean(cardId)
    : documentType === 'statement'
      ? Boolean(accountId && periodStart && periodEnd)
      : documentType === 'bill'
        ? Boolean(institution.trim() && categoryId && subcategoryId)
        : documentType === 'proof'
          ? Boolean(categoryId)
          : documentType === 'receipt');

  async function refresh() { if (userId) { const [nextDocuments, nextAliases] = await Promise.all([listDocuments(userId), listAliases(userId)]); setDocuments(nextDocuments); setAliases(nextAliases); } }
  useEffect(() => { void refresh(); }, [userId]);

  function institutionForAccount(id: string) {
    const account = accounts.find(item => item.id === id);
    return account?.institution || account?.name || null;
  }

  // PDF protegido: a leitura local (pdfjs) não abre sem senha, então o
  // desbloqueio acontece no servidor com as senhas salvas por tipo de
  // documento — a senha nunca vem para o app. Se nenhuma abrir, o
  // documento fica pendente e o aviso diz onde cadastrar a senha.
  async function analyzePdfDocument(document: FluxDocument, file: File) {
    const isPdf = file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf');
    if (!isPdf) { await analyzeDocument(document.id!); return; }
    try {
      const pdfInput = await preparePdfForAnalysis(file);
      await analyzeDocument(document.id!, pdfInput);
    } catch (error) {
      if (!(error instanceof PdfPasswordProtectedError)) throw error;
      try {
        const pdfInput = await unlockDocumentPdf(document.id!);
        await analyzeDocument(document.id!, pdfInput);
      } catch (unlockError) {
        if (userId) {
          await updateDocument(document.id!, userId, { status: 'pending' }).catch(() => undefined);
        }
        throw new Error(
          unlockError instanceof DocumentPasswordsFunctionError
            && unlockError.code === 'pdf_password_required'
            ? PDF_PASSWORD_REQUIRED_MESSAGE
            : unlockError instanceof Error ? unlockError.message : PDF_PASSWORD_REQUIRED_MESSAGE,
        );
      }
    }
  }

  async function processFile(file: File, queuedMetadata?: Parameters<typeof uploadDocument>[2]) {
    if (!userId) return;
    if (!queuedMetadata && !canUpload) { onNotice('Complete todas as seleções do documento antes de escolher o arquivo.'); return; }
    const currentCard = cards.find(item => item.id === cardId);
    const metadata = queuedMetadata ?? { document_type: documentType, credit_card_id: currentCard?.id ?? null, credit_card_name: currentCard?.name ?? null, account_id: documentType === 'statement' ? (accountId || null) : null, institution: documentType === 'invoice' ? (currentCard?.institution || currentCard?.name || null) : documentType === 'bill' ? (institution.trim() || null) : institutionForAccount(accountId), category_id: categoryId || null, subcategory_id: subcategoryId || null, document_month: month, period_start: periodStart || null, period_end: periodEnd || null };
    if (metadata.document_type === 'invoice' && !metadata.credit_card_id) { onNotice('Selecione qual cartão recebeu esta fatura.'); return; }
    if (metadata.document_type === 'statement' && !metadata.account_id) { onNotice('Selecione o banco ou conta relacionado ao extrato.'); return; }
    if ((metadata.document_type === 'bill' || metadata.document_type === 'proof') && !metadata.category_id) { onNotice('Selecione a categoria financeira do documento.'); return; }
    setBusy(true);
    try {
      await savePendingUpload({ userId, file, metadata });
      const document = await uploadDocument(userId, file, metadata);
      onNotice(`${document.file_name} foi armazenado. Identificando o conteúdo…`);
      await analyzePdfDocument(document, file);
      await refresh();
      await clearPendingUpload();
      onNotice(`${document.file_name} foi processado. O sistema só pedirá revisão se encontrar baixa confiabilidade.`);
    } catch (error) { onNotice(error instanceof Error ? `Não foi possível processar o documento: ${error.message}` : 'Não foi possível processar o documento.'); }
    finally { setBusy(false); }
  }

  async function handleFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (file) await processFile(file);
    event.target.value = '';
  }

  useEffect(() => {
    if (!userId) return;
    void loadPendingUpload().then(item => { if (item?.userId === userId && !busy) void processFile(item.file, item.metadata); }).catch(() => undefined);
  }, [userId]);

  async function reanalyze(document: FluxDocument) {
    if (!document.id) return;
    setBusy(true);
    try {
      const file = await downloadDocument(document);
      await analyzePdfDocument(document, file);
      await refresh();
      onNotice(`${document.file_name} foi reprocessado.`);
    } catch (error) { onNotice(error instanceof Error ? `Não foi possível reprocessar: ${error.message}` : 'Não foi possível reprocessar o documento.'); }
    finally { setBusy(false); }
  }

  async function retryDrive(document: FluxDocument) {
    if (!document.id) return;
    setBusy(true);
    try {
      const result = await syncDocumentDrive(document.id);
      await refresh();
      onNotice(result.google_sync.status === 'synced' ? `${document.file_name} foi sincronizado com o Drive.` : `Drive: ${result.google_sync.error ?? 'sincronização pendente'}`);
    } catch (error) { onNotice(error instanceof Error ? `Falha no Drive: ${error.message}` : 'Não foi possível sincronizar com o Drive.'); }
    finally { setBusy(false); }
  }

  async function saveDescriptionEdit(index: number) {
    if (!selected?.id || !userId) return;
    const data = { ...(selected.extracted_data ?? {}) };
    const transactions = Array.isArray(data.transactions) ? [...data.transactions] as Array<Record<string, unknown>> : [];
    if (!transactions[index]) return;
    const parsedAmount = Number(editingAmount.replace(',', '.'));
    const rawDescription = String(transactions[index].raw_description ?? transactions[index].description ?? '').trim();
    const alias = editingDescription.trim() || String(transactions[index].description ?? rawDescription);
    transactions[index] = { ...transactions[index], raw_description: rawDescription, description: alias, amount_cents: Number.isFinite(parsedAmount) && parsedAmount >= 0 ? Math.round(parsedAmount * 100) : transactions[index].amount_cents };
    if (rawDescription && alias && alias !== rawDescription) { const savedAlias = await saveAlias({ user_id: userId, raw_description: rawDescription, alias }); setAliases(items => [...items.filter(item => item.raw_description !== rawDescription), savedAlias]); }
    const updated = await updateDocument(selected.id, userId, { extracted_data: { ...data, transactions }, status: 'review' });
    setSelected(updated); setDocuments(items => items.map(item => item.id === updated.id ? updated : item)); setEditingIndex(null); onNotice('Nome salvo. Nas próximas faturas, esse estabelecimento será reconhecido pelo apelido.');
  }

  async function importSelected(document: FluxDocument) {
    try { const result = await importDocumentTransactions(document, categories, aliases); const refreshed = await listDocuments(userId!); setDocuments(refreshed); const updated = refreshed.find(item => item.id === document.id); if (updated) setSelected(updated); onNotice(`${result.inserted} lançamento(s) importado(s); ${result.skipped} já existia(m) e foi(ram) ignorado(s).`); } catch (error) { onNotice(error instanceof Error ? error.message : 'Não foi possível importar os lançamentos.'); }
  }

  function summary(document: FluxDocument) {
    const data = document.extracted_data ?? {};
    const tx = Array.isArray(data.transactions) ? data.transactions.length : 0;
    const future = Array.isArray(data.future_commitments) ? data.future_commitments.length : Array.isArray(data.future_installments) ? data.future_installments.length : 0;
    const kind = String(data.document_kind ?? document.document_type ?? 'documento');
    const labels: Record<string, string> = { credit_card_statement: 'Fatura de cartão', utility_bill: 'Conta de energia', bank_statement: 'Extrato bancário', payslip: 'Contracheque', receipt: 'Comprovante', unknown: 'Documento' };
    const amount = typeof data.amount_cents === 'number' ? ` · ${money(data.amount_cents / 100)}` : '';
    return `${labels[kind] ?? 'Documento'}${amount} · ${tx} ${kind === 'credit_card_statement' ? 'compras' : 'movimentações'}${future ? ` · ${future} compromissos futuros` : ''}`;
  }

  function isReviewRequired(document: FluxDocument) { return document.extracted_data?.review_required !== false; }

  function extractedValue(document: FluxDocument, key: string) {
    return (document.extracted_data ?? {})[key];
  }

  function centsLabel(value: unknown) {
    return typeof value === 'number' && Number.isFinite(value) ? money(value / 100) : 'Não identificado';
  }

  function dateLabel(value: unknown) {
    if (typeof value !== 'string' || !value) return 'Data não identificada';
    const parsed = new Date(`${value}T12:00:00`);
    return Number.isNaN(parsed.getTime()) ? value : parsed.toLocaleDateString('pt-BR');
  }

  function reviewPanel(document: FluxDocument) {
    const data = document.extracted_data ?? {};
    const transactions = Array.isArray(data.transactions) ? data.transactions as Array<Record<string, unknown>> : [];
    const future = Array.isArray(data.future_commitments) ? data.future_commitments as Array<Record<string, unknown>> : Array.isArray(data.future_installments) ? data.future_installments as Array<Record<string, unknown>> : [];
    const kindLabels: Record<string, string> = { credit_card_statement: 'Fatura de cartão', utility_bill: 'Conta / boleto', bank_statement: 'Extrato bancário', payslip: 'Contracheque', receipt: 'Comprovante', unknown: 'Documento não identificado' };
    const kind = String(data.document_kind ?? document.document_type ?? 'unknown');
    const category = categories.find(item => item.id === document.category_id);
    const subcategory = categories.find(item => item.id === document.subcategory_id);
    const displayField = (label: string, value: unknown) => <div><small>{label}</small><strong>{String(value ?? 'Não identificado')}</strong></div>;
    const isUtility = kind === 'utility_bill';
    const isInvoice = kind === 'credit_card_statement';
    const isStatement = kind === 'bank_statement';
    const isPayslip = kind === 'payslip';
    const payrollItems = Array.isArray(data.payroll_items) ? data.payroll_items as Array<Record<string, unknown>> : [];
    const displayDescription = (item: Record<string, unknown>) => aliases.find(alias => alias.raw_description === String(item.raw_description ?? item.description ?? ''))?.alias ?? String(item.description || item.complement || 'Sem descrição');
    const installmentLabel = (item: Record<string, unknown>) => item.installment && typeof item.installment === 'object' ? `${String((item.installment as Record<string, unknown>).current ?? '?')}/${String((item.installment as Record<string, unknown>).total ?? '?')}` : item.installment_current != null || item.installment_total != null ? `${String(item.installment_current ?? '?')}/${String(item.installment_total ?? '?')}` : '';
    return <div className="review-content">
      <div className="review-summary-grid">
        {displayField('Tipo', kindLabels[kind] ?? kind)}
        {displayField('Instituição', data.institution ?? document.institution ?? (isPayslip ? 'Exército Brasileiro' : 'Não identificada'))}
        {isUtility && displayField('Categoria', `${category?.name ?? 'Moradia'}${subcategory ? ` · ${subcategory.name}` : ' · Energia'}`)}
        {isInvoice && displayField('Cartão', data.card_last_four ? `Caixa · final ${String(data.card_last_four)}` : 'Caixa')}
        {isStatement && displayField('Cobertura', `${dateLabel(document.period_start ?? data.period_start)} até ${dateLabel(document.period_end ?? data.period_end)}`)}
        {isPayslip && displayField('Mês de referência', document.document_month ? new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric' }).format(new Date(`${document.document_month}T12:00:00`)) : 'Não identificado')}
        {isPayslip ? displayField('Líquido recebido', centsLabel(data.net_cents ?? data.amount_cents)) : displayField(isStatement ? 'Total do período' : 'Valor da conta/fatura', centsLabel(data.amount_cents ?? data.statement_total_cents ?? document.amount_cents))}
        {isUtility && displayField('Vencimento', dateLabel(data.due_on ?? document.due_on))}
        {isInvoice && displayField('Vencimento', dateLabel(data.due_on ?? document.due_on))}
        {isPayslip && displayField('Bruto', centsLabel(data.gross_cents))}
        {isPayslip && displayField('Descontos', centsLabel(data.deductions_cents))}
        {isUtility && displayField('Consumo', data.consumption_kwh ? `${String(data.consumption_kwh)} kWh` : 'Não identificado')}
        {isUtility && displayField('Leitura atual', data.current_reading ?? 'Não identificada')}
        {isUtility && displayField('Economia vs. mês anterior', data.savings_percent != null ? `${String(data.savings_percent)}%` : 'A partir da próxima conta')}
        {isStatement && displayField('Banco/conta', data.institution ?? document.institution ?? 'Selecionado no envio')}
      </div>
      {typeof data.review_notes === 'string' && <p className="review-note">{data.review_notes}</p>}
      {Array.isArray(data.review_notes) && <p className="review-note">{data.review_notes.filter(note => typeof note === 'string' && !/análise local|nenhuma ia|google api|parser/i.test(note)).join(' ')}</p>}
      {isPayslip && <details className="review-section"><summary>Ver histórico detalhado de proventos e descontos ({payrollItems.length})</summary>{payrollItems.length === 0 ? <p className="muted">Nenhum item detalhado foi identificado.</p> : <div className="review-list">{payrollItems.map((item, index) => <div className="review-item" key={`${String(item.description ?? index)}`}><div><strong>{String(item.description ?? 'Item da folha')}</strong><span>{String(item.kind ?? 'income') === 'expense' ? 'Desconto' : 'Provento'}</span></div><strong className={String(item.kind ?? '') === 'expense' ? 'negative' : 'positive'}>{centsLabel(item.amount_cents)}</strong></div>)}</div>}</details>}
      {!isUtility && !isPayslip && <div className="review-section"><h3>{isInvoice ? 'Compras da fatura' : 'Movimentações do período'} ({transactions.length})</h3>{transactions.length === 0 ? <p className="muted">Nenhuma movimentação foi extraída.</p> : <div className="review-list">{transactions.map((item, index) => <div className="review-item" key={`${String(item.external_key ?? index)}`}><div>{editingIndex === index ? <><input className="inline-edit" value={editingDescription} onChange={event => setEditingDescription(event.target.value)} /><input className="inline-edit" type="number" min="0" step="0.01" value={editingAmount} onChange={event => setEditingAmount(event.target.value)} /></> : <strong>{displayDescription(item)}</strong>}<span>{dateLabel(item.date)}{item.suggested_category ? ` · ${String(item.suggested_category)}` : ''}{installmentLabel(item) ? ` · parcela ${installmentLabel(item)}` : ''}</span></div><div><strong>{centsLabel(item.amount_cents)}</strong><span>{String(item.kind ?? 'não classificado')}</span>{isInvoice && editingIndex !== index && <button className="text-button" onClick={() => { setEditingIndex(index); setEditingDescription(displayDescription(item)); setEditingAmount(typeof item.amount_cents === 'number' ? (item.amount_cents / 100).toFixed(2) : ''); }}>Editar compra</button>}{editingIndex === index && <button className="text-button" onClick={() => void saveDescriptionEdit(index)}>Salvar compra</button>}</div></div>)}</div>}</div>}
      {isUtility ? <div className="review-section"><h3>Próxima leitura e histórico</h3><p className="muted">A próxima leitura será mostrada pela data informada na conta. O histórico usa o mês de consumo, separado do vencimento.</p><div className="review-list">{documents.filter(item => String(item.extracted_data?.document_kind ?? '') === 'utility_bill').map(item => <div className="review-item" key={item.id}><div><strong>{item.document_month ? new Intl.DateTimeFormat('pt-BR', { month: 'long', year: 'numeric' }).format(new Date(`${item.document_month}T12:00:00`)) : 'Mês não identificado'}</strong><span>{item.extracted_data?.consumption_kwh ? `${String(item.extracted_data.consumption_kwh)} kWh` : 'Consumo não identificado'}{item.extracted_data?.next_reading_on ? ` · próxima leitura ${dateLabel(item.extracted_data.next_reading_on)}` : ''}</span></div><strong>{centsLabel(item.extracted_data?.amount_cents ?? item.amount_cents)}</strong></div>)}</div></div> : !isPayslip && <div className="review-section"><h3>Compromissos futuros ({future.length})</h3>{future.length === 0 ? <p className="muted">Nenhum compromisso futuro foi identificado.</p> : <div className="review-list">{future.map((item, index) => <div className="review-item" key={`${String(item.description ?? index)}`}><div><strong>{String(item.description ?? 'Sem descrição')}</strong><span>{item.remaining ?? item.remaining_occurrences ? `${String(item.remaining ?? item.remaining_occurrences)} parcelas restantes` : 'Parcelamento detectado'}</span></div><strong>{centsLabel(item.amount_cents ?? item.installment_amount_cents)}</strong></div>)}</div>}</div>}
      <div className="review-actions"><button className="primary" onClick={() => void importSelected(document)} disabled={document.status === 'linked'}>{document.status === 'linked' ? 'Lançamentos importados' : 'Importar lançamentos'}</button><p className="review-disclaimer">A reanálise não lança nada. Este botão importa apenas uma vez e ignora chaves já existentes.</p></div>
    </div>;
  }

  return <>
    <section className="document-grid">
      <div className="panel upload-panel">
        <div className="upload-icon">✦</div><p className="eyebrow">DOCUMENTOS</p><h2>Organize antes de analisar.</h2>
        <p>Informe o tipo e o contexto antes de escolher o arquivo. Assim o sistema sabe quais campos deve procurar.</p>
        <label>Tipo de documento<select value={documentType} disabled={busy} onChange={event => setDocumentType(event.target.value as NonNullable<FluxDocument['document_type']>)}><option value="unknown">Outro documento</option><option value="invoice">Fatura de cartão</option><option value="bill">Conta / boleto</option><option value="statement">Extrato bancário</option><option value="proof">Contracheque</option><option value="receipt">Comprovante</option></select></label>
        {documentType === 'invoice' && <label>Fatura de qual cartão?<select value={cardId} disabled={busy} onChange={event => setCardId(event.target.value)}><option value="">Selecione o cartão</option>{cards.map(card => <option key={card.id} value={card.id}>{card.name}{card.institution ? ` · ${card.institution}` : ''}</option>)}</select></label>}
        {documentType === 'statement' && <label>Banco ou conta do extrato<select value={accountId} disabled={busy} onChange={event => setAccountId(event.target.value)}><option value="">Selecione a conta</option>{accounts.map(account => <option key={account.id} value={account.id}>{account.institution || account.name}</option>)}</select></label>}
        {documentType === 'bill' && <label>Empresa/instituição emissora<input value={institution} disabled={busy} onChange={event => setInstitution(event.target.value)} placeholder="Ex.: Cemig" /></label>}
        {(documentType === 'bill' || documentType === 'proof') && <div className="form-grid"><label>Categoria<select value={categoryId} disabled={busy} onChange={event => { setCategoryId(event.target.value); setSubcategoryId(''); }}><option value="">Selecione a categoria</option>{selectableCategories(categories, 'expense').filter(item => !item.parent_id).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}{documentType === 'proof' && selectableCategories(categories, 'income').filter(item => !item.parent_id).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><label>Subcategoria<select value={subcategoryId} disabled={busy || !categoryId} onChange={event => setSubcategoryId(event.target.value)}><option value="">Selecione a subcategoria</option>{categories.filter(item => item.parent_id === categoryId && !isArchivedCategory(item)).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label></div>}
        <label>{documentType === 'statement' ? 'Mês do extrato' : documentType === 'proof' ? 'Mês do contracheque' : documentType === 'bill' ? 'Mês de consumo/referência' : 'Mês de referência'}<input type="month" value={month} disabled={busy} onChange={event => setMonth(event.target.value)} /></label>
        {documentType === 'statement' && <div className="form-grid"><label>Início da cobertura<input type="date" value={periodStart} disabled={busy} onChange={event => setPeriodStart(event.target.value)} /></label><label>Fim da cobertura<input type="date" value={periodEnd} disabled={busy} onChange={event => setPeriodEnd(event.target.value)} /></label></div>}
        <label className={`dropzone ${!canUpload && !busy ? 'disabled' : ''}`}><input type="file" accept=".pdf,.csv,.ofx,.xlsx" disabled={busy || !canUpload} onChange={handleFile} /><span>{busy ? 'Processando documento…' : canUpload ? 'Arraste ou escolha um arquivo' : 'Complete as seleções para liberar o envio'}</span><small>{canUpload ? 'PDF, OFX, CSV ou XLSX · armazenamento privado' : 'O arquivo ficará bloqueado até o tipo e o contexto estarem preenchidos.'}</small></label>
      </div>
      <div className="panel"><p className="eyebrow">PROCESSAMENTO INTELIGENTE</p><h2>Revisão somente quando necessário</h2><p className="muted">Documentos confiáveis ficam aprovados automaticamente. O botão de revisão abre os dados extraídos para conferência quando houver dúvida.</p>
        {documents.length === 0 && <p className="muted">Nenhum documento processado ainda.</p>}
        {documents.map(document => <div className="setting-row" key={document.id}><div><strong>{document.file_name}</strong><span>{summary(document)}</span><span>Drive: {document.drive_sync_status === 'synced' ? 'salvo' : document.drive_sync_status === 'error' ? 'falha' : 'pendente'}{document.drive_sync_error ? ` · ${document.drive_sync_error}` : ''}</span></div><div className="document-actions"><span className={`tag ${isReviewRequired(document) ? 'planned' : 'ready'}`}>{isReviewRequired(document) ? 'Revisar necessário' : 'Aprovado'}</span><button className="text-button" disabled={busy} onClick={() => setSelected(document)}>{isReviewRequired(document) ? 'Ver revisão' : 'Ver detalhes'}</button><button className="text-button" disabled={busy} onClick={() => void reanalyze(document)}>Reanalisar</button>{document.drive_sync_status !== 'synced' && Boolean(document.extracted_data?.document_kind) && <button className="text-button" disabled={busy} onClick={() => void retryDrive(document)}>Tentar Drive novamente</button>}</div></div>)}
      </div>
    </section>
    {selected && <div className="modal-backdrop" onClick={() => setSelected(null)}><section className="modal review-modal" onClick={event => event.stopPropagation()}><div className="modal-head"><div><p className="eyebrow">CONFERÊNCIA</p><h2>{selected.file_name}</h2></div><button type="button" className="icon-button" onClick={() => setSelected(null)}>×</button></div><p className="muted">Aqui você vê o que o sistema conseguiu ler em linguagem normal. Se algum campo estiver errado, reanalise o arquivo ou corrija antes de importar.</p>{reviewPanel(selected)}<button className="secondary" onClick={() => setSelected(null)}>Fechar revisão</button></section></div>}
  </>;
}

function Deliveries() { return <><section className="hero-card delivery-hero"><div><p className="eyebrow light">CONTROLE DE ENTREGAS</p><h2>Transforme cada corrida em uma decisão melhor.</h2><p>Ganhos, combustível, quilometragem e lucro líquido em um só lugar.</p></div><div className="hero-stat"><strong>R$ 0,00</strong><span>lucro do período</span></div></section><section className="metric-grid"><Metric label="Ganhos" value="R$ 0,00" tone="green" /><Metric label="Custos" value="R$ 0,00" tone="cream" /><Metric label="Entregas" value="0" tone="dark" /></section><section className="panel empty-state"><div className="empty-icon">＋</div><h2>Comece registrando uma entrega</h2><p>Depois vamos conectar as funções da planilha “Controle de Entregas – Uber Entrega” a este módulo.</p><button className="primary">Registrar entrega</button></section></>; }
function Settings({ initialSection, onNavigate, userId, accounts, categories, creditCards, recurring, onAccountSaved, onCardSaved, onRecurringSaved, onDataRestored, onGenerateNow, recurringSchemaMissing, cardSchemaMissing, transferSchemaMissing, transactions, categoryArchiveSchemaMissing, onCategorySaved, onCategoryDeleted, installPromptAvailable, onInstall, iosDevice, standalone }: { initialSection: SettingsSectionKey | null; onNavigate: (section: Section) => void; userId: string | null; accounts: FluxAccount[]; categories: FluxCategory[]; creditCards: FluxCreditCard[]; recurring: FluxRecurring[]; onAccountSaved: (account: FluxAccount) => void; onCardSaved: (card: FluxCreditCard) => void; onRecurringSaved: (item: FluxRecurring) => void; onDataRestored: () => void; onGenerateNow: () => Promise<string>; recurringSchemaMissing: boolean; cardSchemaMissing: boolean; transferSchemaMissing: boolean; transactions: Transaction[]; categoryArchiveSchemaMissing: boolean; onCategorySaved: (category: FluxCategory) => void; onCategoryDeleted: (id: string) => void; installPromptAvailable: boolean; onInstall: () => void; iosDevice: boolean; standalone: boolean }) {
  const [message, setMessage] = useState('');
  // Menu enxuto: uma seção aberta por vez; retorno do OAuth já abre o E-mail.
  const [openSection, setOpenSection] = useState<SettingsSectionKey | null>(initialSection);
  useEffect(() => { if (initialSection) setOpenSection(initialSection); }, [initialSection]);
  const [showRecurringForm, setShowRecurringForm] = useState(false);
  const [categorySearch, setCategorySearch] = useState('');
  const [form, setForm] = useState<'account' | 'card' | null>(null);
  const [editingAccount, setEditingAccount] = useState<FluxAccount | null>(null);
  const [editingCard, setEditingCard] = useState<FluxCreditCard | null>(null);
  const [backupBusy, setBackupBusy] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [pendingRestore, setPendingRestore] = useState<{ backup: FluxoBackup; summary: RestoreSummary } | null>(null);
  const [editingCategory, setEditingCategory] = useState<FluxCategory | null>(null);
  const [showCategoryForm, setShowCategoryForm] = useState(false);
  const [categoryFormKind, setCategoryFormKind] = useState<'income' | 'expense'>('expense');
  const [categoryFormColor, setCategoryFormColor] = useState('');
  const [showArchivedCategories, setShowArchivedCategories] = useState(false);
  const [categoryBusy, setCategoryBusy] = useState(false);
  const [emailStatus, setEmailStatus] = useState<EmailStatus | null>(null);
  const [emailUnavailable, setEmailUnavailable] = useState('');
  const [emailBusy, setEmailBusy] = useState<EmailProvider | null>(null);
  const [emailTerms, setEmailTerms] = useState(termsToInput(DEFAULT_EMAIL_TERMS));
  const [emailWindowDays, setEmailWindowDays] = useState(30);
  const [docPasswordsStatus, setDocPasswordsStatus] = useState<DocumentPasswordsStatus | null>(null);
  const [docPasswordsUnavailable, setDocPasswordsUnavailable] = useState('');
  const [docPasswordBusy, setDocPasswordBusy] = useState(false);
  const [docPasswordLabel, setDocPasswordLabel] = useState('');
  const [docPasswordValue, setDocPasswordValue] = useState('');
  useEffect(() => {
    if (!fluxSupabase || !userId) return;
    let cancelled = false;
    getEmailStatus()
      .then(status => {
        if (cancelled) return;
        setEmailStatus(status);
        const saved = status.connections.find(item => item.search_terms?.length);
        if (saved?.search_terms?.length) setEmailTerms(termsToInput(saved.search_terms));
        const savedWindow = status.connections.find(item => item.window_days)?.window_days;
        if (savedWindow) setEmailWindowDays(savedWindow);
      })
      .catch(err => {
        if (cancelled) return;
        setEmailUnavailable(err instanceof EmailFunctionError && err.code === 'function_not_deployed'
          ? 'A função de e-mail ainda não foi publicada no Supabase (deploy da edge function email-documents).'
          : 'Não foi possível consultar o estado da integração de e-mail.');
      });
    return () => { cancelled = true; };
  }, [userId]);
  async function refreshEmailStatus() {
    try { setEmailStatus(await getEmailStatus()); setEmailUnavailable(''); }
    catch { /* mantém o estado anterior; a mensagem da ação já avisou */ }
  }
  useEffect(() => {
    if (!fluxSupabase || !userId) return;
    let cancelled = false;
    listDocumentPasswords()
      .then(status => { if (!cancelled) { setDocPasswordsStatus(status); setDocPasswordsUnavailable(''); } })
      .catch(err => {
        if (cancelled) return;
        setDocPasswordsUnavailable(err instanceof DocumentPasswordsFunctionError && err.code === 'function_not_deployed'
          ? 'A função de senhas de documentos ainda não foi publicada no Supabase (deploy da edge function document-passwords).'
          : 'Não foi possível consultar as senhas de documentos.');
      });
    return () => { cancelled = true; };
  }, [userId]);
  async function refreshDocPasswords() {
    try { setDocPasswordsStatus(await listDocumentPasswords()); setDocPasswordsUnavailable(''); }
    catch { /* mantém o estado anterior; a mensagem da ação já avisou */ }
  }
  async function saveDocPassword(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const label = docPasswordLabel.trim();
    if (!label || !docPasswordValue) { setMessage('Informe o tipo/rótulo e a senha do documento.'); return; }
    setDocPasswordBusy(true);
    try {
      const result = await saveDocumentPassword(label, docPasswordValue);
      // O valor sai da tela assim que salva; depois disso só o rótulo aparece.
      setDocPasswordValue('');
      setDocPasswordLabel('');
      setMessage(result.replaced
        ? `Senha de "${result.password.label}" atualizada. PDFs desse tipo abrem sozinhos na análise.`
        : `Senha de "${result.password.label}" salva com segurança. PDFs desse tipo abrem sozinhos na análise.`);
      await refreshDocPasswords();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Não foi possível salvar a senha.');
    } finally { setDocPasswordBusy(false); }
  }
  async function deleteDocPassword(id: string, label: string) {
    if (!window.confirm(`Excluir a senha de "${label}"? PDFs desse tipo voltam a ficar pendentes até cadastrar de novo.`)) return;
    setDocPasswordBusy(true);
    try {
      await deleteDocumentPassword(id);
      setMessage(`Senha de "${label}" excluída.`);
      await refreshDocPasswords();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Não foi possível excluir a senha.');
    } finally { setDocPasswordBusy(false); }
  }
  async function connectEmail(provider: EmailProvider) {
    setEmailBusy(provider);
    try {
      const { auth_url } = await startEmailConnect(provider);
      window.location.assign(auth_url);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Não foi possível iniciar a conexão.');
      setEmailBusy(null);
    }
  }
  async function syncEmailNow(provider: EmailProvider) {
    setEmailBusy(provider);
    try {
      const result = await syncEmailDocuments(provider, parseTermsInput(emailTerms), emailWindowDays);
      setMessage(`Busca no ${providerLabel(provider)} concluída: ${result.imported} documento(s) novo(s) aguardando revisão em Documentos, ${result.duplicates} já existia(m), ${result.skipped} ignorado(s)${result.errors ? `, ${result.errors} com erro` : ''}. Nada vira lançamento sem sua confirmação.`);
      await refreshEmailStatus();
      onDataRestored();
    } catch (err) {
      setMessage(err instanceof EmailFunctionError && err.code === 'needs_reconnect'
        ? `A autorização do ${providerLabel(provider)} expirou. Toque em Reconectar para autorizar de novo.`
        : err instanceof Error ? err.message : 'Não foi possível buscar no e-mail.');
      await refreshEmailStatus();
    } finally { setEmailBusy(null); }
  }
  async function disconnectEmailNow(provider: EmailProvider) {
    if (!window.confirm(`Desconectar o ${providerLabel(provider)}? O token guardado é apagado e o Fluxo para de buscar documentos. Os documentos já importados continuam.`)) return;
    setEmailBusy(provider);
    try {
      const result = await disconnectEmail(provider);
      setMessage(result.revoked_at_provider
        ? `${providerLabel(provider)} desconectado e autorização revogada no provedor.`
        : `${providerLabel(provider)} desconectado e token apagado daqui.${provider === 'outlook' ? ' Para revogar também na Microsoft: account.microsoft.com → Privacidade → Aplicativos e serviços.' : ''}`);
      await refreshEmailStatus();
    } catch (err) {
      setMessage(err instanceof Error ? err.message : 'Não foi possível desconectar.');
    } finally { setEmailBusy(null); }
  }
  async function saveAccountForm(event: React.FormEvent<HTMLFormElement>) { event.preventDefault(); if (!userId) return; const data = new FormData(event.currentTarget); const payload = { name: String(data.get('name')), institution: String(data.get('institution') || '') || null, pix_key: String(data.get('pix_key') || '') || null, account_type: String(data.get('account_type') || 'checking') as FluxAccount['account_type'], opening_balance_cents: Math.round(Number(data.get('opening_balance') || 0) * 100), active: true }; try { const account = editingAccount?.id ? await updateAccount(editingAccount.id, userId, payload) : await saveAccount({ user_id: userId, ...payload }); onAccountSaved(account); setMessage('Conta salva com segurança.'); setForm(null); setEditingAccount(null); } catch (error) { setMessage(error instanceof Error ? error.message : 'Não foi possível salvar a conta.'); } }
  async function addCard(event: React.FormEvent<HTMLFormElement>) { event.preventDefault(); if (!userId) return; const data = new FormData(event.currentTarget); const payload = { name: String(data.get('name')), institution: String(data.get('institution') || '') || null, last_four: String(data.get('last_four') || '') || null, limit_cents: Math.round(Number(data.get('limit') || 0) * 100), closing_day: Number(data.get('closing_day')) || null, due_day: Number(data.get('due_day')) || null, active: true }; try { const card = editingCard?.id ? await updateCreditCard(editingCard.id, userId, payload) : await saveCreditCard({ user_id: userId, ...payload }); onCardSaved(card); setMessage('Cartão salvo com segurança.'); setForm(null); setEditingCard(null); } catch (error) { setMessage(error instanceof Error ? error.message : 'Não foi possível salvar o cartão.'); } }
  async function addRecurring(event: React.FormEvent<HTMLFormElement>) { event.preventDefault(); if (!userId) return; const data = new FormData(event.currentTarget); const category = categories.find(item => item.id === String(data.get('category_id'))); if (!category) { setMessage('Selecione uma categoria.'); return; } try { const item = await saveRecurring({ user_id: userId, account_id: String(data.get('account_id') || '') || accounts[0]?.id || null, category_id: category.id, kind: category.kind, description: String(data.get('description')), amount_cents: Math.round(Number(data.get('amount')) * 100), frequency: String(data.get('frequency') || 'monthly') as FluxRecurring['frequency'], day_of_month: Number(data.get('day_of_month')), next_due_on: String(data.get('next_due_on')), variable_amount: data.get('variable_amount') === 'on', active: true }); onRecurringSaved(item); setShowRecurringForm(false); setMessage('Recorrência cadastrada. As ocorrências vencidas são geradas ao abrir o app ou pelo botão Gerar agora.'); event.currentTarget.reset(); } catch (error) { setMessage(error instanceof Error ? error.message : 'Não foi possível cadastrar a conta mensal.'); } }
  const downloadFile = (name: string, content: string, type: string) => { const url = URL.createObjectURL(new Blob([content], { type })); const link = document.createElement('a'); link.href = url; link.download = name; link.click(); URL.revokeObjectURL(url); };
  async function exportJson() { if (!userId) return; setBackupBusy(true); try { const backup = await exportBackup(userId); downloadFile(`fluxo-backup-${localDateKey()}.json`, serializeBackup(backup), 'application/json'); setMessage('Backup baixado. Guarde o arquivo em local seguro: ele contém seus dados financeiros.'); } catch (error) { setMessage(error instanceof Error ? `Não foi possível exportar: ${error.message}` : 'Não foi possível exportar o backup.'); } finally { setBackupBusy(false); } }
  async function exportCsv() { if (!userId) return; setBackupBusy(true); try { const backup = await exportBackup(userId); downloadFile(`fluxo-lancamentos-${localDateKey()}.csv`, transactionsToCsv(backup.data.transactions, backup.data.accounts, backup.data.categories), 'text/csv;charset=utf-8'); setMessage('Planilha de lançamentos baixada (CSV).'); } catch (error) { setMessage(error instanceof Error ? `Não foi possível exportar: ${error.message}` : 'Não foi possível exportar a planilha.'); } finally { setBackupBusy(false); } }
  async function chooseRestoreFile(event: React.ChangeEvent<HTMLInputElement>) { const file = event.target.files?.[0]; event.target.value = ''; if (!file || !userId) return; setBackupBusy(true); setPendingRestore(null); try { const prepared = await prepareRestore(userId, await file.text()); setPendingRestore(prepared); setMessage('Confira o resumo abaixo. Nada foi gravado ainda e nada será apagado.'); } catch (error) { setMessage(error instanceof Error ? error.message : 'Não foi possível ler o arquivo de backup.'); } finally { setBackupBusy(false); } }
  async function confirmRestore() { if (!userId || !pendingRestore) return; setBackupBusy(true); try { const summary = await restoreBackup(userId, pendingRestore.backup); setPendingRestore(null); setMessage(`Restauração concluída: ${summary.transactions.inserted} lançamento(s), ${summary.accounts.inserted} conta(s), ${summary.categories.inserted} categoria(s), ${summary.creditCards.inserted} cartão(ões), ${summary.recurring.inserted} recorrente(s) e ${summary.aliases.inserted} apelido(s) entraram; o que já existia foi mantido sem duplicar.${summary.cardFieldsDropped ? ` ${summary.cardFieldsDropped} lançamento(s) entraram sem o vínculo de cartão/parcela porque a migration do cartão (20261214170000) ainda não foi aplicada.` : ''}${summary.transferFieldsDropped ? ` ${summary.transferFieldsDropped} perna(s) de transferência entraram sem grupo/direção porque a migration da transferência (20261214220000) ainda não foi aplicada — elas não movem saldo até lá.` : ''}${summary.categoryArchiveDropped ? ` ${summary.categoryArchiveDropped} categoria(s) arquivada(s) entraram ativas porque a migration de categorias (20261215210000) ainda não foi aplicada.` : ''}`); onDataRestored(); } catch (error) { setMessage(error instanceof Error ? error.message : 'Não foi possível restaurar o backup.'); } finally { setBackupBusy(false); } }
  const restoreSummaryText = (summary: RestoreSummary) => `Entrariam: ${summary.transactions.inserted} lançamento(s), ${summary.accounts.inserted} conta(s), ${summary.categories.inserted} categoria(s), ${summary.creditCards.inserted} cartão(ões), ${summary.recurring.inserted} recorrente(s), ${summary.aliases.inserted} apelido(s). Já existem e serão ignorados: ${summary.transactions.skipped} lançamento(s), ${summary.accounts.skipped} conta(s), ${summary.categories.skipped} categoria(s). Documentos: ${summary.documentsNotRestored} metadado(s) no arquivo, não recriados (os arquivos não fazem parte do backup).`;

  // Categorias próprias: criar/renomear/cor/tipo/excluir usam colunas
  // que já existem; arquivar depende da migration 20261215210000.
  // Excluir e trocar tipo conferem o uso no banco antes (a tela não
  // carrega ocorrência descartada nem documento).
  const visibleUsage = (category: FluxCategory) => categoryUsage(category.id, transactions, recurring, categories);
  async function realUsage(category: FluxCategory) {
    if (fluxSupabase && userId && category.id) return countCategoryUsage(category.id, userId);
    return visibleUsage(category);
  }
  function openCategoryForm(category: FluxCategory | null) {
    setEditingCategory(category);
    setCategoryFormKind(category?.kind ?? 'expense');
    setCategoryFormColor(category?.color ?? '');
    setShowCategoryForm(true);
  }
  async function saveCategoryForm(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const name = String(data.get('category_name') || '').trim();
    const parentId = String(data.get('category_parent_id') || '') || null;
    const error = validateCategoryInput(categories, { name, kind: categoryFormKind, color: categoryFormColor || null, excludeId: editingCategory?.id });
    if (error) { setMessage(error); return; }
    setCategoryBusy(true);
    try {
      if (editingCategory?.id) {
        if (editingCategory.kind !== categoryFormKind) {
          const block = kindChangeBlock(editingCategory, categoryFormKind, await realUsage(editingCategory));
          if (block) { setMessage(block); return; }
        }
        // Renomear categoria do sistema mantém o slug: é ele que impede
        // o catálogo de semear a categoria de volta com o nome antigo.
        const patch = { name, kind: categoryFormKind, parent_id: parentId, color: categoryFormColor || null, ...(editingCategory.is_system ? {} : { slug: categorySlug(name) }) };
        const saved = fluxSupabase && userId
          ? await updateCategory(editingCategory.id, userId, patch)
          : { ...editingCategory, ...patch };
        onCategorySaved(saved);
        setMessage(`Categoria "${name}" atualizada. O histórico continua apontando para ela.`);
      } else {
        const payload = { name, kind: categoryFormKind, parent_id: parentId, slug: categorySlug(name), color: categoryFormColor || null, sort_order: 900 };
        const saved = fluxSupabase && userId
          ? await createCategory({ user_id: userId, ...payload })
          : { id: crypto.randomUUID(), user_id: userId ?? 'local', is_system: false, ...payload };
        onCategorySaved(saved);
        setMessage(`Categoria "${name}" criada. Ela já aparece nos seletores de ${categoryFormKind === 'income' ? 'receita' : 'despesa'}.`);
      }
      setShowCategoryForm(false); setEditingCategory(null);
    } catch (err) { setMessage(err instanceof Error ? err.message : 'Não foi possível salvar a categoria.'); }
    finally { setCategoryBusy(false); }
  }
  async function toggleArchiveCategory(category: FluxCategory) {
    if (!category.id) return;
    if (categoryArchiveSchemaMissing && fluxSupabase) { setMessage('Arquivar categoria aguarda a migration de categorias (20261215210000) ser aplicada no Supabase. Nada foi alterado.'); return; }
    const archiving = !isArchivedCategory(category);
    if (archiving && !window.confirm(`Arquivar "${category.name}"? Ela some dos seletores, mas continua nos relatórios e no histórico. Dá para reativar depois.`)) return;
    setCategoryBusy(true);
    try {
      const patch = { archived_at: archiving ? new Date().toISOString() : null };
      const saved = fluxSupabase && userId
        ? await updateCategory(category.id, userId, patch)
        : { ...category, ...patch };
      onCategorySaved(saved);
      setMessage(archiving ? `Categoria "${category.name}" arquivada: fora dos seletores, dentro do histórico.` : `Categoria "${category.name}" reativada e de volta aos seletores.`);
    } catch (err) { setMessage(err instanceof Error ? err.message : 'Não foi possível arquivar a categoria.'); }
    finally { setCategoryBusy(false); }
  }
  async function removeCategory(category: FluxCategory) {
    if (!category.id) return;
    const visibleBlock = deleteCategoryBlock(category, visibleUsage(category));
    if (visibleBlock) { setMessage(visibleBlock); return; }
    if (!window.confirm(`Excluir a categoria "${category.name}" de verdade? Ela não tem uso nenhum; essa ação não pode ser desfeita.`)) return;
    setCategoryBusy(true);
    try {
      const block = deleteCategoryBlock(category, await realUsage(category));
      if (block) { setMessage(block); return; }
      if (fluxSupabase && userId) await deleteCategory(category.id, userId);
      onCategoryDeleted(category.id);
      setMessage(`Categoria "${category.name}" excluída.`);
    } catch (err) { setMessage(err instanceof Error ? err.message : 'Não foi possível excluir a categoria.'); }
    finally { setCategoryBusy(false); }
  }
  const categoryRow = (category: FluxCategory) => {
    const usage = visibleUsage(category);
    const archived = isArchivedCategory(category);
    return <div className={`setting-row${archived ? ' archived-row' : ''}`} key={category.id}>
      <div>
        <strong>{category.color && <span className="category-dot" style={{ background: category.color }} />}{categoryOptionLabel(category, categories)}</strong>
        <span>{category.is_system ? 'Catálogo do Fluxo' : 'Categoria própria'} · {usage.transactions + usage.recurring > 0 ? `${usage.transactions} lançamento(s) · ${usage.recurring} recorrente(s)` : 'sem uso ainda'}{usage.children > 0 ? ` · ${usage.children} subcategoria(s)` : ''}</span>
      </div>
      <div className="row-actions">
        {archived && <span className="tag planned">Arquivada</span>}
        <button type="button" className="text-button" disabled={categoryBusy} onClick={() => openCategoryForm(category)}>Editar</button>
        <button type="button" className="text-button" disabled={categoryBusy} onClick={() => void toggleArchiveCategory(category)}>{archived ? 'Reativar' : 'Arquivar'}</button>
        <button type="button" className="text-button" disabled={categoryBusy} onClick={() => void removeCategory(category)}>Excluir</button>
      </div>
    </div>;
  };
  const categoryGroup = (kind: 'expense' | 'income', title: string) => {
    const rows = categories
      .filter(item => item.kind === kind && (showArchivedCategories || !isArchivedCategory(item)) && matchesCategorySearch(categoryOptionLabel(item, categories), categorySearch))
      .sort((a, b) => Number(isArchivedCategory(a)) - Number(isArchivedCategory(b)) || (a.sort_order ?? 0) - (b.sort_order ?? 0) || a.name.localeCompare(b.name, 'pt-BR'));
    return <div className="category-group"><h3>{title}</h3>{rows.length === 0 ? <p className="muted">{categorySearch.trim() ? 'Nenhuma categoria encontrada para essa busca.' : `Nenhuma categoria ${kind === 'income' ? 'de receita' : 'de despesa'} ativa.`}</p> : rows.map(categoryRow)}</div>;
  };
  const editingUsage = editingCategory ? visibleUsage(editingCategory) : null;
  const kindLocked = Boolean(editingCategory && editingUsage && (editingUsage.transactions > 0 || editingUsage.recurring > 0 || editingUsage.children > 0));
  const categoriesPanel = <div className="panel categories-panel">
    <p className="eyebrow">CATEGORIAS</p><h2>Suas categorias</h2>
    <p className="muted">Crie categorias próprias, renomeie e escolha a cor. Categoria com uso não é excluída nem troca de tipo — arquive para ela sumir dos seletores sem apagar o histórico. As do catálogo do Fluxo também podem ser arquivadas.</p>
    {categoryArchiveSchemaMissing && fluxSupabase && <div className="notice">Arquivar categoria aguarda a migration de categorias (20261215210000) ser aplicada no Supabase. Criar, renomear, cor e excluir sem uso já funcionam.</div>}
    <div className="form-grid">
      <button type="button" className="secondary" onClick={() => openCategoryForm(null)}>+ Nova categoria</button>
      <label className="check-line"><input type="checkbox" checked={showArchivedCategories} onChange={event => setShowArchivedCategories(event.target.checked)} /> Mostrar arquivadas ({categories.filter(isArchivedCategory).length})</label>
    </div>
    {showCategoryForm && <form className="compact-form" onSubmit={saveCategoryForm}>
      <p className="eyebrow">{editingCategory ? 'EDITAR CATEGORIA' : 'NOVA CATEGORIA'}</p>
      <input name="category_name" required maxLength={60} placeholder="Ex.: Academia" defaultValue={editingCategory?.name ?? ''} />
      <div className="form-grid">
        <label>Tipo<select value={categoryFormKind} disabled={kindLocked} onChange={event => setCategoryFormKind(event.target.value as 'income' | 'expense')}><option value="expense">Despesa</option><option value="income">Receita</option></select></label>
        <label>Dentro de (opcional)<select name="category_parent_id" defaultValue={editingCategory?.parent_id ?? ''} disabled={Boolean(editingUsage && editingUsage.children > 0)}><option value="">Categoria principal</option>{selectableCategories(categories, categoryFormKind, editingCategory?.parent_id).filter(item => !item.parent_id && item.id !== editingCategory?.id).map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      </div>
      {kindLocked && <p className="muted">O tipo está travado porque esta categoria já tem uso; trocar viraria o histórico de lado nos totais.</p>}
      <div>
        <span className="field-label">Cor</span>
        <div className="color-palette" role="radiogroup" aria-label="Cor da categoria">
          <button type="button" className={`color-swatch none${categoryFormColor === '' ? ' selected' : ''}`} title="Sem cor" aria-label="Sem cor" onClick={() => setCategoryFormColor('')} />
          {CATEGORY_COLORS.map(color => <button type="button" key={color.value} className={`color-swatch${categoryFormColor === color.value ? ' selected' : ''}`} style={{ background: color.value }} title={color.label} aria-label={color.label} onClick={() => setCategoryFormColor(color.value)} />)}
        </div>
      </div>
      <button className="secondary" type="submit" disabled={categoryBusy}>{categoryBusy ? 'Salvando…' : editingCategory ? 'Salvar categoria' : 'Criar categoria'}</button>
      <button className="text-button" type="button" onClick={() => { setShowCategoryForm(false); setEditingCategory(null); }}>Cancelar</button>
    </form>}
    <input className="category-search" type="search" value={categorySearch} onChange={event => setCategorySearch(event.target.value)} placeholder="Buscar categoria…" aria-label="Buscar categoria" />
    <div className="category-scroll">
      {categoryGroup('expense', 'Despesas')}
      {categoryGroup('income', 'Receitas')}
    </div>
  </div>;
  const emailProviderRow = (provider: EmailProvider) => {
    const connection = emailStatus?.connections.find(item => item.provider === provider);
    const configured = Boolean(emailStatus?.configured[provider]);
    const active = connection?.status === 'active';
    const needsReconnect = connection?.status === 'needs_reconnect' || connection?.status === 'error';
    const busy = emailBusy === provider;
    return <div className="setting-row" key={provider}>
      <div>
        <strong>{providerLabel(provider)}</strong>
        <span>{connection && connection.status !== 'revoked'
          ? `${connection.email_masked ?? 'conta conectada'} · ${connectionStatusLabel(connection.status)}${connection.last_sync_at ? ` · última busca ${new Date(connection.last_sync_at).toLocaleString('pt-BR')}` : ' · nenhuma busca ainda'}`
          : configured ? 'Pronto para conectar (somente leitura)' : 'Aguardando configuração'}</span>
        {connection?.last_sync_summary && <span>Última rodada: {connection.last_sync_summary.imported ?? 0} novo(s), {connection.last_sync_summary.duplicates ?? 0} duplicado(s), {connection.last_sync_summary.skipped ?? 0} ignorado(s){connection.last_sync_summary.errors ? `, ${connection.last_sync_summary.errors} erro(s)` : ''}.</span>}
      </div>
      <div className="row-actions">
        {active && <button type="button" className="secondary" disabled={busy} onClick={() => void syncEmailNow(provider)}>{busy ? 'Buscando…' : 'Buscar agora'}</button>}
        {configured && !active && <button type="button" className="secondary" disabled={busy} onClick={() => void connectEmail(provider)}>{busy ? 'Abrindo…' : needsReconnect ? 'Reconectar' : 'Conectar'}</button>}
        {connection && connection.status !== 'revoked' && <button type="button" className="text-button" disabled={busy} onClick={() => void disconnectEmailNow(provider)}>Desconectar</button>}
      </div>
    </div>;
  };
  const emailConfigured = Boolean(emailStatus && (emailStatus.configured.gmail || emailStatus.configured.outlook));
  const emailPanel = <div className="panel">
    <p className="eyebrow">E-MAIL</p><h2>Documentos do Gmail / Outlook</h2>
    <p className="muted">Busca faturas, boletos e contas com anexo PDF ou imagem e traz para <strong>Documentos</strong> aguardando sua revisão — nunca vira lançamento sem confirmação. Acesso <strong>somente leitura</strong>: o Fluxo não apaga, não marca como lido e não altera sua caixa postal. O token fica cifrado no servidor; aqui você só vê a conta mascarada e o status.</p>
    {!fluxSupabase && <div className="notice">Supabase não configurado neste aparelho; a integração de e-mail precisa dele.</div>}
    {fluxSupabase && !emailStatus && !emailUnavailable && <p className="muted">Consultando o estado da integração…</p>}
    {emailUnavailable && <div className="notice">Integração aguardando configuração: {emailUnavailable} Passo a passo completo em <strong>docs/EMAIL_DOCUMENTOS.md</strong> no repositório (custo zero).</div>}
    {emailStatus && !emailStatus.migration_applied && <div className="notice">Integração aguardando configuração: falta aplicar a migration <strong>20261216100000_flux_email_documentos.sql</strong> no Supabase. Depois vêm os apps OAuth (Google/Microsoft) e os secrets da função — passo a passo em <strong>docs/EMAIL_DOCUMENTOS.md</strong>.</div>}
    {emailStatus?.migration_applied && !emailConfigured && <div className="notice">Integração aguardando configuração: faltam os apps OAuth e/ou secrets ({[...new Set([...emailStatus.missing.gmail, ...emailStatus.missing.outlook])].join(', ')}). Redirect URI para cadastrar nos provedores: <strong>{emailStatus.redirect_uri}</strong>. Passo a passo em <strong>docs/EMAIL_DOCUMENTOS.md</strong> (custo zero; no Google, app pessoal não verificado mostra uma tela de aviso — é esperado).</div>}
    {emailStatus && <>
      {emailProviderRow('gmail')}
      {emailProviderRow('outlook')}
      {emailStatus.pending_review > 0 && <p className="muted">{emailStatus.pending_review} documento(s) de e-mail aguardando revisão. <button type="button" className="text-button" onClick={() => onNavigate('documents')}>Ver em Documentos →</button></p>}
      <div className="form-grid">
        <label>Termos de busca (separados por vírgula)<input value={emailTerms} onChange={event => setEmailTerms(event.target.value)} placeholder="fatura, boleto, conta…" /></label>
        <label>Janela<select value={emailWindowDays} onChange={event => setEmailWindowDays(Number(event.target.value))}><option value={7}>Últimos 7 dias</option><option value={30}>Últimos 30 dias</option><option value={60}>Últimos 60 dias</option><option value={90}>Últimos 90 dias</option></select></label>
      </div>
      <p className="muted">Cada busca examina até 50 mensagens e importa até 20 anexos (PDF/JPEG/PNG/WebP de até 10 MB). Anexo já importado não duplica. E-mail sem anexo não é importado. A busca é manual ("Buscar agora"); automática fica para depois, sem custo novo.</p>
    </>}
  </div>;
  const docPasswordsPanel = <div className="panel">
    <p className="eyebrow">SENHAS DE DOCUMENTOS</p><h2>PDFs protegidos abrem sozinhos</h2>
    <p className="muted">A maioria das faturas e contas em PDF vem com senha (em geral o CPF). Cadastre a senha <strong>uma vez por tipo de documento</strong> e o Fluxo abre o PDF sozinho na análise. A senha fica <strong>cifrada no servidor</strong>: aqui você só vê o tipo e "salva" — o valor nunca volta para a tela, não entra no backup e dá para excluir quando quiser. Se a senha for o CPF, o sistema também tenta os formatos que os bancos usam (só dígitos, formatado, primeiros dígitos).</p>
    {!fluxSupabase && <div className="notice">Supabase não configurado neste aparelho; as senhas de documentos precisam dele.</div>}
    {fluxSupabase && !docPasswordsStatus && !docPasswordsUnavailable && <p className="muted">Consultando as senhas salvas…</p>}
    {docPasswordsUnavailable && <div className="notice">Senhas de documentos aguardando configuração: {docPasswordsUnavailable} Passo a passo em <strong>docs/SENHAS_DOCUMENTOS.md</strong> no repositório.</div>}
    {docPasswordsStatus && !docPasswordsStatus.migration_applied && <div className="notice">Senhas de documentos aguardando configuração: falta aplicar a migration <strong>20261216180000_flux_document_passwords.sql</strong> no Supabase e publicar a função <strong>document-passwords</strong>. Passo a passo em <strong>docs/SENHAS_DOCUMENTOS.md</strong>.</div>}
    {docPasswordsStatus?.migration_applied && !docPasswordsStatus.configured && <div className="notice">Senhas de documentos aguardando configuração: falta o secret de cifragem no servidor (o mesmo dos tokens de e-mail). Passo a passo em <strong>docs/SENHAS_DOCUMENTOS.md</strong>.</div>}
    {docPasswordsStatus?.migration_applied && <>
      {docPasswordsStatus.passwords.length === 0 && <p className="muted">Nenhuma senha salva ainda. Cadastre a primeira abaixo — por exemplo, "Fatura cartão" com a senha que o banco usa.</p>}
      {docPasswordsStatus.passwords.map(item => <div className="setting-row" key={item.id}><div><strong>{item.label}</strong><span>Senha salva com segurança</span></div><div><span className="tag ready">Salva</span><button type="button" className="text-button" disabled={docPasswordBusy} onClick={() => void deleteDocPassword(item.id, item.label)}>Excluir</button></div></div>)}
      <form className="compact-form" onSubmit={saveDocPassword}>
        <p className="eyebrow">NOVA SENHA DE DOCUMENTO</p>
        <div className="form-grid">
          <label>Tipo / rótulo<input value={docPasswordLabel} onChange={event => setDocPasswordLabel(event.target.value)} placeholder="Ex.: Fatura cartão" list="doc-password-labels" maxLength={60} autoComplete="off" /></label>
          <label>Senha do PDF<input type="password" value={docPasswordValue} onChange={event => setDocPasswordValue(event.target.value)} placeholder="Senha que abre o PDF" maxLength={128} autoComplete="off" /></label>
        </div>
        <datalist id="doc-password-labels">{DOCUMENT_PASSWORD_LABEL_SUGGESTIONS.map(label => <option key={label} value={label} />)}</datalist>
        <button className="secondary" type="submit" disabled={docPasswordBusy || !docPasswordLabel.trim() || !docPasswordValue}>{docPasswordBusy ? 'Salvando…' : 'Salvar senha'}</button>
        <p className="muted">Cadastrar de novo com o mesmo tipo substitui a senha. Depois de salvar, o valor some da tela e não é mostrado de novo.</p>
      </form>
    </>}
  </div>;
  const installPanel = <div className="panel">
    <p className="eyebrow">NO CELULAR</p><h2>Instalar o Fluxo</h2>
    {standalone
      ? <p className="muted">Você já está usando o Fluxo como aplicativo instalado neste aparelho.</p>
      : installPromptAvailable
        ? <><p className="muted">Instale para abrir o Fluxo como aplicativo, direto da tela inicial, sem passar pelo navegador.</p><button type="button" className="secondary" onClick={onInstall}>Instalar no celular</button></>
        : iosDevice
          ? <p className="muted">No iPhone/iPad: toque em <strong>Compartilhar</strong> no Safari e depois em <strong>Adicionar à Tela de Início</strong>. O Fluxo passa a abrir como aplicativo.</p>
          : <p className="muted">No Chrome do Android: abra o menu <strong>⋮</strong> e toque em <strong>Instalar aplicativo</strong> (ou "Adicionar à tela inicial"). Se o botão de instalar aparecer aqui, é um toque só.</p>}
    <p className="muted">Limite honesto: sem internet o app abre, mas os dados vivem no Supabase e precisam de conexão para carregar e salvar. Nada fica fingido como salvo offline.</p>
  </div>;
  const accountForm = form === 'account' && <form className="compact-form" onSubmit={saveAccountForm}><p className="eyebrow">{editingAccount ? 'EDITAR CONTA' : 'NOVA CONTA'}</p><div className="form-grid"><input name="name" required placeholder="Nome da conta" defaultValue={editingAccount?.name ?? ''} /><input name="institution" placeholder="Banco ou instituição" defaultValue={editingAccount?.institution ?? ''} /></div><div className="form-grid"><select name="account_type" defaultValue={editingAccount?.account_type ?? 'checking'}><option value="checking">Conta corrente</option><option value="savings">Poupança</option><option value="wallet">Carteira digital</option><option value="cash">Dinheiro em espécie</option><option value="other">Outra</option></select><input name="opening_balance" type="number" step="0.01" placeholder="Saldo inicial (R$)" defaultValue={(editingAccount?.opening_balance_cents ?? 0) / 100} /></div><input name="pix_key" placeholder="Chave Pix desta conta (opcional)" defaultValue={editingAccount?.pix_key ?? ''} /><button className="secondary" type="submit">Salvar conta</button><button className="text-button" type="button" onClick={() => { setForm(null); setEditingAccount(null); }}>Cancelar</button></form>;
  const cardForm = form === 'card' && <form className="compact-form" onSubmit={addCard}><p className="eyebrow">{editingCard ? 'EDITAR CARTÃO' : 'NOVO CARTÃO'}</p><div className="form-grid"><input name="name" required placeholder="Nome do cartão" defaultValue={editingCard?.name ?? ''} /><input name="institution" placeholder="Banco emissor" defaultValue={editingCard?.institution ?? ''} /></div><div className="form-grid"><input name="limit" type="number" min="0" step="0.01" required placeholder="Limite (R$)" defaultValue={(editingCard?.limit_cents ?? 0) / 100} /><input name="last_four" inputMode="numeric" maxLength={4} placeholder="Últimos 4 dígitos" defaultValue={editingCard?.last_four ?? ''} /></div><div className="form-grid"><input name="closing_day" type="number" min="1" max="31" placeholder="Dia de fechamento" defaultValue={editingCard?.closing_day ?? ''} /><input name="due_day" type="number" min="1" max="31" placeholder="Dia de vencimento" defaultValue={editingCard?.due_day ?? ''} /></div><button className="secondary" type="submit">Salvar cartão</button><button className="text-button" type="button" onClick={() => { setForm(null); setEditingCard(null); }}>Cancelar</button></form>;
  const accountsPanel = <div className="panel"><p className="eyebrow">CADASTROS FINANCEIROS</p><h2>Contas e cartões</h2><p className="muted">Cadastre a origem do dinheiro e os cartões usados. Você pode corrigir qualquer cadastro depois.</p><div className="form-grid"><button className="secondary" onClick={() => { setEditingAccount(null); setEditingCard(null); setForm('account'); }}>+ Adicionar conta</button><button className="secondary" onClick={() => { setEditingAccount(null); setEditingCard(null); setForm('card'); }}>+ Adicionar cartão</button></div>{accounts.map(account => <div className="setting-row" key={account.id}><div><strong>{account.name}</strong><span>{account.institution || 'Conta'} · saldo inicial {moneyCents(account.opening_balance_cents ?? 0)}{account.pix_key ? ` · Pix ${account.pix_key}` : ''}</span></div><div><span className="tag ready">Ativa</span><button className="text-button" onClick={() => { setEditingAccount(account); setForm('account'); }}>Editar</button></div></div>)}{cardSchemaMissing && <div className="notice">Fatura e compra no cartão aguardam a migration do cartão (20261214170000) ser aplicada no Supabase. Até lá, o app não grava compra como cartão.</div>}{transferSchemaMissing && <div className="notice">Transferência entre contas aguarda a migration da transferência (20261214220000) ser aplicada no Supabase. Até lá, o app não grava transferência como despesa/receita. Os relatórios por categoria já funcionam.</div>}{creditCards.map(card => <div className="setting-row" key={card.id}><div><strong>{card.name}</strong><span>{card.institution || 'Cartão'} · limite {money((card.limit_cents ?? 0) / 100)}{validDay(card.closing_day) != null && validDay(card.due_day) != null ? ` · fecha dia ${card.closing_day} · vence dia ${card.due_day}` : ' · configure o dia de fechamento e de vencimento para usar fatura'}</span></div><div><span className="tag ready">Ativo</span><button className="text-button" onClick={() => { setEditingCard(card); setForm('card'); }}>Editar</button></div></div>)}{accountForm}{cardForm}</div>;
  const recurringPanel = <div className="panel"><p className="eyebrow">CONTAS RECORRENTES</p><h2>Despesas e receitas que se repetem</h2><p className="muted">Cada vencimento vira um lançamento “a vencer” ao abrir o app (ou pelo botão abaixo), sem duplicar e sem contar como pago. Você marca como pago/recebido nos Vencimentos da visão geral. Ocorrências com mais de 92 dias não são geradas retroativamente.</p>{recurringSchemaMissing && <div className="notice">A geração está aguardando a migration de status (20261211140000) ser aplicada no Supabase. Até lá, nada é gerado — nenhum lançamento nasce “pago” disfarçado.</div>}<button className="secondary" disabled={generating || !userId} onClick={() => { setGenerating(true); void onGenerateNow().then(text => setMessage(text)).catch(error => setMessage(error instanceof Error ? error.message : 'Não foi possível gerar.')).finally(() => setGenerating(false)); }}>{generating ? 'Gerando…' : 'Gerar agora'}</button>{recurring.length === 0 && <p className="muted">Nenhuma recorrência cadastrada ainda.</p>}{recurring.map(item => { const next = nextOccurrences(item, todayInSaoPaulo(), 3); return <div className="setting-row" key={item.id}><div><strong>{item.description}</strong><span>{money(item.amount_cents / 100)}{item.variable_amount ? ' (variável)' : ''} · {item.frequency === 'yearly' ? 'anual' : 'mensal'} · dia {item.day_of_month ?? '—'}</span><span>{next.length ? `Próximas (previsão): ${next.map(date => formatDateKey(date)).join(' · ')}` : 'Sem próxima ocorrência'}</span></div><span className="tag planned">{item.frequency === 'yearly' ? 'Anual' : 'Mensal'}</span></div>; })}{showRecurringForm ? <form className="compact-form" onSubmit={addRecurring}><p className="eyebrow">NOVA RECORRÊNCIA</p><input name="description" required placeholder="Ex.: Condomínio" /><div className="form-grid"><input name="amount" type="number" min="0.01" step="0.01" required placeholder="Valor (R$)" /><input name="day_of_month" type="number" min="1" max="31" required placeholder="Dia do mês" /></div><div className="form-grid"><select name="frequency" defaultValue="monthly"><option value="monthly">Mensal</option><option value="yearly">Anual</option></select><select name="account_id" defaultValue={accounts[0]?.id ?? ''}>{accounts.length === 0 && <option value="">Sem conta cadastrada</option>}{accounts.map(account => <option key={account.id} value={account.id}>{account.name}{account.institution ? ` · ${account.institution}` : ''}</option>)}</select></div><select name="category_id" required><option value="">Categoria</option>{[...selectableCategories(categories, 'expense'), ...selectableCategories(categories, 'income')].map(item => <option key={item.id} value={item.id}>{categoryOptionLabel(item, categories)}{item.kind === 'income' ? ' (receita)' : ''}</option>)}</select><label>Próximo vencimento<input name="next_due_on" type="date" required defaultValue={localDateKey()} /></label><label className="check-line"><input type="checkbox" name="variable_amount" /> O valor pode variar</label><button className="secondary" type="submit">Cadastrar recorrência</button><button className="text-button" type="button" onClick={() => setShowRecurringForm(false)}>Cancelar</button></form> : <button type="button" className="secondary" onClick={() => setShowRecurringForm(true)}>+ Nova recorrência</button>}</div>;
  const backupPanel = <div className="panel"><p className="eyebrow">BACKUP E RESTAURAÇÃO</p><h2>Seus dados, com cópia sua</h2><p className="muted">O backup completo (JSON) guarda contas, categorias, cartões, recorrentes, lançamentos e apelidos de documentos, mais os metadados dos documentos. Os arquivos dos documentos (PDFs) não entram no backup. Atenção: o arquivo contém seus dados financeiros — guarde em local seguro e não compartilhe.</p><div className="form-grid"><button className="secondary" disabled={backupBusy || !userId} onClick={() => void exportJson()}>Exportar backup completo (JSON)</button><button className="secondary" disabled={backupBusy || !userId} onClick={() => void exportCsv()}>Exportar lançamentos (CSV)</button></div><label className="dropzone"><input type="file" accept=".json,application/json" disabled={backupBusy || !userId} onChange={event => void chooseRestoreFile(event)} /><span>{backupBusy ? 'Processando…' : 'Importar backup do Fluxo (JSON)'}</span><small>A restauração mescla sem apagar e sem duplicar o que já existe</small></label>{pendingRestore && <><p className="muted">{restoreSummaryText(pendingRestore.summary)}</p><div className="form-grid"><button className="primary" disabled={backupBusy} onClick={() => void confirmRestore()}>Confirmar restauração</button><button className="text-button" disabled={backupBusy} onClick={() => setPendingRestore(null)}>Cancelar</button></div></>}</div>;
  const integrationsPanel = <div className="panel"><p className="eyebrow">INTEGRAÇÕES</p><h2>Automatizações gratuitas</h2><div className="setting-row"><div><strong>Extrato OFX / CSV</strong><span>Importar movimentações do banco com prévia e sem duplicar</span></div><button className="text-button" onClick={() => onNavigate('transactions')}>Importar extrato</button></div><div className="setting-row"><div><strong>Open Finance</strong><span>Integração bancária automática, opcional</span></div><span className="tag planned">Futuro</span></div><button className="secondary" onClick={() => onNavigate('deliveries')}>Abrir controle de entregas</button></div>;
  const archivedCount = categories.filter(item => isArchivedCategory(item)).length;
  const settingsSections: { key: SettingsSectionKey; title: string; summary: string; content: React.ReactNode }[] = [
    { key: 'accounts', title: 'Contas e cartões', summary: accountsSummary(accounts.length, creditCards.length), content: accountsPanel },
    { key: 'categories', title: 'Categorias', summary: categoriesSummary(categories.length - archivedCount, archivedCount), content: categoriesPanel },
    { key: 'recurring', title: 'Recorrências', summary: recurringSummary(recurring.length), content: recurringPanel },
    { key: 'email', title: 'E-mail', summary: emailSummary(emailStatus ? emailStatus.connections : null, emailStatus?.pending_review ?? 0), content: emailPanel },
    { key: 'document-passwords', title: 'Senhas de documentos', summary: documentPasswordsSummary(docPasswordsStatus ? docPasswordsStatus.passwords.length : null), content: docPasswordsPanel },
    { key: 'backup', title: 'Backup e restauração', summary: 'Cópia completa dos seus dados (JSON/CSV)', content: backupPanel },
    ...(standalone ? [] : [{ key: 'install' as SettingsSectionKey, title: 'Instalar no celular', summary: installPromptAvailable ? 'Pronto para instalar neste aparelho' : 'Abrir o Fluxo como aplicativo', content: installPanel }]),
    { key: 'integrations', title: 'Integrações', summary: 'Extrato OFX/CSV e automatizações', content: integrationsPanel },
  ];
  return <section className="settings-menu">
    {message && <div className="notice">{message}</div>}
    {settingsSections.map(item => {
      const open = openSection === item.key;
      return <div className={`settings-item${open ? ' open' : ''}`} key={item.key}>
        <button type="button" className="settings-item-head" aria-expanded={open} onClick={() => setOpenSection(open ? null : item.key)}>
          <span className="settings-item-text"><strong>{item.title}</strong><span>{item.summary}</span></span>
          <span className="settings-chevron" aria-hidden="true">›</span>
        </button>
        {open && <div className="settings-item-body">{item.content}</div>}
      </div>;
    })}
  </section>;
}
createRoot(document.getElementById('root')!).render(<App />);
