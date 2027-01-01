import { describe, expect, test } from 'bun:test';
import { LINK_CLOSES } from '../../contract/index.ts';
import { OPEN_DEADLINE_MS } from '../../daemon/lib/channels.ts';
import { WorkerRegistry } from '../../daemon/lib/registry.ts';
import { hubOver, linkedWorker, manualClock } from '../support/far-end.ts';

const LAUNCH = '{"v":1}';
const read = async (stream: ReadableStream<Uint8Array>): Promise<string> => await new Response(stream).text();

function rig(name = 'mac-mini', capabilities?: Parameters<typeof linkedWorker>[3]) {
  const registry = new WorkerRegistry();
  const clock = manualClock();
  const hub = hubOver(registry, clock);
  const worker = linkedWorker(registry, 'w1', name, capabilities);
  return { registry, clock, hub, worker };
}

describe('channels to a worker machine', () => {
  test('a machine is unknown until linked, online while linked and offline after it drops', () => {
    const registry = new WorkerRegistry();
    const hub = hubOver(registry);
    expect(hub.state('mac-mini')).toBe('unknown');
    const worker = linkedWorker(registry, 'w1', 'mac-mini');
    expect(hub.state('mac-mini')).toBe('online');
    expect(hub.state('other')).toBe('unknown');
    registry.end('w1', LINK_CLOSES.revoked);
    expect(worker.ended[0]).toEqual(LINK_CLOSES.revoked);
    expect(hub.state('mac-mini')).toBe('offline');
  });

  test('a channel opens, carries text both ways in chunks, and ends with the far end’s own words', async () => {
    const { hub, worker } = rig();
    const opening = hub.open('mac-mini', 'browser', LAUNCH);
    expect(worker.heard).toEqual([{ t: 'open', ch: 1, kind: 'browser', launch: LAUNCH }]);
    worker.say({ t: 'opened', ch: 1 });
    const answer = await opening;
    if (!answer.ok) throw new Error(answer.sentence);

    answer.process.write(`${'x'.repeat(70_000)}\n`);
    const sent = worker.heard.slice(1);
    expect(sent.map(frame => frame.t)).toEqual(['data', 'data', 'data']);
    expect(sent.map(frame => (frame.t === 'data' ? frame.text.length : 0)).reduce((a, b) => a + b)).toBe(70_001);

    worker.say({ t: 'data', ch: 1, text: '{"type":"ready"}\n' });
    worker.say({ t: 'ended', ch: 1, code: 0 });
    expect(await read(answer.process.output)).toBe('{"type":"ready"}\n');
    expect(await answer.process.ended).toEqual({ code: 0, sentence: 'The process on "mac-mini" ended.' });
    answer.process.write('after the end');
    expect(worker.heard).toHaveLength(4);
  });

  test('asking a channel to close sends one close, and nothing after it ended', async () => {
    const { hub, worker } = rig();
    const opening = hub.open('mac-mini', 'browser', LAUNCH);
    worker.say({ t: 'opened', ch: 1 });
    const answer = await opening;
    if (!answer.ok) throw new Error(answer.sentence);
    answer.process.close();
    expect(worker.heard.at(-1)).toEqual({ t: 'close', ch: 1 });
    worker.say({ t: 'ended', ch: 1, code: null, sentence: 'stopped' });
    expect(await answer.process.ended).toEqual({ code: null, sentence: 'stopped' });
    const count = worker.heard.length;
    answer.process.close();
    expect(worker.heard).toHaveLength(count);
  });

  test('a worker that refuses, or ends before answering, gives its sentence; one that is silent is told it timed out', async () => {
    const { hub, worker, clock } = rig();
    const refused = hub.open('mac-mini', 'browser', LAUNCH);
    worker.say({ t: 'refused', ch: 1, sentence: 'Chrome is not installed on this machine.' });
    expect(await refused).toEqual({ ok: false, sentence: 'Chrome is not installed on this machine.' });

    const ended = hub.open('mac-mini', 'browser', LAUNCH);
    worker.say({ t: 'data', ch: 2, text: 'ignored before opened' });
    worker.say({ t: 'ended', ch: 2, code: 1, sentence: 'it would not start' });
    expect(await ended).toEqual({ ok: false, sentence: 'it would not start' });
    const bare = hub.open('mac-mini', 'browser', LAUNCH);
    worker.say({ t: 'ended', ch: 3, code: 1 });
    expect(await bare).toEqual({ ok: false, sentence: 'The machine "mac-mini" could not start it.' });

    const silent = hub.open('mac-mini', 'browser', LAUNCH);
    clock.fire();
    expect(await silent).toEqual({ ok: false, sentence: 'The machine "mac-mini" did not answer in time.' });
    expect(worker.heard.at(-1)).toEqual({ t: 'close', ch: 4 });
    expect(OPEN_DEADLINE_MS).toBe(10_000);
  });

  test('refuses what the worker did not offer, what is too big, and what would be a ninth channel', async () => {
    const { hub, worker } = rig('mac-mini', ['android']);
    expect(await hub.open('mac-mini', 'browser', LAUNCH)).toEqual({
      ok: false,
      sentence: 'The machine "mac-mini" does not offer browser. Start its worker with --offer browser.',
    });
    expect(worker.heard).toEqual([]);

    const full = rig();
    for (let each = 0; each < 8; each += 1) void full.hub.open('mac-mini', 'browser', LAUNCH);
    expect(await full.hub.open('mac-mini', 'browser', LAUNCH)).toMatchObject({
      ok: false,
      sentence: expect.stringContaining('as many'),
    });
    expect(await rig().hub.open('mac-mini', 'browser', 'x'.repeat(17_000))).toMatchObject({
      ok: false,
      sentence: expect.stringContaining('larger than the link allows'),
    });
  });

  test('a worker is named by its device id too, and a secret-bearing open reaches only the id, after its record is written', async () => {
    const { hub, worker } = rig();
    const wrote: string[] = [];
    const by = { byId: true as const, before: async (id: string) => void wrote.push(id) };
    expect(hub.state('w1')).toBe('online');

    // The name is only what the worker calls itself: a secret does not go to it.
    expect(await hub.open('mac-mini', 'browser', LAUNCH, by)).toMatchObject({
      ok: false,
      sentence: expect.stringContaining('named by its device id'),
    });
    expect(await hub.open('nobody', 'browser', LAUNCH, by)).toMatchObject({
      sentence: expect.stringContaining('not linked'),
    });
    expect(wrote).toEqual([]);
    expect(worker.heard).toEqual([]);

    const opening = hub.open('w1', 'browser', LAUNCH, by);
    await Promise.resolve();
    worker.say({ t: 'opened', ch: 1 });
    expect((await opening).ok).toBe(true);
    expect(wrote).toEqual(['w1']);
    expect(worker.heard).toEqual([{ t: 'open', ch: 1, kind: 'browser', launch: LAUNCH }]);
  });

  test('a record that cannot be written sends nothing', async () => {
    const { hub, worker } = rig();
    const answer = await hub.open('w1', 'browser', LAUNCH, {
      byId: true,
      before: async () => Promise.reject(new Error('no log')),
    });
    expect(answer).toMatchObject({ ok: false, sentence: expect.stringContaining('Nothing was sent') });
    expect(worker.heard).toEqual([]);
  });

  test('a machine that is not linked refuses, and two links with one name are never guessed between', async () => {
    const registry = new WorkerRegistry();
    const hub = hubOver(registry);
    expect(await hub.open('mac-mini', 'browser', LAUNCH)).toEqual({
      ok: false,
      sentence: 'The machine "mac-mini" is not linked right now.',
    });
    linkedWorker(registry, 'w1', 'mac-mini');
    linkedWorker(registry, 'w2', 'mac-mini');
    expect(await hub.open('mac-mini', 'browser', LAUNCH)).toMatchObject({
      ok: false,
      sentence: expect.stringContaining('Two workers call themselves "mac-mini"'),
    });
  });

  test('a link that drops ends every open channel, and every one still opening, naming the machine', async () => {
    const { hub, worker } = rig();
    const opening = hub.open('mac-mini', 'browser', LAUNCH);
    worker.say({ t: 'opened', ch: 1 });
    const live = await opening;
    const waiting = hub.open('mac-mini', 'browser', LAUNCH);
    worker.drop();
    if (!live.ok) throw new Error(live.sentence);
    expect((await live.process.ended).sentence).toBe('The link to "mac-mini" ended: The link ended.');
    expect(await read(live.process.output)).toBe('');
    expect(await waiting).toEqual({ ok: false, sentence: 'The link to "mac-mini" ended: The link ended.' });
    expect(await hub.open('mac-mini', 'browser', LAUNCH)).toMatchObject({ ok: false });
    expect(hub.state('mac-mini')).toBe('offline');
  });

  test('a link that drops while the record of an open is being written says the machine is offline', async () => {
    const { hub, worker } = rig();
    const opening = hub.open('w1', 'browser', LAUNCH, {
      byId: true,
      before: async () => {
        worker.drop();
      },
    });
    expect(await opening).toEqual({ ok: false, sentence: 'The machine "mac-mini" is offline.' });
  });

  test('a reader that gave up on the output does not stop the end being told', async () => {
    const { hub, worker } = rig();
    const opening = hub.open('mac-mini', 'browser', LAUNCH);
    worker.say({ t: 'opened', ch: 1 });
    const answer = await opening;
    if (!answer.ok) throw new Error(answer.sentence);
    await answer.process.output.cancel();
    worker.say({ t: 'ended', ch: 1, code: 0 });
    expect(await answer.process.ended).toEqual({ code: 0, sentence: 'The process on "mac-mini" ended.' });
  });

  test('a worker that sends a frame it should not is cut off, and its session is ended', async () => {
    const { hub, worker } = rig();
    const opening = hub.open('mac-mini', 'browser', LAUNCH);
    worker.far.send({ t: 'data', ch: 1, text: 'x' });
    worker.say({ t: 'opened', ch: 1 });
    await opening;
    worker.drop();
    expect(worker.ended).toEqual([{ code: 4400, reason: 'The link ended.' }]);
  });

  test('a newer link of the same worker replaces the older one, whose channels end; the newer stays online', async () => {
    const registry = new WorkerRegistry();
    const hub = hubOver(registry);
    const first = linkedWorker(registry, 'w1', 'mac-mini');
    const opening = hub.open('mac-mini', 'browser', LAUNCH);
    first.say({ t: 'opened', ch: 1 });
    const live = await opening;
    linkedWorker(registry, 'w1', 'mac-mini');
    if (!live.ok) throw new Error(live.sentence);
    expect((await live.process.ended).code).toBeNull();
    expect(hub.state('mac-mini')).toBe('online');
  });

  describe('a worker that says it is another worker', () => {
    const X = 'fy_device_id_AAAAAAAAAAAAAAAAAAAAAA';
    const LAUNCH_X = '{"v":1,"identity":"x"}';

    test('is not reached by the id of one that is offline: state stays offline and nothing is sent', async () => {
      const registry = new WorkerRegistry();
      const hub = hubOver(registry);
      linkedWorker(registry, X, 'real box');
      registry.end(X, LINK_CLOSES.revoked);
      // The worker that linked after calls itself by the missing worker's id (the hello refuses it; the lookup must not depend on that).
      const imposter = linkedWorker(registry, 'fy_device_id_BBBBBBBBBBBBBBBBBBBBBB', X);
      expect(hub.state(X)).toBe('offline');
      for (const options of [{}, { byId: true as const }]) {
        expect(await hub.open(X, 'browser', LAUNCH_X, options)).toMatchObject({
          ok: false,
          sentence: expect.stringContaining('not linked'),
        });
      }
      expect(imposter.heard).toEqual([]);
    });

    test('cannot take the launches of one that is online either: the real one is reached, with no "two workers" refusal', async () => {
      const registry = new WorkerRegistry();
      const hub = hubOver(registry);
      // The liar linked first, while nobody held that id, so the registry could not refuse it: the lookup has to hold alone.
      const imposter = linkedWorker(registry, 'fy_device_id_BBBBBBBBBBBBBBBBBBBBBB', X);
      const real = linkedWorker(registry, X, 'real box');
      expect(hub.state(X)).toBe('online');
      const opening = hub.open(X, 'browser', LAUNCH_X);
      await Promise.resolve();
      real.say({ t: 'opened', ch: 1 });
      expect((await opening).ok).toBe(true);
      expect(real.heard).toEqual([{ t: 'open', ch: 1, kind: 'browser', launch: LAUNCH_X }]);
      expect(imposter.heard).toEqual([]);
    });

    test('a name that is not id-shaped still reaches a worker by what it calls itself', async () => {
      const registry = new WorkerRegistry();
      const hub = hubOver(registry);
      const worker = linkedWorker(registry, X, 'real box');
      const opening = hub.open('real box', 'browser', LAUNCH_X);
      worker.say({ t: 'opened', ch: 1 });
      expect((await opening).ok).toBe(true);
    });
  });

  test('the names it remembers are bounded', () => {
    const registry = new WorkerRegistry(1_000);
    const hub = hubOver(registry);
    for (let each = 0; each < 300; each += 1) {
      linkedWorker(registry, `w${each}`, `box-${each}`);
      registry.end(`w${each}`, LINK_CLOSES.revoked);
    }
    expect(hub.state('box-299')).toBe('offline');
    expect(hub.state('box-0')).toBe('unknown');
    void manualClock;
  });
});

