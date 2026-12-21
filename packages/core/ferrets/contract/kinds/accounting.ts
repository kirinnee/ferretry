import type { ForkPlan, HarnessTranscriptBytes } from './harness.ts';

/** Optional accounting proof from a harness fork; the generic fork contract remains usable by every harness. */
export interface AccountingForkPlan extends ForkPlan {
  /** Exact end of the copied prefix after renaming records. Trusted harness output, never transcript text. */
  readonly spendFromOffset?: number;
}

/** The daemon's accounting metadata on a proved transcript handle. Ordinary byte providers need no extra fields. */
export interface AccountingTranscriptBytes extends HarnessTranscriptBytes {
  /** Earlier bytes are inherited context, not this ferret's spend; bound to the assigned conversation. */
  readonly spendFromOffset?: number;
  /** Original ferret birth from the daemon record; copied usage keeps its earlier timestamps. */
  readonly ownerCreatedAt?: string;
}
