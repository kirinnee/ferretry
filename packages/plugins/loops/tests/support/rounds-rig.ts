import type { Result } from '@ferretry/std';
import { err, ok } from '@ferretry/std';
import type { ChecksRead, RequiredChecks } from '@ferretry/plugin-pulls/contract';
import { type BreakerReason, OWNER_CHOICES, type RoundRole, type RoundRunConfig } from '../../contract/index.ts';
import { RoundStore } from '../../daemon/lib/round-store.ts';
import { SeatStore } from '../../daemon/lib/rebuild/seat-store.ts';
import { Ledger, type OutboxEntry } from '../../daemon/lib/rounds/ledger.ts';
import type {
  RoleStanding,
  RoundBoard,
  RoundCi,
  RoundFerrets,
  RoundGit,
  RoundLimits,
  RoundWake,
  StartRefusal,
  TaskFacts,
} from '../../daemon/lib/rounds/ports.ts';
import type { PassWords } from '../../daemon/lib/rebuild/ports.ts';
import { lookAfterTheLoops } from '../../daemon/lib/rounds/after-the-loops.ts';
import { OutboxDelivery } from '../../daemon/lib/rounds/outbox-delivery.ts';
import type { OwnerWords } from '../../daemon/lib/rounds/owner-words.ts';
import { helpersLines } from '../../daemon/lib/rounds/ended-helpers.ts';
import { EndedRuns } from '../../daemon/lib/rounds/ended-runs.ts';
import { type LastStart, type RoundFamily, RunFamily } from '../../daemon/lib/rounds/run-family.ts';
import { RunStore } from '../../daemon/lib/rounds/run-store.ts';
import { RunsService } from '../../daemon/lib/rounds/runs-service.ts';
import { LoopsStore } from '../../daemon/lib/store.ts';
import { facts, HEAD_0 } from './rounds-facts.ts';
import { world } from './world.ts';

/** What stands outside of the loop, as plain fakes a test steers: the clock, the head, the ferrets and the lead's inbox. The owner's item is NOT here: the owner-items reconcile raises it. */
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
  ran: string[] = [];
  /** The commits the commands were checked out at, one entry per snapshot. */
  snapshots: string[] = [];
  /** The lead's inbox refuses this many sends (nothing is recorded for a refused one) before it takes them again. */
  wakeRefusals = 0;
  warnings: string[] = [];
  /** The log lines that are no warning. */
  said: string[] = [];

  board: RoundBoard = {
    facts: async () => this.task,
    words: async () => this.words,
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
  /** The Board's stage moves a stop asked for, and what the Board answers. */
  staged: { task: string; stage: 'stalled' | 'failed'; reason: string; ask: string }[] = [];
  stageResult: { moved: true } | { moved: false; reason: string } = { moved: true };
  /** What the Board's `hold` port answers (a stop's words read it, and the owner-items reconcile does). */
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
  /** What GitHub says of the commit about to be merged; nothing has reported unless a test says so. */
  checks: ChecksRead = { kind: 'read', checks: [] };
  required: RequiredChecks = { kind: 'unprotected' };
  ci: RoundCi = { checksOn: async () => this.checks, required: async () => this.required };
  git: RoundGit = { head: async () => this.head };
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
  limits: RoundLimits = {
    gate: async () => (this.gateRefusal === undefined ? { open: true } : { open: false, reason: this.gateRefusal }),
    ceiling: () => this.ceiling,
  };

  end(ferret: string): void {
    this.standings.set(ferret, 'ended');
  }
  advance(ms: number): void {
    this.now += ms;
  }
}

/** A run of the loop before this one: it is read, told and stopped like any other, and its page is still shown. */
export const CONFIG: RoundRunConfig = {
  folder: '/work/lead',
  runtimes: { builder: 'claude-build', reviewers: ['codex-review'] },
  repo: { owner: 'o', name: 'r' },
  branch: 'work/x',
};