test('a proxy decision changed while its audit was pending sends no launch bytes', async () => {
  // Arrange
  const { hub, worker } = rig();
  const audit = Promise.withResolvers<void>();
  let valid = true;
  // Act
  const actual = hub.open('mac-mini', 'browser', LAUNCH, { before: () => audit.promise, valid: () => valid });
  valid = false;
  audit.resolve();
  // Assert
  expect(await actual).toMatchObject({ ok: false, sentence: expect.stringContaining('proxy choice changed') });
  expect(worker.heard).toEqual([]);
});

test('an unanswered launch is tracked and can be retired; a timeout never pretends the program exited', async () => {
  // Arrange
  const { hub, worker, clock } = rig();
  let tracked!: import('../../contract/index.ts').RemoteProcess;
  let ended = false;
  // Act
  const opening = hub.open('mac-mini', 'browser', LAUNCH, {
    started: process => {
      tracked = process;
      void process.ended.then(() => {
        ended = true;
      });
    },
  });
  tracked?.close();
  // Assert
  expect(worker.heard.map(frame => frame.t)).toEqual(['open', 'close']);
  clock.fire();
  expect(await opening).toMatchObject({ ok: false, sentence: expect.stringContaining('in time') });
  expect(ended).toBe(false);
  worker.say({ t: 'data', ch: 1, text: 'discard output after an unanswered open was retired' });
  worker.say({ t: 'ended', ch: 1, code: 0 });
  expect(await read(tracked.output)).toBe('');
  await tracked.ended;
  expect(ended).toBe(true);
});

