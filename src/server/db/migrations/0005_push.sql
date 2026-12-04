CREATE TABLE IF NOT EXISTS push_subscriptions (
  id TEXT PRIMARY KEY,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  revoked_at INTEGER
);
CREATE INDEX IF NOT EXISTS idx_push_subscriptions_active ON push_subscriptions(revoked_at) WHERE revoked_at IS NULL;

CREATE TABLE IF NOT EXISTS push_deliveries (
  idempotency_key TEXT PRIMARY KEY,
  flight_id TEXT NOT NULL,
  transition TEXT NOT NULL CHECK (transition IN ('takeoff', 'landing')),
  flight_date TEXT NOT NULL CHECK (flight_date GLOB '[0-9][0-9][0-9][0-9]-[0-1][0-9]-[0-3][0-9]'),
  sent_at INTEGER NOT NULL,
  delivered_count INTEGER NOT NULL DEFAULT 0,
  UNIQUE (flight_id, transition, flight_date)
);
CREATE INDEX IF NOT EXISTS idx_push_deliveries_flight ON push_deliveries(flight_id);
