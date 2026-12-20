import type { StatePort } from '@ferretry/kernel/contract';
import type { CauseRecord } from '../../../contract/causes.ts';
import { FerretCauseFiles, FerretOwnerStopFiles } from '../../../contract/index.ts';
import type { CauseStore } from '../../lib/ferrets/causes.ts';

/** How much of the end of `causes.jsonl` a read looks at: more than the file is allowed to grow to, so a read sees it all. */
const READ_WINDOW_BYTES = 1024 * 1024;

/** How big `causes.jsonl` may get before it is cut back (about 400 lines): the log is for `fy status`, never for a decision. */
export const CAUSES_MAX_BYTES = 256 * 1024;

/** How many of the latest lines a cut keeps: far more than `fy status` shows. */
export const CAUSES_KEPT_LINES = 100;

/** The part of the kernel's state port the cause store uses. */
export type CauseState = Pick<StatePort, 'append' | 'tail' | 'read' | 'write' | 'remove' | 'version'>;

/**
 * A ferret's cause lines (`state/ferrets/<ferret>/causes.jsonl`) and the owner's stop while it holds
 * (`owner-stop.json`), kept through the kernel's state port. The log is BOUNDED: an append that takes it past
 * {@link CAUSES_MAX_BYTES} cuts it back to its latest {@link CAUSES_KEPT_LINES} lines. The hold is its own small document,
 * read whole, so no amount of log lines can push it out of sight.
 */
export function stateCauseStore(state: CauseState): CauseStore {
  const read = async (ferret: Parameters<CauseStore['read']>[0]) =>
    await state.tail(FerretCauseFiles, { maxBytes: READ_WINDOW_BYTES, name: ferret });
  return {
    append: async (ferret, record) => {
      const landed = await state.append(FerretCauseFiles, record, ferret);
      // The line is kept already; a cut that fails leaves a longer file and no harm, so it is never the append's failure.
      if (landed.offset + landed.length < CAUSES_MAX_BYTES) return;
      // A `jsonl` file is replaced whole by an ARRAY of its records (the port's own words), swapped in on the append chain.
      const kept = (await read(ferret)).records.slice(-CAUSES_KEPT_LINES) as unknown as CauseRecord;
      await state.write(FerretCauseFiles, kept, ferret).catch(() => undefined);
    },
    read: async ferret => (await read(ferret)).records,
    checked: async ferret => {
      // No file is not "no lines": a reader must be able to tell a ferret that never had a cause from one whose are unreadable.
      if ((await state.version(FerretCauseFiles, ferret)) === undefined) return { kind: 'absent' };
      const tail = await state.tail(FerretCauseFiles, { maxBytes: READ_WINDOW_BYTES, name: ferret });
      return { kind: 'read', records: tail.records, unreadable: tail.unreadable };
    },
    heldStop: async ferret => {
      const held = await state.read(FerretOwnerStopFiles, ferret);
      if (!held.ok) throw new Error('the owner stop document is damaged');
      return held.value;
    },
    holdStop: async (ferret, record) => {
      await state.write(FerretOwnerStopFiles, record, ferret);
    },
    liftStop: async ferret => {
      await state.remove(FerretOwnerStopFiles, ferret);
    },
  };
}
