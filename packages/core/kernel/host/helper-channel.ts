import { stat } from 'node:fs/promises';
import type { FencedPath } from '../contract/bound.ts';
import type {
  HelperChannel,
  HelperChannelPort,
  HelperChannelSpec,
  HelperRefusal,
  HelperRequest,
  HelperSeal,
  Log,
  ScratchDirectory,
  ScratchEntry,
} from '../contract/ports.ts';
import { holdProgram, sealedMemory, type HeldDescriptor } from './adapters/held-descriptors.ts';
import { closeConnection, listenPeerSocket, readNow, writeNow, type PeerConnection } from './adapters/peer-socket.ts';
import type { ProcessFactsReader } from './adapters/process-facts.ts';
import { judgePeer, judgeRequest, parseRequest, type ProcessFacts } from './lib/helper-attest.ts';

const MAX_DEADLINE_MS = 10 * 60_000;
const POLL_MS = 10;
/** One connection, from accept to close: reading, the caller's answer and the write all live inside it. */
const CONNECTION_MS = 5000;
const MAX_CONNECTIONS = 8;
const MAX_REQUEST_BYTES = 4096;
/** Longer than any kernel's coarse clock step (10 ms at the slowest tick), so a later change is stamped with a later time. */
const TICK_MS = 20;
/** The longest a seal waits for a tick: a change time further ahead than this means the clock was set back, and the seal refuses. */
const MAX_TICK_WAIT_MS = 250;

const SEAL_SENTENCE = 'the run folder is not what was sealed';

export interface HelperChannelHost {
  /** The daemon's own uid: the only uid a peer may have. */
  readonly uid: number;
  readonly facts: ProcessFactsReader;
  /** The system this runs on. Default: this one. Only Linux opens a channel. */
  readonly platform?: NodeJS.Platform;
  /** How long a connection that arrives before `parent()` is waited for. Default: 2 s. */
  readonly parentWaitMs?: number;
  /** The total time one connection may take. Default: 5 s. */
  readonly connectionMs?: number;
  /** The clock the seal waits a tick of, in ms since the epoch. Default: this machine's. */
  readonly now?: () => number;
}

/** What the platform refusal says: the sentence a person reads, with a code a caller can test. */
export class LinuxOnly extends Error {
  readonly code = 'linux_only';
  constructor() {
    super(
      'Docker sign-in through the helper channel works on Linux only for now. On this Mac, sign in with docker\u2019s own `docker login` instead.',
    );
  }
}

const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

const sameEntry = (a: ScratchEntry, b: ScratchEntry): boolean =>
  a.kind === b.kind && a.dev === b.dev && a.ino === b.ino && a.ctimeNs === b.ctimeNs && a.target === b.target;

/** Every ancestor folder of a relative name (`a/b/c` → `a`, `a/b`). */
const ancestors = (rel: string): readonly string[] => {
  const parts = rel.split('/');
  return parts.slice(0, -1).map((_, i) => parts.slice(0, i + 1).join('/'));
};

/** One accepted connection: open until `end`, and every system call on its descriptor is made only while it is. */
interface Connection {
  readonly peer: PeerConnection;
  ended: boolean;
  expired: boolean;
  readonly expiry: Promise<'expired'>;
  timer: ReturnType<typeof setTimeout> | undefined;
  expire(): void;
}

/**
 * `kernel.helperChannel` on the real machine (Linux): one `0600` socket per channel, polled for connections, each judged
 * by `judgePeer` and `judgeRequest` from facts THIS side read. A connection is never given bytes by anything but those
 * verdicts being clean at THREE looks: before a byte is read, after the request, and after the caller's answer, right
 * before the write. See the contract for why the sealed run folder, and not a challenge, ties the connection to the helper.
 */
