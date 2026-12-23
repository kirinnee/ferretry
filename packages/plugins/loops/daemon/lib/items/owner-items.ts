/**
 * THE OWNER ITEMS RECONCILE (Loops' side of "he approves a watch and frees a stopped loop on the agenda").
 *
 * THE RULE: the WATCH or the TASK is the truth; the agenda item is its picture. This class never decides anything for the owner and
 * applies no answer: the item carries Loops' own buttons (the `ask:loops` renderer), which call the ordinary routes, so who may
 * approve, unlock, passkey, grants and audit are exactly today's.
 *
 *  - RAISE, once per key (a raise key names its item for life, so a repeat and a dismissed item are never asked again): a watch that is
 *    active and not approved (`loops.watch:<task>:<digest>`), and a tripped run whose task still holds that run's `loops.trip:` hold
 *    (`loops.held:<task>:g<n>:<round>`).
 *  - CLOSE an open item when it is no longer true (approved, stopped, a new digest, the hold lifted, answered, dropped). The lead (and a
 *    watch's creator) is told FIRST under a fixed send id and the item closes AFTER: the open item is the marker, so a crash between the
 *    two sends no second message. A lead that could not be told for a reason other than being gone keeps the item open for the next pass.
 *  - OLD ITEMS: an open item under the old plain key `loops.trip:` is closed (`superseded`); the hold still standing gets the new key.
 *
 * It runs at boot, after a watch starts, is approved or stops, and every 15 seconds. One pass at a time; a failed pass is retried by
 * the next one and never throws.
 */
import type { AskFindQuery, AskRow, AsksApiV2, CloseInput, RaiseInput } from '@ferretry/core-asks/contract/v2';
import { createHash } from 'node:crypto';
import {
  heldAskKey,
  HELD_ASK_PREFIX,
  loopsAskCardOf,
  OLD_TRIP_ASK_PREFIX,
  WATCH_ASK_PREFIX,
  watchAskKey,
} from '../../../contract/index.ts';
import {
  heldClosedWords,
  heldItemTitle,
  heldItemWhy,
  refusedAnswerWords,
  watchClosedWords,
  watchItemTitle,
  watchItemWhy,
} from './texts.ts';

/** The part of the Asks port this reconcile uses. */
export type ItemsAsks = Pick<AsksApiV2, 'raise' | 'find' | 'show' | 'close' | 'registerSource'>;

/** A watch as the reconcile reads it. */
export interface WatchFacts {
  readonly task: string;
  readonly state: 'active' | 'stopped' | 'ended';
  readonly approval: 'approved' | 'pending';
  readonly digest: string;
  readonly lead: string;
  readonly creator: string;
}

export interface TrippedRun {
  readonly task: string;
  readonly generation: number;
  readonly lead: string;
}

export interface HoldFacts {
  readonly stage: string | undefined;
  readonly hold: { readonly ask: string; readonly words: string } | undefined;
}

export interface ItemsDeps {
  readonly asks: () => ItemsAsks | undefined;
  readonly watches: {
    /** Every ACTIVE watch that is not approved now. */
    waiting(): Promise<readonly WatchFacts[]>;
    /** One watch, or `undefined` when the task has none. */
    read(task: string): Promise<WatchFacts | undefined>;
  };
  readonly runs: {
    /** The tripped runs, newest first (bounded). */
    tripped(): Promise<readonly TrippedRun[]>;
    leadOf(task: string): Promise<string | undefined>;
  };
  readonly board: { hold(task: string): Promise<HoldFacts | undefined> };
  /** Tells a ferret once per `sendId`; `false` when it could not be delivered now. */
  readonly tell: (ferret: string, sendId: string, message: string) => Promise<boolean>;
  readonly leadExists: (ferret: string) => Promise<boolean>;
  readonly warn: (what: string, detail: Readonly<Record<string, string>>) => void;
}

const OPEN = ['open'] as const;
const ANY_STATE = ['open', 'answered', 'dismissed', 'archived'] as const;
/** The most items one find pass reads of one kind; a longer list is read on the next passes as these close. */
const PAGE = 100;
const MAX_PAGES = 20;
const HOLD_KEY = /^loops\.trip:(F[1-9][0-9]*):g([1-9][0-9]*):(0|[1-9][0-9]*)$/u;

