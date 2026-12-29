import { createHash } from 'node:crypto';
import { VoiceEngineError } from '../../../contract/index.ts';
import { chunksOf } from '../engine/installer.ts';
import type { EngineFilesPort, HttpPort } from '../engine/ports.ts';
import { entryOf, WheelError } from '../native/wheel.ts';
import type { GoogleLibrary } from './catalog.ts';

const notThePin = (library: GoogleLibrary): VoiceEngineError =>
  new VoiceEngineError(
    'hash_mismatch',
    `${library.label} is not the file this version expects, so it was thrown away.`,
  );

/** The library's bytes out of the wheel as it arrives. They end only when the whole wheel was seen and is ITS pin (size and SHA-256). */
async function* libraryOf(wheel: AsyncIterable<Uint8Array>, library: GoogleLibrary): AsyncGenerator<Uint8Array> {
  const hash = createHash('sha256');
  let received = 0;
  const seen = (async function* () {
    for await (const chunk of wheel) {
      hash.update(chunk);
      received += chunk.byteLength;
      yield chunk;
    }
  })();
  try {
    yield* entryOf(seen, library.wheel.entry);
  } catch (error) {
    if (error instanceof WheelError) throw notThePin(library);
    throw error;
  }
  if (received !== library.wheel.bytes || hash.digest('hex') !== library.wheel.sha256) throw notThePin(library);
}

/**
 * Installs Google's native library: the one library is taken out of the official wheel WHILE the wheel arrives and goes to the voice host's
 * bulk lane like every other file, so neither is ever held in the daemon. It is put on its name only when the wheel was exactly its pin and
 * the library is exactly ITS pin; the wheel itself is never kept. A library already on disk at its pinned size was verified when
 * written, and is kept. `onBytes` is told the wheel's bytes as they arrive, then what the library adds beyond them, so the bar counts the
 * library's own size like the other files'.
 */
export async function installLibrary(
  http: HttpPort,
  files: EngineFilesPort,
  onBytes: (received: number) => void,
  library: GoogleLibrary,
  signal?: AbortSignal,
): Promise<void> {
  if ((await files.size(library)) === library.bytes) {
    onBytes(library.bytes);
    return;
  }
  await files.mayFetch?.();
  const { url, bytes, sha256 } = library.wheel;
  const wheel = await chunksOf(http, { role: library.role, label: library.label, url, bytes, sha256 }, onBytes, signal);
  await files.put(library, libraryOf(wheel, library));
  onBytes(Math.max(0, library.bytes - bytes));
}
