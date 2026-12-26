/**
 * WHAT THE TOPICS PLACE AND THE INBOX CHIPS KNOW OF EACH TOPIC: how many agendas are open on it, and which topic an agenda is
 * on. An ask row does not carry its topic, so each followed topic is read once (`GET /v1/topics/:id`, its agendas open first),
 * a few at a time, and only when the open list or the topics changed since the last read. It is a read model over what the
 * daemon already stores: nothing here is written back, and a topic that cannot be read simply has no count and no chips.
 *
 * It also holds what each answer button was DRAWN for: every agenda on the owner's turn whose round is a got-it, a choice or a form
 * is read once more (`GET /v1/agendas/:id`), and its etag, action type and default are kept as the {@link ShownRound}
 * its row's button stands for (a form's says Open). A tap answers that round and nothing else (`agenda-reply.ts`).
 */

import { z } from 'zod';
import { type AgendaCall, agendaCall } from './agenda-call.ts';
import { readShown, type ShownRound } from './agenda-reply.ts';
import { TOPIC_ONE } from './agenda-wire.ts';

/** The most topics read for their counts, and how many are read at once: a big follow list never fans out. */
export const MAX_TOPICS_READ = 50;
export const TOPIC_READ_CONCURRENCY = 4;
/** The most agendas read for the round their button stands for. A row past it simply opens its own page. */
export const MAX_ROUNDS_READ = 100;

const TopicFactsSchema = z.object({
  agendas: z.array(
    z.object({ id: z.string(), state: z.string(), waiting: z.string().optional(), action: z.string().optional() }),
  ),
});

interface TopicFacts {
  readonly openAgendas: number;
}

/** What an open Inbox row says of itself: enough to know whether its answer button may be drawn, whatever topic it is on or none. */
export interface OpenRow {
  readonly id: string;
  readonly type: string;
  readonly state: string;
  readonly waiting?: string | undefined;
}

export interface TopicsSnapshot {
  readonly facts: ReadonlyMap<string, TopicFacts>;
  /** An agenda id to the topic it is on, for the chip an Inbox row shows. */
  readonly topicOfAgenda: ReadonlyMap<string, string>;
  /** An agenda id to the round its answer button was drawn for; an agenda with none opens its own page. */
  readonly shown: ReadonlyMap<string, ShownRound>;
}

const NONE: TopicsSnapshot = { facts: new Map(), topicOfAgenda: new Map(), shown: new Map() };

const ROUNDS_READ: ReadonlySet<string> = new Set(['got-it', 'choice', 'form']);

/** Whether a row can show a button at all: the agenda is open, on the owner's turn, and its round is one a tap answers or opens (a form). */
const answerable = (agenda: { readonly state: string; readonly waiting?: string; readonly action?: string }): boolean =>
  agenda.state === 'open' && agenda.waiting === 'owner' && ROUNDS_READ.has(agenda.action ?? '');

export class TopicIndex {
  #snapshot: TopicsSnapshot = NONE;
  #signature: string | undefined;
  #generation = 0;
  readonly #listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  getSnapshot = (): TopicsSnapshot => this.#snapshot;

  /** Reads the topics in `ids` again unless `signature` (what the caller saw change) is the one already read. */
  async refresh(
    client: AgendaCall,
    ids: readonly string[],
    signature: string,
    open: readonly OpenRow[] = [],
    /** Topics are switched off: an item with a page of a topic is opened, never answered on its row (`agenda-reply.ts`). */
    topicsOff = false,
  ): Promise<void> {
    if (signature === this.#signature) return;
    this.#signature = signature;
    const generation = ++this.#generation;
    const wanted = ids.slice(0, MAX_TOPICS_READ);
    const facts = new Map<string, TopicFacts>();
    const topicOfAgenda = new Map<string, string>();
    const answerables: string[] = [];
    let next = 0;
    const worker = async (): Promise<void> => {
      for (let index = next++; index < wanted.length; index = next++) {
        const id = wanted[index] as string;
        const read = await agendaCall(client, TOPIC_ONE, { params: { id } })
          .then(body => TopicFactsSchema.safeParse(body))
          .catch(() => undefined);
        if (read?.success !== true) continue;
        facts.set(id, { openAgendas: read.data.agendas.filter(agenda => agenda.state === 'open').length });
        for (const agenda of read.data.agendas) {
          topicOfAgenda.set(agenda.id, id);
          if (answerable(agenda)) answerables.push(agenda.id);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(TOPIC_READ_CONCURRENCY, wanted.length) }, worker));
    // An agenda no read topic holds (an item on no topic, or topics off) is still on the owner's turn: its button is read from the open
    // row itself, so it never depends on a topic being there to be read.
    for (const row of open)
      if (row.type === 'agenda' && row.state === 'open' && row.waiting === 'owner' && !topicOfAgenda.has(row.id))
        answerables.push(row.id);
    // A newer refresh began while this one read: its answer is the one that counts.
    if (generation !== this.#generation) return;
    // The chips and counts draw now (the buttons keep what they stood for, each guarded at its tap); each round is read next.
    this.#publish({ facts, topicOfAgenda, shown: this.#snapshot.shown });
    const shown = new Map<string, ShownRound>();
    const rounds = answerables.slice(0, MAX_ROUNDS_READ);
    let step = 0;
    const reader = async (): Promise<void> => {
      for (let index = step++; index < rounds.length; index = step++) {
        const id = rounds[index] as string;
        const round = await readShown(client, id, topicsOff);
        if (round !== undefined) shown.set(id, round);
      }
    };
    await Promise.all(Array.from({ length: Math.min(TOPIC_READ_CONCURRENCY, rounds.length) }, reader));
    if (generation !== this.#generation) return;
    this.#publish({ facts, topicOfAgenda, shown });
  }

  /** An answer was refused because its round changed: that row's button goes (it opens its own page) until the next read. */
  drop = (id: string): void => {
    if (!this.#snapshot.shown.has(id)) return;
    const shown = new Map(this.#snapshot.shown);
    shown.delete(id);
    this.#publish({ ...this.#snapshot, shown });
  };

  #publish(snapshot: TopicsSnapshot): void {
    this.#snapshot = snapshot;
    for (const listener of [...this.#listeners]) listener();
  }
}
