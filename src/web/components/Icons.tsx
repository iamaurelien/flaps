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

export function PlusIcon() {
  return (
    <svg aria-hidden="true" {...ICON_PROPS} width={18} height={18}>
      <path d="M12 5v14" />
      <path d="M5 12h14" />
    </svg>
  );
}

export function BackIcon() {
  return (
    <svg aria-hidden="true" {...ICON_PROPS} width={20} height={20}>
      <path d="M15 18l-6-6 6-6" />
    </svg>
  );
}

export function SearchIcon() {
  return (
    <svg aria-hidden="true" {...ICON_PROPS} width={18} height={18}>
      <circle cx="11" cy="11" r="7" />
      <path d="M20 20l-3.5-3.5" />
    </svg>
  );
}

export function ScanIcon() {
  return (
    <svg aria-hidden="true" {...ICON_PROPS} width={18} height={18}>
      <path d="M4 8V5a1 1 0 0 1 1-1h3" />
      <path d="M16 4h3a1 1 0 0 1 1 1v3" />
      <path d="M20 16v3a1 1 0 0 1-1 1h-3" />
      <path d="M8 20H5a1 1 0 0 1-1-1v-3" />
      <path d="M4 12h16" />
    </svg>
  );
}

export function TrashIcon() {
  return (
    <svg aria-hidden="true" {...ICON_PROPS} width={18} height={18}>
      <path d="M4 7h16" />
      <path d="M10 11v6" />
      <path d="M14 11v6" />
      <path d="M6 7l1 12a2 2 0 0 0 2 2h6a2 2 0 0 0 2-2l1-12" />
      <path d="M9 7V4a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v3" />
    </svg>
  );
}

export function CloseIcon() {
  return (
    <svg aria-hidden="true" {...ICON_PROPS}>
      <path d="M6 6l12 12M18 6L6 18" />
    </svg>
  );
}

export function CalendarIcon() {
  return (
    <svg aria-hidden="true" {...ICON_PROPS} width={18} height={18}>
      <rect x="4" y="5" width="16" height="15" rx="2" />
      <path d="M4 10h16M8 3v4M16 3v4" />
    </svg>
  );
}

export function ShareIcon() {
  return (
    <svg aria-hidden="true" {...ICON_PROPS} width={18} height={18}>
      <path d="M12 3v12M8 7l4-4 4 4" />
      <path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7" />
    </svg>
  );
}

export function ChevronLeftIcon() {
  return (
    <svg aria-hidden="true" {...ICON_PROPS} width={18} height={18}>
      <path d="M15 5l-7 7 7 7" />
    </svg>
  );
}

export function ChevronRightIcon() {
  return (
    <svg aria-hidden="true" {...ICON_PROPS} width={18} height={18}>
      <path d="M9 5l7 7-7 7" />
    </svg>
  );
}
