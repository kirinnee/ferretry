import { describe, expect, test } from 'bun:test';
import type { Log } from '@ferretry/kernel/contract';
import { fixedClock } from '@ferretry/kernel/testing';
import {
  ChannelReader,
  type DaemonMessage,
  DaemonMessageSchema,
  type LinkedWorker,
  type RemotesApi,
  type WorkerMessage,
  encodeMessage,
} from '@ferretry/plugin-remotes/contract';
import { must } from '../support/must.ts';
import { MAX_OPEN_PHONES, PHONE_REFUSALS, PhoneRefused } from '../../contract/index.ts';
import { PhoneService } from '../../daemon/lib/phones.ts';
import { actorOf } from '../../daemon/lib/routes.ts';

const log: Log = { debug() {}, info() {}, warn() {}, error() {}, child: () => log };
const phone = (id: string) => ({ id, kind: 'android', name: id, width: 100, height: 200 }) as const;

/** A worker whose bytes are in memory: what the daemon writes is read back as messages, and answers are pushed in. */
function fakeWorker(id = 'w1') {
  const data = new Set<(chunk: Uint8Array) => void>();
  const closed = new Set<() => void>();
  const reader = new ChannelReader<DaemonMessage>(DaemonMessageSchema);
  const heard: DaemonMessage[] = [];
  let ended: string | undefined;
  const bytes = {
    write(chunk: Uint8Array) {
      const step = reader.feed(chunk);
      if (step.ok) for (const f of step.frames) if (f.kind === 'message') heard.push(f.message);
      return chunk.length;
    },
    onData: (l: (c: Uint8Array) => void) => {
      data.add(l);
      return () => data.delete(l);
    },
    onWritable: () => () => undefined,
    onClose: (l: () => void) => {
      closed.add(l);
      return () => closed.delete(l);
    },
    close: () => undefined,
  };
  const worker: LinkedWorker = {
    id,
    name: 'vm',
    capabilities: ['android'],
    linkedAt: 'now',
    bytes,
    endBadChannel: () => {
      ended = 'bad';
      for (const l of [...closed]) l();
    },
  };
  const say = (message: WorkerMessage) => {
    for (const l of [...data]) l(must(encodeMessage(message)));
  };
  /** Answers every ask with ok. */
  const autoYes = () => {
    const drain = () => {
      for (const m of heard.splice(0)) if ('req' in m) say({ t: 'result', req: m.req, ok: true });
    };
    return drain;
  };
  return {
    worker,
    say,
    heard,
    drop: () => {
      for (const l of [...closed]) l();
    },
    autoYes,
    ended: () => ended,
  };
}

function setup() {
  const clock = fixedClock();
  const fakes = new Map<string, ReturnType<typeof fakeWorker>>();
  const listeners = new Set<(w: LinkedWorker) => void>();
  const remotes: RemotesApi = {
    linked: () => [...fakes.values()].map(f => f.worker),
    onLinked: l => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    offers: id => fakes.get(id)?.worker.capabilities,
  };
  const service = new PhoneService(remotes, clock, log);
  service.start();
  const link = (id: string, phones: number) => {
    const fake = fakeWorker(id);
    fakes.set(id, fake);
    for (const l of listeners) l(fake.worker);
    fake.say({ t: 'phones', phones: Array.from({ length: phones }, (_, i) => phone(`p${i}`)) });
    return fake;
  };
  /** Opens a phone: the fake worker says yes once it has heard the open. */
  const open = async (fake: ReturnType<typeof fakeWorker>, id: string, worker = fake.worker.id) => {
    const opening = service.open(worker, id);
    fake.autoYes()();
    return await opening;
  };
  return { service, link, open, clock };
}

