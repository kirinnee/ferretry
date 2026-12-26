import { MemoryStateFolder } from '@ferretry/kernel/testing';
import type { WorkerDb } from '@ferretry/kernel/worker-db';
import { err, ok } from '@ferretry/std';
import {
  DEFAULT_REBUILD,
  type Finding,
  REBUILD_BOOKS,
  type RebuildSettings,
  type RoundRunConfig,
  type WeighRequest,
} from '../../contract/index.ts';
import { BookStore } from '../../daemon/lib/rebuild/book-store.ts';
import { RebuildEngine } from '../../daemon/lib/rebuild/engine.ts';
import { History } from '../../daemon/lib/rebuild/history.ts';
import { type NowDeps, NowSource } from '../../daemon/lib/rebuild/now.ts';
import { EndedRuns } from '../../daemon/lib/rounds/ended-runs.ts';
import { type RoundFamily, RunFamily } from '../../daemon/lib/rounds/run-family.ts';
import type { LoopFerrets, SeatRefusal, SeatStop, Tries } from '../../daemon/lib/rebuild/ports.ts';
import { SeatStore } from '../../daemon/lib/rebuild/seat-store.ts';
import { createSeatWords } from '../../daemon/lib/rebuild/words.ts';
import { RoundStore } from '../../daemon/lib/round-store.ts';
import { Ledger } from '../../daemon/lib/rounds/ledger.ts';
import { RunStore } from '../../daemon/lib/rounds/run-store.ts';
import { StepFailing } from '../../daemon/lib/rounds/step-failing.ts';
import { LoopsStore } from '../../daemon/lib/store.ts';
import { Fakes } from './rounds-rig.ts';
import { world } from './world.ts';

class Cut extends Error {}

/** One made-up ferret: who it was started as, and what a test let it do. */
export interface Seated {
  readonly ferret: string;
  readonly slot: string;
  readonly round: number;
  readonly runtime: string;
  readonly folder: string;
  /** The words it was started with, then the ones it was woken with. */
  readonly told: string[];
  state: 'live' | 'ended';
  waitsFor?: string | undefined;
}

export const REBUILD_CONFIG: RoundRunConfig = {
  folder: '/work/lead',
  runtimes: { builder: 'claude-build', reviewers: ['codex-review', 'opus-review'], verifier: 'claude-weigh' },
  loop: 'rebuild',
};

/** A 40-digit commit id a test can read: `sha(2, 1)` is what round 2's builder made in its first turn. */
export const sha = (round: number, turn: number): string => `${String(round)}${String(turn)}`.padEnd(40, 'c');

export class LoopFakes extends Fakes {
  settings: RebuildSettings = { ...DEFAULT_REBUILD, quickFix: ['tidy it'] };
  seated: Seated[] = [];
  /** A start is refused with this, for as long as it is set. */
  refusal: SeatRefusal | undefined;
  /** The cap is far above what a round needs, unless a row is about the cap. */
  override ceiling = { machine: 64, project: 32 };
  /** Why a ferret that ended did not say it was done; one that is not named here finished by itself. */
  endedBy = new Map<string, SeatStop>();
  /** What stands in the folder now: another word is a new change. */
  folderNow = 'tree-0';
  /** How often the folder was read whole. */
  folderReads = 0;
  /** When a ferret was last started or brought back, when somebody else did it. */
  lastStarts = new Map<string, number>();
  /** The next starts this many times fail like a launch that never ran (nothing of it lives): the answer is `over`. */
  neverRan = 0;
  neverRanWhy = 'the program showed no box in time';
  /** Runs after each such failure, before the answer: a stop, a restart. */
  afterNeverRan: (() => Promise<void>) | undefined;
  /** Ferrets cannot say what it holds for a request id. */
  reservedError = false;
  /** Every request id a start was asked with, in order. */
  asked: string[] = [];
  /** Every new ferret stands in the start line with this word. */
  line: string | undefined;
  wakeRefused: string | undefined;
  /** The words of the owner a seat is started with; a test lets it throw for a Board that cannot say them. */
  ownerWords: () => Promise<string> = async () => 'Please refuse a blank name.';
  uncommitted = 0;
  /** Ferrets that do not stop when they are asked to. */
  stubborn = new Set<string>();
  /** Runtime names nothing on this computer has. */
  noRuntime = new Set<string>();
  folderError: string | undefined;
  landError: string | undefined;
  /** `loop/<task>` has gone on past the passed commit. */
  landedElsewhere: string | undefined;
  closeError: string | undefined;
  /** How often a folder was asked to be saved and removed. */
  closes = 0;
  /** The ref the newest try of a run is saved under. */
  kept: string | undefined;
  changesNothing = false;
  /** What the named tools change: a new commit, or nothing. */
  tidies = false;
  /** Whether the checks are red on a commit. */
  red: (commit: string) => boolean = () => false;
  landed: string[] = [];
  closedFolders: string[] = [];
  /** The folders that stand. */
  readonly folders = new Set<string>();
  resets: number[] = [];
  results: string[] = [];
  /** The Board cannot take a result yet. */
  resultError: string | undefined;
  /** Every write and every effect counts one; the one with this number happens, and then the daemon dies. */
  cutAt = 0;
  steps = 0;
  private cutNow(): void {
    this.steps += 1;
    if (this.steps === this.cutAt) throw new Cut(`cut after step ${String(this.steps)}`);
  }
  after<T>(value: T): T {
    this.cutNow();
    return value;
  }

