import { describe, expect, test } from 'bun:test';
import { advertise } from '../../agent/advertise.ts';
import { type DriverChild, serveBrowserChannels, STOP_GRACE_MS } from '../../agent/drivers/browser/driver.ts';
import { BROWSER_PROGRAM, browserCommand, HOST_FLAG } from '../../agent/drivers/browser/program.ts';
import { openLink, type LinkPorts } from '../../agent/link.ts';
import { linkPipe } from '../../agent/pipe.ts';
import { FrameLink, type HostFrame, type WorkerFrame, WorkerFrameSchema } from '../../contract/index.ts';
import { pipePair } from '../support/pipe-pair.ts';

function fakeProgram(onSignal: (signal: string, child: ReturnType<typeof fakeProgram>) => void = (_s, c) => c.exit(0)) {
  const queue: string[] = [];
  let wake: (() => void) | undefined;
  let over = false;
  let settle!: (code: number | null) => void;
  const exited = new Promise<number | null>(resolve => {
    settle = resolve;
  });
  const program = {
    written: [] as string[],
    signals: [] as string[],
    say: (text: string) => {
      queue.push(text);
      wake?.();
    },
    exit: (code: number | null) => {
      over = true;
      wake?.();
      settle(code);
    },
    child: {
      output: {
        async *[Symbol.asyncIterator]() {
          for (;;) {
            const next = queue.shift();
            if (next !== undefined) yield next;
            else if (over) return;
            else await new Promise<void>(resolve => (wake = resolve));
          }
        },
      },
      write: (text: string) => void program.written.push(text),
      exited,
      kill: (signal: 'SIGTERM' | 'SIGKILL') => {
        program.signals.push(signal);
        onSignal(signal, program);
      },
    } satisfies DriverChild,
  };
  return program;
}

function rig(options: { command?: readonly string[] | string; stubborn?: boolean } = {}) {
  const [daemonEnd, workerEnd] = pipePair();
  const spawned: (readonly string[])[] = [];
  const programs: ReturnType<typeof fakeProgram>[] = [];
  const timers: { delayMs: number; run: () => void; live: boolean }[] = [];
  const said: string[] = [];
  const stop = serveBrowserChannels(
    {
      command: () => options.command ?? ['/bin/fyd-browser-worker', HOST_FLAG],
      spawn: command => {
        spawned.push(command);
        const program = fakeProgram(
          options.stubborn === true ? (signal, c) => signal === 'SIGKILL' && c.exit(null) : undefined,
        );
        programs.push(program);
        return program.child;
      },
      after: (delayMs, run) => {
        const timer = { delayMs, run, live: true };
        timers.push(timer);
        return () => {
          timer.live = false;
        };
      },
      say: line => void said.push(line),
    },
    workerEnd,
  );
  const daemon = new FrameLink<WorkerFrame, HostFrame>(daemonEnd, WorkerFrameSchema);
  const heard: WorkerFrame[] = [];
  daemon.onFrame(frame => heard.push(frame));
  const host = daemon;
  return { host, heard, spawned, programs, timers, said, stop, daemonEnd };
}

const open = (ch: number, launch = '{"v":1}'): HostFrame => ({ t: 'open', ch, kind: 'browser', launch });
const tick = async (): Promise<void> => await new Promise(resolve => setTimeout(resolve, 5));

