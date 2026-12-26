/**
 * TELLING WHAT WAS DECIDED. A loop never tells anybody from memory: what it decides is ONE transaction with the rows that tell it
 * (`Ledger.decide`), and this delivers those rows afterwards: the Board's move (built after a pass, held for the owner after a stop), the
 * note on the task, the message to the lead. Each part is recorded when it lands and a refused one is tried again at the next look, so a
 * restart in between neither loses a word nor says it twice. Rows of the loop before this one are delivered the same way.
 */
import { smallNotesOf } from '../../../contract/index.ts';
import type { PassWords } from '../rebuild/ports.ts';
import type { RoundStore } from '../round-store.ts';
import { stoppedWhen, tripKey } from './breaker.ts';
import { forLead, passWords, tripWords } from './lead-words.ts';
import type { Ledger, PendingEntry } from './ledger.ts';
import { readPlacement } from './placement.ts';
import type { RoundBoard, RoundFerrets, RoundGit, RoundWake } from './ports.ts';
import type { RunStore } from './run-store.ts';
import { readRoundLedger } from './snapshot.ts';

export interface DeliveryDeps {
  readonly rounds: RoundStore;
  readonly runs: Pick<RunStore, 'get'>;
  readonly ledger: Pick<Ledger, 'pending' | 'progress'>;
  readonly board: Pick<RoundBoard, 'facts' | 'built' | 'stage' | 'hold' | 'note'>;
  readonly ferrets: Pick<RoundFerrets, 'standing' | 'leadStanding'>;
  readonly git: RoundGit;
  readonly wake: RoundWake;
  /** The loop's own words of its pass; `undefined` for a pass of the loop before it, which is told in the words below. */
  readonly passWords: PassWords;
  readonly nowMs: () => number;
  readonly warn: (what: string, detail: Readonly<Record<string, string | number | boolean | null | undefined>>) => void;
}

/** How long a line the lead's inbox keeps refusing is tried before it is given up (the board note alone stands). */
const OUTBOX_GIVE_UP_MS = 24 * 60 * 60_000;

/** What `stale` answers when the lead is not known yet (the records are still loading): the entry is neither told nor voided. */
const LEAD_NOT_KNOWN: unique symbol = Symbol('lead-not-known');

export class OutboxDelivery {
  constructor(private readonly deps: DeliveryDeps) {}

  /** The send id of an outbox row: its key, so a repeat is a no-op at the lead's inbox. */
  private sendId(entry: PendingEntry): string {
    const visit = entry.terminal ? '' : `v${String(entry.visit)}:`;
    return `round:${entry.task}:g${String(entry.generation)}:${String(entry.round)}:${visit}${entry.kind}`;
  }

  /** Delivers what is owed: each part once, each recorded, a refused one tried again next tick. */
  async deliverAll(): Promise<void> {
    for (const entry of await this.deps.ledger.pending()) {
      try {
        await this.deliver(entry);
      } catch (error) {
        this.deps.warn('a round message could not be delivered', {
          task: entry.task,
          kind: entry.kind,
          error: String(error),
        });
      }
    }
  }

  /** Why an entry is no longer worth telling, or `undefined` when it still is. */
  private async stale(entry: PendingEntry): Promise<string | typeof LEAD_NOT_KNOWN | undefined> {
    // Whether the lead is known comes BEFORE the clock: right after a start the records are loading, and an entry must not be struck out then.
    // What is owed to a lead that has ENDED is never struck out by the clock: the lead is told when it runs again (an item says so meanwhile).
    if (this.deps.nowMs() - entry.createdAt > OUTBOX_GIVE_UP_MS) {
      if (entry.recipient === entry.lead && (await this.deps.ferrets.leadStanding(entry.lead)) === 'unknown')
        return LEAD_NOT_KNOWN;
      if (!(await this.leadHasEnded(entry))) return 'it was not delivered within a day';
    }
    // A stored decision is told whatever the run does next. A wait or a wake is about a moment: gone with the moment.
    if (!entry.terminal) {
      if (entry.runState !== 'active' || entry.runGeneration !== entry.generation)
        return 'the run it was about is over';
      const round = await this.deps.rounds.round(entry.task, entry.round);
      if (round === undefined || round.state === 'closed' || round.visit !== entry.visit)
        return 'the head it was about has moved on';
    }
    const { message } = entry;
    if (message.type === 'text' && !message.wake) return undefined;
    // The lead is told while it exists; a reviewer while it lives.
    if (entry.recipient === entry.lead) {
      const standing = await this.deps.ferrets.leadStanding(entry.recipient);
      if (standing === 'unknown') return LEAD_NOT_KNOWN;
      return standing === 'gone' ? `${entry.recipient} is gone` : undefined;
    }
    return (await this.deps.ferrets.standing(entry.recipient)) !== 'live' ? `${entry.recipient} is gone` : undefined;
  }

