/**
 * A ferret's conversation as a Device Sync object (FT-14): `conversation:<ferretId>` is the list of its rows, each tail
 * record one `append` at the record's own version. It keeps no copy: the head, the catch-up and the page are all cut from
 * what the tail holds now, so there is one set of records and nothing that can drift from it.
 */
import type { TailEvent, TailRecord } from '@ferretry/core-ferrets/contract';
import type { ApiRequest, SyncChange, SyncSource, SyncVersion } from '@ferretry/kernel/contract';
import { pageOf, rowOf } from './rows.ts';

const CONVERSATION_SYNC_KIND = 'conversation';

/** One ferret's records as the tail holds them now, and every later one as it arrives. */
export interface HeldTail {
  /** Oldest first, one epoch, seq rising by one. */
  all(): readonly TailRecord[];
  subscribe(listener: (event: TailEvent) => void): () => void;
}

export interface ConversationSourceDeps {
  /** `undefined`: the ferret has no tail here. */
  readonly tail: (ferret: string) => HeldTail | undefined;
  /** Whether this caller may read this ferret's conversation now. */
  readonly mayRead: (ferret: string, request: ApiRequest) => boolean;
  /**
   * Whether the Tail host is down. A tail that holds nothing while it is down is NOT an empty conversation: the object is gone (the
   * chat says so and asks again), never a page that reads "the beginning". Rows already held stay readable.
   * `ready`: a daemon that has just started has no tail of this ferret YET; until it resolves nobody is told the object is gone.
   * `late`: that wait ran out before the ferret's rows were in: gone too, not empty.
   */
  readonly host?: {
    down(): boolean;
    onDown(listener: () => void): () => void;
    readonly ready?: ((ferret: string) => Promise<void>) | undefined;
    readonly late?: ((ferret: string) => boolean) | undefined;
  };
}

/** A tail that holds nothing yet. No record has epoch 0, so the first one to arrive makes a follower take a fresh page. */
const NOTHING: SyncVersion = { epoch: 0, seq: 0 };

const ferretOf = (id: string): string => id.slice(CONVERSATION_SYNC_KIND.length + 1);

/** A record already shown under an earlier version adds no row; its version still passes, so no follower sees a hole. */
function changeOf(record: TailRecord, held: readonly TailRecord[]): SyncChange {
  const repeat = held.some(other => other.recordId === record.recordId && other.version.seq < record.version.seq);
  return { op: 'append', items: repeat ? [] : [rowOf(record)] };
}

export function conversationSource(deps: ConversationSourceDeps): SyncSource {
  const tailOf = (id: string): HeldTail | undefined => {
    const ferret = ferretOf(id);
    const tail = deps.tail(ferret);
    const unread = deps.host?.down() === true || deps.host?.late?.(ferret) === true;
    return unread && tail?.all().length === 0 ? undefined : tail;
  };
  const headOf = (records: readonly TailRecord[]): SyncVersion => records.at(-1)?.version ?? NOTHING;

  return {
    kind: CONVERSATION_SYNC_KIND,
    // Read at each use: a source whose host has no standing yet answers at once.
    get ready() {
      const ready = deps.host?.ready;
      return ready === undefined ? undefined : async (id: string) => await ready(ferretOf(id));
    },
    allows: (id, request) => deps.mayRead(ferretOf(id), request) && tailOf(id) !== undefined,
    head: id => {
      const tail = tailOf(id);
      return tail === undefined ? undefined : headOf(tail.all());
    },
    since: (id, from, limit) => {
      const records = tailOf(id)?.all();
      const first = records?.[0];
      // The reader's next record must still be held, in the epoch it holds.
      if (records === undefined || first === undefined) return undefined;
      if (first.version.epoch !== from.epoch || first.version.seq > from.seq + 1) return undefined;
      if (from.seq > headOf(records).seq) return undefined;
      return records
        .filter(record => record.version.seq > from.seq)
        .slice(0, limit)
        .map(record => ({ version: record.version, change: changeOf(record, records) }));
    },
    snapshot: (id, maxBytes) => {
      const records = tailOf(id)?.all();
      if (records === undefined) return undefined;
      const { rows, whole } = pageOf(records, maxBytes);
      // Older records than the first one held exist when it is not the epoch's first.
      return { version: headOf(records), page: [...rows], more: !whole || (records[0]?.version.seq ?? 1) > 1 };
    },
    follow: (id, listener) => {
      const tail = tailOf(id);
      if (tail === undefined) return () => undefined;
      const cancel = tail.subscribe(event => {
        // A `reset` is not told on: the records after it carry a version that makes the follower take a fresh page.
        if (event.type === 'record')
          listener({ version: event.record.version, change: changeOf(event.record, tail.all()) });
      });
      // The host went down under an empty chat: a version out of line makes the follower ask for a page, and there is none.
      const cancelDown = deps.host?.onDown(() => {
        if (tailOf(id) === undefined)
          listener({ version: { ...NOTHING, seq: NOTHING.seq + 2 }, change: { op: 'append', items: [] } });
      });
      return () => {
        cancel();
        cancelDown?.();
      };
    },
  };
}
