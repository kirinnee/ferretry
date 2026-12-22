import type { FencedPath } from '../contract/bound.ts';
import type {
  HelperChannel,
  HelperChannelPort,
  HelperChannelSpec,
  HelperRefusal,
  HelperRequest,
  Log,
  ScratchDirectory,
} from '../contract/ports.ts';
import { closeConnection, listenPeerSocket, readLine, writeAll, type PeerConnection } from './adapters/peer-socket.ts';
import type { ProcessFactsReader } from './adapters/process-facts.ts';
import { judgePeer, judgeRequest, parseRequest } from './lib/helper-attest.ts';

const MAX_DEADLINE_MS = 10 * 60_000;
const POLL_MS = 10;

export interface HelperChannelHost {
  /** The daemon's own uid: the only uid a peer may have. */
  readonly uid: number;
  readonly facts: ProcessFactsReader;
  /** How long a connection that arrives before `parent()` is waited for. Default: 2 s. */
  readonly parentWaitMs?: number;
}

/**
 * `kernel.helperChannel` on the real machine: one `0600` socket per channel, polled for connections, each judged by
 * `judgePeer` and `judgeRequest` from facts THIS side read. A connection is never given bytes by anything but those two
 * verdicts both being clean; a refusal is told by reason code and answers the peer nothing.
 */
export function helperChannelPort(host: HelperChannelHost): HelperChannelPort {
  return {
    open: async (folder: ScratchDirectory, spec: HelperChannelSpec): Promise<HelperChannel> => {
      if (!Number.isSafeInteger(spec.deadlineMs) || spec.deadlineMs < 1 || spec.deadlineMs > MAX_DEADLINE_MS)
        throw new RangeError(`a helper channel closes itself within 1 ms to ${MAX_DEADLINE_MS} ms`);
      if (!(await spec.helper.verify())) throw new Error('the helper program is not the one that was bound');
      const path = `${folder.path}/h.sock`;
      const listener = await listenPeerSocket(path);

      let closed = false;
      let delivered = 0;
      let answer: ((request: HelperRequest) => Promise<Uint8Array | undefined>) | undefined;
      let named: ((record: Promise<{ pid: number; startedAt: number } | undefined>) => void) | undefined;
      const parentNamed = new Promise<Promise<{ pid: number; startedAt: number } | undefined>>(resolve => {
        named = resolve;
      });

      const refuse = (reason: HelperRefusal): void => {
        try {
          spec.refused?.(reason);
        } catch {
          // The record is told once and never decides anything; a throwing recorder changes no answer.
        }
      };

      const parentRecord = async (): Promise<{ pid: number; startedAt: number } | undefined> => {
        const wait = new Promise<undefined>(resolve => setTimeout(resolve, host.parentWaitMs ?? 2000, undefined));
        const record = await Promise.race([parentNamed, wait]);
        return record === undefined ? undefined : await record;
      };

      const judge = async (peer: PeerConnection): Promise<Uint8Array | undefined | HelperRefusal> => {
        const parent = await parentRecord();
        const [parentNow, peerFirst, helper] = await Promise.all([
          parent === undefined ? undefined : host.facts.read(parent.pid),
          host.facts.read(peer.pid),
          host.facts.identityOf(spec.helper.program),
        ]);
        // The request is read BEFORE the second look at the peer, and nothing is given before both looks agree.
        const line = await readLine(peer.fd);
        const peerAgain = await host.facts.read(peer.pid);
        const refusal = judgePeer({
          me: { uid: host.uid },
          peer,
          parent,
          parentNow,
          peerFirst,
          peerAgain,
          helper: (await spec.helper.verify()) ? helper : undefined,
        });
        if (refusal !== undefined) return refusal;
        const verdict = judgeRequest(line === undefined ? undefined : parseRequest(line), {
          server: spec.server,
          delivered,
          max: spec.maxDeliveries,
          closed,
        });
        if (verdict.kind === 'refuse') return verdict.reason;
        if (verdict.kind === 'empty') return undefined;
        // Reserved before the answer is awaited, so two connections cannot both take the last delivery.
        delivered += 1;
        const bytes = await answer?.({ verb: 'get', server: verdict.server });
        // A revoke or a stop closed the channel while the answer was being made: nothing is written.
        return closed ? 'closed' : bytes;
      };

      const handle = async (peer: PeerConnection): Promise<void> => {
        try {
          const result = await judge(peer);
          if (typeof result === 'string') refuse(result);
          else if (result !== undefined) await writeAll(peer.fd, result);
        } catch {
          refuse('unreadable');
        } finally {
          closeConnection(peer.fd);
        }
      };

      const poll = setInterval(() => {
        // A failed accept is one connection lost; the channel keeps polling until its deadline.
        for (let peer = tryAccept(); peer !== undefined; peer = tryAccept()) void handle(peer);
      }, POLL_MS);
      const tryAccept = (): PeerConnection | undefined => {
        try {
          return listener.accept();
        } catch {
          refuse('unreadable');
          return undefined;
        }
      };

      const close = async (): Promise<void> => {
        if (closed) return;
        closed = true;
        clearInterval(poll);
        clearTimeout(deadline);
        await listener.close();
      };
      const deadline = setTimeout(() => void close(), spec.deadlineMs);

      return {
        path: path as FencedPath,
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
 * The port a declaring plugin holds: the same channel, with every refusal also written to the kernel log by plugin
 * and reason code — names only, nothing a peer sent.
 */
export function loggedHelperChannel(plugin: string, port: HelperChannelPort, log: Log): HelperChannelPort {
  return {
    open: async (folder, spec) =>
      await port.open(folder, {
        ...spec,
        refused: reason => {
          log.warn('a helper connection was refused', { plugin, reason });
          spec.refused?.(reason);
        },
      }),
  };
}
