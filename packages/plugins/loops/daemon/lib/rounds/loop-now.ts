/**
 * WHERE EACH TASK'S LOOP IS NOW, for the Board's cards (hook `board.loop-now`, declared by Board): "Round 2 of 6, Nova reviews".
 *
 * It only READS the rows the runner writes (`round_runs`, `rounds`, `round_roles`) and says the WHOLE present state of a run, never a
 * difference, so a state that was lost on the way is healed by the next one and by {@link LoopNow.all}. It has its own job, beside the
 * runner's: a step of the runner may take minutes (the commands of a checkpoint), and the card says "checks" meanwhile.
 *
 * EVERY END IS TOLD, whoever made it, because the end is a row: a pass, a trip, a stop, a task moved by hand (the runner closes the run
 * at its next look). After a crash the rows are still there, so the first look and the Board's own `all` say what is true. A run whose
 * end is more than a day old is not named any more: a task that is not named has no loop.
 *
 * `at` is taken BEFORE the rows are read, so a slow read can never overwrite what a later one saw.
 */
import type { LoopNow as LoopNowRow, LoopNowSource, LoopNowState } from '@ferretry/plugin-board/contract';
import { instantFromEpochMs } from '@ferretry/std';
import { BREAKER_MESSAGES, DEFAULT_ROUND_CAP, type RoundRunRow } from '../../../contract/index.ts';
import type { RoleRecord, RoundMeta, RoundStore } from '../round-store.ts';
import type { RoundFerrets, RoundLimits } from './ports.ts';
import { QUICK_FIX_SLOT } from './quick-fix.ts';
import type { RunStore } from './run-store.ts';

/** How long an ended run is still named. */
const ENDED_FOR_MS = 24 * 60 * 60_000;
/** The Board's own bounds on the words (`LoopNowStateSchema`). */
const MAX_WORDS = 300;
const MAX_WAIT = 200;

const FREE_PLACE = 'a free place for one more ferret';

export interface LoopNowDeps {
  readonly runs: Pick<RunStore, 'active' | 'endedSince'>;
  readonly rounds: Pick<RoundStore, 'latestRoundMeta' | 'roundsOf' | 'roles' | 'verdicts' | 'unendedRoles'>;
  readonly ferrets: Pick<RoundFerrets, 'standing'>;
  readonly limits: Pick<RoundLimits, 'gate' | 'ceiling'>;
  readonly nowMs: () => number;
  readonly warn: (what: string, detail: Readonly<Record<string, string>>) => void;
}

type Working = Extract<LoopNowState, { kind: 'working' }>;
/** Who works in the round, and whether a seat still waits for its ferret. */
type Seat = Pick<Working, 'role' | 'ferrets'> & { readonly open?: boolean };

/** How a run ended, in a sentence without ids. A trip asks the owner, except for the deadline: that one fails the task and asks nobody. */
export const endedNow = (run: Pick<RoundRunRow, 'state' | 'reason'>): LoopNowState => {
  const said = (run.reason ?? '').replace(/ \([a-z, -]+\)$/u, '').trim();
  const ended = (how: 'passed' | 'stopped' | 'asked', words: string): LoopNowState => ({
    kind: 'ended',
    how,
    words: words.slice(0, MAX_WORDS),
  });
  switch (run.state) {
    case 'passed':
      return ended('passed', 'The loop passed.');
    case 'completed':
      return ended('stopped', 'The task was moved on by hand, outside the loop.');
    case 'tripped':
      return said.startsWith(BREAKER_MESSAGES['deadline-passed'])
        ? ended('stopped', said)
        : ended('asked', said === '' ? 'The loop stopped and waits for your answer.' : said);
    default:
      return ended('stopped', said === '' ? 'The loop was stopped.' : `The loop was stopped: ${said}`);
  }
};

export class LoopNow implements LoopNowSource {
  private readonly listeners = new Set<(now: LoopNowRow) => void>();
  /** What was told last of each task, so only a change is told. */
  private readonly told = new Map<string, string>();

  constructor(private readonly deps: LoopNowDeps) {}

  /** The present state of every run that is active or ended within a day. It throws when it cannot be read: part of an answer is no answer. */
  async all(): Promise<readonly LoopNowRow[]> {
    const nowMs = this.deps.nowMs();
    const at = instantFromEpochMs(nowMs);
    const rows: LoopNowRow[] = [];
    // The ended ones FIRST: a run that ends between the two reads is then named by neither or once, never as active after its end.
    const ended = await this.deps.runs.endedSince(nowMs - ENDED_FOR_MS);
    const active = await this.deps.runs.active();
    const live = new Set(active.map(run => run.task));
    for (const run of ended) if (!live.has(run.task)) rows.push({ ...this.head(run, at), now: endedNow(run) });
    for (const run of active) rows.push({ ...this.head(run, at), now: await this.activeNow(run) });
    return rows;
  }

