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

  const register = (): void => {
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
  };

  // Called from a mount effect, which can run after `load` has already fired: a late `load` listener would never run.
  if (document.readyState === 'complete') register();
  else window.addEventListener('load', register, { once: true });
}
