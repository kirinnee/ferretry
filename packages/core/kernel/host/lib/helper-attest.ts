import type { HelperEnvironmentName, HelperRefusal } from '../../contract/ports.ts';

/** A file's identity as the kernel reads it: device and inode, exact. */
export interface FileIdentity {
  readonly dev: bigint;
  readonly ino: bigint;
}

/**
 * How much of a process was read, cheapest first: `stat` (its parent and start time), then the file it runs, then its arguments
 * and environment (which are its own memory, and the costly read). A peer is judged after each stage, so it is read no deeper than
 * the stage it was refused at.
 */
export type FactDepth = 'stat' | 'executable' | 'full';
const DEPTH: Record<FactDepth, number> = { stat: 0, executable: 1, full: 2 };
const reached = (look: ProcessFacts, depth: FactDepth): boolean => DEPTH[look.depth ?? 'full'] >= DEPTH[depth];

/** What the kernel read about ONE live peer or parent. `startedAt` is a number that only moves forward within a boot. */
export interface ProcessFacts {
  readonly pid: number;
  readonly parent: number;
  readonly startedAt: number;
  /** How deep it was read; a fact without one was read in full. */
  readonly depth?: FactDepth;
  /** The file it runs; `undefined` when it cannot be read. */
  readonly executable: FileIdentity | undefined;
  /** Its argument list, exactly as it was started (`argv[0]` first); empty when none could be read. */
  readonly arguments: readonly string[];
  /** Its environment as `NAME=value` entries, as it was started; empty when none could be read. */
  readonly environment: readonly string[];
}

/** What a peer must be, fixed when the channel was opened. */
interface PeerExpectation {
  /** The device and inode the helper program had when it was BOUND. */
  readonly helper: FileIdentity;
  readonly arguments: readonly string[];
  readonly environment: readonly HelperEnvironmentName[];
}

/** The run folder against its seal: `held` only when it was sealed and every recorded fact is still the same. */
type FolderState = 'held' | 'unsealed' | 'changed';

/** Everything one judgement is made on. Every field is read by the kernel; the peer claims none of it. */
export interface PeerEvidence {
  readonly me: { readonly uid: number };
  /** From the socket itself (`SO_PEERCRED`). */
  readonly peer: { readonly pid: number; readonly uid: number };
  /** The process the caller named with `parent()`, as recorded right after spawn; `undefined`: never named. */
  readonly parent: { readonly pid: number; readonly startedAt: number } | undefined;
  /** The named parent, read again now. */
  readonly parentNow: ProcessFacts | undefined;
  /** Every look at the peer so far, oldest first: after accept, then after the request, then after the answer. At least one. */
  readonly looks: readonly (ProcessFacts | undefined)[];
  readonly expect: PeerExpectation;
  /** The run folder against its seal; not yet read at the first stage, which never asks. */
  readonly folder?: FolderState;
}

const same = (a: FileIdentity, b: FileIdentity): boolean => a.dev === b.dev && a.ino === b.ino;

/** An environment is allowed when it is not empty, has no name twice, and every entry is a listed name (with its exact value when one is given). */
export function environmentAllowed(entries: readonly string[], allowed: readonly HelperEnvironmentName[]): boolean {
  if (entries.length === 0) return false;
  const seen = new Set<string>();
  for (const entry of entries) {
    const at = entry.indexOf('=');
    if (at <= 0) return false;
    const name = entry.slice(0, at);
    if (seen.has(name)) return false;
    seen.add(name);
    const rule = allowed.find(candidate => candidate.name === name);
    if (rule === undefined) return false;
    if (rule.value !== undefined && entry.slice(at + 1) !== rule.value) return false;
  }
  return true;
}

/**
 * `undefined`: this peer is the helper, as far as the facts of the stage `upTo` say. Otherwise the first reason it is not. A look
 * that was read less deep than the stage asked for is `unreadable`, never assumed.
 */
