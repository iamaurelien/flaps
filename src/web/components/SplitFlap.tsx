import { useEffect, useRef, useState } from 'preact/hooks';
import { computeFlapSteps, normalizeFlapText } from '../../shared/splitFlap.ts';

export interface SplitFlapProps {
  value: string;
  length?: number;
  size?: 'sm' | 'md' | 'lg';
  align?: 'left' | 'right';
  label?: string;
  class?: string;
}

const STEP_MS = 45;
const STAGGER_MS = 25;
const MAX_STEPS = 6;
const MAX_ANIMATED_CELLS = 24;

export function SplitFlap({ value, length, size = 'md', align = 'left', label, class: className }: SplitFlapProps) {
  const targetLen = length ?? value.length;
  const target = normalizeFlapText(value, targetLen, align);
  const reduced = typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const [displayed, setDisplayed] = useState<string[]>(() => [...target]);
  const [flipSeq, setFlipSeq] = useState<number[]>(() => new Array<number>(targetLen).fill(0));
  const currentRef = useRef<string[]>([...target]);

  useEffect(() => {
    const nextChars = [...target];
    const prevChars = currentRef.current;

    if (reduced) {
      currentRef.current = nextChars;
      setDisplayed((prev) =>
        prev.length === nextChars.length && prev.every((c, idx) => c === nextChars[idx]) ? prev : nextChars,
      );
      return;
    }

    const timers: number[] = [];
    const alignedPrev = nextChars.map((_, idx) => prevChars[idx] ?? ' ');
    let animatedCount = 0;

    nextChars.forEach((toChar, idx) => {
      const fromChar = alignedPrev[idx] ?? ' ';
      if (fromChar === toChar) return;

      if (animatedCount >= MAX_ANIMATED_CELLS) {
        alignedPrev[idx] = toChar;
        return;
      }

      const steps = computeFlapSteps(fromChar, toChar, MAX_STEPS);
      if (steps.length === 0) return;

      const delayBase = animatedCount * STAGGER_MS;
      animatedCount += 1;

      steps.forEach((char, stepIdx) => {
        const timer = window.setTimeout(
          () => {
            currentRef.current[idx] = char;
            setDisplayed((prev) => {
              if (prev[idx] === char && prev.length === nextChars.length) return prev;
              const copy = prev.length === nextChars.length ? [...prev] : [...currentRef.current];
              copy[idx] = char;
              return copy;
            });
            setFlipSeq((prev) => {
              const copy = prev.length === nextChars.length ? [...prev] : new Array<number>(nextChars.length).fill(0);
              copy[idx] = (copy[idx] ?? 0) + 1;
              return copy;
            });
          },
          delayBase + stepIdx * STEP_MS,
        );
        timers.push(timer);
      });
    });

    if (prevChars.length !== nextChars.length) {
      currentRef.current = alignedPrev;
      setDisplayed(alignedPrev);
    }

    return () => {
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [target, reduced]);

  const visible = reduced ? [...target] : displayed;
  const classes = ['sf', `sf--${size}`, className].filter(Boolean).join(' ');

  return (
    <span class={classes} role="img" aria-label={label ?? value.trim()} translate={false}>
      {visible.map((char, idx) => {
        const seq = reduced ? 0 : (flipSeq[idx] ?? 0);
        const cellClass = seq > 0 ? 'sf-cell sf-cell--flip' : 'sf-cell';
        return (
          <span key={idx} class={cellClass} aria-hidden="true">
            <span key={seq} class="sf-glyph">
              {char === ' ' ? '\u00A0' : char}
            </span>
          </span>
        );
      })}
    </span>
  );
}
