import { describe, expect, test } from 'bun:test';
import { REST_MAX_CHARS } from '../../../agent/drivers/browser/outgoing.ts';
import { type PageChild, type PagePorts, PageServer, pageCommand } from '../../../agent/drivers/browser/pages.ts';
import { FrameLink } from '../../../contract/index.ts';
import {
  MAX_PAGE_BROWSERS,
  PAGE_OPENS_WITHIN_MS,
  type PageHostFrame,
  type PageWorkerFrame,
  PageWorkerFrameSchema,
} from '../../../contract/page-wire.ts';
import { commandWorker, settle, yesFrame } from '../../support/command-worker.ts';
import { pipePair } from '../../support/pipe-pair.ts';

const LIST = '{"type":"list","list":"under-a-yes"}\n';

/** The worker's end of the pages lane over paper: the grants are the real ones, the programs and folders this file's. */
function world(over: Partial<PagePorts> = {}) {
  const base = commandWorker();
  const commands = base.link();
  const order: string[] = [];
  const children: {
    place: { folder: string; mark: string };
    command: readonly string[];
    written: string[];
    say: (text: string) => void;
    exit: (code: number | null) => void;
    group: number;
    onGroup: (group: number) => void;
  }[] = [];
  const timers: { ms: number; run: () => void; live: boolean }[] = [];
  const state = { named: false, removes: true, ends: true, start: true, breaks: false };
  let folders = 0;
  const ports: PagePorts = {
    command: () => ['/bin/fyd-browser-worker', '--host', 'under-a-yes'],
    start: async (command, place, onGroup) => {
      if (!state.start) return undefined;
      let wake = (): void => undefined;
      const waiting: string[] = [];
      let over = false;
      let exited = (_code: number | null): void => undefined;
      const exit = new Promise<number | null>(done => {
        exited = done;
      });
      const group = 500 + children.length;
      const one = {
        place,
        command,
        written: [] as string[],
        say: (text: string) => {
          waiting.push(text);
          wake();
        },
        exit: (code: number | null) => {
          over = true;
          wake();
          exited(code);
        },
        group,
        onGroup,
      };
      children.push(one);
      const child: PageChild = {
        group,
        exited: exit,
        write: text => void one.written.push(text),
        output: (async function* () {
          for (;;) {
            const next = waiting.shift();
            if (next !== undefined) yield next;
            else if (over) return;
            else
              await new Promise<void>(done => {
                wake = done;
              });
          }
        })(),
      };
      return child;
    },
    folder: async () => {
      folders += 1;
      return `/state/pages/own/${folders}`;
    },
    remove: async folder => {
      order.push(`remove ${folder}`);
      return state.removes;
    },
    named: () => state.named,
    processes: {
      end: async (mark, groups) => {
        order.push(`end ${[...groups].sort().join(',')}`);
        if (state.breaks) throw new Error('no such call');
        // What can not be ended goes on, and still holds its pipe.
        for (const child of children) if (state.ends && child.place.mark === mark) child.exit(null);
        return state.ends;
      },
      hold: () => undefined,
    },
    after: (ms, run) => {
      const timer = { ms, run, live: true };
      timers.push(timer);
      return () => {
        timer.live = false;
      };
    },
    now: () => 0,
    say: line => void base.said.push(line),
    ...over,
  };
  const server = new PageServer(ports, base.server);
  const [daemonEnd, workerEnd] = pipePair();
  const heard: PageWorkerFrame[] = [];
  const frames = new FrameLink<PageWorkerFrame, PageHostFrame>(daemonEnd, PageWorkerFrameSchema);
  let linkOver = false;
  frames.onFrame(frame => heard.push(frame));
  frames.onEnd(() => {
    linkOver = true;
  });
  const stop = server.serve(workerEnd);
  const allow = async (ferret = 'f1', allows: ('run' | 'page')[] = ['run', 'page']) => {
    commands.tell(yesFrame(ferret, 60, allows));
    await settle();
  };
  const open = async (change: Partial<Extract<PageHostFrame, { t: 'open' }>> = {}) => {
    frames.send({
      t: 'open',
      ch: 1,
      id: 'page0000000001',
      ferret: 'f1',
      view: { width: 900, height: 700 },
      prefix: 'p-',
      ...change,
    });
    await settle();
  };
  const ready = async (at = 0) => {
    children[at]?.say(LIST);
    await settle();
    children[at]?.say('{"type":"ready"}\n{"event":1}\n');
    await settle();
  };
  let took = 0;
  const take = (chars: number): void => {
    took += chars;
    frames.send({ t: 'took', ch: 1, chars });
  };
  const late = async (ms: number) => {
    for (const timer of timers.filter(each => each.live && each.ms <= ms)) timer.run();
    await settle();
  };
  return {
    ...base,
    commands,
    server: base.server,
    pages: server,
    ports,
    frames,
    daemonEnd,
    heard,
    linkOver: () => linkOver,
    order,
    children,
    state,
    stop,
    allow,
    open,
    ready,
    take,
    taken: () => took,
    late,
    live: () => timers.filter(each => each.live).length,
  };
}
const last = (heard: readonly PageWorkerFrame[]) => heard.at(-1);

