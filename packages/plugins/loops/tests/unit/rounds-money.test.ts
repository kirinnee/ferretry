import { describe, expect, test } from 'bun:test';
import { DEFAULT_MACHINE_LOOP_CEILING, DEFAULT_PROJECT_LOOP_SETTINGS, effectiveLimits } from '../../contract/index.ts';
import {
  decideMoney,
  MONEY_UNKNOWN_GRACE_MS,
  type MoneyInput,
  type MoneySession,
} from '../../daemon/lib/rounds/money.ts';
import { moneySource } from '../../daemon/lib/rounds/money-source.ts';
import type { SessionSpend } from '@ferretry/plugin-usage/contract';

const run = { task: 'F12', generation: 1, project: 'invented-project', startedAt: 100 };
const limits = effectiveLimits({ budget: {}, stop: {} }, DEFAULT_PROJECT_LOOP_SETTINGS, DEFAULT_MACHINE_LOOP_CEILING);
const input = (patch: Partial<MoneyInput> = {}): MoneyInput => ({
  run,
  runs: [run],
  sessions: [],
  limits,
  now: 1000,
  day: { startMs: 0, endMs: 10_000 },
  start: true,
  unknownForMs: 0,
  reserveUsd: 0.5,
  ...patch,
});
const session = (patch: Partial<MoneySession> = {}): MoneySession => ({
  id: 'invented-builder',
  ...run,
  startedAt: 100,
  endedAt: null,
  live: true,
  usdMicros: 0,
  ...patch,
});
const spend = (patch: Partial<Extract<SessionSpend, { status: 'read' | 'partial' }>> = {}): SessionSpend => ({
  status: 'read',
  readAtMs: 1000,
  turns: 1,
  calls: 1,
  inputTokens: 1,
  cachedInputTokens: 0,
  outputTokens: 1,
  cost: { usdMicros: 1_250_000, unpricedCalls: 0 },
  ...patch,
});

describe('money admission and the live stop', () => {
  test('a fresh run may start even under the small default: reserve is capped at a tenth', () => {
    expect(decideMoney(input({ reserveUsd: 28 })).kind).toBe('allow');
  });
  test('reserve includes every live member and the new ferret, refusing at equality', () => {
    const result = decideMoney(input({ sessions: [session({ usdMicros: 2_400_000 })] }));
    expect(result.kind).toBe('refuse');
    if (result.kind === 'allow') throw new Error('expected refusal');
    expect(result.bound?.reservedUsd).toBe(0.6);
    expect(result.bound?.scope).toBe('run');
  });
  test('the live stop uses real spend without the reserve', () => {
    expect(decideMoney(input({ start: false, sessions: [session({ usdMicros: 2_900_000 })] })).kind).toBe('allow');
    const result = decideMoney(input({ start: false, sessions: [session({ usdMicros: 3_120_000 })] }));
    expect(result.kind).toBe('stop');
    if (result.kind !== 'allow') expect(result.sentence).toBe('Used $3.12. The limit for one run is $3.00.');
  });
  test('two tasks share project and machine day spend', () => {
    const project = { ...DEFAULT_PROJECT_LOOP_SETTINGS, usdPerDay: 4 };
    const cap = effectiveLimits({ budget: {}, stop: {} }, project, DEFAULT_MACHINE_LOOP_CEILING);
    const result = decideMoney(input({ limits: cap, sessions: [session({ task: 'F13', usdMicros: 4_010_000 })] }));
    expect(result.kind).toBe('stop');
    if (result.kind !== 'allow') expect(result.bound?.scope).toBe('project-day');
  });
  test('a different project counts only against the machine day', () => {
    const result = decideMoney(
      input({ sessions: [session({ task: 'F13', project: 'another-project', usdMicros: 40_010_000 })] }),
    );
    expect(result.kind).toBe('stop');
    if (result.kind !== 'allow') expect(result.bound?.scope).toBe('machine-day');
  });
  test('older generations of this task still count against its day', () => {
    const result = decideMoney(
      input({ sessions: [session({ generation: 0, endedAt: 900, live: false, usdMicros: 5_120_000 })] }),
    );
    expect(result.kind).toBe('stop');
    if (result.kind !== 'allow')
      expect(result.sentence).toContain('This task used $5.12 today. Its limit is $5.00 a day.');
  });
  test('a session crossing midnight counts whole on both days; earlier ended sessions do not', () => {
    const crossing = session({ task: 'F13', startedAt: -1000, usdMicros: 40_100_000 });
    expect(decideMoney(input({ sessions: [crossing] })).kind).toBe('stop');
    expect(decideMoney(input({ sessions: [{ ...crossing, endedAt: -1, live: false }] })).kind).toBe('allow');
  });
  test('a root and a helper of a helper each count once, even if the root appears twice', () => {
    const root = session({ usdMicros: 1_000_000 });
    const result = decideMoney(
      input({
        sessions: [
          root,
          root,
          session({ id: 'helper', usdMicros: 1_000_000 }),
          session({ id: 'grandchild', usdMicros: 1_000_000 }),
        ],
      }),
    );
    expect(result.kind).toBe('stop');
    if (result.kind !== 'allow') expect(result.bound?.usedUsd).toBe(3);
  });
  test('unknown spend blocks starts immediately and stops after five observed minutes', () => {
    const unknown = session({ usdMicros: undefined, unknown: 'The model has no price.' });
    expect(decideMoney(input({ sessions: [unknown] })).kind).toBe('refuse');
    expect(decideMoney(input({ sessions: [unknown], unknownForMs: MONEY_UNKNOWN_GRACE_MS - 1 })).kind).toBe('refuse');
    expect(decideMoney(input({ sessions: [unknown], unknownForMs: MONEY_UNKNOWN_GRACE_MS })).kind).toBe('stop');
  });
  test('an ended unreadable session has the same grace; a known floor still enforces the limit', () => {
    const unknown = session({ live: false, endedAt: 500, unknown: 'Transcript unreadable.', usdMicros: 0 });
    expect(decideMoney(input({ sessions: [unknown], start: false })).kind).toBe('refuse');
    expect(decideMoney(input({ sessions: [{ ...unknown, usdMicros: 3_000_000 }], start: false })).kind).toBe('stop');
  });
  test('per-day run counts do not charge another role in an existing run', () => {
    const runs = Array.from({ length: 8 }, (_, i) => ({ ...run, generation: i + 1 }));
    expect(decideMoney(input({ runs })).kind).toBe('allow');
    expect(decideMoney(input({ runs, run: { ...run, generation: 9 } })).kind).toBe('refuse');
  });
});

