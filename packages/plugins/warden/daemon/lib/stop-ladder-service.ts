/**
 * EVERY STOP NEEDS SOMEBODY WHO TAKES IT OVER: the service that keeps the open points, asks the parents, hears the answers and
 * tells the owner when nobody took it. What it DECIDES is `stop-points.ts`; this reads the fleet, sends, writes and publishes.
 *
 * - A point is written (and the write confirmed) BEFORE the act it is about: an unreadable store makes `report` throw, and the
 *   Warden then asks before the act and does not stop (a plugin's own stop, such as a money limit, still stops: it reports after).
 * - The question is a real message to a ready parent (it starts a turn), the same text for every stop of one moment, with its own
 *   send id so a replay after a restart finds the same receipt. An ended or stopped parent is never typed to.
 * - Needing the owner is ONE joint item for the whole machine with a line per stop, unless the stop names a card of its own
 *   (`ownerCard`): then the plugin raises it on `warden.stop-needs-owner`, and only if its key is not open after
 *   {@link STOP_OWNER_CARD_LOOKS} looks does the ladder raise a plain item under that same key.
 * - Nothing here throws at the sweep: a failed send, item or event is retried by the next look.
 */
import { createHash } from 'node:crypto';
import {
  needsOwnerWords,
  pluginName,
  STOP_OWNER_CARD_LOOKS,
  STOP_STEP_MS,
  stopQuestion,
  StopSchema,
  type NeedsOwnerWhy,
  type StopInput,
  type StopOutcome,
  type StopRead,
  type StopQuestionItem,
} from '../../contract/stops.ts';
import type { StopPoint } from '../../contract/stops-state.ts';
import { instantMs, isoFromMs } from './time.ts';
import { chainAsked, chainHearer, chainMessage, chainSendId } from './stop-chain.ts';
import { ferretNameOf, ferretsNow, isAncestorOf, parentLine } from './stop-line.ts';
import {
  ackStops,
  isLive,
  isolateBadPoints,
  markAsked,
  markPassedOver,
  parseStopsMemory,
  planLadder,
  pointOf,
  pointRead,
  pruneStops,
  questionItems,
  readStops,
  reportStop,
  settleStop,
  type StopAckResult,
  type StopsMemory,
} from './stop-points.ts';
import type { WardenSessionView } from './types.ts';

/** What the owner's joint item is told: one line per stop that waits for them and has no card of its own. */
interface OwnerListedStop {
  readonly number: number;
  readonly key: string;
  readonly line: string;
}

export interface StopLadderPorts {
  /** The fleet as it is now. Throws when it cannot be read: the look then changes nothing. */
  fleet(): Promise<readonly WardenSessionView[]>;
  /** A real message to a ready parent (it starts a turn). Throws unless Mailbox confirms it was delivered. */
  ask(parent: string, message: string, sendId: string): Promise<void>;
  /** Vault masking at the boundary: a failure stores and sends nothing unmasked. */
  mask(text: string): Promise<string>;
  /** Whether the Warden is on now (read fresh). Absent: on. */
  wardenOn?(): Promise<boolean>;
  /** The owner's ONE joint item: raised or updated with these lines, or closed when there are none. */
  ownerList(stops: readonly OwnerListedStop[]): Promise<void>;
  /** Whether the raise key of a plugin's own card is open: `undefined` when it cannot be read. */
  cardOpen(key: string): Promise<boolean | undefined>;
  /**
   * ONE line to the ferret that hears a `tellLeads` stop, never a start of a stopped one. An automatic ferret gets a passive line (no turn
   * started, no revive, a confirmed inbox receipt); `person` says it is a ferret a person drives, which Mailbox's passive road refuses, so
   * its line is an ordinary Warden message. Throws unless Mailbox confirms it. Absent: no chain line is sent.
   */
  tell?(lead: string, message: string, sendId: string, person: boolean): Promise<void>;
  /** Whether the internet is known to be down now (a failed send then is nobody's fault). Absent: not. */
  offline?(): boolean;
  /** Where the owner's ONE item stands (raised, and still open?). THROWS when it cannot be read. */
  ownerItem?(): Promise<{ readonly raised: boolean; readonly open: boolean }>;
  /** The plain item under a plugin's own card key, when the card did not appear. */
  plainItem(key: string, stop: OwnerListedStop): Promise<void>;
  /** The two events, published to whoever subscribes. */
  emit: {
    acked(payload: { key: string; by: string; words: string; at: string; outcome: StopOutcome }): Promise<void>;
    needsOwner(payload: {
      key: string;
      at: string;
      words: string;
      why: NeedsOwnerWhy;
      amountUsd?: number;
      ownerCard?: string;
    }): Promise<void>;
  };
  readonly memory: { read(): Promise<unknown>; write(memory: StopsMemory): Promise<void> };
  readonly journal: { record(type: string, data: Readonly<Record<string, unknown>>): void };
  nowMs(): number;
}

