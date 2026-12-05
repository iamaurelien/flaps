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

const TAB_ICON_PROPS = {
  ...ICON_PROPS,
  width: 22,
  height: 22,
};

export interface TabIconProps {
  filled?: boolean;
}

export function PlaneIcon({ filled = false }: TabIconProps) {
  return (
    <svg
      aria-hidden="true"
      {...TAB_ICON_PROPS}
      fill={filled ? 'currentColor' : 'none'}
      stroke-width={filled ? '1' : '1.75'}
    >
      <path d="M12 2.75l2.1 6.75L20 12.25v1.9l-5.75-1.35-.4 5.05 2.15 1.55v1.35L12 19.75l-4 1v-1.35l2.15-1.55-.4-5.05L4 14.15v-1.9l5.9-2.75L12 2.75z" />
    </svg>
  );
}

export function GlobeIcon({ filled = false }: TabIconProps) {
  if (filled) {
    return (
      <svg aria-hidden="true" width={22} height={22} viewBox="0 0 24 24" fill="currentColor" stroke="none">
        <path d="M3.04 11.2A9 9 0 0 1 10.4 3.14C8.4 5.3 7.25 8.1 7.1 11.2Z" />
        <path d="M8.65 11.2C8.8 8.2 9.95 5.35 12 3.2C14.05 5.35 15.2 8.2 15.35 11.2Z" />
        <path d="M13.6 3.14A9 9 0 0 1 20.96 11.2H16.9C16.75 8.1 15.6 5.3 13.6 3.14Z" />
        <path d="M3.04 12.8H7.1C7.25 15.9 8.4 18.7 10.4 20.86A9 9 0 0 1 3.04 12.8Z" />
        <path d="M8.65 12.8H15.35C15.2 15.8 14.05 18.65 12 20.8C9.95 18.65 8.8 15.8 8.65 12.8Z" />
        <path d="M16.9 12.8H20.96A9 9 0 0 1 13.6 20.86C15.6 18.7 16.75 15.9 16.9 12.8Z" />
      </svg>
    );
  }
  return (
    <svg aria-hidden="true" {...TAB_ICON_PROPS}>
      <circle cx="12" cy="12" r="9" />
      <path d="M3.25 12h17.5" />
      <path d="M12 3a13 13 0 0 1 0 18a13 13 0 0 1 0-18z" />
    </svg>
  );
}

export function PassportIcon({ filled = false }: TabIconProps) {
  if (filled) {
    return (
      <svg aria-hidden="true" width={22} height={22} viewBox="0 0 24 24" fill="currentColor" stroke="none">
        <path
          fill-rule="evenodd"
          clip-rule="evenodd"
          d="M7.25 3H16.75A2.25 2.25 0 0 1 19 5.25V18.75A2.25 2.25 0 0 1 16.75 21H7.25A2.25 2.25 0 0 1 5 18.75V5.25A2.25 2.25 0 0 1 7.25 3ZM12 7.5A2.75 2.75 0 1 0 12 13A2.75 2.75 0 1 0 12 7.5ZM9.5 16H14.5A0.75 0.75 0 0 1 14.5 17.5H9.5A0.75 0.75 0 0 1 9.5 16Z"
        />
      </svg>
    );
  }
  return (
    <svg aria-hidden="true" {...TAB_ICON_PROPS}>
      <rect x="5" y="3" width="14" height="18" rx="2.25" />
      <circle cx="12" cy="10.25" r="2.75" />
      <path d="M9 16.75h6" />
    </svg>
  );
}

export function SettingsIcon({ filled = false }: TabIconProps) {
  if (filled) {
    return (
      <svg aria-hidden="true" {...TAB_ICON_PROPS} stroke-width="2">
        <path d="M4 7.5h8.5" />
        <path d="M19 7.5h1" />
        <circle cx="15.75" cy="7.5" r="3" fill="currentColor" stroke="none" />
        <path d="M4 16.5h1" />
        <path d="M11.5 16.5h8.5" />
        <circle cx="8.25" cy="16.5" r="3" fill="currentColor" stroke="none" />
      </svg>
    );
  }
  return (
    <svg aria-hidden="true" {...TAB_ICON_PROPS}>
      <path d="M4 7.5h9.5" />
      <path d="M18 7.5h2" />
      <circle cx="15.75" cy="7.5" r="2.25" />
      <path d="M4 16.5h2" />
      <path d="M10.5 16.5h9.5" />
      <circle cx="8.25" cy="16.5" r="2.25" />
    </svg>
  );
}

export function FlightPlaneIcon() {
  return (
    <svg
      aria-hidden="true"
      class="flight-plane-icon"
      width={15}
      height={15}
      viewBox="0 0 24 24"
      fill="currentColor"
      stroke="none"
    >
      <path d="M21.5 12c0 .75-.65 1.35-1.6 1.5l-5.35.75-3.45 6.4c-.2.35-.55.55-.95.55h-1.3c-.4 0-.7-.4-.55-.8l1.95-6.15-4.35.45-1.5 2.4c-.15.25-.4.4-.7.4H2.7c-.35 0-.6-.35-.5-.7l1.05-3.8-1.05-3.8c-.1-.35.15-.7.5-.7h1c.3 0 .55.15.7.4l1.5 2.4 4.35.45-1.95-6.15c-.15-.4.15-.8.55-.8h1.3c.4 0 .75.2.95.55l3.45 6.4 5.35.75c.95.15 1.6.75 1.6 1.5z" />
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

export function RecenterIcon() {
  return (
    <svg aria-hidden="true" {...ICON_PROPS} width={18} height={18}>
      <circle cx="12" cy="12" r="5" />
      <path d="M12 3v3M12 18v3M3 12h3M18 12h3" />
    </svg>
  );
}