describe('Usage is the source of money', () => {
  test('a subscription session uses the same transcript list price as any other', async () => {
    const source = moneySource({
      usage: () => ({ sessionSpend: async () => new Map([['invented-builder', spend()]]) }),
      rememberFinal: async () => {},
    });
    expect((await source.read([session()]))[0]?.usdMicros).toBe(1_250_000);
  });
  test('Usage off or throwing is unknown, never zero', async () => {
    for (const usage of [
      () => undefined,
      () => ({
        sessionSpend: async (): Promise<ReadonlyMap<string, SessionSpend>> => {
          throw new Error('off');
        },
      }),
    ]) {
      const source = moneySource({ usage, rememberFinal: async () => {} });
      const read = (await source.read([session()]))[0];
      expect(read?.usdMicros).toBeUndefined();
      expect(read?.unknown).toContain('could not be reached');
    }
  });
  test('a partial read and an unpriced request keep their known floor and say why', async () => {
    for (const reading of [
      spend({ status: 'partial', note: 'Still reading.' }),
      spend({ cost: { usdMicros: 1_250_000, unpricedCalls: 1, why: 'No price for invented-opus.' } }),
    ]) {
      const source = moneySource({
        usage: () => ({ sessionSpend: async () => new Map([['invented-builder', reading]]) }),
        rememberFinal: async () => {},
      });
      const read = (await source.read([session()]))[0];
      expect(read?.usdMicros).toBe(1_250_000);
      expect(read?.unknown).toBeDefined();
    }
  });
  test('final spend survives an archived role without asking Usage for its vanished transcript', async () => {
    let asked = false;
    const source = moneySource({
      usage: () => ({
        sessionSpend: async () => {
          asked = true;
          return new Map();
        },
      }),
      rememberFinal: async () => {},
    });
    const read = (await source.read([{ ...session({ live: false, endedAt: 500 }), finalUsdMicros: 2_345_678 }]))[0];
    expect(read?.usdMicros).toBe(2_345_678);
    expect(read?.unknown).toBeUndefined();
    expect(asked).toBe(false);
  });
  test('only a whole read begun after the stop is persisted as final', async () => {
    const remembered: number[] = [];
    for (const reading of [spend({ readAtMs: 100 }), spend({ status: 'partial' }), spend()]) {
      const source = moneySource({
        usage: () => ({ sessionSpend: async () => new Map([['invented-builder', reading]]) }),
        rememberFinal: async (_id, micros) => {
          remembered.push(micros);
        },
      });
      await source.read([session({ live: false, endedAt: 500 })]);
    }
    expect(remembered).toEqual([1_250_000]);
  });
  test('a ferret later in run B counts from B’s starting snapshot while A keeps its final', async () => {
    const source = moneySource({
      usage: () => ({
        sessionSpend: async () =>
          new Map([['invented-builder', spend({ cost: { usdMicros: 9_000_000, unpricedCalls: 0 } })]]),
      }),
      rememberFinal: async () => {},
    });
    const readings = await source.read([
      { ...session({ live: false, endedAt: 500 }), closed: true, startUsdMicros: 0, finalUsdMicros: 2_000_000 },
      { ...session({ task: 'F13', startedAt: 700 }), startUsdMicros: 7_000_000 },
    ]);
    expect(readings.map(read => read.usdMicros)).toEqual([2_000_000, 2_000_000]);
    const cap = effectiveLimits({ budget: {}, stop: {} }, DEFAULT_PROJECT_LOOP_SETTINGS, {
      ...DEFAULT_MACHINE_LOOP_CEILING,
      usdPerDay: 4,
    });
    expect(decideMoney(input({ limits: cap, sessions: readings })).kind).toBe('stop');
  });
  test('hand use after the membership closes never grows the old run’s sum', async () => {
    const source = moneySource({
      usage: () => ({
        sessionSpend: async () =>
          new Map([['invented-builder', spend({ cost: { usdMicros: 90_000_000, unpricedCalls: 0 } })]]),
      }),
      rememberFinal: async () => {},
    });
    const read = (
      await source.read([
        {
          ...session({ live: false, endedAt: 500 }),
          closed: true,
          startUsdMicros: 1_000_000,
          finalUsdMicros: 3_000_000,
        },
      ])
    )[0];
    expect(read?.usdMicros).toBe(2_000_000);
  });
  test('a lower bound frozen after the finishing wait stays a lower bound', async () => {
    const source = moneySource({ usage: () => undefined, rememberFinal: async () => {} });
    const read = (
      await source.read([
        { ...session({ live: false, endedAt: 500 }), closed: true, finalUsdMicros: 3_000_000, finalPartial: true },
      ])
    )[0];
    expect(read?.usdMicros).toBe(3_000_000);
    expect(read?.unknown).toBeUndefined();
    expect(read?.finalPartial).toBe(true);
  });
});
