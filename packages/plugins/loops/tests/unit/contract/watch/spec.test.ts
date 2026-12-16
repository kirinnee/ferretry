import { describe, test } from 'bun:test';
import should from 'should';
import { WatchSpecSchema } from '../../../../contract/index.ts';
import { spec } from './support.ts';

const base = {
  probe: { kind: 'command', target: 'true', timeoutSec: 10 },
  everySec: 60,
  window: 'forever',
  rules: [{ kind: 'exit-nonzero' }],
  wake: ':jonas',
  decisionApi: false,
  modelFilter: false,
};
const refused = (extra: Record<string, unknown>) => WatchSpecSchema.safeParse({ ...base, ...extra }).success;

describe('WatchSpecSchema', () => {
  test('a complete spec parses, a window may be an instant or forever', () => {
    should(WatchSpecSchema.safeParse(base).success).be.true();
    should(spec({ window: { until: '2026-12-17T00:00:00+00:00' } }).window).eql({ until: '2026-12-17T00:00:00.000Z' });
  });

  test('refuses a cadence under 30 seconds', () => {
    should(refused({ everySec: 29 })).be.false();
    should(refused({ everySec: 30 })).be.true();
  });

  test('refuses a probe that cannot finish before the next one', () => {
    should(refused({ everySec: 30, probe: { kind: 'command', target: 'true', timeoutSec: 31 } })).be.false();
  });

  test('refuses an unknown key, an unknown rule, a bad regex and a bad ferret ref', () => {
    should(refused({ extra: 1 })).be.false();
    should(refused({ rules: [{ kind: 'vibes' }] })).be.false();
    should(refused({ rules: [{ kind: 'regex', pattern: '(' }] })).be.false();
    should(refused({ wake: 'not a ferret!' })).be.false();
  });

  test('an http probe needs an http(s) URL', () => {
    const http = (target: string) =>
      refused({ probe: { kind: 'http', target, timeoutSec: 10 }, rules: [{ kind: 'changed' }] });
    should(http('https://example.com/health')).be.true();
    should(http('ftp://example.com')).be.false();
    should(http('not a url')).be.false();
  });

  test('exit-nonzero fits only a command probe', () => {
    should(refused({ probe: { kind: 'file', target: '/var/log/x', timeoutSec: 5 } })).be.false();
  });

  test('a watch with no rule and no filter is refused; a filter alone is enough', () => {
    should(refused({ rules: [] })).be.false();
    should(refused({ rules: [], modelFilter: true })).be.true();
    should(refused({ rules: [], decisionApi: true })).be.true();
  });

  test('a regex rule defaults to wake-on-match', () => {
    const parsed = spec({ rules: [{ kind: 'regex', pattern: 'ERROR' }] });
    should(parsed.rules[0]).eql({ kind: 'regex', pattern: 'ERROR', on: 'match' });
  });
});

describe('an omitted window end', () => {
  test('{} is read as forever, so the timer and the window report agree', () => {
    should(spec({ window: {} }).window).equal('forever');
    should(spec({ window: { until: undefined } }).window).equal('forever');
  });
});

describe('the wake target', () => {
  const ok = (wake: string) => WatchSpecSchema.safeParse({ ...base, wake }).success;
  test('is a ferret name or id as Ferrets defines them, with or without a colon', () => {
    for (const wake of [':jonas', 'jonas', ':Watch Rules', ':bad_name', ':c65-watch', `:${'a'.repeat(100)}`, ':7zip']) {
      should(ok(wake)).be.true();
    }
  });
  test('refuses what is neither', () => {
    for (const wake of ['', ':', '::jonas', ': jonas', ':jonas!', ':-lead', `:${'a'.repeat(129)}`, ':Watch  Rules\n']) {
      should(ok(wake)).be.false();
    }
  });
});
