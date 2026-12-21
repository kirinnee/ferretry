import type { FerretId } from '@ferretry/kernel/contract';

/**
 * Additive (FT-25): the file the Ferret-tail's roster reads for a ferret, offered by a harness that must name it to the Tail
 * WITHOUT taking part in the live readout. A harness that answers `Harness.transcriptStamp` also makes the turn watch, the live
 * activity and the transcript-change signal read that file (they ask it every half second); a harness whose own reader is not
 * ready for that names its file here instead and keeps being decided from its pane. The roster asks `tailFile` first and
 * `transcriptStamp` second. `undefined` while no file is proved. Never throws.
 */
export interface TailFileHarness {
  tailFile?(ferret: FerretId): Promise<{ readonly file: string } | undefined>;
}
