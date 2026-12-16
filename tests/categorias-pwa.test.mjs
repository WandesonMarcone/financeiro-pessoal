import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CATEGORY_COLORS,
  categoryDisplayLabel,
  categorySlug,
  categoryUsage,
  deleteCategoryBlock,
  findDuplicateCategory,
  isArchivedCategory,
  kindChangeBlock,
  normalizeCategoryName,
  selectableCategories,
  validateCategoryInput,
} from '../src/categorias.ts';
import { createBackup, parseBackup, planRestore, serializeBackup } from '../src/backup.ts';
import { categoryReport } from '../src/relatorios.ts';
import {
  installInviteDismissed,
  isIosDevice,
  isStandaloneDisplay,
  shouldRegisterServiceWorker,
} from '../src/pwa.ts';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const cats = () => ([
  { id: 'moradia', name: 'Moradia', kind: 'expense', parent_id: null, is_system: true, sort_order: 100 },
  { id: 'energia', name: 'Energia', kind: 'expense', parent_id: 'moradia', is_system: true, sort_order: 103 },
  { id: 'alimentacao', name: 'Alimentação', kind: 'expense', parent_id: null, is_system: true, sort_order: 1 },
  { id: 'academia', name: 'Academia', kind: 'expense', parent_id: null, is_system: false, color: '#276653', sort_order: 900 },
  { id: 'salario', name: 'Salário', kind: 'income', parent_id: null, is_system: true, sort_order: 800 },
  { id: 'antiga', name: 'Assinatura antiga', kind: 'expense', parent_id: null, is_system: false, archived_at: '2026-12-01T12:00:00Z', sort_order: 900 },
]);

test('categoria: duplicado no mesmo tipo ignora acento, caixa e espaços', () => {
  assert.equal(normalizeCategoryName('  Alimentação   Caseira '), 'alimentacao caseira');
  assert.equal(categorySlug('Alimentação Caseira'), 'alimentacao-caseira');
  const dup = findDuplicateCategory(cats(), { name: 'alimentacao', kind: 'expense' });
  assert.equal(dup.id, 'alimentacao');
  // Mesmo nome em outro tipo pode.
  assert.equal(findDuplicateCategory(cats(), { name: 'Alimentação', kind: 'income' }), null);
  // Renomear para o próprio nome não é duplicado.
  assert.equal(findDuplicateCategory(cats(), { name: 'ACADEMIA', kind: 'expense', excludeId: 'academia' }), null);
  assert.match(
    validateCategoryInput(cats(), { name: 'alimentacao', kind: 'expense' }),
    /Já existe uma categoria de despesa chamada "Alimentação"/,
  );
  // Arquivada com o mesmo nome: manda reativar, não criar outra.
  assert.match(
    validateCategoryInput(cats(), { name: 'assinatura antiga', kind: 'expense' }),
    /arquivada.*Reative/,
  );
  assert.equal(validateCategoryInput(cats(), { name: 'Pets', kind: 'expense', color: CATEGORY_COLORS[0].value }), null);
  assert.match(validateCategoryInput(cats(), { name: 'Pets', kind: 'expense', color: '#123456' }), /paleta/);
  assert.match(validateCategoryInput(cats(), { name: '   ', kind: 'expense' }), /Informe o nome/);
});

test('categoria: uso conta lançamento, recorrente e subcategoria', () => {
  const usage = categoryUsage(
    'energia',
    [{ categoryId: 'energia' }, { categoryId: 'energia' }, { categoryId: 'academia' }],
    [{ category_id: 'energia' }],
    cats(),
  );
  assert.deepEqual(usage, { transactions: 2, recurring: 1, documents: 0, children: 0, total: 3 });
  assert.equal(categoryUsage('moradia', [], [], cats()).children, 1);
  assert.equal(categoryUsage(null, [{ categoryId: 'energia' }]).total, 0);
});

test('categoria: trocar tipo só sem uso; com uso trava com explicação', () => {
  const [moradia, energia, , academia] = cats();
  const semUso = categoryUsage('academia', [], [], cats());
  assert.equal(kindChangeBlock(academia, 'income', semUso), null);
  assert.equal(kindChangeBlock(academia, 'expense', semUso), null);
  const comUso = categoryUsage('energia', [{ categoryId: 'energia' }], [], cats());
  assert.match(kindChangeBlock(energia, 'income', comUso), /não pode trocar de tipo/);
  const comFilha = categoryUsage('moradia', [], [], cats());
  assert.match(kindChangeBlock(moradia, 'income', comFilha), /subcategorias/);
});

