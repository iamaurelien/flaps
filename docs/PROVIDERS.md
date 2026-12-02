# Outbound network requests & providers

Flaps enforces a strict allowlist of outbound network requests.

## Milestone J0 (current)

- **Allowed outbound requests:** none.
- Active provider in development and tests: `FLAPS_PROVIDER=fake` (`src/mock/FakeProvider.ts`, deterministic, zero network calls).

## Planned (J1–J4)

- `adsb.lol` (ODbL) — primary ADS-B feed (`FLAPS_PROVIDER=adsblol`)
- `aviationweather.gov` (NOAA) — METAR/TAF via server proxy
- `adsbdb.com` — one-off flight/aircraft lookup
- `tiles.openfreemap.org` — OpenFreeMap / OpenMapTiles vector tiles (browser)
