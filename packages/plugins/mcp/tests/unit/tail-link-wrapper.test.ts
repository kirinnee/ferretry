import { describe, expect, test } from 'bun:test';
import type { BusResult } from '@ferretry/kernel/contract/bus';
import { MCP_TAIL_QUEUE_MAX, type McpWrapperCommand } from '../../contract/index.ts';
import {
  HostOrSpawnLauncher,
  MCP_LINK_END_WAIT_MS,
  NO_TAIL_HOST,
  TOKEN_STAYS_HERE,
} from '../../daemon/lib/tail/link-wrapper.ts';
import { answered, type Call, linkRig, refusedBy } from '../support/tail-link-rig.ts';
import { chosenWrapperLauncher } from '../../daemon/adapters/link-launcher.ts';
import { FakeLauncher } from '../support/wrapper-fakes.ts';

const TOKEN = 'invented-token-0123456789';
const rig = linkRig;
const firstWrapper = (t: ReturnType<typeof linkRig>): string =>
  (t.calls.find(call => call.method === 'mcp.wrapper.start') as { body: { wrapper: string } }).body.wrapper;

const configure: McpWrapperCommand = {
  type: 'configure',
  upstream: 'https://example.invalid/mcp',
  host: '127.0.0.1',
  port: 0,
};
const token: McpWrapperCommand = { type: 'token', token: TOKEN };
const methods = (calls: readonly Call[]) => calls.map(call => call.method);
const exitOf = (p: { exited: Promise<number | null | 'unconfirmed'> }) =>
  Promise.race([p.exited, Promise.resolve('pending' as const)]);

