import type { CauseRecord } from '../../../contract/causes.ts';
import type { CauseStore } from '../../../daemon/lib/ferrets/causes.ts';

/** A cause store in memory: the lines it was given, the owner's stop while it holds, and switches that make each part fail. */
export interface MemoryCauses {
  readonly lines: CauseRecord[];
  /** The owner's stop while it holds (its own document, never derived from `lines`). */
  held: CauseRecord | undefined;
  failAppend: boolean;
  failRead: boolean;
  failHold: boolean;
  readonly store: CauseStore;
}

export function memoryCauses(): MemoryCauses {
  const memory: MemoryCauses = {
    lines: [],
    held: undefined,
    failAppend: false,
    failRead: false,
    failHold: false,
    store: {
      append: async (_ferret, record) => {
        if (memory.failAppend) throw new Error('disk full');
        memory.lines.push(record);
      },
      read: async () => {
        if (memory.failRead) throw new Error('unreadable');
        return [...memory.lines];
      },
      heldStop: async () => {
        if (memory.failRead) throw new Error('unreadable');
        return memory.held;
      },
      holdStop: async (_ferret, record) => {
        if (memory.failHold) throw new Error('disk full');
        memory.held = record;
      },
      liftStop: async () => {
        if (memory.failHold) throw new Error('disk full');
        memory.held = undefined;
      },
    },
  };
  return memory;
}
