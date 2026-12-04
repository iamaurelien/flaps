import type { WeatherObs } from '../../shared/weather.ts';

export interface WeatherService {
  /** Latest observation per ICAO code. Never throws: unavailable data is `null`. */
  get(icaos: readonly string[]): Promise<Record<string, WeatherObs | null>>;
}
