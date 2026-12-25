import { describe, expect, it } from 'bun:test';
import { limitsAdapter } from '../../daemon/lib/rounds/adapters.ts';
import { Reconciler } from '../../daemon/lib/reconcile.ts';
import { LOOP_CEILING_CONFIG, LOOP_PROJECTS_CONFIG, LOOPS_CONFIG } from '../../contract/config.ts';
import { type DeadKey, MACHINE_DEAD_KEYS, PROJECT_DEAD_KEYS } from '../../contract/not-in-effect.ts';
import { DEFAULT_MACHINE_LOOP_CEILING, DEFAULT_PROJECT_LOOP_SETTINGS } from '../../contract/limits.ts';

const messageOf = (notes: readonly (string | { readonly message: string })[]): readonly string[] =>
  notes.map(note => (typeof note === 'string' ? note : note.message));

/** The file with ONE key set far from its default (a path of keys becomes nested objects). */
const withKey = (key: DeadKey, value: number): Record<string, unknown> =>
  key.path.reduceRight<unknown>((inner, name) => ({ [name]: inner }), value) as Record<string, unknown>;

/** Every listed key set far from its default, in one object. */
const withAll = (dead: readonly DeadKey[], value: number): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const key of dead) {
    let at = out;
    for (const name of key.path.slice(0, -1)) {
      const next = (at[name] ?? {}) as Record<string, unknown>;
      at[name] = next;
      at = next;
    }
    at[key.path.at(-1) as string] = value;
  }
  return out;
};

describe('loop limits that nothing acts on', () => {
  it('should say so once per file, naming each changed key, money first', () => {
    const machine = messageOf(LOOP_CEILING_CONFIG.notes?.({ usdPerDay: 1, queueMax: 2, concurrentRuns: 1 }) ?? []);
    expect(machine).toHaveLength(1);
    expect(machine[0]).toContain('(usdPerDay)');
    expect(machine[0]).toContain('(queueMax)');
    expect(machine[0]?.split('What holds today')[0]).not.toContain('concurrentRuns');
    expect(machine[0]?.indexOf('usdPerDay')).toBeLessThan(machine[0]?.indexOf('queueMax') ?? 0);
    const project = messageOf(LOOP_PROJECTS_CONFIG.notes?.(withAll(PROJECT_DEAD_KEYS, 7)) ?? []);
    expect(project).toHaveLength(1);
    for (const key of PROJECT_DEAD_KEYS) expect(project[0]).toContain(key.words);
  });

  it('should keep every money line ahead of the others', () => {
    for (const dead of [MACHINE_DEAD_KEYS, PROJECT_DEAD_KEYS]) {
      const isMoney = (key: DeadKey): boolean => /spend|money/u.test(key.words);
      const firstOther = dead.findIndex(key => !isMoney(key));
      expect(dead.slice(firstOther).some(isMoney)).toBe(false);
    }
  });

  it('should say nothing for a file at its defaults, or a key the runner reads', () => {
    expect(LOOP_CEILING_CONFIG.notes?.({})).toEqual([]);
    expect(LOOP_CEILING_CONFIG.notes?.({ ...DEFAULT_MACHINE_LOOP_CEILING })).toEqual([]);
    expect(LOOP_CEILING_CONFIG.notes?.({ concurrentRuns: 1 })).toEqual([]);
    expect(LOOP_PROJECTS_CONFIG.notes?.({ ...DEFAULT_PROJECT_LOOP_SETTINGS })).toEqual([]);
    expect(LOOP_PROJECTS_CONFIG.notes?.({ concurrentRuns: 1, run: { minutes: 5 } })).toEqual([]);
  });

  it('should name each listed key alone when it alone is changed', () => {
    for (const key of MACHINE_DEAD_KEYS)
      expect(messageOf(LOOP_CEILING_CONFIG.notes?.(withKey(key, 7)) ?? [])[0]).toContain(key.words);
    for (const key of PROJECT_DEAD_KEYS)
      expect(messageOf(LOOP_PROJECTS_CONFIG.notes?.(withKey(key, 7)) ?? [])[0]).toContain(key.words);
  });

  it("should change nothing in the runner's only reader of these limits (the proof the warning is true)", async () => {
    // `limitsAdapter` is the ONLY channel by which the runner learns a limit (rounds/ports.ts RoundLimits: gate, ceiling, roleMs).
    const readers = (machine: unknown, project: unknown) => {
      const gates: string[] = [];
      const limits = limitsAdapter({
        reconciler: {
          startGate: async name => {
            gates.push(name);
            return { open: true as const };
          },
        },
        machine: () => machine as never,
        project: () => project as never,
      });
      return { limits, gates };
    };
    const base = readers(
      { ...DEFAULT_MACHINE_LOOP_CEILING },
      {
        ...DEFAULT_PROJECT_LOOP_SETTINGS,
        run: { ...DEFAULT_PROJECT_LOOP_SETTINGS.run },
        perLoop: { ...DEFAULT_PROJECT_LOOP_SETTINGS.perLoop },
      },
    );
    const changed = readers(
      { ...DEFAULT_MACHINE_LOOP_CEILING, ...withAll(MACHINE_DEAD_KEYS, 1) },
      {
        ...DEFAULT_PROJECT_LOOP_SETTINGS,
        ...withAll(
          PROJECT_DEAD_KEYS.filter(key => key.path.length === 1),
          1,
        ),
        run: { ...DEFAULT_PROJECT_LOOP_SETTINGS.run, usd: 1 },
        perLoop: { usdPerDay: 1, runsPerDay: 1, maxRuns: 1, concurrent: 9 },
      },
    );
    expect(changed.limits.ceiling('p')).toEqual(base.limits.ceiling('p'));
    expect(changed.limits.roleMs('p', 'builder')).toBe(base.limits.roleMs('p', 'builder'));
    expect(await changed.limits.gate('p')).toEqual(await base.limits.gate('p'));
    expect(changed.gates).toEqual(base.gates);
  });
});

