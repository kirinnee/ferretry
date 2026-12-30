import { useEffect, useRef, useState } from 'react';
import { type WayShut, wayShutWords } from '../connect/way-shut.ts';
import { daemonTitle, type PairedDaemon } from '../daemons/daemon-list.ts';
import { distinctDaemonName } from '../daemons/machine-names.ts';
import { daemonHomeHref, HOME_HREF } from '../router/routes.ts';
import { useRouter } from '../router/router.tsx';
import { useRuntimeVersion, useShell } from './context.tsx';
import { PAIR_SCREEN } from './first-run.ts';
import { Link } from './link.tsx';
import { sinceWords } from './quiet.ts';
import type { ShellRuntime } from './runtime.ts';
import { useIsAwayForUpdate } from './update-away.ts';
import { useWayShut, useWayShutClaim } from './way-shut.ts';
import './dead-computer.css';

/**
 * A COMPUTER THAT DOES NOT ANSWER NEVER BLOCKS THE APP (owner, Dec 25: "the app should not be blocked when the only daemon
 * doesn't work. it should give us route to remove it (go to settings and remove it). it should allow us to see other daemon, or
 * pair other daemons"). Three ways on, the same on every page that says a computer is gone:
 *
 *  1. **Try again** - ask that computer once more;
 *  2. **Choose another computer** (a living one opens at once) or **Pair another computer**;
 *  3. **Remove this computer** - asked ONCE, and says plainly what it does: this device forgets it; the computer itself is
 *     untouched and still lists this device until it is removed there.
 *
 * Used by the full stop page (`machine-stop-page.tsx`), the thin bar over a page that keeps what it had drawn
 * ({@link DeadComputerBar}) and Settings' list of every computer ({@link ComputersList}). Removing needs nothing from the dead
 * computer: it is this device's own record and key.
 */

export type ComputerState =
  | { readonly kind: 'answering' }
  | { readonly kind: 'connecting' }
  /** Past the grace without an answer; `since` is when the silence began (epoch ms). */
  | { readonly kind: 'silent'; readonly since: number }
  /** It answered, and refused this device (`4403`). */
  | { readonly kind: 'refused' }
  /** Something else answers at its address (reinstalled or replaced). */
  | { readonly kind: 'replaced' };

/** What one paired computer is doing now, for a list row and for the choice of a living one. Opens its connection on first ask. */
export function computerStateOf(runtime: ShellRuntime, daemon: string): ComputerState {
  runtime.connection(daemon);
  if (runtime.isReplaced(daemon)) return { kind: 'replaced' };
  if (runtime.isRefused(daemon)) return { kind: 'refused' };
  const quiet = runtime.quiet(daemon);
  if (quiet === undefined) return { kind: 'answering' };
  return quiet.long ? { kind: 'silent', since: quiet.since } : { kind: 'connecting' };
}

/** The state in words a person reads in a list. */
export function stateWords(state: ComputerState, now: number): string {
  switch (state.kind) {
    case 'answering':
      return 'Answering';
    case 'connecting':
      return 'Connecting…';
    case 'silent':
      return `Not answering since ${sinceWords(state.since, now)}`;
    case 'refused':
      return 'Turned this device away';
    case 'replaced':
      return 'Reinstalled or replaced';
  }
}

/** The one line a stop or the bar says about a computer: which one, and since when. */
export function silentLine(machine: string, since: number, now: number): string {
  return `${machine} has not answered since ${sinceWords(since, now)}.`;
}

/** What a list row says when only the way this device chose gets no answer: short, true, and never "gone". */
export const wayShutStateWords = (way: WayShut): string =>
  way.trying === undefined ? `No answer over “${way.choice}”. It may be on.` : `Trying ${way.trying}…`;

/** What Remove says before it does anything: said once, and plain. */
export const removeConsequence = (machine: string): string =>
  `This device forgets ${machine}. Messages and answers that were not sent to ${machine} yet, and drafts for it, are deleted here. ${machine} itself is not changed: it still lists this device until you remove it there.`;

/** A living computer other than `daemon`, if any: the one the app offers when the one it was on is gone. */
export function livingOther(runtime: ShellRuntime, daemon: string | undefined): PairedDaemon | undefined {
  return runtime.daemons
    .snapshot()
    .daemons.filter(paired => paired.daemon !== daemon)
    .find(paired => computerStateOf(runtime, paired.daemon).kind === 'answering');
}

