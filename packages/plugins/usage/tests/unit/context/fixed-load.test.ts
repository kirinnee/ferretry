import { describe, expect, test } from 'bun:test';
import { instantFromEpochMs } from '@ferretry/std';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { ContextFixedLoadSchema } from '../../../contract/index.ts';
import { fixedLoadOf } from '../../../daemon/lib/context/fixed-load.ts';
import { emptyFold, KEPT_SEEN_CALLS, KEPT_USES } from '../../../daemon/lib/context/fold-state.ts';
import { serverKey } from '../../../daemon/lib/context/tool-kind.ts';
import { foldEvents } from '../../../daemon/lib/context/turn-fold.ts';
import { call, CATALOG, message, usage } from '../../support/context-fixtures.ts';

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
    expect(fold.servers).toEqual({ demo_server: 2 });
    expect(fold.skills).toEqual({ demo_skill: 1 });
  });

  test('a call a forked ferret inherited is not its own', () => {
    const fold = emptyFold();
    fold.spendFromOffset = 5_000;
    foldEvents(fold, [call(1, 'c1', 'mcp__demo_server__fetch'), call(9, 'c2', 'mcp__demo_server__fetch')], CATALOG);
    expect(fold.servers).toEqual({ demo_server: 1 });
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
    const load = fixedLoadOf({ ferret, harness: 'claude-code', fold, launch: LAUNCH, why: 'x' });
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
    const load = fixedLoadOf({ ferret, harness: 'codex', fold, launch: LAUNCH, why: 'x' });
    expect(load.rows.every(row => row.use === 'not-tracked')).toBe(true);
  });

  test('a full table says not tracked, not never called', () => {
    const full = { ...fold, usesFull: true };
    const load = fixedLoadOf({ ferret, harness: 'claude-code', fold: full, launch: LAUNCH, why: 'x' });
    expect(load.rows.find(row => row.name === 'idle-server')?.use).toBe('not-tracked');
  });

  test('recorded parts that overshoot the first request leave the remainder unstated', () => {
    const small = { ...fold, firstContext: 100 };
    expect(
      fixedLoadOf({ ferret, harness: 'claude-code', fold: small, launch: LAUNCH, why: 'x' }).unrecorded,
    ).toBeNull();
  });

  test('no launch record: no rows, the sentence, and the measured first request; no fold: nothing measured', () => {
    const none = fixedLoadOf({ ferret, harness: 'claude-code', fold, launch: undefined, why: 'No launch record' });
    expect(none).toMatchObject({
      record: { status: 'none', why: 'No launch record' },
      rows: [],
      firstRequest: 20_000,
      unrecorded: null,
    });
    const bare = fixedLoadOf({ ferret, harness: 'claude-code', fold: undefined, launch: LAUNCH, why: 'x' });
    expect(bare.firstRequest).toBeNull();
    expect(bare.rows.every(row => row.use === 'not-tracked')).toBe(true);
    expect(bare.unrecorded).toBeNull();
  });
});
