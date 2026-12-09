import { createHash } from 'node:crypto';
import { VoiceEngineError } from '../../../contract/index.ts';
import type { EngineFile } from '../../../daemon/lib/engine/catalog.ts';

/** What a fake files port does for `verify`: the files of `wanted` that are not held at exactly their pin (size and SHA-256). */
export function verifyHeld(
  held: ReadonlyMap<string, Uint8Array>,
  wanted: readonly EngineFile[],
  onHashed?: (role: string) => void,
): EngineFile[] {
  const bad: EngineFile[] = [];
  for (const file of wanted) {
    onHashed?.(file.role);
    const bytes = held.get(file.role);
    if (
      bytes === undefined ||
      bytes.byteLength !== file.bytes ||
      createHash('sha256').update(bytes).digest('hex') !== file.sha256
    )
      bad.push(file);
  }
  return bad;
}

/** What a fake files port does for `put`: collects the chunks and keeps them only when they are exactly the pin. */
export async function putHeld(
  held: Map<string, Uint8Array>,
  file: EngineFile,
  chunks: AsyncIterable<Uint8Array>,
): Promise<void> {
  const parts: Uint8Array[] = [];
  for await (const chunk of chunks) parts.push(chunk.slice());
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0));
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.byteLength;
  }
  if (bytes.byteLength !== file.bytes || createHash('sha256').update(bytes).digest('hex') !== file.sha256)
    throw new VoiceEngineError(
      'hash_mismatch',
      `${file.label} is not the file this version expects, so it was thrown away.`,
    );
  held.set(file.role, bytes);
}