describe('a loop file that is on', () => {
  const file = (extra: Record<string, unknown>) => ({ enabled: true, ...extra });

  it('should say once that nothing starts a run from it, only for a file that is on', () => {
    const on = messageOf(LOOPS_CONFIG.notes?.(file({})) ?? []);
    expect(on).toHaveLength(1);
    expect(on[0]).toContain('nothing starts a run');
    expect(LOOPS_CONFIG.notes?.({ enabled: false })).toEqual([]);
    expect(LOOPS_CONFIG.notes?.({})).toEqual([]);
  });

  it('should change nothing in the daemon when its trigger, budget or stop rule changes (the proof)', async () => {
    // The Reconciler is the only reader of a loop file: it writes the row's state and etag, whatever else the file says.
    const written = async (loop: Record<string, unknown>) => {
      const statements: unknown[] = [];
      const reconciler = new Reconciler(
        {
          bySlug: async () => undefined,
          page: async () => [],
          writeSelf: async (_id: string, _payload: unknown, sql: unknown[]) => {
            statements.push(sql);
          },
        } as never,
        {
          collection: () => ({ get: () => loop, keys: () => ['nightly'].values(), has: () => true }),
          etag: async () => 'e1',
          fileState: () => ({ state: 'valid', inEffect: true }),
        } as never,
        () => 0,
      );
      await reconciler.slug('nightly');
      return statements;
    };
    const plain = { project: 'unfiled', enabled: true };
    const busy = {
      ...plain,
      on: { every: '*/5 * * * *' },
      tz: 'Europe/Paris',
      budget: { minutes: 1, runsPerDay: 1, usdPerDay: 1, usdPerRun: 1, concurrent: 1 },
      stop: { maxRuns: 1, haltAfter: 1, until: 'outcome.done' },
      report: { card: 'none', ask: 'never' },
    };
    expect(await written(busy)).toEqual(await written(plain));
  });
});
