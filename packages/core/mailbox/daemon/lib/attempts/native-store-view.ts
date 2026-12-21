import type { AttemptStore } from './ledger.ts';
import type { SendEntry } from './rules.ts';

export interface NativeStore extends AttemptStore {
  pendingProjections(): Promise<readonly SendEntry[]>;
  acknowledgeProjection(expected: SendEntry): Promise<boolean>;
  /** Why a new send of this many encoded bytes cannot be taken now (too much unanswered text is held); absent when it can. */
  refusal?(bytes: number): string | undefined;
}

/** A committed Main ownership return wins over a stale prepared/handed line left by an interrupted attempt write. */
export function nativeStoreView(store: NativeStore, owned: (sendId: string) => boolean): NativeStore {
  return {
    get: store.get.bind(store),
    put: store.put.bind(store),
    putGroup: store.putGroup.bind(store),
    updateProofs: store.updateProofs.bind(store),
    pending: async () => (await store.pending()).filter(entry => owned(entry.sendId)),
    snapshot: async () => {
      const snapshot = await store.snapshot();
      return { ...snapshot, entries: snapshot.entries.filter(entry => owned(entry.sendId)) };
    },
    // Refusal debt can outlive the Main owner switch. It must still be acknowledged after that committed return.
    pendingProjections: store.pendingProjections.bind(store),
    acknowledgeProjection: store.acknowledgeProjection.bind(store),
  };
}