describe('the wrapper launcher over the Tail host link', () => {
  test('the daemon launcher exposes boot cleanup without requiring a restored or new grant', async () => {
    const t = rig();
    const chosen = chosenWrapperLauncher({
      hosted: {
        peer: () => t.link.peer(),
        onState: (_kind: string, listener: Parameters<typeof t.link.onState>[0]) => t.link.onState(listener),
      } as never,
      clock: t.clock,
      say: line => t.said.push(line),
      fallback: new FakeLauncher(),
    });
    await chosen.boot?.();
    expect(t.resets).toHaveLength(1);
    expect(t.calls).toEqual([]);
    chosen.close();
    t.launcher.close();
  });
  test('boot ends leftovers even when there are no grants and no wrapper to warm', async () => {
    const t = rig();
    await t.launcher.boot();
    expect(t.resets).toHaveLength(1);
    expect(t.calls).toEqual([]);
  });

  test('a boot reset is retried without grants; only a positive reset releases a blocked wrapper', async () => {
    const t = rig();
    t.byMethod.set('mcp.wrapper.reset', () => refusedBy('busy'));
    await t.launcher.boot();
    const blocked = t.start();
    await t.settle();
    expect(await blocked.exited).toBe('unconfirmed');
    expect(t.calls).toEqual([]);
    t.byMethod.set('mcp.wrapper.reset', () => answered);
    await t.clock.advance(1_000);
    expect(await blocked.confirmed).toBeNull();
    expect(t.calls).toEqual([]);
    t.start();
    await t.settle();
    expect(methods(t.calls)).toEqual(['mcp.wrapper.start']);
    t.launcher.close();
  });

  test('boot cleanup also runs when the host arrives later, and a closed launcher cancels its retry', async () => {
    const t = rig({ state: 'stopped' });
    await t.launcher.boot();
    expect(t.resets).toEqual([]);
    t.byMethod.set('mcp.wrapper.reset', () => Promise.reject(new Error('link lost')));
    t.state('up');
    await t.settle();
    expect(t.resets).toHaveLength(1);
    t.launcher.close();
    await t.clock.advance(1_000);
    expect(t.resets).toHaveLength(1);
  });
  test('starts the wrapper in the host, feeds its commands in order, and hears its events and its exit', async () => {
    const t = rig();
    const process = t.start();
    await t.settle();
    const wrapper = (t.calls[0] as unknown as { body: { wrapper: string } }).body.wrapper;
    expect(t.calls[0]?.method).toBe('mcp.wrapper.start');
    expect(wrapper).toMatch(/^wb1-/u);
    process.send(configure);
    process.send(token);
    await t.settle();
    expect(methods(t.calls)).toEqual(['mcp.wrapper.start', 'mcp.wrapper.send', 'mcp.wrapper.send']);
    expect(t.calls.map(call => (call.body as { command?: { type: string } }).command?.type)).toEqual([
      undefined,
      'configure',
      'token',
    ]);
    expect(new Set(t.calls.map(call => call.id)).size).toBe(3);
    t.emit('mcp.wrapper.event', { wrapper, event: { type: 'ready', port: 4100 } });
    t.emit('mcp.wrapper.event', { wrapper: 'other', event: { type: 'ready', port: 1 } });
    t.emit('mcp.wrapper.event', { nonsense: true });
    expect(t.events).toEqual([{ type: 'ready', port: 4100 }]);
    t.emit('mcp.wrapper.exit', { nonsense: true });
    expect(await exitOf(process)).toBe('pending');
    t.emit('mcp.wrapper.exit', { wrapper, code: 3 });
    expect(await process.exited).toBe(3);
    process.send(configure);
    process.kill();
    await t.settle();
    expect(t.calls).toHaveLength(3);
  });

  test('a start made while the link is down waits and begins when it is up', async () => {
    const t = rig({ state: 'restarting' });
    const process = t.start();
    process.send(configure);
    await t.settle();
    expect(t.calls).toEqual([]);
    t.state('up');
    await t.settle();
    expect(methods(t.calls)).toEqual(['mcp.wrapper.start', 'mcp.wrapper.send']);
    t.state('restarting');
    expect(await process.exited).toBeNull();
  });

  test('a host that goes away means every wrapper started there has exited; one still waiting stays waiting', async () => {
    const t = rig();
    const running = t.start();
    await t.settle();
    t.state('draining');
    expect(await exitOf(running)).toBe('pending');
    t.state('restarting');
    expect(await running.exited).toBeNull();
    const waiting = t.start();
    expect(waiting).toBeDefined();
    await t.settle();
    const before = t.calls.length;
    t.state('stopped');
    expect(await exitOf(waiting)).toBe('pending');
    t.state('up');
    await t.settle();
    expect(t.calls.length).toBe(before + 2 - 1);
  });

  test('the host is told to end what an earlier daemon left, once, before the first start, and never again', async () => {
    const t = rig();
    const first = t.start();
    const second = t.start();
    await t.settle();
    expect(t.resets).toHaveLength(1);
    expect(t.resets[0]?.body).toEqual({});
    expect(methods(t.calls)).toEqual(['mcp.wrapper.start', 'mcp.wrapper.start']);
    first.kill();
    second.kill();
    t.start();
    await t.settle();
    expect(t.resets).toHaveLength(1);
  });

  test('a start waits for the reset: nothing starts beside a wrapper the host has not ended', async () => {
    const t = rig();
    let release: () => void = () => undefined;
    t.byMethod.set(
      'mcp.wrapper.reset',
      () => new Promise<BusResult<null>>(resolve => (release = () => resolve(answered))),
    );
    t.start();
    await t.settle();
    expect(t.calls).toEqual([]);
    release();
    await t.settle();
    expect(methods(t.calls)).toEqual(['mcp.wrapper.start']);
  });

  test('a start ended while the host was clearing never starts anything', async () => {
    const t = rig();
    let release: () => void = () => undefined;
    t.byMethod.set(
      'mcp.wrapper.reset',
      () => new Promise<BusResult<null>>(resolve => (release = () => resolve(answered))),
    );
    const process = t.start();
    await t.settle();
    process.kill();
    release();
    await t.settle();
    expect(await process.exited).toBeNull();
    expect(t.calls).toEqual([]);
  });

  test('a start ended and finished while the host was clearing is left alone', async () => {
    const t = rig();
    let release: () => void = () => undefined;
    t.byMethod.set(
      'mcp.wrapper.reset',
      () => new Promise<BusResult<null>>(resolve => (release = () => resolve(answered))),
    );
    const process = t.start();
    await t.settle();
    t.state('stopped');
    expect(await process.exited).toBeNull();
    release();
    await t.settle();
    expect(t.calls).toEqual([]);
  });

  test('a host that will not reset blocks the start and is asked again at the next start', async () => {
    const t = rig();
    t.byMethod.set('mcp.wrapper.reset', () => refusedBy('Busy.'));
    t.start();
    await t.settle();
    expect(t.said).toEqual(['the Tail host would not end the wrappers an earlier daemon left: Busy.']);
    expect(methods(t.calls)).toEqual([]);
    t.byMethod.set('mcp.wrapper.reset', () => answered);
    t.start();
    await t.settle();
    t.start();
    await t.settle();
    expect(t.resets).toHaveLength(2);
  });

  test('a reset the host fails to answer is asked again at the next start', async () => {
    const t = rig();
    t.byMethod.set('mcp.wrapper.reset', () => Promise.reject(new Error('link lost')));
    t.start();
    await t.settle();
    expect(methods(t.calls)).toEqual([]);
    t.byMethod.set('mcp.wrapper.reset', () => answered);
    t.start();
    await t.settle();
    expect(t.resets).toHaveLength(2);
  });

  test('a host that went away before the reset answers starts nothing', async () => {
    const t = rig();
    t.start();
    t.losePeer();
    await t.settle();
    expect(t.calls).toEqual([]);
  });

  test('a host that will not start the wrapper is a crash the lane restarts by its own rule, said in words', async () => {
    const t = rig();
    t.answers.push(() => refusedBy('The Tail host is full.'));
    const process = t.start();
    expect(await process.exited).toBeNull();
    expect(t.said).toEqual(['the Tail host would not start a wrapper: The Tail host is full.']);
  });

  test('a command the host refuses ends the wrapper, tells the host to stop it, and never names the token', async () => {
    const t = rig();
    const process = t.start();
    await t.settle();
    t.answers.push(() => refusedBy('The Tail host refused this request.'));
    process.send(token);
    await t.settle();
    // It is ended on the host's word that it is gone, not on the daemon's own asking.
    t.emit('mcp.wrapper.exit', { wrapper: firstWrapper(t), code: null });
    expect(await process.exited).toBeNull();
    expect(methods(t.calls)).toEqual(['mcp.wrapper.start', 'mcp.wrapper.send', 'mcp.wrapper.kill']);
    expect(t.said).toEqual(['the Tail host would not take a wrapper command: The Tail host refused this request.']);
    expect(JSON.stringify(t.said)).not.toContain(TOKEN);
  });

  test('a send that finds no host at all ends the wrapper in words', async () => {
    const t = rig();
    const process = t.start();
    await t.settle();
    t.losePeer();
    process.send(configure);
    await t.settle();
    t.state('stopped');
    expect(await process.exited).toBeNull();
    expect(t.said).toEqual([`the Tail host would not take a wrapper command: ${NO_TAIL_HOST}`]);
  });

  test('kill ends a running wrapper at the host; one still being started is ended the moment the host answers; one never started just ends', async () => {
    const t = rig();
    const running = t.start();
    await t.settle();
    running.kill();
    await t.settle();
    t.emit('mcp.wrapper.exit', { wrapper: firstWrapper(t), code: null });
    expect(await running.exited).toBeNull();
    expect(methods(t.calls)).toEqual(['mcp.wrapper.start', 'mcp.wrapper.kill']);
    running.kill();

    const slow = rig();
    let release: () => void = () => undefined;
    slow.answers.push(() => new Promise<BusResult<null>>(resolve => (release = () => resolve(answered))));
    const starting = slow.start();
    await slow.settle();
    starting.kill();
    release();
    await slow.settle();
    expect(methods(slow.calls)).toEqual(['mcp.wrapper.start', 'mcp.wrapper.kill']);
    slow.emit('mcp.wrapper.exit', { wrapper: firstWrapper(slow), code: null });
    expect(await starting.exited).toBeNull();

    const refused = rig();
    let deny: () => void = () => undefined;
    refused.answers.push(() => new Promise<BusResult<null>>(resolve => (deny = () => resolve(refusedBy('no')))));
    const never = refused.start();
    await refused.settle();
    never.kill();
    deny();
    await refused.settle();
    // A start the host refused may still have started something: it is told to end it too (and it has nothing by that name).
    expect(methods(refused.calls)).toEqual(['mcp.wrapper.start', 'mcp.wrapper.kill']);

    const waiting = rig({ state: 'stopped' });
    const idle = waiting.start();
    idle.kill();
    expect(await idle.exited).toBeNull();
    expect(waiting.calls).toEqual([]);
  });

  test('a wrapper whose commands pile up past the bound is stopped, said in words', async () => {
    const t = rig({ state: 'stopped' });
    const process = t.start();
    for (let at = 0; at < MCP_TAIL_QUEUE_MAX; at += 1) process.send(configure);
    expect(await exitOf(process)).toBe('pending');
    process.send(token);
    expect(await process.exited).toBeNull();
    expect(t.said).toEqual(['The Tail host did not take the wrapper’s commands fast enough; the wrapper was stopped.']);
    expect(t.calls).toEqual([]);
  });

  test('a command waiting for the host is written once, even when more come while it is being written', async () => {
    const t = rig();
    const process = t.start();
    await t.settle();
    let release: () => void = () => undefined;
    t.answers.push(() => new Promise<BusResult<null>>(resolve => (release = () => resolve(answered))));
    process.send(configure);
    process.send(token);
    await t.settle();
    expect(methods(t.calls)).toEqual(['mcp.wrapper.start', 'mcp.wrapper.send']);
    release();
    await t.settle();
    expect(methods(t.calls)).toEqual(['mcp.wrapper.start', 'mcp.wrapper.send', 'mcp.wrapper.send']);
  });

  test('a wrapper ended while its commands were being written drops the rest', async () => {
    const t = rig();
    const process = t.start();
    await t.settle();
    let release: () => void = () => undefined;
    t.answers.push(() => new Promise<BusResult<null>>(resolve => (release = () => resolve(answered))));
    process.send(configure);
    process.send(token);
    await t.settle();
    process.kill();
    release();
    await t.settle();
    expect(t.calls.filter(call => call.method === 'mcp.wrapper.send')).toHaveLength(1);
  });

  describe('a token goes only to the host of this machine', () => {
    test('a host on another machine is refused in words before anything is sent', () => {
      const t = rig({ placement: 'other-machine' });
      expect(() => t.start()).toThrow(TOKEN_STAYS_HERE);
      expect(t.calls).toEqual([]);
      expect(rig({ placement: 'other-machine', allow: () => false }).start).toThrow(TOKEN_STAYS_HERE);
    });

    test('until the owner says yes; and the token is held back again where it would leave if the yes is withdrawn', async () => {
      let yes = true;
      const t = rig({ placement: 'other-machine', allow: () => yes });
      const process = t.start();
      await t.settle();
      process.send(token);
      await t.settle();
      expect(methods(t.calls)).toEqual(['mcp.wrapper.start', 'mcp.wrapper.send']);
      yes = false;
      process.send(token);
      process.send(configure);
      await t.settle();
      expect(t.calls.map(call => (call.body as { command?: { type: string } }).command?.type)).toEqual([
        undefined,
        'token',
        'configure',
      ]);
    });

    test('with no Tail host on this machine a start is refused in words', () => {
      const t = rig({ noPeer: true });
      expect(() => t.start()).toThrow(NO_TAIL_HOST);
    });
  });

  test('close stops listening to the host', () => {
    const t = rig();
    t.launcher.close();
    expect(t.cancelled.sort()).toEqual(['mcp.wrapper.event', 'mcp.wrapper.exit', 'state']);
    t.launcher.close();
    const none = rig({ noPeer: true });
    none.launcher.close();
    expect(none.cancelled).toEqual(['state']);
  });
});

