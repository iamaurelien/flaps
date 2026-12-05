import type { ComponentChildren } from 'preact';
import { useLocale } from '../locale.ts';
import { activeTab, type RouteId, routeHref, type TabId } from '../router.ts';
import { GlobeIcon, PassportIcon, PlaneIcon, SettingsIcon } from './Icons.tsx';

interface TabItem {
  id: TabId;
  label: string;
  renderIcon: (filled: boolean) => ComponentChildren;
}

export function TabBar({ current }: { current: RouteId }) {
  const { m } = useLocale();
  const active = activeTab(current);
  const items: readonly TabItem[] = [
    { id: 'flights', label: m.nav.flights, renderIcon: (filled) => <PlaneIcon filled={filled} /> },
    { id: 'globe', label: m.nav.globe, renderIcon: (filled) => <GlobeIcon filled={filled} /> },
    { id: 'passport', label: m.nav.passport, renderIcon: (filled) => <PassportIcon filled={filled} /> },
    { id: 'settings', label: m.nav.settings, renderIcon: (filled) => <SettingsIcon filled={filled} /> },
  ];
  return (
    <nav class="tabbar" aria-label={m.nav.label}>
      <div class="tabbar-inner">
        {items.map((item) => {
          const isActive = active === item.id;
          return (
            <a key={item.id} href={routeHref(item.id)} class="tabbar-link" aria-current={isActive ? 'page' : undefined}>
              {item.renderIcon(isActive)}
              <span>{item.label}</span>
            </a>
          );
        })}
      </div>
    </nav>
  );
}
