import { createHash } from 'node:crypto';
import { VoiceEngineError } from '../../../contract/index.ts';
import { ENGINE_FILES, type EngineFile } from './catalog.ts';
import type { EngineFilesPort, HttpPort } from './ports.ts';

const MAX_REDIRECTS = 5;

/** What a person is told when they stop an Install themselves. */
export const CANCELLED_SENTENCE = 'You cancelled the install. Nothing half-downloaded was kept.';

/** The refusal an Install ends on when it was cancelled: its own code, so it is never read as a fault. */
export const cancelledError = (): VoiceEngineError => new VoiceEngineError('cancelled', CANCELLED_SENTENCE);

/** Ends the step it is called from when the Install was cancelled (a step boundary is where a cancel is seen). */
export function throwIfCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted === true) throw cancelledError();
}

/**
 * The chunks of a download, ended AT ONCE when `signal` aborts: a read that is waiting on a slow server does not hold a Cancel up
 * (the wait is raced against the abort, and the connection is let go without being waited for).
 */
async function* until(body: ReadableStream, signal: AbortSignal | undefined): AsyncGenerator<Uint8Array> {
  const source = (body as unknown as AsyncIterable<Uint8Array>)[Symbol.asyncIterator]();
  if (signal === undefined) {
    for (;;) {
      const next = await source.next();
      if (next.done === true) return;
      yield next.value;
    }
  }
  const aborted = new Promise<never>((_, reject) => {
    if (signal.aborted) reject(cancelledError());
    signal.addEventListener('abort', () => reject(cancelledError()), { once: true });
  });
  aborted.catch(() => undefined);
  try {
    for (;;) {
      const next = await Promise.race([source.next(), aborted]);
      if (next.done === true) return;
      yield next.value;
    }
  } finally {
    // Never awaited: a read still waiting on the server would hold the Cancel up for as long as the server stays quiet.
    void Promise.resolve(source.return?.()).catch(() => undefined);
  }
}

/** The roles of the files already whole on disk: what an Install that is cancelled must leave exactly as it found it. */
export async function wholeRoles(files: EngineFilesPort, list: readonly EngineFile[]): Promise<ReadonlySet<string>> {
  const whole = new Set<string>();
  for (const file of list) if ((await files.size(file)) === file.bytes) whole.add(file.role);
  return whole;
}

/** Deletes every file of `list` that was NOT whole before the Install began: its own leftovers, never a working engine's files. */
export async function removeAdded(
  files: EngineFilesPort,
  list: readonly EngineFile[],
  before: ReadonlySet<string>,
): Promise<void> {
  for (const file of list) if (!before.has(file.role)) await files.remove(file);
}

/** `work`, or the Cancel if it comes first (a request still waiting for the server's answer does not hold a Cancel up). */
async function orCancelled<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (signal === undefined) return await work;
  const aborted = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(cancelledError()), { once: true });
  });
  aborted.catch(() => undefined);
  return await Promise.race([work, aborted]);
}

/**
 * GET a file, following redirects by hand (the port never follows one), each hop through the same declared-hosts guard. That guard knows the
 * host and lets plain http through, so a step that is not https is refused here, before anything is asked of it.
 */
async function get(http: HttpPort, file: EngineFile, signal?: AbortSignal): Promise<Response> {
  let target = file.url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    throwIfCancelled(signal);
    const response = await orCancelled(http.request(target, signal === undefined ? undefined : { signal }), signal);
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location');
      if (location === null) break;
      const next = new URL(location, target);
      if (next.protocol !== 'https:') throw new SourceMovedError(file);
      target = next.href;
      continue;
    }
    return response;
  }
  throw new VoiceEngineError('download_failed', 'A speech file kept redirecting; the download was stopped.');
}

/** A pinned file is not where this build looks for it: asking again never helps, an update does. */
export class SourceMovedError extends VoiceEngineError {
  constructor(file: EngineFile, options?: ErrorOptions) {
    super('download_failed', `${file.label} could not be downloaded: the place it comes from has moved.`, options);
  }
}

/** The guard's refusal of a step to a host the manifest does not name (the host's own class, known here by its name). */
const refusedByGuard = (error: unknown): boolean => error instanceof Error && error.name === 'PermissionError';

/** The response for one pinned file, or the sentence that says why there is none. */
async function open(
  http: HttpPort,
  file: EngineFile,
  signal?: AbortSignal,
): Promise<Response & { readonly body: ReadableStream }> {
  let response: Response;
  try {
    response = await get(http, file, signal);
  } catch (error) {
    if (error instanceof VoiceEngineError) throw error;
    throwIfCancelled(signal);
    if (refusedByGuard(error)) throw new SourceMovedError(file, { cause: error });
    throw new VoiceEngineError('download_failed', `${file.label} could not be downloaded.`, { cause: error });
  }
  if (response.status === 404 || response.status === 410) throw new SourceMovedError(file);
  if (!response.ok || response.body === null)
    throw new VoiceEngineError(
      'download_failed',
      `${file.label} could not be downloaded (the server said ${response.status}).`,
    );
  return response as Response & { readonly body: ReadableStream };
}

/**
 * The chunks of ONE pinned file as they arrive, never held: a server that sends more than the pinned size is refused as soon as
 * it overruns, and `onBytes` is told each chunk's size. Their size and SHA-256 are checked where they are written (the bulk
 * lane), so a file that is not the pin is never kept.
 */