describe('where each start runs', () => {
  const fallbackDouble = () => {
    const started: string[] = [];
    return {
      started,
      fallback: {
        start: () => {
          started.push('daemon');
          return { send: () => undefined, kill: () => undefined, exited: new Promise<number | null>(() => undefined) };
        },
      },
    };
  };

  test('the host while it is up, the daemon itself otherwise, chosen at every start', async () => {
    const t = rig();
    const { started, fallback } = fallbackDouble();
    const chosen = new HostOrSpawnLauncher(t.launcher, fallback);
    expect(t.launcher.available).toBe(true);
    chosen.start(() => undefined);
    await t.settle();
    expect(methods(t.calls)).toEqual(['mcp.wrapper.start']);
    expect(started).toEqual([]);
    t.state('restarting');
    expect(t.launcher.available).toBe(false);
    chosen.start(() => undefined);
    expect(started).toEqual(['daemon']);
    t.state('up');
    chosen.start(() => undefined);
    expect(started).toEqual(['daemon']);
  });

  test('a host that is up but is not there is not available', () => {
    const t = rig({ noPeer: true });
    expect(t.launcher.available).toBe(false);
  });

  test('a draining host has not confirmed its old wrappers gone, so the fallback cannot replace one', () => {
    const t = rig({ state: 'draining' });
    const { fallback, started } = fallbackDouble();
    const chosen = new HostOrSpawnLauncher(t.launcher, fallback);
    expect(() => chosen.start(() => undefined)).toThrow('confirmed');
    expect(started).toEqual([]);
    t.state('stopped');
    chosen.start(() => undefined);
    expect(started).toEqual(['daemon']);
  });
});