/** Who answers an ack: the ferret whose login the route read, or the owner. */
export type StopCaller = { readonly kind: 'owner' } | { readonly kind: 'ferret'; readonly id: string };

/**
 * The port's way to say: the mailbox KEPT the question (accepted, or queued behind a busy ferret) but has not delivered it yet. For an
 * ordinary parent that is retried at the next look under the same send id; for a ferret a PERSON drives it counts as asked now (the real
 * mailbox never answers "delivered" to the first call), so it has its ten minutes and its answer is taken.
 */
export class StopQuestionKept extends Error {}

/** A chain line a lead could not take is tried again after this long, for as long as the point is open. */
const CHAIN_RETRY_MS = 60_000;

export class StopLadderService {
  private chain: Promise<unknown> = Promise.resolve();
  /** At how many looks in a row the ferrets of a live point were read running: one look is a blink, two are going on again. */
  private readonly runningLooks = new Map<string, number>();

  /** When a parent first could not be asked (held, or no confirmed delivery): after one step it is written into the stop that he was asked. */
  private readonly unaskable = new Map<string, number>();

  /** The chain lines this process sent or gave up (lead + chain key): the mailbox's receipt for the send id answers after a restart. */
  private readonly chainDone = new Set<string>();
  /** The stops (by key) whose line went out: a stop is told ONCE, to whoever heard it first, even if the ferrets above change later. */
  private readonly chainPointsTold = new Set<string>();
  /** When a line a lead could not take was last tried: it is tried again once a minute for as long as the point is open. */
  private readonly chainTried = new Map<string, number>();

  constructor(private readonly ports: StopLadderPorts) {}

