/**
 * THE APP'S OWN WITHDRAWAL DELIVERY, independent of any open page. A machine can park a withdrawn code plugin only when it is
 * handed the publisher's signed list, and only this browser can read that list (over its membership). So the app itself reads
 * EVERY joined registry — when it starts (as soon as a machine's background view is mounted), on a timer, and when the tab comes back —
 * and hands each list to every paired machine it is connected to. The shell mounts `views/withdrawal-forwarder.tsx` once per allowed paired daemon, so this runs whatever page is open and for every paired machine, not only the ones whose Registries views were drawn. A list a machine could not take waits in a small durable
 * queue and is tried again on the next pass. Nothing here needs a Subscriptions card to be open.
 *
 * What still needs a device: the read itself. The registry is read through this browser's membership, so a machine whose
 * browsers are all closed hears nothing until one opens. That is the declared gap, stated in docs/registry.md.
 */
import type { SignedRegistryManifest } from '../../contract/wire/index.ts';
import { reportWithdrawals } from '../features/registries/registry-pulls-api.ts';
import type { SharedController } from '../features/shared/shared-controller.ts';
import {
  type DeliveryTarget,
  parseQueue,
  type QueuedList,
  type WithdrawalQueueStore,
  WithdrawalDelivery,
} from '../features/shared/withdrawal-delivery.ts';
import { sharedMembers } from './members.ts';
import { type RegistryClient, registryClientOf } from './registry-client.ts';
import type { PluginClient } from '@ferretry/kernel/manifest';

/** How often the app reads the joined registries again while it is open. */
export const FORWARD_EVERY_MS = 15 * 60_000;
/** A short wait after a machine's half is built, so the page settles first. */
export const FORWARD_FIRST_MS = 3_000;
/** The tab coming back never forces a read more often than this. */
export const FORWARD_MIN_GAP_MS = 2 * 60_000;

const QUEUE_KEY = 'fy-registry-withdrawal-queue';

/** The queue in this browser's local storage; with none, a queue that holds nothing. */
export function localQueueStore(storage: Pick<Storage, 'getItem' | 'setItem'> | undefined): WithdrawalQueueStore {
  return {
    load() {
      try {
        const text = storage?.getItem(QUEUE_KEY);
        return text === null || text === undefined ? [] : parseQueue(JSON.parse(text) as unknown);
      } catch {
        return [];
      }
    },
    save(entries: readonly QueuedList[]) {
      try {
        storage?.setItem(QUEUE_KEY, JSON.stringify(entries));
      } catch {
        // A full or blocked store loses only a retry: the next live read delivers the list again.
      }
    },
  };
}

type Members = Pick<SharedController, 'list' | 'browse'>;

export interface ForwarderEnvironment {
  readonly repeat: (work: () => void, ms: number) => void;
  readonly after: (work: () => void, ms: number) => void;
  /** Calls `work` each time the tab becomes visible again. */
  readonly onVisible: (work: () => void) => unknown;
  readonly now: () => number;
}

export class WithdrawalForwarder {
  readonly #machines = new Map<string, RegistryClient>();
  #started = false;
  #running: Promise<void> | undefined;
  #last = 0;

  constructor(
    private readonly members: Members,
    private readonly delivery: WithdrawalDelivery,
    private readonly env: ForwarderEnvironment,
  ) {}

  /** A machine this app is connected to, so lists reach it. Idempotent. */
  attach(machine: string, client: RegistryClient): void {
    this.#machines.set(machine, client);
    if (!this.#started) {
      this.#started = true;
      this.env.after(() => void this.pass(), FORWARD_FIRST_MS);
      this.env.repeat(() => void this.pass(), FORWARD_EVERY_MS);
      this.env.onVisible(() => {
        if (this.env.now() - this.#last >= FORWARD_MIN_GAP_MS) void this.pass();
      });
    }
  }

  /** This machine's half is gone (blocked, paused or unpaired): lists stop going to it. */
  detach(machine: string): void {
    this.#machines.delete(machine);
  }

  /** The machines lists are handed to now. */
  attached(): readonly string[] {
    return [...this.#machines.keys()];
  }

  /** The live, signed list of every registry of every publisher this browser joined. A saved copy is never one. */
  async #lists(): Promise<readonly SignedRegistryManifest[]> {
    const found: SignedRegistryManifest[] = [];
    let subscriptions: Awaited<ReturnType<Members['list']>> = [];
    try {
      subscriptions = await this.members.list();
    } catch {
      return found;
    }
    for (const subscription of subscriptions) {
      if (subscription.status === 'refused') continue;
      try {
        const attempt = await this.members.browse(subscription);
        if (attempt.kind !== 'ok') continue;
        for (const view of attempt.value.registries)
          if (view.offline !== true && view.signed !== undefined) found.push(view.signed);
      } catch {
        // One publisher that cannot be read must not stop the others.
      }
    }
    return found;
  }

  /** One pass, never two at once. Failures are kept for the next pass, never thrown. */
  pass(): Promise<void> {
    this.#running ??= (async () => {
      try {
        this.#last = this.env.now();
        const targets: DeliveryTarget[] = [...this.#machines].map(([machine, client]) => ({
          machine,
          send: signed => reportWithdrawals(client, signed),
        }));
        await this.delivery.deliver(await this.#lists(), targets);
      } catch {
        // The queue is saved after every attempt; what failed here is tried again at the next pass.
      } finally {
        this.#running = undefined;
      }
    })();
    return this.#running;
  }
}

/** Calls `work` each time the tab becomes visible again. */
export function whenVisible(work: () => void, doc: Pick<Document, 'addEventListener' | 'visibilityState'>): void {
  doc.addEventListener('visibilitychange', () => {
    if (doc.visibilityState === 'visible') work();
  });
}

let delivery: WithdrawalDelivery | undefined;
let forwarder: WithdrawalForwarder | undefined;

/** The one delivery queue of this document, shared by the background pass and any open card. */
export function sharedDelivery(): WithdrawalDelivery {
  delivery ??= new WithdrawalDelivery(localQueueStore(typeof localStorage === 'undefined' ? undefined : localStorage));
  return delivery;
}

/** The app-wide forwarder. Timers run only where there is a browser with a database for the member keys. */
export function sharedForwarder(): WithdrawalForwarder {
  const browser = typeof indexedDB !== 'undefined' && typeof document !== 'undefined';
  // The member controller is asked only when a pass reads, so attaching a machine opens no database.
  const members: Members = {
    list: async () => await sharedMembers().list(),
    browse: async subscription => await sharedMembers().browse(subscription),
  };
  forwarder ??= new WithdrawalForwarder(members, sharedDelivery(), {
    repeat: (work, ms) => {
      if (browser) setInterval(work, ms);
    },
    after: (work, ms) => {
      if (browser) setTimeout(work, ms);
    },
    onVisible: work => browser && whenVisible(work, document),
    now: () => Date.now(),
  });
  return forwarder;
}

/**
 * The shell's background view for this paired machine is mounted: it is now somewhere the app can hand a list to, whatever
 * page is open. Answers how to stop (the view unmounted).
 */
export function attachWithdrawals(machine: string, client: Pick<PluginClient, 'call'>): () => void {
  sharedForwarder().attach(machine, registryClientOf(client));
  return () => sharedForwarder().detach(machine);
}