/** Removes a computer from this device and goes where a person can carry on: a living one, else the start page (which pairs). */
function useRemoveComputer(): (daemon: string) => void {
  const { runtime } = useShell();
  const router = useRouter();
  return daemon => {
    const next = livingOther(runtime, daemon);
    runtime.daemons.remove(daemon);
    if (next !== undefined) runtime.daemons.select(next.daemon);
    router.navigate(next === undefined ? HOME_HREF : daemonHomeHref(next.daemon), { replace: true });
  };
}

/** The question "Remove X?", asked once, with Cancel focused. `onConfirm` is the only thing that removes. */
function RemoveAsk({
  machine,
  onConfirm,
  onCancel,
}: {
  readonly machine: string;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}) {
  const cancel = useRef<HTMLButtonElement>(null);
  useEffect(() => cancel.current?.focus(), []);
  return (
    <section
      className="fy-dead__ask"
      aria-label={`Remove ${machine}?`}
      data-remove-ask=""
      onKeyDown={event => {
        if (event.key === 'Escape') onCancel();
      }}
    >
      <p className="fy-dead__asktext">{`Remove ${machine} from this device?`}</p>
      <p className="fy-dead__asktext fy-dead__asktext--soft">{removeConsequence(machine)}</p>
      <div className="fy-dead__row">
        <button ref={cancel} type="button" className="kt-btn" data-remove-cancel="" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="kt-btn" data-variant="danger" data-remove-confirm="" onClick={onConfirm}>
          Remove
        </button>
      </div>
    </section>
  );
}

/** Where "pair another computer" goes: Access's pair screen, or the start page when none is installed. */
function usePairHref(): string {
  const { views, routes } = useShell();
  const pair = views.screens.get(PAIR_SCREEN);
  return pair === undefined ? HOME_HREF : routes.href(pair, {});
}

/**
 * THE WAYS ON for one computer that does not answer. When only the way this device chose gets no answer (`connect/way-shut.ts`),
 * the press that tries another way ("Back to Relay") stands FIRST, before every way that gives the computer up.
 *
 * (The three:) `again` is what Try again does (a reload on a stop page, a fresh ask on
 * the bar, which keeps the page); `showTry` is off where the page already carries its own main button for it.
 */
export function DeadWays({
  daemon,
  machine,
  again,
  showTry = true,
}: {
  readonly daemon: string;
  readonly machine: string;
  readonly again: () => void;
  readonly showTry?: boolean;
}) {
  const { runtime } = useShell();
  useRuntimeVersion(runtime);
  const router = useRouter();
  const pairHref = usePairHref();
  const remove = useRemoveComputer();
  const way = useWayShut(daemon);
  const [asking, setAsking] = useState(false);
  const others = runtime.daemons.snapshot().daemons.filter(paired => paired.daemon !== daemon);
  const living = livingOther(runtime, daemon);
  const choose = (): void => {
    if (living !== undefined) {
      runtime.daemons.select(living.daemon);
      router.navigate(daemonHomeHref(living.daemon));
    } else router.navigate(HOME_HREF);
  };
  return (
    <div className="fy-dead__ways" data-dead-ways="">
      <div className="fy-dead__row">
        {way?.act === undefined ? null : (
          <button type="button" className="kt-btn" data-variant="primary" data-way-shut-act="" onClick={way.act.run}>
            {way.act.label}
          </button>
        )}
        {showTry ? (
          <button type="button" className="kt-btn" data-dead-try="" onClick={again}>
            Try again
          </button>
        ) : null}
        {others.length === 0 ? null : (
          <button type="button" className="kt-btn" data-dead-choose="" onClick={choose}>
            {living === undefined
              ? 'Choose another computer'
              : `Open ${distinctDaemonName(living, runtime.daemons.snapshot().daemons)}`}
          </button>
        )}
        <Link to={pairHref} className="kt-btn">
          Pair another computer
        </Link>
        <button type="button" className="kt-btn" data-dead-remove="" disabled={asking} onClick={() => setAsking(true)}>
          Remove this computer
        </button>
      </div>
      {asking ? (
        <RemoveAsk machine={machine} onConfirm={() => remove(daemon)} onCancel={() => setAsking(false)} />
      ) : null}
    </div>
  );
}

