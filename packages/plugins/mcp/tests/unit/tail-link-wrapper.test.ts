import { describe, expect, test } from 'bun:test';
import type { BusPeer, BusResult, ProcessState } from '@ferretry/kernel/contract/bus';
import type { McpTailApi, McpWrapperCommand, McpWrapperEvent, TailWrapperLink } from '../../contract/index.ts';
import {
  HostOrSpawnLauncher,
  LinkWrapperLauncher,
  MCP_LINK_QUEUE_MAX,
  NO_TAIL_HOST,
  TOKEN_STAYS_HERE,
  type TailPlacement,
} from '../../daemon/lib/tail/link-wrapper.ts';

const TOKEN = 'invented-token-0123456789';
const answered = { ok: true, value: null } as const;
const refusedBy = (sentence: string): BusResult<null> => ({
  ok: false,
  error: { code: 'refused', reason: 'x', sentence },
});

interface Call {
  readonly method: string;
  readonly id: string;
  readonly body: unknown;
}

/** A host link whose peer records every call, answers from a script, and can push events. */
function rig(
  options: { placement?: TailPlacement; allow?: () => boolean; state?: ProcessState; noPeer?: boolean } = {},
) {
  const calls: Call[] = [];
  const said: string[] = [];
  const answers: Array<(call: Call) => Promise<BusResult<null>> | BusResult<null>> = [];
  const listeners = new Map<string, (body: unknown) => void>();
  const cancelled: string[] = [];
  let peerGone = options.noPeer === true;
  const peer = {
    call: async (id: string, method: string, body: unknown) => {
      const call = { id, method, body };
      calls.push(call);
      return (answers.shift() ?? (() => answered))(call);
    },
    cancel: () => undefined,
    onEvent: (topic: string, listener: (body: unknown) => void) => {
      listeners.set(topic, listener);
      return () => void cancelled.push(topic);
    },
    open: () => () => undefined,
  } as unknown as BusPeer<McpTailApi>;
  let notify: (state: ProcessState) => void = () => undefined;
  const link: TailWrapperLink = {
    peer: () => (peerGone ? undefined : peer),
    onState: listener => {
      notify = listener;
      listener(options.state ?? 'up');
      return () => void cancelled.push('state');
    },
  };
  const launcher = new LinkWrapperLauncher({
    link,
    placement: options.placement ?? 'this-machine',
    ...(options.allow === undefined ? {} : { ownerAllowsRemoteTokens: options.allow }),
    boot: 'b1',
    say: line => said.push(line),
  });
  const events: McpWrapperEvent[] = [];
  const start = () => launcher.start(event => events.push(event));
  const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));
  return {
    launcher,
    start,
    calls,
    said,
    answers,
    events,
    settle,
    emit: (topic: string, body: unknown) => listeners.get(topic)?.(body),
    state: (state: ProcessState) => notify(state),
    cancelled,
    losePeer: () => {
      peerGone = true;
    },
  };
}

const configure: McpWrapperCommand = {
  type: 'configure',
  upstream: 'https://example.invalid/mcp',
  host: '127.0.0.1',
  port: 0,
};
const token: McpWrapperCommand = { type: 'token', token: TOKEN };
const methods = (calls: readonly Call[]) => calls.map(call => call.method);
const exitOf = (p: { exited: Promise<number | null> }) => Promise.race([p.exited, Promise.resolve('pending' as const)]);

describe('the wrapper launcher over the Tail host link', () => {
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
    expect(await process.exited).toBeNull();
    expect(t.said).toEqual([`the Tail host would not take a wrapper command: ${NO_TAIL_HOST}`]);
  });

  test('kill ends a running wrapper at the host; one still being started is ended the moment the host answers; one never started just ends', async () => {
    const t = rig();
    const running = t.start();
    await t.settle();
    running.kill();
    expect(await running.exited).toBeNull();
    expect(methods(t.calls)).toEqual(['mcp.wrapper.start', 'mcp.wrapper.kill']);
    running.kill();

    const slow = rig();
    let release: () => void = () => undefined;
    slow.answers.push(() => new Promise<BusResult<null>>(resolve => (release = () => resolve(answered))));
    const starting = slow.start();
    starting.kill();
    expect(await starting.exited).toBeNull();
    release();
    await slow.settle();
    expect(methods(slow.calls)).toEqual(['mcp.wrapper.start', 'mcp.wrapper.kill']);

    const refused = rig();
    let deny: () => void = () => undefined;
    refused.answers.push(() => new Promise<BusResult<null>>(resolve => (deny = () => resolve(refusedBy('no')))));
    const never = refused.start();
    never.kill();
    deny();
    await refused.settle();
    expect(methods(refused.calls)).toEqual(['mcp.wrapper.start']);

    const waiting = rig({ state: 'stopped' });
    const idle = waiting.start();
    idle.kill();
    expect(await idle.exited).toBeNull();
    expect(waiting.calls).toEqual([]);
  });

  test('a wrapper whose commands pile up past the bound is stopped, said in words', async () => {
    const t = rig({ state: 'stopped' });
    const process = t.start();
    for (let at = 0; at < MCP_LINK_QUEUE_MAX; at += 1) process.send(configure);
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
});
