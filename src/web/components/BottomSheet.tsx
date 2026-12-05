import type { ComponentChildren } from 'preact';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import {
  clampOffset,
  cycleSnap,
  resolveSnap,
  type SheetGeometry,
  type SheetSnap,
  snapOffset,
  stepSnap,
} from '../../shared/sheetSnap.ts';
import { useLocale } from '../locale.ts';
import { CloseIcon } from './Icons.tsx';

export interface BottomSheetProps {
  /** Id of the title element (`aria-labelledby`). Unique per sheet. */
  titleId: string;
  /** Content of the title; receives focus when a dismissible sheet opens. */
  title: ComponentChildren;
  /** Shown next to the title in the header (status, badge). */
  headerExtra?: ComponentChildren;
  /** Always visible below the header, including in the peek detent. */
  preview?: ComponentChildren;
  /** Scrollable details, reachable in the `half` and `open` detents. */
  children?: ComponentChildren;
  snap: SheetSnap;
  onSnapChange: (snap: SheetSnap) => void;
  /** Called when a dismissible sheet closes. Ignored when `dismissible={false}`. */
  onClose?: () => void;
  /** Focus moves to the title again when this value changes (e.g. another flight is selected). */
  focusKey?: string;
  /** Whether the sheet can be dismissed (FlightSheet = true, persistent TripsSheet = false). */
  dismissible?: boolean;
  /** Uses the shorter `--sheet-trips-peek-h` detent when anchored persistently at the bottom. */
  compactPeek?: boolean;
}

const DRAG_THRESHOLD_PX = 6;
const VELOCITY_WINDOW_MS = 100;
const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

function focusableInside(container: HTMLElement): HTMLElement[] {
  return [...container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)].filter((el) => !el.closest('[inert]'));
}

interface DragState {
  pointerId: number;
  startY: number;
  startOffset: number;
  startSnap: SheetSnap;
  active: boolean;
  samples: Array<{ t: number; y: number }>;
}

function readCssLengthPx(el: Element, name: string, fallback: number): number {
  const raw = getComputedStyle(el).getPropertyValue(name).trim();
  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value)) return fallback;
  if (raw.endsWith('dvh') || raw.endsWith('vh')) return (value / 100) * window.innerHeight;
  if (raw.endsWith('rem')) {
    const rootPx = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
    return value * rootPx;
  }
  return value;
}

/** Transition length of the sheet in ms (0 under `prefers-reduced-motion`). */
function transitionMs(el: HTMLElement): number {
  const [first] = getComputedStyle(el).transitionDuration.split(',');
  const value = Number.parseFloat(first ?? '0');
  if (!Number.isFinite(value)) return 0;
  return (first ?? '').trim().endsWith('ms') ? value : value * 1000;
}

/**
 * Non-modal bottom sheet with three detents (`peek`, `half`, `open`). The map behind stays usable,
 * so it is a `role="dialog"` with `aria-modal="false"`. Only the handle and header start a drag.
 */
