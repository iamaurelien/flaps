CREATE TABLE IF NOT EXISTS trips (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 80),
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS flights (
  id TEXT PRIMARY KEY,
  trip_id TEXT REFERENCES trips(id) ON DELETE SET NULL,
  flight_number TEXT NOT NULL CHECK (length(flight_number) BETWEEN 3 AND 7),
  airline_iata TEXT NOT NULL,
  airline_name TEXT,
  flight_date TEXT NOT NULL CHECK (flight_date GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  origin TEXT NOT NULL,
  destination TEXT NOT NULL,
  diverted_to TEXT,
  origin_tz TEXT NOT NULL,
  destination_tz TEXT NOT NULL,
  sched_dep INTEGER NOT NULL,
  sched_arr INTEGER NOT NULL,
  actual_dep INTEGER,
  actual_arr INTEGER,
  delay_min INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled','active','landed','cancelled','diverted')),
  source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','fake','adsbdb')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (sched_arr > sched_dep),
  CHECK (origin <> destination)
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_flights_identity ON flights(flight_number, flight_date, origin);
CREATE INDEX IF NOT EXISTS idx_flights_sched_dep ON flights(sched_dep);

CREATE TABLE IF NOT EXISTS lookup_cache (
  key TEXT PRIMARY KEY,
  status INTEGER NOT NULL,
  body TEXT,
  fetched_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS request_quota (
  source TEXT NOT NULL,
  day TEXT NOT NULL,
  count INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (source, day)
);