describe('the worker’s browser driver', () => {
  test('starts the one browser program with no argument from the daemon, hands it the launch on stdin, and carries its lines', async () => {
    const r = rig();
    r.host.send(open(1, '{"v":1,"proxy":"secret-bearing"}'));
    await tick();
    expect(r.spawned).toEqual([['/bin/fyd-browser-worker', '--host']]);
    expect(r.programs[0]?.written).toEqual(['{"v":1,"proxy":"secret-bearing"}\n']);
    expect(r.heard).toEqual([{ t: 'opened', ch: 1 }]);

    r.programs[0]?.say('{"type":"ready"}\n');
    r.host.send({ t: 'data', ch: 1, text: '{"id":1}\n' });
    await tick();
    expect(r.heard.at(-1)).toEqual({ t: 'data', ch: 1, text: '{"type":"ready"}\n' });
    expect(r.programs[0]?.written.at(-1)).toBe('{"id":1}\n');

    r.programs[0]?.say('last words\n');
    r.programs[0]?.exit(3);
    await tick();
    expect(r.heard.slice(-2)).toEqual([
      { t: 'data', ch: 1, text: 'last words\n' },
      { t: 'ended', ch: 1, code: 3 },
    ]);
  });

  test('refuses with one sentence when the machine has no program, when it cannot start, and past eight browsers', async () => {
    const none = rig({ command: 'fyd-browser-worker is not installed here.' });
    none.host.send(open(1));
    await tick();
    expect(none.heard).toEqual([{ t: 'refused', ch: 1, sentence: 'fyd-browser-worker is not installed here.' }]);
    expect(none.spawned).toEqual([]);

    const many = rig();
    for (let ch = 1; ch <= 9; ch += 1) many.host.send(open(ch));
    await tick();
    expect(many.heard.filter(frame => frame.t === 'opened')).toHaveLength(8);
    expect(many.heard.at(-1)).toMatchObject({ t: 'refused', ch: 9 });
    many.host.send(open(1));
    await tick();
    expect(many.heard.at(-1)).toMatchObject({ t: 'refused', ch: 1 });
  });

  test('asking a channel to close stops its program, killing it only if it will not go, and ignores a channel it does not know', async () => {
    const r = rig({ stubborn: true });
    r.host.send(open(1));
    r.host.send({ t: 'close', ch: 7 });
    r.host.send({ t: 'data', ch: 7, text: 'x' });
    r.host.send({ t: 'close', ch: 1 });
    await tick();
    expect(r.programs[0]?.signals).toEqual(['SIGTERM']);
    expect(r.timers.find(timer => timer.live)?.delayMs).toBe(STOP_GRACE_MS);
    r.timers.find(timer => timer.live)?.run();
    expect(r.programs[0]?.signals).toEqual(['SIGTERM', 'SIGKILL']);
  });

  test('the link ending stops every program, and so does serving being stopped', async () => {
    const r = rig();
    r.host.send(open(1));
    r.host.send(open(2));
    await tick();
    r.daemonEnd.close();
    await tick();
    expect(r.programs.map(program => program.signals)).toEqual([['SIGTERM'], ['SIGTERM']]);
    expect(r.said[0]).toContain('stopping 2 browser');

    const s = rig();
    s.host.send(open(1));
    await tick();
    s.stop();
    expect(s.programs[0]?.signals).toEqual(['SIGTERM']);
  });
});

describe('where the browser program is', () => {
  const search = (over: Partial<Parameters<typeof browserCommand>[0]> = {}) => ({
    environment: {},
    executable: '/opt/fy/fyw',
    exists: () => false,
    which: () => undefined,
    ...over,
  });
  test('a named program wins and is never searched past; then the one beside fyw; then the PATH; else one sentence', () => {
    expect(browserCommand(search({ environment: { FYW_BROWSER_PROGRAM: '/x/w' }, exists: p => p === '/x/w' }))).toEqual(
      ['/x/w', HOST_FLAG],
    );
    expect(browserCommand(search({ environment: { FYW_BROWSER_PROGRAM: '/x/w' }, exists: () => false }))).toContain(
      'which is not there',
    );
    expect(browserCommand(search({ exists: p => p === `/opt/fy/${BROWSER_PROGRAM}` }))).toEqual([
      `/opt/fy/${BROWSER_PROGRAM}`,
      HOST_FLAG,
    ]);
    expect(browserCommand(search({ which: () => '/usr/bin/fyd-browser-worker' }))).toEqual([
      '/usr/bin/fyd-browser-worker',
      HOST_FLAG,
    ]);
    expect(browserCommand(search())).toContain('is not installed beside fyw');
  });
});

describe('the hello offers a browser only where one can run', () => {
  const ports = (refusal: string | undefined, said: string[]) => ({
    requested: ['browser', 'ios'] as const,
    appleCounts: async () => ({ counts: { ios: 1 } }),
    androidCount: async () => ({ count: 0 }),
    browserRefusal: () => refusal,
    say: (line: string) => void said.push(line),
  });
  test('offers it with a program, and leaves it out with one line saying why without', async () => {
    const said: string[] = [];
    expect((await advertise(ports(undefined, said))).offers).toEqual(['browser', 'ios']);
    expect((await advertise(ports('no program', said))).offers).toEqual(['ios']);
    expect(said).toEqual(['Not offering browser: no program']);
  });
});