export function BottomSheet({
  titleId,
  title,
  headerExtra,
  preview,
  children,
  snap,
  onSnapChange,
  onClose,
  focusKey,
  dismissible = true,
  compactPeek = false,
}: BottomSheetProps) {
  const { m } = useLocale();
  const dockRef = useRef<HTMLDivElement | null>(null);
  const sheetRef = useRef<HTMLElement | null>(null);
  const handleRef = useRef<HTMLButtonElement | null>(null);
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const suppressClickRef = useRef(false);
  const closingRef = useRef(false);
  const closeTimerRef = useRef<number | undefined>(undefined);
  const [entered, setEntered] = useState(!dismissible);
  const [closing, setClosing] = useState(false);
  const contentId = `${titleId}-content`;

  // Slide in from below on mount for dismissible sheets; persistent sheets anchor immediately at peek.
  useEffect(() => {
    if (!dismissible) {
      setEntered(true);
      return;
    }
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => setEntered(true));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, [dismissible]);

  // Focus management for dismissible sheets: title on open (and when `focusKey` changes); back on the trigger
  // synchronously when closing, falling back to `[data-focus-fallback]` if the trigger left the DOM.
  const triggerRef = useRef<Element | null>(null);
  const restoreFocus = useCallback(() => {
    const dock = dockRef.current;
    const active = document.activeElement;
    if (active && active !== document.body && !dock?.contains(active)) return;
    const trigger = triggerRef.current;
    if (trigger instanceof HTMLElement && trigger !== document.body && trigger.isConnected) {
      trigger.focus({ preventScroll: true });
      return;
    }
    const fallback = dock?.closest<HTMLElement>('[data-focus-fallback]');
    fallback?.focus({ preventScroll: true });
  }, []);

  useLayoutEffect(() => {
    if (!dismissible) return;
    triggerRef.current = document.activeElement;
    return () => {
      window.clearTimeout(closeTimerRef.current);
      restoreFocus();
    };
  }, [dismissible, restoreFocus]);

  const lastFocusKeyRef = useRef(focusKey);
  useLayoutEffect(() => {
    if (!dismissible) return;
    if (lastFocusKeyRef.current !== focusKey) {
      lastFocusKeyRef.current = focusKey;
      window.clearTimeout(closeTimerRef.current);
      closingRef.current = false;
      setClosing(false);
    }
    titleRef.current?.focus({ preventScroll: true });
  }, [dismissible, focusKey]);

  const requestClose = useCallback(() => {
    if (!dismissible || !onClose || closingRef.current) return;
    closingRef.current = true;
    restoreFocus();
    setClosing(true);
    const el = sheetRef.current;
    const ms = el ? transitionMs(el) : 0;
    if (ms <= 0) onClose();
    else closeTimerRef.current = window.setTimeout(onClose, ms);
  }, [dismissible, onClose, restoreFocus]);

  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        if (dismissible) {
          e.preventDefault();
          requestClose();
          return;
        }
        if (snap !== 'peek') {
          e.preventDefault();
          onSnapChange('peek');
          handleRef.current?.focus({ preventScroll: true });
          return;
        }
        return;
      }
      if (e.key !== 'Tab' || !sheetRef.current) return;
      // Persistent sheet at peek stays out of the Tab loop so keyboard users can navigate the globe freely.
      if (!dismissible && snap === 'peek') return;
      const sheet = sheetRef.current;
      const active = document.activeElement;
      if (!(active instanceof HTMLElement) || !sheet.contains(active)) return;
      const list = focusableInside(sheet);
      if (list.length === 0) return;
      const first = list[0];
      const last = list[list.length - 1];
      if (!first || !last) return;
      if (e.shiftKey) {
        if (active === first || active === titleRef.current) {
          e.preventDefault();
          last.focus();
        }
      } else if (active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [dismissible, onSnapChange, requestClose, snap]);

  const geometry = (): SheetGeometry => {
    const dock = dockRef.current;
    const openHeight = dock?.clientHeight ?? Math.round(window.innerHeight * 0.74);
    const peekHeight = dock ? readCssLengthPx(dock, '--sheet-peek', compactPeek ? 94 : 136) : compactPeek ? 94 : 136;
    const rawHalf = readCssLengthPx(document.documentElement, '--sheet-half-h', openHeight * 0.6);
    const halfHeight = Math.min(Math.max(rawHalf, peekHeight + 40), Math.max(peekHeight + 40, openHeight - 40));
    return { openHeight, halfHeight, peekHeight };
  };

  const onPointerDown = (e: PointerEvent) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if ((e.target as Element).closest('.bottom-sheet-close')) return;
    const g = geometry();
    dragRef.current = {
      pointerId: e.pointerId,
      startY: e.clientY,
      startOffset: snapOffset(snap, g),
      startSnap: snap,
      active: false,
      samples: [{ t: e.timeStamp, y: e.clientY }],
    };
  };

  const onPointerMove = (e: PointerEvent) => {
    const drag = dragRef.current;
    const sheet = sheetRef.current;
    if (!drag || !sheet || drag.pointerId !== e.pointerId) return;
    const dy = e.clientY - drag.startY;
    if (!drag.active) {
      if (Math.abs(dy) < DRAG_THRESHOLD_PX) return;
      // Capture only once it is a drag, so a plain tap still reaches the handle as a click.
      drag.active = true;
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      sheet.classList.add('is-dragging');
    }
    drag.samples.push({ t: e.timeStamp, y: e.clientY });
    while (drag.samples.length > 2 && e.timeStamp - (drag.samples[0]?.t ?? 0) > VELOCITY_WINDOW_MS) {
      drag.samples.shift();
    }
    const offset = clampOffset(drag.startOffset + dy, geometry(), dismissible);
    sheet.style.transform = `translateY(${offset}px)`;
  };

  const endDrag = (e: PointerEvent, cancelled: boolean) => {
    const drag = dragRef.current;
    const sheet = sheetRef.current;
    if (!drag || !sheet || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    if (!drag.active) return;
    suppressClickRef.current = true;
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 0);
    const g = geometry();
    const first = drag.samples[0];
    const dt = first ? e.timeStamp - first.t : 0;
    const velocity = first && dt > 0 ? (e.clientY - first.y) / dt : 0;
    const offset = clampOffset(drag.startOffset + (e.clientY - drag.startY), g, dismissible);
    const target = cancelled ? drag.startSnap : resolveSnap(drag.startSnap, offset, velocity, g, dismissible);
    sheet.classList.remove('is-dragging');
    // Set the target detent synchronously so the slide starts from the dragged position, not from the old detent.
    sheet.dataset.snap = target;
    sheet.style.transform = '';
    if (target === 'closed') requestClose();
    else if (target !== snap) onSnapChange(target);
  };

  const onHandleClick = () => {
    if (suppressClickRef.current) return;
    onSnapChange(cycleSnap(snap));
  };

  const onHandleKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      const next = stepSnap(snap, 'up', false);
      if (next !== 'closed') onSnapChange(next);
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      const next = stepSnap(snap, 'down', false);
      if (next !== 'closed') onSnapChange(next);
    }
  };

  const state = closing || !entered ? 'closed' : snap;
  const expanded = snap !== 'peek';

  return (
    <div class={compactPeek ? 'bottom-sheet-dock bottom-sheet-dock--compact' : 'bottom-sheet-dock'} ref={dockRef}>
      <section
        ref={sheetRef}
        class="bottom-sheet"
        role="dialog"
        aria-modal="false"
        aria-labelledby={titleId}
        data-snap={state}
      >
        <div
          class="bottom-sheet-drag"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={(e) => endDrag(e, false)}
          onPointerCancel={(e) => endDrag(e, true)}
        >
          <button
            ref={handleRef}
            type="button"
            class="bottom-sheet-handle"
            aria-expanded={expanded}
            aria-controls={contentId}
            aria-label={snap === 'open' ? m.globe.sheet.collapse : m.globe.sheet.expand}
            onClick={onHandleClick}
            onKeyDown={onHandleKeyDown}
          >
            <span class="bottom-sheet-grip" aria-hidden="true" />
          </button>
          <div class="bottom-sheet-header">
            <h2 id={titleId} class="bottom-sheet-title" tabIndex={-1} ref={titleRef}>
              {title}
            </h2>
            {headerExtra}
            {dismissible && (
              <button
                type="button"
                class="icon-btn bottom-sheet-close"
                aria-label={m.globe.sheet.close}
                onClick={requestClose}
              >
                <CloseIcon />
              </button>
            )}
          </div>
          {preview}
        </div>
        <div id={contentId} class="bottom-sheet-content" inert={!expanded}>
          {children}
        </div>
      </section>
    </div>
  );
}
