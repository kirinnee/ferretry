import { type ReactNode, useMemo } from 'react';
import type { ScreenRef } from '../layout/engine.ts';
import { RouterProvider as ShellRouterProvider } from '../router/router.tsx';
import { routeTable } from '../router/routes.ts';
import { ShellContext, type ShellModel } from '../shell/context.tsx';

/**
 * A live router over the browser's own history, with only the plugin screens it is handed (none by default): it parses
 * an address through the shell's own route table, nothing more. A suite that follows an in-app link mounts its half
 * under this instead of reaching into the shell's sources; one that proves where a link lands names the screen it means.
 * `shell` stands in for the shell model (a browser scene that needs a hub or a bus, without the rest of the testing kit).
 */
export function RouterProvider({
  children,
  screens = [],
  shell,
}: {
  readonly children: ReactNode;
  readonly screens?: readonly ScreenRef[];
  readonly shell?: ShellModel;
}) {
  const table = useMemo(() => routeTable(screens), [screens]);
  const router = <ShellRouterProvider parseRoute={table.parse}>{children}</ShellRouterProvider>;
  return shell === undefined ? router : <ShellContext.Provider value={shell}>{router}</ShellContext.Provider>;
}

/** Also here so a browser scene, which cannot import the whole testing index, can set a view's place (grants) by hand. */
export { WithViewPlace } from '../shell/view-place.tsx';
/** The frame's one Quote button, for a scene that shows words of its surface being quoted. */
export { QuoteSelection } from '../shared/quote-selection.tsx';
export {
  CloseOverlayProvider,
  NothingHereProvider,
  OpenOverProvider,
  OverlayOwnChatProvider,
  PageCoveredProvider,
} from '../shell/overlay-layers.tsx';
