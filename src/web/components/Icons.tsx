const ICON_PROPS = {
  width: 24,
  height: 24,
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  'stroke-width': '1.75',
  'stroke-linecap': 'round' as const,
  'stroke-linejoin': 'round' as const,
};

export function PlaneIcon() {
  return (
    <svg aria-hidden="true" {...ICON_PROPS}>
      <path d="M12 3l2.2 6.8L20 12.5v2l-5.8-1.4-.4 5 2.2 1.6V21l-4-1-4 1v-1.3l2.2-1.6-.4-5L4 14.5v-2l5.8-2.7L12 3z" />
    </svg>
  );
}

export function GlobeIcon() {
  return (
    <svg aria-hidden="true" {...ICON_PROPS}>
      <circle cx="12" cy="12" r="9" />
      <path d="M3.5 12h17" />
      <path d="M12 3a13 13 0 0 1 0 18a13 13 0 0 1 0-18z" />
    </svg>
  );
}

export function PassportIcon() {
  return (
    <svg aria-hidden="true" {...ICON_PROPS}>
      <rect x="5" y="3" width="14" height="18" rx="2" />
      <circle cx="12" cy="10.5" r="3" />
      <path d="M9 17h6" />
    </svg>
  );
}

export function SettingsIcon() {
  return (
    <svg aria-hidden="true" {...ICON_PROPS}>
      <path d="M4 7h10" />
      <path d="M18 7h2" />
      <circle cx="16" cy="7" r="2" />
      <path d="M4 17h2" />
      <path d="M10 17h10" />
      <circle cx="8" cy="17" r="2" />
    </svg>
  );
}
