-- Which provider reported the position (J4b): the sheet words its note after it ("simulated" for fake).
ALTER TABLE flight_live ADD COLUMN source TEXT NOT NULL DEFAULT 'adsblol' CHECK (source IN ('fake', 'adsblol'));
