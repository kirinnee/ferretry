/**
 * THE OWNER ITEMS RECONCILE (Loops' side of "he approves a watch on the agenda").
 *
 * THE RULE: the WATCH is the truth; the agenda item is its picture. This class never decides anything for the owner and
 * applies no answer: the item carries Loops' own buttons (the `ask:loops` renderer), which call the ordinary routes, so who may
 * approve, unlock, passkey, grants and audit are exactly today's.
 *
 *  - RAISE, once per key (a raise key names its item for life, so a repeat and a dismissed item are never asked again): a watch that is
 *    active and not approved (`loops.watch:<task>:<digest>`).
 *  - CLOSE an open item when it is no longer true (approved, stopped, a new digest). The lead (and a
 *    watch's creator) is told FIRST under a fixed send id and the item closes AFTER: the open item is the marker, so a crash between the
 *    two sends no second message. A lead that could not be told for a reason other than being gone keeps the item open for the next pass.
 *  - OLD ITEMS: an open question of an earlier build about a stopped loop. That build told the lead to wait for the answer, so the lead is
 *    told FIRST that nobody is asked any more, and the item closes AFTER (`superseded`). With no live lead there (one that ended is not started for it) it stays until the owner puts it away.
 *
 * It runs at boot, after a watch starts, is approved or stops, and every 15 seconds. One pass at a time; a failed pass is retried by
 * the next one and never throws.
 */
import type { AskFindQuery, AskRow, AsksApiV2, CloseInput, RaiseInput } from '@ferretry/core-asks/contract/v2';
import { TASK_ID_BODY } from '@ferretry/plugin-board/contract';
import { createHash } from 'node:crypto';
import type { LeadStanding } from '../lead-standing.ts';
import {
  aloneAskKey,
  ALONE_ASK_PREFIX,
  loopsAskCardOf,
  HELD_ASK_PREFIX,
  OLD_TRIP_ASK_PREFIX,
  WATCH_ASK_PREFIX,
  watchAskKey,
} from '../../../contract/index.ts';
import {
  aloneOverWords,
  aloneItemContext,
  aloneItemTitle,
  aloneItemWhy,
  refusedAnswerWords,
  stopAskAnsweredWords,
  stopAskOverWords,
  watchClosedWords,
  watchChangedWords,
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
  /** The lead started it for itself and nobody said yes (point 176). */
  readonly alone: boolean;
  readonly generation: number;
  readonly command: string;
  /** The check reads a pull request on GitHub through Ferretry's account, not a command on this machine. */
  readonly github: boolean;
  readonly everySec: number;
  readonly until: string | undefined;
}

/** What an item says of the task it is about. */
interface TaskAbout {
  readonly stage: string | undefined;
  /** The ferret that leads it. */
  readonly lead?: string | undefined;
  /** The task's own title, for the words the owner reads. */
  readonly title?: string | undefined;
  /** What the task's ferret wrote it is for. */
  readonly purpose?: string | undefined;
}

export interface ItemsDeps {
  readonly asks: () => ItemsAsks | undefined;
  readonly watches: {
    /** Every ACTIVE watch that is not approved now. */
    waiting(): Promise<readonly WatchFacts[]>;
    /** One watch, or `undefined` when the task has none. */
    read(task: string): Promise<WatchFacts | undefined>;
    /** The active watches started alone that stand approved now. */
    startedAlone(): Promise<readonly WatchFacts[]>;
    /** A waiting watch starts by itself when the rules of a start without a yes hold: `true` when it did. */
    startAlone(task: string): Promise<boolean>;
    /** A person dismissed the question of this waiting watch: a start without a yes stays closed to it. */
    turnedAway(task: string): Promise<void>;
  };
  readonly board: { about(task: string): Promise<TaskAbout | undefined> };
  /** Tells a ferret once per `sendId`; `false` when it could not be delivered now. */
  readonly tell: (ferret: string, sendId: string, message: string) => Promise<boolean>;
  readonly leadStanding: (ferret: string) => Promise<LeadStanding>;
  /** Whether that ferret's session lives now: a message to one that ended would start it. */
  readonly leadAlive: (ferret: string) => Promise<'alive' | 'ended' | 'waiting' | 'unknown'>;
  readonly warn: (what: string, detail: Readonly<Record<string, string>>) => void;
}