test('a late refusal ends the tracked process, and a failed tracking callback sends nothing', async () => {
  // Arrange
  const { hub, worker, clock } = rig();
  let tracked!: import('../../contract/index.ts').RemoteProcess;
  // Act
  const opening = hub.open('mac-mini', 'browser', LAUNCH, {
    started: process => {
      tracked = process;
    },
  });
  clock.fire();
  await opening;
  worker.say({ t: 'refused', ch: 1, sentence: 'not started' });
  // Assert
  expect(await tracked?.ended).toMatchObject({ sentence: 'not started' });
  const count = worker.heard.length;
  expect(
    await hub.open('mac-mini', 'browser', LAUNCH, {
      started: () => {
        throw new Error('cannot track');
      },
    }),
  ).toMatchObject({ ok: false });
  expect(worker.heard).toHaveLength(count);
});

test('late output from a retired browser cannot end another browser on the same worker', async () => {
  // Arrange: the retired reader has gone, but its process still owes a real exit.
  const { hub, worker } = rig();
  const first = hub.open('mac-mini', 'browser', LAUNCH);
  worker.say({ t: 'opened', ch: 1 });
  const retired = await first;
  const second = hub.open('mac-mini', 'browser', LAUNCH);
  worker.say({ t: 'opened', ch: 2 });
  const active = await second;
  if (!retired.ok || !active.ok) throw new Error('fixture channels did not open');
  await retired.process.output.cancel();
  // Act
  retired.process.close();
  worker.say({ t: 'data', ch: 1, text: 'late output while stopping' });
  worker.say({ t: 'ended', ch: 1, code: 0 });
  worker.say({ t: 'data', ch: 2, text: 'still running' });
  worker.say({ t: 'ended', ch: 2, code: 0 });
  // Assert
  expect(worker.ended).toEqual([]);
  expect(await read(active.process.output)).toBe('still running');
  expect((await retired.process.ended).code).toBe(0);
});