  /** One at a time: the memory is read and written only inside it. */
  private exclusive<T>(work: () => Promise<T>): Promise<T> {
    const run = this.chain.then(work, work);
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async load(): Promise<StopsMemory> {
    return parseStopsMemory(await this.ports.memory.read());
  }

  /**
   * Opens the point of a stop, masked, and answers its number. Idempotent by key: a key already acked or settled stays so. THROWS when
   * the Warden is off or the store cannot be written: the caller then does not act (the Warden) or reports again at its next tick (a plugin).
   */
  async report(input: StopInput): Promise<{ readonly id: number }> {
    if ((await this.ports.wardenOn?.()) === false) throw new Error('the Warden is off, so it keeps no open point');
    // Masked BEFORE the schema cuts and joins the lines: a secret on the cut, or one of several lines, would no longer look like itself.
    // ... and once more after it: the schema drops hidden characters, which can make a secret whole again.
    const stop = StopSchema.parse(await this.maskedInput(StopSchema.parse(await this.maskedInput(input))));
    return await this.exclusive(async () => {
      const memory = await this.load();
      const opened = reportStop(memory, stop, this.ports.nowMs());
      if (opened.created) await this.ports.memory.write(pruneStops(opened.memory, this.ports.nowMs()));
      return { id: opened.number };
    });
  }

  private async maskedInput(stop: StopInput): Promise<StopInput> {
    const mask = async (text: string) => await this.ports.mask(text);
    return {
      ...stop,
      sentence: await mask(stop.sentence),
      canDo: await Promise.all((stop.canDo ?? []).map(mask)),
      ...(stop.subject === undefined ? {} : { subject: await mask(stop.subject) }),
      ferrets: await Promise.all(
        stop.ferrets.map(async each => ({
          ...each,
          name: await mask(each.name),
          ...(each.task === undefined ? {} : { task: await mask(each.task) }),
        })),
      ),
    };
  }

  /** The plugin says it is over by itself. */
  async settle(key: string, why: string): Promise<void> {
    // The words of a plugin are masked like every other text of a stop; what cannot be checked is not kept.
    const safe = await this.ports.mask(why).catch(() => 'ended');
    await this.exclusive(async () => {
      const memory = await this.load();
      const next = settleStop(memory, key, safe, this.ports.nowMs());
      if (next !== memory) await this.ports.memory.write(next);
    });
  }

  async read(keys: readonly string[]): Promise<readonly StopRead[]> {
    return readStops(await this.load(), keys);
  }

  /** Every point, newest number first, for the Warden page and `fy warden stops`. */
  async list(): Promise<readonly (StopRead & { readonly sentence: string })[]> {
    const memory = await this.load();
    return Object.values(memory.points)
      .sort((a, b) => b.number - a.number)
      .map(point => ({ ...pointRead(point), sentence: point.stop.sentence }));
  }

  /** What `fy warden ack` does: the ferret asked, one above it, or the owner takes stops over, with words. */
  async ack(
    request: {
      readonly numbers: readonly number[];
      readonly outcome: StopOutcome;
      readonly words: string;
      readonly amountUsd?: number;
    },
    caller: StopCaller,
  ): Promise<{
    readonly taken: readonly number[];
    readonly passedUp?: readonly number[];
    readonly refused: StopAckResult['refused'];
  }> {
    const fleet = await this.fleetMap();
    return await this.exclusive(async () => {
      const memory = await this.load();
      const nowMs = this.ports.nowMs();
      const who =
        caller.kind === 'owner'
          ? ({ kind: 'owner' } as const)
          : ({
              kind: 'ferret',
              id: caller.id,
              name: (() => {
                const view = fleet?.get(caller.id);
                return view === undefined ? caller.id : ferretNameOf(view);
              })(),
              isAbove: (asked: string) => fleet !== undefined && isAncestorOf(caller.id, asked, fleet),
            } as const);
      // The words are typed by a ferret or a person and sit in the owner's item and the next one's question: masked like every stop line,
      // and when they cannot be masked they are not kept.
      const words = await this.ports
        .mask(request.words)
        .catch(() => 'words withheld: they could not be checked for secrets');
      const done = ackStops(memory, { ...request, words }, who, nowMs);
      if (done.taken.length > 0) await this.ports.memory.write(done.memory);
      this.ports.journal.record('fleet.warden_stop_acked', {
        by: caller.kind === 'owner' ? 'owner' : caller.id,
        outcome: request.outcome,
        taken: done.taken.join(','),
        refused: done.refused.length,
      });
      return {
        taken: done.taken,
        ...(done.passedUp.length === 0 ? {} : { passedUp: done.passedUp }),
        refused: done.refused,
      };
    });
  }

  private async fleetMap(): Promise<ReadonlyMap<string, WardenSessionView> | undefined> {
    try {
      return new Map((await this.ports.fleet()).map(view => [view.config.id, view]));
    } catch {
      return undefined;
    }
  }

  /**
   * One look of the ladder: judge every open point, ask the parents that are due (one message each), then tell the owner and the
   * plugins what they are due. Never throws.
   */
  async tick(): Promise<void> {
    try {
      if ((await this.ports.wardenOn?.()) === false) return;
      await this.exclusive(async () => await this.look());
    } catch (error) {
      this.ports.journal.record('fleet.warden_stops_unavailable', {
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async look(): Promise<void> {
    let memory = await this.load();
    // A closed point still on the owner's item (`listed`) keeps the look going: the item is closed by the look that finds nothing left.
    if (!Object.values(memory.points).some(point => isLive(point) || this.eventsDue(point) || point.listed === true))
      return;
    const nowMs = this.ports.nowMs();
    const fleet = await this.fleetMap();
    // An unreadable fleet changes nothing but the hard end, which needs no fleet.
    const live = Object.values(memory.points).filter(isLive);
    for (const key of [...this.runningLooks.keys()])
      if (!live.some(point => point.stop.key === key)) this.runningLooks.delete(key);
    if (fleet !== undefined)
      for (const point of live)
        if (ferretsNow(point, fleet) === 'running')
          this.runningLooks.set(point.stop.key, (this.runningLooks.get(point.stop.key) ?? 0) + 1);
        else this.runningLooks.delete(point.stop.key);
    const plan = planLadder(memory, {
      nowMs,
      lineOf: point => (fleet === undefined ? undefined : parentLine(point, fleet)),
      ferretsNow: point => (fleet === undefined ? 'mixed' : ferretsNow(point, fleet)),
      runningSteady: point => (this.runningLooks.get(point.stop.key) ?? 0) >= 2,
    });
    // A failed send counts only while a question to that parent is still wanted (a point that closed another way leaves no memory of it).
    const wantedParents = new Set(plan.questions.map(question => question.parent.id));
    for (const [id, since] of this.unaskable)
      if (!wantedParents.has(id) || nowMs - since > 2 * STOP_STEP_MS) this.unaskable.delete(id);
    if (plan.memory !== memory) memory = await this.put(plan.memory, nowMs);
    else memory = plan.memory;
    for (const question of plan.questions) {
      try {
        const items = questionItems(memory, question.numbers);
        if (items.length === 0) continue;
        const message = await this.ports.mask(stopQuestion(items as readonly StopQuestionItem[], question.parent.name));
        await this.ports.ask(question.parent.id, message, sendIdOf(question.parent.id, question.numbers, memory));
        memory = await this.put(markAsked(memory, question, this.ports.nowMs()), nowMs);
        this.unaskable.delete(question.parent.id);
      } catch (error) {
        this.ports.journal.record('fleet.warden_stop_question_unsent', {
          parent: question.parent.id,
          message: error instanceof Error ? error.message : String(error),
        });
        if (question.parent.person === true && error instanceof StopQuestionKept) {
          // Kept in the queue of the ferret a person drives: it IS asked now (its ten minutes, its answer counts); nothing is sent twice.
          memory = await this.put(markAsked(memory, question, this.ports.nowMs()), nowMs);
        } else if (question.parent.person === true) {
          // A person-driven ferret that cannot be written to (held, offline, refused) is gone past at once: the owner's item must not wait a step for it.
          memory = markPassedOver(memory, question);
          await this.ports.memory.write(memory).catch(() => undefined);
        } else if (this.ports.offline?.() === true) {
          // No internet is nobody's fault: the time does not count.
          this.unaskable.delete(question.parent.id);
        } else {
          const since = this.unaskable.get(question.parent.id) ?? this.ports.nowMs();
          this.unaskable.set(question.parent.id, since);
          // One who could not be asked for a whole step (held, or no confirmed delivery) is written into THESE stops as asked at that
          // time: his step is over, the next one up is asked, his late answer still counts. Finished work keeps trying.
          if (this.ports.nowMs() - since >= STOP_STEP_MS) {
            // Only the stops that were part of the question when it first failed: one that joined later has had no step of its own yet.
            const numbers = question.numbers.filter(number => {
              const point = Object.values(memory.points).find(each => each.number === number);
              return point !== undefined && point.stop.finished !== true && (instantMs(point.openedAt) ?? 0) <= since;
            });
            this.unaskable.delete(question.parent.id);
            if (numbers.length > 0) {
              const given = { ...question, numbers };
              memory = await this.put(markPassedOver(markAsked(memory, given, since), given), nowMs);
            }
          }
        }
      }
    }
    await this.tellChain(memory, fleet);
    memory = await this.tellEvents(memory);
    memory = await this.tellOwner(memory);
    await this.ports.memory.write(pruneStops(memory, nowMs));
  }

  /**
   * The chain: ONE ferret above hears ONE passive line for each episode (`tellLeads`), the same line for all the ferrets of it: the first
   * ferret above that a person drives, else the nearest lead that is still there (`chainHearer`), never the one that is asked first.
   * A closed point tells nobody. A send that fails (a draft in the lead's box, a held surface) is tried again once a minute for as long as the point is open,
   * and nothing is tried while the internet is down. The mailbox's receipt for the send id keeps it once after a restart.
   */
  private async tellChain(
    memory: StopsMemory,
    fleet: ReadonlyMap<string, WardenSessionView> | undefined,
  ): Promise<void> {
    const tell = this.ports.tell;
    if (tell === undefined || fleet === undefined || this.ports.offline?.() === true) return;
    const groups = new Map<
      string,
      { lead: string; key: string; sentences: string[]; names: string[]; stops: string[]; asked?: string }
    >();
    for (const point of Object.values(memory.points)) {
      const key = point.stop.tellLeads;
      if (key === undefined || !isLive(point) || point.stop.finished === true) continue;
      if (this.chainPointsTold.has(point.stop.key)) continue;
      const line = parentLine(point, fleet);
      if (line === undefined) continue;
      const first = point.stop.ferrets[0];
      if (first === undefined) continue;
      const hearer = await chainHearer(
        { id: first.id, ...(point.stop.lead === undefined ? {} : { lead: point.stop.lead }) },
        line,
        fleet,
      );
      console.error("DBG", point.stop.key, String(hearer), JSON.stringify(line), String(point.stop.lead));
      if (hearer === undefined) continue;
      const askedName = chainAsked(line)?.name;
      const id = JSON.stringify([hearer, key]);
      if (this.chainDone.has(id)) {
        this.chainPointsTold.add(point.stop.key);
        continue;
      }
      const tried = this.chainTried.get(id);
      if (tried !== undefined && this.ports.nowMs() - tried < CHAIN_RETRY_MS) continue;
      const group = groups.get(id) ?? {
        lead: hearer,
        key,
        sentences: [],
        names: [],
        stops: [],
        ...(askedName === undefined ? {} : { asked: askedName }),
      };
      group.stops.push(point.stop.key);
      group.sentences.push(point.stop.sentence);
      group.names.push(first.name ?? point.stop.subject ?? 'a ferret');
      groups.set(id, group);
    }
    for (const [id, group] of groups) {
      try {
        const text = await this.ports.mask(chainMessage(group.sentences, group.names, group.asked));
        await tell(
          group.lead,
          text,
          chainSendId(group.lead, group.key),
          fleet.get(group.lead)?.config.mode === 'interactive',
        );
        this.chainDone.add(id);
        for (const stop of group.stops) this.chainPointsTold.add(stop);
      } catch (error) {
        console.error("DBGERR", error instanceof Error ? error.message : String(error));
        this.chainTried.set(id, this.ports.nowMs());
        this.ports.journal.record('fleet.warden_stop_chain_unsent', {
          lead: group.lead,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
  }

  /** Writes what the look made; a point the store refuses goes to the owner alone, and the rest is kept (never every stop held by one). */
  private async put(memory: StopsMemory, nowMs: number): Promise<StopsMemory> {
    const safe = isolateBadPoints(memory, nowMs);
    await this.ports.memory.write(safe);
    return safe;
  }

  private eventsDue(point: StopPoint): boolean {
    return (
      (point.state === 'acked' && point.ackedSent !== true) ||
      (point.outcome === 'needs-owner' && point.needsOwnerSent !== true && point.state !== 'settled')
    );
  }

  /** The two events, each once per point; a failed publish is tried again by the next look. */
  private async tellEvents(memory: StopsMemory): Promise<StopsMemory> {
    let next = memory;
    for (const point of Object.values(memory.points)) {
      if (point.state === 'acked' && point.ackedSent !== true && point.by !== undefined) {
        const sent = await this.ports.emit
          .acked({
            key: point.stop.key,
            by: point.by,
            words: point.words ?? 'taken over',
            at: point.at ?? point.openedAt,
            outcome: point.outcome ?? 'handled',
          })
          .then(
            () => true,
            () => false,
          );
        if (sent)
          next = {
            ...next,
            points: {
              ...next.points,
              [point.stop.key]: { ...(next.points[point.stop.key] ?? point), ackedSent: true },
            },
          };
      }
      if (point.state === 'needs-owner' && point.needsOwnerSent !== true && point.needsOwner !== undefined) {
        const why = point.needsOwner;
        const sent = await this.ports.emit
          .needsOwner({
            key: point.stop.key,
            at: point.at ?? point.openedAt,
            words: why.by === 'asked' ? why.words : needsOwnerWords(why),
            why,
            ...(why.by === 'asked' && why.amountUsd !== undefined ? { amountUsd: why.amountUsd } : {}),
            ...(point.stop.ownerCard === undefined ? {} : { ownerCard: point.stop.ownerCard }),
          })
          .then(
            () => true,
            () => false,
          );
        if (sent)
          next = {
            ...next,
            points: {
              ...next.points,
              [point.stop.key]: { ...(next.points[point.stop.key] ?? point), needsOwnerSent: true },
            },
          };
      }
    }
    return next;
  }

  /**
   * The owner's items: ONE joint item with a line per waiting stop that has no card of its own, closed when none waits; and for a stop that
   * names a card (`ownerCard`) the plain item under the same key when the card is still not open after {@link STOP_OWNER_CARD_LOOKS} looks.
   */
  /** What `Mark as done` on the owner's item means: they leave the stops it listed as they are. Each is answered as the owner. */
  private async ownerClosedItem(memory: StopsMemory, nowMs: number): Promise<StopsMemory> {
    const listed = Object.values(memory.points).filter(point => point.state === 'needs-owner' && point.listed === true);
    if (listed.length === 0 || this.ports.ownerItem === undefined) return memory;
    const standing = await this.ports.ownerItem().catch(() => undefined);
    if (standing?.raised !== true || standing.open) return memory;
    const at = isoFromMs(nowMs) as StopPoint['openedAt'];
    let next = memory;
    for (const point of listed)
      next = {
        ...next,
        points: {
          ...next.points,
          [point.stop.key]: {
            ...point,
            state: 'acked',
            outcome: 'handled',
            by: 'owner',
            byName: 'you',
            words: 'you closed the item',
            at,
            closedAt: at,
          },
        },
      };
    return next;
  }

  /**
   * Whether a stop of these keys is still LIVE (open or waiting for the owner): then the Warden's old message for it stays quiet. A point
   * kept from an earlier stop of the same ferret (closed, kept 30 days) says nothing about this one.
   */
  async hasLivePoint(prefix: string): Promise<boolean> {
    return Object.entries((await this.load()).points).some(
      ([key, point]) => key.startsWith(prefix) && (point.state === 'open' || point.state === 'needs-owner'),
    );
  }

  private async tellOwner(memory: StopsMemory): Promise<StopsMemory> {
    let next = await this.ownerClosedItem(memory, this.ports.nowMs());
    const waiting = Object.values(next.points).filter(point => point.state === 'needs-owner');
    const own = waiting.filter(point => point.stop.ownerCard !== undefined && point.needsOwnerSent === true);
    for (const point of own) {
      const key = point.stop.ownerCard as string;
      const open = await this.ports.cardOpen(key).catch(() => undefined);
      if (open === true) continue;
      const looks = (point.cardLooks ?? 0) + 1;
      if (looks < STOP_OWNER_CARD_LOOKS) {
        next = { ...next, points: { ...next.points, [point.stop.key]: { ...point, cardLooks: looks } } };
        continue;
      }
      if (open === false) {
        await this.ports.plainItem(key, ownerLine(point)).catch((error: unknown) => {
          this.ports.journal.record('fleet.warden_stop_item_unraised', {
            key: point.stop.key,
            message: error instanceof Error ? error.message : String(error),
          });
        });
      }
    }
    // A stop the owner already has an item for (`ownerHasItem`, Logins' "needs signing in again") adds no line and no second item.
    const lines = waiting
      .filter(point => point.stop.ownerCard === undefined && point.stop.ownerHasItem !== true)
      .map(ownerLine);
    try {
      await this.ports.ownerList(lines);
      // The item now says what waits: a closed point is no longer on it.
      for (const point of Object.values(next.points))
        if (point.listed === true && point.state !== 'needs-owner') {
          const { listed: _listed, ...rest } = point;
          next = { ...next, points: { ...next.points, [point.stop.key]: rest } };
        }
      for (const point of waiting) {
        if (point.stop.ownerCard === undefined && point.listed !== true)
          next = {
            ...next,
            points: { ...next.points, [point.stop.key]: { ...(next.points[point.stop.key] ?? point), listed: true } },
          };
      }
    } catch (error) {
      this.ports.journal.record('fleet.warden_stop_item_unraised', {
        message: error instanceof Error ? error.message : String(error),
      });
    }
    return next;
  }
}

/** What one stop says on the owner's item: what it is and why they have it. */
function ownerLine(point: StopPoint): OwnerListedStop {
  const subject =
    point.stop.ferrets.length === 0
      ? (point.stop.subject ?? 'Something')
      : point.stop.ferrets.map(each => each.name).join(', ');
  const why = point.needsOwner === undefined ? 'it needs you' : needsOwnerWords(point.needsOwner);
  const head =
    point.stop.by === 'warden'
      ? point.stop.sentence
      : `${subject} ${point.stop.kind === 'stopped' ? 'was stopped' : point.stop.kind === 'paused' ? 'was paused' : 'was closed'} by ${pluginName(point.stop.by)}: ${point.stop.sentence}`;
  return { number: point.number, key: point.stop.key, line: `${head} (${why})` };
}

/** The id one question is stored under for one parent: a replay after a restart finds the same receipt, never a second message. */
function sendIdOf(parent: string, numbers: readonly number[], memory: StopsMemory): string {
  const stepOf = numbers.map(number => {
    const point = pointOf(memory, number);
    return [number, point?.asked.length ?? 0];
  });
  return `warden-stop-${createHash('sha256')
    .update(JSON.stringify([parent, stepOf]))
    .digest('hex')}`;
}
