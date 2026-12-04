import type { DatabaseSync } from 'node:sqlite';
import { FakeProvider } from '../../mock/FakeProvider.ts';
import type { ProviderName } from '../../shared/types.ts';
import { AdsbLolProvider } from './adsblol.ts';
import type { FlightProvider } from './types.ts';

/** The one place an adapter is built: exactly one provider is active, chosen by `FLAPS_PROVIDER`, no fallback. */
export function createProvider(name: ProviderName, db: DatabaseSync, now: () => number = Date.now): FlightProvider {
  return name === 'adsblol' ? new AdsbLolProvider(db, { now }) : new FakeProvider();
}
