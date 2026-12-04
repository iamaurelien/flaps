import type { DatabaseSync } from 'node:sqlite';
import { FakeProvider } from '../mock/FakeProvider.ts';
import { FakeWeather } from '../mock/FakeWeather.ts';
import type { ProviderName } from '../shared/types.ts';
import type { AirportIndex } from './airports.ts';
import type { FlightRepo } from './flights/repo.ts';
import type { Logger } from './logger.ts';
import { AdsbdbLookup } from './lookup/adsbdb.ts';
import { FakeLookup } from './lookup/fake.ts';
import type { FlightLookup } from './lookup/types.ts';
import { AdsbLolProvider } from './providers/adsblol.ts';
import type { FlightProvider } from './providers/types.ts';
import type { FlightTransitionNotifier } from './push/service.ts';
import { Tracker } from './tracking/tracker.ts';
import { NoaaWeather } from './weather/noaa.ts';
import type { WeatherService } from './weather/types.ts';

export interface Runtime {
  provider: FlightProvider;
  lookup: FlightLookup;
  weather: WeatherService;
  tracker: Tracker;
}

export interface RuntimeOptions {
  provider: ProviderName;
  db: DatabaseSync;
  airports: AirportIndex;
  repo: FlightRepo;
  logger: Logger;
  now?: () => number;
  notifier?: FlightTransitionNotifier;
}

/**
 * The only place that picks and builds a provider: `FLAPS_PROVIDER` selects exactly one, and the lookup,
 * the callsign resolution, the weather source and the tracker all follow it (`fake` never touches the network). There is no fallback from one provider to another.
 */
export function createRuntime(o: RuntimeOptions): Runtime {
  const now = o.now ?? Date.now;
  const base = { repo: o.repo, logger: o.logger, now, ...(o.notifier ? { notifier: o.notifier } : {}) };
  if (o.provider === 'adsblol') {
    const provider = new AdsbLolProvider(o.db, { now });
    const lookup = new AdsbdbLookup(o.db, o.airports, { now });
    const callsignFor = async (flightNumber: string) => {
      const found = await lookup.lookup(flightNumber);
      return found.ok ? (found.route.callsign ?? null) : null;
    };
    return {
      provider,
      lookup,
      weather: new NoaaWeather(o.db, { now }),
      tracker: new Tracker({ ...base, provider, callsignFor }),
    };
  }
  const provider = new FakeProvider();
  const lookup = new FakeLookup(provider, o.airports, now);
  return {
    provider,
    lookup,
    weather: new FakeWeather(now),
    tracker: new Tracker({ ...base, provider, callsignFor: async (fn) => fn }),
  };
}