async function chunksOf(
  http: HttpPort,
  file: EngineFile,
  onBytes: (received: number) => void,
  signal?: AbortSignal,
): Promise<AsyncIterable<Uint8Array>> {
  // The connection is made BEFORE anything is saved: a server that is down or refuses is a failed download, said as one.
  const response = await open(http, file, signal);
  return (async function* () {
    let received = 0;
    try {
      for await (const chunk of until(response.body, signal)) {
        throwIfCancelled(signal);
        if (received + chunk.byteLength > file.bytes)
          throw new VoiceEngineError(
            'hash_mismatch',
            `${file.label} is not the file this version expects, so it was thrown away.`,
          );
        received += chunk.byteLength;
        onBytes(chunk.byteLength);
        yield chunk;
      }
      throwIfCancelled(signal);
    } catch (error) {
      if (error instanceof VoiceEngineError) throw error;
      throwIfCancelled(signal);
      throw new VoiceEngineError('download_failed', `${file.label} stopped downloading part way.`, { cause: error });
    }
  })();
}

/**
 * Downloads ONE pinned file into memory, hashing as it arrives (only for a file that is not a model: Google's wheel, which is
 * unzipped in memory). The buffer is allocated at the pinned size, so a
 * server that sends more is refused as soon as it overruns and the file never needs a second copy. Only bytes whose
 * size AND SHA-256 equal the pin are returned.
 */
export async function download(
  http: HttpPort,
  file: EngineFile,
  onBytes: (received: number) => void,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  const response = await open(http, file, signal);
  const bytes = new Uint8Array(file.bytes);
  const hash = createHash('sha256');
  let received = 0;
  try {
    for await (const chunk of until(response.body, signal)) {
      throwIfCancelled(signal);
      if (received + chunk.byteLength > file.bytes)
        throw new VoiceEngineError(
          'hash_mismatch',
          `${file.label} is not the file this version expects, so it was thrown away.`,
        );
      bytes.set(chunk, received);
      hash.update(chunk);
      received += chunk.byteLength;
      onBytes(chunk.byteLength);
    }
    throwIfCancelled(signal);
  } catch (error) {
    if (error instanceof VoiceEngineError) throw error;
    throwIfCancelled(signal);
    throw new VoiceEngineError('download_failed', `${file.label} stopped downloading part way.`, { cause: error });
  }
  if (received !== file.bytes || hash.digest('hex') !== file.sha256)
    throw new VoiceEngineError(
      'hash_mismatch',
      `${file.label} is not the file this version expects, so it was thrown away.`,
    );
  return bytes;
}

/** Room left on the disk after the files are saved, so Install never fills it. */
export const DISK_MARGIN_BYTES = 1_000_000_000;

/** "1.7 GB" / "340 MB": sizes a person reads. */
function sized(bytes: number): string {
  return bytes >= 1_000_000_000 ? `${(bytes / 1_000_000_000).toFixed(1)} GB` : `${Math.round(bytes / 1_000_000)} MB`;
}

/** The files of `catalog` that are not on disk at their pinned size. */
export async function missingOf(files: EngineFilesPort, catalog: readonly EngineFile[]): Promise<EngineFile[]> {
  const missing: EngineFile[] = [];
  for (const file of catalog) if ((await files.size(file)) !== file.bytes) missing.push(file);
  return missing;
}

/**
 * Refuses with `no_disk` (and a sentence that says how much is needed and how much is free) unless the models folder has
 * room for `missing` plus {@link DISK_MARGIN_BYTES}. A host that cannot say how much is free is not blocked on a guess.
 */
export async function ensureRoom(files: EngineFilesPort, missing: readonly EngineFile[]): Promise<void> {
  const downloadBytes = missing.reduce((sum, file) => sum + file.bytes, 0);
  if (downloadBytes === 0) return;
  const free = await files.freeBytes();
  if (free !== undefined && free < downloadBytes + DISK_MARGIN_BYTES)
    throw new VoiceEngineError(
      'no_disk',
      `There is not enough free disk space for speech. It needs ${sized(downloadBytes + DISK_MARGIN_BYTES)} free (${sized(downloadBytes)} to download plus ${sized(DISK_MARGIN_BYTES)} to spare) and this machine has ${sized(free)} free.`,
    );
}

/**
 * Installs every missing file, one at a time, each streamed to the voice host's bulk lane as it arrives (no file is ever held in
 * the daemon) and put on its name only when it is exactly the pin. A file already present at its pinned size is kept: it was
 * verified when written. Before anything is
 * downloaded the models folder must have room for the MISSING files plus {@link DISK_MARGIN_BYTES}, or the install
 * refuses with `no_disk` and a sentence that says how much is needed and how much is free. `onBytes` is called with
 * each chunk's size for the progress bar.
 */
export async function installFiles(
  http: HttpPort,
  files: EngineFilesPort,
  onBytes: (received: number) => void,
  catalog: readonly EngineFile[] = ENGINE_FILES,
  signal?: AbortSignal,
): Promise<void> {
  const missing = await missingOf(files, catalog);
  for (const file of catalog) if (!missing.includes(file)) onBytes(file.bytes);
  if (missing.length === 0) return;
  await ensureRoom(files, missing);
  for (const file of missing) {
    throwIfCancelled(signal);
    await files.mayFetch?.();
    await files.put(file, await chunksOf(http, file, onBytes, signal));
  }
}
