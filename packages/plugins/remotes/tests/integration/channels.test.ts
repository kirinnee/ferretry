import { describe, expect, test } from 'bun:test';
import { FrameLink, HostFrameSchema, type HostFrame, type WorkerFrame } from '../../contract/index.ts';
import { machine } from '../support/session-machine.ts';

const LAUNCH = '{"proxy":"direct","v":1,"identity":"work"}';

/** A far end that speaks the channel frames by hand: what the daemon sent it, and a way to answer. */
async function scripted(m: Awaited<ReturnType<typeof machine>>) {
  const far = await m.dial();
  const frames = new FrameLink<HostFrame, WorkerFrame>(far.pipe, HostFrameSchema);
  const heard: HostFrame[] = [];
  frames.onFrame(frame => heard.push(frame));
  return { ...far, frames, heard };
}

describe('a remote process over a real worker link', () => {
  test('opens, carries a request line and its record both ways, and ends when the far end says so', async () => {
    const m = await machine();
    const far = await scripted(m);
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
    const far = await scripted(m);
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
