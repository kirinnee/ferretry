import { expect, test } from 'bun:test';
import type { Log } from '@ferretry/kernel/contract';
import { config as hostConfig, state as hostState } from '@ferretry/kernel/host';
import { WARDEN_CONFIG } from '../../contract/index.ts';

/**
 * `fy config check` over the kernel's REAL config reader: a `warden.yaml` that still names `budget_exceeded` is not refused (it
 * stays in effect as written), and the check says plainly, in one warning on that file, that it is not active yet.
 */
const HOME = '/home/fy';
const quiet: Log = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {}, child: () => quiet };

async function checked(text: string) {
  const fs = hostState.createMemoryHostFs();
  fs.seed(`${HOME}/config/${WARDEN_CONFIG.file}`, text);
  const files = hostConfig.createConfigFiles({
    home: HOME,
    fs,
    clock: { nowMs: () => Date.parse('2026-12-22T12:00:00.000Z'), after: () => () => {}, every: () => () => {} },
    log: quiet,
    binary: 'fy',
    defs: [{ plugin: 'warden', def: WARDEN_CONFIG }],
  });
  await files.reload();
  return files.status();
}

test('a warden.yaml that names budget_exceeded is read, and checked with a plain "not active yet" warning', async () => {
  const status = await checked('autoMove:\n  when: [rate_limited, budget_exceeded]\n');

  expect(status.issues.map(issue => [issue.path, issue.severity])).toEqual([['warden.yaml', 'warning']]);
  expect(status.issues[0]?.message).toContain('budget_exceeded');
  expect(status.issues[0]?.message).toContain('not active yet');
});

test('a warden.yaml that does not name it, or names nothing, says nothing', async () => {
  expect((await checked('autoMove:\n  when: [rate_limited]\n')).issues).toEqual([]);
  expect((await checked('enabled: true\n')).issues).toEqual([]);
});
