import { describe, expect, test } from 'bun:test';
import { fakeWarden, wardenConformance } from '../../contract/testing/index.ts';
import {
  DEFAULT_WARDEN_CONFIG,
  effectiveWardenConfig,
  jobsUnderMoves,
  MIN_WARDEN_STALE_AFTER_MS,
  WardenAnomalyKindSchema,
  WardenConfigSchema,
  WardenFileSchema,
  type WardenFile,
  WardenLeaveRequestSchema,
  WardenRunRequestSchema,
  wardenLoosens,
  wardenNotes,
} from '../../contract/index.ts';

wardenConformance('fakeWarden', () => fakeWarden());

describe('warden wire schemas', () => {
  test('the default settings are valid and free: both triage layers off, stop never alone', () => {
    expect(WardenConfigSchema.safeParse(DEFAULT_WARDEN_CONFIG).success).toBe(true);
    expect(DEFAULT_WARDEN_CONFIG.layers).toEqual({ jev: false, llm: false });
    expect(DEFAULT_WARDEN_CONFIG.mayActAlone.stop).toBe(false);
  });
  test('moving a ferret that ran out of tokens is ON by default, and an explicit false is kept as written', () => {
    expect(DEFAULT_WARDEN_CONFIG.autoMove.enabled).toBe(true);
    expect(effectiveWardenConfig({}).autoMove.enabled).toBe(true);
    expect(effectiveWardenConfig({ autoMove: { targets: ['personal-a'] } }).autoMove).toMatchObject({
      enabled: true,
      targets: ['personal-a'],
    });
    expect(effectiveWardenConfig({ autoMove: { enabled: false } }).autoMove.enabled).toBe(false);
  });
  test('moves ON by default is no loosening, but turning an explicit false back on is held', () => {
    expect(wardenLoosens({}, { autoMove: { when: ['rate_limited'] } })).toEqual([]);
    expect(wardenLoosens({ autoMove: { enabled: false } }, {})).toEqual([
      'The Warden may move a ferret to another login: by itself between logins that have "Allow automatic moves" on, otherwise it asks you',
      "The Warden may stop a ferret's background jobs to move it",
    ]);
  });
  test('budget_exceeded is not offered by default, still reads from a file, never holds an edit, and is called "not active yet"', () => {
    expect(DEFAULT_WARDEN_CONFIG.autoMove.when).toEqual(['rate_limited', 'login_ended']);
    const named = { autoMove: { when: ['rate_limited', 'budget_exceeded'] as const } };
    expect(WardenFileSchema.safeParse({ autoMove: { when: ['budget_exceeded'] } }).success).toBe(true);
    expect(wardenLoosens({}, { autoMove: { when: ['budget_exceeded'] } })).toEqual([]);
    expect(wardenNotes(named)).toEqual([expect.stringContaining('"budget_exceeded", which is not active yet')]);
    expect(wardenNotes({ autoMove: { when: ['rate_limited'] } })).toEqual([]);
    // autoMove.waitMinutes is in effect (proved in auto-move-service.test.ts): changing it is never warned about.
    expect(wardenNotes({ autoMove: { waitMinutes: 30 } })).toEqual([]);
    expect(wardenNotes({ autoMove: { waitMinutes: 10 } })).toEqual([]);
    expect(wardenNotes({ autoMove: { waitMinutes: 30, when: ['budget_exceeded'] } })).toHaveLength(1);
    // Nor is forceStopBackground: it does what it says.
    expect(wardenNotes({ autoMove: { forceStopBackground: true, waitMinutes: 30 } })).toEqual([]);
    expect(wardenNotes({ autoMove: { forceStopBackground: false } })).toEqual([]);
    expect(wardenNotes({})).toEqual([]);
    expect(wardenNotes(undefined)).toEqual([]);
  });
  test('the file refuses the old single `triage` key and any unknown key', () => {
    expect(WardenFileSchema.safeParse({ triage: 'jev' }).success).toBe(false);
    expect(WardenFileSchema.safeParse({ caps: { jevUsdPerDay: 1 } }).success).toBe(true);
    expect(WardenFileSchema.safeParse({ caps: { jevUsdPerDay: 1, extra: 2 } }).success).toBe(false);
  });
  test('the sweep runs every 1, 2, 5, 10 or 15 minutes', () => {
    expect(WardenFileSchema.safeParse({ intervalMinutes: 5 }).success).toBe(true);
    expect(WardenFileSchema.safeParse({ intervalMinutes: 3 }).success).toBe(false);
  });
  test('a run does not spawn unless asked, and a leave names how long', () => {
    expect(WardenRunRequestSchema.parse({})).toEqual({ spawn: false });
    expect(WardenLeaveRequestSchema.safeParse({ ferret: 'f1', duration: '2h' }).success).toBe(false);
  });
  test('the orphaned card flag uses the card word', () => {
    expect(WardenAnomalyKindSchema.safeParse('orphaned_card').success).toBe(true);
    expect(WardenAnomalyKindSchema.safeParse('orphaned_task').success).toBe(false);
  });
  test('a file merges over the default one level into each section', () => {
    const config = effectiveWardenConfig({ caps: { jevUsdPerDay: 1 }, intervalMinutes: 5 });
    expect(config.caps).toEqual({ ...DEFAULT_WARDEN_CONFIG.caps, jevUsdPerDay: 1 });
    expect(config.intervalMinutes).toBe(5);
  });
});

