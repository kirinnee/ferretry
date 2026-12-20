import { describe, expect, test } from 'bun:test';
import { type ApiRequest, type CarrierKey, errorResponse } from '@ferretry/kernel/contract';
import { session } from '@ferretry/kernel/host';
import { fixedClock } from '@ferretry/kernel/testing';
import {
  type ByteLink,
  FrameLink,
  HostFrameSchema,
  LaneMux,
  REMOTES_PROTOCOL,
  type HostFrame,
  type WorkerFrame,
} from '../../contract/index.ts';
import { acceptLink } from '../../daemon/lib/accept.ts';
import { RemoteChannels } from '../../daemon/lib/channels.ts';
import { WorkerRegistry } from '../../daemon/lib/registry.ts';
import { quietLog } from '../support/far-end.ts';
import { daemonIdentity, enrol, FakeDeviceMode, sessionCrypto, WorkerClient } from '../support/session-client.ts';

/**
 * CHANNELS OVER A REAL SESSION: the kernel's session layer (real handshake, sealed records, a device-proved stream) in front
 * of the plugin's real link, registry and channel hub. The far end is a worker scripted to speak the channel frames through
 * the session, standing where `fyw` will; only the device records are scripted.
 */

const LINK = '/v1/remotes/link';
const hello = JSON.stringify({ t: 'hello', protocol: REMOTES_PROTOCOL, name: 'mac-mini', capabilities: ['browser'] });
const LAUNCH = '{"v":1,"identity":"work"}';

/** The worker's bytes as a pipe: what it writes goes up in `data` records, what the daemon sent is read after each pump. */
function workerPipe(client: WorkerClient): { pipe: ByteLink; pump: () => Promise<void> } {
  const data = new Set<(chunk: Uint8Array) => void>();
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
    onClose: () => () => undefined,
    close: () => undefined,
  };
  return {
    pipe,
    pump: async () => {
      await sending;
      await client.pump();
      const chunks = client.byteChunks();
      for (; heard < chunks.length; heard += 1) for (const listener of data) listener(chunks[heard] as Uint8Array);
    },
  };
}

async function machine() {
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
    await client.data(hello);
    const far = workerPipe(client);
    // The worker's end of the link is the same lane mux the daemon runs; the channels ride the `processes` lane.
    const lanes = new LaneMux(far.pipe, sentence => {
      throw new Error(sentence);
    });
    const frames = new FrameLink<HostFrame, WorkerFrame>(lanes.lane('processes'), HostFrameSchema);
    const heard: HostFrame[] = [];
    frames.onFrame(frame => heard.push(frame));
    return { worker, client, frames, heard, pump: far.pump };
  };
  return { mode, registry, hub, layer, dial };
}

describe('a remote process over a real worker link', () => {
  test('opens, carries a request line and its record both ways, and ends when the far end says so', async () => {
    const m = await machine();
    const far = await m.dial();
    expect(m.hub.state('mac-mini')).toBe('online');

    const opening = m.hub.open('mac-mini', 'browser', LAUNCH);
    await far.pump();
    expect(far.heard).toEqual([{ t: 'open', ch: 1, kind: 'browser', launch: LAUNCH }]);
    far.frames.send({ t: 'opened', ch: 1 });
    await far.pump();
    const answer = await opening;
    if (!answer.ok) throw new Error(answer.sentence);

    answer.process.write('{"id":1,"method":"newPage"}\n');
    await far.pump();
    expect(far.heard.slice(1)).toEqual([{ t: 'data', ch: 1, text: '{"id":1,"method":"newPage"}\n' }]);

    far.frames.send({ t: 'data', ch: 1, text: '{"id":1,"ok":true}\n' });
    far.frames.send({ t: 'ended', ch: 1, code: 0 });
    await far.pump();
    expect(await new Response(answer.process.output).text()).toBe('{"id":1,"ok":true}\n');
    expect((await answer.process.ended).code).toBe(0);
    m.layer.close();
  });

  test('a revoke ends the link with 4403 and the process with a sentence naming the machine; the machine reads offline', async () => {
    const m = await machine();
    const far = await m.dial();
    const opening = m.hub.open('mac-mini', 'browser', LAUNCH);
    await far.pump();
    far.frames.send({ t: 'opened', ch: 1 });
    await far.pump();
    const answer = await opening;
    if (!answer.ok) throw new Error(answer.sentence);

    m.mode.revoke(far.worker.deviceId);
    await far.client.pump();
    expect(far.client.end?.code).toBe(4403);
    expect((await answer.process.ended).sentence).toContain('The link to "mac-mini" ended');
    expect(m.hub.state('mac-mini')).toBe('offline');
    expect(await m.hub.open('mac-mini', 'browser', LAUNCH)).toMatchObject({ ok: false });
    m.layer.close();
  });
});
