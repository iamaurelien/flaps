export interface SwUpdateHandle {
  applyUpdate: () => void;
}

export function registerServiceWorker(onUpdateAvailable: (handle: SwUpdateHandle) => void): void {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;

  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (reloaded) return;
    reloaded = true;
    window.location.reload();
  });

  const notify = (waiting: ServiceWorker): void => {
    onUpdateAvailable({
      applyUpdate: () => {
        waiting.postMessage({ type: 'SKIP_WAITING' });
      },
    });
  };

  window.addEventListener('load', () => {
    navigator.serviceWorker
      .register('/sw.js', { scope: '/' })
      .then((reg) => {
        if (reg.waiting && navigator.serviceWorker.controller) {
          notify(reg.waiting);
        }
        reg.addEventListener('updatefound', () => {
          const installing = reg.installing;
          if (!installing) return;
          installing.addEventListener('statechange', () => {
            if (installing.state === 'installed' && navigator.serviceWorker.controller) {
              notify(installing);
            }
          });
        });
      })
      .catch(() => {
        // Ignore registration errors in unsupported contexts.
      });
  });
}