  /** The lead of this run is there (a record) and not running: it ended, it is not gone. */
  private async leadHasEnded(entry: PendingEntry): Promise<boolean> {
    return (
      entry.recipient === entry.lead &&
      (await this.deps.ferrets.leadStanding(entry.lead)) === 'live' &&
      (await this.deps.ferrets.standing(entry.lead)) !== 'live'
    );
  }

  /**
   * Whether a NEWER run of the task exists NOW. Read fresh right before the Board is asked, never from the entry (its `runGeneration`
   * was read when the pass began, and the rows before it can take minutes): the owner's Go on may have started the next run since,
   * and an older run's trip or pass must then neither move the task (stalled/built under a run that works) nor tell the lead so.
   */
  private async newerRun(entry: PendingEntry): Promise<boolean> {
    const run = await this.deps.runs.get(entry.task);
    return run !== undefined && run.generation > entry.generation;
  }

  /**
   * Why the WORDS of a terminal row are no longer true, read fresh right before they are told (the Board's answer to a trip is kept
   * first, and a lead that has ended leaves the text owed for a day):
   *  1. a newer run exists (any trip, moved or not, and the end text of an older run);
   *  2. for a trip that really STALLED the task (the Board said moved), the Board no longer holds THIS trip's question: the owner
   *     already answered it. A refused stall and a trip that FAILED the task never made a hold, so the check never applies to them
   *     (it would swallow their text); a Board that cannot be read THROWS here and the row stays owed.
   */
  private async wordsGone(entry: PendingEntry, built: string | null): Promise<string | undefined> {
    const { message } = entry;
    const trip = message.type === 'trip' ? message : undefined;
    if (trip === undefined && !(message.type === 'text' && entry.kind.startsWith('end:'))) return undefined;
    if (await this.newerRun(entry)) return 'a newer run was started';
    if (trip?.stage !== 'stalled' || built === null) return undefined;
    if ((JSON.parse(built) as { moved?: boolean }).moved !== true) return undefined;
    const held = await this.deps.board.hold(entry.task);
    if (held === undefined) return undefined;
    return held.hold?.ask === tripKey(entry.task, entry.generation, entry.round)
      ? undefined
      : 'the owner already answered it';
  }

  /**
   * Whether a round that was not finished is told too late: its line says that the loop goes on and how to end it. Once that run is over, or a
   * newer one works, the lead must not read it (it would end the wrong run); the note on the task stands. Read fresh, as in {@link newerRun}.
   */
  private async goesOnNoMore(entry: PendingEntry): Promise<boolean> {
    if (entry.kind !== 'missed') return false;
    const run = await this.deps.runs.get(entry.task);
    return run !== undefined && (run.generation > entry.generation || run.state !== 'active');
  }

