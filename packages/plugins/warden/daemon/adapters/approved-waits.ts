import type { StatePort } from '@ferretry/kernel/contract';
import { type ApprovedWaitsFile, WARDEN_APPROVED_WAITS } from '../../contract/approved-waits.ts';

const EMPTY: ApprovedWaitsFile = { format: 1, waits: {}, ranOut: {} };

/**
 * `state/warden/approved-waits.json` over the kernel's state folder: the owner's Yes that waits for jobs, and the Yes that ran out.
 * Read whole; changed only by one atomic read-modify-write. A file the kernel found damaged is put aside by the kernel with ONE line
 * in its journal, and is never written over: the write then throws, so a Yes is refused (as today) instead of being lost.
 */
export class StateApprovedWaits {
  constructor(private readonly state: StatePort) {}

  /** What is stored; none yet reads as empty. A file that cannot be read THROWS. */
  async read(): Promise<ApprovedWaitsFile> {
    const read = await this.state.read(WARDEN_APPROVED_WAITS);
    if (!read.ok) throw new Error(read.error.sentence);
    return read.value ?? EMPTY;
  }

  /** `change` runs inside the file's own serialization chain on what is stored NOW; its answer is what is stored. */
  async update(change: (file: ApprovedWaitsFile) => ApprovedWaitsFile): Promise<ApprovedWaitsFile> {
    const written = await this.state.update(WARDEN_APPROVED_WAITS, current => change(current ?? EMPTY));
    if (!written.ok) throw new Error(written.error.sentence);
    return written.value;
  }
}
