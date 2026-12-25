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
import { TASK_ID_BODY } from '@ferretry/plugin-board/contract';
import { createHash } from 'node:crypto';
import type { LeadStanding } from '../lead-standing.ts';
import { tellAll } from './tell-all.ts';
import type { MovedBy } from './texts.ts';
import {
  heldAskKey,
  HELD_ASK_PREFIX,
  loopsAskCardOf,
  LEAD_GONE_ASK_PREFIX,
  leadGoneAskKey,
  OLD_TRIP_ASK_PREFIX,
  parseLeadGoneKey,
  WATCH_ASK_PREFIX,
  watchAskKey,
} from '../../../contract/index.ts';
import {
  leadGoneContext,
  leadGoneTitle,
  leadGoneWhy,
  heldClosedMessages,
  heldItemContext,
  heldItemTitle,
  heldItemWhy,
  refusedAnswerWords,
  watchClosedWords,
  watchEndedWithTaskWords,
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

/** A task that is finished, dropped, replaced, failed or no longer on the board has nothing left to run: no lead-gone notice stands for it. */
const ENDED_STAGES = ['done', 'dropped', 'superseded', 'built', 'proven', 'failed'];
const taskStillOpen = (stage: string | undefined): boolean => stage !== undefined && !ENDED_STAGES.includes(stage);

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
  };
  readonly runs: {
    /** The tripped runs, newest first (bounded). */
    tripped(): Promise<readonly TrippedRun[]>;
    /** The runs that ended because their lead no longer exists, newest first (bounded). */
    leadGone?(): Promise<readonly TrippedRun[]>;
    /** Whether THIS run (task + generation) still stands ended because its lead is gone: asked for that one run, never read off the bounded list. */
    leadGoneOf?(task: string, generation: number): Promise<boolean>;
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
const HOLD_KEY = new RegExp(`^loops\\.trip:(${TASK_ID_BODY}):g([1-9][0-9]*):(0|[1-9][0-9]*)$`, 'u');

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
    await this.each('the stopped-loop items could not be looked at', 'held', () => this.heldItems(asks));
    await this.each('the lead-gone items could not be looked at', 'lead-gone', () => this.leadGoneItems(asks));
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
        if (typed !== undefined && card !== undefined && card.kind !== 'money') {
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
        // A watch that ended with its task says why on the item and tells NOBODY: every message costs a ferret a turn, and the task is over.
        if (now !== undefined && now.state === 'stopped') {
          const stage = (await this.deps.board.hold(card.task))?.stage;
          if (stage === 'dropped' || stage === 'done' || stage === 'superseded')
            return await this.close(
              asks,
              row,
              { reason: 'withdrawn', note: watchEndedWithTaskWords(stage) },
              'closed-watch',
            );
        }
        // One message per event. A stop already told the LEAD (unless the lead stopped it), so a rejected or ended watch tells only a
        // creator who is neither the lead nor the owner; the other two endings tell the lead and that creator.
        if (now !== undefined) {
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

  // ── a lead that no longer exists ────────────────────────────────────────────────────────────────────────────────────────

  /**
   * A run the runner ended because its lead is gone told nobody (its only message goes to the lead that is gone), so the owner is told
   * once per run: a notice that asks nothing and says what helps. It closes when the run is no longer ended that way (given to another
   * ferret and started again).
   */
  private async leadGoneItems(asks: ItemsAsks): Promise<void> {
    const gone = (await this.deps.runs.leadGone?.()) ?? [];
    for (const run of gone)
      await this.each('a lead-gone item could not be raised', run.task, async () => {
        const key = leadGoneAskKey(run.task, run.generation);
        if ((await this.known(asks, key)) !== 'none') return;
        const board = await this.deps.board.hold(run.task);
        // A task that is finished, dropped or gone from the board is told to nobody: an old run is no news.
        if (!taskStillOpen(board?.stage)) return;
        await asks.raise(
          {
            kind: 'notice',
            title: leadGoneTitle(run.task, board?.title),
            why: leadGoneWhy(),
            context: leadGoneContext(run.task),
            urgency: 2,
            about: { kind: 'task', ref: run.task },
            raisedBy: 'daemon',
          } satisfies RaiseInput,
          { requestId: requestIdOf('raise', key), raiseKey: key },
        );
      });
    // What is open is closed by asking about THAT run, never by its absence from the bounded list above.
    for (const row of await this.openRows(asks, LEAD_GONE_ASK_PREFIX))
      await this.each('a lead-gone item could not be settled', row.id, async () => {
        const full = await asks.show(row.id);
        const of = full?.raiseKey === undefined ? undefined : parseLeadGoneKey(full.raiseKey);
        if (of === undefined) return;
        const standing = (await this.deps.runs.leadGoneOf?.(of.task, of.generation)) ?? true;
        const open = taskStillOpen((await this.deps.board.hold(of.task))?.stage);
        if (standing && open) return;
        await this.close(asks, row, { reason: 'withdrawn' }, 'closed-lead-gone');
      });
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

  private async tellAll(ferrets: readonly (string | undefined)[], sendId: string, message: string): Promise<boolean> {
    return await tellAll(this.deps, ferrets, sendId, message);
  }
}
