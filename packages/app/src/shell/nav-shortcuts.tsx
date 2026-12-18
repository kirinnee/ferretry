/** The shell's optional, live bottom-bar links, supplied by compiled app halves like nav badges. */
import { useSyncExternalStore } from 'react';
import type { NavShortcutsSource } from '../connect/provides.ts';
import { useRuntimeVersion, useShell } from './context.tsx';
import { Link } from './pages.tsx';

function SourceLinks({ source }: { readonly source: NavShortcutsSource }) {
  const links = useSyncExternalStore(source.subscribe, source.snapshot);
  return links.map(link => (
    <Link key={link.key} to={link.to} className="fy-nav__item fy-nav__shortcut" title={link.label}>
      {link.label}
    </Link>
  ));
}

export function BottomNavShortcuts() {
  const { runtime } = useShell();
  useRuntimeVersion(runtime);
  return runtime.navShortcuts().map(({ key, source }) => <SourceLinks key={key} source={source} />);
}
