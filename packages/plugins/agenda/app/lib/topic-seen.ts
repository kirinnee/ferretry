/**
 * THE DOT ON A TOPIC (per device): a topic shows a dot when its page changed since this device last opened it. What a device
 * has opened is its own fact, so it is kept in this browser's storage (one small map of topic id to the `at` it showed when it
 * was opened) and never sent anywhere. Storage that is missing or throws means every topic reads as unopened, never a crash.
 */

import { z } from 'zod';

const SeenSchema = z.record(z.string(), z.string());

type SeenStorage = Pick<Storage, 'getItem' | 'setItem'>;

/** The topics' seen marks of one machine, in `storage` (undefined: nothing is kept). */
export class TopicSeen {
  #marks: Readonly<Record<string, string>>;
  #version = 0;
  readonly #listeners = new Set<() => void>();

  constructor(
    private readonly storage: SeenStorage | undefined,
    private readonly key: string,
  ) {
    this.#marks = this.#load();
  }

  #load(): Readonly<Record<string, string>> {
    try {
      const raw = this.storage?.getItem(this.key);
      const parsed = raw === null || raw === undefined ? undefined : SeenSchema.safeParse(JSON.parse(raw));
      return parsed?.success === true ? parsed.data : {};
    } catch {
      return {};
    }
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  /** A number that changes when a mark does: the store's snapshot. */
  getSnapshot = (): number => this.#version;

  /** Whether the topic changed since it was last opened here (never opened counts as changed). */
  changed(topic: string, at: string): boolean {
    const seen = this.#marks[topic];
    return seen === undefined || Date.parse(at) > Date.parse(seen);
  }

  /** Marks the topic opened at the `at` it showed. */
  markOpened(topic: string, at: string): void {
    this.#marks = { ...this.#marks, [topic]: at };
    this.#version += 1;
    try {
      this.storage?.setItem(this.key, JSON.stringify(this.#marks));
    } catch {
      // Not kept: the dot comes back on the next load, which is the safe side.
    }
    for (const listener of [...this.#listeners]) listener();
  }
}