describe('the phone service', () => {
  test('an agent may drive only while nobody has taken the phone over; a person always may', async () => {
    const { service, link, open } = setup();
    const w = link('w1', 1);
    await open(w, 'p0');
    service.input('w1', 'p0', 'agent', { t: 'key', key: 'home' });
    service.control('w1', 'p0', 'take-over');
    expect(() => service.input('w1', 'p0', 'agent', { t: 'key', key: 'back' })).toThrow(
      PHONE_REFUSALS.takenOver.sentence,
    );
    await expect(service.tree('w1', 'p0', 'agent')).rejects.toBeInstanceOf(PhoneRefused);
    service.input('w1', 'p0', 'person', { t: 'text', text: 'hi' });
    service.control('w1', 'p0', 'hand-back');
    service.input('w1', 'p0', 'agent', { t: 'key', key: 'back' });
    expect(w.heard.map(m => m.t)).toEqual(['key', 'text', 'key']);
  });

  test('no more than the cap of phones are open at once, and a closed one frees its place', async () => {
    const { service, link, open } = setup();
    const w = link('w1', MAX_OPEN_PHONES + 1);
    for (let i = 0; i < MAX_OPEN_PHONES; i += 1) await open(w, `p${i}`);
    await expect(service.open('w1', `p${MAX_OPEN_PHONES}`)).rejects.toThrow(PHONE_REFUSALS.full.sentence);
    const closing = service.close('w1', 'p0');
    w.autoYes()();
    await closing;
    await open(w, `p${MAX_OPEN_PHONES}`);
  });

  test('screens per phone are capped, and a phone that leaves its worker’s list ends its screens', async () => {
    const { service, link, open } = setup();
    const w = link('w1', 2);
    await open(w, 'p0');
    const ended: string[] = [];
    const ends = { sink: { send: () => 1, buffered: () => 0 }, ended: (s: string) => ended.push(s) };
    for (let i = 0; i < 4; i += 1) service.attach('w1', 'p0', ends);
    expect(() => service.attach('w1', 'p0', ends)).toThrow(PHONE_REFUSALS.watched.sentence);
    w.say({ t: 'phones', phones: [phone('p1')] });
    expect(ended).toHaveLength(4);
    expect(service.list().map(p => [p.id, p.open])).toEqual([['p1', false]]);
  });

  test('a worker’s answer nobody asked for is ignored, and an act waiting when the link ends is refused, not left hanging', async () => {
    const { service, link } = setup();
    const w = link('w1', 1);
    w.say({ t: 'result', req: 99, ok: true });
    w.say({ t: 'tree', req: 98, nodes: [] });
    const opening = service.open('w1', 'p0');
    w.drop();
    await expect(opening).rejects.toThrow(PHONE_REFUSALS.gone.sentence);
    expect(service.list()).toEqual([]);
  });

  test('input is refused, not queued, when the worker is not keeping up', async () => {
    const { service, link, open } = setup();
    const w = link('w1', 1);
    await open(w, 'p0');
    // A link that takes nothing: the outbox fills to its limit and the next input is refused with a sentence.
    w.worker.bytes.write = () => 0;
    let refused: unknown;
    for (let i = 0; i < 2000 && refused === undefined; i += 1)
      try {
        service.input('w1', 'p0', 'person', { t: 'text', text: 'x'.repeat(200) });
      } catch (error) {
        refused = error;
      }
    expect(refused).toBeInstanceOf(PhoneRefused);
    expect((refused as PhoneRefused).refusal).toBe(PHONE_REFUSALS.busy);
  });

  test('the audit actor comes from the admitted credential, never from the request', () => {
    expect(actorOf({ credential: { tokenClass: 'device', principal: { holder: 'fy_device_id_x' } } } as never)).toEqual(
      {
        kind: 'device',
        deviceId: 'fy_device_id_x',
      },
    );
    expect(actorOf({ credential: { tokenClass: 'admin' } } as never)).toEqual({ kind: 'host' });
    expect(actorOf({} as never)).toEqual({ kind: 'anonymous' });
  });
});
