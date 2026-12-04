import { describe, expect, it } from 'vitest';
import { ApiError } from './api.ts';
import { loadPushState } from './push.ts';

describe('loadPushState', () => {
  it('distinguishes server errors (401/500) from unconfigured VAPID state', async () => {
    const authErr = await loadPushState(async () => {
      throw new ApiError(401, 'unauthorized');
    });
    expect(authErr.error).toBe(true);
    expect(authErr.configured).toBe(false);

    const serverErr = await loadPushState(async () => {
      throw new ApiError(500, 'internal_error');
    });
    expect(serverErr.error).toBe(true);

    const unconfigured = await loadPushState(async () => ({
      configured: false,
      publicKey: null,
      activeSubscriptions: 0,
    }));
    expect(unconfigured.error).toBe(false);
    expect(unconfigured.configured).toBe(false);
  });
});
