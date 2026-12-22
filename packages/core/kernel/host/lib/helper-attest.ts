import type { HelperRefusal } from '../../contract/ports.ts';

/** A file's identity as the kernel reads it: device and inode, exact. */
export interface FileIdentity {
  readonly dev: bigint;
  readonly ino: bigint;
}

/** What the kernel read about ONE live process. `startedAt` is a number that only moves forward within a boot. */
export interface ProcessFacts {
  readonly pid: number;
  readonly parent: number;
  readonly startedAt: number;
  /** The file the process runs; `undefined` when it cannot be read. */
  readonly executable: FileIdentity | undefined;
  /** Whether its environment carries a loader variable (`LD_*`, `DYLD_*`). */
  readonly loader: boolean;
}

/** Everything one connection is judged on. Every field is read by the kernel; the peer claims none of it. */
export interface PeerEvidence {
  readonly me: { readonly uid: number };
  /** From the socket itself (`SO_PEERCRED` / `LOCAL_PEERPID`). */
  readonly peer: { readonly pid: number; readonly uid: number };
  /** The process the caller named with `parent()`, as recorded right after spawn; `undefined`: never named. */
  readonly parent: { readonly pid: number; readonly startedAt: number } | undefined;
  /** The named parent, read again now. */
  readonly parentNow: ProcessFacts | undefined;
  /** The peer, read after accept, and again after its request was read. */
  readonly peerFirst: ProcessFacts | undefined;
  readonly peerAgain: ProcessFacts | undefined;
  /** The bound helper program's identity, read now. */
  readonly helper: FileIdentity | undefined;
}

const same = (a: FileIdentity, b: FileIdentity): boolean => a.dev === b.dev && a.ino === b.ino;

/** `undefined`: this peer is the helper. Otherwise the first reason it is not. */
export function judgePeer(evidence: PeerEvidence): HelperRefusal | undefined {
  // 1. The kernel says whose process this is; the peer cannot claim a uid.
  if (evidence.peer.uid !== evidence.me.uid) return 'uid';
  // 2. The pid is the socket's own; every fact below is about that pid, and one that cannot be read refuses.
  if (evidence.parent === undefined) return 'early';
  const { parentNow, peerFirst, peerAgain } = evidence;
  if (parentNow === undefined || peerFirst === undefined || peerAgain === undefined) return 'unreadable';
  if (peerFirst.pid !== evidence.peer.pid || peerAgain.pid !== evidence.peer.pid) return 'reused';
  // 3. A direct child of the exact process named at spawn, and neither pid has been replaced since.
  if (parentNow.startedAt !== evidence.parent.startedAt || parentNow.pid !== evidence.parent.pid) return 'reused';
  if (peerFirst.parent !== evidence.parent.pid || peerAgain.parent !== evidence.parent.pid) return 'parent';
  if (peerAgain.startedAt !== peerFirst.startedAt || peerFirst.startedAt < parentNow.startedAt) return 'reused';
  // 4. The file the peer runs is the bound helper, read by the kernel after accept and again after the request.
  const { helper } = evidence;
  if (helper === undefined || peerFirst.executable === undefined || peerAgain.executable === undefined)
    return 'unreadable';
  if (!same(helper, peerFirst.executable) || !same(helper, peerAgain.executable)) return 'executable';
  // 5. A wrapper that sets LD_PRELOAD and then runs the right file would match everything above.
  if (peerFirst.loader || peerAgain.loader) return 'loader';
  return undefined;
}

/** The verbs docker's credential helper protocol has. Only `get` ever carries bytes. */
export type RequestVerb = 'get' | 'list' | 'store' | 'erase';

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
}

export type RequestVerdict =
  | { readonly kind: 'serve'; readonly server: string }
  | { readonly kind: 'empty' }
  | { readonly kind: 'refuse'; readonly reason: HelperRefusal };

export function judgeRequest(request: ParsedRequest | undefined, state: RequestState): RequestVerdict {
  // 7. Nothing is answered once the channel is closed or its delivery cap is spent. (The caller re-checks its own
  // approval inside `answer`, right before the write.)
  if (state.closed) return { kind: 'refuse', reason: 'closed' };
  // 6. Exactly one well-formed request; only `get` for the approved server can ever carry bytes.
  if (request === undefined) return { kind: 'refuse', reason: 'request' };
  if (request.verb !== 'get') return { kind: 'empty' };
  if (request.server !== state.server) return { kind: 'refuse', reason: 'server' };
  if (state.delivered >= state.max) return { kind: 'refuse', reason: 'deliveries' };
  return { kind: 'serve', server: request.server };
}