/** What surrounds the loop, over the real rows (the in-process worker-db double), with every outside fact a fake: rounds are written by the test. */
export async function rig(config: RoundRunConfig = CONFIG, setup?: (fakes: Fakes) => void) {
  // The page reads the Board too; here it knows no task.
  const w = await world(undefined, { board: { card: async () => undefined } });
  const fakes = new Fakes();
  setup?.(fakes);
  const loops = new LoopsStore(w.db);
  const rounds = new RoundStore(loops, w.db);
  const runs = new RunStore(loops, w.db);
  const ledger = new Ledger(loops, w.db);
  const nowMs = () => fakes.now;
  const warn = (what: string, detail: object) => void fakes.warnings.push(`${what} ${JSON.stringify(detail)}`);
  /** What the loop itself says of a pass; `undefined`: a pass of the loop before it. */
  let passWords: PassWords = async () => undefined;
  const build = () => {
    const family = new RunFamily({
      ended: new EndedRuns(w.db),
      active: async () => await runs.active(),
      family: fakes.family,
      info: (what, detail) => fakes.said.push(`${what} ${JSON.stringify(detail)}`),
      nowMs,
      after: (_ms, fire) => {
        fakes.timers.add(fire);
        return () => fakes.timers.delete(fire);
      },
      warn,
    });
    const delivery = new OutboxDelivery({
      rounds,
      runs,
      ledger,
      board: fakes.board,
      ferrets: fakes.ferrets,
      git: fakes.git,
      wake: fakes.wake,
      passWords: async (...pass) => await passWords(...pass),
      nowMs,
      warn,
    });
    return {
      family,
      delivery,
      look: async () => await lookAfterTheLoops({ family, delivery, rounds, ferrets: fakes.ferrets, nowMs, warn }),
    };
  };
  let around = build();
  const start = async (id = 'start-1', at = config) =>
    await runs.start('fy-lead', id, { task: 'F12', project: 'unfiled', lead: 'fy-lead', config: at, at: fakes.now });
  await start();
  const run = async () => await runs.get('F12');
  const running = async () => {
    const row = await run();
    if (row === undefined) throw new Error('no run');
    return row;
  };
  const round = async (n?: number) =>
    n === undefined ? await rounds.latestRound('F12') : await rounds.round('F12', n);
  /** An end as the loop writes it: with the helpers it takes along, and one look at who has to stop. */
  const decide = async (
    state: 'passed' | 'completed' | 'stopped' | 'tripped',
    kind: string,
    message: OutboxEntry['message'],
    reason: string,
  ): Promise<boolean> => {
    const row = await running();
    const latest = await round();
    const at = { round: latest?.n ?? 0, visit: latest?.visit ?? 0 };
    const decided = await ledger.decide(row, undefined, { state, reason, at: fakes.now }, [
      { ...at, kind, terminal: true, recipient: row.lead, message },
      ...helpersLines(row, at, await around.family.helpersOf(row)),
    ]);
    await around.family.look();
    return decided;
  };
  /** An end that asks nobody. */
  const end = async (state: 'completed' | 'stopped' = 'stopped', reason = 'the lead stopped it'): Promise<boolean> =>
    await decide(
      state,
      `end:${state}`,
      { type: 'text', text: `The loop ended (${state}): ${reason}.`, note: true, wake: false },
      reason,
    );
  return {
    w,
    fakes,
    rounds,
    runs,
    ledger,
    seats: new SeatStore(loops, w.db),
    start,
    run,
    round,
    /** One look at what is owed and at the ferrets of ended loops, as the job does it. */
    look: async (n = 1): Promise<void> => {
      for (let index = 0; index < n; index += 1) await around.look();
    },
    /** The daemon starts again: only what was written is known. */
    restart: () => {
      around = build();
    },
    saysOfAPass: (words: PassWords) => {
      passWords = words;
    },
    /** The run passes on this commit, with this many findings nobody proved. */
    pass: async (
      sha: string,
      over: { readonly unverified?: number; readonly pr?: string | null; readonly prLinks?: number } = {},
    ) =>
      await decide(
        'passed',
        'pass',
        {
          type: 'pass',
          sha,
          spec: (await fakes.board.facts('F12'))?.specDigest ?? 'none',
          unverified: 0,
          pr: null,
          ...over,
        },
        'the round passed',
      ),
    /** The loop stops and asks the owner; a passed deadline fails the task instead. */
    trip: async (reasons: readonly BreakerReason[] = ['missed-rounds'], text = 'Two rounds did not finish.') =>
      await decide(
        'tripped',
        'trip',
        {
          type: 'trip',
          stage: reasons.includes('deadline-passed') ? 'failed' : 'stalled',
          text,
          reasons: [...reasons],
          choices: [...OWNER_CHOICES],
        },
        text,
      ),
    end,
    service: (kicks: string[] = []) =>
      new RunsService({
        runs,
        rounds,
        stopRun: async (_row, reason) => void (await end('stopped', reason)),
        kick: () => kicks.push('kick'),
      }),
  };
}

