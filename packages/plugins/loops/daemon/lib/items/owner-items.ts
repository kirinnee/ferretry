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
import type { LeadStanding } from '../lead-standing.ts';
import type { MovedBy } from './texts.ts';
import {
  heldAskKey,
  HELD_ASK_PREFIX,
  LIMIT_ASK_PREFIX,
  limitAskKey,
  limitKeyOf,
  loopsAskCardOf,
  OLD_TRIP_ASK_PREFIX,
  WATCH_ASK_PREFIX,
  watchAskKey,
} from '../../../contract/index.ts';
import {
  heldClosedMessages,
  heldItemContext,
  heldItemTitle,
  heldItemWhy,
  limitItemContext,
  limitItemTitle,
  limitItemWhy,
  refusedAnswerWords,
  watchClosedWords,
  watchItemContext,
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
  /** The lead's folder; `undefined` when it cannot be read now. */
  readonly folder: string | undefined;
  readonly lead: string;
  readonly creator: string;
}

/** A watch the wakes-a-day limit stopped. */
export interface LimitStop {
  readonly task: string;
  readonly generation: number;
  readonly limit: number;
  readonly lead: string;
}

export interface TrippedRun {
  readonly task: string;
  readonly generation: number;
  readonly lead: string;
}

export interface HoldFacts {
  readonly stage: string | undefined;
  /** The reason of the task's newest stage move or drop: what the owner's answer wrote (`more rounds: <his words>`). */
  readonly lastReason?: string | undefined;
  readonly lastBy?: MovedBy | undefined;
  /** The task's owner ferret (the one that may write a new spec), when its owner is a ferret. */
  readonly owner?: string | undefined;
  /** The task's own title, for the words the owner reads. */
  readonly title?: string | undefined;
  readonly hold: { readonly ask: string; readonly words: string } | undefined;
}

export interface ItemsDeps {
  /** Whether a waiting watch is raised on the agenda at all (`WATCH_APPROVAL_ON_AGENDA`); off: no watch item, and an open one is closed silently. */
  readonly watchApprovalOnAgenda?: boolean | undefined;
  readonly asks: () => ItemsAsks | undefined;
  readonly watches: {
    /** Every ACTIVE watch that is not approved now. */
    waiting(): Promise<readonly WatchFacts[]>;
    /** One watch, or `undefined` when the task has none. */
    read(task: string): Promise<WatchFacts | undefined>;
    /** Every watch the wake limit stopped, on the start the task still holds; `undefined` when that cannot be read (unknown is NOT none). */
    limitStopped(): Promise<readonly LimitStop[] | undefined>;
  };
  readonly runs: {
    /** The tripped runs, newest first (bounded). */
    tripped(): Promise<readonly TrippedRun[]>;
    leadOf(task: string): Promise<string | undefined>;
  };
  readonly board: { hold(task: string): Promise<HoldFacts | undefined> };
  /** Tells a ferret once per `sendId`; `false` when it could not be delivered now. */
  readonly tell: (ferret: string, sendId: string, message: string) => Promise<boolean>;
  readonly leadStanding: (ferret: string) => Promise<LeadStanding>;
  readonly warn: (what: string, detail: Readonly<Record<string, string>>) => void;
}

