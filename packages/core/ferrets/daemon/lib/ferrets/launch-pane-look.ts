/**
 * THE PANE LOOK (`FerretsApi.paneLook`): "is the pane a FINISHED stop was of still alive?" A READ, and nothing else.
 *
 * A stop settles the record `stopped` and drops its pane handle, so nothing in the registry can say the pane lived on. The
 * caller keeps the launch it saw (`ferret.stop_intent`'s `launch`: the pane handle) and asks here. Nothing is ever stopped,
 * signalled, killed, started or written: the Warden does not end a finished stop's pane by itself (a person may start viewing it
 * between the last read and the act; the cure is Terminals' claim, a declared gap).
 *
 * - `alive`: the runner says THAT pane is alive FOR THIS FERRET (`Runner.alive` is given the ferret: a pane id another ferret now
 *   holds reads as not alive);
 * - `gone`: ONLY on positive proof: the pane is not alive for this ferret AND the runner PROVES the ferret's session absent
 *   (`Runner.gone`);
 * - `unknown`: everything else: a runner that is not tmux (its `gone` can reap, a read must never), no such ferret, a ferret that is live again (a new life), no runner on, a runner that cannot
 *   prove absence, an unreadable or refused read, a throw, a read that does not answer before Ferrets' deadline. It is NOT an
 *   answer that the pane ended.
 */

import type {
  FerretId,
  FerretSummary,
  PaneLookOutcome,
  Runner,
  RunnerHandle,
  RunnerKey,
} from '../../../contract/index.ts';

/** The one runner kind whose `alive` and `gone` are read-only (tmux `has-session` / `display-message`). */
const TMUX_RUNNER: RunnerKey = 'tmux';

/** What the pane look needs of the Ferrets service. */
export interface PaneLookHost {
  get(ferret: FerretId): Promise<FerretSummary | undefined>;
  /** The runner that serves this ferret's pane, or `undefined` when none is on. */
  runner(ferret: FerretId): Runner | undefined;
  /** The answer, or `late` once Ferrets' deadline passes; a later answer is dropped. */
  withinDeadline<T>(answer: Promise<T>, late: T): Promise<T>;
}

/** Absence is an answer only when the runner proves it; a runner that cannot prove it, or whose proof fails, proves nothing. */
async function provenGone(runner: Runner, ferret: FerretId): Promise<boolean> {
  if (runner.gone === undefined) return false;
  try {
    return (await runner.gone(ferret)) === true;
  } catch {
    return false;
  }
}

async function look(host: PaneLookHost, ferret: FerretId, launch: string): Promise<PaneLookOutcome> {
  try {
    const found = await host.get(ferret);
    if (found === undefined || found.state !== 'stopped') return 'unknown';
    const runner = host.runner(ferret);
    if (runner === undefined) return 'unknown';
    // A READ NEVER REAPS. ACP's `gone()` runs its first reap (it can SIGKILL a recorded process group and drop its ledger row), so
    // only the tmux runner, whose `alive` and `gone` are `has-session` / `display-message`, is ever asked. Any other kind is not provable here.
    if (runner.key !== TMUX_RUNNER) return 'unknown';
    if (await runner.alive(launch as RunnerHandle, ferret)) return 'alive';
    return (await provenGone(runner, ferret)) ? 'gone' : 'unknown';
  } catch {
    return 'unknown';
  }
}

export async function paneLook(host: PaneLookHost, ferret: FerretId, launch: string): Promise<PaneLookOutcome> {
  return await host.withinDeadline(look(host, ferret, launch), 'unknown');
}