  /** Ferrets a seat started: who their parent is, and whether they still run. */
  helpers = new Map<string, { readonly parent: string; state: 'live' | 'ended' }>();
  override family: RoundFamily = {
    living: async () =>
      [
        ...this.seated.map(each => [each.ferret, each.state] as const),
        ...[...this.helpers].map(([id, { state }]) => [id, state] as const),
      ]
        .filter(([, state]) => state === 'live')
        .map(([id]) => ({ id, name: id, folder: `/work/${id}`, person: this.persons.has(id) })),
    below: (root, ferret) => root === ferret || this.helpers.get(ferret)?.parent === root,
    lastStart: async ferret => this.starts.get(ferret) ?? { kind: 'known', at: 0, by: { ferret: 'fy-lead' } },
    stop: async (ferret, _reason, still) => {
      if (this.stubborn.has(ferret) || !(await still())) return false;
      const seen = this.helpers.get(ferret) ?? this.of(ferret);
      seen.state = 'ended';
      this.stopped.push(ferret);
      return this.after(true);
    },
  };

  loopFerrets: LoopFerrets = {
    start: async request => {
      if (this.refusal !== undefined) return err(this.refusal);
      this.asked.push(request.requestId);
      if (this.neverRan > 0) {
        this.neverRan -= 1;
        await this.afterNeverRan?.();
        return err({ kind: 'over' as const, why: this.neverRanWhy });
      }
      const known = this.seated.find(each => each.ferret === `fy-${request.requestId}`);
      if (known !== undefined) return ok({ ferret: known.ferret });
      // `:againN` says which launch of the seat it is; the seat is the same.
      const [, , , round, ...slot] = request.requestId.replace(/:again\d+$/u, '').split(':');
      this.seated.push({
        ferret: `fy-${request.requestId}`,
        slot: slot.slice(0, -1).join(':'),
        round: Number(round),
        runtime: request.runtime,
        folder: request.folder,
        told: [request.prompt],
        state: 'live',
        waitsFor: this.line,
      });
      return this.after(ok({ ferret: `fy-${request.requestId}` }));
    },
    look: async ferret => {
      const seen = this.seated.find(each => each.ferret === ferret);
      if (seen === undefined) return { standing: 'gone' };
      const stop = this.endedBy.get(ferret);
      if (seen.state === 'ended') return stop === undefined ? { standing: 'ended' } : { standing: 'ended', stop };
      return { standing: 'live', waitsFor: seen.waitsFor };
    },
    lastStart: async ferret => this.lastStarts.get(ferret),
    reserved: async requestId => (this.reservedError ? 'unreadable' : this.asked.includes(requestId) ? 'held' : 'none'),
    wake: async (ferret, words) => {
      if (this.wakeRefused !== undefined) return err(this.wakeRefused);
      const seen = this.of(ferret);
      if (seen.state === 'ended') {
        seen.told.push(words);
        seen.state = 'live';
        this.endedBy.delete(ferret);
      }
      return this.after(ok(undefined));
    },
    stopAll: async ferret => {
      if (this.stubborn.has(ferret)) return 1;
      const seen = this.seated.find(each => each.ferret === ferret);
      if (seen?.state === 'live') {
        seen.state = 'ended';
        this.stopped.push(ferret);
      }
      return this.after(0);
    },
    living: async ferret => (await this.family.living()).filter(each => this.family.below(ferret, each.id)).length,
    leadStanding: async lead => await this.ferrets.leadStanding(lead),
    missing: async names => names.filter(name => this.noRuntime.has(name)),
  };

