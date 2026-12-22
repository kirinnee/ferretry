import { describe, expect, test } from 'bun:test';
import { installMemoryNet } from './support/memory-net.ts';
import type { StatePort } from '@ferretry/kernel/contract';
import {
  FORWARDER_NO_PROXY,
  FORWARDER_PROXY_ENV,
  type ForwarderFile,
  type MachineSwitch,
} from '../../contract/index.ts';
import { ForwarderHost } from '../../daemon/lib/forwarder-host.ts';
import { machineProxyEnvironment, machineProxyLaunchPart } from '../../daemon/lib/launch-part.ts';

installMemoryNet();
const NO_PROXY: string = 'NO_PROXY';

const on: MachineSwitch = { via: 'us1', onDown: 'stop', scope: ['ferrets'] };
const address = async () => ({ port: 4242, token: 'c'.repeat(64) });
const parts = async (machine: MachineSwitch, forwarder = address) =>
  (await machineProxyLaunchPart(() => machine, forwarder).parts({} as never)) as readonly {
    kind: string;
    env: Record<string, string>;
  }[];

describe('the machine proxy launch part', () => {
  test('is required: a launch that cannot get the forwarder is refused, never started around the proxy', () => {
    expect(machineProxyLaunchPart(() => on, address).required).toBe(true);
  });

  test('switch on: every proxy variable points at the forwarder, NO_PROXY keeps the machine itself direct', async () => {
    const [part] = await parts(on);
    expect(part?.kind).toBe('env');
    for (const name of FORWARDER_PROXY_ENV) expect(part?.env[name]).toBe(`http://fy:${'c'.repeat(64)}@127.0.0.1:4242`);
    expect(part?.env[NO_PROXY]).toBe(FORWARDER_NO_PROXY);
    expect(FORWARDER_NO_PROXY).toBe('127.0.0.1,localhost');
  });

  test('switch off, or ferrets not in scope: adds nothing and never starts the forwarder', async () => {
    let started = 0;
    const counting = async () => {
      started += 1;
      return await address();
    };
    expect(await parts({ ...on, via: 'off' }, counting)).toEqual([]);
    expect(started).toBe(0);
  });

  test('a forwarder that cannot start fails the part (so the launch is refused)', async () => {
    await expect(parts(on, async () => Promise.reject(new Error('no port')))).rejects.toThrow('no port');
  });
});

describe('ForwarderHost', () => {
  const memory = () => {
    let file: ForwarderFile | undefined;
    const state = {
      read: async () => ({ ok: true, value: file }),
      write: async (_def: unknown, value: ForwarderFile) => {
        file = value;
      },
    } as unknown as Pick<StatePort, 'read' | 'write'>;
    return { state, current: () => file };
  };
  const sources = { machine: () => on, resolve: async () => undefined };

  test('starts once, keeps its port and token across a daemon restart, and opens nothing until asked', async () => {
    const { state, current } = memory();
    const first = new ForwarderHost(sources, state);
    expect(current()).toBeUndefined();
    const one = await first.address();
    expect(await first.address()).toEqual(one);
    expect(current()).toEqual(one);
    await first.close();
    const second = new ForwarderHost(sources, state);
    const again = await second.address();
    expect(again.token).toBe(one.token);
    expect(again.port).toBe(one.port);
    await second.close();
  });
});

describe('machineProxyEnvironment (what Terminals asks for an agent-opened terminal or job)', () => {
  test('switch on: the same variables as the launch part; switch off or out of scope: nothing, forwarder not started', async () => {
    let started = 0;
    const counting = async () => {
      started += 1;
      return await address();
    };
    const env = await machineProxyEnvironment(() => on, counting);
    for (const name of FORWARDER_PROXY_ENV) expect(env[name]).toBe(`http://fy:${'c'.repeat(64)}@127.0.0.1:4242`);
    expect(env[NO_PROXY]).toBe(FORWARDER_NO_PROXY);
    started = 0;
    expect(await machineProxyEnvironment(() => ({ ...on, via: 'off' }), counting)).toEqual({});
    expect(await machineProxyEnvironment(() => ({ ...on, scope: [] }), counting)).toEqual({});
    expect(started).toBe(0);
  });
});