  private async deliver(entry: PendingEntry): Promise<void> {
    const { ledger, board, wake } = this.deps;
    const why = await this.stale(entry);
    // The lead is not known yet (a restart still loading its records): the entry stays owed, untouched, for the next tick.
    if (why === LEAD_NOT_KNOWN) return;
    if (why !== undefined) return await ledger.progress(entry, { voided: why });
    const { message } = entry;
    let text = message.type === 'text' ? message.text : '';
    let current = entry;
    if (message.type === 'pass') {
      // The board moves first, once; what it answered is kept so a retry tells the same words.
      let built = entry.built;
      if (built === null) {
        if (await this.newerRun(entry)) return await ledger.progress(entry, { voided: 'a newer run was started' });
        const facts = await board.facts(entry.task);
        const unchanged = facts?.specApproved === true && facts.specDigest === message.spec;
        const moved = unchanged
          ? await board.built(entry.task, message.sha, message.spec)
          : { moved: false as const, reason: 'the approved spec changed after the rounds passed' };
        built = JSON.stringify(moved);
        await ledger.progress(entry, { built });
        current = { ...entry, built };
      }
      const move = JSON.parse(built) as { moved: boolean; reason?: string };
      const told = await this.deps.passWords(entry, message.sha, move);
      text = told ?? (await this.earlierPass(entry, move, message));
    }
    if (message.type === 'trip') {
      // The Board moves first, and what it answered is KEPT at once (its own part of the row): a retry then never asks the Board
      // again, so it can neither lose the hold nor put it back after the owner's disposition. The OWNER'S ITEM is not raised here: the
      // owner-items reconcile raises it while the Board's hold stands (the task is the truth, the item its picture), so this row only
      // moves the task and tells the lead. A refusal throws and the row is tried again from where it stopped.
      const key = tripKey(entry.task, entry.generation, entry.round);
      let built = entry.built;
      if (built === null) {
        if (await this.newerRun(entry)) return await ledger.progress(entry, { voided: 'a newer run was started' });
        // The hold the Board writes names this question (the trip's own key): the owner's disposition is the answer to it.
        built = JSON.stringify(await board.stage(entry.task, { stage: message.stage, words: message.text, ask: key }));
        await ledger.progress(entry, { built });
        current = { ...entry, built };
      }
      text = this.tripText(entry, JSON.parse(built) as { moved: boolean; reason?: string }, message);
    }
    const gone = await this.wordsGone(entry, current.built);
    if (gone !== undefined) return await ledger.progress(current, { voided: gone });
    if ((message.type !== 'text' || message.note) && !entry.noted) {
      await board.note(entry.task, entry.lead, text);
      await ledger.progress(current, { noted: true });
    }
    if ((message.type !== 'text' || message.wake) && !entry.sent) {
      if (await this.goesOnNoMore(entry))
        return await ledger.progress(current, { voided: 'the run it was about is over' });
      const sent = await wake.send(
        entry.recipient,
        this.sendId(entry),
        message.type !== 'text' || message.note ? forLead(entry.task, text) : `${entry.task}: ${text}`,
      );
      if (!sent) return await ledger.progress(current, { tried: true });
      await ledger.progress(current, { sent: true });
    }
    await ledger.progress(current, { done: true });
  }

  private tripText(
    entry: PendingEntry,
    moved: { readonly moved: boolean; readonly reason?: string },
    message: Extract<PendingEntry['message'], { type: 'trip' }>,
  ): string {
    return tripWords({
      task: entry.task,
      when: stoppedWhen(entry.round),
      text: message.text,
      stage: message.stage,
      moved: moved.moved,
      ...(moved.reason === undefined ? {} : { reason: moved.reason }),
    });
  }

  /** A pass of the loop before this one. The small notes and the place of the work are read now: the stored row never carried them. */
  private async earlierPass(
    entry: PendingEntry,
    moved: { readonly moved: boolean; readonly reason?: string },
    message: Extract<PendingEntry['message'], { type: 'pass' }>,
  ): Promise<string> {
    const small = smallNotesOf((await readRoundLedger(this.deps.rounds, entry, undefined)).rounds).length;
    return passWords({
      task: entry.task,
      sha: message.sha,
      moved: moved.moved,
      ...(moved.reason === undefined ? {} : { reason: moved.reason }),
      pr: message.pr,
      prLinks: message.prLinks ?? 0,
      notes: message.unverified + small,
      placed: await readPlacement(this.deps, entry.task, message.sha),
    });
  }
}
