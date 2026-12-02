import { SplitFlap } from '../components/SplitFlap.tsx';

export interface PlaceholderScreenProps {
  title: string;
  flapCode: string;
  milestone: string;
  body: string;
}

export function PlaceholderScreen({ title, flapCode, milestone, body }: PlaceholderScreenProps) {
  return (
    <div class="stack">
      <header class="screen-header">
        <h1 class="screen-title">{title}</h1>
        <span class="status-pill">{milestone}</span>
      </header>

      <div class="board-strip">
        <SplitFlap value={flapCode} length={flapCode.length} size="md" label={title} />
      </div>

      <section class="sheet" aria-label={title}>
        <p class="body-muted">{body}</p>
      </section>
    </div>
  );
}