export function helperChannelPort(host: HelperChannelHost): HelperChannelPort {
  return {
    open: async (folder: ScratchDirectory, spec: HelperChannelSpec): Promise<HelperChannel> => {
      if ((host.platform ?? process.platform) !== 'linux') throw new LinuxOnly();
      if (!Number.isSafeInteger(spec.deadlineMs) || spec.deadlineMs < 1 || spec.deadlineMs > MAX_DEADLINE_MS)
        throw new RangeError(`a helper channel closes itself within 1 ms to ${MAX_DEADLINE_MS} ms`);
      const identity = spec.helper.identity;
      if (identity === undefined) throw new Error('the helper program carries no identity from when it was bound');
      if (!(await spec.helper.verify())) throw new Error('the helper program is not the one that was bound');
      const anchored = folder.anchored();
      const path = folder.anchored('h.sock');
      // The bound program, opened ONCE and compared with the identity it had when it was bound; docker is given this
      // descriptor's path as the helper entry's text, so the kernel starts that very file. Held until the caller's close().
      const held = holdProgram(spec.helper.program, identity);
      const program = `/proc/${process.pid}/fd/${held.fd}`;
      // One sealed memory file per file the caller declared, made by `seal()` and held until the caller's close().
      const memories: HeldDescriptor[] = [];
      const listener = await listenPeerSocket(path).catch((error: unknown) => {
        held.close();
        throw error;
      });

      let closed = false;
      let delivered = 0;
      let answer: ((request: HelperRequest) => Promise<Uint8Array | undefined>) | undefined;
      let named: ((record: Promise<{ pid: number; startedAt: number } | undefined>) => void) | undefined;
      let sealed: { readonly rels: readonly string[]; readonly entries: readonly ScratchEntry[] } | undefined;
      const parentNamed = new Promise<Promise<{ pid: number; startedAt: number } | undefined>>(resolve => {
        named = resolve;
      });
      const connections = new Set<Connection>();
      const counts = new Map<HelperRefusal, number>();

      // The first refusal of a code and then each power of two are told, with the running count: a flood is a few calls.
      const refuse = (reason: HelperRefusal): void => {
        const count = (counts.get(reason) ?? 0) + 1;
        counts.set(reason, count);
        if ((count & (count - 1)) !== 0) return;
        try {
          spec.refused(reason, count);
        } catch {
          // The record is told and never decides anything; a throwing recorder changes no answer.
        }
      };

      const parentRecord = async (): Promise<{ pid: number; startedAt: number } | undefined> => {
        const wait = new Promise<undefined>(resolve => setTimeout(resolve, host.parentWaitMs ?? 2000, undefined));
        const record = await Promise.race([parentNamed, wait]);
        return record === undefined ? undefined : await record;
      };

      /** Whether every recorded fact of the run folder is still the one that was sealed. */
      const folderState = async (): Promise<'held' | 'unsealed' | 'changed'> => {
        if (sealed === undefined) return 'unsealed';
        try {
          const now = await Promise.all(sealed.rels.map(rel => folder.identify(rel)));
          return now.every((entry, i) => sameEntry(entry, sealed?.entries[i] as ScratchEntry)) ? 'held' : 'changed';
        } catch {
          return 'changed';
        }
      };

      /** One judgement of a peer: fresh facts of the parent, the folder against its seal, and the bound program still bound. */
      const verdict = async (
        peer: PeerConnection,
        looks: readonly (ProcessFacts | undefined)[],
      ): Promise<HelperRefusal | undefined> => {
        const parent = await parentRecord();
        const [parentNow, folderNow, bound] = await Promise.all([
          parent === undefined ? undefined : host.facts.read(parent.pid),
          folderState(),
          spec.helper.verify().catch(() => false),
        ]);
        const refusal = judgePeer({
          me: { uid: host.uid },
          peer,
          parent,
          parentNow,
          looks,
          expect: {
            helper: { dev: identity.device, ino: identity.inode },
            arguments: spec.arguments,
            environment: spec.environment,
          },
          folder: folderNow,
        });
        if (refusal !== undefined) return refusal;
        return bound ? undefined : 'executable';
      };

      const end = (connection: Connection): void => {
        if (connection.ended) return;
        connection.ended = true;
        clearTimeout(connection.timer);
        connections.delete(connection);
        closeConnection(connection.peer.fd);
        connection.expire();
      };

      /** The first line a peer sends, read without ever waiting in the kernel; `undefined` when it is silent, too long or ends first. */
      const readLine = async (connection: Connection): Promise<string | undefined> => {
        const buffer = Buffer.alloc(MAX_REQUEST_BYTES);
        let length = 0;
        while (!connection.ended) {
          const count = readNow(connection.peer.fd, buffer, length);
          if (count === 'again') {
            await sleep(5);
            continue;
          }
          if (count === 0) return undefined;
          const start = length;
          length += count;
          const newline = buffer.subarray(start, length).indexOf(0x0a);
          if (newline >= 0) return buffer.toString('utf8', 0, start + newline);
          if (length >= buffer.length) return undefined;
        }
        return undefined;
      };

      /** Writes every byte while the connection lives; `false` when it ended first. */
      const writeAll = async (connection: Connection, bytes: Uint8Array): Promise<boolean> => {
        let sent = 0;
        while (sent < bytes.length) {
          if (connection.ended) return false;
          const count = writeNow(connection.peer.fd, bytes, sent);
          if (count === 'again') await sleep(5);
          else sent += count;
        }
        return true;
      };

      const run = async (connection: Connection): Promise<void> => {
        const { peer } = connection;
        // 1. Judged BEFORE a byte is read: a wrong peer is closed at once and costs one look, not a wait.
        const first = await host.facts.read(peer.pid);
        const early = await verdict(peer, [first]);
        if (early !== undefined) return refuse(early);
        const line = await readLine(connection);
        if (connection.expired) return refuse('timeout');
        // 2. Looked at again after its request.
        const second = await host.facts.read(peer.pid);
        const middle = await verdict(peer, [first, second]);
        if (middle !== undefined) return refuse(middle);
        const request = judgeRequest(line === undefined ? undefined : parseRequest(line), {
          server: spec.server,
          delivered,
          max: spec.maxDeliveries,
          closed,
          served: answer !== undefined,
        });
        if (request.kind === 'refuse') return refuse(request.reason);
        if (request.kind === 'empty') return;
        // Reserved before the answer is awaited, so two connections cannot both take the last delivery.
        delivered += 1;
        const asked = answer?.({ verb: 'get', server: request.server });
        const given = await Promise.race([asked, connection.expiry]);
        if (given === 'expired') {
          // The answer settles later, and what it holds is wiped, never written.
          void asked?.then(late => late?.fill(0)).catch(() => undefined);
          return refuse('timeout');
        }
        if (given === undefined) return;
        try {
          // 3. Looked at a third time, right before the write: the peer, its parent, the folder seal and the channel.
          const third = await host.facts.read(peer.pid);
          const last = closed ? 'closed' : await verdict(peer, [first, second, third]);
          if (last !== undefined) return refuse(last);
          if (!(await writeAll(connection, given))) refuse('timeout');
        } finally {
          given.fill(0);
        }
      };

      const handle = async (peer: PeerConnection): Promise<void> => {
        let expire: () => void = () => undefined;
        const expiry = new Promise<'expired'>(resolve => {
          expire = () => resolve('expired');
        });
        const connection: Connection = {
          peer,
          ended: false,
          expired: false,
          expiry,
          timer: undefined,
          expire: () => {
            connection.expired = true;
            expire();
          },
        };
        connection.timer = setTimeout(() => connection.expire(), host.connectionMs ?? CONNECTION_MS);
        connections.add(connection);
        try {
          await run(connection);
        } catch {
          refuse(connection.expired ? 'timeout' : 'unreadable');
        } finally {
          end(connection);
        }
      };

      const tryAccept = (): PeerConnection | undefined => {
        try {
          return listener.accept();
        } catch {
          refuse('unreadable');
          return undefined;
        }
      };
      const poll = setInterval(() => {
        // A failed accept is one connection lost; the channel keeps polling until its deadline.
        for (let peer = tryAccept(); peer !== undefined; peer = tryAccept()) {
          if (connections.size >= MAX_CONNECTIONS) {
            closeConnection(peer.fd);
            refuse('busy');
          } else void handle(peer);
        }
      }, POLL_MS);

      /** Stops listening and delivering: every open connection ends and the socket goes. Nothing the caller handed to docker moves. */
      const halt = async (): Promise<void> => {
        if (closed) return;
        closed = true;
        clearInterval(poll);
        clearTimeout(deadline);
        for (const connection of [...connections]) end(connection);
        await listener.close();
      };
      /**
       * The CALLER's end, after docker has ended: the descriptors of the program and of every sealed file go only now. At the
       * deadline they stay open, because docker may still be running and a number that was closed could be handed to
       * another file, which docker would then start or read through the old path.
       */
      const close = async (): Promise<void> => {
        await halt();
        held.close();
        for (const memory of memories) memory.close();
      };
      const deadline = setTimeout(() => void halt(), spec.deadlineMs);

      const seal = async (what: HelperSeal): Promise<void> => {
        if (closed) throw new Error('the helper channel is closed');
        if (sealed !== undefined) throw new Error('the run folder is sealed once');
        const wanted = [...what.directories, what.helper, ...what.files.map(file => file.rel)];
        const unsealed = what.unsealed ?? [];
        for (const name of unsealed)
          if (name === '' || name === 'h.sock' || name.includes('/') || wanted.some(rel => rel.split('/')[0] === name))
            throw new TypeError(`${name} cannot be an unsealed name of the run folder`);
        for (const rel of wanted)
          for (const above of ancestors(rel))
            if (!what.directories.includes(above)) throw new TypeError(`${rel} sits in ${above}, which is not sealed`);
        // The folder must be reachable through the daemon's own descriptor, the way docker will be given it.
        const reach = await stat(anchored, { bigint: true });
        // Each file is made HERE, as a memory file sealed against write, grow, shrink and sealing (the seals read back), and
        // docker's name for it is a link through the daemon's descriptor. A name that is already taken refuses: whoever put
        // something there may still hold it open for writing.
        const texts = new Map<string, string>();
        for (const file of what.files) {
          const memory = sealedMemory(file.bytes);
          memories.push(memory);
          const text = `/proc/${process.pid}/fd/${memory.fd}`;
          await folder.symlink(file.rel, text).catch(() => {
            throw new Error(SEAL_SENTENCE);
          });
          texts.set(file.rel, text);
        }
        const rels = ['', ...wanted];
        // 1. RECORD device, inode and change time of everything docker could start.
        const entries = await Promise.all(rels.map(rel => folder.identify(rel)));
        if (reach.dev !== entries[0]?.dev || reach.ino !== entries[0]?.ino) throw new Error(SEAL_SENTENCE);
        // 2. Wait until the clock tick of the newest recorded time has passed, so any later change is stamped later.
        const newest = entries.reduce((latest, entry) => (entry.ctimeNs > latest ? entry.ctimeNs : latest), 0n);
        const readyAt = Number(newest / 1_000_000n) + TICK_MS;
        const wait = readyAt - (host.now ?? Date.now)();
        if (wait > MAX_TICK_WAIT_MS)
          throw new Error('the run folder carries change times ahead of this clock, so its tick cannot be waited out');
        await sleep(Math.max(0, wait));
        // 3. THEN verify what is there, so a change made before the record is seen as well.
        const at = (rel: string): ScratchEntry => entries[rels.indexOf(rel)] as ScratchEntry;
        for (const rel of what.directories) if (at(rel).kind !== 'directory') throw new Error(SEAL_SENTENCE);
        // The entry's text is EXACTLY the daemon's descriptor of the program, and that route reaches the bound file.
        const entry = at(what.helper);
        if (entry.kind !== 'link' || entry.target !== program) throw new Error(SEAL_SENTENCE);
        const route = await stat(folder.anchored(what.helper), { bigint: true });
        if (route.dev !== identity.device || route.ino !== identity.inode || !(await spec.helper.verify()))
          throw new Error(SEAL_SENTENCE);
        for (const file of what.files) {
          const link = at(file.rel);
          if (link.kind !== 'link' || link.target !== texts.get(file.rel)) throw new Error(SEAL_SENTENCE);
          const served = await stat(folder.anchored(file.rel), { bigint: true });
          if (served.size !== BigInt(file.bytes.length)) throw new Error(SEAL_SENTENCE);
        }
        // 3b. Nothing is there that nobody declared: list the run folder and every sealed folder, and refuse any other name.
        const declared = new Map<string, Set<string>>();
        const declare = (directory: string, name: string): void => {
          const names = declared.get(directory) ?? new Set<string>();
          names.add(name);
          declared.set(directory, names);
        };
        for (const rel of wanted) declare(ancestors(rel).at(-1) ?? '', rel.slice(rel.lastIndexOf('/') + 1));
        declare('', 'h.sock');
        for (const name of unsealed) declare('', name);
        try {
          for (const directory of ['', ...what.directories]) {
            const found = await folder.list(directory);
            if (found.some(name => declared.get(directory)?.has(name) !== true)) throw new Error(SEAL_SENTENCE);
          }
          for (const name of unsealed)
            if ((await folder.identify(name)).kind !== 'directory' || (await folder.list(name)).length !== 0)
              throw new Error(SEAL_SENTENCE);
        } catch {
          throw new Error(SEAL_SENTENCE);
        }
        // 4. And once more: nothing moved while it was looked at.
        const again = await Promise.all(rels.map(rel => folder.identify(rel)));
        if (!again.every((now, i) => sameEntry(now, entries[i] as ScratchEntry))) throw new Error(SEAL_SENTENCE);
        sealed = { rels, entries };
      };

      return {
        path: path as FencedPath,
        program: program as FencedPath,
        seal,
        parent: child => {
          if (named === undefined) throw new Error('the helper channel already has its parent');
          const settle = named;
          named = undefined;
          settle(host.facts.read(child.pid).then(facts => ({ pid: child.pid, startedAt: facts?.startedAt ?? -1 })));
        },
        serve: callback => {
          answer = callback;
        },
        close,
      };
    },
  };
}

/** What a plugin without `permissions.helperChannel` holds: every open refuses, naming the plugin. */
export function undeclaredHelperChannel(plugin: string): HelperChannelPort {
  return {
    open: async () => {
      throw new Error(`${plugin} did not declare permissions.helperChannel, so it opens no helper channel.`);
    },
  };
}

/** A host with no channel (a suite): the port exists and every open refuses. */
export const NO_HELPER_CHANNEL: HelperChannelPort = undeclaredHelperChannel('this host');

/**
 * The port a declaring plugin holds: the same channel, with every refusal also written to the kernel log by plugin,
 * reason code and count — names only, nothing a peer sent.
 */
export function loggedHelperChannel(plugin: string, port: HelperChannelPort, log: Log): HelperChannelPort {
  return {
    open: async (folder, spec) =>
      await port.open(folder, {
        ...spec,
        refused: (reason, count) => {
          log.warn('a helper connection was refused', { plugin, reason, count });
          spec.refused(reason, count);
        },
      }),
  };
}
