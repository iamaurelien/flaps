# Third-Party Notices — Flaps

## Self-Hosted Fonts (SIL OFL 1.1)

Full license text: [OFL-1.1.txt](./OFL-1.1.txt).

- **B612 Mono** (`@fontsource/b612-mono`)
  - Copyright 2012 The B612 Project Authors (PolarSys / Airbus, https://github.com/polarsys/b612)
  - License: SIL Open Font License 1.1 (`OFL-1.1`)
- **IBM Plex Sans Variable** (`@fontsource-variable/ibm-plex-sans`)
  - Copyright 2019 IBM Corp. All rights reserved. (https://github.com/IBM/plex)
  - License: SIL Open Font License 1.1 (`OFL-1.1`)

## Bundled Data (`src/server/data/airports.json`)

- **OurAirports** — https://ourairports.com/data/airports.csv — Public Domain. Fields kept: IATA/ICAO codes, name, municipality, ISO country, coordinates (rounded to 4 decimals).
- **GeoNames `cities15000`** — https://download.geonames.org/export/dump/cities15000.zip —
  Creative Commons Attribution 4.0 International ([CC BY 4.0](./CC-BY-4.0.md)). © GeoNames contributors
  (https://www.geonames.org). Only the IANA time zone of the nearest city in the same country is kept, as
  the `tz` field of each airport row (a derived value; no city name or population is redistributed).

Both sources are processed by `scripts/build-airports.ts`; their URLs, SHA-256 and licenses are recorded
in the generated file. Refreshing the data means re-running the script.

## External Data Sources (Credited in App)

- **adsb.lol** — Open Database License (`ODbL-1.0`)
- **OpenFreeMap / OpenStreetMap** — OpenStreetMap contributors (`ODbL-1.0`)
- **NOAA Aviation Weather Center** — Public Domain (US Government)
- **OurAirports** — Public Domain
- **GeoNames** — CC BY 4.0 (time zones of `airports.json`)
