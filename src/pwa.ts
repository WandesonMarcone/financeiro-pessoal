// PWA do Fluxo: registro do service worker, aviso de nova versão e
// convite de instalação. As decisões puras (registrar ou não, iPhone,
// dispensar convite) ficam separadas e testadas em
// tests/categorias-pwa.test.mjs; o resto é cola com o navegador.
//
// Limite honesto: offline abre só o casco do app. Os dados vivem no
// Supabase e precisam de internet — nada é fingido como salvo.

/** Só registra em produção HTTPS (dev/preview local ficam intactos). */
export function shouldRegisterServiceWorker(input: {
  prod: boolean;
  protocol: string;
  hasServiceWorker: boolean;
}): boolean {
  return input.prod && input.protocol === 'https:' && input.hasServiceWorker;
}

/** iPhone/iPad (inclui iPad que se apresenta como Mac com toque). */
export function isIosDevice(input: {
  userAgent: string;
  platform?: string;
  maxTouchPoints?: number;
}): boolean {
  if (/iphone|ipad|ipod/i.test(input.userAgent)) return true;
  return input.platform === 'MacIntel' && (input.maxTouchPoints ?? 0) > 1;
}

/** Já está rodando como app instalado? */
export function isStandaloneDisplay(input: {
  displayModeStandalone: boolean;
  navigatorStandalone?: boolean;
}): boolean {
  return input.displayModeStandalone || input.navigatorStandalone === true;
}

export const INSTALL_DISMISS_KEY = 'fluxo-install-dismissed-at';
export const INSTALL_DISMISS_DAYS = 30;

/** Convite dispensado não insiste: só volta depois de 30 dias. */
export function installInviteDismissed(
  dismissedAt: string | null,
  now: number,
): boolean {
  if (!dismissedAt) return false;
  const when = Number(dismissedAt);
  if (!Number.isFinite(when) || when <= 0) return false;
  return now - when < INSTALL_DISMISS_DAYS * 24 * 60 * 60 * 1000;
}

export type BeforeInstallPromptEvent = Event & {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
};

/**
 * Registra o service worker no subpath do GitHub Pages
 * (import.meta.env.BASE_URL = '/financeiro-pessoal/' no build
 * publicado) e avisa quando uma versão nova estiver esperando.
 * `onUpdateReady(applyUpdate)` recebe a função que troca a versão e
 * recarrega — só quando o usuário tocar em "Atualizar".
 */
export function registerServiceWorker(
  onUpdateReady: (applyUpdate: () => void) => void,
): void {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return;
  if (!shouldRegisterServiceWorker({
    prod: import.meta.env.PROD,
    protocol: window.location.protocol,
    hasServiceWorker: 'serviceWorker' in navigator,
  })) return;

  let reloading = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloading) return;
    reloading = true;
    window.location.reload();
  });

  const base = import.meta.env.BASE_URL || '/';
  void navigator.serviceWorker
    .register(`${base}sw.js`, { scope: base })
    .then((registration) => {
      const announce = (worker: ServiceWorker | null) => {
        if (!worker) return;
        onUpdateReady(() => worker.postMessage({ type: 'SKIP_WAITING' }));
      };
      // Já havia versão esperando de uma visita anterior.
      if (registration.waiting && navigator.serviceWorker.controller) {
        announce(registration.waiting);
      }
      registration.addEventListener('updatefound', () => {
        const installing = registration.installing;
        if (!installing) return;
        installing.addEventListener('statechange', () => {
          // installed + já existe controlador = atualização esperando,
          // não a primeira instalação.
          if (installing.state === 'installed' && navigator.serviceWorker.controller) {
            announce(registration.waiting ?? installing);
          }
        });
      });
      // Procura versão nova ao abrir e ao voltar para a aba.
      void registration.update().catch(() => undefined);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') {
          void registration.update().catch(() => undefined);
        }
      });
    })
    .catch(() => undefined);
}