  of(ferret: string): Seated {
    const seen = this.seated.find(each => each.ferret === ferret);
    if (seen === undefined) throw new Error(`nobody is called ${ferret}`);
    return seen;
  }
  live(slot = ''): Seated[] {
    return this.seated.filter(each => each.state === 'live' && each.slot.startsWith(slot));
  }

  tries: Tries = {
    open: async run => {
      if (this.folderError !== undefined) return err(this.folderError);
      const path = `/loops/${run.task}-g${String(run.generation)}`;
      this.folders.add(path);
      return ok({
        path,
        reset: async n => {
          this.resets.push(n);
          return this.after(ok(undefined));
        },
        leftovers: async () => ['left.txt'],
        snapshot: async () => {
          this.folderReads += 1;
          return ok(this.folderNow);
        },
        squash: async message => {
          if (this.changesNothing) return ok({ kind: 'nothing-changed' as const });
          const round = Number(/round ([0-9]+)/u.exec(message)?.[1]);
          const builders = this.seated.filter(each => each.slot === 'builder' && each.round === round);
          const turns = builders.reduce((sum, each) => sum + each.told.length, 0);
          return this.after(ok({ kind: 'commit' as const, sha: sha(round, turns) }));
        },
        tidy: async commit =>
          this.after(
            this.tidies
              ? ok({ kind: 'commit' as const, sha: `${commit.slice(0, 2)}${'d'.repeat(38)}` })
              : ok({ kind: 'nothing-changed' as const }),
          ),
      });
    },
    land: async (run, commit) => {
      if (this.landError !== undefined) return err(this.landError);
      if (this.landed.at(-1) !== commit) this.landed.push(commit);
      return this.after(
        ok({
          branch: `loop/${run.task}`,
          ...(this.landedElsewhere === undefined ? {} : { standsElsewhere: { ref: this.landedElsewhere } }),
        }),
      );
    },
    stands: async run => this.folders.has(`/loops/${run.task}-g${String(run.generation)}`),
    close: async run => {
      this.closes += 1;
      if (this.closeError !== undefined) return err(this.closeError);
      this.folders.delete(`/loops/${run.task}-g${String(run.generation)}`);
      this.closedFolders.push(`${run.task}-g${String(run.generation)}`);
      return ok({ kept: this.kept });
    },
  };

  /** Counts every write that landed. */
  cutting(db: WorkerDb): WorkerDb {
    return {
      ...db,
      mutate: async mutation => {
        const done = await db.mutate(mutation);
        if (done.ok) this.cutNow();
        return done;
      },
    };
  }
}

