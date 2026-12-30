import { type MouseEvent, type SyntheticEvent, useCallback, useEffect, useRef, useState } from 'react';
import { type PairedDaemon, daemonTitle } from '../daemons/daemon-list.ts';
import { MACHINE_AWAY_MS, SettingsOfflineLine, useHeldTrue } from './settings-offline-line.tsx';
import { type SettingsScope, scopeOf } from './settings-tab.ts';
import { ShellLine } from './views.tsx';

/** What the line says when the machine is back but the page was opened while it was away and something was done in it. */
const settingsBackWords = (machine: string): string => `${machine} is back. This page was opened while it was away.`;

/** A click counts as "opened or chosen something" only on what opens or chooses: a tab, a disclosure, a field, a label. */
const OPENS = 'summary,[role=tab],[aria-expanded],select,input,textarea,label,[contenteditable]';

/**
 * A MACHINE PAGE OPENED WHILE ITS MACHINE WAS AWAY READS AGAIN WHEN THE MACHINE IS BACK. Such a page read once, got no answer or an
 * error, and most pages have no way to ask again (38 of 58 tabs stayed on "The connection to the machine closed."). Once the machine
 * is back the page is mounted anew (at each return, until the machine stayed 3 s): `round` goes up and the shell puts it in the page's key. Never for a page opened while the
 * machine was online (a drop later leaves it standing: `useMachineAway` and the pages' own reads keep it). Never over something done
 * in the page (typed, chosen, opened): then `ask` is true and the shell says so in one line with one button, `readAgain`.
 *
 * `touch` goes on the page's section and notes a doing inside the page; the shell's own lines do not count, nor does a Tab key.
 */
export function useReopenedPage(
  daemon: string,
  active: { readonly plugin: string; readonly id: string; readonly scope?: SettingsScope } | undefined,
  online: boolean,
) {
  // A machine page of an away machine: the shell's one line stands once the machine has been gone a moment (`shell.css` hides the loaders under it).
  const away = useHeldTrue(!online && active !== undefined && scopeOf(active) !== 'device');
  const pageKey = active === undefined || scopeOf(active) === 'device' ? '' : `${daemon}/${active.plugin}/${active.id}`;
  const state = useRef<{ page: string; openedAway: boolean; shown: boolean; touched: boolean } | null>(null);
  const [round, setRound] = useState(0);
  const [asked, setAsked] = useState<string | undefined>(undefined);
  if (state.current === null || state.current.page !== pageKey) {
    // Another page (or this one again after another): nothing of the last one is asked, and what happened there is not this page's.
    state.current = { page: pageKey, openedAway: !online, shown: away, touched: false };
    if (asked !== undefined) setAsked(undefined);
  }
  useEffect(() => {
    // The away line was REALLY shown for this page (the held 3 s): a healthy start, still dialling, is never "opened while away".
    if (away && state.current !== null) state.current.shown = true;
  }, [away]);
  useEffect(() => {
    const now = state.current;
    if (!online || now === null || now.page === '') return;
    // Opened away AND the line was shown: every return of the machine mounts the page anew (or asks, if something was done in it),
    // until the machine has been there for a whole MACHINE_AWAY_MS without a break; a return that fails again heals at the next one.
    if (now.openedAway && now.shown) {
      if (now.touched) setAsked(now.page);
      else setRound(count => count + 1);
    }
    const stable = setTimeout(() => {
      if (state.current === now) {
        now.openedAway = false;
        now.shown = false;
      }
    }, MACHINE_AWAY_MS);
    return () => clearTimeout(stable);
  }, [online]);
  const readAgain = useCallback(() => {
    if (state.current !== null) state.current.touched = false;
    setAsked(undefined);
    setRound(count => count + 1);
  }, []);
  const note = useCallback((event: SyntheticEvent) => {
    const target = event.target as Element | null;
    if (target?.closest?.('[data-settings-offline],[data-settings-back]') != null) return;
    if (event.type === 'keydown' && (event as unknown as { key?: string }).key === 'Tab') return;
    if (event.type === 'click' && target?.closest?.(OPENS) == null) return;
    if (state.current !== null && state.current.page !== '') state.current.touched = true;
  }, []);
  return {
    away,
    round,
    ask: asked === pageKey,
    readAgain,
    touch: { onInputCapture: note, onChangeCapture: note, onKeyDownCapture: note, onClickCapture: note },
  };
}

/** The line over a page that was opened while the machine was away, was touched, and whose machine is back: one button. */
function SettingsBackLine({ machine, onRead }: { readonly machine: string; readonly onRead: () => void }) {
  // The button leaves with the line: the focus goes to the page's section, not to the body.
  const press = (event: MouseEvent<HTMLButtonElement>) => {
    event.currentTarget.closest<HTMLElement>('.fy-settings-page')?.focus({ preventScroll: true });
    onRead();
  };
  return (
    <div className="fy-settings-offline" data-settings-back="">
      <ShellLine>{settingsBackWords(machine)}</ShellLine>
      <button type="button" className="kt-btn" data-settings-read-again="" onClick={press}>
        Read again
      </button>
    </div>
  );
}

/** The shell's lines over a machine page: "away" while the machine is not there, and "back" when a touched page needs one press. */
export function SettingsLines({
  paired,
  away,
  back,
  retry,
}: {
  readonly paired: PairedDaemon | undefined;
  readonly away: boolean;
  readonly back: { readonly ask: boolean; readonly readAgain: () => void };
  readonly retry: () => void;
}) {
  if (paired === undefined) return null;
  const machine = daemonTitle(paired);
  return (
    <>
      {away ? <SettingsOfflineLine machine={machine} daemon={paired.daemon} onLookAgain={retry} /> : null}
      {back.ask && !away ? <SettingsBackLine machine={machine} onRead={back.readAgain} /> : null}
    </>
  );
}

/** What `PluginView` is given for a settings tab. */
export const settingsViewOf = (daemon: string, tab: { readonly plugin: string; readonly id: string }) =>
  ({ daemon, plugin: tab.plugin, section: 'settings', id: tab.id, props: {} }) as const;
