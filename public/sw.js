/* Service worker do Fluxo (PWA no GitHub Pages, subpath /financeiro-pessoal/).
 *
 * O que ele faz: guarda só o CASCO do app (HTML/JS/CSS/ícones/manifest)
 * para o app abrir rápido e abrir offline mostrando o aviso honesto de
 * que os dados precisam de internet.
 *
 * O que ele NUNCA faz:
 * - nunca cacheia resposta do Supabase (dados financeiros, login,
 *   chave) nem qualquer requisição de outra origem;
 * - nunca cacheia POST/PUT/DELETE;
 * - nunca prende o usuário em versão velha: a navegação é
 *   network-first (HTML novo sempre que há internet), os arquivos com
 *   hash no nome são imutáveis, e uma versão nova do service worker só
 *   assume quando a tela avisa "nova versão disponível" e o usuário
 *   toca em atualizar (mensagem SKIP_WAITING) — ou na próxima abertura
 *   depois que todas as abas fecham.
 */
const CACHE = 'fluxo-shell-v1';
const SHELL = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/maskable-512.png',
  './icons/apple-touch-icon.png',
];

self.addEventListener('install', (event) => {
  // Sem skipWaiting aqui de propósito: a primeira instalação ativa
  // sozinha; uma ATUALIZAÇÃO espera a tela avisar e o usuário aceitar.
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL)).catch(() => undefined),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key !== CACHE).map((key) => caches.delete(key)),
      ))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

function isSupabase(url) {
  return url.hostname.endsWith('.supabase.co') || url.hostname.endsWith('.supabase.in');
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  // Dados financeiros e qualquer outra origem: direto na rede, sem cache.
  if (isSupabase(url) || url.origin !== self.location.origin) return;

  // Navegação: rede primeiro (versão nova sempre que houver internet);
  // offline cai para o casco guardado, que mostra o aviso de sem dados.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          const copy = response.clone();
          caches.open(CACHE).then((cache) => cache.put('./index.html', copy));
          return response;
        })
        .catch(() => caches.match('./index.html', { ignoreSearch: true })),
    );
    return;
  }

  // Arquivos do próprio app (JS/CSS com hash, ícones, manifest):
  // cache primeiro e atualização em segundo plano. Nome com hash muda
  // a cada build, então cache velho nunca é servido para código novo.
  const cacheable = ['script', 'style', 'image', 'font', 'manifest', 'worker']
    .includes(request.destination)
    || /\.(?:js|css|png|jpg|jpeg|svg|webp|ico|webmanifest|woff2?)$/.test(url.pathname);
  if (!cacheable) return;
  event.respondWith(
    caches.match(request, { ignoreSearch: false }).then((cached) => {
      const network = fetch(request)
        .then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE).then((cache) => cache.put(request, copy));
          }
          return response;
        })
        .catch(() => cached);
      return cached || network;
    }),
  );
});
