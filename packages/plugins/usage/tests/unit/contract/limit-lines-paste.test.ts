import { expect, test } from 'bun:test';
import type { Log } from '@ferretry/kernel/contract';
import { config, state } from '@ferretry/kernel/host';
import { fixedClock } from '@ferretry/kernel/testing';
import { budgetNote, budgetRefusal } from '@ferretry/plugin-logins/contract';
import { readConfigText } from '@ferretry/std/yaml';
import { USAGE_CONFIG, UsageFileSchema } from '../../../contract/config.ts';

/**
 * The lines a login-file refusal or warning shows are the lines to write in config/usage.yaml: pasted AS SHOWN into a usage.yaml that also has
 * a `timeZone` at column 0, they pass the real check (the real config service and the real Usage def) and give exactly the same limits.
 */
const HOME = '/home/fy';
const quiet: Log = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quiet,
} as unknown as Log;
const LIMITS = { daily: { trigger: 5.25, hard: 10.5 }, weekly: { hard: 70 } };

const pasted = async (shown: string) => {
  const fs = state.createMemoryHostFs();
  const text = `timeZone: Asia/Singapore\n${shown}\n`;
  fs.seed(`${HOME}/config/usage.yaml`, text);
  const files = config.createConfigFiles({
    home: HOME,
    fs,
    clock: fixedClock('2026-12-23T09:00:00.000Z'),
    log: quiet,
    binary: 'fy',
    defs: [{ plugin: 'usage', def: USAGE_CONFIG }],
  });
  await files.reload();
  // The file checks (no issue; a first zone waits for the owner's yes, which is not what is under test), and its text means exactly this.
  return {
    issues: files.status().issues,
    value: UsageFileSchema.parse((readConfigText(text) as { read: { value: unknown } }).read.value),
  };
};

const linesOf = (message: string | undefined): string => (message ?? '').split('\n').slice(1).join('\n');

for (const id of ['walk', 'walk-2', '001'])
  test(`the refusal's lines for "${id}" paste into usage.yaml beside timeZone and give the same limits`, async () => {
    const [refusal] = budgetRefusal(undefined, { budget: LIMITS }, id);
    const { issues, value } = await pasted(linesOf(refusal?.message));
    expect(issues).toEqual([]);
    expect(value).toEqual({ timeZone: 'Asia/Singapore', budgets: { [id]: LIMITS } });
  });

test("the warning's lines for a login file that already has one paste the same way", async () => {
  const [note] = budgetNote({ budget: LIMITS }, 'walk-2');
  const { issues, value } = await pasted(linesOf(note?.message));
  expect(issues).toEqual([]);
  expect(value).toEqual({ timeZone: 'Asia/Singapore', budgets: { 'walk-2': LIMITS } });
});
