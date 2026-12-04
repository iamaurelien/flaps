export type SkyCover = 'clear' | 'few' | 'scattered' | 'broken' | 'overcast';
export type Phenomenon = 'thunderstorm' | 'snow' | 'rain' | 'drizzle' | 'fog' | 'mist';
export type FlightCategory = 'VFR' | 'MVFR' | 'IFR' | 'LIFR';

/** Latest METAR of an airport, reduced to what the flight sheet shows (NOAA Aviation Weather, public domain). */
export interface WeatherObs {
  icao: string;
  /** ISO 8601 observation time. */
  observedAt: string;
  tempC: number | null;
  /** Wind direction in degrees; null when variable or calm. */
  windDirDeg: number | null;
  windKt: number | null;
  gustKt: number | null;
  sky: SkyCover | null;
  phenomenon: Phenomenon | null;
  category: FlightCategory | null;
}

/** Weather by IATA code; null when unknown or unavailable (the UI then shows nothing). */
export type WeatherByAirport = Record<string, WeatherObs | null>;