export function judgePeer(evidence: PeerEvidence, upTo: FactDepth = 'full'): HelperRefusal | undefined {
  // 1. The kernel says whose this is; the peer cannot claim a uid.
  if (evidence.peer.uid !== evidence.me.uid) return 'uid';
  // 2. The pid is the socket's own; every fact below is about that pid, and one that cannot be read refuses.
  if (evidence.parent === undefined) return 'early';
  const { parentNow, looks } = evidence;
  if (parentNow === undefined || looks.length === 0 || looks.some(look => look === undefined)) return 'unreadable';
  const seen = looks as readonly ProcessFacts[];
  if (seen.some(look => look.pid !== evidence.peer.pid)) return 'reused';
  // 3. A direct child of the exact process named at spawn, and neither pid has been replaced since.
  if (parentNow.startedAt !== evidence.parent.startedAt || parentNow.pid !== evidence.parent.pid) return 'reused';
  if (seen.some(look => look.parent !== evidence.parent?.pid)) return 'parent';
  const first = seen[0] as ProcessFacts;
  if (seen.some(look => look.startedAt !== first.startedAt) || first.startedAt < parentNow.startedAt) return 'reused';
  if (upTo === 'stat') return undefined;
  // 3b. Nothing docker could start was changed since it was sealed. Judged before the file and the arguments: a wrapper that
  // hands over to the genuine helper matches both, and only the folder says it was put there.
  if (evidence.folder !== 'held') return 'folder';
  // 4. The file the peer runs is the file the helper program had when it was bound, at every look.
  if (seen.some(look => !reached(look, 'executable') || look.executable === undefined)) return 'unreadable';
  if (seen.some(look => !same(evidence.expect.helper, look.executable as FileIdentity))) return 'executable';
  if (upTo === 'executable') return undefined;
  if (seen.some(look => !reached(look, 'full'))) return 'unreadable';
  // 5. Exactly the expected arguments. A program run with other arguments is another program, as far as this goes.
  const wanted = evidence.expect.arguments;
  if (seen.some(look => look.arguments.length !== wanted.length || look.arguments.some((a, i) => a !== wanted[i])))
    return 'arguments';
  // 6. An environment of allowed names only: a deny list never ends, so a name nobody listed is refused whatever it is.
  if (seen.some(look => !environmentAllowed(look.environment, evidence.expect.environment))) return 'environment';
  return undefined;
}

export type ParsedRequest =
  | { readonly verb: 'get'; readonly server: string }
  | { readonly verb: 'list' | 'store' | 'erase' };

/** One line, `get <server>` or a bare `list`, `store`, `erase`; anything else is not a request. */
export function parseRequest(line: string): ParsedRequest | undefined {
  if (line === 'list' || line === 'store' || line === 'erase') return { verb: line };
  const match = /^get (\S+)$/u.exec(line);
  return match?.[1] === undefined ? undefined : { verb: 'get', server: match[1] };
}

/** What the channel's own state is when a request arrives. */
export interface RequestState {
  readonly server: string;
  readonly delivered: number;
  readonly max: number;
  readonly closed: boolean;
  /** Whether the caller's `serve()` has been called. */
  readonly served: boolean;
}

export type RequestVerdict =
  | { readonly kind: 'serve'; readonly server: string }
  | { readonly kind: 'empty' }
  | { readonly kind: 'refuse'; readonly reason: HelperRefusal };

export function judgeRequest(request: ParsedRequest | undefined, state: RequestState): RequestVerdict {
  // Nothing is answered once the channel is closed or its delivery cap is spent. (The caller re-checks its own
  // approval inside `answer`, right before the write.)
  if (state.closed) return { kind: 'refuse', reason: 'closed' };
  // Exactly one well-formed request; only `get` for the approved server can ever carry bytes.
  if (request === undefined) return { kind: 'refuse', reason: 'request' };
  if (request.verb !== 'get') return { kind: 'empty' };
  if (request.server !== state.server) return { kind: 'refuse', reason: 'server' };
  if (state.delivered >= state.max) return { kind: 'refuse', reason: 'deliveries' };
  // An attested `get` that nobody can answer yet is recorded and takes no delivery.
  if (!state.served) return { kind: 'refuse', reason: 'unserved' };
  return { kind: 'serve', server: request.server };
}
