import type { StatePort } from '@ferretry/kernel/contract';
import { FerretLoopRunFiles, type FerretRecord } from '../../../contract/index.ts';

/** The stamp contains no credential. Keep its origin home when the ferret's other session files move. */
export async function loopTransferBytes(
  state: Pick<StatePort, 'read'> & Partial<Pick<StatePort, 'version'>>,
  record: FerretRecord,
  home: () => string,
): Promise<Uint8Array | undefined> {
  if (record.loopRunUnreadable)
    throw new Error(
      'The run stamp cannot be read. Take this ferret out of the run from a paired device before moving it.',
    );
  const version = await state.version?.(FerretLoopRunFiles, record.id);
  if (version !== undefined) {
    const read = await state.read(FerretLoopRunFiles, record.id);
    if (!read.ok || read.value === undefined) throw new Error('The run stamp could not be read for the move.');
    if (read.value.state === 'ended') return undefined;
    return new TextEncoder().encode(JSON.stringify({ format: FerretLoopRunFiles.format, ...read.value }));
  }
  const run = record.loopRun;
  return run === undefined
    ? undefined
    : new TextEncoder().encode(
        JSON.stringify({ format: FerretLoopRunFiles.format, ...run, home: run.home ?? home(), state: 'active' }),
      );
}
