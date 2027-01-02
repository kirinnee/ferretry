import { describe, expect, test } from 'bun:test';
import { FrameLink, LINK_CLOSES, type RemoteEnd } from '../../../contract/index.ts';
import {
  MAX_PAGE_BROWSERS,
  type PageHostFrame,
  PageHostFrameSchema,
  type PageWorkerFrame,
} from '../../../contract/page-wire.ts';
import { RemotePages } from '../../../daemon/lib/pages.ts';
import { type LinkClose, type LiveWorker, WorkerRegistry } from '../../../daemon/lib/registry.ts';
import { manualClock } from '../../support/far-end.ts';
import { pipePair } from '../../support/pipe-pair.ts';

function world() {
  const registry = new WorkerRegistry();
  const clock = manualClock();
  const pages = new RemotePages(registry, clock);
  const ended: LinkClose[] = [];
  const link = (over: Partial<LiveWorker> = {}) => {
    const [daemonEnd, workerEnd] = pipePair();
    const heard: PageHostFrame[] = [];
    const far = new FrameLink<PageHostFrame, PageWorkerFrame>(workerEnd, PageHostFrameSchema);
    far.onFrame(frame => heard.push(frame));
    registry.admit(
      {
        id: 'w1',
        name: 'office-box',
        capabilities: [],
        commands: { user: 'deploy', reaches: '', can: ['run', 'page'] } as never,
        relay: true,
        linkedAt: '2026-12-19T09:00:00.000Z',
        bytes: daemonEnd,
        lane: () => daemonEnd,
        end: close => {
          ended.push(close);
          daemonEnd.close();
        },
        ...over,
      },
      () => undefined,
    );
    return { heard, say: (frame: PageWorkerFrame) => far.send(frame), raw: workerEnd };
  };
  let ids = 0;
  const open = async (allowed = () => true) => {
    ids += 1;
    return await pages.open(
      'w1',
      {
        id: `page00000000${String(ids).padStart(4, '0')}`,
        ferret: 'f1',
        view: { width: 900, height: 700 },
        prefix: 'p-',
      },
      allowed,
    );
  };
  return { pages, clock, ended, link, open };
}
const settle = async () => await new Promise(done => setTimeout(done, 0));

describe('a browser on a worker, from this side', () => {
  test('nothing is sent to one that did not say that pages open there, or that came by no relay', async () => {
    for (const over of [
      { commands: { user: 'deploy', reaches: '', can: ['run', 'nopageroot'] } as never },
      { relay: false },
      { commands: undefined as never },
    ]) {
      const { ended, link, open } = world();
      const far = link(over);
      expect(await open()).toEqual({ ok: false, sentence: expect.stringContaining('pages do not open there') });
      expect(far.heard).toEqual([]);
      // And a word of it on that lane ends its link.
      far.raw.write(new Uint8Array([1]));
      expect(ended).toEqual([LINK_CLOSES.badChannel]);
    }
  });

  test('it is open once the worker says so; lines go both ways, and its end is told', async () => {
    const { link, open } = world();
    const far = link();
    const answer = open();
    await settle();
    expect(far.heard).toEqual([
      {
        t: 'open',
        ch: 1,
        id: 'page000000000001',
        ferret: 'f1',
        view: { width: 900, height: 700 },
        prefix: 'p-',
      },
    ]);
    far.say({ t: 'opened', ch: 1 });
    const opened = await answer;
    if (!opened.ok) throw new Error(opened.sentence);
    far.say({ t: 'data', ch: 1, text: '{"type":"ready"}\n' });
    const reader = opened.process.output.getReader();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('{"type":"ready"}\n');
    opened.process.write('{"id":1}\n');
    opened.process.close();
    expect(far.heard.slice(1)).toEqual([
      { t: 'took', ch: 1, chars: 17 },
      { t: 'data', ch: 1, text: '{"id":1}\n' },
      { t: 'close', ch: 1 },
    ]);
    far.say({ t: 'ended', ch: 1, code: 0, sentence: 'Its folder is gone.' });
    expect(await opened.process.ended).toEqual({ code: 0, sentence: 'Its folder is gone.' });
    expect((await reader.read()).done).toBe(true);
    // One whose reader has already let go ends all the same.
    const second = open();
    await settle();
    far.say({ t: 'opened', ch: 2 });
    const again = await second;
    if (!again.ok) throw new Error(again.sentence);
    await again.process.output.cancel();
    far.say({ t: 'ended', ch: 2, code: 1 });
    expect(await again.process.ended).toMatchObject({ code: 1 });
    far.heard.splice(4);
    // Afterwards nothing more is sent for it.
    opened.process.write('x');
    opened.process.close();
    expect(far.heard).toHaveLength(4);
  });

  test('a refusal there is its sentence; the last word here stops it before it is sent', async () => {
    const { link, open } = world();
    const far = link();
    const answer = open();
    await settle();
    far.say({ t: 'refused', ch: 1, sentence: 'The yes is over.' });
    expect(await answer).toEqual({ ok: false, sentence: 'The yes is over.' });
    expect(await open(() => false)).toEqual({ ok: false, sentence: expect.stringContaining('Nothing allows') });
    expect(far.heard).toHaveLength(1);
  });

  test('one that says nothing is given up and closed, and what it says later harms nothing', async () => {
    const { clock, ended, link, open } = world();
    const far = link();
    const answer = open();
    await settle();
    clock.fire();
    expect(await answer).toEqual({ ok: false, sentence: expect.stringContaining('did not answer in time') });
    expect(far.heard.at(-1)).toEqual({ t: 'close', ch: 1 });
    far.say({ t: 'opened', ch: 1 });
    far.say({ t: 'ended', ch: 1, code: null });
    expect(ended).toEqual([]);
  });

  test('so many at once and no more; the link lost ends them all; a frame for none of them ends the link', async () => {
    const { ended, link, open } = world();
    const far = link();
    const ends: Promise<RemoteEnd>[] = [];
    for (let ch = 1; ch <= MAX_PAGE_BROWSERS; ch += 1) {
      const answer = open();
      await settle();
      far.say({ t: 'opened', ch });
      const opened = await answer;
      if (opened.ok) ends.push(opened.process.ended);
    }
    expect(await open()).toEqual({ ok: false, sentence: expect.stringContaining('run there already') });
    far.say({ t: 'data', ch: 99, text: 'x' });
    expect(ended[0]).toEqual(LINK_CLOSES.badChannel);
    for (const end of ends) expect(await end).toMatchObject({ code: null, linkLost: true });
    expect(await open()).toMatchObject({ ok: false });
  });
});
