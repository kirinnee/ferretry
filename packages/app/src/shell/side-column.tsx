import { needsSubject, type Route } from '../router/routes.ts';
import type { FramePlan, SideHolds } from '../layout/engine.ts';
import { useShell } from './context.tsx';
import { useDrawerCollapsed } from './drawer-state.ts';
import { ResizeHandle } from '../ui/resize-handle.tsx';
import { PanelSlot, ScreenView } from './views.tsx';

/**
 * THE SIDE COLUMN'S CONTENT (the ferret list, by default), decided once and drawn in either of two places: inside the left
 * drawer's list slot when the layout puts the column on the left, or in the frame's own right-hand column.
 */

/**
 * What the side column holds on this page, or `undefined` when the layout, the width or the page says it is not drawn. The
 * left drawer (`overlay`: the phone's overlay and the wide drawer alike) holds it whatever `wide-only` says of a column BESIDE
 * the page and even on the page that IS the held screen: it is the list the person looks for in the drawer. Only a column
 * beside the page leaves the page's own copy to the page.
 */
export function useSideHolds(daemon: string | undefined, route: Route, overlay = false): SideHolds | undefined {
  const { plan, viewport, offeredOn } = useShell();
  const { show, holds } = plan.side;
  if (show === 'never' || holds.kind === 'none') return undefined;
  if (show === 'wide-only' && viewport === 'phone' && !overlay) return undefined;
  if (daemon === undefined) return undefined;
  // A screen this machine has turned off is not drawn here, though another machine has it on.
  if (holds.kind === 'screen' && !offeredOn(daemon, holds.screen.plugin)) return undefined;
  if (holds.kind === 'screen' && needsSubject(holds.screen.path)) return undefined; // needs a subject the route lacks
  // The page IS the screen the column holds (the ferret list on /ferrets): draw it once, in the page, not again beside it.
  if (
    !overlay &&
    holds.kind === 'screen' &&
    route.kind === 'screen' &&
    route.screen.plugin === holds.screen.plugin &&
    route.screen.id === holds.screen.id
  )
    return undefined;
  return holds;
}

/**
 * Whether the LEFT DRAWER holds the side column: a layout that puts it on the left, and ANY layout whose column holds THE FERRET
 * LIST (`ferrets.ferrets`). A layout that names no edge draws its column on the right (the field's absent default), and a column
 * on the right is no column at all on a phone, so the ferret list went missing from the drawer at every width of a device with
 * such a layout. The drawer is the ferret list's home at every width and on every page; every other column (another screen, or
 * panels) keeps the edge the layout saved, so a right-hand Inbox stays on the right whatever the drawer is doing.
 */
export function drawerHoldsSide(side: FramePlan['side']): boolean {
  return side.at === 'left' || holdsFerretList(side.holds);
}

/** Whether a side column holds THE FERRET LIST (`ferrets.ferrets`), the one view that lays out its own pinned footer. */
export function holdsFerretList(holds: FramePlan['side']['holds']): boolean {
  return holds.kind === 'screen' && holds.screen.plugin === 'ferrets' && holds.screen.id === 'ferrets';
}

/**
 * Whether the page is the screen the left drawer holds AND the wide drawer is drawing it right now (expanded, not the slim
 * rail, not the phone's overlay, which covers the page). Then the list is the drawer's alone: the page says where it is
 * instead of drawing a second copy beside it (a wide Fold, a tablet, a laptop). Everywhere else the page keeps its own.
 */
export function useDrawerHoldsPage(route: Route, daemon: string | undefined): boolean {
  const { plan, viewport } = useShell();
  const [collapsed] = useDrawerCollapsed(plan.nav.style === 'rail');
  const holds = useSideHolds(daemon, route, true);
  return (
    viewport !== 'phone' &&
    !collapsed &&
    drawerHoldsSide(plan.side) &&
    holds?.kind === 'screen' &&
    route.kind === 'screen' &&
    route.screen.plugin === holds.screen.plugin &&
    route.screen.id === holds.screen.id
  );
}

/** What the drawer's list slot draws: the column the layout holds, or one sentence (never an empty box). */
export type DrawerList =
  | { readonly kind: 'holds'; readonly holds: SideHolds }
  | { readonly kind: 'note'; readonly words: string };

/** The one place that says the ferret list is not in the phone's menu, and where to turn it back on. */
const MENU_WITHOUT_LIST_WORDS =
  'The menu is set to hold the places only, with no ferret list. Settings › Layout turns it back on.';

/**
 * WHAT THE LEFT DRAWER'S LIST SLOT DRAWS, or `undefined` when it draws no slot. The PHONE'S OVERLAY MENU IS NEVER EMPTY under the
 * Find row, whatever the layout says: the column the layout holds when the drawer can draw it, else THE FERRET LIST (a layout that
 * holds another screen on the right, panels with none in the slot, a name that no longer resolves, a screen this machine turned
 * off, or no column at all: all of them left the menu with Find, the close button and the dock only), and only when there is no
 * list to draw — the layout said "Never", no computer is chosen, or this computer has none — a sentence that says so. A wide drawer
 * keeps what the layout says: the column beside the page is its other half.
 */
export function useDrawerList(daemon: string | undefined, route: Route, overlay: boolean): DrawerList | undefined {
  const { plan, views, offeredOn } = useShell();
  const holds = useSideHolds(daemon, route, true);
  const drawn =
    holds !== undefined &&
    daemon !== undefined &&
    drawerHoldsSide(plan.side) &&
    (holds.kind !== 'panels' || plan.panels('side').length > 0);
  if (!overlay) return drawn ? { kind: 'holds', holds } : undefined;
  if (daemon === undefined)
    return { kind: 'note', words: 'No computer is chosen yet, so there is no ferret list to show.' };
  if (plan.side.show === 'never') return { kind: 'note', words: MENU_WITHOUT_LIST_WORDS };
  if (drawn) return { kind: 'holds', holds };
  const list = views.screens.get('ferrets.ferrets');
  if (list !== undefined && offeredOn(daemon, list.plugin) && !needsSubject(list.path))
    return { kind: 'holds', holds: { kind: 'screen', screen: list } };
  return { kind: 'note', words: 'This computer has no ferret list turned on, so the menu holds the places only.' };
}

export function SideBody({ daemon, holds }: { readonly daemon: string; readonly holds: SideHolds }) {
  return (
    <>
      {holds.kind === 'screen' ? <ScreenView aside daemon={daemon} screen={holds.screen} params={{}} /> : null}
      {/* The side column that holds panels (S4): the `side` slot's panels, for the route's daemon. */}
      {holds.kind === 'panels' ? <PanelSlot daemon={daemon} slot="side" /> : null}
    </>
  );
}

/** The frame's right-hand column. A column the layout puts on the left is the drawer's slot instead. */
export function RightSide({ daemon, route }: { readonly daemon: string | undefined; readonly route: Route }) {
  const { plan, viewport } = useShell();
  const holds = useSideHolds(daemon, route);
  // The ferret list is the drawer's whatever edge the layout names (`drawerHoldsSide`); any other column keeps its edge.
  if (plan.side.at !== 'right' || drawerHoldsSide(plan.side) || holds === undefined || daemon === undefined)
    return null;
  return (
    <>
      {/* The grab strip on the column's left edge; a phone has no column beside the page to resize. */}
      {viewport === 'phone' ? null : <ResizeHandle panel="side" edge="start" label="side column" />}
      <aside className="fy-side fy-side--right" data-slot="side">
        <SideBody daemon={daemon} holds={holds} />
      </aside>
    </>
  );
}