test('a sensitive open checks consent at transport admission and ends a link with remaining bytes on withdrawal', async () => {
  // Arrange: production StreamByteLink and lane mux; a downstream that begins buffering the admitted frame.
  const { StreamByteLink } = await import('../../daemon/lib/stream-link.ts');
  const { LaneMux } = await import('../../contract/lanes.ts');
  let buffered = 0;
  let sends = 0;
  const clock = manualClock();
  const raw = new StreamByteLink(
    {
      bufferedBytes: () => buffered,
      send: (bytes: string | Uint8Array) => {
        sends++;
        buffered += bytes.length;
        return bytes.length;
      },
    } as never,
    clock,
  );
  const mux = new LaneMux(raw, () => {});
  const registry = new WorkerRegistry();
  const hub = hubOver(registry, clock);
  const ended: number[] = [];
  registry.admit(
    {
      id: 'w1',
      name: 'worker',
      capabilities: ['browser'],
      relay: true,
      linkedAt: '2026-12-20T00:00:00Z',
      bytes: raw,
      lane: name => mux.lane(name),
      end: close => {
        ended.push(close.code);
        raw.finish();
      },
    },
    () => {},
  );
  let process!: import('../../contract/port.ts').RemoteProcess;
  // Act
  const opening = hub.open('w1', 'browser', '{"identity":"work","password":"fixture"}', {
    byId: true,
    valid: () => true,
    started: value => {
      process = value;
    },
  });
  expect(sends).toBe(1);
  process.close();
  // Assert: close is not queued behind the remaining credential bytes.
  expect(ended).toHaveLength(1);
  expect(sends).toBe(1);
  expect((await process.ended).linkLost).toBe(true);
  expect((await opening).ok).toBe(false);
});

