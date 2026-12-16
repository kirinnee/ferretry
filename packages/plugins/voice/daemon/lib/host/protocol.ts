/**
 * WHAT THE DAEMON AND THE VOICE HOST SAY TO EACH OTHER, beyond what each engine's own worker already says (`engine/protocol.ts`,
 * `reply/protocol.ts`, `google/turns.ts`). One host process holds every engine, so a request is addressed:
 *
 * - `host.open` starts one engine's worker program in the host, under a channel number the daemon picked; `host.close` ends it
 *   (the host and its other workers go on). Every other engine request carries `ch` and is handed to that worker as it is.
 * - `bulk.*` is the BULK LANE: a thread of its own in the host that hashes and writes model files, so a 700 MB file never
 *   costs a real-time call a moment. It never counts as a real-time miss.
 *
 * A reply is matched by `id` alone (the daemon numbers every request once per host), so a channel adds nothing to it.
 */

/** The engine programs a channel can hold, each a declared worker of the plugin. */
export const HOST_PROGRAMS = ['speech', 'reply', 'google', 'opus', 'speaker'] as const;
export type HostProgram = (typeof HOST_PROGRAMS)[number];

/** The most one file the bulk lane will hash or write: well over the largest model (652 MB), a bound against a confused caller. */
export const MAX_BULK_FILE_BYTES = 2 * 1024 * 1024 * 1024;

/** How much of a file is read, hashed or written at a time. */
export const BULK_CHUNK_BYTES = 64 * 1024;

/** Chunks of a download that may be on the way to the bulk lane unanswered. */
export const PUT_WINDOW_CHUNKS = 32;

/** Where a file is: the models folder the daemon names, and the file's name under it (never a path that leaves it). */
export interface BulkFile {
  readonly dir: string;
  readonly name: string;
  readonly bytes: number;
  readonly sha256: string;
}

/**
 * WHICH FILE a handle was: its device and inode as the state port spells them in a file's etag (inode through `Number`, device in
 * decimal). The bulk lane says it of the very handle it hashed or wrote, so the daemon can tell whether the name still holds it.
 */
export interface BulkIdentity {
  readonly device: string;
  readonly inode: string;
}

type HostRequest =
  | { readonly id: number; readonly kind: 'host.open'; readonly ch: number; readonly program: HostProgram }
  | { readonly id: number; readonly kind: 'host.close'; readonly ch: number }
  | ({ readonly id: number; readonly kind: 'bulk.hash' } & BulkFile)
  | ({ readonly id: number; readonly kind: 'bulk.put.begin' } & BulkFile)
  | { readonly id: number; readonly kind: 'bulk.put.chunk'; readonly put: number; readonly data: Uint8Array }
  | { readonly id: number; readonly kind: 'bulk.put.end'; readonly put: number }
  | { readonly id: number; readonly kind: 'bulk.put.abort'; readonly put: number };

export type BulkRequest = Extract<HostRequest, { readonly kind: `bulk.${string}` }>;

/** A request before the connection numbers it. */
export type HostCall = HostRequest extends infer R ? (R extends unknown ? Omit<R, 'id'> : never) : never;

export type HostAnswer =
  | { readonly kind: 'host.open' }
  | { readonly kind: 'host.close' }
  /** `matches`: the file is exactly the pin (size and SHA-256); `identity` (only then): which file was hashed. A link is never followed. */
  | { readonly kind: 'bulk.hash'; readonly matches: boolean; readonly identity?: BulkIdentity }
  /** `put`: the number the chunks and the end name (the request's own id). */
  | { readonly kind: 'bulk.put.begin'; readonly put: number }
  | { readonly kind: 'bulk.put.chunk' }
  /** `identity`: which file was written and renamed onto its name. */
  | { readonly kind: 'bulk.put.end'; readonly identity: BulkIdentity }
  | { readonly kind: 'bulk.put.abort' };

export type HostReply =
  | ({ readonly id: number; readonly ok: true } & HostAnswer)
  | { readonly id: number; readonly ok: false; readonly sentence: string };

/** What the bulk lane says when a download is not its pin (the daemon maps it to `hash_mismatch`, any other failure to `write_failed`). */
export const NOT_THE_PIN_SENTENCE =
  'A downloaded speech file was not the file this version expects, so nothing was kept.';

/** A name under the models folder: no empty part, no `.` or `..`, no separator that leaves it. */
export const isSafeName = (name: string): boolean =>
  name.length > 0 &&
  name.length <= 256 &&
  !name.includes('\0') &&
  !name.startsWith('/') &&
  !name.includes('\\') &&
  name.split('/').every(part => part !== '' && part !== '.' && part !== '..');