  subscribe(listener: (now: LoopNowRow) => void): () => void {
    this.listeners.add(listener);
    // Somebody new knows nothing yet: the next look tells everything once more.
    this.told.clear();
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** One look: tells every listener what changed since the last one. A look that cannot read tells nothing, and the next one makes it good. */
  async look(): Promise<void> {
    if (this.listeners.size === 0) return;
    const rows = await this.all().catch((error: unknown) => {
      this.deps.warn('where the loops are could not be read', { error: String(error) });
      return undefined;
    });
    if (rows === undefined) return;
    const named = new Set(rows.map(row => row.task as string));
    for (const task of [...this.told.keys()]) if (!named.has(task)) this.told.delete(task);
    for (const row of rows) {
      const { at: _at, ...state } = row;
      const key = JSON.stringify(state);
      if (this.told.get(row.task) === key) continue;
      this.told.set(row.task, key);
      for (const listener of this.listeners) this.tell(listener, row);
    }
  }

  private tell(listener: (now: LoopNowRow) => void, row: LoopNowRow): void {
    try {
      listener(row);
    } catch (error) {
      // Told again at the next look.
      this.told.delete(row.task);
      this.deps.warn('where a loop is could not be told', { task: row.task, error: String(error) });
    }
  }

  private head(run: RoundRunRow, at: string): Omit<LoopNowRow, 'now'> {
    return { task: run.task as LoopNowRow['task'], generation: run.generation, loop: 'today', at };
  }

  private async activeNow(run: RoundRunRow): Promise<LoopNowState> {
    const { rounds } = this.deps;
    const round = await rounds.latestRoundMeta(run.task);
    if (round === undefined || round.generation !== run.generation) return { kind: 'began' };
    // The run's own count: a restart counts from 1 again, and a missed round costs none (the breaker counts the same way).
    const before = (await rounds.roundsOf(run.task, run.generation)).filter(each => each.n < round.n && !each.missed);
    const closed = round.state === 'closed' && !round.missed;
    const count = before.length + (closed ? 2 : 1);
    const { open, ...seat } = await this.seat(run, round);
    const waitsFor = open === true ? await this.waitsFor(run) : undefined;
    return {
      kind: 'working',
      round: count,
      // Past the limit (the owner allowed more rounds) nobody knows the last one: "Round 7", never "7 of 7".
      ...(count > DEFAULT_ROUND_CAP ? {} : { of: DEFAULT_ROUND_CAP }),
      ...seat,
      ...(waitsFor === undefined ? {} : { waitsFor }),
    };
  }

  /** Who works in this round now, read from its state and its roles. */
  private async seat(run: RoundRunRow, round: RoundMeta): Promise<Seat> {
    // Closed on a run that goes on: the next round's builder is what comes.
    if (round.state === 'closed') return { role: 'builder', ferrets: [], open: true };
    // With CI, a round in judgement waits for its checks; without, the judge has all it needs.
    if (round.state === 'judging') return { role: run.config.repo === undefined ? 'judge' : 'checks', ferrets: [] };
    const roles = await this.deps.rounds.roles(run.task, round.n);
    if (round.state === 'designing') {
      const seats = roles.filter(role => role.role === 'design-reviewer' && (role.visit ?? 1) === round.visit);
      return { role: 'redesign', ferrets: await this.liveOf(seats), open: seats.length === 0 };
    }
    if (round.state === 'building') {
      const workers = roles.filter(role => role.role === 'builder' || role.role === 'fixer');
      const ferrets = await this.liveOf(workers);
      // The worker has ended and the round is still building: the runner runs the plan's commands on what it left.
      return workers.length > 0 && ferrets.length === 0
        ? { role: 'checks', ferrets }
        : { role: 'builder', ferrets, open: workers.length === 0 };
    }
    return await this.reviewing(run, round, roles);
  }

  private async reviewing(run: RoundRunRow, round: RoundMeta, roles: readonly RoleRecord[]): Promise<Seat> {
    const fixing = await this.liveOf(roles.filter(role => role.slot === QUICK_FIX_SLOT));
    if (fixing.length > 0) return { role: 'quick-fix', ferrets: fixing };
    const spoke = new Set(
      (await this.deps.rounds.verdicts(run.task, round.n))
        .filter(verdict => verdict.visit === round.visit)
        .map(verdict => verdict.reviewer),
    );
    const ferrets = await this.liveOf(
      roles.filter(role => role.role === 'verifier' || (role.role === 'reviewer' && !spoke.has(role.ferret))),
    );
    return { role: 'reviewer', ferrets, open: ferrets.length === 0 };
  }

  private async liveOf(roles: readonly RoleRecord[]): Promise<string[]> {
    const live: string[] = [];
    for (const role of roles) if ((await this.deps.ferrets.standing(role.ferret)) === 'live') live.push(role.ferret);
    return live;
  }

  /** Why the open seat has no ferret yet, by the runner's own rule for a start: the gate, then the two ceilings. Nothing when one may start. */
  private async waitsFor(run: RoundRunRow): Promise<string | undefined> {
    const gate = await this.deps.limits.gate(run.project);
    if (!gate.open) return `the loops to go on (${gate.reason})`.slice(0, MAX_WAIT);
    const ceiling = this.deps.limits.ceiling(run.project);
    let machine = 0;
    let project = 0;
    for (const role of await this.deps.rounds.unendedRoles()) {
      if ((await this.deps.ferrets.standing(role.ferret)) !== 'live') continue;
      machine += 1;
      if (role.project === run.project) project += 1;
    }
    return machine >= ceiling.machine || project >= ceiling.project ? FREE_PLACE : undefined;
  }
}
