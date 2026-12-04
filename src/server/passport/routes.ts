import { Hono } from 'hono';
import { buildIcsCalendar } from '../../shared/ical.ts';
import type { FlightRepo } from '../flights/repo.ts';
import type { AppEnv } from '../http/middleware.ts';

export interface PassportRoutesDeps {
  repo: FlightRepo;
  now: () => number;
}

/**
 * Export iCal du carnet de vol : `GET /api/passport.ics` (session requise, comme tout `/api/*`).
 * Un VEVENT par vol en UTC ; aucune donnée personnelle au-delà du vol.
 */
export function passportRoutes(deps: PassportRoutesDeps): Hono<AppEnv> {
  const routes = new Hono<AppEnv>();
  routes.get('/passport.ics', (c) => {
    const ics = buildIcsCalendar(deps.repo.list(), deps.now());
    return c.body(ics, 200, {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': 'attachment; filename="flaps-vols.ics"',
    });
  });
  return routes;
}
