import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { wayShutWords } from '../connect/way-shut.ts';
import { daemonTitle } from '../daemons/daemon-list.ts';
import { useOptionalShell } from './context.tsx';
import { ShellLine } from './views.tsx';
import { useWayShut, useWayShutClaim } from './way-shut.ts';

/** The one sentence a settings page says while its machine is away, whatever the page is (the shell says it, a plugin never words it again). */
export const settingsOfflineWords = (machine: string): string =>
  `${machine} is offline. Settings kept on it can’t be read or changed until it is back.`;

/** The same over any other page that was opened while its machine is away: it holds what this device kept, or nothing. */
export const openedAwayWords = (machine: string): string =>
  `${machine} is offline. This page shows only what this device kept, until it is back.`;

/** What "Look again now" answers when it dialled and the machine is still not there (the words the newer-app page uses for its own Look now). */
/** What the line says from the press until the dial has had its 3 s: it claims no result yet. */
export const LOOKING_WORDS = 'Looking…';
export const LOOKED_WORDS = 'Looked just now: still offline.';

/**
 * How long a machine must be not online, without a break, before a page calls it AWAY. Dialling a machine through the relay often takes
 * longer than a second, on a phone always, so a healthy start must never show the offline line; one number decides it for every page.
 */
export const MACHINE_AWAY_MS = 3_000;
/** How long "Looked just now: still offline." stays under the line. */
const LOOKED_FOR_MS = 6_000;

/**
 * `flag`, but only once it has stood for `ms` without a break. Goes `false` at once.
 */
export function useHeldTrue(flag: boolean, ms: number = MACHINE_AWAY_MS): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!flag) {
      setHeld(false);
      return;
    }
    const timer = setTimeout(() => setHeld(true), ms);
    return () => clearTimeout(timer);
  }, [flag, ms]);
  return flag && held;
}

const noSubscription = (): (() => void) => () => undefined;
const noVersion = (): number => 0;

/** Whether the shell says this machine is online right now; `true` with no shell and for a machine the shell does not know. */
function useMachineOnline(daemon: string): boolean {
  const shell = useOptionalShell();
  const runtime = shell?.runtime;
  useSyncExternalStore(
    runtime?.subscribe ?? noSubscription,
    runtime?.version ?? noVersion,
    runtime?.version ?? noVersion,
  );
  // A test's partial shell may hold no machine list: that is a machine the shell does not know, so never away.
  if (runtime === undefined || runtime.daemons?.get(daemon) === undefined) return true;
  return runtime.online(daemon);
}

/**
 * THE ONE QUESTION EVERY SETTINGS PAGE ASKS: is this machine AWAY? It is, once it has been not online for {@link MACHINE_AWAY_MS}
 * without a break (on opening and after a drop alike); until then the page's own loader stands. `onBack` runs on the step from away
 * to back, so a page re-reads BEHIND what stands there (what was read is never wiped by a short drop).
 */
export function useMachineAway(daemon: string, onBack?: () => void): boolean {
  const away = useHeldTrue(!useMachineOnline(daemon));
  const was = useRef(false);
  const back = useRef(onBack);
  back.current = onBack;
  useEffect(() => {
    if (was.current && !away) back.current?.();
    was.current = away;
  }, [away]);
  return away;
}

/**
 * THE ONE LINE OVER A SETTINGS PAGE WHILE ITS MACHINE IS AWAY, so a page that waits on the machine (or ends in an error of its
 * own) is never a heading alone with no word why. It leaves by itself when the machine is back; it holds nothing, so nothing
 * typed is lost. "Look again now" dials the machine now and always answers: when nothing changed it says so.
 *
 * WHEN THE WAY THIS DEVICE CHOSE GETS NO ANSWER (`daemon` given, Connections says so: `connect/way-shut.ts`) the machine is not
 * said to be offline, for it may be on: the line says what this device can say, and its first press tries another way. After
 * that press it says "Trying…" until there is an answer, and when that gets none either it says what it always said.
 */