/** The engine over the real rows and the real book; only what stands outside of Loops is made up. */
export async function rebuildRig(setup?: (fakes: LoopFakes) => void, config: RoundRunConfig = REBUILD_CONFIG) {
  // The page reads the Board too; here it knows no task.
  const w = await world(undefined, { board: { card: async () => undefined } });
  const fakes = new LoopFakes();
  setup?.(fakes);
  const folder = new MemoryStateFolder(() => fakes.now);
  const state = folder.port([REBUILD_BOOKS]);
  const books = new BookStore({
    read: async (...args) => await state.read(...args),
    update: async (...args) => fakes.after(await state.update(...args)),
  });
  const db = fakes.cutting(w.db);
  const loops = new LoopsStore(db);
  const rounds = new RoundStore(loops, db);
  const runs = new RunStore(loops, db);
  const ledger = new Ledger(loops, db);
  const seats = new SeatStore(loops, db);
  const nowMs = () => fakes.now;
  const warn = (what: string, detail: object) => void fakes.warnings.push(`${what} ${JSON.stringify(detail)}`);
  const settings = () => fakes.settings;
  const whyWaits: NowDeps['whyWaits'] = run => engine.whyWaits(run);
  const now = new NowSource({
    runs,
    rounds,
    seats,
    books,
    ferrets: fakes.loopFerrets,
    settings,
    whyWaits,
    nowMs,
    warn,
  });
  const family = new RunFamily({
    ended: new EndedRuns(db),
    active: async () => await runs.active(),
    family: fakes.family,
    nowMs,
    after: (_ms, fire) => {
      fakes.timers.add(fire);
      return () => fakes.timers.delete(fire);
    },
    info: (what, detail) => void fakes.said.push(`${what} ${JSON.stringify(detail)}`),
    warn,
  });
  const still = new StepFailing({
    nowMs,
    setReason: async (run, reason, requestId) => await runs.setReason(run, reason, requestId),
    warn,
  });
  const build = () =>
    new RebuildEngine({
      still,
      rounds,
      runs,
      ledger,
      books,
      seats,
      board: fakes.board,
      ferrets: fakes.loopFerrets,
      git: fakes.git,
      family,
      leadFolder: { uncommitted: async () => fakes.uncommitted },
      commands: {
        reaches: () => true,
        open: async (_lead, path, commit) => {
          fakes.snapshots.push(commit);
          return ok({
            run: async ({ command }) => {
              fakes.ran.push(`${path}: ${command}`);
              return fakes.red(commit)
                ? { exitCode: 1, timedOut: false, tail: `red on ${commit.slice(0, 4)}` }
                : { exitCode: 0, timedOut: false, tail: 'ok' };
            },
            close: async () => undefined,
          });
        },
      },
      limits: fakes.limits,
      tries: fakes.tries,
      words: createSeatWords({ ownerWords: async () => await fakes.ownerWords() }),
      results: {
        passed: async (run, commit) => {
          if (fakes.resultError !== undefined) throw new Error(fakes.resultError);
          fakes.results.push(`${run.task} ${commit}`);
        },
      },
      settings,
      changed: task => now.changed(task),
      nowMs,
      warn,
    });
  let engine: RebuildEngine = build();
  const start = async (id = 'start-1', at = config) =>
    await runs.start('fy-lead', id, { task: 'F12', project: 'unfiled', lead: 'fy-lead', config: at, at: fakes.now });
  await start();
  /** One look, until nobody has anything more to do at once. */
  const tick = async (): Promise<void> => {
    // The job around the loop looks at the ferrets of ended runs first.
    await family.look();
    await engine.tick();
    await engine.idle();
  };
  return {
    w,
    fakes,
    folder,
    books,
    rounds,
    runs,
    ledger,
    seats,
    now,
    whyWaits,
    still,
    history: new History(rounds, books),
    start,
    tick,
    /** The daemon starts again: a new engine that knows only what was written. */
    restart: () => {
      engine = build();
    },
    stop: async (reason: string) => {
      const run = await runs.get('F12');
      if (run !== undefined) await engine.stop(run, reason);
    },
    run: async () => await runs.get('F12'),
    round: async () => await rounds.latestRound('F12'),
    book: async () => await books.read('F12'),
    /** The lead's messages as they are kept, in order. */
    outbox: async () => await ledger.outboxOf('F12'),
    /** What the lead was told, in order. */
    told: async () =>
      (await ledger.outboxOf('F12')).map(entry =>
        entry.message.type === 'pass' ? `pass ${entry.message.sha}` : entry.message.text,
      ),
  };
}
export type RebuildRig = Awaited<ReturnType<typeof rebuildRig>>;

export const PROVED = {
  lens: 'rules',
  severity: 'high',
  text: 'a blank name writes a row',
  evidence: [{ kind: 'test', detail: 'blank.test.ts: writes a row' }],
  outsideDiff: false,
};

