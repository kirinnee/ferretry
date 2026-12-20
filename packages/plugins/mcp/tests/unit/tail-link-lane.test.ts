import { describe, expect, test } from 'bun:test';
import { MCP_TAIL_QUEUE_BYTES, MCP_TAIL_QUEUE_MAX } from '../../contract/index.ts';
import { HostOrSpawnLauncher } from '../../daemon/lib/tail/link-wrapper.ts';
import { WrapperLane, type WrapperLauncher } from '../../daemon/lib/wrapper/lane.ts';
import { linkRig, refusedBy } from '../support/tail-link-rig.ts';

const TOKEN = 'invented-token-0123456789';
const FERRETS = 300;

type Rig = ReturnType<typeof linkRig>;
const methods = (t: Rig) => t.calls.map(call => call.method);
const wrapperOf = (call: { body: unknown }): string => (call.body as { wrapper: string }).wrapper;
const starts = (t: Rig) => t.calls.filter(call => call.method === 'mcp.wrapper.start');
const grants = (t: Rig, wrapper: string) =>
  t.calls
    .filter(call => call.method === 'mcp.wrapper.send' && wrapperOf(call) === wrapper)
    .map(call => (call.body as { command: { type: string; credential?: string } }).command)
    .filter(command => command.type === 'grant');

/** The REAL lane over the host link: one grant per ferret in a loop at every (re)start, as the daemon does. */
function laneOver(t: Rig) {
  let made = 0;
  return new WrapperLane({
    upstream: 'https://example.invalid/mcp',
    address: () => ({ host: '127.0.0.1', port: 0 }),
    launcher: t.launcher,
    clock: t.clock,
    tokens: { renew: async () => undefined, current: async () => ({ token: TOKEN }) },
    credential: () => {
      made += 1;
      return `c${String(made).padStart(42, '0')}`;
    },
  });
}

describe('a server used by many ferrets, through the host', () => {
  test(`${FERRETS} ferrets on one server are all granted, and a host restart parks nothing`, async () => {
    const t = linkRig();
    const lane = laneOver(t);
    const urls = Array.from({ length: FERRETS }, (_, at) => lane.endpoint(`f${String(at)}`));
    await t.settle();
    const first = wrapperOf(starts(t)[0] as { body: unknown });
    t.emit('mcp.wrapper.event', { wrapper: first, event: { type: 'ready', port: 4321 } });
    expect((await Promise.all(urls)).every(url => url !== undefined)).toBe(true);
    await t.settle();
    expect(new Set(grants(t, first).map(command => command.credential)).size).toBe(FERRETS);
    expect(lane.status()).toEqual({ state: 'running' });
    expect(methods(t)).not.toContain('mcp.wrapper.kill');

    // The host restarts: the wrapper in it has exited, the lane starts another by its own rule, and tells it everything afresh.
    t.state('restarting');
    await t.settle();
    t.state('up');
    await t.clock.advance(1_000);
    const second = wrapperOf(starts(t)[1] as { body: unknown });
    expect(second).not.toBe(first);
    t.emit('mcp.wrapper.event', { wrapper: second, event: { type: 'ready', port: 4321 } });
    await t.settle();
    expect(new Set(grants(t, second).map(command => command.credential)).size).toBe(FERRETS);
    expect(lane.status()).toEqual({ state: 'running' });
    expect(methods(t)).not.toContain('mcp.wrapper.kill');
    expect(t.said).toEqual([]);
    lane.stop();
  });

  test('the queue is bounded by count and by bytes, and a wrapper past either is stopped surely', async () => {
    const byCount = linkRig({ state: 'stopped' });
    const process = byCount.start();
    for (let at = 0; at < MCP_TAIL_QUEUE_MAX; at += 1) process.send({ type: 'grant', credential: 'g'.repeat(43) });
    expect(await Promise.race([process.exited, Promise.resolve('pending')])).toBe('pending');
    process.send({ type: 'grant', credential: 'g'.repeat(43) });
    expect(await process.exited).toBeNull();

    const byBytes = linkRig({ state: 'stopped' });
    const heavy = byBytes.start();
    const each = JSON.stringify({ type: 'token', token: 't'.repeat(16_000) }).length;
    for (let at = 0; at * each + each <= MCP_TAIL_QUEUE_BYTES; at += 1)
      heavy.send({ type: 'token', token: 't'.repeat(16_000) });
    expect(await Promise.race([heavy.exited, Promise.resolve('pending')])).toBe('pending');
    heavy.send({ type: 'token', token: 't'.repeat(16_000) });
    expect(await heavy.exited).toBeNull();
    expect(byBytes.said).toEqual([
      'The Tail host did not take the wrapper’s commands fast enough; the wrapper was stopped.',
    ]);
  });
});

