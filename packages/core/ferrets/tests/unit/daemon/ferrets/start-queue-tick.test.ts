import { describe, expect, test } from 'bun:test';
import { ok } from '@ferretry/std';
import type { MachineHold } from '@ferretry/kernel/contract';
import { AGENT_ORIGIN } from '../../../../contract/index.ts';
import type { QueuedStart } from '../../../../contract/state/start-queue.state.ts';
import { ferretId, T0 } from '../../../../contract/testing/index.ts';
import { StartLine } from '../../../../daemon/lib/ferrets/start-line.ts';
import { StartQueueTick, startedNotice } from '../../../../daemon/lib/ferrets/start-queue-tick.ts';

const OPEN: MachineHold = { reason: 'healthy', holdStarts: false, shedOptional: false };
const HELD: MachineHold = { reason: 'memory', holdStarts: true, shedOptional: true };
const signal = new AbortController().signal;

function doc(since: string, parent?: string): QueuedStart {
  return {
    since: since as QueuedStart['since'],
    waitingFor: 'memory',
    name: 'kid',
    origin: AGENT_ORIGIN,
    request: { folder: '/work', by: 'ferret', ...(parent === undefined ? {} : { parent: ferretId(parent) }) },
  };
}

function fixture(files: Map<string, QueuedStart>) {
  const state = { hold: HELD as MachineHold | undefined, alive: new Set<string>(['lead']) };
  const released: string[] = [];
  const stopped: { ferret: string; reason: string }[] = [];
  const told: { lead: string; ferret: string; text: string }[] = [];
  const line = new StartLine({
    save: async (ferret, document) => {
      files.set(ferret, document);
    },
    read: async ferret => files.get(ferret),
    remove: async ferret => {
      files.delete(ferret);
    },
    show: () => {},
    now: () => T0,
  });
  const tick = new StartQueueTick({
    line,
    candidates: () => [...files.keys()].map(id => ferretId(id)),
    hold: () => state.hold,
    alive: ferret => state.alive.has(ferret),
    release: async ferret => {
      released.push(ferret);
      const left = line.leave(ferret);
      return left === undefined ? undefined : { left, result: ok(ferret) };
    },
    stop: async (ferret, reason) => {
      stopped.push({ ferret, reason });
      line.leave(ferret);
    },
    tell: async (lead, ferret, text) => {
      told.push({ lead, ferret, text });
    },
    nameOf: () => 'nova',
    nowMs: () => Date.parse('2026-12-22T10:06:00.000Z'),
    log: { warn: () => {} },
  });
  return { state, tick, line, released, stopped, told };
}

const FILES = () =>
  new Map<string, QueuedStart>([
    ['a', doc('2026-12-22T10:00:00.000Z', 'lead')],
    ['b', doc('2026-12-22T10:01:00.000Z', 'lead')],
  ]);

describe('one look at the line', () => {
  test('the first look after a restart rebuilds the line and releases nothing, even with the machine open', async () => {
    const f = fixture(FILES());
    f.state.hold = OPEN;
    await f.tick.run(signal);
    expect(f.line.size()).toBe(2);
    expect(f.released).toEqual([]);
  });

  test('while the machine holds starts, or gives no reading, nothing is released', async () => {
    const f = fixture(FILES());
    await f.tick.run(signal);
    await f.tick.run(signal);
    f.state.hold = undefined;
    await f.tick.run(signal);
    expect(f.released).toEqual([]);
    expect(f.line.size()).toBe(2);
  });

  test('when it opens, the OLDEST starts, one per look, and its asker hears once', async () => {
    const f = fixture(FILES());
    await f.tick.run(signal);
    f.state.hold = OPEN;
    await f.tick.run(signal);
    expect(f.released).toEqual(['a']);
    expect(f.told).toEqual([{ lead: 'lead', ferret: 'a', text: 'nova started after waiting 6 min for memory.' }]);
    await f.tick.run(signal);
    expect(f.released).toEqual(['a', 'b']);
    expect(f.told).toHaveLength(2);
    await f.tick.run(signal);
    expect(f.released).toEqual(['a', 'b']);
  });

  test('a lead that is gone: its waiting helpers are stopped, never started, and that holds while the machine holds starts', async () => {
    const f = fixture(FILES());
    await f.tick.run(signal);
    f.state.alive.clear();
    await f.tick.run(signal);
    expect(f.stopped.map(each => each.ferret)).toEqual(['a', 'b']);
    expect(f.stopped[0]?.reason).toBe('its lead is gone');
    expect(f.released).toEqual([]);
    expect(f.told).toEqual([]);
  });

  test('a release that throws tells nobody it started', async () => {
    const files = FILES();
    const f = fixture(files);
    await f.tick.run(signal);
    f.state.hold = OPEN;
    const failing = new StartQueueTick({
      line: f.line,
      candidates: () => [],
      hold: () => OPEN,
      alive: () => true,
      release: async () => {
        throw new Error('boom');
      },
      stop: async () => {},
      tell: async (lead, ferret, text) => {
        f.told.push({ lead, ferret, text });
      },
      nameOf: () => 'nova',
      nowMs: () => 0,
      log: { warn: () => {} },
    });
    await failing.run(signal); // rebuild look
    await failing.run(signal);
    expect(f.told).toEqual([]);
  });

  test('an aborted look does nothing more', async () => {
    const f = fixture(FILES());
    await f.tick.run(signal);
    f.state.alive.clear();
    const stop = new AbortController();
    stop.abort();
    await f.tick.run(stop.signal);
    expect(f.stopped).toEqual([]);
  });
});

describe('the notice to the asker', () => {
  test.each([
    ['load', 'the machine to be less busy'],
    ['daemon', 'Ferretry to free its memory'],
    ['delay', 'the machine to catch up'],
  ] as const)('says what a %s wait was for', (waitingFor, what) => {
    expect(
      startedNotice('nova', { since: '2026-12-22T10:00:00.000Z', waitingFor }, Date.parse('2026-12-22T10:02:00.000Z')),
    ).toBe(`nova started after waiting 2 min for ${what}.`);
  });

  const left = { since: '2026-12-22T10:00:00.000Z', waitingFor: 'memory' as const };
  test('says how long and for what, in plain words', () => {
    expect(startedNotice('nova', left, Date.parse('2026-12-22T10:06:00.000Z'))).toBe(
      'nova started after waiting 6 min for memory.',
    );
    expect(startedNotice('nova', { ...left, waitingFor: 'disk' }, Date.parse('2026-12-22T10:00:20.000Z'))).toBe(
      'nova started after waiting under a minute for disk space.',
    );
  });
});