test('categoria: excluir só própria sem uso e sem filhas; resto arquiva', () => {
  const [moradia, energia, , academia] = cats();
  assert.equal(deleteCategoryBlock(academia, categoryUsage('academia', [], [], cats())), null);
  assert.match(
    deleteCategoryBlock(academia, categoryUsage('academia', [{ categoryId: 'academia' }], [], cats())),
    /Arquive/,
  );
  assert.match(deleteCategoryBlock(energia, categoryUsage('energia', [], [], cats())), /catálogo do Fluxo/);
  assert.match(
    deleteCategoryBlock({ ...moradia, is_system: false }, categoryUsage('moradia', [], [], cats())),
    /subcategoria/,
  );
});

test('categoria: arquivada some do seletor, fica no relatório e no histórico', () => {
  const all = cats();
  const options = selectableCategories(all, 'expense');
  assert.ok(!options.some((item) => item.id === 'antiga'));
  assert.ok(options.some((item) => item.id === 'academia'));
  // Editando lançamento antigo dela: continua selecionável só para ele.
  const editing = selectableCategories(all, 'expense', 'antiga');
  assert.ok(editing.some((item) => item.id === 'antiga'));
  assert.equal(isArchivedCategory(all.find((item) => item.id === 'antiga')), true);
  assert.equal(
    categoryDisplayLabel(all.find((item) => item.id === 'antiga'), all, { markArchived: true }),
    'Assinatura antiga (arquivada)',
  );
  assert.equal(
    categoryDisplayLabel(all.find((item) => item.id === 'energia'), all),
    'Moradia · Energia',
  );
  // Relatório do mês inclui a arquivada pelo lançamento dela.
  const report = categoryReport([
    { kind: 'expense', date: '2026-12-05', amountCents: 4990, status: 'paid', categoryId: 'antiga', categoryLabel: 'Assinatura antiga' },
    { kind: 'expense', date: '2026-12-06', amountCents: 12000, status: 'paid', categoryId: 'academia', categoryLabel: 'Academia' },
  ], '2026-12');
  assert.equal(report.expense.totalCents, 16990);
  assert.ok(report.expense.lines.some((line) => line.categoryId === 'antiga' && line.totalCents === 4990));
});

test('backup: categoria arquivada viaja e restaurar não duplica (nome normalizado + tipo)', () => {
  const data = {
    accounts: [], creditCards: [], recurring: [], transactions: [], aliases: [], documents: [],
    categories: [
      { id: 'c1', user_id: 'u1', name: 'Alimentação', kind: 'expense', parent_id: null },
      { id: 'c2', user_id: 'u1', name: 'Assinatura antiga', kind: 'expense', parent_id: null, color: '#276653', is_system: false, archived_at: '2026-12-01T12:00:00Z' },
    ],
  };
  const backup = parseBackup(serializeBackup(createBackup(data, '2026-12-15T00:00:00Z')));
  assert.equal(backup.data.categories[1].archived_at, '2026-12-01T12:00:00Z');
  assert.equal(backup.data.categories[1].color, '#276653');
  // Banco já tem "alimentacao" (sem acento): é a mesma, não duplica.
  const existing = {
    accounts: [], creditCards: [], recurring: [], transactions: [], aliases: [], documents: [],
    categories: [{ id: 'db1', name: 'alimentacao', kind: 'expense', parent_id: null }],
  };
  const plan = planRestore(backup, existing);
  assert.equal(plan.summary.categories.skipped, 1);
  assert.equal(plan.summary.categories.inserted, 1);
  assert.equal(plan.categoriesToInsert[0].name, 'Assinatura antiga');
  assert.equal(plan.categoryIdMap.get('c1'), 'db1');
  // Backup antigo, sem archived_at, continua restaurável.
  const old = parseBackup(JSON.stringify({
    format: 'fluxo-backup', version: 1, exported_at: '2026-12-11T00:00:00Z', documents: 'metadata-only',
    data: { accounts: [], categories: [{ id: 'x', name: 'Pets', kind: 'expense' }], creditCards: [], recurring: [], transactions: [], aliases: [], documents: [] },
  }));
  assert.equal(planRestore(old, existing).summary.categories.inserted, 1);
});

