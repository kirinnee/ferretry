import { describe, expect, test } from 'bun:test';
import { err, ok } from '@ferretry/std';
import type { MachineHold } from '@ferretry/kernel/contract';
import { AGENT_ORIGIN, type StartFailure } from '../../../../contract/index.ts';
import type { QueuedStart } from '../../../../contract/state/start-queue.state.ts';
import { ferretId, T0 } from '../../../../contract/testing/index.ts';
import { StartLine } from '../../../../daemon/lib/ferrets/start-line.ts';
import {
  CPU_ONLY_AFTER_MS,
  CPU_ONLY_EVERY_MS,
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
    release: undefined as (() => Promise<void>) | undefined,
    failure: undefined as StartFailure | undefined,
    /** Members the money door could not answer yet: they stay in the line. */
    stays: new Set<string>(),
    /** Runs while a member is being released (the machine or the signal may change meanwhile). */
    during: undefined as (() => void) | undefined,
  };
  const released: string[] = [];
  const shown = new Map<string, string>();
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
    show: (ferret, waiting) => {
      if (waiting === undefined) shown.delete(ferret);
      else shown.set(ferret, waiting.condition ?? '');
    },
    now: () => T0,
  });
  const tick = new StartQueueTick({
    line,
    candidates: () => [...files.keys()].map(id => ferretId(id)),
    hold: () => state.hold,
    leadState: ferret => state.leads.get(ferret) ?? 'ended',
    release: async ferret => {
      released.push(ferret);
      await state.release?.();
      state.during?.();
      if (state.stays.has(ferret)) {
        line.waitsForMoney(ferretId(ferret), true);
        return 'stays';
      }
      const left = line.leave(ferret);
      return left === undefined
        ? undefined
        : { left, result: state.failure === undefined ? ok(ferret) : err(state.failure) };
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
  return { state, tick, line, released, stopped, told, shown };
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

/** CPU-only exceptions share one spacing across the whole line. */
const CPU_ONLY: MachineHold = { reason: 'load', holdStarts: true, shedOptional: true, cpuOnly: true };

async function looks(f: ReturnType<typeof fixture>, count: number, step = 5_000): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    f.state.now += step;
    await f.tick.run(signal);
  }
}

async function cpuLine(files = FILES()) {
  const f = fixture(files);
  f.state.hold = CPU_ONLY;
  f.state.now = Date.parse('2026-12-22T11:00:00.000Z');
  await f.tick.run(signal);
  return f;
}

describe('a start that waited while only the CPU is busy', () => {
  test('pins the five-minute age and two-minute spacing', () => {
    expect(CPU_ONLY_AFTER_MS).toBe(300_000);
    expect(CPU_ONLY_EVERY_MS).toBe(120_000);
  });

  test('goes at five minutes of queue age, then waits two minutes and twelve looks', async () => {
    const f = fixture(FILES());
    f.state.hold = CPU_ONLY;
    f.state.now = Date.parse('2026-12-22T10:00:00.000Z');
    await f.tick.run(signal);
    await looks(f, 12);
    f.state.now = Date.parse('2026-12-22T10:00:00.000Z') + 299_999;
    await f.tick.run(signal);
    expect(f.released).toEqual([]);
    f.state.now += 1;
    await f.tick.run(signal);
    expect(f.released).toEqual(['a']);
    await looks(f, 23);
    expect(f.released).toEqual(['a']);
    await looks(f, 1);
    expect(f.released).toEqual(['a', 'b']);
  });

  test('a restart waits a full two minutes after rebuilding, with C already in the initial files', async () => {
    const files = FILES();
    files.set('c', doc('2026-12-22T10:02:00.000Z', 'lead'));
    const first = await cpuLine(files);
    await looks(first, 24);
    expect(first.released).toEqual(['a']);
    files.delete('a');
    const second = fixture(files);
    second.state.hold = CPU_ONLY;
    second.state.now = first.state.now + 60_000;
    const rebuiltAt = second.state.now;
    await second.tick.run(signal);
    expect(second.line.size()).toBe(2);
    await looks(second, 23);
    second.state.now = rebuiltAt + 119_999;
    await second.tick.run(signal);
    expect(second.released).toEqual([]);
    second.state.now += 1;
    await second.tick.run(signal);
    expect(second.released).toEqual(['b']);
    await looks(second, 23);
    expect(second.released).toEqual(['b']);
    await looks(second, 1);
    expect(second.released).toEqual(['b', 'c']);
  });

  test('a forward clock step still needs twelve looks since the last exception', async () => {
    const f = await cpuLine();
    await looks(f, 24);
    expect(f.released).toEqual(['a']);
    f.state.now += 3_600_000;
    await looks(f, 11, 0);
    expect(f.released).toEqual(['a']);
    await looks(f, 1, 0);
    expect(f.released).toEqual(['a', 'b']);
  });

  test('a backward clock step restarts the wall spacing instead of waiting for the old clock', async () => {
    const f = await cpuLine();
    await looks(f, 24);
    expect(f.released).toEqual(['a']);
    f.state.now -= 600_000;
    const resetAt = f.state.now;
    await f.tick.run(signal);
    await looks(f, 23);
    f.state.now = resetAt + 119_999;
    await f.tick.run(signal);
    expect(f.released).toEqual(['a']);
    f.state.now += 1;
    await f.tick.run(signal);
    expect(f.released).toEqual(['a', 'b']);
  });

  test.each([
    [115_000, 110_000],
    [600_000, 300_000],
  ] as const)('a rollback from +%i to +%i above the spacing anchor starts a new window', async (before, after) => {
    const f = await cpuLine();
    await looks(f, 24);
    const anchor = f.state.now;
    f.state.hold = HELD;
    await looks(f, 12, 0);
    f.state.now = anchor + before;
    await f.tick.run(signal);
    f.state.now = anchor + after;
    f.state.hold = CPU_ONLY;
    await f.tick.run(signal);
    expect(f.released).toEqual(['a']);
    await looks(f, 23);
    expect(f.released).toEqual(['a']);
    await looks(f, 1);
    expect(f.released).toEqual(['a', 'b']);
  });

  test('a rollback is measured against release completion, including time spent in the release', async () => {
    const f = await cpuLine();
    f.state.release = async () => {
      f.state.now += 120_000;
    };
    await looks(f, 24);
    expect(f.released).toEqual(['a']);
    f.state.release = undefined;
    f.state.now -= 60_000;
    await f.tick.run(signal);
    await looks(f, 23);
    expect(f.released).toEqual(['a']);
    await looks(f, 1);
    expect(f.released).toEqual(['a', 'b']);
  });

  test.each(['success', 'failure', 'throw'] as const)(
    'spacing starts again at release completion (%s)',
    async outcome => {
      const f = await cpuLine();
      await looks(f, 23);
      expect(f.released).toEqual([]);
      let finish: (() => void) | undefined;
      f.state.release = () =>
        new Promise<void>((resolve, reject) => {
          finish = outcome === 'throw' ? () => reject(new Error('no pane')) : resolve;
        });
      if (outcome === 'failure') f.state.failure = { code: 'failed', reason: 'no pane' };
      f.state.now += 5_000;
      const running = f.tick.run(signal);
      // stopOrphans and the release are asynchronous; let the release reach its deferred completion.
      for (let i = 0; i < 8; i += 1) await Promise.resolve();
      expect(finish).toBeDefined();
      expect(f.released).toEqual(['a']);
      f.state.now += 120_000;
      finish?.();
      await running;
      if (outcome === 'throw') f.line.leave(ferretId('a'));
      f.state.release = undefined;
      f.state.failure = undefined;
      await looks(f, 23);
      expect(f.released).toEqual(['a']);
      await looks(f, 1);
      expect(f.released).toEqual(['a', 'b']);
    },
  );

  test('passes the oldest down lead, then shares spacing between two live leads', async () => {
    const f = await cpuLine(
      new Map([
        ['a', doc('2026-12-22T10:00:00.000Z', 'away')],
        ['b', doc('2026-12-22T10:01:00.000Z', 'lead')],
        ['c', doc('2026-12-22T10:02:00.000Z', 'other')],
      ]),
    );
    f.state.leads.set('away', 'down');
    f.state.leads.set('other', 'alive');
    await looks(f, 24);
    expect(f.released).toEqual(['b']);
    expect(f.line.has(ferretId('a'))).toBe(true);
    await looks(f, 23);
    expect(f.released).toEqual(['b']);
    await looks(f, 1);
    expect(f.released).toEqual(['b', 'c']);
    expect(f.told.map(each => each.lead)).toEqual(['lead', 'other']);
  });

  test.each([
    ['the load is high but memory is low', { reason: 'memory', holdStarts: true, shedOptional: true } as MachineHold],
    ['the disk is nearly full', { reason: 'disk', holdStarts: true, shedOptional: true } as MachineHold],
    [
      'the daemon holds too much memory',
      { reason: 'daemon-memory', holdStarts: true, shedOptional: true } as MachineHold,
    ],
    ['the daemon loop is slow', { reason: 'delay', holdStarts: true, shedOptional: true } as MachineHold],
    ['a load hold that is not the CPU alone', { reason: 'load', holdStarts: true, shedOptional: true } as MachineHold],
    ['no reading', undefined],
  ])('never goes, however long it waited, while %s', async (_name, hold) => {
    const f = await cpuLine();
    f.state.hold = hold;
    f.state.now += 86_400_000;
    await looks(f, 24);
    expect(f.released).toEqual([]);
    expect(f.line.size()).toBe(2);
  });

  test('a helper whose lead is down never starts through the exception', async () => {
    const f = await cpuLine();
    f.state.leads.set('lead', 'down');
    await looks(f, 24);
    expect(f.released).toEqual([]);
  });
});

describe('a member the money door could not answer yet', () => {
  const OLD = () =>
    new Map<string, QueuedStart>([
      ['a', doc('2026-12-22T09:00:00.000Z', 'lead')],
      ['b', doc('2026-12-22T09:01:00.000Z', 'other')],
    ]);

  test('costs no CPU slot: with only the CPU busy, the next in line starts in the same look', async () => {
    const f = fixture(OLD());
    f.state.leads.set('other', 'alive');
    f.state.hold = CPU_ONLY;
    f.state.now = Date.parse('2026-12-22T10:00:00.000Z');
    await f.tick.run(signal);
    f.state.stays.add('a');
    await looks(f, 24);
    expect(f.released).toEqual(['a', 'b']);
    expect(f.line.has(ferretId('a'))).toBe(true);
    expect(f.line.has(ferretId('b'))).toBe(false);
  });

  test('the same unread member does not take the slot again every minute: the others still start', async () => {
    const f = fixture(OLD());
    f.state.leads.set('other', 'alive');
    f.state.hold = CPU_ONLY;
    f.state.now = Date.parse('2026-12-22T10:00:00.000Z');
    f.state.stays.add('a');
    await f.tick.run(signal);
    await looks(f, 24);
    expect(f.released).toEqual(['a', 'b']);
  });

  test('the door is asked once per lead in a look: its other helpers are skipped after one passes', async () => {
    const files = FILES();
    files.set('c', doc('2026-12-22T10:02:00.000Z', 'other'));
    const f = fixture(files);
    f.state.leads.set('other', 'alive');
    f.state.hold = OPEN;
    await f.tick.run(signal);
    f.state.stays.add('a');
    await f.tick.run(signal);
    expect(f.released).toEqual(['a', 'c']);
  });

  test('g5: a member the door held says so; when the look ends at the computer’s hold it no longer says "waiting for the money check"', async () => {
    const f = fixture(FILES());
    f.state.hold = OPEN;
    await f.tick.run(signal);
    f.state.stays.add('a');
    await f.tick.run(signal);
    expect(f.shown.get('a')).toContain('waiting for the money check');
    f.state.hold = undefined;
    await f.tick.run(signal);
    expect(f.shown.get('a')).not.toContain('money');
  });

  test('the lead’s notice names the money check when the money door held the member last, never the memory', async () => {
    const f = fixture(FILES());
    f.state.hold = OPEN;
    await f.tick.run(signal);
    f.state.stays.add('a');
    await f.tick.run(signal);
    f.state.stays.delete('a');
    await f.tick.run(signal);
    expect(f.told).toHaveLength(1);
    expect(f.told[0]?.text).toContain('for the money check of its task');
    expect(f.told[0]?.text).not.toContain('memory');
  });

  test('k4: a member the door held in THIS look keeps its words when the machine then holds; the next look that never reaches the door clears them', async () => {
    const files = new Map<string, QueuedStart>([
      ['a', doc('2026-12-22T10:00:00.000Z', 'lead')],
      ['b', doc('2026-12-22T10:01:00.000Z', 'other')],
    ]);
    const f = fixture(files);
    f.state.leads.set('other', 'alive');
    f.state.hold = OPEN;
    await f.tick.run(signal);
    f.state.stays.add('a');
    f.state.during = () => {
      f.state.hold = HELD;
    };
    await f.tick.run(signal);
    expect(f.shown.get('a')).toContain('waiting for the money check');
    f.state.during = undefined;
    await f.tick.run(signal);
    expect(f.shown.get('a')).not.toContain('money');
  });

  test('the machine is read again after a stay, and an aborted look stops at once', async () => {
    const files = new Map<string, QueuedStart>([
      ['a', doc('2026-12-22T10:00:00.000Z', 'lead')],
      ['b', doc('2026-12-22T10:01:00.000Z', 'other')],
    ]);
    const f = fixture(files);
    f.state.leads.set('other', 'alive');
    f.state.hold = OPEN;
    await f.tick.run(signal);
    f.state.stays.add('a');
    f.state.during = () => {
      f.state.hold = HELD;
    };
    await f.tick.run(signal);
    expect(f.released).toEqual(['a']);
    const aborting = new AbortController();
    f.state.hold = OPEN;
    f.state.during = () => aborting.abort();
    await f.tick.run(aborting.signal);
    expect(f.released).toEqual(['a', 'a']);
  });
});
