import type { ComponentChildren } from 'preact';
import { fr } from '../../shared/i18n/fr.ts';
import { type RouteId, routeHref } from '../router.ts';
import { GlobeIcon, PassportIcon, PlaneIcon, SettingsIcon } from './Icons.tsx';

interface TabItem {
  id: RouteId;
  label: string;
  icon: ComponentChildren;
}

const ITEMS: readonly TabItem[] = [
  { id: 'flights', label: fr.nav.flights, icon: <PlaneIcon /> },
  { id: 'globe', label: fr.nav.globe, icon: <GlobeIcon /> },
  { id: 'passport', label: fr.nav.passport, icon: <PassportIcon /> },
  { id: 'settings', label: fr.nav.settings, icon: <SettingsIcon /> },
];

export function TabBar({ current }: { current: RouteId }) {
  return (
    <nav class="tabbar" aria-label={fr.nav.label}>
      <div class="tabbar-inner">
        {ITEMS.map((item) => (
          <a
            key={item.id}
            href={routeHref(item.id)}
            class="tabbar-link"
            aria-current={current === item.id ? 'page' : undefined}
          >
            {item.icon}
            <span>{item.label}</span>
          </a>
        ))}
      </div>
    </nav>
  );
}
