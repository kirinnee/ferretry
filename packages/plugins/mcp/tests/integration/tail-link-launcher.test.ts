import { describe, expect, test } from 'bun:test';
import type { HostedPort } from '@ferretry/kernel/contract';
import type { BusPeer, ProcessState } from '@ferretry/kernel/contract/bus';
import type { McpWrapperEvent } from '../../contract/index.ts';
import { chosenWrapperLauncher, tailWrapperLink } from '../../daemon/adapters/link-launcher.ts';
import type { WrapperLauncher, WrapperProcess } from '../../daemon/lib/wrapper/lane.ts';
import { FakeClock } from '../support/wrapper-fakes.ts';

const TOKEN = 'invented-token-0123456789';

function port(options: { owned: boolean; state?: ProcessState }) {
  const asked: string[] = [];
  let notify: (state: ProcessState) => void = () => undefined;
  const calls: Array<{ method: string; body: unknown }> = [];
  /** The one-time reset of what an earlier daemon left in the host, kept apart from the start's own calls. */
  const resets: unknown[] = [];
  const peer = {
    call: async (_id: string, method: string, body: unknown) => {
      if (method === 'mcp.wrapper.reset') resets.push(body);
      else calls.push({ method, body });
      return { ok: true, value: null };
    },
    cancel: () => undefined,
    onEvent: () => () => undefined,
    open: () => () => undefined,
  } as unknown as BusPeer<never>;
  const hosted: HostedPort = {
    peer: (kind: string) => {
      asked.push(kind);
      return options.owned ? (peer as never) : undefined;
    },
    onState: (_kind, listener) => {
      notify = listener;
      listener(options.state ?? 'up');
      return () => undefined;
    },
  };
  return { hosted, asked, calls, resets, state: (state: ProcessState) => notify(state) };
}

/** The daemon's own spawn launcher, as a double that records each start. */
function spawnDouble() {
  const started: Array<(event: McpWrapperEvent) => void> = [];
  const sent: unknown[] = [];
  const fallback: WrapperLauncher = {
    start: onEvent => {
      started.push(onEvent);
      const process: WrapperProcess = {
        send: command => void sent.push(command),
        kill: () => undefined,
        exited: new Promise<number | null>(() => undefined),
      };
      return process;
    },
  };
  return { fallback, started, sent };
}

const settle = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const methods = (calls: ReadonlyArray<{ method: string }>) => calls.map(call => call.method);

describe('the launcher that runs wrappers in this machine’s Tail host, or the daemon itself when the host is not up', () => {
  test('reaches the host of this machine: the `tails` kind, the same peer every time', () => {
    const { hosted, asked } = port({ owned: true });
    const link = tailWrapperLink(hosted);
    expect(asked).toEqual(['tails']);
    expect(link?.peer()).toBe(link?.peer());
    const heard: ProcessState[] = [];
    link?.onState(state => heard.push(state));
    expect(heard).toEqual(['up']);
  });

  test('a daemon with no Tail host to reach keeps starting wrappers itself', () => {
    const { hosted } = port({ owned: false });
    const { fallback } = spawnDouble();
    expect(tailWrapperLink(hosted)).toBeUndefined();
    const chosen = chosenWrapperLauncher({ hosted, clock: new FakeClock(), say: () => undefined, fallback });
    expect(chosen.launcher).toBe(fallback);
    chosen.close();
  });

  test('a host that is up runs the wrapper, and a token goes to the host of this machine', async () => {
    const { hosted, calls, resets } = port({ owned: true });
    const { fallback, started } = spawnDouble();
    const chosen = chosenWrapperLauncher({ hosted, clock: new FakeClock(), say: () => undefined, fallback });
    const process = chosen.launcher.start(() => undefined);
    process.send({ type: 'token', token: TOKEN });
    await settle();
    // What a daemon that went before left in the host is ended first, once.
    expect(resets).toEqual([{}]);
    expect(methods(calls)).toEqual(['mcp.wrapper.start', 'mcp.wrapper.send']);
    expect(JSON.stringify(calls[0]?.body)).toMatch(/^\{"wrapper":"w[0-9a-z]+-\d+"\}$/u);
    expect(started).toEqual([]);
    chosen.close();
  });

  test('a host that is not up at a start: the daemon starts it itself, and nothing is sent to the host', async () => {
    for (const state of ['starting', 'restarting', 'parked', 'stopped'] as const) {
      const { hosted, calls } = port({ owned: true, state });
      const { fallback, started, sent } = spawnDouble();
      const chosen = chosenWrapperLauncher({ hosted, clock: new FakeClock(), say: () => undefined, fallback });
      chosen.launcher.start(() => undefined).send({ type: 'token', token: TOKEN });
      await settle();
      expect(started).toHaveLength(1);
      expect(sent).toEqual([{ type: 'token', token: TOKEN }]);
      expect(calls).toEqual([]);
    }
  });

  test('a host that dies with a live wrapper: it has exited, ONE restart runs on the daemon, never two at once; the next start after the host is back runs in it', async () => {
    const host = port({ owned: true });
    const { fallback, started } = spawnDouble();
    const chosen = chosenWrapperLauncher({
      hosted: host.hosted,
      clock: new FakeClock(),
      say: () => undefined,
      fallback,
    });
    const inHost = chosen.launcher.start(() => undefined);
    await settle();
    expect(methods(host.calls)).toEqual(['mcp.wrapper.start']);
    let exited = false;
    void inHost.exited.then(() => (exited = true));
    host.state('restarting');
    await settle();
    // The wrapper in the host has exited (the host is down) BEFORE the lane's restart can reach the fallback.
    expect(exited).toBe(true);
    expect(started).toHaveLength(0);
    chosen.launcher.start(() => undefined);
    expect(started).toHaveLength(1);
    host.state('up');
    const again = chosen.launcher.start(() => undefined);
    again.send({ type: 'grant', digest: 'c'.repeat(64) });
    await settle();
    expect(started).toHaveLength(1);
    expect(methods(host.calls)).toEqual(['mcp.wrapper.start', 'mcp.wrapper.start', 'mcp.wrapper.send']);
    chosen.close();
  });
});
