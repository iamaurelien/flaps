import type { Flight, FlightList } from '../../shared/flights.ts';
import type { SheetSnap } from '../../shared/sheetSnap.ts';
import { BottomSheet } from '../components/BottomSheet.tsx';
import { FlightRow } from '../components/FlightRow.tsx';
import { useLocale } from '../locale.ts';

export interface TripsSheetProps {
  flights: FlightList | null;
  snap: SheetSnap;
  onSnapChange: (snap: SheetSnap) => void;
  onClose: () => void;
  onSelect: (flight: Flight) => void;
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

/** Accessible list of all flights; the map behind stays usable (non-modal sheet). */
export function TripsSheet({ flights, snap, onSnapChange, onClose, onSelect }: TripsSheetProps) {
  const { m } = useLocale();
  const upcoming = flights?.upcoming ?? [];
  const past = flights?.past ?? [];
  return (
    <BottomSheet
      titleId="trips-sheet-title"
      snap={snap}
      onSnapChange={onSnapChange}
      onClose={onClose}
      title={m.globe.tripsTitle}
      preview={<p class="flight-sheet-estimate">{m.globe.tripsSummary(upcoming.length, past.length)}</p>}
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
