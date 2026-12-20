import type { TailEvent, TailRecord, TailVersion } from '@ferretry/core-ferrets/contract';

/**
 * A stand-in for the Tail mirror's window, the thing `FerretsApi.tailView` hands out: the newest records of one ferret in
 * memory, bounded by a count, told to every subscriber as they arrive. It follows the real window's rules where a reader can
 * tell: a record at or below the head changes nothing, a record of another epoch starts it over (the subscribers hear a
 * `reset` first), `reset` replaces what it holds and replays it, and the newest record always stays.
 */
export interface TailWindowDouble {
  all(): readonly TailRecord[];
  subscribe(listener: (event: TailEvent) => void): () => void;
  push(record: TailRecord): void;
  reset(records: readonly TailRecord[]): void;
}

export function tailWindowDouble(limit = 200): TailWindowDouble {
  let held: readonly TailRecord[] = [];
  const listeners = new Set<(event: TailEvent) => void>();
  const tell = (event: TailEvent): void => {
    for (const listener of [...listeners]) listener(event);
  };
  const trimmed = (records: readonly TailRecord[]): readonly TailRecord[] => records.slice(-Math.max(1, limit));
  const newer = (a: TailVersion, b: TailVersion): boolean => a.epoch !== b.epoch || a.seq > b.seq;
  return {
    all: () => held,
    subscribe: listener => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    push: record => {
      const head = held.at(-1)?.version;
      if (head !== undefined && !newer(record.version, head)) return;
      if (head !== undefined && head.epoch !== record.version.epoch) {
        held = [];
        tell({ type: 'reset', epoch: record.version.epoch });
      }
      held = trimmed([...held, record]);
      tell({ type: 'record', record });
    },
    reset: records => {
      held = trimmed(records);
      tell({ type: 'reset', epoch: held.at(-1)?.version.epoch ?? 0 });
      for (const record of held) tell({ type: 'record', record });
    },
  };
}
