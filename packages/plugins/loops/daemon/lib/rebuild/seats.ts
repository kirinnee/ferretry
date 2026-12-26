/**
 * FILLING ONE SEAT. A seat is one job in a round; a ferret is started for it, its word is waited for, and one that never says it is
 * replaced as often as the seat allows. Everything a start needs is saved before it (`Ledger.intend`), so a restart starts the saved
 * ferret and never a second one. A seat's clock runs only while its ferret does: not while it stands in the start line, and not while
 * a start is refused (no room, a login that is used up): that is tried again at every look, and the lead is told once.
 */
import type { LoopRole } from '../../../contract/index.ts';
import { STORED_ROLE } from '../../../contract/index.ts';
import type { Epoch, Ledger } from '../rounds/ledger.ts';
import { idOfNextLaunch, launchNumber, MAX_LAUNCH_FAILURES } from '../rounds/start-again.ts';
import { inLine } from './line-words.ts';
import type { LoopFerrets, SeatStop } from './ports.ts';
import type { SeatRow, SeatStore } from './seat-store.ts';

/** How exact the clock of a waiting ferret is kept: one write a minute, not one at every look. */
const WAIT_NOTED_MS = 60_000;

export interface SeatDeps {
  readonly ledger: Pick<Ledger, 'intend' | 'launched' | 'promptOf' | 'startAgain'>;
  readonly seats: SeatStore;
  readonly ferrets: LoopFerrets;
  readonly nowMs: () => number;
  /** A log line for the people who run the machine; the lead and the owner hear nothing through it. */
  readonly warn: (what: string, detail: Readonly<Record<string, string | number | boolean | null | undefined>>) => void;
}

export interface Seat {
  readonly slot: string;
  readonly role: LoopRole;
  readonly runtime: string;
  readonly minutes: number;
  /** How many ferrets may sit here, one after another. */
  readonly attempts: number;
  /** The commit the seat is about; for a builder the base. */
  readonly sha: string;
  readonly prompt: () => Promise<string>;
  /** Whether this ferret has said what the seat asks for. */
  readonly answered: (ferret: string) => Promise<boolean>;
}

export interface SeatPlace {
  readonly epoch: Epoch;
  readonly lead: string;
  readonly folder: string;
  /** Why nothing new may start now (a halt, a settings file that does not check). */
  readonly shut: (leaveOut?: string) => Promise<string | undefined>;
  /** Asked right before every start: is this still the round to start for? */
  readonly holds: () => Promise<boolean>;
  /** Notes a start as under way for this project (the count of living ferrets adds it) and answers how to take the note away again. */
  readonly note: () => () => void;
}

export type SeatState =
  | { readonly kind: 'answered'; readonly ferret: string }
  | { readonly kind: 'runs'; readonly ferret: string }
  | { readonly kind: 'waits'; readonly why: string; readonly ferret?: string }
  /** Its start fails, and waiting does not cure that. */
  | { readonly kind: 'fails'; readonly why: string }
  /** The round is no longer the one this was asked for: the next look reads what stands. */
  | { readonly kind: 'moved' }
  /** Nobody is left to sit here. */
  | { readonly kind: 'lost'; readonly why: string };

/** The builder's turn, as its row says it. */
export type TurnState =
  | SeatState
  | { readonly kind: 'ended'; readonly ferret: string; readonly overTime?: true; readonly stop?: SeatStop };

export class Seats {
  constructor(private readonly deps: SeatDeps) {}

  requestId(epoch: Epoch, slot: string, attempt: number): string {
    return `rebuild:${epoch.task}:g${String(epoch.generation)}:${String(epoch.n)}:${slot}:${String(attempt)}`;
  }

  /** Looks at a seat and does what it is due: starts its first ferret, or the next one after a ferret that never answered. */
  async fill(at: SeatPlace, seat: Seat, rows: readonly SeatRow[]): Promise<SeatState> {
    const mine = rows.filter(row => row.slot === seat.slot);
    for (const row of mine)
      if (row.ferret !== null && (await seat.answered(row.ferret))) return { kind: 'answered', ferret: row.ferret };
    const last = mine.at(-1);
    if (last === undefined) return await this.begin(at, seat, 1);
    if (last.ferret === null) {
      const started = await this.launch(at, last);
      return started.kind === 'lost' ? await this.next(at, seat, last, started.why) : started;
    }
    const state = await this.look(last, last.ferret, last.startedAt ?? last.savedAt, seat.minutes);
    if (state.kind !== 'ended') return state;
    // It may have spoken between the first question and its end.
    if (await seat.answered(last.ferret)) return { kind: 'answered', ferret: last.ferret };
    return await this.next(at, seat, last, `the ${seat.role} ended without an answer (${last.ferret})`);
  }

  private async next(at: SeatPlace, seat: Seat, last: SeatRow, why: string): Promise<SeatState> {
    return last.visit < seat.attempts ? await this.begin(at, seat, last.visit + 1) : { kind: 'lost', why };
  }

  private async begin(at: SeatPlace, seat: Seat, attempt: number): Promise<SeatState> {
    const row = await this.save(at, seat, attempt, await seat.prompt());
    return row === undefined ? { kind: 'moved' } : await this.launch(at, row);
  }

