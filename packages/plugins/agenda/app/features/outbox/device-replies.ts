/**
 * THE ANSWERS OF THIS DEVICE AS THEIR FERRET'S CHAT DRAWS THEM, from the press on (Agenda's side of `conversation.device-replies`).
 *
 * An answer travels: this device, the machine, the ferret's queue, its transcript. Until the machine's own record of it is on screen the chat
 * draws it from here, under the id the machine will send it as. This is a window over the answer outbox plus one thing the outbox does not keep:
 * an answer the machine has taken and whose record the chat has not shown yet (memory only: after a reload the machine's record is there).
 *
 * EVERY ROW ENDS. It goes when the chat shows the machine's row (`confirm`), at once when the machine says the words go to another ferret or to
 * none, when the owner has seen a refusal, and else after {@link LANDS_WITHIN_MS} in which nothing of it came. That time runs only while somebody
 * could have seen it come: a chat of the ferret is open, the machine is connected, and the machine is not known to hold it still (`held`, a busy
 * ferret's queue). What nobody watched for {@link UNWATCHED_MS} is not put into a chat that opens later.
 *
 * Nothing here ever takes an answer out of the outbox: that is the machine's answer alone.
 */

import type { ConversationDeviceReplies, DeviceReply } from '@ferretry/plugin-conversation/contract';
import { NOT_SURE } from '../../lib/answer-words.ts';
import type { AgendaOutboxEntry, AgendaOutboxRefusal, AgendaOutboxStanding } from './agenda-outbox.ts';

/** How long an accepted answer may stay without any trace of it on the machine, while a connected chat looks. */
export const LANDS_WITHIN_MS = 60_000;
/** An accepted answer no chat looked at for this long is the machine's to show. */
export const UNWATCHED_MS = 600_000;
/** The most accepted answers that are kept at once; the oldest go first. */
const MOST_LANDING = 200;

/** An answer whose POST is over and whose record the chat has not shown. */
interface Landing {
  readonly daemon: string;
  readonly reply: DeviceReply;
  readonly since: number;
  /** The time left of {@link LANDS_WITHIN_MS}, and since when it runs down. */
  left: number;
  running: { readonly from: number; readonly timer: unknown } | undefined;
  held: boolean;
}

interface OutboxWindow {
  readonly subscribe: (listener: () => void) => () => void;
  readonly snapshot: () => readonly AgendaOutboxStanding[];
  readonly refusals: () => readonly AgendaOutboxRefusal[];
}

interface Clock {
  readonly now: () => number;
  readonly setTimer: (run: () => void, ms: number) => unknown;
  readonly clearTimer: (handle: unknown) => void;
}

const placeOf = (daemon: string, ferret: string): string => `${daemon}\u0000${ferret}`;
const NONE: readonly DeviceReply[] = Object.freeze([]);

/** Whom the machine says the words go to: a ferret, nobody (`null`), or nothing said (an older machine, an answer that was lost). */
const toldBy = (answer: unknown): string | null | undefined => {
  const told = (answer as { readonly told?: unknown } | null | undefined)?.told;
  return typeof told === 'string' || told === null ? told : undefined;
};

export class DeviceReplies {
  readonly #landing = new Map<string, Landing>();
  /** The chats that look, by machine and ferret. */
  readonly #watchers = new Map<string, Set<() => void>>();
  /** The machines this device is not connected to now. */
  readonly #away = new Set<string>();
  readonly #views = new Map<string, readonly DeviceReply[]>();
  readonly #clock: Clock;

  constructor(
    private readonly outbox: OutboxWindow,
    clock: Partial<Clock> = {},
  ) {
    this.#clock = {
      now: Date.now,
      setTimer: (run, ms) => setTimeout(run, ms),
      clearTimer: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
      ...clock,
    };
    outbox.subscribe(() => this.#tell());
  }

