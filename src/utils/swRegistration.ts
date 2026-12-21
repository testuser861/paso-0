let registeredOnce = false;

function isPreviewOrEmbeddedEnvironment(): boolean {
  if (typeof window === 'undefined') return true;
  const host = window.location.hostname || '';
  if (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host.startsWith('ais-dev-') ||
    host.startsWith('ais-pre-') ||
    host.endsWith('.run.app')
  ) {
    return true;
  }
  try {
    if (window.self !== window.top) {
      return true;
    }
  } catch {
    return true;
  }
  return false;
}

function cleanupStalePreviewServiceWorker(): void {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
  void navigator.serviceWorker
    .getRegistrations()
    .then((regs) => {
      for (const reg of regs) {
        void reg.unregister().catch(() => undefined);
      }
    })
    .catch(() => undefined);
  if ('caches' in window) {
    void caches
      .keys()
      .then((keys) => {
        for (const key of keys) {
          if (key.startsWith('caldas-shell-') || key.startsWith('caldas-assets-')) {
            void caches.delete(key).catch(() => undefined);
          }
        }
      })
      .catch(() => undefined);
  }
}

export function registerServiceWorker(): void {
  if (registeredOnce || typeof window === 'undefined' || !('serviceWorker' in navigator)) {
    return;
  }

  // Skip registration in unbundled Vite dev mode or AI Studio / iframe previews where
  // auth redirects and frequent rebuilds can cause stale cached shells (black screen).
  const hasViteDevClient =
    typeof document !== 'undefined' &&
    Boolean(document.querySelector('script[src*="/@vite/client"]'));
  if (hasViteDevClient || isPreviewOrEmbeddedEnvironment()) {
    cleanupStalePreviewServiceWorker();
    return;
  }

  registeredOnce = true;

  const doRegister = () => {
    // register() with updateViaCache: 'none' already checks /sw.js once per navigation;
    // do not call reg.update() immediately afterward to avoid a duplicate network hit.
    void navigator.serviceWorker
      .register('/sw.js', {
        scope: '/',
        updateViaCache: 'none',
      })
      .catch(() => {
        // Ignore registration errors in restricted sandboxes/iframes
      });
  };

  if (document.readyState === 'complete') {
    doRegister();
  } else {
    window.addEventListener('load', doRegister, { once: true });
  }
}
