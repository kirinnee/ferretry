/**
 * The limits every root read lives under (CORE-1): a byte cap that makes a cut an error unless the caller opted in, and a
 * deadline that makes a slow read an error instead of a stall. `roots.ts` composes its readers from these.
 */
import { createHash } from 'node:crypto';
import type { FolderRefusal } from '../contract/bound.ts';
import { MAX_ROOT_WINDOW_BYTES } from '../contract/ports.ts';
import type { RootReadLimits, RootReadWindow } from '../contract/ports.ts';
import type { OpenedFile } from './adapters/node-fs.ts';

/**
 * Why a root refused, host-side: the contract's {@link FolderRefusal}, plus today's guard rules a handle's caller
 * meets only as this error — `hard_link` (a file with another name that could be anywhere), `changed` (what was
 * opened is not what was checked), `not_a_file`, `no_descriptor_reach` (a folder remove, any remove of an owner
 * root, or any `rename`, on a host that cannot reach an entry through its checked folder, S44), and `not_empty` (a
 * `remove` with `onlyIfEmpty` of a folder that holds an entry), and the two read limits, `too_large` and `timed_out`.
 */
export type RootRefusal =
  | FolderRefusal
  | 'read_only'
  | 'not_declared'
  | 'hard_link'
  | 'changed'
  | 'cross_device'
  | 'not_a_file'
  | 'no_descriptor_reach'
  | 'not_empty'
  | 'too_large'
  | 'timed_out'
  /** A renewed sign-in file stands where the link belongs, and an agent of this home may run, or none could be proved not to. */
  | 'agent_may_run'
  /** What stands where the link belongs is not a plain file this kernel may move aside. */
  | 'sign_in_not_plain';

export class RootError extends Error {
  constructor(
    readonly refusal: RootRefusal,
    /** What to do about it; never a path (a root's error carries none). */
    readonly detail?: string,
  ) {
    super(detail === undefined ? `root refused: ${refusal}` : `root refused: ${refusal}: ${detail}`);
    this.name = 'RootError';
  }
}

/** What a read that names no byte cap or deadline is given. */
const DEFAULT_READ_BYTES = 1024 * 1024;
const DEFAULT_READ_DEADLINE_MS = 60_000;

/** Whether `offset`/`length` name a window the kernel serves. */
export const windowOk = (offset: number, length: number): boolean =>
  Number.isSafeInteger(offset) &&
  offset >= 0 &&
  Number.isSafeInteger(length) &&
  length >= 0 &&
  length <= MAX_ROOT_WINDOW_BYTES;

/** How much of a file {@link sha256Of} holds at once. */
const HASH_WINDOW_BYTES = 1024 * 1024;

/** The SHA-256 (hex) of everything the held file reads now, one window at a time in one buffer: never the whole file in memory. */
export async function sha256Of(file: OpenedFile): Promise<string> {
  const hash = createHash('sha256');
  const buffer = new Uint8Array(HASH_WINDOW_BYTES);
  for (let offset = 0; ; ) {
    const window =
      file.readInto === undefined
        ? (await file.readWindow(offset, HASH_WINDOW_BYTES)).bytes
        : buffer.subarray(0, await file.readInto(buffer, offset));
    if (window.byteLength === 0) return hash.digest('hex');
    hash.update(window);
    offset += window.byteLength;
  }
}

/**
 * One whole-file read under a byte cap: asks for one byte more than the cap, so a file past it is KNOWN to be cut. A cut is
 * refused `too_large` unless the caller allowed it, so a cut answer is never parsed as whole.
 */
export async function readCapped(
  file: OpenedFile,
  limit: number | undefined,
  limits: RootReadLimits | undefined,
): Promise<{ readonly bytes: Uint8Array; readonly truncated: boolean }> {
  const cap = limit ?? DEFAULT_READ_BYTES;
  const bytes = await file.read(cap + 1);
  if (bytes.byteLength <= cap) return { bytes, truncated: false };
  if (limits?.allowTruncated !== true)
    throw new RootError(
      'too_large',
      `the file is longer than this read's limit of ${String(cap)} bytes${limit === undefined ? ' (the default)' : ''}. ` +
        'Raise the limit (the limitBytes argument), or pass { allowTruncated: true } to accept the first bytes only.',
    );
  return { bytes: bytes.subarray(0, cap), truncated: true };
}

/**
 * Runs one read within its deadline (60 s unless named); a read still going at it is refused `timed_out` and finishes on its own.
 * A deadline of 0 is already past, so it is refused BEFORE the read starts: the answer never depends on a race between a
 * zero-length timer and a fast read.
 */
export async function withinDeadline<T>(limits: RootReadLimits | undefined, run: () => Promise<T>): Promise<T> {
  const ms = limits?.timeout ?? DEFAULT_READ_DEADLINE_MS;
  const refusal = (): RootError =>
    new RootError(
      'timed_out',
      `the read did not finish within ${String(ms)} ms. Raise it with { timeout } in the read's limits.`,
    );
  if (ms <= 0) throw refusal();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(refusal()), ms);
  });
  try {
    return await Promise.race([run(), late]);
  } finally {
    clearTimeout(timer);
  }
}

/** A root's (or one file's) way of running a read against the checked, opened file. */
export type RunRead = <R>(use: (file: OpenedFile) => Promise<R>) => Promise<R>;

const decoder = new TextDecoder();

export const readTextOf = async (run: RunRead, limit: number | undefined, limits?: RootReadLimits): Promise<string> =>
  await withinDeadline(limits, async () =>
    decoder.decode((await run(async file => await readCapped(file, limit, limits))).bytes),
  );

export async function readBytesOf(
  run: RunRead,
  limit: number | RootReadWindow | undefined,
  limits?: RootReadLimits,
): Promise<Uint8Array> {
  if (typeof limit === 'object') {
    if (!windowOk(limit.offset, limit.length)) throw new RootError('outside');
    return (
      await withinDeadline(
        limits,
        async () => await run(async file => await file.readWindow(limit.offset, limit.length)),
      )
    ).bytes;
  }
  return (await withinDeadline(limits, async () => await run(async file => await readCapped(file, limit, limits))))
    .bytes;
}

export async function readTailOf(run: RunRead, maxBytes: number, limits?: RootReadLimits) {
  if (!windowOk(0, maxBytes)) throw new RootError('outside');
  return await withinDeadline(limits, async () => await run(async file => await file.readWindow(-maxBytes, maxBytes)));
}