const OPEN = ['open'] as const;
const ANY_STATE = ['open', 'answered', 'dismissed', 'archived'] as const;
/** The most items one find pass reads of one kind; a longer list is read on the next passes as these close. */
const PAGE = 100;
/** How many times one digest is asked about at most (it returns only when its folder does). */
const MAX_ASKED = 20;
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
    // Each part on its own: one that fails (a store that is down) never keeps the others from being looked at.
    await this.each('old items could not be closed', 'old', () => this.closeOld(asks));
    await this.each('the watch items could not be looked at', 'watches', () => this.watchItems(asks));
    await this.each('the limit items could not be looked at', 'limits', () => this.limitItems(asks));
    await this.each('the stopped-loop items could not be looked at', 'held', () => this.heldItems(asks));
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
      await this.each('an old item could not be closed', row.id, () =>
        this.close(asks, row, { reason: 'superseded' }, 'closed-old'),
      );
  }

  // ── watches ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

  private async watchItems(asks: ItemsAsks): Promise<void> {
    // Approval from the agenda is switched off (`WATCH_APPROVAL_ON_AGENDA`): no watch item is raised, and one an earlier build raised is
    // closed without a word to anyone (nothing was decided; the watch itself is untouched and is approved by its command).
    if (this.deps.watchApprovalOnAgenda !== true) {
      for (const row of await this.openRows(asks, WATCH_ASK_PREFIX))
        await this.each('a watch item could not be closed', row.id, () =>
          this.close(asks, row, { reason: 'withdrawn' }, 'closed-watch'),
        );
      return;
    }
    // A watch whose lead is GONE has nobody to wake and is never asked about: its item closes. A lead not known yet (records loading)
    // changes nothing either way: no item is raised and an open one is left exactly as it is.
    const standing = new Map<string, LeadStanding>();
    for (const watch of await this.deps.watches.waiting())
      standing.set(watch.task, await this.deps.leadStanding(watch.lead));
    const waiting = (await this.deps.watches.waiting()).filter(watch => standing.get(watch.task) === 'live');
    const wanted = new Set(
      (await this.deps.watches.waiting())
        .filter(watch => standing.get(watch.task) !== 'gone')
        .map(watch => `${watch.task}:${watch.digest}`),
    );
    for (const watch of waiting) {
      await this.each('a watch item could not be raised', watch.task, async () => {
        // A digest that comes BACK (the folder went elsewhere and returned) is asked again under a new key: an item Loops itself closed is
        // never reopened. One the owner dismissed is never asked again.
        for (let time = 1; time <= MAX_ASKED; time += 1) {
          const key = watchAskKey(watch.task, watch.digest, time);
          const known = await this.known(asks, key);
          if (known === 'open' || known === 'dismissed') return;
          if (known === 'none') {
            await asks.raise(
              {
                kind: 'reply',
                title: watchItemTitle(watch.task),
                why: watchItemWhy(),
                context: watchItemContext(watch),
                urgency: 2,
                about: { kind: 'task', ref: watch.task },
                raisedBy: 'daemon',
              } satisfies RaiseInput,
              { requestId: requestIdOf('raise', key), raiseKey: key },
            );
            return;
          }
        }
      });
    }
    for (const row of await this.openRows(asks, WATCH_ASK_PREFIX)) {
      await this.each('a watch item could not be settled', row.id, async () => {
        const full = await asks.show(row.id);
        const card = loopsAskCardOf(full?.raiseKey);
        if (full === undefined || card?.kind !== 'watch') return;
        if (wanted.has(`${card.task}:${card.digest}`)) return;
        const now = await this.deps.watches.read(card.task);
        // The lead is asked FIRST: a watch still waiting for a yes whose lead is gone (in a complete roster) is asked about by nobody: its item
        // closes silently. A lead not known yet leaves the item exactly as it is.
        const leadNow =
          now?.state === 'active' && now.approval === 'pending' ? await this.deps.leadStanding(now.lead) : 'live';
        if (leadNow === 'unknown') return;
        if (leadNow === 'gone') return await this.close(asks, row, { reason: 'withdrawn' }, 'closed-watch');
        // Then the folder: one that cannot be read now is neither the approved one nor another one. The item is left exactly as it is;
        // nobody is told anything false.
        if (now?.state === 'active' && now.folder === undefined) return;
        // The message follows the state NOW: an approved watch is approved whichever digest this item was for (A, then B, then A again).
        const how =
          now === undefined || now.state !== 'active'
            ? 'withdrawn'
            : now.approval === 'approved'
              ? 'approved'
              : 'superseded';
        // One message per event. A stop already told the LEAD (unless the lead stopped it), so a rejected or ended watch tells only a
        // creator who is neither the lead nor the owner; the other two endings tell the lead and that creator.
        // A stop by the LIMIT closes the item silently: after it nothing more is sent, not even to a separate creator.
        const stops = how === 'withdrawn' ? await this.deps.watches.limitStopped() : [];
        // The stop reason cannot be established (the wake file is unreadable): the item stays open and nothing is sent; the next pass decides.
        if (stops === undefined) return;
        const byLimit = stops.some(stop => stop.task === card.task);
        if (now !== undefined && !byLimit) {
          const creator = now.creator === 'owner' || now.creator === now.lead ? undefined : now.creator;
          const told = await this.tellAll(
            how === 'withdrawn' ? [creator] : [now.lead, creator],
            `loops.watch-closed:${card.task}:${card.digest}:${String(card.time)}`,
            watchClosedWords(card.task, how),
          );
          if (!told) return;
        }
        await this.close(asks, row, { reason: how }, 'closed-watch');
      });
    }
  }

  // ── watches the wake limit stopped ──────────────────────────────────────────────────────────────────────────────────────

  /**
   * ONE item per stopped start of a watch (its own raise key, so a repeat or a dismissed item is never asked again), closed when the
   * task's watch is another start (the owner started it again). It asks nothing of the lead: the lead is not told (no more messages).
   */
  private async limitItems(asks: ItemsAsks): Promise<void> {
    const stopped = await this.deps.watches.limitStopped();
    // The wake count cannot be read: an open item stays open and nothing is raised on a guess.
    if (stopped === undefined) return;
    for (const stop of stopped) {
      await this.each('a limit item could not be raised', stop.task, async () => {
        const key = limitAskKey(stop.task, stop.generation);
        if ((await this.known(asks, key)) !== 'none') return;
        await asks.raise(
          {
            kind: 'reply',
            title: limitItemTitle(stop.task),
            why: limitItemWhy(stop),
            context: limitItemContext(stop),
            urgency: 2,
            about: { kind: 'task', ref: stop.task },
            raisedBy: 'daemon',
          } satisfies RaiseInput,
          { requestId: requestIdOf('raise', key), raiseKey: key },
        );
      });
    }
    const standing = new Set(stopped.map(stop => limitAskKey(stop.task, stop.generation)));
    for (const row of await this.openRows(asks, LIMIT_ASK_PREFIX)) {
      await this.each('a limit item could not be settled', row.id, async () => {
        const full = await asks.show(row.id);
        if (full?.raiseKey === undefined || limitKeyOf(full.raiseKey) === undefined) return;
        if (standing.has(full.raiseKey)) return;
        await this.close(asks, row, { reason: 'superseded' }, 'closed-limit');
      });
    }
  }

  // ── stopped loops ───────────────────────────────────────────────────────────────────────────────────────────────────────

  private async heldItems(asks: ItemsAsks): Promise<void> {
    for (const run of await this.deps.runs.tripped()) {
      await this.each('a stopped-loop item could not be raised', run.task, async () => {
        const board = await this.deps.board.hold(run.task);
        const hold = board?.stage === 'stalled' || board?.stage === 'parked' ? board.hold : undefined;
        const parts = hold === undefined ? null : HOLD_KEY.exec(hold.ask);
        if (hold === undefined || parts === null || Number(parts[2]) !== run.generation) return;
        const round = Number(parts[3]);
        const key = heldAskKey(run.task, run.generation, round);
        if ((await this.known(asks, key)) !== 'none') return;
        const facts = { task: run.task, round, words: hold.words, taskTitle: board?.title };
        await asks.raise(
          {
            kind: 'reply',
            title: heldItemTitle(facts),
            why: heldItemWhy(facts),
            context: heldItemContext(facts),
            urgency: 2,
            about: { kind: 'task', ref: run.task },
            raisedBy: 'daemon',
          } satisfies RaiseInput,
          { requestId: requestIdOf('raise', key), raiseKey: key },
        );
      });
    }
    // An open item is judged by ITS OWN key against what the Board holds now, never by whether a list of runs was long enough.
    for (const row of await this.openRows(asks, HELD_ASK_PREFIX)) {
      await this.each('a stopped-loop item could not be settled', row.id, async () => {
        const full = await asks.show(row.id);
        const card = loopsAskCardOf(full?.raiseKey);
        if (full === undefined || card?.kind !== 'held') return;
        const board = await this.deps.board.hold(card.task);
        const standing = board?.hold?.ask === card.hold;
        if (standing && (board?.stage === 'stalled' || board?.stage === 'parked')) return;
        // Another trip holds the task now (a different key): this item is superseded by that one's, with nothing to tell.
        if (board?.hold !== undefined && !standing)
          return await this.close(asks, row, { reason: 'superseded' }, 'closed-held');
        // Otherwise it ended: freed, parked for a new spec, dropped (by the route or by a typed command, whatever is left of the hold).
        const holder = await this.deps.runs.leadOf(card.task);
        const messages =
          holder === undefined
            ? []
            : heldClosedMessages({
                task: card.task,
                stage: board?.stage,
                reason: board?.lastReason,
                by: board?.lastBy,
                holder,
                ownerFerret: board?.owner,
              });
        let allTold = true;
        for (const message of messages)
          if (
            !(await this.tellAll(
              [message.to],
              `loops.held-closed:${card.task}:g${String(card.generation)}:${String(card.round)}`,
              message.text,
            ))
          )
            allTold = false;
        if (!allTold) return;
        await this.close(asks, row, { reason: 'withdrawn' }, 'closed-held');
      });
    }
  }

  // ── shared ──────────────────────────────────────────────────────────────────────────────────────────────────────────────

  /** What stands under `key`: nothing, an open item, one the owner dismissed, or one Loops closed because it stopped being true. */
  private async known(asks: ItemsAsks, key: string): Promise<'none' | 'open' | 'dismissed' | 'closed'> {
    const row = (await asks.find({ key, state: [...ANY_STATE], limit: 1 })).rows[0];
    if (row === undefined) return 'none';
    if (row.state === 'open') return 'open';
    return (await asks.show(row.id))?.closeReason === 'dismissed' ? 'dismissed' : 'closed';
  }

  /** One failing item never stops the rest of a pass: it is said, and tried again by the next one. */
  private async each(what: string, id: string, work: () => Promise<unknown>): Promise<void> {
    try {
      await work();
    } catch (error) {
      this.deps.warn(what, { item: id, error: String(error) });
    }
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
   * Tells each ferret once under `sendId:<ferret>`. A ferret that is GONE (not found, with every record loaded) is skipped (nobody to
   * tell); one that exists and could not be told, or whose records are not loaded yet, holds the item open for the next pass. `true`
   * once everybody who can be told was.
   */
  private async tellAll(ferrets: readonly (string | undefined)[], sendId: string, message: string): Promise<boolean> {
    let all = true;
    for (const ferret of new Set(ferrets.filter((each): each is string => each !== undefined))) {
      const standing = await this.deps.leadStanding(ferret);
      if (standing === 'gone') continue;
      if (standing === 'unknown') {
        all = false;
        continue;
      }
      if (!(await this.deps.tell(ferret, `${sendId}:${ferret}`, message))) all = false;
    }
    return all;
  }
}