/** What each made-up ferret does when its turn comes; a seat nobody names does the ordinary thing. */
export interface Play {
  /** `false`: the builder of this round is not finished yet. */
  readonly build?: (seat: Seated) => boolean;
  /** The findings one review seat sends; `undefined`: it never comes back. */
  readonly review?: (
    seat: Seated,
  ) => { readonly findings?: readonly object[]; readonly closes?: readonly string[] } | undefined;
  readonly weigh?: (
    findings: readonly Finding[],
    unsettled: readonly string[],
    round: number,
  ) => Omit<WeighRequest, 'sha'> | undefined;
  readonly checkpoint?: 'go-on' | 'cannot-be-reached' | 'not-worth-it';
  readonly redesign?: 'keep' | 'new';
}

const everyNeed: NonNullable<Play['weigh']> = (findings, unsettled) => ({
  places: findings.map(finding => ({
    place: 'need',
    finding: finding.id,
    why: 'it hurts a person',
    mustHold: `gone: ${finding.text}`,
  })),
  earlier: unsettled.map(finding => ({ finding, gone: false, how: 'it is still there' })),
  keep: ['the retry keeps its delay'],
});

/** Every living ferret does its work once, as the verbs would write it; a cut in the middle is a daemon that died then. */
export const act = async (r: RebuildRig, play: Play): Promise<void> => {
  const { fakes, rounds, books } = r;
  const run = await r.run();
  const round = await r.round();
  if (run === undefined || round === undefined) return;
  const at = { generation: run.generation, round: round.n, at: fakes.now };
  for (const seat of fakes.live()) {
    if (seat.waitsFor !== undefined || seat.round !== round.n) continue;
    if (seat.slot === 'builder') {
      if (play.build?.(seat) !== false) seat.state = 'ended';
    } else if (seat.slot.startsWith('review:')) {
      const said = play.review === undefined ? {} : play.review(seat);
      if (said === undefined || round.headSha === null) continue;
      const by = { caller: seat.ferret, requestId: `f-${seat.ferret}` };
      if ((said.findings ?? []).length > 0)
        await rounds.submitFindings(by, {
          task: 'F12',
          round: round.n,
          sha: round.headSha,
          findings: said.findings as never,
        });
      await rounds.recordVerdict(
        { caller: seat.ferret, requestId: `v-${seat.ferret}` },
        {
          task: 'F12',
          round: round.n,
          verdict: {
            reviewer: seat.ferret,
            sha: round.headSha,
            verdict: (said.findings ?? []).length > 0 ? 'blocked' : 'ready',
          },
          addresses: (said.closes ?? []).map(finding => ({ finding, outcome: 'resolved' as const })),
        },
      );
      seat.state = 'ended';
    } else if (seat.slot === 'dampener') {
      const { findings, unsettled } = await r.history.toWeigh(run, round);
      const said = (play.weigh ?? everyNeed)(
        findings,
        unsettled.map(need => need.finding.id),
        round.n,
      );
      if (said === undefined || round.headSha === null) continue;
      await books.record('F12', at, { kind: 'weighing', by: seat.ferret, answer: { ...said, sha: round.headSha } });
      seat.state = 'ended';
    } else if (seat.slot === 'checkpointer') {
      const answer = play.checkpoint ?? 'go-on';
      await books.record('F12', at, {
        kind: 'checkpoint',
        by: seat.ferret,
        answer: { answer, why: 'the library cannot do it' },
      });
      seat.state = 'ended';
    } else {
      await books.record('F12', at, {
        kind: 'redesign',
        by: seat.ferret,
        answer:
          play.redesign === 'new'
            ? { answer: 'new', why: 'two builds failed alike', page: 'Refuse the name where it is read.' }
            : { answer: 'keep', why: 'the way is right' },
      });
      seat.state = 'ended';
    }
  }
};

/** Looks and acts in turn until the run is over; a cut daemon starts again. Answers how many looks it took. */
export const playOut = async (r: RebuildRig, play: Play, looks = 60): Promise<number> => {
  for (let look = 1; look <= looks; look += 1) {
    try {
      await r.tick();
      if ((await r.run())?.state !== 'active') return look;
      await act(r, play);
    } catch (error) {
      if (!(error instanceof Cut)) throw error;
    }
    if (r.fakes.steps >= r.fakes.cutAt && r.fakes.cutAt > 0) r.restart();
    r.fakes.advance(15_000);
  }
  throw new Error(`the run is not over after ${String(looks)} looks: ${JSON.stringify(await r.round())}`);
};
