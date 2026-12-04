import type { ComponentChildren } from 'preact';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { clampOffset, resolveSnap, type SheetGeometry, type SheetSnap, snapOffset } from '../../shared/sheetSnap.ts';
import { useLocale } from '../locale.ts';
import { CloseIcon } from './Icons.tsx';

export interface BottomSheetProps {
  /** Id of the title element (`aria-labelledby`). Unique per sheet. */
  titleId: string;
  /** Content of the title; receives focus when the sheet opens. */
  title: ComponentChildren;
  /** Shown next to the title in the header (status, badge). */
  headerExtra?: ComponentChildren;
  /** Always visible below the header, including in the preview detent. */
  preview?: ComponentChildren;
  /** Scrollable details, reachable only in the open detent. */
  children?: ComponentChildren;
  snap: SheetSnap;
  onSnapChange: (snap: SheetSnap) => void;
  onClose: () => void;
  /** Focus moves to the title again when this value changes (e.g. another flight is selected). */
  focusKey?: string;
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

function readPx(name: string, fallback: number): number {
  const probe = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue(name));
  return Number.isFinite(probe) ? probe : fallback;
}

/** Transition length of the sheet in ms (0 under `prefers-reduced-motion`). */
function transitionMs(el: HTMLElement): number {
  const [first] = getComputedStyle(el).transitionDuration.split(',');
  const value = Number.parseFloat(first ?? '0');
  if (!Number.isFinite(value)) return 0;
  return (first ?? '').trim().endsWith('ms') ? value : value * 1000;
}

/**
 * Non-modal bottom sheet with two detents (preview, open). The map behind stays usable, so it is a
 * `role="dialog"` with `aria-modal="false"`. Only the handle and the header start a drag.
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
}: BottomSheetProps) {
  const { m } = useLocale();
  const dockRef = useRef<HTMLDivElement | null>(null);
  const sheetRef = useRef<HTMLElement | null>(null);
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const suppressClickRef = useRef(false);
  const closingRef = useRef(false);
  const closeTimerRef = useRef<number | undefined>(undefined);
  const [entered, setEntered] = useState(false);
  const [closing, setClosing] = useState(false);
  const contentId = `${titleId}-content`;

  // Slide in from below on mount: paint once at the "closed" position, then move to the real detent.
  // Two frames, not a forced reflow, so opening does not add a synchronous layout to the click task.
  useEffect(() => {
    let second = 0;
    const first = requestAnimationFrame(() => {
      second = requestAnimationFrame(() => setEntered(true));
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(second);
    };
  }, []);

  // Focus: title on open (and when `focusKey` changes); back on the trigger when the sheet closes.
  // Restoration is synchronous in `requestClose` (an effect cleanup runs after paint, too late for a keyboard
  // user and for tests). If the trigger left the DOM, focus goes to the nearest `[data-focus-fallback]`
  // ancestor (the globe stage, which hosts the "Trajets" button and the list).
  const triggerRef = useRef<Element | null>(null);
  const restoreFocus = useCallback(() => {
    const dock = dockRef.current;
    const active = document.activeElement;
    // Never steal focus the user already moved outside the sheet.
    if (active && active !== document.body && !dock?.contains(active)) return;
    const trigger = triggerRef.current;
    if (trigger instanceof HTMLElement && trigger !== document.body && trigger.isConnected) {
      trigger.focus({ preventScroll: true });
      return;
    }
    const fallback = dock?.closest<HTMLElement>('[data-focus-fallback]');
    fallback?.focus({ preventScroll: true });
  }, []);
  // Layout effects: run at commit, before the browser can deliver the next key event. A passive effect runs
  // after paint, so an Escape pressed right after opening (slow device, CI) was lost.
  useLayoutEffect(() => {
    triggerRef.current = document.activeElement;
    return () => {
      window.clearTimeout(closeTimerRef.current);
      restoreFocus();
    };
  }, [restoreFocus]);
  // A new subject (another flight) while the sheet was sliding out cancels that close: otherwise the pending
  // timer would close the sheet that was just opened.
  const lastFocusKeyRef = useRef(focusKey);
  useLayoutEffect(() => {
    if (lastFocusKeyRef.current !== focusKey) {
      lastFocusKeyRef.current = focusKey;
      window.clearTimeout(closeTimerRef.current);
      closingRef.current = false;
      setClosing(false);
    }
    titleRef.current?.focus({ preventScroll: true });
  }, [focusKey]);

  const requestClose = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    restoreFocus();
    setClosing(true);
    const el = sheetRef.current;
    const ms = el ? transitionMs(el) : 0;
    if (ms <= 0) onClose();
    else closeTimerRef.current = window.setTimeout(onClose, ms);
  }, [onClose, restoreFocus]);

  useLayoutEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented) {
        e.preventDefault();
        requestClose();
        return;
      }
      if (e.key !== 'Tab' || !sheetRef.current) return;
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
  }, [requestClose]);

  const geometry = (): SheetGeometry => ({
    openHeight: dockRef.current?.clientHeight ?? 0,
    peekHeight: readPx('--sheet-peek-h', 136),
  });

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
    const offset = clampOffset(drag.startOffset + dy, geometry());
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
    const offset = clampOffset(drag.startOffset + (e.clientY - drag.startY), g);
    const target = cancelled ? drag.startSnap : resolveSnap(drag.startSnap, offset, velocity, g);
    sheet.classList.remove('is-dragging');
    // Set the target detent synchronously so the slide starts from the dragged position, not from the old detent.
    sheet.dataset.snap = target;
    sheet.style.transform = '';
    if (target === 'closed') requestClose();
    else if (target !== snap) onSnapChange(target);
  };

  const onHandleClick = () => {
    if (suppressClickRef.current) return;
    onSnapChange(snap === 'open' ? 'peek' : 'open');
  };

  const onHandleKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      onSnapChange('open');
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      onSnapChange('peek');
    }
  };

  const state = closing || !entered ? 'closed' : snap;

  return (
    <div class="bottom-sheet-dock" ref={dockRef}>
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
            type="button"
            class="bottom-sheet-handle"
            aria-expanded={snap === 'open'}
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
            <button
              type="button"
              class="icon-btn bottom-sheet-close"
              aria-label={m.globe.sheet.close}
              onClick={requestClose}
            >
              <CloseIcon />
            </button>
          </div>
          {preview}
        </div>
        <div id={contentId} class="bottom-sheet-content" inert={snap !== 'open'}>
          {children}
        </div>
      </section>
    </div>
  );
}