describe('who may open a browser there', () => {
  test('no yes, a yes for commands alone, and another ferret: nothing starts', async () => {
    const it = world();
    await it.open();
    await it.allow('f1', ['run']);
    await it.open({ ch: 2 });
    await it.allow();
    await it.open({ ch: 3, ferret: 'f2' });
    expect(it.heard.map(frame => frame.t)).toEqual(['refused', 'refused', 'refused']);
    expect(it.heard[1]).toMatchObject({ sentence: expect.stringContaining('does not cover web pages') });
    expect([it.children, it.order]).toEqual([[], []]);
  });

  test('an opening that names a profile, a proxy or a path ends the link', async () => {
    for (const more of [{ identity: 'work' }, { proxy: 'http://x' }, { folder: '/home' }, { mode: 'window' }]) {
      const it = world();
      await it.allow();
      await it.open(more as never);
      expect(it.linkOver()).toBe(true);
      expect(it.children).toEqual([]);
    }
  });

  test('no program there, too many, a second for one yes, and one id twice', async () => {
    const none = world({ command: () => 'There is no browser program there.' });
    await none.allow();
    await none.open();
    expect(last(none.heard)).toMatchObject({ t: 'refused', sentence: 'There is no browser program there.' });

    const it = world();
    for (let n = 1; n <= MAX_PAGE_BROWSERS + 1; n += 1) await it.allow(`f${n}`);
    for (let n = 1; n <= MAX_PAGE_BROWSERS; n += 1) await it.open({ ch: n, id: `page000000000${n}`, ferret: `f${n}` });
    await it.open({ ch: 90, id: 'page0000000090', ferret: 'f1' });
    expect(last(it.heard)).toMatchObject({
      t: 'refused',
      ch: 90,
      sentence: expect.stringContaining('runs there already'),
    });
    await it.open({ ch: 91, id: 'page0000000091', ferret: `f${MAX_PAGE_BROWSERS + 1}` });
    expect(last(it.heard)).toMatchObject({
      t: 'refused',
      ch: 91,
      sentence: expect.stringContaining('browsers run there'),
    });
    it.frames.send({ t: 'close', ch: 1 });
    await settle();
    await it.open({ ch: 92, id: 'page0000000001' });
    expect(last(it.heard)).toMatchObject({ t: 'refused', ch: 92, sentence: expect.stringContaining('sent before') });
  });
});

describe('a browser that opens', () => {
  test('the launch goes only to a program that said its list, and it is open once a page has answered', async () => {
    const it = world();
    await it.allow();
    await it.open();
    const [child] = it.children;
    expect(child?.written).toEqual([]);
    child?.say(LIST.slice(0, 9));
    child?.say(LIST.slice(9));
    await settle();
    expect(child?.written).toEqual(['{"view":{"width":900,"height":700},"prefix":"p-"}\n']);
    expect(it.heard).toEqual([]);
    child?.say('{"type":"ready"}\n{"event":1}\n');
    await settle();
    it.frames.send({ t: 'data', ch: 1, text: '{"id":1}\n' });
    child?.say('{"id":1,"ok":true}\n');
    await settle();
    expect(it.heard).toEqual([
      { t: 'opened', ch: 1 },
      { t: 'data', ch: 1, text: '{"type":"ready"}\n{"event":1}\n' },
      { t: 'data', ch: 1, text: '{"id":1,"ok":true}\n' },
    ]);
    expect(child?.written.at(-1)).toBe('{"id":1}\n');
    expect(it.live()).toBe(0);
  });

  test('an older program, a silent one, one that says why not, one that ends, and one that never answers', async () => {
    const cases: [string, (it: ReturnType<typeof world>) => Promise<void>, string][] = [
      ['older', async it => it.children[0]?.say('{"type":"ready"}\n'), 'older than its worker'],
      ['no lines', async it => it.children[0]?.say('what?\n'), 'older than its worker'],
      ['silent', async it => await it.late(20_000), 'older than its worker'],
      [
        'says why',
        async it =>
          it.children[0]?.say(`${LIST}{"type":"fatal","error":"Chrome does not run as root.","why":"root"}\n`),
        'Chrome does not run as root.',
      ],
      [
        'ends',
        async it => {
          it.children[0]?.say(LIST);
          it.children[0]?.exit(1);
        },
        'ended while it opened',
      ],
      [
        'never answers',
        async it => {
          it.children[0]?.say(LIST);
          await settle();
          await it.late(PAGE_OPENS_WITHIN_MS);
        },
        'did not open in time',
      ],
    ];
    for (const [name, then, sentence] of cases) {
      const it = world();
      await it.allow();
      await it.open();
      await then(it);
      await settle();
      expect([name, last(it.heard)]).toEqual([
        name,
        { t: 'refused', ch: 1, sentence: expect.stringContaining(sentence) },
      ]);
      expect(it.order).toEqual(['end 500', 'remove /state/pages/own/1']);
      if (['older', 'no lines', 'silent'].includes(name)) expect(it.children[0]?.written).toEqual([]);
    }
  });

  test('a program that does not start leaves no folder', async () => {
    const it = world();
    it.state.start = false;
    await it.allow();
    await it.open();
    expect(last(it.heard)).toMatchObject({ t: 'refused', sentence: expect.stringContaining('did not start') });
    expect(it.order).toEqual(['remove /state/pages/own/1']);
  });
});

