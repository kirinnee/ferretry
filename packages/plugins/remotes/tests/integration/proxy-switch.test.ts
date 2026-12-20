/**
 * THE WORKER PROXY SWITCH OVER A REAL LINK: a real kernel session, the real link, registry and channel hub on the daemon's side
 * (the daemon opens a `proxy` channel the way Proxies' pusher does), and the worker's real driver and switch on the far end. A
 * browser launch asked of the worker comes out of its driver with the machine proxy applied while the switch is held, and without
 * it once the channel is closed or the link is gone.
 */
import { describe, expect, test } from 'bun:test';
import { serveBrowserChannels } from '../../agent/drivers/browser/driver.ts';
import { ProxySwitch } from '../../agent/proxy/switch.ts';
import { machine } from '../support/session-machine.ts';

const LAUNCH = '{"v":1,"identity":"work"}';
const SWITCH = JSON.stringify({
  v: 2,
  state: 'configured',
  generation: 1,
  name: 'us1',
  url: 'http://proxy.example:8080',
  onDown: 'stop',
  scope: ['browsers'],
  credentials: { username: 'carol', password: 'hunter2-value' },
});

const until = async (done: () => boolean, pump: () => Promise<void>): Promise<void> => {
  for (let round = 0; round < 80 && !done(); round += 1) {
    await pump();
    await new Promise(resolve => setTimeout(resolve, 10));
  }
};

async function world() {
  const m = await machine(['browser', 'proxy']);
  const far = await m.dial();
  const launches: string[] = [];
  serveBrowserChannels(
    {
      command: () => ['fyd-browser-worker', '--host'],
      spawn: () => ({
        output: (async function* () {})(),
        write: text => void launches.push(text.trim()),
        exited: new Promise(() => undefined),
        kill: () => undefined,
      }),
      after: () => () => undefined,
      say: () => undefined,
      proxy: new ProxySwitch(),
    },
    far.pipe,
  );
  const open = async (kind: 'browser' | 'proxy', launch: string) => {
    const opening = m.hub.open('mac-mini', kind, launch);
    let answer: Awaited<typeof opening> | undefined;
    void opening.then(value => (answer = value));
    await until(() => answer !== undefined, far.pump);
    return answer;
  };
  return { m, far, launches, open };
}

describe('the machine proxy switch on a worker, over a real link', () => {
  for (const state of ['blocked', 'not-approved'] as const)
    test(`${state} refuses through the production driver even with a live proxy`, async () => {
      const w = await world();
      const blocked =
        state === 'blocked'
          ? 'The proxy sign-in could not be recorded. Retry the audit service.'
          : 'Mac mini is not approved to use the machine proxy. Approve it in Settings › Proxies.';
      await w.open('proxy', JSON.stringify({ v: 2, state, generation: 1, name: 'us1', scope: ['browsers'], blocked }));
      expect(await w.open('browser', LAUNCH)).toEqual({ ok: false, sentence: blocked });
      expect(w.launches).toEqual([]);
      w.m.layer.close();
    });
  test('a fresh link refuses inherited traffic; own proxies and explicit direct still start', async () => {
    const w = await world();
    expect(await w.open('browser', LAUNCH)).toMatchObject({
      ok: false,
      sentence: expect.stringContaining('not delivered'),
    });
    const own = JSON.stringify({ v: 1, identity: 'work', proxy: { url: 'http://own.example:8080', bypass: [] } });
    expect((await w.open('browser', own))?.ok).toBe(true);
    expect((await w.open('browser', JSON.stringify({ v: 1, identity: 'work', proxy: 'direct' })))?.ok).toBe(true);
    expect(w.launches).toEqual([own, LAUNCH]);
    w.m.layer.close();
  });

  test('a browser goes through the machine proxy, with its sign-in, only while the proxy channel is open', async () => {
    const w = await world();
    const held = await w.open('proxy', SWITCH);
    if (held?.ok !== true) throw new Error('the switch was not taken');
    expect((await w.open('browser', LAUNCH))?.ok).toBe(true);
    expect(JSON.parse(w.launches[0] ?? '{}')).toEqual({
      v: 1,
      identity: 'work',
      proxy: {
        url: 'http://proxy.example:8080',
        bypass: [],
        machine: { generation: 1, onDown: 'stop' },
        credentials: { username: 'carol', password: 'hunter2-value' },
      },
    });

    held.process.close();
    let ended = false;
    void held.process.ended.then(() => (ended = true));
    await until(() => ended, w.far.pump);
    expect(await w.open('browser', LAUNCH)).toMatchObject({
      ok: false,
      sentence: expect.stringContaining('not delivered'),
    });
    await w.open('proxy', JSON.stringify({ v: 2, state: 'off', generation: 2, scope: ['browsers'] }));
    await w.open('browser', LAUNCH);
    expect(w.launches[1]).toBe(LAUNCH);
    w.m.layer.close();
  });

  test('configured policy binds the browser to its connection-level relay without a launch-time network probe', async () => {
    const w = await world();
    await w.open('proxy', SWITCH);
    expect((await w.open('browser', LAUNCH))?.ok).toBe(true);
    expect(JSON.parse(w.launches[0]!).proxy.machine).toEqual({ generation: 1, onDown: 'stop' });
    w.m.layer.close();
  });

  test('a switch the worker cannot read is refused without echoing it', async () => {
    const w = await world();
    const answer = await w.open('proxy', '{"v":1,"password":"hunter2-value"}');
    expect(answer).toEqual({ ok: false, sentence: 'This machine could not read the proxy switch the daemon sent.' });
    expect(await w.open('browser', LAUNCH)).toMatchObject({ ok: false });
    expect(w.launches).toEqual([]);
    w.m.layer.close();
  });

  test('off to on requires the current acknowledgment over the real worker session', async () => {
    const w = await world();
    const worker = w.m.registry.live()[0]!;
    const drive = async <T>(action: Promise<T>): Promise<T> => {
      let done = false;
      void action.finally(() => {
        done = true;
      });
      await until(() => done, w.far.pump);
      expect(done).toBe(true);
      return await action;
    };
    await w.open('proxy', JSON.stringify({ v: 2, state: 'off', generation: 1, scope: ['browsers'] }));
    expect((await w.open('browser', LAUNCH))?.ok).toBe(true);
    const previousEnded = w.m.hub.retireProxy(worker.id, worker);
    expect(await w.open('browser', LAUNCH)).toMatchObject({ ok: false });
    await drive(previousEnded);
    expect(await w.open('browser', LAUNCH)).toMatchObject({ ok: false });
    const next = w.m.hub.open(worker.id, 'proxy', SWITCH.replace('"generation":1', '"generation":2'));
    expect(await w.open('browser', LAUNCH)).toMatchObject({ ok: false });
    expect((await drive(next)).ok).toBe(true);
    expect((await w.open('browser', LAUNCH))?.ok).toBe(true);
    w.m.layer.close();
  });
});
