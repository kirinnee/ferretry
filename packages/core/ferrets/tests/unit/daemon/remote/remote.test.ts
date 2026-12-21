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
/** What a record says it was started on. */
const BOUND = { ledger: 'L1', launch: 1 } as const;
const flush = async () => await new Promise<void>(resolve => setTimeout(resolve, 0));

function rig() {
  const clock = fixedClock();
  const said: string[] = [];
  const calls: string[] = [];
  const machines = new Map<FerretId, string>([
    [mine, 'h1'],
    [other, 'h2'],
  ]);
  /** The hosts the kernel has registered (once, at their first link, for the daemon's life) and the ones that are up now. */
  const registered = new Set<string>();
  const up = new Set<string>();
  const listeners = new Map<string, (state: ProcessState) => void>();
  const subscribed: string[] = [];
  const cancelled: string[] = [];
  const behaviour: {
    returned: HostReturn | undefined;
    control: ControlOutcome;
    /** Holds every answer of `returned` until it settles. */
    wait: Promise<void> | undefined;
  } = { returned: { boot: 'b1', resume: [] }, control: { outcome: 'done' }, wait: undefined };
  const bus: HostBus = {
    send: async (host, ferret) => void calls.push(`send ${host} ${ferret}`),
    returned: async host => {
      calls.push(`returned ${host}`);
      await behaviour.wait;
      return behaviour.returned;
    },
    start: async () => ({ answer: 'unknown' }),
    held: async () => undefined,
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
    registered: host => registered.has(host),
    onState: (kind, listener) => {
      subscribed.push(kind);
      listeners.set(kind, listener);
      // The kernel tells a new listener the state now.
      listener(up.has(kind.slice('tails@'.length)) ? 'up' : 'stopped');
      return () => {
        cancelled.push(kind);
        listeners.delete(kind);
      };
    },
    clock,
    say: line => said.push(line),
  });
  /** A host links for the first time: the kernel registers it, it is up, and the look finds it. */
  const arrive = async (host: string) => {
    registered.add(host);
    up.add(host);
    remote.look();
    await flush();
  };
  /** The state of a registered host moves: every listener of it hears it. */
  const go = async (host: string, state: ProcessState) => {
    if (state === 'up') up.add(host);
    else up.delete(host);
    listeners.get(kindOfHost(host))?.(state);
    await flush();
  };
  return {
    remote,
    link,
    clock,
    said,
    calls,
    machines,
    registered,
    up,
    listeners,
    subscribed,
    cancelled,
    behaviour,
    arrive,
    go,
  };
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
    expect(said.filter(line => line.includes('not its own'))).toEqual([
      `remote: host h1 reported on 2 ferrets that are not its own (first: ${other}); dropped`,
    ]);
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
    const { remote, clock, arrive, go } = rig();
    await arrive('h1');
    expect(remote.chip(mine)).toEqual({ show: 'none' });
    await clock.advance(60_000);
    await go('h1', 'stopped');
    expect(remote.chip(mine)).toEqual({ show: 'unreachable', since: '2026-11-06T09:01:00.000Z' as Instant, held: 0 });
  });

  test('the first word on a state is the host being up, and the same word again changes nothing', async () => {
    const { remote, calls, arrive, go } = rig();
    await arrive('h1');
    await go('h1', 'up');
    expect(remote.chip(mine)).toEqual({ show: 'none' });
    expect(calls).toEqual(['returned h1']);
  });

  test('drop, return, drop, return: one subscription, every move heard once', async () => {
    const { remote, calls, subscribed, clock, arrive, go } = rig();
    await arrive('h1');
    for (const round of [1, 2]) {
      await clock.advance(1_000);
      await go('h1', 'stopped');
      expect(remote.chip(mine).show).toBe('unreachable');
      await go('h1', 'up');
      expect(remote.chip(mine)).toEqual({ show: 'none' });
      expect(calls.filter(call => call === 'returned h1')).toHaveLength(round + 1);
    }
    expect(subscribed).toEqual([kindOfHost('h1')]);
  });

  test('a ferret on this machine is never watched', async () => {
    const { remote, subscribed, registered, machines } = rig();
    machines.clear();
    machines.set(local, 'h9');
    registered.add('h9');
    remote.look();
    expect(subscribed).toEqual([kindOfHost('h9')]);
    machines.delete(local);
    expect(remote.machineOf(local)).toBeUndefined();
  });

  test('a host that never linked is looked for every second, found when it registers, and then there is no timer', async () => {
    const { remote, clock, subscribed, registered, up, calls } = rig();
    remote.look();
    remote.look();
    expect(clock.pending()).toBe(1);
    await clock.advance(3_000);
    expect(subscribed).toEqual([]);
    expect(remote.chip(mine).show).toBe('unreachable');
    registered.add('h1');
    up.add('h1');
    await clock.advance(1_000);
    await flush();
    expect(subscribed).toEqual([kindOfHost('h1')]);
    expect(calls).toEqual(['returned h1']);
    expect(remote.chip(mine)).toEqual({ show: 'none' });
    // h2 (the other ferret's machine) is still unseen, so the timer stays until it is found too.
    expect(clock.pending()).toBe(1);
    registered.add('h2');
    await clock.advance(1_000);
    expect(clock.pending()).toBe(0);
  });

  test('with every named machine registered already, no timer is ever armed', () => {
    const { remote, clock, registered } = rig();
    registered.add('h1');
    registered.add('h2');
    remote.look();
    expect(clock.pending()).toBe(0);
  });

  test('a host that is up but cannot say what it holds is asked again a few times, said once, then left down', async () => {
    const { remote, behaviour, said, calls, clock, arrive } = rig();
    behaviour.returned = undefined;
    await arrive('h1');
    for (let round = 0; round < 6; round += 1) {
      await clock.advance(2_000);
      await flush();
    }
    expect(calls.filter(call => call === 'returned h1')).toHaveLength(4);
    expect(said.filter(line => line.includes('did not say what it holds'))).toHaveLength(1);
    expect(remote.chip(mine).show).toBe('unreachable');
    expect(clock.pending()).toBe(1);
  });

  test('a late answer from a host that was silent makes it a link', async () => {
    const { remote, behaviour, clock, arrive } = rig();
    behaviour.returned = undefined;
    await arrive('h1');
    behaviour.returned = { boot: 'b1', resume: [] };
    await clock.advance(2_000);
    await flush();
    expect(remote.chip(mine)).toEqual({ show: 'none' });
  });

  test('a drop while a retry waits cancels the retry', async () => {
    const { remote, behaviour, calls, clock, arrive, go } = rig();
    behaviour.returned = undefined;
    await arrive('h1');
    await go('h1', 'stopped');
    calls.length = 0;
    await clock.advance(10_000);
    await flush();
    expect(calls).toEqual([]);
    expect(remote.chip(mine).show).toBe('unreachable');
  });

  test('a link-state that fails is said, never thrown', async () => {
    const { behaviour, said, arrive } = rig();
    behaviour.returned = {
      boot: 'b1',
      get resume(): never {
        throw new Error('broken answer');
      },
    };
    await arrive('h1');
    expect(said.some(line => line.includes('broken answer'))).toBe(true);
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

describe('stop of a remote ferret', () => {
  test("a stop asks the ferret's own machine, with how", async () => {
    const { remote, calls, arrive } = rig();
    await arrive('h1');
    calls.length = 0;
    expect(await remote.stop(mine, 'now', BOUND)).toEqual({ outcome: 'done' });
    expect(calls).toEqual(['tails.stop h1 {"ferretId":"f-mine","how":"now","ledger":"L1","launch":1}']);
  });

  test('a stop that was sent and not answered in time is late', async () => {
    const { remote, behaviour, arrive } = rig();
    await arrive('h1');
    behaviour.control = { outcome: 'late' };
    expect(await remote.stop(mine, 'now', BOUND)).toEqual({ outcome: 'late' });
  });

  test('a machine that is down is not asked and not waited for: unreachable since when', async () => {
    const { remote, calls, arrive, go, clock } = rig();
    await arrive('h1');
    await clock.advance(1_000);
    await go('h1', 'stopped');
    calls.length = 0;
    expect(await remote.stop(mine, 'polite', BOUND)).toEqual({
      outcome: 'unreachable',
      since: '2026-11-06T09:00:01.000Z' as Instant,
    });
    expect(calls).toEqual([]);
  });

  test('a machine that never linked is unreachable since the daemon started', async () => {
    const { remote } = rig();
    expect(await remote.stop(mine, 'now', BOUND)).toEqual({
      outcome: 'unreachable',
      since: '2026-11-06T09:00:00.000Z' as Instant,
    });
  });

  test('a link that drops between the look and the call is unreachable too', async () => {
    const { remote, behaviour, arrive } = rig();
    await arrive('h1');
    behaviour.control = { outcome: 'unreachable' };
    expect((await remote.stop(mine, 'now', BOUND)).outcome).toBe('unreachable');
  });

  test('a host that does not run ferrets yet says so in a sentence', async () => {
    const { remote, behaviour, arrive } = rig();
    await arrive('h1');
    behaviour.control = { outcome: 'unsupported' };
    expect(await remote.stop(mine, 'now', BOUND)).toEqual({
      outcome: 'refused',
      reason: 'that machine cannot run or stop ferrets yet',
    });
  });

  test('a host that says no gives its own reason', async () => {
    const { remote, behaviour, arrive } = rig();
    await arrive('h1');
    behaviour.control = { outcome: 'refused', reason: 'the harness is busy' };
    expect(await remote.stop(mine, 'now', BOUND)).toEqual({ outcome: 'refused', reason: 'the harness is busy' });
  });

  test("a ferret on this machine is not this library's to stop", async () => {
    const { remote } = rig();
    expect(await remote.stop(local, 'now', BOUND)).toEqual({
      outcome: 'refused',
      reason: 'this ferret is on this machine',
    });
  });
});

describe('a revoked host', () => {
  test('its held sends are refused and dropped, its chip goes, and nothing is asked of it again', async () => {
    const { remote, link, said, calls, machines, go } = rig();
    await remote.send(mine, request);
    expect(link.held('h1')).toHaveLength(1);
    await remote.revoked('h1');
    expect(link.held('h1')).toEqual([]);
    expect(said.some(line => line.includes('refused: that machine was removed'))).toBe(true);
    expect(remote.chip(mine)).toEqual({ show: 'none' });
    expect(await remote.stop(mine, 'now', BOUND)).toEqual({ outcome: 'removed' });
    expect(await remote.send(mine, request)).toEqual({ outcome: 'refused', reason: 'that machine was removed' });
    calls.length = 0;
    await go('h1', 'stopped');
    await go('h1', 'up');
    expect(calls).toEqual([]);
    expect(machines.get(mine)).toBe('h1');
  });

  test('a revoke that lands while the host is still answering is not undone by that answer', async () => {
    const { remote, link, behaviour, registered, up, calls } = rig();
    let release!: () => void;
    behaviour.wait = new Promise<void>(resolve => {
      release = resolve;
    });
    registered.add('h1');
    up.add('h1');
    remote.look();
    await flush();
    expect(calls).toEqual(['returned h1']);
    await remote.revoked('h1');
    release();
    await flush();
    expect(link.reach('h1').state).toBe('down');
    expect(remote.chip(mine)).toEqual({ show: 'none' });
    expect(await remote.send(mine, request)).toEqual({ outcome: 'refused', reason: 'that machine was removed' });
  });

  test('a host that was being listened to stops being listened to, and a retry that waits is cancelled', async () => {
    const { remote, cancelled, behaviour, arrive, clock, calls } = rig();
    behaviour.returned = undefined;
    await arrive('h1');
    await remote.revoked('h1');
    expect(cancelled).toEqual([kindOfHost('h1')]);
    calls.length = 0;
    await clock.advance(10_000);
    await flush();
    expect(calls).toEqual([]);
  });

  test('a change queued before the revoke is dropped when its turn comes', async () => {
    const { remote, registered, up, calls } = rig();
    registered.add('h1');
    up.add('h1');
    remote.look();
    await remote.revoked('h1');
    await flush();
    expect(calls).toEqual([]);
    expect(remote.chip(mine)).toEqual({ show: 'none' });
  });
});

describe('closing', () => {
  test('stops listening to every host and looking for the ones not seen', async () => {
    const { remote, cancelled, arrive, clock, behaviour } = rig();
    behaviour.returned = undefined;
    await arrive('h1');
    expect(clock.pending()).toBeGreaterThan(0);
    remote.close();
    expect(cancelled).toEqual([kindOfHost('h1')]);
    expect(clock.pending()).toBe(0);
  });
});

describe('a host that no ferret names yet (the first start on a fresh machine)', () => {
  test('is subscribed to on demand, and known up once ensured, with no record naming it', async () => {
    const { remote, link, registered, up, subscribed, calls } = rig();
    registered.add('h3');
    up.add('h3');
    expect(link.reach('h3' as never).state).not.toBe('up');
    await remote.ensure('h3' as never);
    expect(subscribed).toEqual([kindOfHost('h3' as never)]);
    expect(calls).toContain('returned h3');
    expect(link.reach('h3' as never).state).toBe('up');
    // Once: asking again subscribes to nothing more.
    await remote.ensure('h3' as never);
    expect(subscribed).toEqual([kindOfHost('h3' as never)]);
  });

  test('a host the kernel never registered stays unreachable and is not subscribed to', async () => {
    const { remote, link, subscribed } = rig();
    await remote.ensure('h9' as never);
    expect(subscribed).toEqual([]);
    expect(link.reach('h9' as never).state).not.toBe('up');
  });

  test('a host that is down is known down, and a revoked one is never subscribed to again', async () => {
    const { remote, link, registered, subscribed } = rig();
    registered.add('h3');
    await remote.ensure('h3' as never);
    expect(link.reach('h3' as never).state).not.toBe('up');
    await remote.revoked('h4' as never);
    registered.add('h4');
    await remote.ensure('h4' as never);
    expect(subscribed).toEqual([kindOfHost('h3' as never)]);
  });
});
