-- Last live position of a flight (J4): one row per tracked flight, replaced at every observation and
-- removed when the flight lands. Doubles as the SQLite cache of the active provider.
CREATE TABLE IF NOT EXISTS flight_live (
  flight_id TEXT PRIMARY KEY REFERENCES flights(id) ON DELETE CASCADE,
  observed_at INTEGER NOT NULL,
  lat REAL NOT NULL CHECK (lat BETWEEN -90 AND 90),
  lon REAL NOT NULL CHECK (lon BETWEEN -180 AND 180),
  altitude_ft INTEGER NOT NULL,
  ground_speed_kt INTEGER NOT NULL,
  heading_deg REAL NOT NULL
);