export function SettingsOfflineLine({
  machine,
  daemon,
  onLookAgain,
  words = settingsOfflineWords,
  shutTail = '',
}: {
  readonly machine: string;
  /** Which machine this is, so the line can ask whether only the chosen way is in trouble. */
  readonly daemon?: string;
  readonly onLookAgain: () => void;
  /** The sentence, when the line stands where it is not a settings page (the ferret list says what it cannot read). */
  readonly words?: (machine: string) => string;
  /** What the page adds to the way-chosen sentence about itself (the ferret list: "Its ferrets show when it answers."). */
  readonly shutTail?: string;
}) {
  const way = useWayShut(daemon);
  useWayShutClaim(daemon, way !== undefined);
  // After a press: "Looking…" for the 3 s every dial gets; only if the machine is still away then, "Looked just now: still offline."
  // for a while. A machine that is back takes the whole line away, so nothing of this is left.
  const [phase, setPhase] = useState<'idle' | 'looking' | 'still'>('idle');
  useEffect(() => {
    if (phase === 'idle') return;
    const timer = setTimeout(
      () => setPhase(phase === 'looking' ? 'still' : 'idle'),
      phase === 'looking' ? MACHINE_AWAY_MS : LOOKED_FOR_MS,
    );
    return () => clearTimeout(timer);
  }, [phase]);
  const press = useCallback(() => {
    // Not `disabled`: a disabled button drops the keyboard focus for good; this one keeps it and ignores a second press.
    if (phase === 'looking') return;
    onLookAgain();
    setPhase('looking');
  }, [onLookAgain, phase]);
  return (
    <div className="fy-settings-offline" data-settings-offline="">
      <ShellLine tone="warn">{way === undefined ? words(machine) : wayShutWords(machine, way, shutTail)}</ShellLine>
      {way?.act === undefined ? null : (
        <button type="button" className="kt-btn" data-variant="primary" data-way-shut-act="" onClick={way.act.run}>
          {way.act.label}
        </button>
      )}
      <button
        type="button"
        className="kt-btn"
        data-settings-look-again=""
        aria-disabled={phase === 'looking' ? true : undefined}
        aria-busy={phase === 'looking' ? true : undefined}
        onClick={press}
      >
        Look again now
      </button>
      {phase === 'idle' ? null : (
        <p className="fy-shell-line" role="status" data-settings-looked="">
          {phase === 'looking' ? LOOKING_WORDS : LOOKED_WORDS}
        </p>
      )}
    </div>
  );
}

/**
 * For a page the shell does NOT cover: an "Only this browser" page that still reads the machine (the shell draws its line over
 * machine pages only). The same words and the same way out, drawn by the page itself; nothing while the machine is not away or
 * when there is no shell.
 */
export function MachineOfflineLine({
  daemon,
  away,
  words,
  shutTail,
}: {
  readonly daemon: string;
  readonly away: boolean;
  readonly words?: (machine: string) => string;
  /** What this page adds to the sentence said when only the chosen way gets no answer. */
  readonly shutTail?: string;
}) {
  const shell = useOptionalShell();
  const paired = shell?.runtime.daemons.get(daemon);
  if (!away || shell === null || paired === undefined) return null;
  return (
    <SettingsOfflineLine
      machine={daemonTitle(paired)}
      daemon={daemon}
      onLookAgain={() => shell.runtime.retryReads()}
      {...(words === undefined ? {} : { words })}
      {...(shutTail === undefined ? {} : { shutTail })}
    />
  );
}

/**
 * {@link useMachineAway} for a page that keeps its read in a child: `away`, and a number that goes up on each step from away to back
 * (the child re-reads behind what it shows when it changes).
 */
export function useMachineBack(daemon: string): { readonly away: boolean; readonly back: number } {
  const [back, setBack] = useState(0);
  const away = useMachineAway(daemon, () => setBack(count => count + 1));
  return { away, back };
}