/** `loops.trip:F12:g2:3`, `loops.held:F12:g2:3`: the task and the start of its loop. */
const OLD_STOP_KEY = new RegExp(`^loops\\.(?:trip|held):(${TASK_ID_BODY}):(g[1-9][0-9]*):`, 'u');
const OVER: ReadonlySet<string> = new Set(['done', 'dropped', 'superseded']);
const OPEN = ['open'] as const;
const ANY_STATE = ['open', 'answered', 'dismissed', 'archived'] as const;
/** The most items one find pass reads of one kind; a longer list is read on the next passes as these close. */
const PAGE = 100;
/** How many times one digest is asked about at most (it returns only when its folder does). */
const MAX_ASKED = 20;
const MAX_PAGES = 20;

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
        if (OLD_STOP_KEY.test(applying.raiseKey ?? '')) return { refused: stopAskAnsweredWords() };
        const typed = applying.answer.text;
        let sentTo: string | undefined;
        const card = loopsAskCardOf(applying.raiseKey);
        if (typed !== undefined && card !== undefined) {
          const lead = (await this.deps.watches.read(card.task))?.lead;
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
    for (const prefix of [OLD_TRIP_ASK_PREFIX, HELD_ASK_PREFIX])
      for (const row of await this.openRows(asks, prefix))
        await this.each('an old item could not be closed', row.id, async () => {
          const [, task, generation] = OLD_STOP_KEY.exec((await asks.show(row.id))?.raiseKey ?? '') ?? [];
          if (task !== undefined && !(await this.leadHeard(task, `loops.stop-over:${task}:${generation ?? ''}`)))
            return;
          await this.close(asks, row, { reason: 'superseded' }, 'closed-old');
        });
  }

  /** Tells the lead of a stopped loop's task that the question is over. `false` while no lead is there to hear it (one that ended is not started for this); a task that is over needs none. */
  private async leadHeard(task: string, sendId: string): Promise<boolean> {
    const about = await this.deps.board.about(task);
    if (about === undefined || OVER.has(about.stage ?? '')) return true;
    if (about.lead === undefined || (await this.deps.leadAlive(about.lead)) !== 'alive') return false;
    return await this.deps.tell(about.lead, `${sendId}:${about.lead}`, stopAskOverWords(task));
  }

  // ── watches ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

  private async watchItems(asks: ItemsAsks): Promise<void> {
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
        // An older watch that waits starts by itself when the rules of a start without a yes hold (and its question was never refused): the open
        // question then closes in the pass that follows, so no late press meets a watch that runs.
        if (!(await this.refused(asks, watch)) && (await this.deps.watches.startAlone(watch.task))) {
          this.#again = true;
          return;
        }
        // A digest that comes BACK (the folder went elsewhere and returned) is asked again under a new key: an item Loops itself closed is
        // never reopened. One the owner dismissed is never asked again.
        for (let time = 1; time <= MAX_ASKED; time += 1) {
          const key = watchAskKey(watch.task, watch.digest, time);
          const known = await this.known(asks, key);
          if (known === 'open' || known === 'dismissed') return;
          if (known === 'none') {
            const task = await this.deps.board.about(watch.task);
            await asks.raise(
              {
                kind: 'reply',
                title: watchItemTitle(task?.title),
                why: watchItemWhy(watch.github),
                context: watchItemContext({ taskTitle: task?.title, purpose: task?.purpose }),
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
    await this.aloneItems(asks);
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
          const stage = (await this.deps.board.about(card.task))?.stage;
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
            watchClosedWords(card.task, how, now.alone),
          );
          if (!told) return;
        }
        await this.close(
          asks,
          row,
          how === 'superseded' ? { reason: how, note: watchChangedWords() } : { reason: how },
          'closed-watch',
        );
      });
    }
  }

  /** Whether the owner refused this watch's question ("Not needed" or a dismissed item): a watch he turned away never starts by itself. */
  private async refused(asks: ItemsAsks, watch: WatchFacts): Promise<boolean> {
    for (let time = 1; ; time += 1) {
      const known = await this.known(asks, watchAskKey(watch.task, watch.digest, time));
      if (known === 'dismissed') {
        await this.deps.watches.turnedAway(watch.task);
        return true;
      }
      if (known === 'none' || time >= MAX_ASKED) return false;
    }
  }

  /**
   * THE QUIET LINE (point 176): one notice per start of a watch its ferret started for itself, with Stop on its card. It asks nothing. It closes when that
   * start is over (stopped, ended, or the yes was taken back and the owner is asked instead).
   */
  private async aloneItems(asks: ItemsAsks): Promise<void> {
    const alone = await this.deps.watches.startedAlone();
    for (const watch of alone) {
      await this.each('a watch notice could not be raised', watch.task, async () => {
        const key = aloneAskKey(watch.task, watch.generation);
        if ((await this.known(asks, key)) !== 'none') return;
        const task = await this.deps.board.about(watch.task);
        await asks.raise(
          {
            kind: 'notice',
            title: aloneItemTitle(task?.title),
            why: aloneItemWhy(),
            context: aloneItemContext({ everySec: watch.everySec, until: watch.until, github: watch.github }),
            urgency: 0,
            about: { kind: 'task', ref: watch.task },
            raisedBy: 'daemon',
          } satisfies RaiseInput,
          { requestId: requestIdOf('raise', key), raiseKey: key },
        );
      });
    }
    const still = new Set(alone.map(watch => aloneAskKey(watch.task, watch.generation)));
    for (const row of await this.openRows(asks, ALONE_ASK_PREFIX)) {
      await this.each('a watch notice could not be settled', row.id, async () => {
        const full = await asks.show(row.id);
        if (full?.raiseKey === undefined || still.has(full.raiseKey)) return;
        const card = loopsAskCardOf(full.raiseKey);
        const now = card?.kind === 'alone' ? await this.deps.watches.read(card.task) : undefined;
        await this.close(
          asks,
          row,
          { reason: 'withdrawn', note: now?.state === 'stopped' ? aloneOverWords() : undefined },
          'closed-watch',
        );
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