export type Rig = Awaited<ReturnType<typeof rig>>;

/** One step of the open round, as the loop writes it: only while the round is where it was read. */
const step = async (
  r: Rig,
  kind: string,
  patch: Parameters<Ledger['step']>[2],
  outbox: readonly OutboxEntry[] = [],
): Promise<void> => {
  const round = await r.round();
  if (round === undefined) throw new Error('no round is open');
  const epoch = { task: 'F12', generation: round.generation, n: round.n, rev: round.rev, spec: round.specDigest ?? '' };
  if (!(await r.ledger.step(epoch, kind, patch, r.fakes.now, outbox))) throw new Error(`the ${kind} step was refused`);
};

/** Opens round `n` of the run as it stands. */
export const openRound = async (r: Rig, n = 1): Promise<void> => {
  const run = await r.run();
  if (run === undefined) throw new Error('no run');
  await r.ledger.open(run, n, r.fakes.now, (await r.fakes.board.facts('F12'))?.specDigest ?? 'none');
};

/** A ferret sits down in the open round, as a start writes it: the intent, the launch, the role. Answers the ferret. */
export const seat = async (r: Rig, slot: string, role: RoundRole): Promise<string> => {
  const round = await r.round();
  if (round === undefined) throw new Error('no round is open');
  const requestId = `round:F12:g${String(round.generation)}:${String(round.n)}:${slot}:v${String(round.visit)}`;
  const ferret = `fy-g${String(round.generation)}-${String(round.n)}-${slot}-v${String(round.visit)}`;
  const intent = {
    slot,
    visit: round.visit,
    role,
    requestId,
    runtime: 'claude-build',
    title: `${slot} of F12`,
    prompt: `you are the ${role}`,
    baseSha: round.headSha ?? HEAD_0,
  };
  const at = { task: 'F12', generation: round.generation, n: round.n, rev: round.rev, spec: round.specDigest ?? '' };
  if (!(await r.ledger.intend(at, intent, r.fakes.now))) throw new Error(`the seat ${slot} was refused`);
  const saved = { ...intent, task: 'F12', round: round.n, generation: round.generation, ferret: null };
  if (!(await r.ledger.launched(saved, ferret, 'fy-lead', r.fakes.now))) throw new Error(`${ferret} was refused`);
  r.fakes.standings.set(ferret, 'live');
  return ferret;
};

/** The open round moves on to a new round, as a judgement writes it. */
export const nextRound = async (r: Rig, reasons: readonly string[] = ['1 open need(s)']): Promise<void> => {
  const round = await r.round();
  if (round === undefined) throw new Error('no round is open');
  const at = { task: 'F12', generation: round.generation, n: round.n, rev: round.rev, spec: round.specDigest ?? '' };
  if (!(await r.ledger.advance(at, r.fakes.now, [], { head: round.headSha ?? HEAD_0, reasons: [...reasons] })))
    throw new Error('the next round was refused');
};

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

/** Brings the open round (round 1 is opened) to its review of `head`: the builder has ended, the checks are green. Answers the reviewer. */
export async function toReviewing(r: Rig, head: string, slot = 'reviewer-0'): Promise<string> {
  if ((await r.round()) === undefined) await openRound(r);
  r.fakes.end(await seat(r, 'builder', 'builder'));
  r.fakes.head = ok(head);
  await toHead(r, head);
  return await seat(r, slot, 'reviewer');
}

/** The round is about another commit, and these are the needs a verdict on it may close, as the loop notes them before its reviewers start. */
export const visitWith = async (
  r: Rig,
  head: string,
  open: readonly string[],
  mergedInto: Readonly<Record<string, string>> = {},
): Promise<void> => {
  const run = await r.run();
  if (run === undefined) throw new Error('no run');
  await toHead(r, head);
  await r.ledger.noteNeeds(run, [
    ...open.map(id => ({ id, mergedInto: null })),
    ...Object.entries(mergedInto).map(([id, into]) => ({ id, mergedInto: into })),
  ]);
};

/** The open round is about another commit from now on: a new visit. */
export const toHead = async (r: Rig, head: string): Promise<void> => {
  const visit = ((await r.round())?.visit ?? 0) + 1;
  await step(r, 'built', {
    headSha: head,
    visit,
    checkpoint: { head, at: r.fakes.now, visit, commands: [], openIssues: [] },
    state: 'reviewing',
  });
};
