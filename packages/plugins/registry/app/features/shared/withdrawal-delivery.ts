/**
 * Carrying a publisher's signed list to the machines, and not losing it on the way.
 *
 * A machine parks a withdrawn code plugin only once it has been TOLD (the app reads the registry over this browser's
 * membership; a machine cannot). So a delivery that fails must not vanish: each list that could not be delivered stays in a
 * small durable queue (one newest list per machine and registry, a few at most) and is tried again on the next pass, until
 * the machine takes it, it is old, or it has been refused too often to be worth another try. The machine checks every
 * signature itself; nothing here is trusted by it.
 */
import { z } from 'zod';
import { type SignedRegistryManifest, SignedRegistryManifestSchema } from '../../../contract/wire/index.ts';

/** The most lists held. One is at most a few hundred lines, so this keeps the store small. */
export const QUEUE_MAX = 40;
/** Tries before a list is given up on: a machine that refuses it eight times will not take it. */
export const QUEUE_MAX_ATTEMPTS = 8;
/** A list older than this is not worth delivering: the next live read replaces it. */
export const QUEUE_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

const QueuedListSchema = z.strictObject({
  machine: z.string().min(1).max(200),
  registryId: z.string().min(1).max(100),
  revision: z.number().int().min(1),
  attempts: z.number().int().min(0),
  queuedAt: z.number().int().min(0),
  signed: SignedRegistryManifestSchema,
});
export type QueuedList = z.infer<typeof QueuedListSchema>;

/** Where the queue lives between visits. Reading never throws: what cannot be read is no queue. */
export interface WithdrawalQueueStore {
  load(): readonly QueuedList[];
  save(entries: readonly QueuedList[]): void;
}

/** Parses what a store held, dropping any entry that is not one of ours. */
export function parseQueue(raw: unknown): readonly QueuedList[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap(entry => {
    const parsed = QueuedListSchema.safeParse(entry);
    return parsed.success ? [parsed.data] : [];
  });
}

/** A machine to deliver to, by a stable id, and how to hand it one list. */
export interface DeliveryTarget {
  readonly machine: string;
  send(signed: SignedRegistryManifest): Promise<DeliveryAnswer>;
}

interface DeliveryAnswer {
  readonly withdrawn: readonly unknown[];
  readonly parked: number;
  readonly incomplete?: number;
}

export interface DeliveryResult {
  /** What each machine answered to a list it took. */
  readonly answers: readonly DeliveryAnswer[];
  /** Lists still waiting for a machine after this pass. */
  readonly queued: number;
}

const keyOf = (machine: string, registryId: string): string => `${machine}\u0000${registryId}`;

export class WithdrawalDelivery {
  /** Passes take turns: each reads the queue and writes it back. */
  #turn: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly store: WithdrawalQueueStore,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Queues `lists` for every target (the newest per machine and registry), then tries every queued list whose machine is a
   * target. A list a machine took leaves the queue; one it did not stays, counted, until it is given up on.
   */
  deliver(lists: readonly SignedRegistryManifest[], targets: readonly DeliveryTarget[]): Promise<DeliveryResult> {
    const next = this.#turn.then(
      () => this.#pass(lists, targets),
      () => this.#pass(lists, targets),
    );
    this.#turn = next.catch(() => undefined);
    return next;
  }

  async #pass(lists: readonly SignedRegistryManifest[], targets: readonly DeliveryTarget[]): Promise<DeliveryResult> {
    const held = new Map<string, QueuedList>();
    for (const entry of this.store.load()) {
      if (this.now() - entry.queuedAt > QUEUE_MAX_AGE_MS) continue;
      held.set(keyOf(entry.machine, entry.registryId), entry);
    }
    for (const signed of lists)
      for (const target of targets) {
        const { registryId, revision } = signed.manifest;
        const key = keyOf(target.machine, registryId);
        const known = held.get(key);
        if (known === undefined || revision > known.revision)
          held.set(key, { machine: target.machine, registryId, revision, attempts: 0, queuedAt: this.now(), signed });
      }
    // Persist BEFORE sending: a browser closed in the middle of one machine's request keeps every retry.
    this.#save(held);
    const answers: DeliveryAnswer[] = [];
    for (const [key, entry] of [...held]) {
      const target = targets.find(candidate => candidate.machine === entry.machine);
      if (target === undefined) continue;
      try {
        answers.push(await target.send(entry.signed));
        held.delete(key);
      } catch {
        if (entry.attempts + 1 >= QUEUE_MAX_ATTEMPTS) held.delete(key);
        else held.set(key, { ...entry, attempts: entry.attempts + 1 });
      }
    }
    return { answers, queued: this.#save(held) };
  }

  /** Writes the newest few; answers how many are kept. */
  #save(held: ReadonlyMap<string, QueuedList>): number {
    const kept = [...held.values()].toSorted((left, right) => right.queuedAt - left.queuedAt).slice(0, QUEUE_MAX);
    this.store.save(kept);
    return kept.length;
  }
}