const requestIdOf = (what: string, key: string): string =>
  `loops.${what}:${createHash('sha256').update(key).digest('hex').slice(0, 24)}`;

export class OwnerItems {
  #running: Promise<void> | undefined;
  #again = false;
  #registeredOn: ItemsAsks | undefined;

  constructor(private readonly deps: ItemsDeps) {}

  /** One pass now (or after the one in flight). Never throws. */
  reconcile(): Promise<void> {
    if (this.#running !== undefined) {
      this.#again = true;
      return this.#running;
    }
    const run = (async () => {
      do {
        this.#again = false;
        try {
          await this.pass();
        } catch (error) {
          this.deps.warn('the owner items could not be reconciled', { error: String(error) });
        }
      } while (this.#again);
    })().finally(() => {
      this.#running = undefined;
    });
    this.#running = run;
    return run;
  }

  private async pass(): Promise<void> {
    const asks = this.deps.asks();
    if (asks === undefined) return;
    this.refuseGenericAnswers(asks);
    await this.closeOld(asks);
    await this.watchItems(asks);
    await this.heldItems(asks);
  }

  // ── a generic answer is refused ─────────────────────────────────────────────────────────────────────────────────────────

  /**
   * An answer from the CLI or a connector would close the item and spend its key without the owner's buttons ever running, so Loops'
   * own source refuses every one (as Vault's does for its input cards). What the owner typed is not lost: it is told to the lead and
   * quoted back in the refusal.
   */
  private refuseGenericAnswers(asks: ItemsAsks): void {
    if (this.#registeredOn === asks) return;
    this.#registeredOn = asks;
    asks.registerSource({
      apply: async applying => {
        const typed = applying.answer.text;
        let sentTo: string | undefined;
        const card = loopsAskCardOf(applying.raiseKey);
        if (typed !== undefined && card !== undefined) {
          const lead =
            card.kind === 'watch'
              ? (await this.deps.watches.read(card.task))?.lead
              : await this.deps.runs.leadOf(card.task);
          if (lead !== undefined) {
            const told = await this.deps.tell(
              lead,
              `loops.words:${applying.answerId}`,
              `${card.task}: the owner wrote on its item: “${typed}”`,
            );
            if (told) sentTo = lead;
          }
        }
        return { refused: refusedAnswerWords(typed, sentTo) };
      },
    });
  }

  // ── old items ───────────────────────────────────────────────────────────────────────────────────────────────────────────

  private async closeOld(asks: ItemsAsks): Promise<void> {
    for (const row of await this.openRows(asks, OLD_TRIP_ASK_PREFIX))
      await this.close(asks, row, { reason: 'superseded' }, 'closed-old');
  }

  // ── watches ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

  private async watchItems(asks: ItemsAsks): Promise<void> {
    const waiting = await this.deps.watches.waiting();
    const wanted = new Set(waiting.map(watch => watchAskKey(watch.task, watch.digest)));
    for (const watch of waiting) {
      const key = watchAskKey(watch.task, watch.digest);
      if (await this.exists(asks, key)) continue;
      await asks.raise(
        {
          kind: 'reply',
          title: watchItemTitle(watch.task),
          why: watchItemWhy(watch),
          urgency: 2,
          about: { kind: 'task', ref: watch.task },
          raisedBy: 'daemon',
        } satisfies RaiseInput,
        { requestId: requestIdOf('raise', key), raiseKey: key },
      );
    }
    for (const row of await this.openRows(asks, WATCH_ASK_PREFIX)) {
      const full = await asks.show(row.id);
      const card = loopsAskCardOf(full?.raiseKey);
      if (full === undefined || card?.kind !== 'watch') continue;
      if (wanted.has(watchAskKey(card.task, card.digest))) continue;
      const now = await this.deps.watches.read(card.task);
      const how =
        now === undefined || now.state !== 'active'
          ? 'withdrawn'
          : now.digest === card.digest && now.approval === 'approved'
            ? 'approved'
            : 'superseded';
      const told =
        now === undefined
          ? true
          : await this.tellAll(
              [now.lead, now.creator === 'owner' ? undefined : now.creator],
              `loops.watch-closed:${card.task}:${card.digest}`,
              watchClosedWords(card.task, how),
            );
      if (!told) continue;
      await this.close(asks, row, { reason: how }, 'closed-watch');
    }
  }

  // ── stopped loops ───────────────────────────────────────────────────────────────────────────────────────────────────────

  private async heldItems(asks: ItemsAsks): Promise<void> {
    const wanted = new Map<string, { readonly task: string; readonly hold: string }>();
    for (const run of await this.deps.runs.tripped()) {
      const board = await this.deps.board.hold(run.task);
      const hold = board?.stage === 'stalled' ? board.hold : undefined;
      const parts = hold === undefined ? null : HOLD_KEY.exec(hold.ask);
      if (hold === undefined || parts === null || Number(parts[2]) !== run.generation) continue;
      const round = Number(parts[3]);
      const key = heldAskKey(run.task, run.generation, round);
      wanted.set(key, { task: run.task, hold: hold.ask });
      if (await this.exists(asks, key)) continue;
      const facts = { task: run.task, round, words: hold.words };
      await asks.raise(
        {
          kind: 'reply',
          title: heldItemTitle(facts),
          why: heldItemWhy(facts),
          urgency: 2,
          about: { kind: 'task', ref: run.task },
          raisedBy: 'daemon',
        } satisfies RaiseInput,
        { requestId: requestIdOf('raise', key), raiseKey: key },
      );
    }
    for (const row of await this.openRows(asks, HELD_ASK_PREFIX)) {
      const full = await asks.show(row.id);
      const card = loopsAskCardOf(full?.raiseKey);
      if (full === undefined || card?.kind !== 'held') continue;
      if (wanted.has(heldAskKey(card.task, card.generation, card.round))) continue;
      const board = await this.deps.board.hold(card.task);
      // Another trip holds the task now: this item is superseded by that one's, with nothing to tell.
      const words = board?.hold === undefined ? heldClosedWords(card.task, board?.stage) : undefined;
      const lead = words === undefined ? undefined : await this.deps.runs.leadOf(card.task);
      const told =
        words === undefined || lead === undefined
          ? true
          : await this.tellAll(
              [lead],
              `loops.held-closed:${card.task}:g${String(card.generation)}:${String(card.round)}`,
              words,
            );
      if (!told) continue;
      await this.close(asks, row, { reason: board?.hold === undefined ? 'withdrawn' : 'superseded' }, 'closed-held');
    }
  }

  // ── shared ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

  /** Whether an item under `key` exists in ANY state: a closed or dismissed one is never asked again. */
  private async exists(asks: ItemsAsks, key: string): Promise<boolean> {
    return (await asks.find({ key, state: [...ANY_STATE], limit: 1 })).rows.length > 0;
  }

  /** Every OPEN item this plugin raised under a key that starts with `prefix`, paged. */
  private async openRows(asks: ItemsAsks, prefix: string): Promise<readonly AskRow[]> {
    const rows: AskRow[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_PAGES; page += 1) {
      const query: AskFindQuery = {
        keyPrefix: prefix,
        state: [...OPEN],
        limit: PAGE,
        ...(cursor === undefined ? {} : { cursor }),
      };
      const answer = await asks.find(query);
      rows.push(...answer.rows);
      if (answer.next === null) break;
      cursor = answer.next;
    }
    return rows;
  }

  private async close(asks: ItemsAsks, row: AskRow, input: CloseInput, what: string): Promise<void> {
    await asks.close(row.id, input, { requestId: requestIdOf(what, `${row.id}:${input.reason}`) });
  }

  /**
   * Tells each ferret once under `sendId:<ferret>`. A ferret that no longer exists is skipped (nobody to tell); one that exists and
   * could not be told now holds the item open for the next pass. `true` once everybody who can be told was.
   */
  private async tellAll(ferrets: readonly (string | undefined)[], sendId: string, message: string): Promise<boolean> {
    let all = true;
    for (const ferret of new Set(ferrets.filter((each): each is string => each !== undefined))) {
      if (!(await this.deps.leadExists(ferret))) continue;
      if (!(await this.deps.tell(ferret, `${sendId}:${ferret}`, message))) all = false;
    }
    return all;
  }
}
