import { Hono } from 'hono';
import { isIata } from '../../shared/validate.ts';
import type { WeatherByAirport } from '../../shared/weather.ts';
import type { AirportIndex } from '../airports.ts';
import { type AppEnv, rateLimit } from '../http/middleware.ts';
import type { WeatherService } from './types.ts';

const MAX_AIRPORTS = 4;

export interface WeatherRoutesDeps {
  airports: AirportIndex;
  weather: WeatherService;
  now: () => number;
  rateLimitMax?: number;
}

/** `GET /weather?airports=CDG,JFK` → `{ CDG: obs | null, JFK: obs | null }`. Always 200 for valid input. */
export function weatherRoutes(deps: WeatherRoutesDeps): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();
  routes.use(
    '/weather',
    rateLimit({ name: 'weather', windowMs: 5 * 60_000, max: deps.rateLimitMax ?? 60, now: deps.now }),
  );
  routes.get('/weather', async (c) => {
    const codes = (c.req.query('airports') ?? '').toUpperCase().split(',');
    if (codes.length > MAX_AIRPORTS || !codes.every(isIata))
      return c.json({ error: 'invalid_input', fields: { airports: 'invalid' } }, 400);
    const icaos = new Map(codes.map((iata) => [iata, deps.airports.get(iata)?.icao ?? '']));
    const found = await deps.weather.get([...icaos.values()].filter(Boolean));
    const body: WeatherByAirport = Object.fromEntries([...icaos].map(([iata, icao]) => [iata, found[icao] ?? null]));
    return c.json(body);
  });
  return routes;
}
