import type { Result } from '@ferretry/std';
import { err, ok } from '@ferretry/std';
import type { ChecksRead, RequiredChecks } from '@ferretry/plugin-pulls/contract';
import type { RoundRunConfig } from '../../contract/index.ts';
import { RoundStore } from '../../daemon/lib/round-store.ts';
import { Ledger } from '../../daemon/lib/rounds/ledger.ts';
import type {
  CommandResult,
  RoleStanding,
  RoundBoard,
  RoundCi,
  RoundCommands,
  RoundFerrets,
  RoundGit,
  RoundLimits,
  RoundMakers,
  RoundWake,
  StartRefusal,
  TaskFacts,
} from '../../daemon/lib/rounds/ports.ts';
import { EndedRuns } from '../../daemon/lib/rounds/ended-runs.ts';
import { type LastStart, type RoundFamily, RunFamily } from '../../daemon/lib/rounds/run-family.ts';
import type { OwnerWords } from '../../daemon/lib/rounds/owner-words.ts';
import { RunStore } from '../../daemon/lib/rounds/run-store.ts';
import { RoundRunner } from '../../daemon/lib/rounds/runner.ts';
import { RunsService } from '../../daemon/lib/rounds/runs-service.ts';
import { LoopsStore } from '../../daemon/lib/store.ts';
import { facts, HEAD_0 } from './rounds-facts.ts';
import { world } from './world.ts';

/** Everything the runner reaches, as plain fakes a test steers: the clock, the head, CI, the ferrets and the lead's inbox. The owner's item is NOT here: the owner-items reconcile raises it. */
export class Fakes {
  now = 1_000_000;
  task: TaskFacts | undefined = facts();
  /** The owner's words the Board says the task comes from. */
  words: OwnerWords = { wish: undefined, part: undefined, unread: undefined };
  head: Result<string, string> = ok(HEAD_0);
  moved: { task: string; sha: string }[] = [];
  moveResult: { moved: true } | { moved: false; reason: string } = { moved: true };
  notes: string[] = [];
  started: { requestId: string; runtime: string; prompt: string; lead: string; folder: string }[] = [];
  /** requestId -> ferret id: a replay of a start answers the SAME ferret, as the real one does. */
  private byRequest = new Map<string, string>();
  /** The lead is running unless a test says it ended. */
  standings = new Map<string, RoleStanding>([['fy-lead', 'live']]);
  stopped: string[] = [];
  startRefusal: StartRefusal | undefined;
  leads = new Set(['fy-lead']);
  /** `false`: the Ferrets records are still loading, so a lead that is not found is not known to be gone. */
  rosterComplete = true;
  sent: { ferret: string; sendId: string; message: string }[] = [];
  gateRefusal: string | undefined;
  ceiling = { machine: 8, project: 4 };
  roleMs = 30 * 60_000;
  commandResults = new Map<string, CommandResult>();
  ran: string[] = [];
  /** The commits the commands were checked out at, one entry per snapshot. */
  snapshots: string[] = [];
  /** A snapshot that cannot be made answers this sentence. */
  snapshotRefusal: string | undefined;
  closed = 0;
  /** Every command the fake runs takes this long on the clock. */
  commandTakes = 0;
  /** A command that waits on this before it answers: a check that is still running while the world moves on. */
  commandGate: Promise<void> | undefined;
  /** The lead's inbox refuses this many sends (nothing is recorded for a refused one) before it takes them again. */
  wakeRefusals = 0;
  checks: ChecksRead = { kind: 'read', checks: [] };
  required: RequiredChecks = { kind: 'unprotected' };
  warnings: string[] = [];
  /** The log lines that are no warning. */
  said: string[] = [];

  /** The owner's own "no loop", as the Board answers it. */
  noLoop: { readonly words: string } | 'throws' | undefined;

