/**
 * THE FERRET PAGE'S ONE WAY TO THE SIDE COLUMN: a small button that opens and closes it. It lives in the chat's header bar
 * (the line with the name, the status and Modes), so a closed column costs the page nothing: no rail, no row. Chat draws it
 * and the shell owns what it does; the state is `sidePaneOpen`.
 *
 * Drawn only where there is a column to open: wide, and with at least one `ferret.side` panel placed. A phone shows its
 * panels as chips, so it has no toggle.
 */

import type { PanelRef } from '../layout/engine.ts';
import { PanelRight, PanelRightClose } from 'lucide-react';
import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { useLayoutMode } from '../ui/hooks/use-layout-mode.ts';
import { useAppHook } from './app-hooks.ts';
import { usePanelRevealMark } from './panel-reveal.ts';
import { sidePaneOpen } from './side-pane-open.ts';
import { panelsOf } from './ferret-workspace-model.ts';
import { useSlotPanels } from './views.tsx';

/** The id of the side column for one ferret: what the toggle's `aria-controls` names. */
export const sideColumnId = (subject: string): string => `fy-ferret-side-${subject}`;

/**
 * `ferrets.needs-you`: the hook Ferrets OFFERS and the plugin holding the asks provides (`core/ferrets/contract/app-hooks/
 * needs-you.app-hook.ts` owns the name and the shape; the app does not depend on that package, so it narrows the value
 * itself, as every taker of an app hook does). `needing()` maps a ferret id to its entry; Agenda's entries also say how many
 * items are on the OWNER's turn (`waitingOnOwner`, the number the agenda line's pill shows) and whether this ferret's chat
 * draws that line (`lineShown`, agenda mode on).
 */
const NEEDS_YOU_HOOK = 'ferrets.needs-you';
interface NeedsYouHook {
  readonly subscribe: (listener: () => void) => () => void;
  readonly watch: () => () => void;
  readonly needing: () => ReadonlyMap<string, { readonly waitingOnOwner?: number; readonly lineShown?: boolean }>;
}
const isNeedsYouHook = (value: unknown): value is NeedsYouHook =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as NeedsYouHook).subscribe === 'function' &&
  typeof (value as NeedsYouHook).watch === 'function' &&
  typeof (value as NeedsYouHook).needing === 'function';
const noSubscription = (): (() => void) => () => undefined;
const nothing = (): number => 0;

/**
 * HOW MANY ASKS WAIT ON THE OWNER IN THIS FERRET: what the closed side column hides. With Agenda mode off the chat draws no
 * agenda line above the composer, so the asks live only in the side tab; the toggle carries the count instead. With the line
 * drawn the toggle says nothing (the same asks would show twice). Only items on the owner's turn count: the pill's number.
 * 0 with no provider (Agenda off or not installed on that machine).
 */
function useWaitingAsks(daemon: string, subject: string): number {
  const hook = useAppHook(daemon, NEEDS_YOU_HOOK);
  const needsYou = isNeedsYouHook(hook) ? hook : undefined;
  useEffect(() => needsYou?.watch(), [needsYou]);
  const read = useCallback(() => {
    const entry = needsYou?.needing().get(subject);
    return entry === undefined || entry.lineShown !== false ? 0 : (entry.waitingOnOwner ?? 0);
  }, [needsYou, subject]);
  return useSyncExternalStore(needsYou?.subscribe ?? noSubscription, read, nothing);
}

const SIDE = 'ferret.side';

export interface SidePaneToggleProps {
  readonly daemon: string;
  /** The ferret whose page this is. */
  readonly subject: string;
  /** The ferret has no terminal pane, so Processes is not one of its panels (the same rule the column uses). */
  readonly paneless?: boolean;
}

export function SidePaneToggle({ daemon, subject, paneless = false }: SidePaneToggleProps) {
  const phone = useLayoutMode() === 'drawer';
  const placed: readonly PanelRef[] = useSlotPanels(SIDE, daemon);
  const open = useSyncExternalStore(sidePaneOpen.subscribe, sidePaneOpen.get, sidePaneOpen.get);
  // Only a CLOSED column hides the asks: open, the agenda tab is on screen and says them itself.
  const waiting = useWaitingAsks(daemon, subject);
  // A page a ferret opened while the column was closed: it stayed behind, and this says so (the same dot the ferrets list shows).
  const opened = usePanelRevealMark(daemon, subject);
  const available = panelsOf(placed, paneless).length > 0;
  if (phone || !available) return null;
  const count = open ? 0 : waiting;
  const newPage = !open && opened;
  const Icon = open ? PanelRightClose : PanelRight;
  return (
    <button
      aria-controls={sideColumnId(subject)}
      aria-expanded={open}
      aria-label={
        open
          ? 'Hide side panels'
          : count === 0
            ? newPage
              ? 'Show side panels, a ferret opened a page'
              : 'Show side panels'
            : `Show side panels, ${count} ${count === 1 ? 'ask waits' : 'asks wait'} on you`
      }
      className="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-control text-muted transition-colors hover:bg-surface-2 hover:text-fg"
      data-side-toggle=""
      data-waiting={count === 0 ? undefined : count}
      onClick={() => sidePaneOpen.set(!open)}
      title={open ? 'Hide side panels' : 'Console, agenda, queue, tasks, terminals, files…'}
      type="button"
    >
      <Icon aria-hidden="true" size={16} />
      {count === 0 ? null : (
        <span aria-hidden="true" className="fy-side-toggle__count" data-side-toggle-count="">
          {count > 99 ? '99+' : count}
        </span>
      )}
      {count !== 0 || !newPage ? null : (
        <span aria-hidden="true" className="fy-side-toggle__count" data-side-toggle-new="">
          New
        </span>
      )}
    </button>
  );
}