/**
 * THE THIN BAR over a page that still shows what it had (an open chat, a remembered home): the one line, since when, and the
 * three ways on. It takes no space from the page and never replaces it, so what was loaded stays on screen. Drawn by the frame for
 * the computer of the route once it has been silent past the grace; gone the moment it answers.
 */
export function DeadComputerBar({ daemon }: { readonly daemon: string }) {
  const { runtime } = useShell();
  useRuntimeVersion(runtime);
  const paired = runtime.daemons.get(daemon);
  const state = paired === undefined ? undefined : computerStateOf(runtime, daemon);
  const isUpdating = useIsAwayForUpdate(daemon);
  const way = useWayShut(daemon);
  const drawn = !isUpdating && paired !== undefined && state?.kind === 'silent';
  useWayShutClaim(daemon, drawn && way !== undefined);
  if (!drawn || paired === undefined || state === undefined || state.kind !== 'silent') return null;
  const machine = distinctDaemonName(paired, runtime.daemons.snapshot().daemons);
  return (
    <div className="fy-dead__bar" role="status" data-dead-bar="">
      <p className="fy-dead__line">
        {way === undefined ? silentLine(machine, state.since, Date.now()) : wayShutWords(machine, way)}
      </p>
      <DeadWays daemon={daemon} machine={machine} again={() => runtime.tryAgain(daemon)} />
    </div>
  );
}

/** One computer's state and its press, in Settings' list: the same truth as the bar, in the row's own short words. */
function ComputerState({ daemon, state }: { readonly daemon: string; readonly state: ComputerState }) {
  const way = useWayShut(daemon);
  const shut = way !== undefined && state.kind === 'silent';
  useWayShutClaim(daemon, shut);
  return (
    <>
      <span className="fy-dead__state" data-way-shut={shut ? '' : undefined}>
        {shut ? wayShutStateWords(way) : stateWords(state, Date.now())}
      </span>
      {shut && way.act !== undefined ? (
        <button type="button" className="kt-btn" data-variant="primary" data-way-shut-act="" onClick={way.act.run}>
          {way.act.label}
        </button>
      ) : null}
    </>
  );
}

/**
 * EVERY COMPUTER THIS DEVICE KNOWS, with its state and a Remove, for Settings. It needs no computer to answer: the list and the
 * removal are this device's own, so it stands when every computer is dead.
 */
export function ComputersList() {
  const { runtime } = useShell();
  useRuntimeVersion(runtime);
  const pairHref = usePairHref();
  const remove = useRemoveComputer();
  const [asking, setAsking] = useState<string | undefined>(undefined);
  const daemons = runtime.daemons.snapshot().daemons;
  return (
    <section className="fy-dead__list" aria-label="Computers" data-computers="">
      <h3 className="fy-dead__listhead">Computers</h3>
      {daemons.length === 0 ? <p className="fy-dead__asktext">No computer is paired with this device.</p> : null}
      <ul className="fy-dead__rows">
        {daemons.map(paired => {
          const machine = distinctDaemonName(paired, daemons);
          const state = computerStateOf(runtime, paired.daemon);
          return (
            <li key={paired.daemon} className="fy-dead__item" data-computer={paired.daemon} data-state={state.kind}>
              <div className="fy-dead__itemrow">
                <span className="fy-dead__name">{daemonTitle(paired)}</span>
                <ComputerState daemon={paired.daemon} state={state} />
                <span className="fy-dead__itemacts">
                  <Link to={daemonHomeHref(paired.daemon)}>Open</Link>
                  <button
                    type="button"
                    className="kt-btn"
                    data-computer-remove=""
                    disabled={asking === paired.daemon}
                    onClick={() => setAsking(paired.daemon)}
                  >
                    {`Remove ${machine}`}
                  </button>
                </span>
              </div>
              {asking === paired.daemon ? (
                <RemoveAsk
                  machine={machine}
                  onConfirm={() => {
                    setAsking(undefined);
                    remove(paired.daemon);
                  }}
                  onCancel={() => setAsking(undefined)}
                />
              ) : null}
            </li>
          );
        })}
      </ul>
      <p className="fy-dead__asktext">
        <Link to={pairHref}>Pair another computer</Link>
      </p>
    </section>
  );
}
