import { VoiceEngineError } from '../../../contract/index.ts';
import { download } from '../engine/installer.ts';
import type { EngineFilesPort, HttpPort } from '../engine/ports.ts';
import { isPinned } from '../native/verify.ts';
import type { GoogleLibrary } from './catalog.ts';
import { readZipEntry, WheelError } from '../native/wheel.ts';

/**
 * Installs Google's native library: the official wheel is downloaded into memory and checked against ITS pin (size and SHA-256),
 * the one library is taken out of it, and the extracted bytes are checked against THEIR pin before a single byte is written
 * (the wheel itself is never kept). A library already on disk at its pinned size was verified when written, and is kept.
 * `onBytes` is told the wheel's bytes as they arrive, then what the library adds beyond them, so the bar counts the library's
 * own size like the other files'.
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
  const wheel = await download(
    http,
    {
      role: library.role,
      label: library.label,
      url: library.wheel.url,
      bytes: library.wheel.bytes,
      sha256: library.wheel.sha256,
    },
    onBytes,
    signal,
  );
  let bytes: Uint8Array | undefined;
  try {
    bytes = readZipEntry(wheel, library.wheel.entry);
  } catch (error) {
    if (!(error instanceof WheelError)) throw error;
  }
  if (bytes === undefined || !isPinned(bytes, library))
    throw new VoiceEngineError(
      'hash_mismatch',
      `${library.label} is not the file this version expects, so it was thrown away.`,
    );
  try {
    await files.write(library, bytes);
  } catch (error) {
    throw new VoiceEngineError('write_failed', `${library.label} could not be saved on this machine.`, {
      cause: error,
    });
  }
  onBytes(Math.max(0, library.bytes - library.wheel.bytes));
}