describe('warden loosening (§7.2)', () => {
  test('switching a layer on, letting it stop alone or raising a cap loosens', () => {
    expect(wardenLoosens(undefined, { layers: { jev: true } })).toEqual([
      'Jev (TypeSafe AI) gets the end of the screen of ferrets that look stuck, and a short note; it may act where the Warden may, and may spend up to $0.50 a day',
    ]);
    expect(wardenLoosens(undefined, { mayActAlone: { stop: true } })).toEqual([
      'The Warden may stop a ferret by itself',
    ]);
    // The ladder's stop is ON by default, so only turning it back on from off is a loosening.
    expect(wardenLoosens({}, { mayActAlone: { kill: true } })).toEqual([]);
    expect(wardenLoosens({ mayActAlone: { kill: false } }, { mayActAlone: { kill: true } })).toEqual([
      'The Warden may stop, without asking, a ferret that is stuck, or finished and silent when asked',
    ]);
    expect(wardenLoosens({}, { mayActAlone: { kill: false } })).toEqual([]);
    expect(wardenLoosens(undefined, { caps: { investigationUsdPerDay: 5 } })).toEqual([
      'No new investigation starts after $5.00 in a day (was $2.00)',
    ]);
  });
  test('the layer sentences carry the NEW daily cap, also when the switch and the cap change together', () => {
    expect(wardenLoosens(undefined, { layers: { jev: true }, caps: { jevUsdPerDay: 3 } })).toEqual([
      'Jev (TypeSafe AI) gets the end of the screen of ferrets that look stuck, and a short note; it may act where the Warden may, and may spend up to $3.00 a day',
      'Jev may spend $3.00 a day (was $0.50)',
    ]);
    expect(wardenLoosens(undefined, { layers: { llm: true } })).toEqual([
      'An AI on your own login may investigate ferrets that look stuck; no new one starts after $2.00 in a day',
    ]);
    expect(wardenLoosens(undefined, { layers: { llm: true }, caps: { investigationUsdPerDay: 4.5 } })).toEqual([
      'An AI on your own login may investigate ferrets that look stuck; no new one starts after $4.50 in a day',
      'No new investigation starts after $4.50 in a day (was $2.00)',
    ]);
  });
  test('lowering a cap, switching off or an unchanged file does not loosen', () => {
    expect(wardenLoosens({ layers: { jev: true } }, { layers: { jev: false } })).toEqual([]);
    expect(wardenLoosens(undefined, { caps: { jevUsdPerDay: 0.1 }, enabled: false })).toEqual([]);
    expect(wardenLoosens(undefined, {})).toEqual([]);
  });
  /**
   * Today's edit pairs (rebuild-ref `kinds.test.ts`, `wardenLoosening` and `autoMigrateLoosening`) run through 5.0's
   * rule, each with today's sentence: the eight holds 5.0 missed (round-3 review N3).
   */
  const moving = (autoMove: NonNullable<WardenFile['autoMove']>): WardenFile => ({ autoMove });
  const TODAY: readonly (readonly [string, WardenFile, WardenFile, readonly string[]])[] = [
    [
      'lowering the Jev price',
      {},
      { guard: { usdPerMillionInputTokens: 0.01 } },
      ['The Jev cap counts $0.01 per million tokens read (was $0.042), so it stops Jev later'],
    ],
    ['a shorter sweep', {}, { intervalMinutes: 1 }, ['The Warden checks every minute (was every 2 minutes)']],
    [
      'a shorter spawn gap',
      {},
      { minSpawnGapMinutes: 0 },
      ['Investigations may start with no wait between them (was 15 minutes)'],
    ],
    [
      'switching force-stop on while moves are on',
      moving({ enabled: true, forceStopBackground: false }),
      moving({ enabled: true, forceStopBackground: true }),
      ["The Warden may stop a ferret's background jobs to move it"],
    ],
    [
      'adding a trigger',
      moving({ enabled: true, when: ['rate_limited'] }),
      moving({ enabled: true, when: ['rate_limited', 'login_ended'] }),
      ['The Warden may also move a ferret whose login ended'],
    ],
    [
      'naming a new target',
      moving({ enabled: true, targets: ['claude-b'] }),
      moving({ enabled: true, targets: ['claude-b', 'glm-a'] }),
      ['The Warden may move ferrets onto glm-a'],
    ],
    [
      'naming a login where any ready one was allowed',
      moving({ enabled: true }),
      moving({ enabled: true, targets: ['glm-a'] }),
      ['The Warden may move ferrets onto glm-a'],
    ],
    [
      'going from a list to any ready login',
      moving({ enabled: true, targets: ['claude-b'] }),
      moving({ enabled: true, targets: [] }),
      ['The Warden may move ferrets onto any ready login of the same kind'],
    ],
    [
      'lowering the headroom floor',
      moving({ enabled: true, minHeadroomPercent: 20 }),
      moving({ enabled: true, minHeadroomPercent: 5 }),
      ['A login needs only 5% left to be moved onto (was 20%)'],
    ],
  ];
  for (const [name, before, after, sentences] of TODAY)
    test(`T-0034 today's hold: ${name}`, () => {
      expect(wardenLoosens(before, after)).toEqual(sentences);
    });

  const TIGHTER: readonly (readonly [string, WardenFile, WardenFile])[] = [
    ['raising the Jev price', {}, { guard: { usdPerMillionInputTokens: 0.1 } }],
    ['a longer sweep', {}, { intervalMinutes: 5 }],
    ['a longer spawn gap', {}, { minSpawnGapMinutes: 30 }],
    ['switching force-stop off', moving({ enabled: true }), moving({ enabled: true, forceStopBackground: false })],
    // The default (on, 5 minutes) is what a file that names neither key says before and after the update: nothing is loosened by it.
    [
      'a file that never named the job keys, and one that writes the default out',
      moving({ enabled: true }),
      moving({ enabled: true, forceStopBackground: true, waitMinutes: 5 }),
    ],
    // Force-stop acts only while moves are on: switching it on while they are off moves nothing (switching moves on later is held).
    [
      'switching force-stop on while moves are off',
      moving({ enabled: false, forceStopBackground: false }),
      moving({ enabled: false, forceStopBackground: true }),
    ],
    ['dropping a trigger', moving({ enabled: true }), moving({ enabled: true, when: ['rate_limited'] })],
    [
      'dropping a named login',
      moving({ enabled: true, targets: ['claude-b', 'glm-a'] }),
      moving({ enabled: true, targets: ['claude-b'] }),
    ],
    ['raising the headroom floor', moving({ enabled: true }), moving({ enabled: true, minHeadroomPercent: 50 })],
  ];
  for (const [name, before, after] of TIGHTER)
    test(`T-0034 not a loosening, as today: ${name}`, () => {
      expect(wardenLoosens(before, after)).toEqual([]);
    });

  test('T-0034 force-stop already on is held with moves when moves are switched on', () => {
    expect(
      wardenLoosens(
        moving({ enabled: false, forceStopBackground: true }),
        moving({ enabled: true, forceStopBackground: true }),
      ),
    ).toEqual([
      'The Warden may move a ferret to another login: by itself between logins that have "Allow automatic moves" on, otherwise it asks you',
      "The Warden may stop a ferret's background jobs to move it",
    ]);
  });

  test('trusting older usage readings loosens; trusting fewer does not', () => {
    expect(DEFAULT_WARDEN_CONFIG.staleAfterMs).toBe(30_000);
    expect(wardenLoosens(undefined, { staleAfterMs: 300_000 })).toEqual([
      'A login’s usage reading counts as current for 300 seconds (was 30 seconds)',
    ]);
    expect(wardenLoosens({ staleAfterMs: 300_000 }, { staleAfterMs: 10_000 })).toEqual([]);
    expect(wardenLoosens(undefined, { staleAfterMs: 30_000 })).toEqual([]);
  });

  test('a reading is never judged fresh for under 10 s: a smaller age is refused, 10 s is taken', () => {
    expect(WardenFileSchema.safeParse({ staleAfterMs: 9_999 }).success).toBe(false);
    expect(WardenFileSchema.safeParse({ staleAfterMs: 1 }).success).toBe(false);
    expect(WardenFileSchema.safeParse({ staleAfterMs: 10_000 }).success).toBe(true);
    expect(WardenConfigSchema.safeParse({ ...DEFAULT_WARDEN_CONFIG, staleAfterMs: 5_000 }).success).toBe(false);
    expect(MIN_WARDEN_STALE_AFTER_MS).toBe(10_000);
  });

  test('adding a login to the failover list loosens', () => {
    expect(wardenLoosens(undefined, { accounts: [{ agent: 'a' }] })).toEqual([
      'Investigations may also run on the login a',
    ]);
  });
});

