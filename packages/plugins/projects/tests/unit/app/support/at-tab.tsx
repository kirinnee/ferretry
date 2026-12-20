import { type ReactNode, useEffect, useState } from 'react';

/**
 * Puts the address where the app has it BEFORE the router first reads it (the DOM exists only once something mounts), so a
 * page that draws the tab its address names is mounted at that tab, and gives the address back when it unmounts so one
 * test's tab never leaks into the next: `<AtTab project={id} tab="more"><ProjectDetailPage … /></AtTab>`.
 */
export function AtTab({
  daemon = 'workstation',
  project,
  tab,
  children,
}: {
  readonly daemon?: string;
  readonly project: string;
  readonly tab: string;
  readonly children: ReactNode;
}) {
  const [before] = useState(() => {
    const was = window.location.pathname + window.location.search;
    window.history.replaceState(null, '', `/d/${daemon}/projects/${project}?tab=${tab}`);
    return was;
  });
  useEffect(() => () => window.history.replaceState(null, '', before), [before]);
  return children;
}