  board: RoundBoard = {
    facts: async () => this.task,
    words: async () => this.words,
    ownerSaidNoLoop: async () => {
      if (this.noLoop === 'throws') throw new Error('the Board is off');
      return this.noLoop?.words;
    },
    built: async (task, sha) => {
      this.moved.push({ task, sha });
      return this.moveResult;
    },
    stage: async (task, trip) => {
      this.staged.push({ task, stage: trip.stage, reason: trip.words, ask: trip.ask });
      return this.stageResult;
    },
    hold: async () => this.held,
    note: async (_task, _by, text) => {
      this.notes.push(text);
    },
  };
  /** The Board's stage moves a breaker trip asked for, and what the Board answers (E2 is not merged: the real adapter says no). */
  staged: { task: string; stage: 'stalled' | 'failed'; reason: string; ask: string }[] = [];
  stageResult: { moved: true } | { moved: false; reason: string } = { moved: true };
  /** What the Board's `hold` port answers (the runner does not read it; the owner-items reconcile does). */
  held: Awaited<ReturnType<RoundBoard['hold']>> = undefined;
  ferrets: RoundFerrets = {
    start: async request => {
      if (this.startRefusal !== undefined) return err(this.startRefusal);
      const known = this.byRequest.get(request.requestId);
      if (known !== undefined) return ok({ ferret: known });
      this.started.push(request);
      const ferret = `fy-${request.requestId.split(':').slice(2).join('-')}`;
      this.byRequest.set(request.requestId, ferret);
      this.standings.set(ferret, 'live');
      return ok({ ferret });
    },
    standing: async ferret => this.standings.get(ferret) ?? 'gone',
    stop: async ferret => {
      this.stopped.push(ferret);
      this.standings.set(ferret, 'ended');
    },
    leadStanding: async lead => (this.leads.has(lead) ? 'live' : this.rosterComplete ? 'gone' : 'unknown'),
  };
  /** Who started whom, for the end of a run (a role's own parent, the lead, is not needed here). */
  parents = new Map<string, string>();
  /** Ferrets a person started. */
  persons = new Set<string>();
  /** Who started or revived a ferret last, when it is not the loop itself at the very beginning. */
  starts = new Map<string, LastStart>();
  /** Runs in a stop's own queue, right before the ferret is asked whether it still goes. */
  beforeStop: (ferret: string) => Promise<void> = async () => {};
  family: RoundFamily = {
    living: async () =>
      [...this.standings]
        .filter(([, standing]) => standing === 'live')
        .map(([id]) => ({ id, name: id, folder: `/work/${id}`, person: this.persons.has(id) })),
    below: (root, ferret) => {
      for (let at: string | undefined = ferret; at !== undefined; at = this.parents.get(at))
        if (at === root) return true;
      return false;
    },
    lastStart: async ferret => this.starts.get(ferret) ?? { kind: 'known', at: 0, by: 'machine' },
    stop: async (ferret, reason, still) => {
      await this.beforeStop(ferret);
      if (!(await still())) return false;
      await this.ferrets.stop(ferret, reason);
      return true;
    },
  };
  /** The timers a look waits by; a test fires them by hand. */
  timers = new Set<() => void>();
  git: RoundGit = { head: async () => this.head };
  ci: RoundCi = {
    checksOn: async () => this.checks,
    required: async () => this.required,
  };
  commands: RoundCommands = {
    reaches: () => true,
    open: async (_lead, _folder, sha) => {
      if (this.snapshotRefusal !== undefined) return err(this.snapshotRefusal);
      this.snapshots.push(sha);
      return ok({
        run: async ({ command }) => {
          this.ran.push(command);
          await this.commandGate;
          this.now += this.commandTakes;
          return this.commandResults.get(command) ?? { exitCode: 0, timedOut: false, tail: 'ok' };
        },
        close: async () => {
          this.closed += 1;
        },
      });
    },
  };
  wake: RoundWake = {
    send: async (ferret, sendId, message) => {
      if (this.wakeRefusals > 0) {
        this.wakeRefusals -= 1;
        return false;
      }
      if (!this.sent.some(each => each.sendId === sendId)) this.sent.push({ ferret, sendId, message });
      return true;
    },
  };
  /** What other plugins tell a reviewer, and for which task and project they were asked. */
  border: string | undefined;
  readonly borderAsked: (readonly [string, string])[] = [];
  /** Who makes each runtime the tests name. */
  makerByRuntime = new Map([
    ['claude-build', 'anthropic'],
    ['codex-review', 'openai'],
    ['codex-review-b', 'openai'],
    ['opus-review', 'anthropic'],
  ]);
  makers: RoundMakers = { makerOf: async runtime => this.makerByRuntime.get(runtime) };
  limits: RoundLimits = {
    gate: async () => (this.gateRefusal === undefined ? { open: true } : { open: false, reason: this.gateRefusal }),
    ceiling: () => this.ceiling,
    roleMs: () => this.roleMs,
  };

