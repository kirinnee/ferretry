import { FerretLoopRunFiles } from './state/loop-run.state.ts';

/** The one extra session-root file that travels in a relocation bundle; no other root file is admitted. */
export const LOOP_RUN_TRANSFER_FILE = FerretLoopRunFiles.path.slice(2);

/** A transfer carries this one whole, versioned file, never unvalidated start-body fields. */
export function readTransferredLoopStamp(bytes: Uint8Array) {
  if (bytes.byteLength > 1024)
    throw new Error(
      'The moved run stamp is too large. Its work is kept: start a new ferret in its work folder yourself.',
    );
  let decoded: unknown;
  try {
    decoded = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new Error(
      'The moved run stamp cannot be read. Its work is kept: start a new ferret in its work folder yourself.',
    );
  }
  if (
    typeof decoded !== 'object' ||
    decoded === null ||
    Array.isArray(decoded) ||
    !('format' in decoded) ||
    decoded.format !== FerretLoopRunFiles.format
  )
    throw new Error(
      'The moved run stamp has no supported format. Its work is kept: start a new ferret in its work folder yourself.',
    );
  const { format: _format, ...body } = decoded;
  const parsed = FerretLoopRunFiles.schema?.safeParse(body);
  if (parsed?.success !== true)
    throw new Error(
      'The moved run stamp could not be read. Its work is kept: start a new ferret in its work folder yourself.',
    );
  return parsed.data;
}

export type TransferredLoopStamp = ReturnType<typeof readTransferredLoopStamp>;

/** Start evidence and restored bytes may only strengthen each other; neither can end a different active run. */
export function stricterLoopStamp(
  held: TransferredLoopStamp | undefined,
  incoming: TransferredLoopStamp | undefined,
): TransferredLoopStamp | undefined {
  if (held === undefined) return incoming;
  if (incoming === undefined) return held;
  if (
    held.state === 'active' &&
    incoming.state === 'active' &&
    (held.home !== incoming.home || held.task !== incoming.task || held.generation !== incoming.generation)
  )
    throw new Error(
      'The carried and restored stamps name different runs. Its work is kept: start a new ferret in its work folder yourself.',
    );
  return held.state === 'active' ? held : incoming.state === 'active' ? incoming : held;
}