test('pwa: service worker só em produção HTTPS; iPhone e instalado detectados', () => {
  assert.equal(shouldRegisterServiceWorker({ prod: true, protocol: 'https:', hasServiceWorker: true }), true);
  assert.equal(shouldRegisterServiceWorker({ prod: false, protocol: 'https:', hasServiceWorker: true }), false);
  assert.equal(shouldRegisterServiceWorker({ prod: true, protocol: 'http:', hasServiceWorker: true }), false);
  assert.equal(shouldRegisterServiceWorker({ prod: true, protocol: 'https:', hasServiceWorker: false }), false);
  assert.equal(isIosDevice({ userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)' }), true);
  assert.equal(isIosDevice({ userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X)', platform: 'MacIntel', maxTouchPoints: 5 }), true);
  assert.equal(isIosDevice({ userAgent: 'Mozilla/5.0 (Linux; Android 14)', platform: 'Linux armv8l', maxTouchPoints: 5 }), false);
  assert.equal(isStandaloneDisplay({ displayModeStandalone: true }), true);
  assert.equal(isStandaloneDisplay({ displayModeStandalone: false, navigatorStandalone: true }), true);
  assert.equal(isStandaloneDisplay({ displayModeStandalone: false }), false);
  const now = Date.parse('2026-12-15T12:00:00Z');
  assert.equal(installInviteDismissed(String(now - 1000), now), true);
  assert.equal(installInviteDismissed(String(now - 31 * 24 * 3600 * 1000), now), false);
  assert.equal(installInviteDismissed(null, now), false);
  assert.equal(installInviteDismissed('lixo', now), false);
});

const pngSize = (path) => {
  const bytes = readFileSync(path);
  assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], `${path} não é PNG`);
  return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
};

test('pwa: manifest válido para o subpath, ícones reais 192/512/maskable', () => {
  const manifest = JSON.parse(readFileSync(join(root, 'public/manifest.webmanifest'), 'utf8'));
  assert.equal(manifest.name, 'Fluxo · Finanças pessoais');
  assert.equal(manifest.short_name, 'Fluxo');
  assert.equal(manifest.lang, 'pt-BR');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.theme_color, '#203631');
  assert.equal(manifest.background_color, '#f4f6f3');
  // Relativo: resolve para /financeiro-pessoal/ no GitHub Pages.
  assert.equal(manifest.start_url, '.');
  assert.equal(manifest.scope, '.');
  const byPurpose = Object.fromEntries(manifest.icons.map((icon) => [`${icon.purpose}-${icon.sizes}`, icon]));
  assert.ok(byPurpose['any-192x192']);
  assert.ok(byPurpose['any-512x512']);
  assert.ok(byPurpose['maskable-512x512']);
  for (const icon of manifest.icons) {
    const path = join(root, 'public', icon.src);
    assert.ok(existsSync(path), `ícone ausente: ${icon.src}`);
    const [w, h] = icon.sizes.split('x').map(Number);
    assert.deepEqual(pngSize(path), { width: w, height: h });
  }
  assert.deepEqual(pngSize(join(root, 'public/icons/apple-touch-icon.png')), { width: 180, height: 180 });
});

test('pwa: service worker cacheia só o casco e nunca o Supabase', () => {
  const sw = readFileSync(join(root, 'public/sw.js'), 'utf8');
  // Exclusão explícita do Supabase e de outra origem, antes de qualquer cache.
  assert.match(sw, /supabase\.co/);
  assert.match(sw, /url\.origin !== self\.location\.origin/);
  assert.match(sw, /request\.method !== 'GET'/);
  // Navegação network-first: HTML novo sempre que houver internet.
  assert.match(sw, /request\.mode === 'navigate'/);
  // Atualização só com aceite da tela (mensagem), nunca automática.
  assert.match(sw, /SKIP_WAITING/);
  const installBlock = sw.slice(sw.indexOf("'install'"), sw.indexOf("'activate'"));
  assert.ok(!installBlock.includes('skipWaiting()'), 'install não pode pular a espera sozinho');
  // Casco precacheado com caminhos relativos ao subpath.
  for (const asset of ['./index.html', './manifest.webmanifest', './icons/icon-192.png', './icons/maskable-512.png']) {
    assert.ok(sw.includes(`'${asset}'`), `sw sem ${asset}`);
  }
  // Nenhuma URL absoluta de dados no cache.
  assert.ok(!/cache\.(?:add|put)\([^)]*https?:/.test(sw));
});

test('pwa: index.html liga manifest e ícones pelo BASE_URL do subpath', () => {
  const html = readFileSync(join(root, 'index.html'), 'utf8');
  assert.match(html, /rel="manifest" href="%BASE_URL%manifest\.webmanifest"/);
  assert.match(html, /rel="apple-touch-icon"[^>]*href="%BASE_URL%icons\/apple-touch-icon\.png"/);
  assert.match(html, /name="apple-mobile-web-app-capable" content="yes"/);
  assert.match(html, /name="apple-mobile-web-app-title" content="Fluxo"/);
  assert.match(html, /name="theme-color" content="#203631"/);
  assert.match(html, /lang="pt-BR"/);
});
