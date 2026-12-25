import { expect, test } from 'bun:test';
import { config, state } from '@ferretry/kernel/host';
import type { Log } from '@ferretry/kernel/contract';
import { fixedClock } from '@ferretry/kernel/testing';
import { LOGINS_CONFIG } from '../../../contract/index.ts';

/**
 * A spend limit in a login's own file: through the REAL kernel config service and the REAL Logins def, a new or changed one is refused with the
 * lines for config/usage.yaml, an untouched or removed one is accepted, and a file that already has one loads and warns (docs/budgets.md).
 */
const HOME = '/home/fy';
const quiet: Log = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quiet,
} as unknown as Log;
const LOGIN = 'harness: claude-code\nstore: environment\nenv:\n  SYNTHETIC: fixture\n';
const LIMITS = 'budget:\n  daily:\n    trigger: 5.25\n    hard: 10.5\n  weekly:\n    hard: 70\n';

const make = () => {
  const fs = state.createMemoryHostFs();
  const files = config.createConfigFiles({
    home: HOME,
    fs,
    clock: fixedClock('2026-12-23T09:00:00.000Z'),
    log: quiet,
    binary: 'fy',
    defs: [{ plugin: 'logins', def: LOGINS_CONFIG }],
  });
  return { fs, files };
};

test('a new limit is refused with the exact lines for usage.yaml, naming the id with its dash and the exact amounts', async () => {
  const { files, fs } = make();
  const result = await files.write('logins', LOGINS_CONFIG, 'walk-2', LOGIN + LIMITS);
  expect(result.kind).toBe('refused');
  if (result.kind !== 'refused') return;
  expect(result.issues[0]?.message).toBe(
    'Limits live in one place: config/usage.yaml. Write them there:\nbudgets:\n  walk-2:\n    daily: { trigger: 5.25, hard: 10.50 }\n    weekly: { hard: 70.00 }',
  );
  expect(fs.snapshot().has(`${HOME}/config/logins/walk-2.yaml`)).toBe(false);
});

test('a patch that adds or changes one is refused too; an untouched one and a removal are accepted and never wait for the owner', async () => {
  const { files, fs } = make();
  fs.seed(`${HOME}/config/logins/walk.yaml`, LOGIN + LIMITS);
  await files.reload();
  // A login file written by hand waits for the owner like any unacknowledged text; the owner confirms this one.
  for (const item of files.status().held) await files.confirm(item.id);
  expect(
    (await files.write('logins', LOGINS_CONFIG, 'walk', { patch: { budget: { daily: { hard: 99 } } } })).kind,
  ).toBe('refused');
  expect(
    (await files.write('logins', LOGINS_CONFIG, 'walk', { patch: { label: 'Walk' } }, { byPerson: true })).kind,
  ).toBe('applied');
  expect((await files.write('logins', LOGINS_CONFIG, 'walk', LOGIN, { byPerson: true })).kind).toBe('applied');
  expect(fs.snapshot().get(`${HOME}/config/logins/walk.yaml`)).toBe(LOGIN);
});

test('a file that already has one loads, everything else in it is in effect, and the check carries the warning with its own fix', async () => {
  const { files, fs } = make();
  fs.seed(`${HOME}/config/logins/walk.yaml`, LOGIN + LIMITS);
  await files.reload();
  // A login file written by hand waits for the owner like any unacknowledged text; the owner confirms this one.
  for (const item of files.status().held) await files.confirm(item.id);
  expect(files.status().files).toContainEqual(expect.objectContaining({ path: 'logins/walk.yaml', state: 'ok' }));
  expect(files.status().issues).toEqual([
    expect.objectContaining({
      path: 'logins/walk.yaml',
      severity: 'warning',
      message:
        'This limit is not in effect. Limits live in config/usage.yaml:\nbudgets:\n  walk:\n    daily: { trigger: 5.25, hard: 10.50 }\n    weekly: { hard: 70.00 }',
      fix: 'Write the limit in config/usage.yaml (if it already has `budgets:`, add the login under the `budgets` you already have), then take `budget` out of this file.',
    }),
  ]);
});