  /** Writes down what a ferret will be started with. `undefined`: the round is no longer the one this was asked for. */
  async save(
    at: SeatPlace,
    seat: Pick<Seat, 'slot' | 'role' | 'runtime' | 'sha'>,
    attempt: number,
    prompt: string,
  ): Promise<SeatRow | undefined> {
    const { epoch } = at;
    const intent = {
      slot: seat.slot,
      visit: attempt,
      role: STORED_ROLE[seat.role],
      requestId: this.requestId(epoch, seat.slot, attempt),
      runtime: seat.runtime,
      title: `${seat.role} · ${epoch.task} round ${String(epoch.n)}`,
      prompt,
      baseSha: seat.sha,
    };
    const savedAt = this.deps.nowMs();
    if (!(await this.deps.ledger.intend(epoch, intent, savedAt))) return undefined;
    const { prompt: _prompt, ...saved } = intent;
    const { task, n: round, generation } = epoch;
    return { ...saved, task, round, generation, ferret: null, savedAt, startedAt: null };
  }

  /**
   * Only the COUNTING goes one after another (the cap of living loop ferrets is asked and the start is noted as under way, then the line is left):
   * a start that never answers costs one place, it never holds the starts of every loop.
   */
  private counting: Promise<unknown> = Promise.resolve();

  /** Starts a saved ferret. A ferret nothing could record (the run ended meanwhile) is stopped again: nobody else knows it. */
  async launch(at: SeatPlace, row: SeatRow): Promise<SeatState> {
    const prompt = await this.deps.ledger.promptOf(row);
    const counted = this.counting.then(async () => await this.counted(at, prompt));
    // The line never fails itself: a count that failed is this start's own error, and the next start still gets its turn.
    this.counting = counted.then(
      () => undefined,
      () => undefined,
    );
    const passed = await counted;
    if (passed.kind === 'refused') return passed.state;
    try {
      return await this.start(at, row, passed.prompt, passed.done);
    } finally {
      passed.done();
    }
  }

  private async counted(
    at: SeatPlace,
    prompt: string | undefined,
  ): Promise<{ kind: 'refused'; state: SeatState } | { kind: 'passed'; prompt: string; done: () => void }> {
    const shut = await at.shut();
    if (shut !== undefined) return { kind: 'refused', state: { kind: 'waits', why: shut } };
    if (prompt === undefined || !(await at.holds())) return { kind: 'refused', state: { kind: 'moved' } };
    return { kind: 'passed', prompt, done: at.note() };
  }

  private async start(at: SeatPlace, row: SeatRow, prompt: string, noteDone: () => void): Promise<SeatState> {
    const { ledger, ferrets, nowMs } = this.deps;
    const started = await ferrets.start({
      requestId: row.requestId,
      lead: at.lead,
      folder: at.folder,
      runtime: row.runtime,
      title: row.title,
      prompt,
    });
    if (!started.ok) {
      const { kind, why } = started.error;
      if (kind === 'over') return await this.again(at, row, why);
      return { kind: kind === 'waits' ? 'waits' : 'fails', why };
    }
    const { ferret } = started.value;
    if (!(await ledger.launched(row, ferret, at.lead, nowMs()))) {
      noteDone();
      await ferrets.stopAll(ferret, 'the loop ended while it was starting');
      return { kind: 'moved' };
    }
    // Recorded now: the count reads it from its row, and the note is taken away so it is not counted twice.
    noteDone();
    const { waitsFor } = await ferrets.look(ferret);
    return waitsFor === undefined ? { kind: 'runs', ferret } : { kind: 'waits', why: inLine(waitsFor), ferret };
  }

  /**
   * A launch whose program showed no box in time is over: nothing of it lives and its request id is used up. The SAME seat goes on under a new
   * id (`start-again.ts`), written in one guarded step that holds only while this run and round are still the ones, and is launched at the
   * NEXT look: one launch per look, the owner's stop read before each. The lead hears nothing before the last of three; then the round is
   * missed with the last launch's own sentence.
   */
  private async again(at: SeatPlace, row: SeatRow, why: string): Promise<SeatState> {
    const next = idOfNextLaunch(row.requestId);
    if (next === undefined)
      return { kind: 'lost', why: `could not be started, tried ${String(MAX_LAUNCH_FAILURES)} times: ${why}` };
    if (!(await this.deps.ledger.startAgain(row, next))) return { kind: 'moved' };
    this.deps.warn('a seat is started again after a launch that never ran', {
      task: at.epoch.task,
      round: at.epoch.n,
      slot: row.slot,
      launch: launchNumber(next),
      why,
    });
    return { kind: 'moved' };
  }

  /** Where a started ferret stands; one past its time is asked to stop, with its helpers, and counts as ended. */
  async look(row: SeatRow, ferret: string, since: number, minutes: number): Promise<TurnState> {
    const { ferrets, seats, nowMs } = this.deps;
    const seen = await ferrets.look(ferret);
    if (seen.standing !== 'live')
      return seen.stop === undefined ? { kind: 'ended', ferret } : { kind: 'ended', ferret, stop: seen.stop };
    if (seen.waitsFor !== undefined) {
      if (nowMs() - since >= WAIT_NOTED_MS) await seats.stillWaits(row, ferret, nowMs());
      return { kind: 'waits', why: inLine(seen.waitsFor), ferret };
    }
    if (nowMs() - since <= minutes * 60_000) return { kind: 'runs', ferret };
    await ferrets.stopAll(ferret, `its ${String(Math.round(minutes))} minutes are over`);
    return { kind: 'ended', ferret, overTime: true };
  }
}
