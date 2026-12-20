import { describe, expect, test } from 'bun:test';
import { ProxySwitch } from '../../agent/proxy/switch.ts';

const ON = {
  v: 2,
  state: 'configured',
  generation: 1,
  name: 'us1',
  url: 'http://proxy.example:8080',
  onDown: 'stop',
  scope: ['browsers'],
  credentials: { username: 'carol', password: 'hunter2-value' },
};
const LAUNCH = '{"v":1,"identity":"work"}';

function rig(up = true) {
  const asked: [string, number][] = [];
  const proxy = new ProxySwitch(async (host, port) => {
    asked.push([host, port]);
    return up;
  });
  return { proxy, asked };
}
const hold = (r: ReturnType<typeof rig>, value: object) => {
  const held = r.proxy.accept(JSON.stringify(value));
  if (!held.ok) throw new Error(held.sentence);
  return held;
};

describe('the worker’s proxy switch', () => {
  test('with no current policy an inherited browser is refused and no proxy is asked', async () => {
    const r = rig();
    expect(await r.proxy.prepare(LAUNCH)).toMatchObject({ refused: expect.stringContaining('not delivered') });
    expect(r.asked).toEqual([]);
  });

  test('only an explicit off state permits inherited direct traffic; reconnect resets it, while explicit direct and own proxies are independent', async () => {
    const r = rig();
    hold(r, { v: 2, state: 'off', generation: 1, scope: ['browsers'] });
    expect(await r.proxy.prepare(LAUNCH)).toEqual({ launch: LAUNCH, generation: 1 });
    r.proxy.reset();
    expect(await r.proxy.prepare(LAUNCH)).toHaveProperty('refused');
    expect(await r.proxy.prepare('{"v":1,"identity":"work","proxy":"direct"}')).toEqual({ launch: LAUNCH });
    const own = '{"v":1,"proxy":{"url":"http://own.example:1","bypass":[]}}';
    expect(await r.proxy.prepare(own)).toEqual({ launch: own });
  });

  test('with the switch on, a launch with no proxy of its own gets the machine proxy and its sign-in', async () => {
    const r = rig();
    hold(r, ON);
    const answer = await r.proxy.prepare(LAUNCH);
    if ('refused' in answer) throw new Error(answer.refused);
    expect(JSON.parse(answer.launch)).toEqual({
      v: 1,
      identity: 'work',
      proxy: {
        url: 'http://proxy.example:8080',
        bypass: [],
        machine: { generation: 1, onDown: 'stop' },
        credentials: { username: 'carol', password: 'hunter2-value' },
      },
    });
    expect(r.asked).toEqual([['proxy.example', 8080]]);
  });

  test('a proxy without a sign-in carries none, and an address without a port uses the scheme’s own', async () => {
    const r = rig();
    hold(r, {
      v: 2,
      state: 'configured',
      generation: 1,
      name: 'eu1',
      url: 'socks5://[::1]',
      onDown: 'stop',
      scope: ['browsers'],
    });
    const answer = await r.proxy.prepare(LAUNCH);
    expect(JSON.parse('launch' in answer ? answer.launch : '{}').proxy).toEqual({
      url: 'socks5://[::1]',
      bypass: [],
      machine: { generation: 1, onDown: 'stop' },
    });
    hold(r, {
      v: 2,
      state: 'configured',
      generation: 1,
      name: 'eu2',
      url: 'http://plain.example',
      onDown: 'stop',
      scope: ['browsers'],
    });
    await r.proxy.prepare(LAUNCH);
    expect(r.asked).toEqual([
      ['::1', 1080],
      ['plain.example', 80],
    ]);
  });

  test('an identity’s own proxy is left alone, and so is a launch that is not an object', async () => {
    const r = rig();
    hold(r, ON);
    const own = '{"v":1,"proxy":{"url":"http://own.example:1","bypass":[]}}';
    expect(await r.proxy.prepare(own)).toEqual({ launch: own });
    expect(await r.proxy.prepare('not json')).toEqual({ launch: 'not json' });
    expect(await r.proxy.prepare('[1]')).toEqual({ launch: '[1]' });
    expect(r.asked).toEqual([]);
  });

  test('a proxy that does not answer stops the launch, or lets it go direct when the owner said so', async () => {
    const stop = rig(false);
    hold(stop, ON);
    const refused = await stop.proxy.prepare(LAUNCH);
    expect(refused).toMatchObject({ refused: expect.stringContaining('"us1" is not answering') });
    expect(JSON.stringify(refused)).not.toContain('hunter2');
    const direct = rig(false);
    hold(direct, { ...ON, onDown: 'direct' });
    expect(await direct.proxy.prepare(LAUNCH)).toEqual({ launch: LAUNCH, generation: 1 });
  });

  test('a blocked switch stops launches with the daemon’s sentence and never asks the proxy; an own proxy still passes', async () => {
    const r = rig();
    hold(r, {
      v: 2,
      state: 'blocked',
      generation: 1,
      name: 'us1',
      scope: ['browsers'],
      blocked: 'The proxy needs a secret.',
    });
    expect(await r.proxy.prepare(LAUNCH)).toEqual({ refused: 'The proxy needs a secret.' });
    const own = '{"v":1,"proxy":{"url":"http://own.example:1","bypass":[]}}';
    expect(await r.proxy.prepare(own)).toEqual({ launch: own });
    expect(r.asked).toEqual([]);
  });

  test('releasing takes the switch off; a newer switch replaces the older, whose late release changes nothing', async () => {
    const r = rig();
    const first = hold(r, ON);
    const second = hold(r, { ...ON, name: 'us2', url: 'http://two.example:9' });
    first.release();
    const kept = await r.proxy.prepare(LAUNCH);
    expect('launch' in kept && JSON.parse(kept.launch).proxy.url).toBe('http://two.example:9');
    second.release();
    expect(await r.proxy.prepare(LAUNCH)).toHaveProperty('refused');
  });

  test('text that is not a switch is refused without echoing it, and holds nothing', async () => {
    const r = rig();
    const bad = r.proxy.accept('{"v":1,"url":"http://u:p@proxy.example:1","password":"hunter2-value"}');
    expect(bad).toEqual({ ok: false, sentence: 'This machine could not read the proxy switch the daemon sent.' });
    expect(await r.proxy.prepare(LAUNCH)).toHaveProperty('refused');
    expect(r.proxy.accept('nope').ok).toBe(false);
  });
});