describe('what the owner has to hear of background jobs, from what the file says', () => {
  /** The section as the app of version 4 wrote it whole, the day one key of it was changed. */
  const whole: WardenFile['autoMove'] = {
    ...{ enabled: true, when: ['rate_limited'], targets: [], forceStopBackground: false, waitMinutes: 10 },
    ...{ maxMovesPerHour: 1, minHeadroomPercent: 20 },
  };

  test('a written "no" and a file that says nothing are told apart, each with how long is waited', () => {
    expect(jobsUnderMoves({ autoMove: whole })).toEqual({ says: 'no', minutes: 10 });
    expect(jobsUnderMoves({ autoMove: { forceStopBackground: false } })).toEqual({ says: 'no', minutes: 5 });
    expect(jobsUnderMoves({})).toEqual({ says: 'unset', minutes: 5 });
    expect(jobsUnderMoves({ autoMove: { waitMinutes: 20 } })).toEqual({ says: 'unset', minutes: 20 });
  });

  test('a yes in words, and a Warden that moves nothing, leave nothing to say', () => {
    for (const file of [
      { autoMove: { forceStopBackground: true } },
      { autoMove: { ...whole, enabled: false } },
      { enabled: false, autoMove: whole },
      { enabled: false },
    ] satisfies WardenFile[])
      expect(jobsUnderMoves(file), JSON.stringify(file)).toBeUndefined();
  });
});
