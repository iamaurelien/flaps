import type { ComponentChildren } from 'preact';
import { useLocale } from '../locale.ts';
import { activeTab, type RouteId, routeHref, type TabId } from '../router.ts';
import { GlobeIcon, PassportIcon, PlaneIcon, SettingsIcon } from './Icons.tsx';

interface TabItem {
  id: TabId;
  label: string;
  icon: ComponentChildren;
}

export function TabBar({ current }: { current: RouteId }) {
  const { m } = useLocale();
  const active = activeTab(current);
  const items: readonly TabItem[] = [
    { id: 'flights', label: m.nav.flights, icon: <PlaneIcon /> },
    { id: 'globe', label: m.nav.globe, icon: <GlobeIcon /> },
    { id: 'passport', label: m.nav.passport, icon: <PassportIcon /> },
    { id: 'settings', label: m.nav.settings, icon: <SettingsIcon /> },
  ];
  return (
    <nav class="tabbar" aria-label={m.nav.label}>
      <div class="tabbar-inner">
        {items.map((item) => (
          <a
            key={item.id}
            href={routeHref(item.id)}
            class="tabbar-link"
            aria-current={active === item.id ? 'page' : undefined}
          >
            {item.icon}
            <span>{item.label}</span>
          </a>
        ))}
      </div>
    </nav>
  );
}