describe('a link’s bytes as a pipe', () => {
  test('writes in session-sized pieces, hears what the daemon sends, and tells its users when the link is over', () => {
    const sent: number[] = [];
    const pipe = linkPipe({
      send: bytes => void sent.push(bytes.length),
      leave: () => void sent.push(-1),
      queued: () => 0,
      after: () => () => undefined,
    });
    const heard: number[] = [];
    let ended = 0;
    pipe.pipe.onData(chunk => void heard.push(chunk.length));
    pipe.pipe.onClose(() => {
      ended += 1;
    });
    // One session frame a write: the caller takes the rest from the answer.
    expect(pipe.pipe.write(new Uint8Array(70 * 1024))).toBe(32768);
    expect(pipe.pipe.write(new Uint8Array(70 * 1024 - 32768))).toBe(32768);
    expect(pipe.pipe.write(new Uint8Array(6144))).toBe(6144);
    expect(sent).toEqual([32768, 32768, 6144]);
    pipe.feed(new Uint8Array(5));
    pipe.pipe.close();
    expect(sent.at(-1)).toBe(-1);
    pipe.end();
    pipe.end();
    expect(ended).toBe(1);
    expect(pipe.pipe.write(new Uint8Array(1))).toBe(0);
    pipe.feed(new Uint8Array(5));
    expect(heard).toEqual([5]);
  });

  test('the link hands binary frames to the pipe once welcomed, and sends bytes up', () => {
    const sent: (string | Uint8Array)[] = [];
    const heard: number[] = [];
    let listeners!: Parameters<LinkPorts['transport']['socket']>[1];
    const link = openLink({
      transport: {
        socket: (_path, given) => {
          listeners = given;
          return { send: frame => void sent.push(frame), close: () => undefined };
        },
      },
      name: 'box',
      offers: ['browser'],
      now: () => 0,
      after: () => () => undefined,
      onBinary: bytes => void heard.push(bytes.length),
    });
    listeners.onFrame(new Uint8Array(4));
    listeners.onFrame(JSON.stringify({ t: 'welcome', protocol: 'ferretry-remotes/1', worker: 'w' }));
    listeners.onFrame(new Uint8Array(3));
    link.send(new Uint8Array([9]));
    expect(heard).toEqual([3]);
    expect(sent.at(-1)).toEqual(new Uint8Array([9]));
  });
});

test('a replacement link cannot start an identity whose earlier program is still stopping', async () => {
  // Arrange: the live-process table belongs to the worker, across both links.
  const identities = new Map<string, DriverChild>();
  const child = fakeProgram(() => {});
  let spawns = 0;
  const ports = {
    identities,
    command: () => ['/bin/host'],
    spawn: () => {
      spawns++;
      return child.child;
    },
    after: () => () => {},
    say: () => {},
  };
  const [firstDaemon, firstWorker] = pipePair();
  serveBrowserChannels(ports, firstWorker);
  const first = new FrameLink<WorkerFrame, HostFrame>(firstDaemon, WorkerFrameSchema);
  first.send(open(1, '{"identity":"agent"}'));
  first.close();
  const [nextDaemon, nextWorker] = pipePair();
  serveBrowserChannels(ports, nextWorker);
  const next = new FrameLink<WorkerFrame, HostFrame>(nextDaemon, WorkerFrameSchema);
  const heard: WorkerFrame[] = [];
  next.onFrame(frame => heard.push(frame));
  // Act + assert
  next.send(open(1, '{"identity":"agent"}'));
  expect(heard.at(-1)).toMatchObject({ t: 'refused', sentence: expect.stringContaining('still stopping') });
  expect(spawns).toBe(1);
  child.exit(0);
  await tick();
  next.send(open(2, '{"identity":"agent"}'));
  expect(spawns).toBe(2);
  next.close();
});

test('live programs from a lost link still count toward the worker channel cap', () => {
  // Arrange
  const child = fakeProgram(() => {});
  const identities = new Map(Array.from({ length: 8 }, (_, index) => [`old-${index}`, child.child]));
  const [daemon, worker] = pipePair();
  const close = serveBrowserChannels(
    {
      identities,
      command: () => ['/bin/host'],
      spawn: () => {
        throw new Error('must not spawn beyond the cap');
      },
      after: () => () => {},
      say: () => {},
    },
    worker,
  );
  const frames = new FrameLink<WorkerFrame, HostFrame>(daemon, WorkerFrameSchema);
  const heard: WorkerFrame[] = [];
  frames.onFrame(frame => heard.push(frame));
  // Act
  frames.send(open(1, '{"identity":"new"}'));
  // Assert
  expect(heard).toEqual([
    { t: 'refused', ch: 1, sentence: 'This machine is already running as many browsers as it may.' },
  ]);
  close();
  child.exit(0);
});
