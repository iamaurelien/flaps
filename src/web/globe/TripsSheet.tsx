import type { Flight, FlightList } from '../../shared/flights.ts';
import type { SheetSnap } from '../../shared/sheetSnap.ts';
import { BottomSheet } from '../components/BottomSheet.tsx';
import { FlightRow } from '../components/FlightRow.tsx';
import { useLocale } from '../locale.ts';

export interface TripsSheetProps {
  flights: FlightList | null;
  snap: SheetSnap;
  onSnapChange: (snap: SheetSnap) => void;
  onSelect: (flight: Flight) => void;
  activeYear?: number | null;
}

function Group({ heading, items, onSelect }: { heading: string; items: Flight[]; onSelect: (f: Flight) => void }) {
  if (items.length === 0) return null;
  return (
    <section class="stack--tight" aria-label={heading}>
      <h3 class="section-heading">{heading}</h3>
      <div class="sheet sheet--flush">
        <ul class="flight-list">
          {items.map((flight) => (
            <FlightRow key={flight.id} flight={flight} onSelect={onSelect} />
          ))}
        </ul>
      </div>
    </section>
  );
}

/**
 * Persistent bottom sheet anchored at the foot of the globe (Apple Maps / Flighty pattern).
 * Starts in a compact `peek` detent and expands to `half` or `open` on tap, drag, or keyboard.
 */
export function TripsSheet({ flights, snap, onSnapChange, onSelect, activeYear = null }: TripsSheetProps) {
  const { m } = useLocale();
  const upcoming = flights?.upcoming ?? [];
  const past = flights?.past ?? [];
  return (
    <BottomSheet
      titleId="trips-sheet-title"
      snap={snap}
      onSnapChange={onSnapChange}
      dismissible={false}
      compactPeek
      title={m.globe.tripsTitle}
      headerExtra={
        <div class="trips-sheet-meta">
          {activeYear !== null && (
            <span class="status-pill status-pill--neutral mono" translate={false}>
              {activeYear}
            </span>
          )}
          <span class="trips-sheet-count">{m.globe.tripsSummary(upcoming.length, past.length)}</span>
        </div>
      }
    >
      {upcoming.length + past.length === 0 ? (
        <p class="body-muted">{m.globe.tripsEmpty}</p>
      ) : (
        <div class="stack">
          <Group heading={m.globe.tripsUpcoming} items={upcoming} onSelect={onSelect} />
          <Group heading={m.globe.tripsPast} items={past} onSelect={onSelect} />
        </div>
      )}
    </BottomSheet>
  );
}
