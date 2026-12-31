import { PanelLeftClose, PanelLeftOpen, X } from 'lucide-react';
import { type RefObject, useEffect, useRef } from 'react';
import type { Route } from '../router/routes.ts';
import { useRouter } from '../router/router.tsx';
import { useDialogFocus } from '../ui/hooks/use-dialog-focus.ts';
import { ResizeHandle } from '../ui/resize-handle.tsx';
import { useShell } from './context.tsx';
import { drawerState, useDrawerCollapsed, useDrawerOpen } from './drawer-state.ts';
import { DrawerFind } from './drawer-find.tsx';
import { DrawerDock, DrawerNav, navPlacement } from './drawer-nav.tsx';
import { ShellIndicators } from './indicators.tsx';
import { MachineItem } from './machine-switcher.tsx';
import { useApplyPanelWidths } from './panel-widths.ts';
import { holdsFerretList, SideBody, useDrawerList } from './side-column.tsx';

/**
 * THE LEFT DRAWER, the shell's one side of navigation (owner, 11-18: no bar of places across the top; Find in the side bar;
 * the side bar collapsible). Top to bottom: the machine item (only with two or more machines paired), Find, the app's
 * destinations, and the LIST SLOT where the ferret list draws (its own header and rows are the list's, not the drawer's).
 *
 * Wide: a column that collapses to a slim icon rail (destinations and Find; the list slot is put away), remembered on this
 * device. Phone: shut by default and opened over the page by a menu button, in the same order, with a scrim; Escape, the scrim, a
 * place chosen or the close button shut it.
 *
 * THE PHONE'S MENU IS NEVER EMPTY under Find, whatever a saved layout says about the side column: its list slot draws the ferret
 * list, or one sentence that says why there is none (`useDrawerList`, side-column.tsx). The sentence is the layout's own "Never"
 * (Settings › Layout), no computer chosen, or a computer with no ferret list.
 */

/**
 * The cmd/ctrl+B shortcut: toggles the drawer, except while the person is typing in a field (a composer keeps its own keys).
 * `enabled` is false on a chrome-less screen (no drawer is drawn there): the shortcut then does nothing and never writes the
 * remembered rail setting.
 */
export function useDrawerShortcut(enabled = true): void {
  const { viewport, plan } = useShell();
  const byDefault = plan.nav.style === 'rail';
  useEffect(() => {
    if (!enabled) return;
    const onKey = (event: KeyboardEvent): void => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'b')
        return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (target?.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])') != null) return;
      event.preventDefault();
      if (viewport === 'phone') drawerState.setOpen(!drawerState.open());
      else drawerState.toggleCollapsed(byDefault);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [viewport, byDefault, enabled]);
}

export function Drawer({
  daemon,
  navDaemon,
  route,
  findRef,
  onFind,
}: {
  /** The machine this page is on (none on the list and device pages). */
  readonly daemon: string | undefined;
  /** The machine the places are for: the page's, else the selected one. */
  readonly navDaemon: string | undefined;
  readonly route: Route;
  readonly findRef: RefObject<HTMLButtonElement | null>;
  readonly onFind: () => void;
}) {
  useApplyPanelWidths();
  const { viewport, plan } = useShell();
  const phone = viewport === 'phone';
  const { entryKey } = useRouter();
  const [collapsed, setCollapsed] = useDrawerCollapsed(plan.nav.style === 'rail');
  const [open, setOpen] = useDrawerOpen();
  // The list is for the machine the places are for: the page's, else the selected one (the Daemons page and device Settings have none).
  // The drawer is where the list lives at EVERY width and on EVERY page, the Ferrets page included: a wide drawer (an unfolded
  // Fold, a tablet) drew none there ("the ferrets still dont appear on the <== bar").
  const list = useDrawerList(navDaemon, route, phone);
  const panel = useRef<HTMLElement | null>(null);
  const shown = !phone || open;
  const { onKeyDown } = useDialogFocus(phone && open, panel, () => setOpen(false));
  // A place chosen (or any page change) puts the phone's overlay away.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `entryKey` IS the trigger: a new page shuts the overlay.
  useEffect(() => {
    drawerState.setOpen(false);
  }, [entryKey]);
  // Growing out of the phone width leaves no overlay behind.
  useEffect(() => {
    if (!phone) drawerState.setOpen(false);
  }, [phone]);
  if (!shown) return null;
  const rail = !phone && collapsed;
  const placement = navPlacement(plan.nav);
  const Toggle = phone ? X : rail ? PanelLeftOpen : PanelLeftClose;
  const toggleLabel = phone ? 'Close the menu' : rail ? 'Expand the side bar' : 'Collapse the side bar';
  return (
    <>
      {phone ? (
        <button type="button" className="fy-drawer-scrim" aria-label="Close the menu" onClick={() => setOpen(false)} />
      ) : null}
      <aside
        ref={panel}
        className={`fy-drawer${rail ? ' fy-drawer--rail' : ''}${phone ? ' fy-drawer--overlay' : ''}`}
        data-slot="drawer"
        data-collapsed={rail ? '' : undefined}
        aria-label="Menu"
        {...(phone ? { role: 'dialog', 'aria-modal': true, tabIndex: -1, onKeyDown } : {})}
      >
        <MachineItem daemon={daemon} rail={rail} />
        <div className="fy-drawer__bar">
          <DrawerFind findRef={findRef} onOpen={onFind} rail={rail} />
          {/* This device's status indicators (a slow link): beside Find on a wide screen, and in the phone's menu, which a
          page with no title bar (a ferret's chat) still opens. */}
          <ShellIndicators />
          <button
            type="button"
            className="fy-drawer__toggle"
            data-drawer-toggle=""
            aria-label={toggleLabel}
            aria-expanded={phone ? undefined : !rail}
            aria-keyshortcuts={phone ? undefined : 'Meta+B Control+B'}
            onClick={() => (phone ? setOpen(false) : setCollapsed(!collapsed))}
          >
            <Toggle aria-hidden="true" size={18} />
          </button>
        </div>
        {/* THE NOTICES ROW: a device notice (the slow-link panel) opens here, in the drawer's flow between the toolbar and the list,
        so it covers nothing and sits inside the phone drawer's focus trap. It takes no room while empty, and the rail has none. */}
        {rail ? null : <div className="fy-drawer__notices" data-slot="drawer-notices" />}
        {placement === 'list' ? <DrawerNav daemon={navDaemon} rail={rail} /> : null}
        {/* THE LIST SLOT: the ferret list (its Mine / All / Agents header and rows) is drawn here, whole; the rail has no room for it. */}
        {rail || list === undefined ? null : (
          <div
            className="fy-drawer__list fy-outer-room"
            data-slot="side"
            data-holds={list.kind === 'holds' && holdsFerretList(list.holds) ? 'ferret-list' : undefined}
          >
            {list.kind === 'holds' && navDaemon !== undefined ? (
              <SideBody daemon={navDaemon} holds={list.holds} />
            ) : list.kind === 'note' ? (
              <p className="fy-drawer__note" data-slot="drawer-list-note">
                {list.words}
              </p>
            ) : null}
          </div>
        )}
        {/* THE DOCK: the places at the foot of the drawer, under the ferret list (r11 S1). */}
        {placement === 'dock' ? <DrawerDock daemon={navDaemon} rail={rail} /> : null}
      </aside>
      {/* The grab strip on the drawer's edge: wide only, and not on the rail (a rail is one width). */}
      {phone || rail ? null : <ResizeHandle panel="drawer" edge="end" label="side bar" />}
    </>
  );
}