  /**
   * The POST of an answer is over, told BEFORE the outbox lets go of its row, so no draw is without it. `sure`: the machine took it; else nobody
   * knows (the answer was lost, another tab sent it), and it waits for the machine's record under the same bound without ever claiming more.
   */
  over(entry: AgendaOutboxEntry, answer: unknown, sure: boolean): void {
    const { told } = entry;
    if (told === undefined) return;
    const to = toldBy(answer);
    // It went to another ferret, or to none: it is not this chat's. The item says where it is.
    if (sure && to !== undefined && to !== told.ferret) return;
    this.#landing.delete(entry.id);
    this.#landing.set(entry.id, {
      daemon: entry.daemonId,
      reply: Object.freeze({
        key: entry.id,
        id: told.id,
        ferretId: told.ferret,
        message: told.text,
        createdAt: entry.createdAt,
        phase: sure ? 'sent' : 'sending',
      }),
      since: this.#clock.now(),
      left: LANDS_WITHIN_MS,
      running: undefined,
      held: false,
    });
    for (const key of [...this.#landing.keys()].slice(0, -MOST_LANDING)) this.#drop(key);
    this.#run();
  }

  /** The machine is connected, or it is not: an answer to one that is away waits, and no time runs out on it. */
  connected(daemon: string, isConnected: boolean): void {
    if (this.#away.has(daemon) !== isConnected) return;
    if (isConnected) this.#away.delete(daemon);
    else this.#away.add(daemon);
    this.#run();
    this.#tell();
  }

  /** The person unpaired this machine: nothing of it is drawn any more. */
  forget(daemon: string): void {
    for (const [key, each] of [...this.#landing]) if (each.daemon === daemon) this.#drop(key);
    this.#away.delete(daemon);
    this.#tell();
  }

  /** What Conversation is given for one machine. */
  hookFor(daemon: string): ConversationDeviceReplies {
    return Object.freeze({
      subscribe: (ferret: string, listener: () => void) => this.#watch(placeOf(daemon, ferret), listener),
      entries: (ferret: string) => this.#entries(daemon, ferret),
      confirm: (ferret: string, keys: readonly string[]) => {
        const gone = keys.filter(key => {
          const each = this.#landing.get(key);
          // Never one the machine has not answered: the outbox still sends that one.
          return each?.reply.phase === 'sent' && each.daemon === daemon && each.reply.ferretId === ferret;
        });
        for (const key of gone) this.#drop(key);
        if (gone.length > 0) this.#tell();
      },
      held: (ferret: string, keys: readonly string[]) => {
        for (const [key, each] of this.#landing)
          if (each.daemon === daemon && each.reply.ferretId === ferret) each.held = keys.includes(key);
        this.#run();
      },
    });
  }

  #watch(place: string, listener: () => void): () => void {
    for (const [key, each] of [...this.#landing])
      if (this.#watching(each) === 0 && this.#clock.now() - each.since > UNWATCHED_MS) this.#drop(key);
    const watchers = this.#watchers.get(place) ?? new Set();
    watchers.add(listener);
    this.#watchers.set(place, watchers);
    this.#run();
    return () => {
      watchers.delete(listener);
      if (watchers.size === 0 && this.#watchers.get(place) === watchers) {
        this.#watchers.delete(place);
        this.#views.delete(place);
      }
      this.#run();
    };
  }

  #watching({ daemon, reply }: Landing): number {
    return this.#watchers.get(placeOf(daemon, reply.ferretId))?.size ?? 0;
  }

  /** Lets the time of each landing answer run, or stand, as its chat and its machine are now. */
  #run(): void {
    for (const [key, each] of this.#landing) {
      const runs = !each.held && !this.#away.has(each.daemon) && this.#watching(each) > 0;
      if (runs === (each.running !== undefined)) continue;
      if (each.running === undefined) {
        each.running = {
          from: this.#clock.now(),
          timer: this.#clock.setTimer(() => {
            this.#drop(key);
            this.#tell();
          }, each.left),
        };
        continue;
      }
      this.#clock.clearTimer(each.running.timer);
      each.left = Math.max(0, each.left - (this.#clock.now() - each.running.from));
      each.running = undefined;
    }
  }

  #drop(key: string): void {
    const each = this.#landing.get(key);
    if (each?.running !== undefined) this.#clock.clearTimer(each.running.timer);
    this.#landing.delete(key);
  }

  #tell(): void {
    for (const watchers of [...this.#watchers.values()]) for (const listener of [...watchers]) listener();
  }

  /** The replies to one ferret, oldest first: the same array, and the same objects in it, until one of them changes. */
  #entries(daemon: string, ferret: string): readonly DeviceReply[] {
    const place = placeOf(daemon, ferret);
    const held = this.#views.get(place) ?? NONE;
    const known = new Map(held.map(reply => [reply.key, reply]));
    const next = this.#read(daemon, ferret).map(reply => {
      const before = known.get(reply.key);
      return before !== undefined && before.phase === reply.phase && before.refused === reply.refused ? before : reply;
    });
    if (next.length === held.length && next.every((reply, index) => reply === held[index])) return held;
    const view = Object.freeze(next);
    this.#views.set(place, view);
    return view;
  }

  #read(daemon: string, ferret: string): readonly DeviceReply[] {
    const mine = new Map<string, DeviceReply>();
    // One that waits for its Undo is no answer yet, and a further line follows the answer it is about.
    for (const each of this.outbox.snapshot())
      if (each.daemonId === daemon && each.told?.ferret === ferret && !each.held)
        mine.set(each.id, {
          key: each.id,
          id: each.told.id,
          ferretId: ferret,
          message: each.told.text,
          createdAt: each.createdAt,
          phase: each.waits || this.#away.has(daemon) ? 'waiting' : 'sending',
        });
    // "Nobody knows" is no refusal: the chat never says that it was not sent.
    for (const each of this.outbox.refusals())
      if (each.daemonId === daemon && each.told?.ferret === ferret && each.message !== NOT_SURE)
        mine.set(each.id, {
          key: each.id,
          id: each.told.id,
          ferretId: ferret,
          message: each.told.text,
          createdAt: each.createdAt,
          phase: 'waiting',
          refused: each.message,
        });
    for (const [key, each] of this.#landing)
      if (each.daemon === daemon && each.reply.ferretId === ferret) mine.set(key, each.reply);
    return [...mine.values()].sort((a, b) => (a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0));
  }
}
