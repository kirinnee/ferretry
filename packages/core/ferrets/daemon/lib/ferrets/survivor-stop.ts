/**
 * THE SURVIVOR STOP (`FerretsApi.endSurvivor`): "end the pane of a ferret whose stop FINISHED, but whose pane is still there".
 *
 * A stop settles the record `stopped` and drops its pane handle, so nothing in the registry can say the pane lived on. The
 * caller keeps the launch it saw (`ferret.stop_intent`'s `launch`: the pane handle) and asks here, on the ferret's own
 * mutation queue, so nothing queued ahead (a resume, a restart) can complete between the look and the act.
 *
 * - the ferret is gone, lives on another machine, or has no runner reading: `gone` (nothing here to end; a runner that
 *   cannot answer rejects, and nothing is touched);
 * - the ferret is LIVE (a resume or restart made it a new life): `moved`, nothing touched;
 * - the pane is not alive FOR THIS FERRET (`Runner.alive` is given the ferret: a pane id another ferret now holds reads as
 *   gone): `gone` when the runner PROVES the ferret's session absent (`Runner.gone`), else `unknown` (an unreadable pane
 *   proves nothing);
 * - `confirm` answers anything but `true`, throws, or does not answer before Ferrets' deadline: `declined`, nothing touched;
 * - otherwise the runner stops THAT pane for THAT ferret (`Runner.stop` refuses a pane that is another ferret's) and the
 *   pane is read once more: `stopped` or `survived`. `beforeKill`, when given, is the caller's LAST look: it travels INTO the
 *   runner, which asks it after its own proof and preparation, immediately before the first destructive command, and a
 *   no, a throw or a late answer there leaves the pane untouched and answers `declined`.
 *
 * It writes no cause and changes no record: the stop the owner or a lead asked for already left its own cause line, which
 * nothing here can weaken, and nothing is started or resumed.
 */

import type { FerretId, FerretSummary, Runner, RunnerHandle, SurvivorOutcome } from '../../../contract/index.ts';

/** What the survivor stop needs of the Ferrets service. */
export interface SurvivorStopHost {
  exclusive<T>(ferret: FerretId, work: () => Promise<T>): Promise<T>;
  get(ferret: FerretId): Promise<FerretSummary | undefined>;
  /** The runner that serves this ferret's pane, or `undefined` when none is on. */
  runner(ferret: FerretId): Runner | undefined;
  /** The answer, or `late` once Ferrets' deadline passes; a later answer is dropped. */
  withinDeadline<T>(answer: Promise<T>, late: T): Promise<T>;
  /** Writes the one journal line; best effort. */
  history(ferret: FerretId, type: string, data: Readonly<Record<string, unknown>>): Promise<void>;
}

/** The caller's own check: only a literal `true` is a yes, and a throw is a no. */
async function confirmed(confirm: () => Promise<boolean>): Promise<boolean> {
  try {
    return (await confirm()) === true;
  } catch {
    return false;
  }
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

export async function endSurvivor(
  host: SurvivorStopHost,
  ferret: FerretId,
  launch: string,
  reason: string,
  confirm?: () => Promise<boolean>,
  beforeKill?: () => Promise<boolean>,
): Promise<SurvivorOutcome> {
  return await host.exclusive(ferret, async () => {
    const found = await host.get(ferret);
    if (found === undefined) return 'gone';
    if (found.state !== 'stopped') return 'moved';
    const runner = host.runner(ferret);
    if (runner === undefined) return 'gone';
    const handle = launch as RunnerHandle;
    if (!(await runner.alive(handle, ferret))) return (await provenGone(runner, ferret)) ? 'gone' : 'unknown';
    if (confirm !== undefined && !(await host.withinDeadline(confirmed(confirm), false))) return 'declined';
    let refused = false;
    // The last look goes INTO the runner, bounded as `confirm` is: a late answer is a no.
    const lastLook =
      beforeKill === undefined
        ? undefined
        : async (): Promise<boolean> => {
            const cleared = await host.withinDeadline(confirmed(beforeKill), false);
            if (!cleared) refused = true;
            return cleared;
          };
    try {
      await runner.stop(handle, 'now', ferret, lastLook === undefined ? undefined : { beforeKill: lastLook });
    } catch (error) {
      // The runner aborted before any destructive command: nothing was ended.
      if (refused) return 'declined';
      throw error;
    }
    const survived = await runner.alive(handle, ferret).catch(() => true);
    await host
      .history(ferret, survived ? 'session.survivor_survived' : 'session.survivor_stopped', { reason })
      .catch(() => undefined);
    return survived ? 'survived' : 'stopped';
  });
}
