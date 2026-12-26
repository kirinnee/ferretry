import type { StatePort } from '@ferretry/kernel/contract';
import { type OverAsked, OverAskedFiles } from '../../../contract/index.ts';
import type { AskedRead } from './service.ts';

/** The state port's own words for a file that is no JSON, has no `format`, or does not fit its schema: damaged, and only these. */
const DAMAGED = ['unparsable', 'no_format', 'schema'] as const;

type AskedState = Pick<StatePort, 'read' | 'write' | 'remove'>;

/**
 * The stored claim (`over-asked.json`) as the judge reads and writes it, over the real state port. Reading answers four things:
 * none, the record, UNREADABLE (any failure that is not damage: a newer build's format, an older one, a missing or unreadable
 * file, an upgrade that failed, a reason to come: the file is left exactly as it is) and DAMAGED (only the three reasons above).
 * The state port refuses to write over a file it found damaged, so a damaged file is removed first, then written anew; a remove
 * or a write that fails is `false`, and the judge then treats the file as unreadable.
 */
export function askedStore(state: AskedState) {
  return {
    async read(ferret: string): Promise<AskedRead> {
      try {
        const read = await state.read(OverAskedFiles, ferret);
        if (read.ok) return read.value === undefined ? { state: 'none' } : { state: 'record', record: read.value };
        return (DAMAGED as readonly string[]).includes(read.error.reason)
          ? { state: 'damaged' }
          : { state: 'unreadable' };
      } catch {
        return { state: 'unreadable' };
      }
    },
    async write(ferret: string, asked: OverAsked): Promise<boolean> {
      try {
        await state.write(OverAskedFiles, asked, ferret);
        return true;
      } catch {
        return false;
      }
    },
    /** For a file read as damaged only: removes it, then writes the new record. */
    async rewriteDamaged(ferret: string, asked: OverAsked): Promise<boolean> {
      try {
        await state.remove(OverAskedFiles, ferret);
        await state.write(OverAskedFiles, asked, ferret);
        return true;
      } catch {
        return false;
      }
    },
  };
}