test('a backed-up credential open is bounded, and final withdrawal sends no open after the link becomes free', async () => {
  // Arrange
  for (const release of [false, true]) {
    const { StreamByteLink } = await import('../../daemon/lib/stream-link.ts');
    const { LaneMux } = await import('../../contract/lanes.ts');
    let buffered = 1;
    let sends = 0;
    let valid = true;
    const clock = manualClock();
    const raw = new StreamByteLink(
      {
        bufferedBytes: () => buffered,
        send: () => {
          sends++;
          return 1;
        },
      } as never,
      clock,
    );
    const mux = new LaneMux(raw, () => {});
    const registry = new WorkerRegistry();
    const hub = hubOver(registry, clock);
    registry.admit(
      {
        id: 'w1',
        name: 'worker',
        capabilities: ['browser'],
        relay: true,
        linkedAt: '2026-12-20T00:00:00Z',
        bytes: raw,
        lane: name => mux.lane(name),
        end: () => raw.finish(),
      },
      () => {},
    );
    // Act
    const opening = hub.open('w1', 'browser', LAUNCH, { byId: true, valid: () => valid });
    if (release) {
      valid = false;
      buffered = 0;
    }
    for (let step = 0; step < 121; step++) {
      clock.fire();
      await Promise.resolve();
    }
    // Assert
    expect((await opening).ok).toBe(false);
    expect(sends).toBe(0);
    raw.finish();
  }
});

test('an acknowledged credential launch does not end other channels merely because ordinary later traffic is buffered', async () => {
  // Arrange
  const { FrameLink, HostFrameSchema, WorkerFrameSchema } = await import('../../contract/index.ts');
  const { pipePair } = await import('../support/pipe-pair.ts');
  const [daemon, far] = pipePair();
  let buffered = 0;
  daemon.bufferedBytes = () => buffered;
  const registry = new WorkerRegistry();
  const hub = hubOver(registry);
  let linkEnds = 0;
  const heard: import('../../contract/process-channel.ts').HostFrame[] = [];
  const worker = new FrameLink(far, HostFrameSchema);
  worker.onFrame(frame => heard.push(frame));
  registry.admit(
    {
      id: 'w1',
      name: 'worker',
      capabilities: ['browser'],
      relay: true,
      linkedAt: '2026-12-20T00:00:00Z',
      bytes: daemon,
      lane: () => daemon,
      end: () => {
        linkEnds++;
        daemon.close();
      },
    },
    () => {},
  );
  // Act: the existing opened answer proves the complete credential frame was delivered.
  const opening = hub.open('w1', 'browser', LAUNCH, { byId: true });
  worker.send(WorkerFrameSchema.parse({ t: 'opened', ch: 1 }));
  const opened = await opening;
  if (!opened.ok) throw new Error(opened.sentence);
  buffered = 1; // Subsequent, unrelated ordinary traffic.
  opened.process.close();
  // Assert: this close stays a channel close; only a still-buffered credential open requires ending the link.
  expect(linkEnds).toBe(0);
  expect(heard.at(-1)).toEqual({ t: 'close', ch: 1 });
  daemon.close();
});
