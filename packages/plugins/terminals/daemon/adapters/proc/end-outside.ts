/**
 * End-outside, wired to the real computer: the real `/proc`, the real TERM, this daemon's own identity, Ferrets' own reads and
 * conditional stop, and Asks. The judging is all in `lib/end-outside`; this file only hands it its seams.
 *
 * What a process is to a RUNNING ferret is read from the process table (its own pane is the process under a tmux outside its slice;
 * any other process of a harness or terminal scope is its program; anything else is `unplaced` and never signalled): nothing from the
 * registry decides a role. The registry says only whether a ferret has ended, and for at least ten minutes.
 */
import type { FerretsApi } from '@ferretry/core-ferrets/contract';
import type { DaemonContext } from '@ferretry/kernel/manifest';
import { instantFromEpochMs, milliseconds } from '@ferretry/std';
import type manifest from '../../../manifest.ts';
import { CleanUpChanged } from '../../../contract/index.ts';
import { EndAsksAdapter } from '../../lib/end-outside/asks.ts';
import type { AuditDraft } from '@ferretry/core-gate/contract';
import { CleanUpPasses, type Parent, type PassLineage } from '../../lib/end-outside/pass.ts';
import { CleanUpPassService } from '../../lib/end-outside/pass-service.ts';
import { endOutsideRouteHandlers, passRouteHandlers } from '../../lib/end-outside/routes.ts';
import { EndOutsideService } from '../../lib/end-outside/service.ts';
import { type ProcSource, readProcFacts } from '../../lib/end-outside/proc-facts.ts';
import { ferretStateOf, type WhoseContext } from '../../lib/end-outside/whose.ts';
import { hostPid, hostUserId, readText, signalProcess } from '../host/fs.ts';
import { fsProcSource } from './fs-proc-source.ts';

const MAX_PARENTS = 64;
/** The kernel counts a process's start in clock ticks: 100 a second on every Linux this runs on. */
const TICKS_PER_SECOND = 100;
/** How long, in ALL, a request waits for the polite stops of whole ferrets: after it the look that follows says what is still there. */
const STOP_BUDGET_MS = 5_000;

/**
 * This daemon and EVERY parent of it up to 1, by number AND start, read afresh each time (a restart or a move changes them). A read
 * that fails, or a chain that does not reach 1, THROWS: a short chain would leave this daemon (and a dev daemon that shows as `bun`)
 * out of the protected set, and nothing is then asked or ended.
 */
export async function selfChain(
  source: ProcSource,
  self: number = hostPid,
): Promise<readonly { readonly pid: number; readonly start: string }[]> {
  const chain: { readonly pid: number; readonly start: string }[] = [];
  for (let pid = self; pid > 1; ) {
    if (chain.length >= MAX_PARENTS || chain.some(own => own.pid === pid))
      throw new Error("the daemon's own chain of parents could not be followed to the end");
    const facts = await readProcFacts(source, pid);
    if (facts === undefined) throw new Error('a process the daemon stands under could not be read');
    chain.push({ pid: facts.pid, start: facts.start });
    pid = facts.ppid;
  }
  return chain;
}

/** The machine's boot time in seconds, read once; a failed read is tried again next time and never guessed. */
export function bootSecondsReader(read: () => Promise<string>): () => Promise<number> {
  let held: Promise<number> | undefined;
  return async () => {
    held ??= read().then(text => {
      const match = /^btime\s+(\d+)/mu.exec(text);
      if (match?.[1] === undefined) throw new Error('the boot time is not in /proc/stat');
      return Number(match[1]);
    });
    try {
      return await held;
    } catch (error) {
      held = undefined;
      throw error;
    }
  };
}

