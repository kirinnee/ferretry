import type { FerretId } from '@ferretry/kernel/contract';

/** Which file the Tail reads for a ferret, and what that file is. */
export interface TailFile {
  readonly file: string;
  /**
   * Set when the file is not the harness's own transcript (a runner's own record file): the format a `tail` half declares
   * (`FerretTailImplementation.format`), which then chooses the translator. Absent: the harness's own transcript.
   */
  readonly format?: string;
  /**
   * Set when `file` is a DATABASE and not a transcript: the session of it this ferret is in. The half that reads it declares
   * `rows`, and the Tail host reads it read-only with a rows tap.
   */
  readonly session?: string;
  /**
   * Resolves when nothing more will be written to `file` by whoever writes it (a runner's record file: its agent has ended and
   * its write queue is empty). Asked of the file a ferret is LEAVING, before the Tail host reads it to its end and moves to the
   * next: a final record written after that read would be lost. Never rejects; the asker bounds the wait. Absent: nobody is
   * known to be writing it (a harness's own transcript, which the host drains by its own snapshot).
   */
  readonly settled?: () => Promise<void>;
}

/**
 * Additive (FT-25): the file the Ferret-tail's roster reads for a ferret, offered by a harness that must name it to the Tail
 * WITHOUT taking part in the live readout. A harness that answers `Harness.transcriptStamp` also makes the turn watch, the live
 * activity and the transcript-change signal read that file (they ask it every half second); a harness whose own reader is not
 * ready for that names its file here instead and keeps being decided from its pane. The roster asks `tailFile` first and
 * `transcriptStamp` second. `undefined` while no file is proved. Never throws.
 */
export interface TailFileHarness {
  tailFile?(ferret: FerretId): Promise<TailFile | undefined>;
}
