import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import type { ProcessState } from '@ferretry/kernel/contract/bus';
import type { Instant } from '@ferretry/std';
import type { DeliverRequest, FerretId, HostReturn } from '../../../../contract/index.ts';
import { createLinkState } from '../../../../daemon/lib/link-state/index.ts';
import {
  createRemoteFerrets,
  kindOfHost,
  unbuiltNeighbours,
  type ControlOutcome,
  type HostBus,
} from '../../../../daemon/lib/remote/index.ts';

const mine = 'f-mine' as FerretId;
const local = 'f-local' as FerretId;
const other = 'f-other' as FerretId;
const request: DeliverRequest = {
  sendId: 's1',
  attempt: { n: 1, channel: 'typed', phase: 'prepared', at: '2026-11-06T09:00:00.000Z' as never },
  text: 'hello',
};
const flush = async () => await new Promise<void>(resolve => setTimeout(resolve, 0));

function rig() {
  const clock = fixedClock();
  const said: string[] = [];
  const calls: string[] = [];
  const machines = new Map<FerretId, string>([
    [mine, 'h1'],
    [other, 'h2'],
  ]);
  const present = new Set<string>();
  const listeners = new Map<string, (state: ProcessState) => void>();
  const cancelled: string[] = [];
  const behaviour: {
    returned: HostReturn | undefined;
    control: ControlOutcome;
  } = { returned: { boot: 'b1', resume: [] }, control: { outcome: 'done' } };
  const bus: HostBus = {
    send: async (host, ferret) => void calls.push(`send ${host} ${ferret}`),
    returned: async host => {
      calls.push(`returned ${host}`);
      return behaviour.returned;
    },
    control: async (host, method, body) => {
      calls.push(`${method} ${host} ${JSON.stringify(body)}`);
      return behaviour.control;
    },
  };
  const link = createLinkState({
    clock,
    hand: bus.send,
    ...unbuiltNeighbours(line => said.push(line)),
    say: line => said.push(line),
  });
  const remote = createRemoteFerrets({
    link,
    bus,
    machineOf: ferret => machines.get(ferret),
    machines: () => [...machines.values()],
    present: host => present.has(host),
    onState: (kind, listener) => {
      listeners.set(kind, listener);
      return () => {
        cancelled.push(kind);
        listeners.delete(kind);
      };
    },
    clock,
    say: line => said.push(line),
  });
  /** A host's link arrives: its registry entry exists, and the next look tells link-state. */
  const arrive = async (host: string) => {
    present.add(host);
    remote.tick();
    await flush();
  };
  return { remote, link, clock, said, calls, machines, present, listeners, cancelled, behaviour, arrive };
}

describe('which ferret is whose', () => {
  test('a host claims only the ferrets whose own record names it', () => {
    const { remote } = rig();
    expect(remote.machineOf(mine)).toBe('h1');
    expect(remote.machineOf(local)).toBeUndefined();
    expect(remote.claims('h1', mine)).toBe(true);
    expect(remote.claims('h2', mine)).toBe(false);
    expect(remote.claims('h1', other)).toBe(false);
    expect(remote.claims('h1', local)).toBe(false);
  });

  test('a host that reports on a ferret that is not its own is dropped, and the line says so', async () => {
    const { remote, said, behaviour, link, arrive } = rig();
    behaviour.returned = {
      boot: 'b1',
      resume: [
        { ferretId: mine, version: { epoch: 1, seq: 4 } },
        { ferretId: other, version: { epoch: 1, seq: 9 } },
        { ferretId: local, version: { epoch: 1, seq: 2 } },
      ],
    };
    await arrive('h1');
    expect(link.reach('h1').state).toBe('up');
    expect(said.filter(line => line.includes('not its own'))).toHaveLength(2);
    expect(said.some(line => line.includes(other))).toBe(true);
    expect(remote.claims('h1', other)).toBe(false);
  });
});

