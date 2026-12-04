import { describe, expect, it } from 'vitest';
import { buildAirportsFeatureCollection, buildArcsFeatureCollection } from './arcs.ts';
import type { AirportRef, Flight } from './flights.ts';

function ap(iata: string, lat: number, lon: number): AirportRef {
  return { iata, icao: iata, name: iata, city: iata, country: 'XX', lat, lon, tz: 'UTC' };
}

function makeFlight(overrides: Partial<Flight> & { id: string }): Flight {
  return {
    tripId: null,
    flightNumber: overrides.id,
    airline: { iata: 'AF', name: 'Air France' },
    flightDate: '2026-06-15',
    origin: ap('CDG', 49.01, 2.55),
    destination: ap('JFK', 40.64, -73.78),
    divertedTo: null,
    scheduledDeparture: '2026-06-15T10:00:00.000Z',
    scheduledArrival: '2026-06-15T18:00:00.000Z',
    actualDeparture: null,
    actualArrival: null,
    delayMinutes: 0,
    status: 'scheduled',
    source: 'fake',
    distanceKm: 5834,
    arrivalDayOffset: 0,
    live: null,
    ...overrides,
  };
}

describe('buildArcsFeatureCollection & buildAirportsFeatureCollection', () => {
  it('excludes cancelled flights, uses divertedTo, and tags kind accurately', () => {
    const bos = ap('BOS', 42.36, -71.01);
    const list = {
      upcoming: [
        makeFlight({ id: 'f-act', status: 'active' }),
        makeFlight({ id: 'f-sch', status: 'scheduled' }),
        makeFlight({ id: 'f-can', status: 'cancelled' }),
      ],
      past: [
        makeFlight({ id: 'f-div', status: 'diverted', divertedTo: bos }),
        makeFlight({ id: 'f-can-past', status: 'cancelled' }),
      ],
    };

    const arcs = buildArcsFeatureCollection(list);
    expect(arcs.features.map((f) => [f.id, f.properties.kind, f.properties.destination])).toEqual([
      ['f-div', 'past', 'BOS'],
      ['f-act', 'active', 'JFK'],
      ['f-sch', 'upcoming', 'JFK'],
    ]);

    const airports = buildAirportsFeatureCollection(list);
    expect(airports.features.map((f) => [f.id, f.properties.hasUpcoming]).sort()).toEqual([
      ['BOS', false],
      ['CDG', true],
      ['JFK', true],
    ]);
  });
});