describe('every end: the processes first, then the folder, then it is told', () => {
  const opened = async () => {
    const it = world();
    await it.allow();
    await it.open();
    await it.ready();
    it.children[0]?.onGroup(700);
    it.order.length = 0;
    return it;
  };
  const GONE = ['end 500,700', 'remove /state/pages/own/1'];

  test('closed, its time over, a yes for less, a lost link, and the program itself', async () => {
    const ways: [string, (it: Awaited<ReturnType<typeof opened>>) => Promise<unknown> | unknown][] = [
      ['closed', it => it.frames.send({ t: 'close', ch: 1 })],
      ['time', it => it.pass(61 * 60_000)],
      ['less', it => it.allow('f1', ['run'])],
      ['link', it => it.stop()],
      ['itself', it => it.children[0]?.exit(0)],
    ];
    for (const [name, how] of ways) {
      const it = await opened();
      await how(it);
      await settle();
      await settle();
      expect([name, it.order]).toEqual([name, GONE]);
      if (name !== 'link') expect([name, last(it.heard)?.t]).toEqual([name, 'ended']);
      // The same yes opens another one, where there still is one.
      if (name === 'closed' || name === 'itself') {
        await it.open({ ch: 2, id: 'page0000000002' });
        expect(it.children).toHaveLength(2);
      }
    }
  });

  test('what is left is said, to the person and in the log, and never ended by its name alone', async () => {
    const still = await opened();
    still.state.named = true;
    still.frames.send({ t: 'close', ch: 1 });
    await settle();
    expect(last(still.heard)).toMatchObject({ t: 'ended', sentence: expect.stringContaining('still running') });
    expect(still.order).toEqual(GONE);

    const kept = await opened();
    kept.state.removes = false;
    kept.frames.send({ t: 'close', ch: 1 });
    await settle();
    expect(last(kept.heard)).toMatchObject({ t: 'ended', sentence: expect.stringContaining('sign-ins') });
    expect(kept.said.join()).toContain('could not be taken away');
  });

  test('an end that comes before the program stands, and one before its group is known, ends it all the same', async () => {
    let started = (): void => undefined;
    const waits = new Promise<void>(done => {
      started = done;
    });
    const early = world();
    const slow = { ...early.ports, folder: async () => await waits.then(() => '/state/pages/own/9') };
    const [daemonEnd, workerEnd] = pipePair();
    const frames = new FrameLink<PageWorkerFrame, PageHostFrame>(daemonEnd, PageWorkerFrameSchema);
    const heard: PageWorkerFrame[] = [];
    frames.onFrame(frame => heard.push(frame));
    new PageServer(slow, early.server).serve(workerEnd);
    await early.allow();
    frames.send({
      t: 'open',
      ch: 1,
      id: 'page0000000009',
      ferret: 'f1',
      view: { width: 900, height: 700 },
      prefix: 'p-',
    });
    await settle();
    await early.allow('f1', ['run']);
    started();
    await settle();
    expect(early.children).toEqual([]);
    expect(heard).toEqual([{ t: 'refused', ch: 1, sentence: expect.any(String) }]);

    const it = world();
    await it.allow();
    await it.open();
    it.frames.send({ t: 'close', ch: 1 });
    await settle();
    expect(last(it.heard)).toMatchObject({ t: 'refused', sentence: expect.stringContaining('ended while it opened') });
    expect(it.order).toEqual(['end 500', 'remove /state/pages/own/1']);
  });

  test('what still writes after its end was told is let go, and the link stays', async () => {
    const it = await opened();
    it.state.ends = false;
    it.frames.send({ t: 'close', ch: 1 });
    await settle();
    expect(last(it.heard)).toMatchObject({ t: 'ended', sentence: expect.stringContaining('still running') });
    const heard = it.heard.length;
    it.children[0]?.say('{"event":2}\n');
    await settle();
    expect(it.heard).toHaveLength(heard);
    expect(it.linkOver()).toBe(false);
  });

  test('a folder that can not be made refuses this one, and the link stays', async () => {
    const it = world({
      folder: async () => {
        throw new Error('the disk is full');
      },
    });
    await it.allow();
    await it.open();
    expect(last(it.heard)).toMatchObject({ t: 'refused', sentence: expect.stringContaining('did not start') });
    expect(it.said.join()).toContain('the disk is full');
    expect([it.linkOver(), it.children, it.order]).toEqual([false, [], []]);
  });

  test('more than may ever wait closes that page alone, with its reason', async () => {
    const it = await opened();
    it.children[0]?.say('x'.repeat(REST_MAX_CHARS + 1));
    await settle();
    await settle();
    expect(last(it.heard)).toMatchObject({ t: 'ended', sentence: expect.stringContaining('more than this link') });
    expect([it.linkOver(), it.order]).toEqual([false, GONE]);
    expect(it.said.join()).toContain('more than this link');
    await it.open({ ch: 2, id: 'page0000000002' });
    expect(it.children).toHaveLength(2);
  });

  test('what it said last arrives before its end is told, however slow the link', async () => {
    const it = await opened();
    const text = `${'y'.repeat(100_000)}\n`;
    it.children[0]?.say(text);
    it.children[0]?.exit(0);
    for (let turn = 0; turn < 200 && last(it.heard)?.t !== 'ended'; turn += 1) {
      const all = it.heard.flatMap(frame => (frame.t === 'data' ? [frame.text.length] : []));
      const chars = all.reduce((sum, one) => sum + one, 0) - it.taken();
      if (chars > 0) it.take(Math.min(chars, 8_192));
      await settle();
    }
    expect(it.heard.flatMap(frame => (frame.t === 'data' ? [frame.text] : [])).join('')).toEndWith(text);
    expect(last(it.heard)).toEqual({ t: 'ended', ch: 1, code: 0 });
  });

  test('a fault of ours ends the link and not the worker', async () => {
    const it = await opened();
    it.state.breaks = true;
    it.frames.send({ t: 'close', ch: 1 });
    await settle();
    expect(it.linkOver()).toBe(true);
    expect(it.said.join()).toContain('Something went wrong');
  });
});

