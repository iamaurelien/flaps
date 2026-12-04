# Outbound network requests & providers

Flaps enforces a strict allowlist of outbound network requests. Every runtime call goes through
`safeFetch()` (`src/server/net/allowlist.ts`), which refuses (and never calls `fetch` for) any host that is
not listed under **Server allowlist** below; redirects are rejected so an allowed host cannot bounce elsewhere.
`test/network.test.ts` parses this file and fails if the code and the documentation diverge, and the server
tests trap the global `fetch` so that any unexpected network call fails the suite.

## Server allowlist

- `api.adsbdb.com` — flight route suggestion for `GET /api/lookup/flight`, and ICAO callsign of a flight number
  for the tracker (J4, same cached lookup), when `FLAPS_PROVIDER` is not `fake`: server-side GET of `https://api.adsbdb.com/v0/callsign/{flightNumber}` with a 5 s timeout, a generic
  `User-Agent` (`Flaps/<version> (self-hosted)`), a SQLite cache (7 days for 200, 24 h for 404; key `adsbdb:v2:` since J4, the cached route carries the callsign) and a
  persistent quota of 400 requests per UTC day checked before every call. The result is only a
  suggestion: the user confirms origin and destination before saving the flight.
- `web.push.apple.com` — Web Push delivery (Safari / iOS Home Screen PWA) via server-side POST to
  `https://web.push.apple.com/{endpoint}` with VAPID (ES256) and RFC 8291 `aes128gcm` encrypted Declarative
  Web Push payloads for tracked flight takeoff/landing transitions only (no PNR or personal data).
- `fcm.googleapis.com` — Web Push delivery (Chromium / Android / desktop Chrome) via server-side POST to
  `https://fcm.googleapis.com/{endpoint}` using the same VAPID and `aes128gcm` encrypted payload format.
- `updates.push.services.mozilla.com` — Web Push delivery (Firefox) via server-side POST to
  `https://updates.push.services.mozilla.com/{endpoint}` using the same VAPID and `aes128gcm` encrypted
  payload format.

- `api.adsb.lol` — live position of a tracked flight when `FLAPS_PROVIDER=adsblol` (ADS-B community feed,
  ODbL, no key): server-side GET of `https://api.adsb.lol/v2/callsign/{callsign}` with the ICAO callsign
  (e.g. `AFR1234`, validated against `^[A-Z0-9]{3,8}$`), a 5 s timeout, a response capped at 256 KiB, the same
  generic `User-Agent`, and a persistent quota of 400 requests per UTC day (counter `adsblol`, checked before
  every call). Only the tracker calls it, and only for a flight inside its tracking window: from 60 min before
  the scheduled departure to 120 min after the (delayed) scheduled arrival, never after a landing. Interval per
  flight: 240 s in the air, 300 s on the ground (floor 120 s), doubled after each failure up to 30 min. When the
  quota is spent the tracker waits for the next UTC day and the app keeps showing the schedule-based estimate.
  Per-flight timers and failure counters live in memory only: after a restart the tracker sends nothing for
  120 s, so two requests for the same flight are never closer than 120 s, but the backoff restarts from zero.
  The last position is kept in SQLite (`flight_live`). Attribution: adsb.lol, ODbL (credit in Settings).

- `aviationweather.gov` — NOAA Aviation Weather Center METARs (US government data, public domain, no key),
  proxied by the server because the API sends no CORS headers: GET of
  `https://aviationweather.gov/api/data/metar?ids={icaos}&format=json&hours=3` with up to 4 ICAO codes per
  request, a 5 s timeout, a response capped at 256 KiB and the same generic `User-Agent`. Called only when a
  flight sheet asks for the weather of its airports (`GET /api/weather?airports=CDG,JFK`, session required,
  60 requests per 5 minutes), never when `FLAPS_PROVIDER=fake` (deterministic fake weather instead). Cache in
  SQLite: 10 min per airport (an airport without report is cached 10 min too, a failure 1 min). Own persistent
  quota: counter `noaa`, 400 requests per UTC day. When the service is unavailable or the quota is spent the
  sheet simply shows no weather. Only the METAR is fetched; TAF is not used yet. Credit: NOAA (Settings).

## Browser allowlist

- `tiles.openfreemap.org` — OpenFreeMap vector tiles (OpenMapTiles schema, ODbL / CC-BY), fetched directly
  by the browser from `/planet` (TileJSON) and `/planet/*` (vector tiles). No API key, no cookies
  (`credentials: 'omit'`), no `Referer` header (`referrerPolicy: 'no-referrer'`), and no flight data are
  sent. OpenFreeMap sees the client IP address, User-Agent, and requested `z/x/y` tile coordinates
  (geographic precision bounded by `maxZoom: 6`, roughly 600 km). Glyphs and sprites are not used and remain
  blocked by CSP. The browser HTTP cache retains tiles according to their `Cache-Control` (`max-age`)
  headers; the Service Worker bypasses cross-origin tile requests and never stores them in Cache Storage.
  Chromium may send NEL (Network Error Logging / `Report-To`) failure reports to the CDN (Cloudflare)
  outside CSP control; Safari does not implement NEL.

## Manual data generation (never in CI, never at runtime)

`npm run airports:build` runs `scripts/build-airports.ts` by hand to refresh
`src/server/data/airports.json`. It downloads two sources into `.cache/airports/` (gitignored), or reads
them from a folder given with `--from <dir>`, and never calls anything else:

- ourairports.com — https://ourairports.com/data/airports.csv (public domain): IATA/ICAO codes, names,
  coordinates, scheduled service.
- download.geonames.org — https://download.geonames.org/export/dump/cities15000.zip (CC BY 4.0, GeoNames):
  IANA time zone of the nearest city in the same country.

Source URLs, SHA-256 of the downloaded files and licenses are recorded inside the generated JSON.

## Natural Earth (continents de la carte du passeport)

`node scripts/build-land.ts` (manuel, jamais en CI ni à l'exécution) télécharge une seule fois
`https://raw.githubusercontent.com/nvkelso/natural-earth-vector/master/geojson/ne_110m_land.geojson`
(Natural Earth, domaine public) pour régénérer `src/shared/landPath.ts`. Détails dans [LAND.md](LAND.md).
