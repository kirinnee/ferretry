/**
 * GUARD: a round of a loop starts ONLY when a person (the owner) or the lead ferret that holds the task asks for it, through
 * `RunsService.start`, which the `POST` round route and `fy loop` reach and nothing else. It also reads every non-test module of
 * the repository, which is why it is listed in `config/repo-wide-unit-tests.txt`.
 *
 * WHY THIS EXISTS. The money and run limits of a loop work (rounds/money.ts), but six limits do not yet (contract/not-in-effect.ts):
 * `startsPerMinute`, `queueMax`, `perLoop.maxRuns`, `perLoop.concurrent`, `haltAfter`, `selfHalt`. Today that is safe because nothing starts
 * a round by itself: the triggers of a loop file (`every`, `event`, `after`) are drawn on screen and never fired, and a watch only
 * wakes its lead. Those six are exactly what an unattended start would need (a rate, a queue, a stop after repeated failures).
 *
 * IF THIS TEST TURNS RED you wired a start: a trigger, a watch, the Board's planner or a restart now opens a round with nobody
 * asking. Build FIRST the six limits that guard it (what is measured, when it is checked, what happens to a running round) and run
 * them before EVERY such start; then change this list and take them out of the "not in effect yet" words (`fy loop settings`,
 * docs/config-files.md). Do not just add your file to the list below.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dir, '../../../../..');
const modules = [...new Bun.Glob('packages/**/*.{ts,tsx}').scanSync({ cwd: root })]
  .filter(path => !path.includes('/tests/') && !path.includes('/node_modules/') && !path.endsWith('.d.ts'))
  .sort();
const text = new Map(modules.map(path => [path, readFileSync(resolve(root, path), 'utf8')] as const));

/** The modules (never a test) whose text matches `pattern`. */
const mentioning = (pattern: RegExp): string[] => modules.filter(path => pattern.test(text.get(path) ?? ''));

describe('only a person or a lead ferret starts a round', () => {
  test('RunsService is built in one place and reached by one route file', () => {
    expect(mentioning(/\bRunsService\b/u)).toEqual([
      'packages/plugins/loops/daemon/lib/rounds/runs-service.ts',
      'packages/plugins/loops/daemon/lib/rounds/wiring.ts',
      'packages/plugins/loops/daemon/routes.ts',
    ]);
  });

  test('the route is the only caller of RunsService.start, and the store is opened by RunsService alone', () => {
    expect(mentioning(/\broundRuns\.start\(/u)).toEqual(['packages/plugins/loops/daemon/routes.ts']);
    expect(mentioning(/\bdeps\.runs\.start\(/u)).toEqual(['packages/plugins/loops/daemon/lib/rounds/runs-service.ts']);
  });

  test('no daemon module reads a loop file trigger (nothing fires a loop by itself)', () => {
    // Loops' own daemon, or any daemon module that imports Loops' contract.
    const daemonSide = (path: string): boolean =>
      path.startsWith('packages/plugins/loops/daemon/') ||
      (/\/daemon\//u.test(path) && (text.get(path) ?? '').includes('plugin-loops/contract'));
    expect(mentioning(/\b(?:LoopTriggerSchema|LoopTrigger)\b/u).filter(daemonSide)).toEqual([]);
  });

  test('the effective limits are read only inside the round money door, never by a start of its own', () => {
    // ("effectiveLimits" is also a name in Ferrets' own, unrelated insights: only Loops' daemon counts here.)
    const readers = mentioning(/\b(?:effectiveLimits|EffectiveLimits)\b/u).filter(path =>
      path.startsWith('packages/plugins/loops/daemon/'),
    );
    expect(readers.filter(path => !path.startsWith('packages/plugins/loops/daemon/lib/rounds/'))).toEqual([]);
  });
});