  /** The ferret a role's start was given, by the slot name the runner used in the request id. */
  ferretOf(round: number, slot: string): string {
    const id = this.byRequest.get(`round:F12:${String(round)}:${slot}`);
    if (id === undefined) throw new Error(`no ${slot} was started in round ${String(round)}`);
    return id;
  }
  end(ferret: string): void {
    this.standings.set(ferret, 'ended');
  }
  advance(ms: number): void {
    this.now += ms;
  }
}

export const CONFIG: RoundRunConfig = {
  folder: '/work/lead',
  runtimes: { builder: 'claude-build', reviewers: ['codex-review'] },
  repo: { owner: 'o', name: 'r' },
  branch: 'work/x',
};

/** A runner over the real round store and run store (the in-process worker-db double), with every outside fact a fake. */
export async function rig(config: RoundRunConfig = CONFIG, setup?: (fakes: Fakes) => void) {
  const w = await world();
  const fakes = new Fakes();
  setup?.(fakes);
  const loops = new LoopsStore(w.db);
  const rounds = new RoundStore(loops, w.db);
  const runs = new RunStore(loops, w.db);
  const warn = (what: string, detail: object) => fakes.warnings.push(`${what} ${JSON.stringify(detail)}`);
  const build = () =>
    new RoundRunner({
      rounds,
      runs,
      ledger,
      board: fakes.board,
      ferrets: fakes.ferrets,
      git: fakes.git,
      ci: fakes.ci,
      commands: fakes.commands,
      wake: fakes.wake,
      limits: fakes.limits,
      border: async (task, project) => {
        fakes.borderAsked.push([task, project]);
        return fakes.border;
      },
      family: new RunFamily({
        ended: new EndedRuns(w.db),
        active: async () => await runs.active(),
        family: fakes.family,
        info: (what, detail) => fakes.said.push(`${what} ${JSON.stringify(detail)}`),
        nowMs: () => fakes.now,
        after: (_ms, fire) => {
          fakes.timers.add(fire);
          return () => fakes.timers.delete(fire);
        },
        warn,
      }),
      nowMs: () => fakes.now,
      warn,
    });
  const ledger = new Ledger(loops, w.db);
  const runner = build();
  await runs.start('fy-lead', 'start-1', { task: 'F12', project: 'unfiled', lead: 'fy-lead', config, at: fakes.now });
  const service = (kicks: string[] = []) =>
    new RunsService({
      runs,
      rounds,
      board: fakes.board,
      ferrets: fakes.ferrets,
      limits: fakes.limits,
      commands: fakes.commands,
      makers: fakes.makers,
      runner,
      nowMs: () => fakes.now,
      kick: () => kicks.push('kick'),
    });
  const ticks = async (n: number, using = runner): Promise<void> => {
    for (let index = 0; index < n; index += 1) await using.tick();
  };
  const run = async () => await runs.get('F12');
  const round = async (n?: number) =>
    n === undefined ? await rounds.latestRound('F12') : await rounds.round('F12', n);
  return { w, fakes, rounds, runs, ledger, runner, build, service, ticks, run, round };
}

