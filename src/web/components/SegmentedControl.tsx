import { useLayoutEffect, useRef } from 'preact/hooks';

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
}

export interface SegmentedControlProps<T extends string> {
  legend: string;
  options: readonly SegmentedOption<T>[];
  value: T;
  onChange: (value: T) => void;
  /** `'button'` uses pressed buttons; `'radio'` uses native radio inputs (e.g. Settings). */
  mode?: 'button' | 'radio';
  /** Required when `mode === 'radio'`. */
  name?: string;
  compact?: boolean;
  class?: string;
}

/**
 * Compact iOS-style segmented control with a GPU-composited sliding thumb.
 * Uses CSSOM custom properties (`--seg-count`, `--seg-index`) so strict CSP (`style-src 'self'`) is preserved.
 */
export function SegmentedControl<T extends string>({
  legend,
  options,
  value,
  onChange,
  mode = 'button',
  name,
  compact = false,
  class: extraClass,
}: SegmentedControlProps<T>) {
  const rootRef = useRef<HTMLFieldSetElement | null>(null);
  const count = options.length;
  const activeIndex = Math.max(
    0,
    options.findIndex((o) => o.value === value),
  );
  const scrollable = count > 5;

  useLayoutEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    el.style.setProperty('--seg-count', String(Math.max(1, count)));
    el.style.setProperty('--seg-index', String(activeIndex));
  }, [count, activeIndex]);

  const classes = ['segmented', compact && 'segmented--compact', scrollable && 'segmented--scroll', extraClass]
    .filter(Boolean)
    .join(' ');

  return (
    <fieldset ref={rootRef} class={classes}>
      <legend class="sr-only">{legend}</legend>
      {!scrollable && count > 1 && <span class="segmented-thumb" aria-hidden="true" />}
      {options.map((opt) => {
        const selected = opt.value === value;
        if (mode === 'radio') {
          return (
            <label key={opt.value} class="segmented-option" data-selected={selected ? 'true' : 'false'}>
              <input
                type="radio"
                name={name}
                value={opt.value}
                checked={selected}
                class="sr-only"
                onChange={() => onChange(opt.value)}
              />
              <span class="segmented-option-label">{opt.label}</span>
            </label>
          );
        }
        return (
          <button
            key={opt.value}
            type="button"
            class="segmented-option"
            aria-pressed={selected}
            data-selected={selected ? 'true' : 'false'}
            onClick={() => onChange(opt.value)}
          >
            <span class="segmented-option-label">{opt.label}</span>
          </button>
        );
      })}
    </fieldset>
  );
}