describe('what a link looks like from the ferret rows', () => {
  test('a ferret on this machine has no chip, one on a machine that never linked is unreachable since the daemon started', () => {
    const { remote } = rig();
    expect(remote.chip(local)).toEqual({ show: 'none' });
    expect(remote.chip(mine)).toEqual({ show: 'unreachable', since: '2026-11-06T09:00:00.000Z' as Instant, held: 0 });
  });

  test('a link that comes up clears the chip, and a drop heard on the state brings it back at once', async () => {
    const { remote, listeners, clock, arrive } = rig();
    await arrive('h1');
    expect(remote.chip(mine)).toEqual({ show: 'none' });
    await clock.advance(60_000);
    listeners.get(kindOfHost('h1'))?.('stopped');
    await flush();
    expect(remote.chip(mine)).toEqual({ show: 'unreachable', since: '2026-11-06T09:01:00.000Z' as Instant, held: 0 });
  });

  test('the first word on a state is the host being up and changes nothing', async () => {
    const { remote, listeners, arrive } = rig();
    await arrive('h1');
    listeners.get(kindOfHost('h1'))?.('up');
    await flush();
    expect(remote.chip(mine)).toEqual({ show: 'none' });
  });

  test('a drop the state never told is found by the next look, and the host that comes back is heard again', async () => {
    const { remote, present, calls, listeners, arrive } = rig();
    await arrive('h1');
    present.delete('h1');
    remote.tick();
    await flush();
    expect(remote.chip(mine).show).toBe('unreachable');
    expect(listeners.has(kindOfHost('h1'))).toBe(false);
    calls.length = 0;
    await arrive('h1');
    expect(calls).toEqual(['returned h1']);
    expect(listeners.has(kindOfHost('h1'))).toBe(true);
    expect(remote.chip(mine)).toEqual({ show: 'none' });
  });

  test('a link already told is not told again, and a ferret on this machine is never watched', async () => {
    const { remote, calls, arrive } = rig();
    await arrive('h1');
    calls.length = 0;
    remote.tick();
    await flush();
    expect(calls).toEqual([]);
  });

  test('a host that is up but cannot say what it holds is said once and asked again on the next look', async () => {
    const { remote, behaviour, said, calls, arrive } = rig();
    behaviour.returned = undefined;
    await arrive('h1');
    remote.tick();
    await flush();
    expect(calls.filter(call => call === 'returned h1')).toHaveLength(2);
    expect(said.filter(line => line.includes('did not say what it holds'))).toHaveLength(1);
    expect(remote.chip(mine).show).toBe('unreachable');
    behaviour.returned = { boot: 'b1', resume: [] };
    remote.tick();
    await flush();
    expect(remote.chip(mine)).toEqual({ show: 'none' });
  });

  test('a link-state that fails is said, never thrown', async () => {
    const { remote, behaviour, said, arrive } = rig();
    behaviour.returned = {
      boot: 'b1',
      get resume(): never {
        throw new Error('broken answer');
      },
    };
    await arrive('h1');
    expect(said.some(line => line.includes('broken answer'))).toBe(true);
    void remote;
  });

  test('a link-state failure that is not an Error is said as text', async () => {
    const { behaviour, said, arrive } = rig();
    behaviour.returned = {
      boot: 'b1',
      get resume(): never {
        throw 'plain words';
      },
    };
    await arrive('h1');
    expect(said.some(line => line.includes('plain words'))).toBe(true);
  });
});

describe('a send to a remote ferret', () => {
  test('goes through the link: handed while up', async () => {
    const { remote, calls, arrive } = rig();
    await arrive('h1');
    calls.length = 0;
    expect(await remote.send(mine, request)).toEqual({ outcome: 'handed' });
    expect(calls).toEqual(['send h1 f-mine']);
  });

  test('is held prepared while the link is down', async () => {
    const { remote, calls } = rig();
    const outcome = await remote.send(mine, request);
    expect(outcome.outcome).toBe('held');
    expect(calls).toEqual([]);
  });

  test('is refused for a ferret on this machine: nothing here routes it', async () => {
    const { remote } = rig();
    expect(await remote.send(local, request)).toEqual({ outcome: 'refused', reason: 'this ferret is on this machine' });
  });
});

