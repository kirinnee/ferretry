import { describe, expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { ContextFixedLoadSchema } from '../../../contract/index.ts';
import { fixedLoadOf } from '../../../daemon/lib/context/fixed-load.ts';
import { emptyFold, KEPT_SEEN_CALLS, KEPT_USES } from '../../../daemon/lib/context/fold-state.ts';
import { serverKey } from '../../../daemon/lib/context/tool-kind.ts';
import { foldEvents } from '../../../daemon/lib/context/turn-fold.ts';
import { call, CATALOG, message, T0, usage } from '../../support/context-fixtures.ts';

const ferret = 'f-lead' as FerretId;
const LAUNCH = {
  at: instantFromEpochMs(Date.UTC(2026, 11, 20, 9)),
  entries: [
    { kind: 'instruction-file' as const, name: 'CLAUDE.md', source: 'CLAUDE.md', bytes: 4_000 },
    { kind: 'mcp' as const, name: 'demo-server', bytes: 400 },
    { kind: 'mcp' as const, name: 'idle-server', bytes: 800 },
    { kind: 'skill' as const, name: 'demo-skill', bytes: null },
    { kind: 'skill' as const, name: 'idle-skill', bytes: null },
    { kind: 'brief' as const, name: 'Assigned task', bytes: 2_000 },
  ],
};

const folded = (events: Parameters<typeof foldEvents>[1]) => {
  const fold = emptyFold();
  foldEvents(fold, events, CATALOG);
  return fold;
};

describe('what the ferret itself called', () => {
  test('counts MCP server and skill calls, once each, and states the first request', () => {
    const fold = folded([
      message(0, 'user', 400),
      usage(1, { contextTokens: 9_100, messageId: 'a' }),
      call(2, 'c1', 'mcp__demo_server__fetch', 'x'),
      call(3, 'c1', 'mcp__demo_server__fetch', 'x'),
      call(4, 'c2', 'mcp__demo_server__list'),
      call(5, 'c3', 'Skill', 'Demo-Skill'),
      call(6, 'c4', 'Read', 'a.ts'),
      usage(7, { contextTokens: 19_100, messageId: 'b' }),
    ]);
    expect(fold.firstContext).toBe(9_100);
    expect(fold.servers).toEqual({
      demo_server: { calls: 2, firstAt: T0 + 2_000, lastAt: T0 + 4_000, untimed: false },
    });
    expect(fold.skills).toEqual({ demo_skill: { calls: 1, firstAt: T0 + 5_000, lastAt: T0 + 5_000, untimed: false } });
  });

  test('a call a forked ferret inherited is not its own', () => {
    const fold = emptyFold();
    fold.spendFromOffset = 5_000;
    foldEvents(fold, [call(1, 'c1', 'mcp__demo_server__fetch'), call(9, 'c2', 'mcp__demo_server__fetch')], CATALOG);
    expect(fold.servers.demo_server?.calls).toBe(1);
  });

  test('a full table leaves a name out and says so; hostile names are never keys', () => {
    const fold = emptyFold();
    const calls = Array.from({ length: KEPT_USES + 5 }, (_, n) => call(n, `c${String(n)}`, `mcp__s${String(n)}__t`));
    foldEvents(fold, [...calls, call(500, 'p', 'mcp____proto____x'), call(501, 'q', 'mcp__constructor__x')], CATALOG);
    expect(Object.keys(fold.servers)).toHaveLength(KEPT_USES);
    expect(fold.usesFull).toBe(true);
    expect(Object.hasOwn(fold.servers, 'constructor')).toBe(false);
    expect(serverKey('__proto__')).toBe('proto');
  });

  test('the call ids it remembers are bounded', () => {
    const fold = emptyFold();
    foldEvents(
      fold,
      Array.from({ length: KEPT_SEEN_CALLS + 20 }, (_, n) => call(n, `c${String(n)}`, 'Read')),
      CATALOG,
    );
    expect(fold.seenCalls).toHaveLength(KEPT_SEEN_CALLS);
  });
});

describe('the fixed load of a launch', () => {
  const fold = folded([
    message(0, 'user', 400),
    usage(1, { contextTokens: 20_000, messageId: 'a' }),
    call(2, 'c1', 'mcp__demo_server__fetch'),
    call(3, 'c2', 'Skill', 'demo-skill'),
  ]);

  test('sizes the recorded parts and says which were never used; the rest of the first request is unrecorded', () => {
    const load = fixedLoadOf({ ferret, harness: 'claude-code', fold, status: 'read', launch: LAUNCH, why: 'x' });
    expect(ContextFixedLoadSchema.parse(load)).toEqual(load);
    const by = (name: string) => load.rows.find(row => row.name === name);
    expect(by('CLAUDE.md')).toMatchObject({ size: { tokens: 1_000, estimated: true }, use: 'not-tracked' });
    expect(by('demo-server')).toMatchObject({ use: 'used', calls: 1 });
    expect(by('idle-server')).toMatchObject({ use: 'never-used', calls: 0 });
    expect(by('demo-skill')).toMatchObject({ size: null, use: 'used' });
    expect(by('idle-skill')).toMatchObject({ use: 'never-used' });
    expect(load.rows[0]?.name).toBe('CLAUDE.md');
    expect(load.firstRequest).toBe(20_000);
    expect(load.recorded.tokens).toBe(1_000 + 100 + 200 + 500);
    expect(load.unrecorded?.tokens).toBe(20_000 - 1_800);
  });

  test('a harness that names no server or skill in its calls is never told it never used one', () => {
    const load = fixedLoadOf({ ferret, harness: 'codex', fold, status: 'read', launch: LAUNCH, why: 'x' });
    expect(load.rows.every(row => row.use === 'not-tracked')).toBe(true);
  });

  test('a full table says unknown, not never called; a name it did count is still used', () => {
    const full = { ...fold, usesFull: true };
    const load = fixedLoadOf({ ferret, harness: 'claude-code', fold: full, status: 'read', launch: LAUNCH, why: 'x' });
    expect(load.rows.find(row => row.name === 'idle-server')?.use).toBe('unknown');
    expect(load.rows.find(row => row.name === 'demo-server')?.use).toBe('used');
  });

  test.each(['partial', 'unreadable'] as const)(
    'a transcript read %s cannot say a server was never used: absence is unknown, a counted call still stands',
    status => {
      const load = fixedLoadOf({ ferret, harness: 'claude-code', fold, status, launch: LAUNCH, why: 'x' });
      expect(ContextFixedLoadSchema.parse(load)).toEqual(load);
      const by = (name: string) => load.rows.find(row => row.name === name);
      expect(by('idle-server')).toMatchObject({ use: 'unknown', calls: 0 });
      expect(by('idle-skill')?.use).toBe('unknown');
      expect(by('demo-server')).toMatchObject({ use: 'used', calls: 1 });
      expect(by('CLAUDE.md')?.use).toBe('not-tracked');
    },
  );

  test('a resumed ferret: only calls since THIS launch count, and the first request of an earlier launch is not stated', () => {
    const relaunch = { ...LAUNCH, at: instantFromEpochMs(T0 + 3_600_000) };
    const resumed = folded([
      message(0, 'user', 400),
      usage(1, { contextTokens: 9_000, messageId: 'a' }),
      call(2, 'c1', 'mcp__demo_server__fetch'),
      call(3, 'c2', 'mcp__idle_server__ping'),
      call(4, 'c3', 'Skill', 'demo-skill'),
      call(3_700, 'c4', 'Skill', 'demo-skill'),
      call(3_701, 'c5', 'mcp__demo_server__fetch'),
      call(3_702, 'c6', 'mcp__demo_server__fetch'),
      usage(3_703, { contextTokens: 30_000, messageId: 'b' }),
    ]);
    const load = fixedLoadOf({
      ferret,
      harness: 'claude-code',
      fold: resumed,
      status: 'read',
      launch: relaunch,
      why: 'x',
    });
    const by = (name: string) => load.rows.find(row => row.name === name);
    // Called twice since the launch and once before: the count since the launch is not told apart from the earlier call.
    expect(by('demo-server')).toMatchObject({ use: 'used', calls: null });
    expect(by('demo-skill')).toMatchObject({ use: 'used', calls: null });
    // Called only in the earlier launch: never used in this one.
    expect(by('idle-server')).toMatchObject({ use: 'never-used', calls: 0 });
    expect(by('idle-skill')?.use).toBe('never-used');
    expect(load.firstRequest).toBeNull();
    expect(load.unrecorded).toBeNull();
    expect(ContextFixedLoadSchema.parse(load)).toEqual(load);
    // The same transcript read only in part: the earlier launch's silence proves nothing about this one.
    const partial = fixedLoadOf({
      ferret,
      harness: 'claude-code',
      fold: resumed,
      status: 'partial',
      launch: relaunch,
      why: 'x',
    });
    expect(partial.rows.find(row => row.name === 'idle-server')?.use).toBe('unknown');
    expect(partial.rows.find(row => row.name === 'demo-server')?.use).toBe('used');
  });

  test('a resumed ferret that only called a server since the launch counts the calls exactly', () => {
    const relaunch = { ...LAUNCH, at: instantFromEpochMs(T0 + 3_600_000) };
    const resumed = folded([
      message(0, 'user', 400),
      usage(1, { contextTokens: 9_000, messageId: 'a' }),
      call(3_701, 'c5', 'mcp__demo_server__fetch'),
      call(3_702, 'c6', 'mcp__demo_server__fetch'),
    ]);
    const load = fixedLoadOf({
      ferret,
      harness: 'claude-code',
      fold: resumed,
      status: 'read',
      launch: relaunch,
      why: 'x',
    });
    expect(load.rows.find(row => row.name === 'demo-server')).toMatchObject({ use: 'used', calls: 2 });
  });

  test('a call with no time cannot be placed in a resumed ferret: unknown', () => {
    const relaunch = { ...LAUNCH, at: instantFromEpochMs(T0 + 3_600_000) };
    const { at: _at, ...untimed } = call(5, 'c1', 'mcp__demo_server__fetch');
    const resumed = folded([message(0, 'user', 400), untimed]);
    const load = fixedLoadOf({
      ferret,
      harness: 'claude-code',
      fold: resumed,
      status: 'read',
      launch: relaunch,
      why: 'x',
    });
    expect(load.rows.find(row => row.name === 'demo-server')?.use).toBe('unknown');
    // Whole-launch ferrets do not need a time to count it.
    const whole = folded([message(0, 'user', 400), untimed]);
    expect(
      fixedLoadOf({ ferret, harness: 'claude-code', fold: whole, status: 'read', launch: LAUNCH, why: 'x' }).rows.find(
        row => row.name === 'demo-server',
      ),
    ).toMatchObject({ use: 'used', calls: 1 });
  });

  test('recorded parts that overshoot the first request leave the remainder unstated', () => {
    const small = { ...fold, firstContext: 100 };
    expect(
      fixedLoadOf({ ferret, harness: 'claude-code', fold: small, status: 'read', launch: LAUNCH, why: 'x' }).unrecorded,
    ).toBeNull();
  });

  test('no launch record: no rows, the sentence, and the measured first request; no fold: nothing measured', () => {
    const none = fixedLoadOf({
      ferret,
      harness: 'claude-code',
      fold,
      status: 'read',
      launch: undefined,
      why: 'No launch record',
    });
    expect(none).toMatchObject({
      record: { status: 'none', why: 'No launch record' },
      rows: [],
      firstRequest: 20_000,
      unrecorded: null,
    });
    const bare = fixedLoadOf({
      ferret,
      harness: 'claude-code',
      fold: undefined,
      status: 'unreadable',
      launch: LAUNCH,
      why: 'x',
    });
    expect(bare.firstRequest).toBeNull();
    expect(
      bare.rows.filter(row => row.kind === 'mcp' || row.kind === 'skill').every(row => row.use === 'not-tracked'),
    ).toBe(true);
    expect(bare.unrecorded).toBeNull();
  });
});
