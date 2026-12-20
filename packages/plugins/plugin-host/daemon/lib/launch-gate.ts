import type { ApprovalRecord, ApprovedCopies } from './ports.ts';
import { type Sha256, toHex } from './files.ts';

/** One approved executable, shared by boot, swaps and every retry. No path is reopened after this snapshot is checked. */
export class LaunchGate {
  constructor(
    private readonly approvals: ApprovalRecord,
    private readonly copies: ApprovedCopies,
    private readonly sha256: Sha256,
    private readonly build: {
      readonly id: string;
      readonly version: string;
      readonly hash: string;
      readonly daemonHash: string;
    },
  ) {}

  async approved(): Promise<boolean> {
    const record = (await this.approvals.all())[this.build.id];
    // A failed replacement may keep the previously proven build. Withdrawal removes the entire record.
    return [record, record?.running].some(
      candidate =>
        candidate?.hash === this.build.hash &&
        candidate.version === this.build.version &&
        candidate.daemonHash === this.build.daemonHash,
    );
  }

  async load(): Promise<Uint8Array> {
    const kept = await this.copies.readBuilt(this.build.id, this.build.hash, 'daemon');
    // The read's buffer belongs to the port. Keep our own immutable-by-ownership snapshot across the awaits below.
    const bytes = kept === undefined ? undefined : new Uint8Array(kept);
    if (bytes === undefined || toHex(await this.sha256(bytes)) !== this.build.daemonHash)
      throw new Error('the executable no longer matches the approved build');
    if (!(await this.approved())) throw new Error('the executable no longer has durable approval');
    return bytes;
  }
}
