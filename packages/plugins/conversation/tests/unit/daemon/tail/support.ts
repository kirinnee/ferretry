import type { TailEvent, TailRecord } from '@ferretry/core-ferrets/contract';
import type { HeldTail } from '../../../../daemon/lib/tail/source.ts';

export const record = (seq: number, more: Partial<TailRecord> = {}): TailRecord => ({
  recordId: `r${seq}`,
  version: { epoch: 1, seq },
  kind: 'assistant-text',
  text: `words ${seq}`,
  ...more,
});

/** A tail as the daemon's mirror holds one: the newest records, told to every subscriber as they arrive. */
export function fakeTail(initial: readonly TailRecord[] = []) {
  let held: readonly TailRecord[] = [...initial];
  const listeners = new Set<(event: TailEvent) => void>();
  const tell = (event: TailEvent): void => {
    for (const listener of listeners) listener(event);
  };
  const tail: HeldTail = {
    all: () => held,
    subscribe: listener => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
  return {
    tail,
    listeners,
    push: (next: TailRecord): void => {
      held = [...held, next];
      tell({ type: 'record', record: next });
    },
    reset: (records: readonly TailRecord[]): void => {
      held = [...records];
      tell({ type: 'reset', epoch: records.at(-1)?.version.epoch ?? 0 });
      for (const next of records) tell({ type: 'record', record: next });
    },
  };
}