describe('stop and restart of a remote ferret', () => {
  test("a stop asks the ferret's own machine, with how", async () => {
    const { remote, calls, arrive } = rig();
    await arrive('h1');
    calls.length = 0;
    expect(await remote.stop(mine, 'now')).toEqual({ outcome: 'done' });
    expect(calls).toEqual(['tails.stop h1 {"ferretId":"f-mine","how":"now"}']);
  });

  test('a restart asks it too, without how', async () => {
    const { remote, calls, arrive } = rig();
    await arrive('h1');
    calls.length = 0;
    expect(await remote.restart(mine)).toEqual({ outcome: 'done' });
    expect(calls).toEqual(['tails.restart h1 {"ferretId":"f-mine"}']);
  });

  test('a machine that is down is not asked and not waited for: unreachable since when', async () => {
    const { remote, calls, arrive, listeners, clock } = rig();
    await arrive('h1');
    await clock.advance(1_000);
    listeners.get(kindOfHost('h1'))?.('stopped');
    await flush();
    calls.length = 0;
    expect(await remote.stop(mine, 'polite')).toEqual({
      outcome: 'unreachable',
      since: '2026-11-06T09:00:01.000Z' as Instant,
    });
    expect(calls).toEqual([]);
  });

  test('a machine that never linked is unreachable since the daemon started', async () => {
    const { remote } = rig();
    expect(await remote.restart(mine)).toEqual({
      outcome: 'unreachable',
      since: '2026-11-06T09:00:00.000Z' as Instant,
    });
  });

  test('a link that drops between the look and the call is unreachable too', async () => {
    const { remote, behaviour, arrive } = rig();
    await arrive('h1');
    behaviour.control = { outcome: 'unreachable' };
    expect((await remote.stop(mine, 'now')).outcome).toBe('unreachable');
  });

  test('a host that does not run ferrets yet says so in a sentence', async () => {
    const { remote, behaviour, arrive } = rig();
    await arrive('h1');
    behaviour.control = { outcome: 'unsupported' };
    expect(await remote.stop(mine, 'now')).toEqual({
      outcome: 'refused',
      reason: 'that machine cannot run or stop ferrets yet',
    });
  });

  test('a host that says no gives its own reason', async () => {
    const { remote, behaviour, arrive } = rig();
    await arrive('h1');
    behaviour.control = { outcome: 'refused', reason: 'the harness is busy' };
    expect(await remote.restart(mine)).toEqual({ outcome: 'refused', reason: 'the harness is busy' });
  });

  test("a ferret on this machine is not this library's to stop", async () => {
    const { remote } = rig();
    expect(await remote.stop(local, 'now')).toEqual({ outcome: 'refused', reason: 'this ferret is on this machine' });
  });
});

describe('a revoked host', () => {
  test('its held sends are refused and dropped, its chip goes, and nothing is asked of it again', async () => {
    const { remote, link, said, calls, arrive, machines } = rig();
    await remote.send(mine, request);
    expect(link.held('h1')).toHaveLength(1);
    await remote.revoked('h1');
    expect(link.held('h1')).toEqual([]);
    expect(said.some(line => line.includes('refused: that machine was removed'))).toBe(true);
    expect(remote.chip(mine)).toEqual({ show: 'none' });
    expect(await remote.stop(mine, 'now')).toEqual({ outcome: 'removed' });
    expect(await remote.restart(mine)).toEqual({ outcome: 'removed' });
    expect(await remote.send(mine, request)).toEqual({ outcome: 'refused', reason: 'that machine was removed' });
    calls.length = 0;
    await arrive('h1');
    expect(calls).toEqual([]);
    expect(machines.get(mine)).toBe('h1');
  });

  test('a host that was being listened to stops being listened to', async () => {
    const { remote, cancelled, arrive } = rig();
    await arrive('h1');
    await remote.revoked('h1');
    expect(cancelled).toEqual([kindOfHost('h1')]);
  });

  test('a change queued before the revoke is dropped when its turn comes', async () => {
    const { remote, present, calls } = rig();
    present.add('h1');
    remote.tick();
    await remote.revoked('h1');
    await flush();
    expect(calls).toEqual([]);
    expect(remote.chip(mine)).toEqual({ show: 'none' });
  });
});

describe('closing', () => {
  test('stops listening to every host', async () => {
    const { remote, cancelled, arrive } = rig();
    await arrive('h1');
    await arrive('h2');
    remote.close();
    expect(cancelled.sort()).toEqual([kindOfHost('h1'), kindOfHost('h2')]);
  });
});
