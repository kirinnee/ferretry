/**
 * WHAT THE TOPICS PLACE AND THE INBOX CHIPS KNOW OF EACH TOPIC: how many agendas are open on it, and which topic an agenda is
 * on. An ask row does not carry its topic, so each followed topic is read once (`GET /v1/topics/:id`, its agendas open first),
 * a few at a time, and only when the open list or the topics changed since the last read. It is a read model over what the
 * daemon already stores: nothing here is written back, and a topic that cannot be read simply has no count and no chips.
 */

import { z } from 'zod';
import { type AgendaCall, agendaCall } from './agenda-call.ts';
import { TOPIC_ONE } from './agenda-wire.ts';

/** The most topics read for their counts, and how many are read at once: a big follow list never fans out. */
export const MAX_TOPICS_READ = 50;
export const TOPIC_READ_CONCURRENCY = 4;

const TopicFactsSchema = z.object({
  agendas: z.array(z.object({ id: z.string(), state: z.string(), action: z.string().optional() })),
});

interface TopicFacts {
  readonly openAgendas: number;
}

export interface TopicsSnapshot {
  readonly facts: ReadonlyMap<string, TopicFacts>;
  /** An agenda id to the topic it is on, for the chip an Inbox row shows. */
  readonly topicOfAgenda: ReadonlyMap<string, string>;
  /** An agenda id to the type of its current action (`got-it`, `choice`, `form`, `later`), for the answer its row can give. */
  readonly actionOf: ReadonlyMap<string, string>;
}

const NONE: TopicsSnapshot = { facts: new Map(), topicOfAgenda: new Map(), actionOf: new Map() };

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
  async refresh(client: AgendaCall, ids: readonly string[], signature: string): Promise<void> {
    if (signature === this.#signature) return;
    this.#signature = signature;
    const generation = ++this.#generation;
    const wanted = ids.slice(0, MAX_TOPICS_READ);
    const facts = new Map<string, TopicFacts>();
    const topicOfAgenda = new Map<string, string>();
    const actionOf = new Map<string, string>();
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
          if (agenda.action !== undefined) actionOf.set(agenda.id, agenda.action);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(TOPIC_READ_CONCURRENCY, wanted.length) }, worker));
    // A newer refresh began while this one read: its answer is the one that counts.
    if (generation !== this.#generation) return;
    this.#snapshot = { facts, topicOfAgenda, actionOf };
    for (const listener of [...this.#listeners]) listener();
  }
}
