import { afterEach, describe, expect, it, vi } from 'vitest';
import { registerServiceWorker } from './register.ts';

function stubBrowser(readyState: string) {
  const listeners = new Map<string, () => void>();
  const register = vi.fn(() => Promise.resolve({ addEventListener: vi.fn(), waiting: null }));
  vi.stubGlobal('window', {
    addEventListener: (type: string, fn: () => void) => listeners.set(type, fn),
    location: { reload: vi.fn() },
  });
  vi.stubGlobal('document', { readyState });
  vi.stubGlobal('navigator', { serviceWorker: { register, addEventListener: vi.fn(), controller: null } });
  return { listeners, register };
}

describe('registerServiceWorker', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('registers immediately when `load` already fired (non-regression: lost registration in CI e2e)', () => {
    const { register, listeners } = stubBrowser('complete');
    registerServiceWorker(() => undefined);
    expect(register).toHaveBeenCalledWith('/sw.js', { scope: '/' });
    expect(listeners.has('load')).toBe(false);
  });

  it('waits for `load` while the document is still loading', () => {
    const { register, listeners } = stubBrowser('interactive');
    registerServiceWorker(() => undefined);
    expect(register).not.toHaveBeenCalled();
    listeners.get('load')?.();
    expect(register).toHaveBeenCalledTimes(1);
  });
});
