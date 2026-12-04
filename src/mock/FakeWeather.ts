import type { WeatherService } from '../server/weather/types.ts';
import type { Phenomenon, SkyCover, WeatherObs } from '../shared/weather.ts';

const SKIES: SkyCover[] = ['clear', 'few', 'scattered', 'broken', 'overcast'];
const PHENOMENA: Array<Phenomenon | null> = [null, null, 'rain', null, 'mist'];

/** Deterministic weather for `FLAPS_PROVIDER=fake`: no network, same answer for the same airport and hour. */
export class FakeWeather implements WeatherService {
  readonly #now: () => number;

  constructor(now: () => number = Date.now) {
    this.#now = now;
  }

  async get(icaos: readonly string[]): Promise<Record<string, WeatherObs | null>> {
    const hour = Math.floor(this.#now() / 3_600_000) * 3_600_000;
    return Object.fromEntries(
      icaos.map((icao) => {
        const seed = [...icao].reduce((n, ch) => n + ch.charCodeAt(0), 0);
        const obs: WeatherObs = {
          icao,
          observedAt: new Date(hour + 50 * 60_000 - 3_600_000).toISOString(),
          tempC: 6 + (seed % 22),
          windDirDeg: (seed * 10) % 360,
          windKt: 4 + (seed % 14),
          gustKt: seed % 3 === 0 ? 22 : null,
          sky: SKIES[seed % SKIES.length] ?? null,
          phenomenon: PHENOMENA[seed % PHENOMENA.length] ?? null,
          category: 'VFR',
        };
        return [icao, obs];
      }),
    );
  }
}
