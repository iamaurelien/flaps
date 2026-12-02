# Outbound network requests & providers

Flaps enforces a strict allowlist of outbound network requests. Every runtime call goes through
`safeFetch()` (`src/server/net/allowlist.ts`), which refuses (and never calls `fetch` for) any host that is
not listed under **Server allowlist** below; redirects are rejected so an allowed host cannot bounce elsewhere.
`test/network.test.ts` parses this file and fails if the code and the documentation diverge, and the server
tests trap the global `fetch` so that any unexpected network call fails the suite.

## Server allowlist

- None yet (J2a). Adding a flight or listing flights never touches the network.

## Planned (J2b–J4, not yet allowed)

- `api.adsbdb.com` (J2b) — flight route suggestion for `GET /api/lookup/flight` when `FLAPS_PROVIDER` is
  not `fake`: server-side GET of https://api.adsbdb.com/v0/callsign/{IATA} with a 5 s timeout, an
  identifiable `User-Agent`, a SQLite cache (7 days for 200, 24 h for 404) and a persistent quota of 400
  requests per UTC day checked before every call. The result is only a suggestion: the user confirms origin
  and destination before saving the flight.
- adsb.lol (J4, ODbL) — primary ADS-B feed (`FLAPS_PROVIDER=adsblol`)
- aviationweather.gov (J4, NOAA) — METAR/TAF via the server proxy
- tiles.openfreemap.org (J3, browser) — OpenFreeMap vector tiles, credited in the app

## Manual data generation (never in CI, never at runtime)

`npm run airports:build` runs `scripts/build-airports.ts` by hand to refresh
`src/server/data/airports.json`. It downloads two sources into `.cache/airports/` (gitignored), or reads
them from a folder given with `--from <dir>`, and never calls anything else:

- ourairports.com — https://ourairports.com/data/airports.csv (public domain): IATA/ICAO codes, names,
  coordinates, scheduled service.
- download.geonames.org — https://download.geonames.org/export/dump/cities15000.zip (CC BY 4.0, GeoNames):
  IANA time zone of the nearest city in the same country.

Source URLs, SHA-256 of the downloaded files and licenses are recorded inside the generated JSON.