describe('the one try before anybody is asked', () => {
  const tried = async (then: (it: ReturnType<typeof world>) => void, over: Partial<PagePorts> = {}) => {
    const it = world(over);
    const answer = it.pages.tried('own.try.');
    await settle();
    then(it);
    return { word: await answer, it };
  };
  test('it says nothing where pages open, and its own word where not; nothing of it stays', async () => {
    const opens = await tried(it => it.children[0]?.say(`${LIST}{"type":"ready"}\n`));
    expect(opens.word).toBeUndefined();
    expect(opens.it.order).toEqual(['end 500', 'remove /state/pages/own/1']);
    const root = await tried(it => it.children[0]?.say(`${LIST}{"type":"fatal","error":"x","why":"root"}\n`));
    expect(root.word).toBe('nopageroot');
    const odd = await tried(it => it.children[0]?.say(`${LIST}{"type":"fatal","error":"x","why":"<b>"}\n`));
    expect(odd.word).toBe('nopage');
    const older = await tried(it => it.children[0]?.say('{"type":"ready"}\n'));
    expect(older.word).toBe('nopageupdate');
    const full = async (): Promise<string> => {
      throw new Error('EACCES: /tmp');
    };
    // One that breaks says why in the log and no in the hello, never nothing.
    const broke = await tried(() => undefined, { folder: full });
    expect(broke.word).toBe('nopage');
    expect(broke.it.said.join()).toContain('EACCES: /tmp');
    expect((await tried(() => undefined, { command: () => 'none' })).word).toBe('nopageprogram');
    expect((await tried(() => undefined, { start: async () => undefined })).word).toBe('nopageprogram');
  });
});

test('the program is started as a host for a page under a yes, whatever way it was found', () => {
  expect(pageCommand(['/opt/fyd-browser-worker', '--host'])).toEqual([
    '/opt/fyd-browser-worker',
    '--host',
    'under-a-yes',
  ]);
  expect(pageCommand('There is none.')).toBe('There is none.');
});
