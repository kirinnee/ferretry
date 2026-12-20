import { describe, expect, test } from 'bun:test';
import { type DriverChild, serveBrowserChannels } from '../../agent/drivers/browser/driver.ts';
import type { ProxySwitchPort } from '../../agent/proxy/switch.ts';
import { FrameLink, type HostFrame, type WorkerFrame, WorkerFrameSchema } from '../../contract/index.ts';
import { pipePair } from '../support/pipe-pair.ts';

const idle = (): DriverChild => ({
  output: (async function* () {})(),
  write: () => undefined,
  exited: new Promise(() => undefined),
  kill: () => undefined,
});

function rig(proxy?: ProxySwitchPort, spawn?: () => DriverChild) {
  const [daemonEnd, workerEnd] = pipePair();
  const written: string[] = [];
  const stop = serveBrowserChannels(
    {
      command: () => ['/bin/fyd-browser-worker', '--host'],
      spawn: spawn ?? (() => ({ ...idle(), write: text => void written.push(text) })),
      after: () => () => undefined,
      say: () => undefined,
      ...(proxy === undefined ? {} : { proxy }),
    },
    workerEnd,
  );
  const host = new FrameLink<WorkerFrame, HostFrame>(daemonEnd, WorkerFrameSchema);
  const heard: WorkerFrame[] = [];
  host.onFrame(frame => heard.push(frame));
  return { host, heard, written, stop };
}

const tick = async (): Promise<void> => await new Promise(resolve => setTimeout(resolve, 5));
const openProxy = (ch: number, launch = '{}'): HostFrame => ({ t: 'open', ch, kind: 'proxy', launch });
const openBrowser = (ch: number, launch = '{"v":1}'): HostFrame => ({ t: 'open', ch, kind: 'browser', launch });

function fakeSwitch() {
  const log: string[] = [];
  const release = (): void => void log.push('released');
  const port: ProxySwitchPort = {
    accept: text => {
      log.push(`accept ${text}`);
      return text === 'bad' ? { ok: false, sentence: 'unreadable' } : { ok: true, release: () => release() };
    },
    prepare: async launch => (launch.includes('stop') ? { refused: 'proxy down' } : { launch: `${launch}+proxy` }),
  };
  return { port, log };
}

describe('the worker driver’s proxy channel', () => {
  test('a browser program that cannot start is refused in one sentence, and one whose pipe breaks still ends its channel', async () => {
    const broken = rig(undefined, () => {
      throw new Error('spawn failed');
    });
    broken.host.send(openBrowser(1));
    await tick();
    expect(broken.heard).toEqual([
      { t: 'refused', ch: 1, sentence: 'This machine could not start its browser program.' },
    ]);

    const torn = rig(undefined, () => ({
      ...idle(),
      output: (async function* () {
        yield 'last words\n';
        throw new Error('pipe closed');
      })(),
      exited: Promise.resolve(1),
    }));
    torn.host.send(openBrowser(1));
    await tick();
    expect(torn.heard.slice(-2)).toEqual([
      { t: 'data', ch: 1, text: 'last words\n' },
      { t: 'ended', ch: 1, code: 1 },
    ]);
  });

  test('holds the switch while the channel is open and lets it go when the daemon closes it', async () => {
    const s = fakeSwitch();
    const r = rig(s.port);
    r.host.send(openProxy(1, 'on'));
    await tick();
    expect(r.heard).toEqual([{ t: 'opened', ch: 1 }]);
    r.host.send({ t: 'data', ch: 1, text: 'ignored' });
    r.host.send(openProxy(1, 'again'));
    await tick();
    expect(s.log).toEqual(['accept on']);
    r.host.send({ t: 'close', ch: 1 });
    await tick();
    expect(s.log).toEqual(['accept on', 'released']);
    expect(r.heard.at(-1)).toEqual({ t: 'ended', ch: 1, code: 0 });
  });

  test('refuses a switch it cannot read, and every switch on a worker that has none', async () => {
    const s = fakeSwitch();
    const r = rig(s.port);
    r.host.send(openProxy(1, 'bad'));
    await tick();
    expect(r.heard).toEqual([{ t: 'refused', ch: 1, sentence: 'unreadable' }]);
    const none = rig();
    none.host.send(openProxy(1));
    await tick();
    expect(none.heard).toEqual([{ t: 'refused', ch: 1, sentence: 'This machine has no proxy switch.' }]);
  });

  test('the link ending lets the switch go', async () => {
    const s = fakeSwitch();
    const r = rig(s.port);
    r.host.send(openProxy(1, 'on'));
    await tick();
    r.stop();
    await tick();
    expect(s.log).toEqual(['accept on', 'released']);
  });

  test('a browser launch is given the machine proxy before its program starts, or refused with the proxy’s sentence', async () => {
    const s = fakeSwitch();
    const r = rig(s.port);
    r.host.send(openBrowser(1, '{"v":1}'));
    r.host.send(openBrowser(2, '{"stop":1}'));
    await tick();
    expect(r.written).toEqual(['{"v":1}+proxy\n']);
    expect(r.heard).toContainEqual({ t: 'opened', ch: 1 });
    expect(r.heard).toContainEqual({ t: 'refused', ch: 2, sentence: 'proxy down' });
  });

  test('a close that arrives while the proxy is being asked ends that open without starting anything', async () => {
    let answer!: (value: { launch: string }) => void;
    const port: ProxySwitchPort = {
      accept: () => ({ ok: true, release: () => undefined }),
      prepare: async () => await new Promise(resolve => (answer = resolve)),
    };
    const r = rig(port);
    r.host.send(openBrowser(1));
    r.host.send(openBrowser(1));
    await tick();
    r.host.send({ t: 'close', ch: 1 });
    await tick();
    answer({ launch: '{}' });
    await tick();
    expect(r.written).toEqual([]);
    expect(r.heard.filter(frame => frame.t === 'opened')).toEqual([]);
  });

  test('a link that ended while the proxy was being asked starts nothing', async () => {
    let answer!: (value: { launch: string }) => void;
    const port: ProxySwitchPort = {
      accept: () => ({ ok: true, release: () => undefined }),
      prepare: async () => await new Promise(resolve => (answer = resolve)),
    };
    const r = rig(port);
    r.host.send(openBrowser(1));
    await tick();
    r.stop();
    await tick();
    answer({ launch: '{}' });
    await tick();
    expect(r.written).toEqual([]);
  });
});