export function buildEndOutside(ctx: DaemonContext<typeof manifest>) {
  const { kernel } = ctx;
  const ferrets: FerretsApi = ctx.needs.ferrets;
  const log = kernel.log.child('end-outside');
  const source = fsProcSource();
  const bootSeconds = bootSecondsReader(async () => await readText('/proc/stat'));

  const whoseContext: WhoseContext = {
    // Where the daemon itself stands: a terminal server it started and has not moved yet is in that group.
    daemonGroup: async () => (await readProcFacts(source, hostPid))?.cgroup,
    stateOf: async ferret => {
      const summary = await ferrets.get(ferret as never);
      const purged = summary === undefined ? await ferrets.purgeDone?.(ferret as never) : undefined;
      return ferretStateOf(summary, purged, kernel.clock.nowMs());
    },
    // A Ferrets that offers no such read leaves only the ten minutes.
    ...(ferrets.holdsStart === undefined
      ? {}
      : { holdsStart: async (ferret: string) => await ferrets.holdsStart?.(ferret as never) }),
  };

  /**
   * A ferret's NAME for a person: letters, digits, spaces, dots, dashes and apostrophes only (so no word of it is Markdown or a
   * reference), one line, at most 80 characters. A ferret with no name is said to have none, never shown by an id.
   */
  const nameOf = async (ferret: string): Promise<string> => {
    let summary: Awaited<ReturnType<FerretsApi['get']>>;
    try {
      summary = await ferrets.get(ferret as never);
    } catch {
      return 'A ferret whose name could not be read';
    }
    if (summary === undefined || summary.unnamed === true) return 'A ferret with no name';
    const plain = summary.name
      // A dot stays only between two digits (a version): "www.example.test" would be a link in the Agenda item.
      .replace(/(?<!\d)\.|\.(?!\d)/gu, ' ')
      .replace(/[^\p{L}\p{N} .'-]/gu, ' ')
      .replace(/\s+/gu, ' ')
      .trim()
      .slice(0, 80);
    return plain === '' ? 'A ferret with no name' : plain;
  };

  const audit = {
    // The Security log (Gate): the line before anything is raised, ended or given is appended now, or the act does not happen.
    now: async (draft: AuditDraft) => {
      if (!(await ctx.needs.gate.auditNow(draft))) throw new Error('the audit line was not appended');
    },
    later: async (draft: AuditDraft) => await ctx.needs.gate.audit(draft),
  };
  const warn = (message: string, fields?: Readonly<Record<string, string | number>>) => log.warn(message, fields);

  // Who started a ferret, read from Ferrets: a ferret with no parent was started by a person (or the machine); one that cannot be read is
  // UNKNOWN, never "a person".
  const lineage: PassLineage = {
    parentOf: async ferret => {
      const summary = await ferrets.get(ferret as never).catch(() => undefined);
      if (summary === undefined) return { kind: 'unknown' } satisfies Parent;
      return summary.parent === undefined
        ? ({ kind: 'person' } satisfies Parent)
        : { kind: 'ferret', ferret: summary.parent };
    },
    runs: async ferret => {
      try {
        const summary = await ferrets.get(ferret as never);
        return summary === undefined ? false : summary.state !== 'stopped';
      } catch {
        return undefined;
      }
    },
    // A list that cannot be read is NOT zero: the tick must say it could not be read.
    othersRunning: async except => {
      try {
        return (await ferrets.list({ live: true })).filter(summary => summary.id !== except).length;
      } catch {
        return undefined;
      }
    },
  };
  const passes = new CleanUpPasses(
    lineage,
    { wallMs: () => kernel.clock.nowMs(), monoMs: () => performance.now() },
    ferret => kernel.events.publish(CleanUpChanged, { ferret }),
  );
  const passService = new CleanUpPassService({
    passes,
    audit,
    warn,
    after: (ms, run) => void kernel.clock.after(milliseconds(ms), run),
    nowMs: () => kernel.clock.nowMs(),
  });

  const service = new EndOutsideService({
    asks: new EndAsksAdapter(ctx.needs.asks),
    passes,
    nameOf,
    askerRuns: async ferret => {
      const summary = await ferrets.get(ferret as never);
      return summary === undefined ? false : summary.state !== 'stopped';
    },
    source,
    neverContext: async () => ({ selfUid: hostUserId, self: await selfChain(source) }),
    whoseContext: () => whoseContext,
    launchOf: async ferret => await ferrets.handle(ferret as never),
    terminate: pid => signalProcess(pid, 'SIGTERM'),
    // Ferrets' conditional stop THROWS (409 `stop_launch_moved` / `stop_declined`) when the launch has moved or `confirm` says no, and
    // returns quietly for a ferret that is already stopped; quiet is never read as "ended": only the look that follows says gone. A
    // polite stop can take long: the ender waits for all the stops of a request together for `stopBudgetMs`, and the look then says
    // `still-running` for what is there.
    stopFerret: async (ferret, { byPass, ...only }) => {
      await ferrets.stop(
        ferret as never,
        'polite',
        byPass ? 'ended under a clean-up pass the person gave' : 'ended by a person from an end request',
        only,
      );
      return true;
    },
    stopBudgetMs: STOP_BUDGET_MS,
    sleep: async ms => await kernel.clock.sleep(milliseconds(ms)),
    nowMs: () => kernel.clock.nowMs(),
    sinceOf: async () => {
      const boot = await bootSeconds();
      return start => instantFromEpochMs((boot * TICKS_PER_SECOND + Number(start)) * (1_000 / TICKS_PER_SECOND));
    },
    changed: ferret => kernel.events.publish(CleanUpChanged, { ferret }),
    audit,
    warn,
  });
  // At boot, beside the first requests: only Requests older than this daemon are closed, and a sweep that fails is tried again.
  void service.sweep().catch(error => log.warn('the end-request sweep failed', { error: String(error).slice(0, 120) }));
  return {
    routes: { ...endOutsideRouteHandlers(service), ...passRouteHandlers(passService) },
    /** A ferret stopped or went away (`ferrets.changed`): its open end request has no one left to wait. */
    ferretChanged: async (change: { readonly ferret: string; readonly state?: string; readonly gone?: true }) => {
      if (change.gone === true || change.state === 'stopped') {
        // The ferret ended: its pass ends with it, and so does its open request.
        passes.forget(change.ferret);
        await service.closeFor(change.ferret);
      }
    },
  };
}
