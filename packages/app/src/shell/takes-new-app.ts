import { useEffect } from 'react';
import type { Route } from '../router/routes.ts';
import { type AppSite, browserAppSite, watchForNewerApp } from './newer-app.ts';
import { isPageInUse } from './page-in-use.ts';
import type { ShellRuntime } from './runtime.ts';

/** The plugin that draws the page itself: a screen's own, or the one whose settings are open. The shell's own pages have none. */
const drawnBy = (route: Route): string | undefined =>
  route.kind === 'screen' ? route.screen.plugin : route.kind === 'daemon-settings' ? route.tab : undefined;

/**
 * Whether the page in front is a part that is closed because its computer is NEWER than this app: only its one line is there then, so nothing of it
 * can be used. An app and a computer that cannot be told apart by age are not that, and neither is a computer closed as a whole (its own page).
 */
export function frontIsClosedToOldApp(
  runtime: Pick<ShellRuntime, 'standing' | 'buildStanding' | 'partsClosed'>,
  daemon: string | undefined,
  front: Route | undefined,
): boolean {
  const plugin = front === undefined ? undefined : drawnBy(front);
  if (daemon === undefined || plugin === undefined || runtime.partsClosed(daemon).length === 0) return false;
  const standing = runtime.standing(daemon, plugin);
  if (standing.state !== 'blocked' || standing.reason !== 'different') return false;
  const { remedy, unstamped } = runtime.buildStanding(daemon);
  return remedy === 'reload-app' && !unstamped;
}

/**
 * THE PAGE TAKES THE NEW APP BY ITSELF while the part in front is closed to this old one, on the very road of a computer that is closed as a whole
 * (`watchForNewerApp`: the worker looks and installs, then one load; again only for yet another app, and never without end). It waits while something
 * runs that a load would end ({@link isPageInUse}): the next look asks again. The line with Reload stays where it is.
 */
export function useTakesNewApp(closed: boolean, site: AppSite = browserAppSite): void {
  useEffect(() => {
    if (!closed) return undefined;
    const watching = watchForNewerApp(
      {
        look: left => site.look(left),
        reloadFor: script => !isPageInUse() && site.reloadFor(script),
      },
      () => undefined,
    );
    return () => watching.stop();
  }, [closed, site]);
}
