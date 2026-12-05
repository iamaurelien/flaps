-- Optional aviation metadata on flights (gates, terminals, aircraft type and registration).
-- Nullable with defaults so existing flights upgrade without data loss.

ALTER TABLE flights ADD COLUMN departure_terminal TEXT CHECK (departure_terminal IS NULL OR length(departure_terminal) <= 16);
ALTER TABLE flights ADD COLUMN departure_gate TEXT CHECK (departure_gate IS NULL OR length(departure_gate) <= 16);
ALTER TABLE flights ADD COLUMN arrival_terminal TEXT CHECK (arrival_terminal IS NULL OR length(arrival_terminal) <= 16);
ALTER TABLE flights ADD COLUMN arrival_gate TEXT CHECK (arrival_gate IS NULL OR length(arrival_gate) <= 16);
ALTER TABLE flights ADD COLUMN aircraft_type TEXT CHECK (aircraft_type IS NULL OR length(aircraft_type) <= 40);
ALTER TABLE flights ADD COLUMN registration TEXT CHECK (registration IS NULL OR length(registration) <= 16);
