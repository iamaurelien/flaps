import { fr } from '../../shared/i18n/fr.ts';
import type { MeResponse } from '../../shared/types.ts';
import { SplitFlap } from '../components/SplitFlap.tsx';

export function FlightsScreen({ me }: { me: MeResponse }) {
  return (
    <div class="stack">
      <header class="screen-header">
        <h1 class="screen-title">{fr.flights.title}</h1>
        <span class="status-pill">
          <span class="status-dot" aria-hidden="true" />
          {fr.flights.statusLabel}
        </span>
      </header>

      <div class="board-strip">
        <SplitFlap value={fr.flights.flapTitle} length={4} size="md" label={fr.flights.title} />
        <SplitFlap value="00" length={2} size="md" align="right" label={fr.flights.flapCountLabel} />
      </div>

      <section class="sheet" aria-label={fr.flights.emptyTitle}>
        <h2 class="sheet-title">{fr.flights.emptyTitle}</h2>
        <p class="body-muted">{fr.flights.emptyBody}</p>
      </section>

      <section class="sheet sheet--flush" aria-label={fr.flights.providerLabel}>
        <ul class="kv-list">
          <li class="kv-row">
            <span class="kv-label">{fr.flights.providerLabel}</span>
            <span class="kv-value mono" translate={false}>
              {me.provider}
            </span>
          </li>
        </ul>
      </section>
    </div>
  );
}
