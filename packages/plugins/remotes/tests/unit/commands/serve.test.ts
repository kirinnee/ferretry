import { describe, expect, test } from 'bun:test';
import { COMMAND_OUTPUT_MAX_BYTES, type CommandWorkerFrame, MAX_COMMANDS } from '../../../contract/command-wire.ts';
import { commandWorker, PRESS, runFrame, settle, yesFrame } from '../../support/command-worker.ts';

const HOUR = 60 * 60_000;
const allowed = async () => {
  const world = commandWorker();
  const link = world.link();
  link.tell(yesFrame());
  await settle();
  return { ...world, link, again: world.link };
};
const text = (heard: readonly { t: string }[]) =>
  Buffer.concat(heard.flatMap(frame => ('b64' in frame ? [Buffer.from(String(frame.b64), 'base64')] : []))).toString();

describe('the worker’s end of the commands', () => {
  test('runs nothing for a ferret the owner said no yes for', async () => {
    const { link, started } = await allowed();
    link.tell(runFrame({ ferret: 'f2' }));
    await settle();
    expect(link.heard.at(-1)).toMatchObject({ t: 'refused', ch: 1, sentence: expect.stringContaining('Ask anew') });
    expect(started).toEqual([]);
  });

  test('a yes that does not hold makes no grant, and its sentence comes back', async () => {
    const world = commandWorker();
    world.known.yes = false;
    const link = world.link();
    link.tell(yesFrame());
    await settle();
    expect(link.heard).toEqual([{ t: 'denied', press: PRESS, sentence: 'This computer did not take that yes.' }]);
    link.tell(runFrame());
    await settle();
    expect(world.started).toEqual([]);
  });

  test('runs the words as they are, under a mark of the ferret and the run, and tells both streams and the end', async () => {
    const { link, started } = await allowed();
    expect(link.heard).toEqual([{ t: 'granted', press: PRESS, leftMs: HOUR }]);
    link.tell(runFrame({ argv: ['sh', '-c', 'a; b'], dir: 'work' }));
    await settle();
    expect(started[0]?.spec).toEqual({ argv: ['sh', '-c', 'a; b'], dir: 'work', mark: 'own.f1.1.run0000000000001' });
    started[0]?.say(1, 'out');
    started[0]?.say(2, 'err');
    started[0]?.exit({ code: 3 });
    await settle();
    const [, began, ...rest] = link.heard;
    expect(began).toEqual({ t: 'started', ch: 1 });
    expect(rest.map(frame => (frame.t === 'out' ? [frame.fd, text([frame])] : frame))).toEqual([
      [1, 'out'],
      [2, 'err'],
      { t: 'ended', ch: 1, code: 3, dropped: 0 },
    ]);
  });

  test('one id is never run twice, over a new link neither', async () => {
    const { link, started, again } = await allowed();
    link.tell(runFrame());
    await settle();
    started[0]?.exit({ code: 0 });
    await settle();
    link.stop();
    const second = again();
    second.tell(runFrame({ ch: 7 }));
    await settle();
    expect(second.heard).toEqual([
      { t: 'refused', ch: 7, sentence: 'This command was sent before. It is never run twice.' },
    ]);
    expect(started).toHaveLength(1);
  });

  test('the time is over by whichever clock is first: what runs ends and the daemon hears it', async () => {
    for (const which of ['both', 'wall'] as const) {
      const { link, ended, started, pass } = await allowed();
      link.tell(runFrame());
      await settle();
      expect(started).toHaveLength(1);
      await pass(HOUR, which);
      expect(ended.some(({ prefix }) => prefix === 'own.f1.1.')).toBe(true);
      expect(link.heard).toContainEqual({ t: 'over', ferret: 'f1' });
      expect(link.heard.at(-1)).toMatchObject({ t: 'ended', code: null, signal: 'SIGTERM' });
      link.tell(runFrame({ ch: 2, id: 'run0000000000002' }));
      await settle();
      expect(link.heard.at(-1)).toMatchObject({ t: 'refused', ch: 2 });
    }
  });

  test('ends with the key that gave it, with the daemon’s word, and with a daemon that does not name it any more', async () => {
    const byKey = await allowed();
    byKey.known.key = false;
    await byKey.pass(1_000);
    expect(byKey.server.grantOf('f1')).toBeUndefined();

    const byWord = await allowed();
    byWord.link.tell({ t: 'over', ferret: 'f1' });
    await settle();
    expect(byWord.server.grantOf('f1')).toBeUndefined();

    const byList = await allowed();
    byList.link.tell(yesFrame('f2'));
    await settle();
    byList.link.tell({ t: 'live', ferrets: ['f2', 'f3'] });
    await settle();
    expect(byList.server.grantOf('f1')).toBeUndefined();
    expect(byList.server.grantOf('f2')).toBeDefined();
    // The daemon counts on one this worker knows nothing of: it is told.
    expect(byList.link.heard.at(-1)).toEqual({ t: 'over', ferret: 'f3' });
  });

  test('the end of the link ends what runs and leaves the grant for the next one', async () => {
    const world = await allowed();
    world.link.tell(runFrame());
    await settle();
    world.link.stop();
    await settle();
    expect(world.ended.map(({ prefix }) => prefix)).toContain('own.f1.1.');
    expect(world.server.running).toBe(0);
    expect(world.server.grantOf('f1')).toBeDefined();
  });

  test('this worker stops: every grant is over, what runs ends, and no timer stays', async () => {
    const world = await allowed();
    world.link.tell(runFrame());
    await settle();
    world.server.close();
    await settle();
    expect(world.server.grantOf('f1')).toBeUndefined();
    expect(world.ended.map(({ prefix }) => prefix)).toContain('own.f1.1.');
    // One second at most: the last output of what just ended may still come.
    await world.pass(1_000);
    expect(world.timersLeft()).toBe(0);
  });

  test('what else runs under a yes: only what it covers, and every end there is reaches it', async () => {
    const world = commandWorker();
    const { server } = world;
    const far = world.link();
    const begin = (id: string, what: 'run' | 'terminal' = 'terminal') => {
      const ends = { count: 0 };
      const end = (): void => {
        ends.count += 1;
      };
      return { ends, under: server.begin('f1', what, id, end) };
    };
    expect(server.refusal('f1', 'terminal')).toContain('knows of no yes');
    far.tell(yesFrame('f1', 60));
    await settle();
    // A yes with no list is one for commands.
    expect(server.refusal('f1', 'run')).toBeUndefined();
    expect(server.refusal('f1', 'terminal')).toContain('does not cover terminals');
    expect(begin('terminal00000001').under).toBeUndefined();

    far.tell(yesFrame('f1', 60, ['run', 'terminal']));
    await settle();
    expect(world.said.at(-1)).toContain('60 minutes: commands, terminals.');
    const [one, two] = [begin('terminal00000002'), begin('terminal00000003')];
    expect(one.under?.mark).toMatch(/^own\.f1\.\d+\.terminal00000002$/u);
    expect(begin('terminal00000002').under).toBeUndefined();
    one.under?.hold(77);
    expect(world.state.held).toEqual([77]);
    two.under?.done();

    // While nothing would end it if this worker were killed, nothing new begins.
    world.state.ready = false;
    expect(server.refusal('f1', 'run')).toContain('not ready yet');
    expect(begin('terminal00000006').under).toBeUndefined();
    world.state.ready = true;

    // A newer yes that covers less ends what it does not cover, and leaves the commands.
    far.tell(runFrame());
    await settle();
    far.tell(yesFrame('f1', 60));
    await settle();
    expect([one.ends.count, two.ends.count]).toEqual([1, 0]);
    expect(one.under?.stands()).toBe(false);
    expect(world.ended).toEqual([]);

    for (const [id, over] of [
      ['terminal00000004', () => server.over('f1')],
      ['terminal00000005', () => far.stop()],
    ] as const) {
      far.tell(yesFrame('f1', 60, ['run', 'terminal']));
      await settle();
      const three = begin(id);
      expect(three.under?.stands()).toBe(true);
      over();
      expect(three.ends.count).toBe(1);
      // Also after the link's end, which leaves the grant.
      expect(three.under?.stands()).toBe(false);
    }
  });

  test.each(['over', 'the link', 'a yes that covers less'] as const)(
    'one thing that fails at its end (%s) keeps nobody else from it, and what it started is ended all the same',
    async how => {
      const world = commandWorker();
      const { server } = world;
      const far = world.link();
      far.tell(yesFrame('f1', 60, ['run', 'terminal']));
      await settle();
      const heard: string[] = [];
      server
        .begin('f1', 'terminal', 'terminal00000001', () => {
          throw new Error('its program is gone');
        })
        ?.hold(77);
      const two = server.begin('f1', 'terminal', 'terminal00000002', () => heard.push('two'));
      if (how === 'over') server.over('f1');
      else if (how === 'the link') far.stop();
      else {
        far.tell(yesFrame('f1', 60));
        await settle();
      }
      expect(heard).toEqual(['two']);
      expect(two?.stands()).toBe(false);
      expect(world.said.join()).toContain('could not be told to end: Error: its program is gone');
      if (how !== 'a yes that covers less') expect(world.ended.map(({ prefix }) => prefix)).toEqual(['own.f1.1.']);
    },
  );

  test('a stop ends that one command alone', async () => {
    const { link, ended } = await allowed();
    link.tell(runFrame());
    link.tell(runFrame({ ch: 2, id: 'run0000000000002' }));
    await settle();
    link.tell({ t: 'stop', ch: 1 });
    await settle();
    expect(ended.map(({ prefix }) => prefix)).toEqual(['own.f1.1.run0000000000001']);
    expect(link.heard.filter(frame => frame.t === 'ended')).toMatchObject([{ ch: 1, signal: 'SIGTERM' }]);
  });

  test('says what still runs, and when it may not end it', async () => {
    const left = await allowed();
    left.state.left = 'ours';
    left.link.tell(runFrame());
    await settle();
    left.started[0]?.exit({ code: 0 });
    await settle();
    expect(left.link.heard.at(-1)).toMatchObject({ t: 'ended', code: 0, left: 'ours' });

    const theirs = await allowed();
    theirs.state.endsAll = false;
    theirs.link.tell(runFrame());
    await settle();
    theirs.link.tell({ t: 'stop', ch: 1 });
    await settle();
    await theirs.pass(1_000);
    expect(theirs.link.heard.at(-1)).toMatchObject({ t: 'ended', code: null, left: 'theirs' });
  });

  test('bounds: eight at once, 4 MiB of output and the rest counted, words judged here again', async () => {
    const { link, started } = await allowed();
    for (let ch = 1; ch <= MAX_COMMANDS + 1; ch += 1)
      link.tell(runFrame({ ch, id: `run00000000000${String(ch).padStart(2, '0')}` }));
    await settle();
    expect(started).toHaveLength(MAX_COMMANDS);
    expect(link.heard.filter(frame => frame.t === 'refused')).toMatchObject([{ ch: MAX_COMMANDS + 1 }]);
    started[0]?.say(1, new Uint8Array(COMMAND_OUTPUT_MAX_BYTES));
    started[0]?.say(1, new Uint8Array(7));
    started[0]?.exit({ code: 0 });
    await settle();
    expect(link.heard.at(-1)).toMatchObject({ t: 'ended', ch: 1, dropped: 7 });
    link.tell(runFrame({ ch: 20, id: 'run0000000000020', argv: ['a\0b'] }));
    await settle();
    expect(link.heard.at(-1)).toMatchObject({ t: 'refused', ch: 20, sentence: expect.stringContaining('zero byte') });
  });

  const PRINTED = 1_600_000;
  const printed = (frames: readonly CommandWorkerFrame[]): number =>
    frames.reduce((sum, frame) => sum + (frame.t === 'out' ? Buffer.from(frame.b64, 'base64').length : 0), 0);

  test('a slow link loses nothing: the end is told when all that was printed is on its way', async () => {
    const { link, started, pass } = await allowed();
    link.tell(runFrame());
    await settle();
    link.hold(true);
    started[0]?.say(1, new Uint8Array(PRINTED));
    started[0]?.exit({ code: 0 });
    for (let second = 0; second < 30; second += 1) await pass(1_000);
    expect(link.heard.some(frame => frame.t === 'ended')).toBe(false);
    link.hold(false);
    for (let second = 0; second < 3; second += 1) await pass(1_000);
    expect(printed(link.heard)).toBe(PRINTED);
    expect(link.heard.at(-1)).toMatchObject({ t: 'ended', code: 0, dropped: 0 });
  });

  test.each([
    ['stopped', { t: 'stop', ch: 1 }],
    ['ended with its yes', { t: 'over', ferret: 'f1' }],
  ] as const)(
    'a command that was %s is not waited for on a slow link: what is not sent any more is counted',
    async (_how, told) => {
      const { link, started, pass } = await allowed();
      link.tell(runFrame());
      await settle();
      link.hold(true);
      started[0]?.say(1, new Uint8Array(PRINTED));
      await settle();
      link.tell(told);
      await settle();
      // No second is waited for: the next look at the link is enough.
      await pass(20);
      link.hold(false);
      await settle();
      const end = link.heard.at(-1) as { t: string; dropped: number };
      expect(end.t).toBe('ended');
      expect(end.dropped).toBeGreaterThan(0);
      expect(printed(link.heard) + end.dropped).toBe(PRINTED);
    },
  );

  test('bytes that are no frame of this lane end it', async () => {
    const { link, server } = await allowed();
    link.tell(runFrame());
    await settle();
    link.raw.write(new TextEncoder().encode('{"t":"open"}\n'.repeat(40)));
    await settle();
    expect(server.running).toBe(0);
  });
});
