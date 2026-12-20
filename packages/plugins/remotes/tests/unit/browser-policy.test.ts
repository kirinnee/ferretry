import { expect, test } from 'bun:test';
import { serveBrowserChannels, type DriverChild } from '../../agent/drivers/browser/driver.ts';
import { ProxySwitch } from '../../agent/proxy/switch.ts';
import { FrameLink, WorkerFrameSchema, type HostFrame, type WorkerFrame } from '../../contract/index.ts';
import { pipePair } from '../support/pipe-pair.ts';

const LAUNCH = '{"v":1,"identity":"work"}';
const ON = {
  v: 2,
  state: 'configured',
  generation: 1,
  name: 'us1',
  scope: ['browsers'],
  onDown: 'stop',
  url: 'http://proxy.example:8080',
  credentials: { username: 'test-user', password: 'old-test-password' },
};
const flush = async () => {
  for (let n = 0; n < 15; n += 1) await Promise.resolve();
};
function rig(daemonGuard = true) {
  const proxy = new ProxySwitch(daemonGuard);
  const [near, far] = pipePair();
  const children: { written: string[]; signals: string[] }[] = [];
  serveBrowserChannels(
    {
      proxy,
      command: () => ['browser-worker'],
      after: () => () => undefined,
      say: () => undefined,
      spawn: () => {
        const ended = Promise.withResolvers<number | null>();
        const child = { written: [] as string[], signals: [] as string[] };
        children.push(child);
        return {
          output: (async function* () {})(),
          write: text => {
            child.written.push(text);
          },
          exited: ended.promise,
          kill: signal => {
            child.signals.push(signal);
            ended.resolve(0);
          },
        } satisfies DriverChild;
      },
    },
    far,
  );
  const host = new FrameLink<WorkerFrame, HostFrame>(near, WorkerFrameSchema);
  const heard: WorkerFrame[] = [];
  host.onFrame(frame => heard.push(frame));
  const open = (ch: number, kind: 'browser' | 'proxy', launch: string) => host.send({ t: 'open', ch, kind, launch });
  return { proxy, host, children, heard, open };
}

for (const trigger of ['changed', 'closed', 'not-approved', 'link-dropped'] as const)
  test(`${trigger} retires dependent browser channels through the production driver`, async () => {
    const w = rig();
    w.open(1, 'proxy', JSON.stringify(ON));
    w.open(2, 'browser', LAUNCH);
    w.open(3, 'browser', '{"v":1,"identity":"own","proxy":{"url":"http://own.example","bypass":[]}}');
    await flush();
    expect(w.children).toHaveLength(2);
    const inherited = w.children.find(child => JSON.parse(child.written[0]!).identity === 'work')!;
    const own = w.children.find(child => JSON.parse(child.written[0]!).identity === 'own')!;
    expect(JSON.parse(inherited.written[0]!).proxy.machine.generation).toBe(1);
    if (trigger === 'closed') w.host.send({ t: 'close', ch: 1 });
    else if (trigger === 'link-dropped') w.host.close();
    else
      w.open(
        4,
        'proxy',
        JSON.stringify(
          trigger === 'changed'
            ? { ...ON, generation: 2, credentials: { username: 'next', password: 'next-test-password' } }
            : {
                v: 2,
                state: 'not-approved',
                generation: 2,
                name: 'us1',
                scope: ['browsers'],
                blocked: 'Approve this worker in Settings › Proxies.',
              },
        ),
      );
    await flush();
    expect(inherited.signals).toEqual(['SIGTERM']);
    expect(own.signals).toEqual(trigger === 'link-dropped' ? ['SIGTERM'] : []);
    expect(w.proxy.current(1)).toBe(false);
    expect(JSON.stringify(await w.proxy.prepare(LAUNCH))).not.toContain('old-test-password');
    w.host.close();
  });

test('retiring a generation cancels a pending launch before the driver starts its program', async () => {
  const w = rig();
  w.open(1, 'proxy', JSON.stringify(ON));
  w.open(2, 'browser', LAUNCH);
  w.host.send({ t: 'close', ch: 1 });
  await flush();
  expect(w.children).toEqual([]);
  expect(w.heard).toContainEqual({ t: 'refused', ch: 2, sentence: expect.stringContaining('policy ended') });
  w.host.close();
});

test('a newly served link cannot inherit the previous link’s explicit off state', async () => {
  const proxy = new ProxySwitch();
  proxy.accept(JSON.stringify({ v: 2, state: 'off', generation: 1, scope: ['browsers'] }));
  const [near, far] = pipePair();
  serveBrowserChannels(
    {
      proxy,
      command: () => [],
      spawn: () => {
        throw new Error('must not start');
      },
      after: () => () => undefined,
      say: () => undefined,
    },
    far,
  );
  expect(await proxy.prepare(LAUNCH)).toHaveProperty('refused');
  near.close();
});

test('a current worker refuses inherited launches from a daemon without the v2 guard, including a v2-shaped stale policy', async () => {
  const w = rig(false);
  w.open(1, 'proxy', JSON.stringify(ON));
  w.open(2, 'browser', LAUNCH);
  w.open(3, 'browser', '{"v":1,"identity":"own","proxy":{"url":"http://own.example","bypass":[]}}');
  w.open(4, 'browser', '{"v":1,"identity":"direct","proxy":"direct"}');
  await flush();
  expect(w.heard.filter(frame => frame.t === 'refused')).toEqual([
    { t: 'refused', ch: 1, sentence: expect.stringContaining('Update this daemon') },
    { t: 'refused', ch: 2, sentence: expect.stringContaining('Update this daemon') },
  ]);
  expect(w.children).toHaveLength(2);
  w.host.close();
});
