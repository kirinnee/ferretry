import type { TailImplementation } from '@ferretry/kernel/contract';
export type { TailSendAccess } from './send-access.ts';
import type { ChannelKind } from './send.ts';
import type { RowsHalf } from './rows.ts';
import type { TailFile } from './tail-file.ts';
import type { Translator } from './translator.ts';

export * from './channel.ts';
export * from './control-wire.ts';
export * from './delivery.ts';
export * from './feed.ts';
export * from './link.ts';
export * from './older.ts';
export * from './record-fields.ts';
export * from './older.ts';
export * from './registers.ts';
export * from './rows.ts';
export * from './send.ts';
export * from './send-wire.ts';
export * from './tail-file.ts';
export * from './translator.ts';
export * from './unified.ts';

/**
 * A plugin's `tail` half: the Translator for its harness, and the channels its harness is sent through, in the order a send
 * tries them (Claude: `mcp-channel`, then `typed`). The ledger picks one per attempt (its runtime's `channel` setting and the
 * sender decide); the host only offers them. None named: every send to that harness is refused.
 */
export type FerretTailImplementation = TailImplementation<Translator<unknown>> & {
  readonly translator: Translator<unknown>;
  readonly channels?: readonly ChannelKind[];
  /**
   * Set by a half that reads a record file of this format instead of a harness's own transcript ({@link TailFile.format}):
   * it is found by this name alone, never by a harness's.
   */
  readonly format?: string;
  /** Set by a half whose harness keeps its conversation in a database ({@link TailFile.session}): the Tail host reads it read-only. */
  readonly rows?: RowsHalf;
  /**
   * A format only some harnesses may use (a rule of the harness's code, never of the file's words): any other harness that names
   * this format is read as `otherwise`, a format of its own half, at the attach and when a saved reader is restored alike.
   */
  readonly onlyFor?: { readonly harness: (harness: string) => boolean; readonly otherwise: string };
};
export { HOST_START_GRAMMAR } from './start-wire.ts';
