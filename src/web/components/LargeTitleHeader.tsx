import type { ComponentChildren } from 'preact';
import { useEffect, useRef, useState } from 'preact/hooks';

export interface LargeTitleHeaderProps {
  title: string;
  action?: ComponentChildren;
}

/**
 * iOS-style collapsible large title header.
 * Uses an IntersectionObserver on the large `<h1>` (no scroll listener) to reveal the compact
 * title inside the sticky top bar once the large title scrolls out of view.
 */
export function LargeTitleHeader({ title, action }: LargeTitleHeaderProps) {
  const sentinelRef = useRef<HTMLDivElement | null>(null);
  const [collapsed, setCollapsed] = useState(false);

  useEffect(() => {
    const target = sentinelRef.current;
    if (!target || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        setCollapsed(!entry.isIntersecting && entry.boundingClientRect.top < 56);
      },
      { rootMargin: '-48px 0px 0px 0px', threshold: 0 },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, []);

  return (
    <header class={collapsed ? 'ios-header is-collapsed' : 'ios-header'}>
      <div class="ios-header-bar">
        <span class="ios-compact-title" aria-hidden="true">
          {title}
        </span>
        {action && <div class="ios-header-action">{action}</div>}
      </div>
      <div ref={sentinelRef} class="ios-large-title-sentinel">
        <h1 class="ios-large-title">{title}</h1>
      </div>
    </header>
  );
}