describe('a wrapper’s exit is true: it settles when the host says the wrapper is gone, not when it was asked to end', () => {
  const started = firstWrapper;

  test('a kill does not settle it; the host’s exit event does, and the next start can then begin', async () => {
    const t = linkRig();
    const process = t.start();
    await t.settle();
    let exited = false;
    void process.exited.then(() => (exited = true));
    process.kill();
    await t.settle();
    expect(t.calls.filter(call => call.method === 'mcp.wrapper.kill')).toHaveLength(1);
    expect(exited).toBe(false);
    t.emit('mcp.wrapper.exit', { wrapper: started(t), code: null });
    await t.settle();
    expect(exited).toBe(true);
  });

  test('the host going away settles it', async () => {
    const t = linkRig();
    const process = t.start();
    await t.settle();
    let exited = false;
    void process.exited.then(() => (exited = true));
    process.kill();
    await t.settle();
    expect(exited).toBe(false);
    t.state('stopped');
    await t.settle();
    expect(exited).toBe(true);
  });

  test('a host that answers nothing settles it after the wait, with a line saying so, and the host is still told again', async () => {
    const t = linkRig();
    t.byMethod.set('mcp.wrapper.kill', () => refusedBy('busy'));
    const process = t.start();
    await t.settle();
    let exited = false;
    void process.exited.then(() => (exited = true));
    process.kill();
    await t.settle();
    await t.clock.advance(MCP_LINK_END_WAIT_MS - 1);
    expect(exited).toBe(false);
    let how: unknown;
    void process.exited.then(code => (how = code));
    await t.clock.advance(1);
    expect(exited).toBe(true);
    // "I do not know" is a value of its own, never an exit code.
    expect(how).toBe('unconfirmed');
    expect(t.said.some(line => line.includes('not confirmed'))).toBe(true);
    const tries = t.calls.filter(call => call.method === 'mcp.wrapper.kill').length;
    expect(tries).toBeGreaterThan(3);
  });

  test('a start the host never answered with a yes may exist: it is ended and its exit awaited; one it refused in words does not', async () => {
    const lost = linkRig();
    lost.byMethod.set('mcp.wrapper.start', () => ({ ok: false, error: { code: 'deadline' } }) as never);
    const process = lost.start();
    let exited = false;
    void process.exited.then(() => (exited = true));
    await lost.settle();
    expect(lost.calls.filter(call => call.method === 'mcp.wrapper.kill')).toHaveLength(1);
    expect(exited).toBe(false);
    lost.emit('mcp.wrapper.exit', { wrapper: started(lost), code: 1 });
    await lost.settle();
    expect(exited).toBe(true);
    const refused = linkRig();
    refused.byMethod.set('mcp.wrapper.start', () => refusedBy('too many'));
    let gone = false;
    void refused.start().exited.then(() => (gone = true));
    await refused.settle();
    expect(gone).toBe(true);
  });

  test('a wrapper that is ended while its start is unanswered is ended the moment the host answers, and nothing is sent to it', async () => {
    const t = linkRig();
    let answer!: () => void;
    t.byMethod.set(
      'mcp.wrapper.start',
      () => new Promise(resolve => (answer = () => resolve({ ok: true, value: null }))),
    );
    const process = t.start();
    process.send({ type: 'grant', digest: 'a'.repeat(64) });
    await t.settle();
    process.kill();
    await t.settle();
    expect(t.calls.filter(call => call.method === 'mcp.wrapper.kill')).toHaveLength(0);
    answer();
    await t.settle();
    expect(t.calls.filter(call => call.method === 'mcp.wrapper.kill')).toHaveLength(1);
    expect(t.calls.filter(call => call.method === 'mcp.wrapper.send')).toHaveLength(0);
    process.send({ type: 'grant', digest: 'b'.repeat(64) });
    await t.settle();
    expect(t.calls.filter(call => call.method === 'mcp.wrapper.send')).toHaveLength(0);
  });

  test('a wrapper that never reached the host is gone at once', async () => {
    const t = linkRig({ state: 'starting' });
    const process = t.start();
    let exited = false;
    void process.exited.then(() => (exited = true));
    process.kill();
    await t.settle();
    expect(exited).toBe(true);
    expect(t.calls).toEqual([]);
  });
});
