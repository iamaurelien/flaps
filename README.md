# Flaps

Flaps is a self-hosted, mobile-first progressive web app to track your flights: upcoming and past flights, a 3D globe of your routes, a flight passport (distance, hours, countries, airlines), airport weather, simple push alerts (takeoff, landing) and iCal export. Split-flap look, passkey login, one Docker container, SQLite, no paid API.

**Status:** milestones J0 to J10 are implemented (foundation, PWA shell, flights, 3D globe, adsb.lol live tracker + NOAA weather, Web Push VAPID, BCBP boarding-pass import, flight passport + iCal export, self-hosting scripts, FR/ES i18n and accessibility finish, then J10: document-style passport and spherical globe reading with 3D arcs and overview framing that fits the planet to the screen); see [CHANGELOG.md](CHANGELOG.md) and [docs/JALONS.md](docs/JALONS.md). Remaining hardware/owner checks before tagging `v0.1.0` and going live (JD): real iPhone checks (standalone PWA, push delivery, camera scan, native share — see [docs/CHECKLIST-IPHONE.md](docs/CHECKLIST-IPHONE.md)), real GPU 33 ms globe run, first live `adsb.lol`/NOAA check, and fresh-VPS install/rollback timing.

**What works today:**

- Single-owner passkey login, installable PWA (manifest, service worker).
- Flights list (upcoming and past) and flight add screen, with a route suggestion from adsbdb when the provider is not `fake`.
- Boarding-pass import: paste the barcode text (IATA BCBP), or scan it with the camera when the browser supports `BarcodeDetector`, to pre-fill the add screen. Decoding happens in the browser; the name and booking reference are never sent or stored.
- 3D globe with geodesic arcs for your flights, an active-flight plane marker, and a bottom sheet with the flight details and a trips list. With `FLAPS_PROVIDER=adsblol`, a flight in the air shows its real ADS-B position (badge “En direct” and update time, altitude, ground speed, estimated delay) and the sheet shows the latest METAR of both airports. With `FLAPS_PROVIDER=fake` the tracker simulates the position without any network and the sheet says so (“Position simulée”). Without a fresh position (older than 10 minutes), the position is estimated from the schedule.
- Web Push VAPID notifications triggered by the flight tracker on takeoff and landing transitions (Declarative Web Push `web_push: 8030` with Service Worker fallback, deduplication, and opt-in controls in Settings; optional, requires `FLAPS_VAPID_*`).
- Flight passport (J7, redesigned as a travel document in J10): a travel document you open (3D cover, then an identity page with security-style guilloche, flags of visited countries, a world map with continents and route arcs, and a decorative, non-scannable MRZ band). Totals cover flown flights of the selected year; the page is shareable as a PNG poster and exports all flights as iCal (`.ics`).
- Self-hosting scripts (J8): `deploy/deploy.sh` (build, healthcheck, rollback) and `deploy/backup.sh` (WAL-safe SQLite snapshot and restore), documented in [docs/INSTALL.md](docs/INSTALL.md).
- French & Spanish UI (J9): automatic detection from browser language with manual override in Settings, localized dates/numbers/durations, and accessibility audit (WCAG AA contrast, keyboard focus trap in bottom sheets, 44 px targets, ≥ 16 px inputs).

**License:** source-available under the [PolyForm Noncommercial License 1.0.0](LICENSE). Personal, non-commercial use is allowed. It is not an OSI open-source license.

**Data:** free sources only, no API key: ADS-B community feeds (adsb.lol, airplanes.live, OpenSky), NOAA aviation weather, adsbdb, OurAirports, OpenFreeMap / OpenStreetMap. Credits are shown in the app.

## Data sent to third parties

- **OpenFreeMap (`tiles.openfreemap.org`, from the browser, Globe tab only):** vector tiles for the 3D globe (`/planet` and `/planet/*`). Sent without cookies, `Referer` or flight data; the CDN sees your IP, User-Agent and requested `z/x/y` tiles (zoom capped at 6). Chromium may emit NEL reports to Cloudflare; Safari does not. See [docs/PROVIDERS.md](docs/PROVIDERS.md).
- **adsbdb (`api.adsbdb.com`, from the server, optional):** route suggestion on flight add and callsign of the flight, when `FLAPS_PROVIDER` is not `fake`, cached in SQLite and quota-capped at 400 requests/day.
- **adsb.lol (`api.adsb.lol`, from the server, `FLAPS_PROVIDER=adsblol` only):** the ICAO callsign of a tracked flight, only between 1 h before departure and 2 h after arrival, at most every 4 minutes per flight, 400 requests/day. adsb.lol sees the server IP address.
- **NOAA (`aviationweather.gov`, from the server, `FLAPS_PROVIDER=adsblol` only):** the airport codes of a flight whose sheet you open, to read the METAR; cached 10 minutes, 400 requests/day.
- **Browser Web Push services (`web.push.apple.com`, `fcm.googleapis.com`, `updates.push.services.mozilla.com`, from the server, opt-in):** encrypted (`aes128gcm`) takeoff/landing notifications when VAPID keys are configured and the user enables notifications in Settings. Payloads contain only flight number, airports, status and delay — never PNR or personal data.

## Local development

Requirements: Node.js 24+ and npm.

```bash
cp .env.example .env
npm ci
npm run dev:mock
```

Open `http://localhost:5173`. To register the single owner passkey, generate a one-time setup token (valid 15 minutes) in another terminal:

```bash
npm run approve-setup
```

Useful commands:

- `npm run lint` — Biome lint/format check + TypeScript strict typecheck
- `npm test` — Vitest unit and server tests (runs on `FakeProvider`, no network)
- `npm run test:coverage` — same suite with the `src/shared` line-coverage threshold (≥ 90 %)
- `npm run check:privacy` — fails on personal data in tracked files (public IPs, private hosts, e-mails, paths, keys)
- `npm run check:licenses` — verifies the full dependency tree against allowed licenses
- `npm run build` — builds server (`dist/server`) and web app (`dist/web`)
- `npm run generate-vapid` — generates a VAPID keypair (`FLAPS_VAPID_PUBLIC_KEY` / `FLAPS_VAPID_PRIVATE_KEY`) for Web Push notifications
- `npm run airports:build` — regenerates `src/server/data/airports.json` from OurAirports and GeoNames (manual, see [docs/PROVIDERS.md](docs/PROVIDERS.md))

## Self-hosting

Docker Compose, a domain behind an HTTPS reverse proxy (required for passkeys), backup, update and rollback: everything is in [docs/INSTALL.md](docs/INSTALL.md).

### Run without Docker

On a host with Node.js 24+, the built server serves the web app and API from one process:

```bash
cp .env.example .env
npm ci
npm run build
npm start          # node --env-file-if-exists=.env dist/server/main.js
curl http://127.0.0.1:8791/healthz
```

In `.env`, set `ORIGIN` to the address opened in the browser (`http://localhost:8791` for a local
test; `https://...` behind a reverse proxy) before enrolling the passkey with `npm run approve-setup`.
Data is stored in `./data` (`DATA_DIR`). Details in [docs/INSTALL.md](docs/INSTALL.md#10-run-without-docker).

## Contributing and security

- Planning lives in [docs/JALONS.md](docs/JALONS.md); project rules for contributors and agents in [AGENTS.md](AGENTS.md). Every change goes through a branch and a pull request, and CI must be green (lint, typecheck, tests, privacy and license checks, secret scan, build).
- Please report vulnerabilities privately through GitHub Security Advisories instead of opening a public issue: see [SECURITY.md](SECURITY.md). Never commit `.env` or real travel data.
