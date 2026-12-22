import type { SendPort } from './send.ts';

/** One ferret's delivery lane, beside its followed Tail view. Link health is admission only, never proof. */
export interface TailSendAccess extends SendPort {
  up(): boolean;
  /** The mirror proved a final read of this named file; the receiver must also exclude post-hand gaps. */
  onDrained(listener: (file: string | undefined) => void): () => void;
}
