import { describe, expect, test } from 'bun:test';
import { FrameLink, HostFrameSchema, type HostFrame, type WorkerFrame } from '../../contract/index.ts';
import { machine } from '../support/session-machine.ts';

const LAUNCH = '{"v":1,"identity":"work"}';

/** A far end that speaks the channel frames by hand: what the daemon sent it, and a way to answer. */
async function scripted(m: Awaited<ReturnType<typeof machine>>) {
  const far = await m.dial();
  const frames = new FrameLink<HostFrame, WorkerFrame>(far.pipe, HostFrameSchema);
  const heard: HostFrame[] = [];
  frames.onFrame(frame => heard.push(frame));
  /** Pumps until `there`: a record is sealed and opened in real time, so a busy machine needs more turns than a quiet one. */
  const until = async (there: () => boolean, what: string): Promise<void> => {
    for (let turn = 0; turn < 2_000; turn += 1) {
      await far.pump();
      if (there()) return;
      await Bun.sleep(1);
    }
    throw new Error(`never came: ${what}`);
  };
  // The link begins in real time too: its welcome is the daemon's last word of the opening, and after it nothing is on the way.
  await until(() => far.client.texts().length > 0 && m.hub.state('mac-mini') === 'online', 'the welcome');
  return { ...far, frames, heard, until };
}

/** Whether a promise has settled, asked without waiting for it. */
function settled(promise: Promise<unknown>): () => boolean {
  let done = false;
  void promise.finally(() => (done = true)).catch(() => undefined);
  return () => done;
}

describe('a remote process over a real worker link', () => {
  test('opens, carries a request line and its record both ways, and ends when the far end says so', async () => {
    const m = await machine();
    const far = await scripted(m);
    expect(m.hub.state('mac-mini')).toBe('online');

    const opening = m.hub.open('mac-mini', 'browser', LAUNCH);
    await far.until(() => far.heard.length > 0, 'the open');
    expect(far.heard).toEqual([{ t: 'open', ch: 1, kind: 'browser', launch: LAUNCH }]);
    far.frames.send({ t: 'opened', ch: 1 });
    await far.until(settled(opening), 'the answer to the open');
    const answer = await opening;
    if (!answer.ok) throw new Error(answer.sentence);

    answer.process.write('{"id":1,"method":"newPage"}\n');
    await far.until(() => far.heard.length > 1, 'the request line');
    expect(far.heard.slice(1)).toEqual([{ t: 'data', ch: 1, text: '{"id":1,"method":"newPage"}\n' }]);

    far.frames.send({ t: 'data', ch: 1, text: '{"id":1,"ok":true}\n' });
    far.frames.send({ t: 'ended', ch: 1, code: 0 });
    await far.until(settled(answer.process.ended), 'the end of the process');
    expect(await new Response(answer.process.output).text()).toBe('{"id":1,"ok":true}\n');
    expect((await answer.process.ended).code).toBe(0);
    m.layer.close();
  });

  test('a revoke ends the link with 4403 and the process with a sentence naming the machine; the machine reads offline', async () => {
    const m = await machine();
    const far = await scripted(m);
    const opening = m.hub.open('mac-mini', 'browser', LAUNCH);
    await far.until(() => far.heard.length > 0, 'the open');
    far.frames.send({ t: 'opened', ch: 1 });
    await far.until(settled(opening), 'the answer to the open');
    const answer = await opening;
    if (!answer.ok) throw new Error(answer.sentence);

    m.mode.revoke(far.worker.deviceId);
    await far.until(() => far.client.end !== undefined, 'the end of the link');
    expect(far.client.end?.code).toBe(4403);
    expect((await answer.process.ended).sentence).toContain('The link to "mac-mini" ended');
    expect(m.hub.state('mac-mini')).toBe('offline');
    expect(await m.hub.open('mac-mini', 'browser', LAUNCH)).toMatchObject({ ok: false });
    m.layer.close();
  });
});

test('withdrawing an admitted credential open also cancels the real kernel record already sealed under backpressure', async () => {
  // Arrange: production channel → lane mux → StreamByteLink → real authenticated session.
  const m = await machine();
  const far = await scripted(m);
  expect(far.outbound.next()).toBeUndefined();
  const sealed = Promise.withResolvers<void>();
  const unwatch = far.outbound.onReady(() => sealed.resolve());
  let valid = true;
  let process!: import('../../contract/port.ts').RemoteProcess;
  // Act: do not pull, so the record is sealed but still held by this daemon.
  const opening = m.hub.open(
    far.worker.deviceId,
    'browser',
    '{"v":2,"identity":"work","password":"fixture-credential"}',
    {
      byId: true,
      valid: () => valid,
      started: value => {
        process = value;
      },
    },
  );
  await sealed.promise;
  valid = false;
  process.close();
  // Nothing may be heard up to the very end, so the end is what is waited for.
  await far.until(() => far.client.end !== undefined, 'the end of the stream');
  // Assert: stream close alone keeps its sealed head; its final permit must prevent that credential from leaving.
  expect(far.heard).toEqual([]);
  expect(far.client.byteChunks()).toEqual([]);
  expect(far.client.end).toBeDefined();
  expect((await opening).ok).toBe(false);
  unwatch();
  m.layer.close();
});