describe('a kill that must be sure', () => {
  test('a start the host answered with a refusal may still have started a wrapper: it is told to kill it too', async () => {
    const t = linkRig();
    t.answers.push(() => refusedBy('The request ran past its deadline.'));
    const process = t.start();
    expect(await process.exited).toBeNull();
    await t.settle();
    expect(methods(t)).toEqual(['mcp.wrapper.start', 'mcp.wrapper.kill']);
  });

  test('a kill the host refuses is repeated, with a pause, until it is taken', async () => {
    const t = linkRig();
    const process = t.start();
    await t.settle();
    let refusals = 2;
    t.byMethod.set('mcp.wrapper.kill', () => (refusals-- > 0 ? refusedBy('busy') : { ok: true, value: null }));
    process.kill();
    await t.settle();
    expect(methods(t).filter(method => method === 'mcp.wrapper.kill')).toHaveLength(1);
    await t.clock.advance(1_000);
    expect(methods(t).filter(method => method === 'mcp.wrapper.kill')).toHaveLength(2);
    await t.clock.advance(1_000);
    expect(methods(t).filter(method => method === 'mcp.wrapper.kill')).toHaveLength(3);
    await t.clock.advance(10_000);
    expect(methods(t).filter(method => method === 'mcp.wrapper.kill')).toHaveLength(3);
    expect(t.clock.pending()).toBe(0);
  });

  test('the repeat stops when the host is no longer up, and when the launcher is closed', async () => {
    const down = linkRig();
    const process = down.start();
    await down.settle();
    down.byMethod.set('mcp.wrapper.kill', () => refusedBy('busy'));
    process.kill();
    await down.settle();
    down.state('restarting');
    await down.clock.advance(5_000);
    expect(methods(down).filter(method => method === 'mcp.wrapper.kill')).toHaveLength(1);

    const closed = linkRig();
    const other = closed.start();
    await closed.settle();
    closed.byMethod.set('mcp.wrapper.kill', () => refusedBy('busy'));
    other.kill();
    await closed.settle();
    closed.launcher.close();
    await closed.clock.advance(5_000);
    expect(methods(closed).filter(method => method === 'mcp.wrapper.kill')).toHaveLength(1);
    expect(closed.clock.pending()).toBe(0);
  });
});

describe('a host that is up but will not start a wrapper', () => {
  test('the next start goes to the daemon itself, until the host is up again', async () => {
    const t = linkRig();
    const started: string[] = [];
    const fallback: WrapperLauncher = {
      start: () => {
        started.push('daemon');
        return { send: () => undefined, kill: () => undefined, exited: new Promise<number | null>(() => undefined) };
      },
    };
    const chosen = new HostOrSpawnLauncher(t.launcher, fallback);
    t.byMethod.set('mcp.wrapper.start', () => refusedBy('The Tail host could not start the wrapper.'));
    const refused = chosen.start(() => undefined);
    expect(await refused.exited).toBeNull();
    expect(t.launcher.available).toBe(false);
    chosen.start(() => undefined);
    expect(started).toEqual(['daemon']);
    t.state('restarting');
    t.state('up');
    expect(t.launcher.available).toBe(true);
    t.byMethod.delete('mcp.wrapper.start');
    chosen.start(() => undefined);
    await t.settle();
    expect(started).toEqual(['daemon']);
    expect(starts(t)).toHaveLength(2);
  });
});
