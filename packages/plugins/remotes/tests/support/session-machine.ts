import { type ApiRequest, type CarrierKey, errorResponse } from '@ferretry/kernel/contract';
import { session } from '@ferretry/kernel/host';
import { fixedClock } from '@ferretry/kernel/testing';
import { type ByteLink, LaneMux, REMOTES_PROTOCOL } from '../../contract/index.ts';
import { acceptLink } from '../../daemon/lib/accept.ts';
import { RemoteChannels } from '../../daemon/lib/channels.ts';
import { WorkerRegistry } from '../../daemon/lib/registry.ts';
import { quietLog } from './far-end.ts';
import { daemonIdentity, enrol, FakeDeviceMode, sessionCrypto, WorkerClient } from './session-client.ts';

/**
 * A REAL KERNEL SESSION in front of the plugin's real link, registry and channel hub (the harness the channel tests share): the
 * far end is a worker's bytes as a pipe, which the test pumps; only the device records are scripted.
 */
const LINK = '/v1/remotes/link';
const helloOf = (capabilities: readonly string[]) =>
  JSON.stringify({ t: 'hello', protocol: REMOTES_PROTOCOL, name: 'mac-mini', proxyGuard: 2, capabilities });

/** The worker's bytes as a pipe: what it writes goes up in `data` records, what the daemon sent is read after each pump. */
function workerPipe(client: WorkerClient): { pipe: ByteLink; pump: () => Promise<void> } {
  const data = new Set<(chunk: Uint8Array) => void>();
  const closed = new Set<() => void>();
  let ended = false;
  let heard = 0;
  let sending = Promise.resolve();
  const pipe: ByteLink = {
    write: bytes => {
      sending = sending.then(async () => await client.data(bytes));
      return bytes.length;
    },
    onData: listener => {
      data.add(listener);
      return () => data.delete(listener);
    },
    onWritable: () => () => undefined,
    onClose: listener => {
      closed.add(listener);
      return () => closed.delete(listener);
    },
    close: () => undefined,
  };
  return {
    pipe,
    pump: async () => {
      await sending;
      await client.pump();
      // The session ending (a revoke, a close) is the pipe ending, as it is for the worker program.
      if (client.end !== undefined && !ended) {
        ended = true;
        for (const listener of [...closed]) listener();
      }
      const chunks = client.byteChunks();
      for (; heard < chunks.length; heard += 1) for (const listener of data) listener(chunks[heard] as Uint8Array);
    },
  };
}

export async function machine(capabilities: readonly string[] = ['browser']) {
  const identity = await daemonIdentity();
  const mode = new FakeDeviceMode();
  const clock = fixedClock('2026-12-19T09:00:00.000Z');
  const registry = new WorkerRegistry();
  const hub = new RemoteChannels(registry, clock, quietLog);
  const accept = acceptLink({ registry, clock, log: quietLog });
  const layer = session.createSessionLayer({
    crypto: sessionCrypto,
    identity,
    modes: key => (key === 'device' ? mode : undefined),
    dispatch: async () => errorResponse(404, 'no routes here', 'not_found'),
    sockets: {
      upgrade: async (request: ApiRequest) =>
        request.path === LINK
          ? { outcome: 'accepted', attach: await accept({ request, params: new Map() }) }
          : { outcome: 'unclaimed' },
      reauthorize: () => true,
    },
    clock,
  });
  const dial = async () => {
    const worker = await enrol(mode, 'rig');
    const client = new WorkerClient(layer.open('relay' as CarrierKey));
    await client.open(identity.daemonId, worker, LINK);
    await client.data(helloOf(capabilities));
    const far = workerPipe(client);
    // The worker's end of the link is the same lane mux the daemon runs; a process's frames ride the `processes` lane.
    const lanes = new LaneMux(far.pipe, sentence => {
      throw new Error(sentence);
    });
    return { worker, client, pipe: lanes.lane('processes'), pump: far.pump };
  };
  return { mode, registry, hub, layer, dial };
}
