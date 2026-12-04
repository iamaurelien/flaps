export type FlightStatus = 'scheduled' | 'active' | 'landed' | 'cancelled' | 'diverted';

export type {
  AirlineRef,
  AirportRef,
  DayOffset,
  Flight,
  FlightInput,
  FlightList,
  LivePosition,
  RouteLookup,
  Trip,
} from './flights.ts';

export type ProviderName = 'fake' | 'adsblol';

export interface FlightPosition {
  lat: number;
  lon: number;
  altitudeFt: number;
  groundSpeedKt: number;
  headingDeg: number;
}

export interface FlightRecord {
  id: string;
  flightNumber: string;
  airline: string;
  origin: string;
  destination: string;
  divertedTo?: string;
  scheduledDeparture: string;
  scheduledArrival: string;
  actualDeparture?: string;
  actualArrival?: string;
  delayMinutes: number;
  status: FlightStatus;
  position?: FlightPosition;
}

export interface AuthStatus {
  initialized: boolean;
  authenticated: boolean;
}

export interface MeResponse {
  user: {
    id: string;
    displayName: string;
  };
  credentialId: string;
  provider: ProviderName;
}
