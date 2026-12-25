/**
 * WHERE EACH LOOP IS NOW, for the Board's own line (`board.loop-now`). Always computed from the rows and the book, so what is said after a
 * restart is right by itself; a change only says "read this task again". A run of the loop before this one is named until a day after its end.
 */
import type { LoopNow, LoopNowSource, LoopNowState } from '@ferretry/plugin-board/contract';
import { instantFromEpochMs } from '@ferretry/std';
import {
  type Book,
  BREAKER_MESSAGES,
  DAMPENER_SEAT,
  EMPTY_BOOK,
  REDESIGN_SEAT,
  type RebuildSettings,
  type RoundRunRow,
  loopRoleOf,
} from '../../../contract/index.ts';
import type { RoundStore } from '../round-store.ts';
import type { RunStore } from '../rounds/run-store.ts';
import type { BookStore } from './book-store.ts';
import { History } from './history.ts';
import type { LoopFerrets, LoopNowRole } from './ports.ts';
import type { SeatStore } from './seat-store.ts';
import { stopWords } from './stop-words.ts';

export interface NowDeps {
  readonly runs: RunStore;
  readonly rounds: RoundStore;
  readonly seats: Pick<SeatStore, 'seats'>;
  readonly books: Pick<BookStore, 'read'>;
  readonly ferrets: Pick<LoopFerrets, 'look'>;
  readonly settings: (project: string) => Pick<RebuildSettings, 'rounds'>;
  /** Why the open seat of a run has no ferret yet (a start that was put off), as the engine last heard it. */
  readonly whyWaits: (run: Pick<RoundRunRow, 'task' | 'generation'>) => string | undefined;
  readonly nowMs: () => number;
  readonly warn: (what: string, detail: Readonly<Record<string, string>>) => void;
}

/** How long a finished loop is still told: longer than any daemon is down for an update. */
const TOLD_AFTER_END_MS = 24 * 60 * 60_000;
const MAX_WORDS = 300;
const MAX_WAITS = 200;

/** How a run ended, in a sentence without ids. A passed deadline fails the task and asks nobody. */
const endOf = (
  state: Exclude<RoundRunRow['state'], 'active'>,
  said: string,
): { readonly how: 'passed' | 'stopped' | 'asked'; readonly words: string } => {
  switch (state) {
    case 'passed':
      return { how: 'passed', words: 'The loop passed.' };
    case 'completed':
      return { how: 'stopped', words: 'The task was moved on by hand, outside the loop.' };
    case 'stopped':
      return { how: 'stopped', words: `The loop was stopped: ${said}` };
    case 'tripped':
      return { how: said.startsWith(BREAKER_MESSAGES['deadline-passed']) ? 'stopped' : 'asked', words: said };
  }
};

export class NowSource implements LoopNowSource {
  private readonly listeners = new Set<(now: LoopNow) => void>();
  private readonly history: History;
  constructor(private readonly deps: NowDeps) {
    this.history = new History(deps.rounds, deps.books);
  }

  async all(): Promise<readonly LoopNow[]> {
    const { runs, nowMs } = this.deps;
    // Taken before anything is read: a slow read must never look newer than what a later one saw.
    const at = this.at();
    // The ended ones first: a run that ends between the two reads is then named once, never as active after its end.
    const ended = await runs.endedSince(nowMs() - TOLD_AFTER_END_MS);
    const active = await runs.active();
    const goesOn = new Set(active.map(run => run.task));
    const named = [...active, ...ended.filter(run => !goesOn.has(run.task))];
    return await Promise.all(named.map(async run => await this.of(run, at)));
  }

  subscribe(listener: (now: LoopNow) => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  /** A run changed. Never throws and is never waited for: the Board also asks for everything afresh. */
  changed(task: string): void {
    if (this.listeners.size === 0) return;
    void (async () => {
      const at = this.at();
      const run = await this.deps.runs.get(task);
      if (run === undefined) return;
      const now = await this.of(run, at);
      for (const listener of this.listeners) listener(now);
    })().catch((error: unknown) =>
      this.deps.warn('where a loop stands could not be told', { task, error: String(error) }),
    );
  }

  private at(): string {
    return instantFromEpochMs(this.deps.nowMs());
  }

  private async of(run: RoundRunRow, at: string): Promise<LoopNow> {
    return {
      task: run.task as LoopNow['task'],
      generation: run.generation,
      loop: run.config.loop ?? 'today',
      at,
      now: await this.state(run),
    };
  }

  /** A damaged book costs its own task the details, never the others their answer: the Board hears of all loops in one, or of none. */
  private async bookOf(task: string): Promise<Book | undefined> {
    return await this.deps.books.read(task).catch(() => undefined);
  }

  private async state(run: RoundRunRow): Promise<LoopNowState> {
    const book = await this.bookOf(run.task);
    if (run.state !== 'active') {
      const { how, words } = endOf(run.state, stopWords(run, book ?? EMPTY_BOOK) ?? '');
      return { kind: 'ended', how, words: words.slice(0, MAX_WORDS) };
    }
    if (book === undefined) return { kind: 'began' };
    const round = await this.deps.rounds.latestRoundMeta(run.task);
    if (round === undefined || round.generation !== run.generation) return { kind: 'began' };
    const seated = await Promise.all(
      (await this.deps.seats.seats(run.task, round.n)).map(async row => ({
        role: loopRoleOf(row.slot),
        slot: row.slot,
        ferret: row.ferret,
        look: row.ferret === null ? undefined : await this.deps.ferrets.look(row.ferret),
      })),
    );
    const live = (role: LoopNowRole) => seated.filter(seat => seat.role === role && seat.look?.standing === 'live');
    const sat = (slot: string): boolean => seated.some(seat => seat.slot === slot);
    const role = await (async (): Promise<LoopNowRole> => {
      switch (round.state) {
        case 'building':
          // Between two ferrets of the building state only the program works.
          return seated.length === 0 || live('builder').length > 0 || seated.at(-1)?.ferret === null
            ? 'builder'
            : 'checks';
        case 'reviewing': {
          const weighed = book.weighings.some(each => each.generation === run.generation && each.round === round.n);
          return weighed ? 'quick-fix' : sat(DAMPENER_SEAT) ? 'dampener' : 'reviewer';
        }
        case 'designing':
          return sat(REDESIGN_SEAT) ? 'redesign' : 'checkpointer';
        case 'judging':
        case 'closed':
          return 'judge';
      }
    })();
    const here = live(role);
    // One in the start line does not work yet: it is told as a wait, not as a worker. The card says "Waits for <these words>".
    const works = here.filter(seat => seat.look?.waitsFor === undefined);
    const inLine = here.find(seat => seat.look?.waitsFor !== undefined)?.look?.waitsFor;
    const putOff = seated.some(seat => seat.role === role && seat.ferret === null)
      ? this.deps.whyWaits(run)
      : undefined;
    const waitsFor = inLine ?? (putOff === undefined ? undefined : `its start (${putOff})`);
    // This run's own count: a restart counts from 1 again, and a round somebody never came back from costs none.
    const { failed } = await this.history.played(run);
    const count = round.state === 'closed' && !round.missed ? failed : failed + 1;
    return {
      kind: 'working',
      round: count,
      of: Math.max(count, this.deps.settings(run.project).rounds),
      role,
      ferrets: works.flatMap(seat => (seat.ferret === null ? [] : [seat.ferret])),
      ...(waitsFor === undefined ? {} : { waitsFor: waitsFor.slice(0, MAX_WAITS) }),
    };
  }
}