export type Rig = Awaited<ReturnType<typeof rig>>;

/** One reviewer's finding and verdict through the real store, as the verbs do it. */
export const review = async (
  r: Rig,
  ferret: string,
  n: number,
  head: string,
  verdict: 'ready' | 'blocked',
  findings: readonly object[] = [],
  /** The needs this verdict addresses (finding ids), each closed with the outcome. */
  addresses: readonly { finding: string; outcome: 'resolved' | 'not-reproduced' }[] = [],
): Promise<void> => {
  if (findings.length > 0) {
    const written = await r.rounds.submitFindings(
      { caller: ferret, requestId: `f-${ferret}-${String(n)}-${head.slice(0, 4)}-${String(findings.length)}` },
      { task: 'F12', round: n, sha: head, findings: findings as never },
    );
    if (!written.ok) throw new Error(`the findings were refused (${written.error})`);
  }
  const visit = (await r.rounds.round('F12', n))?.visit ?? 0;
  const written = await r.rounds.recordVerdict(
    { caller: ferret, requestId: `v-${ferret}-${String(n)}-${head.slice(0, 4)}-v${String(visit)}` },
    { task: 'F12', round: n, verdict: { reviewer: ferret, sha: head, verdict }, addresses },
  );
  if (!written.ok) throw new Error(`the verdict was refused (${written.error})`);
};

export const NEED = {
  lens: 'rules',
  severity: 'high',
  text: 'a blank name writes a row',
  evidence: [{ kind: 'test', detail: 'blank.test.ts: writes a row' }],
  outsideDiff: false,
};

/** Drives a fresh rig to round `n` reviewing on `head` with the builder (or fixer) finished; answers the first reviewer. */
export async function toReviewing(r: Rig, head: string, n = 1): Promise<string> {
  await r.ticks(1); // opens the round (round 1 only)
  await r.ticks(1); // starts the builder or fixer
  r.fakes.end(r.fakes.ferretOf(n, n === 1 ? 'builder' : 'fixer'));
  r.fakes.head = { ok: true, value: head };
  await r.ticks(1); // checkpoint
  await r.ticks(1); // starts the reviewer
  return r.fakes.ferretOf(n, 'reviewer-0');
}

/** What a launch that failed says, as the real start gate words it (the first answer of the launch, and the stock answer of every later ask). */
export const FAILED_LAUNCH =
  "the ferret's assigned task was typed into its pane but its agent did not take it, so the ferret was stopped.";
export const LAUNCH_OVER =
  'this request id started a ferret whose launch was cut short and never ran, so nothing was started again: use a new request id to start another';

/**
 * The first `failures` launches of the rig FAIL (a program that showed no box in time). A request id whose launch failed answers `over` for ever
 * after; a new id is a new launch. `first`: the answer to the launch itself, `over` (the adapter read the reservation: the launch's own
 * sentence, marked) or `plain` (today's: a sentence only, the next ask hears `over`). A refusal the test sets (`startRefusal`) comes first and is
 * no launch. Returns the request ids that were launched for real, in order.
 */
export function failingLaunches(r: Pick<Rig, 'fakes'>, failures: number, first: 'over' | 'plain' = 'over'): string[] {
  const launched: string[] = [];
  const dead = new Set<string>();
  const good = r.fakes.ferrets.start;
  r.fakes.ferrets.start = async request => {
    if (r.fakes.startRefusal !== undefined) return err(r.fakes.startRefusal);
    if (dead.has(request.requestId)) return err({ over: true as const, sentence: LAUNCH_OVER });
    launched.push(request.requestId);
    if (launched.length > failures) return await good(request);
    dead.add(request.requestId);
    return err(
      first === 'over' ? { over: true as const, sentence: FAILED_LAUNCH, launch: FAILED_LAUNCH } : FAILED_LAUNCH,
    );
  };
  return launched;
}
