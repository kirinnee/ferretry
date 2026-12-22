import { describe, expect, test } from 'bun:test';
import { ok } from '@ferretry/std';
import type { MachineHold } from '@ferretry/kernel/contract';
import { AGENT_ORIGIN } from '../../../../contract/index.ts';
import type { QueuedStart } from '../../../../contract/state/start-queue.state.ts';
import { ferretId, T0 } from '../../../../contract/testing/index.ts';
import { StartLine } from '../../../../daemon/lib/ferrets/start-line.ts';
import {
  cancelledNotice,
  failedNotice,
  type LeadState,
  LEAD_DOWN_GRACE_MS,
  LEAD_ENDED_GRACE_MS,
  StartQueueTick,
  startedNotice,
} from '../../../../daemon/lib/ferrets/start-queue-tick.ts';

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
  const state = {
    hold: HELD as MachineHold | undefined,
    leads: new Map<string, LeadState>([['lead', 'alive']]),
    now: Date.parse('2026-12-22T10:06:00.000Z'),
  };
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
    leadState: ferret => state.leads.get(ferret) ?? 'ended',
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
    nowMs: () => state.now,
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

  test('a lead that ended on a decision stays away past the grace: its waiting helpers are stopped, never started, even while the machine holds starts', async () => {
    const f = fixture(FILES());
    await f.tick.run(signal);
    f.state.leads.set('lead', 'ended');
    await f.tick.run(signal);
    expect(f.stopped).toEqual([]);
    f.state.now += LEAD_ENDED_GRACE_MS;
    await f.tick.run(signal);
    expect(f.stopped.map(each => each.ferret)).toEqual(['a', 'b']);
    expect(f.stopped[0]?.reason).toBe('its lead is gone');
    expect(f.released).toEqual([]);
    expect(f.told).toEqual([]);
  });

  test('a lead that went down like a crash is waited for (minutes), and a helper is never released while its lead is down', async () => {
    const f = fixture(FILES());
    await f.tick.run(signal);
    f.state.leads.set('lead', 'down');
    f.state.hold = OPEN;
    f.state.now += LEAD_ENDED_GRACE_MS * 4;
    await f.tick.run(signal);
    expect(f.stopped).toEqual([]);
    expect(f.released).toEqual([]);
    f.state.now += LEAD_DOWN_GRACE_MS;
    await f.tick.run(signal);
    expect(f.stopped.map(each => each.ferret)).toEqual(['a', 'b']);
  });

  test('a lead that was down one look and is up again keeps its helpers, and they start', async () => {
    const f = fixture(FILES());
    await f.tick.run(signal);
    f.state.leads.set('lead', 'ended');
    await f.tick.run(signal);
    f.state.leads.set('lead', 'alive');
    f.state.now += LEAD_DOWN_GRACE_MS * 2;
    f.state.hold = OPEN;
    await f.tick.run(signal);
    expect(f.stopped).toEqual([]);
    expect(f.released).toEqual(['a']);
  });

  test('the oldest whose lead is up goes first; one whose lead is down is passed over, not released', async () => {
    const files = new Map<string, QueuedStart>([
      ['a', doc('2026-12-22T10:00:00.000Z', 'away')],
      ['b', doc('2026-12-22T10:01:00.000Z', 'lead')],
    ]);
    const f = fixture(files);
    f.state.leads.set('away', 'down');
    await f.tick.run(signal);
    f.state.hold = OPEN;
    await f.tick.run(signal);
    expect(f.released).toEqual(['b']);
  });

  test('a waiting request that cannot be read at the first look is stopped, not left starting', async () => {
    const f = fixture(FILES());
    const broken = new StartQueueTick({
      line: new StartLine({
        save: async () => {},
        read: async () => {
          throw new Error('damaged');
        },
        remove: async () => {},
        show: () => {},
        now: () => T0,
      }),
      candidates: () => [ferretId('a')],
      hold: () => OPEN,
      leadState: () => 'alive',
      release: async () => undefined,
      stop: async (ferret, reason) => {
        f.stopped.push({ ferret, reason });
      },
      tell: async () => {},
      nameOf: () => 'nova',
      nowMs: () => 0,
      log: { warn: () => {} },
    });
    await broken.run(signal);
    expect(f.stopped).toEqual([{ ferret: 'a', reason: 'its waiting request could not be read' }]);
  });

  test('a release that FAILS tells the asker once, with the reason', async () => {
    const f = fixture(FILES());
    const failing = new StartQueueTick({
      line: f.line,
      candidates: () => [ferretId('a'), ferretId('b')],
      hold: () => OPEN,
      leadState: () => 'alive',
      release: async ferret => {
        const left = f.line.leave(ferret);
        return left === undefined
          ? undefined
          : {
              left,
              result: { ok: false as const, error: { code: 'failed' as const, reason: 'the harness is missing' } },
            };
      },
      stop: async () => {},
      tell: async (lead, ferret, text) => {
        f.told.push({ lead, ferret, text });
      },
      nameOf: () => 'nova',
      nowMs: () => Date.parse('2026-12-22T10:06:00.000Z'),
      log: { warn: () => {} },
    });
    await failing.run(signal);
    await failing.run(signal);
    expect(f.told).toEqual([
      {
        lead: 'lead',
        ferret: 'a',
        text: 'nova could not start after waiting 6 min for memory: the harness is missing. Do it yourself, or ask again.',
      },
    ]);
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
      leadState: () => 'alive',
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
    f.state.leads.set('lead', 'ended');
    f.state.now += LEAD_ENDED_GRACE_MS * 2;
    const stop = new AbortController();
    stop.abort();
    await f.tick.run(stop.signal);
    expect(f.stopped).toEqual([]);
  });
});

describe('the notice to the asker', () => {
  test('a cancelled start says it never started', () => {
    expect(
      cancelledNotice(
        'nova',
        { since: '2026-12-22T10:00:00.000Z', waitingFor: 'memory' },
        Date.parse('2026-12-22T10:06:00.000Z'),
      ),
    ).toBe('nova never started: it was cancelled after waiting 6 min for memory. Do it yourself, or ask again.');
    expect(
      failedNotice(
        'nova',
        { since: '2026-12-22T10:00:00.000Z', waitingFor: 'disk' },
        Date.parse('2026-12-22T10:00:10.000Z'),
        'no pane',
      ),
    ).toBe('nova could not start after waiting under a minute for disk space: no pane. Do it yourself, or ask again.');
  });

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
