import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'bun:test';
import manifest from '../../manifest.ts';

/** The Notify rule a lead ferret reads (`instructions/notify.md`), pinned exactly. With the agenda on it is not taught: there the owner reads items. */
const NOTIFY_RULE = readFileSync(new URL('../../instructions/notify.md', import.meta.url), 'utf8').trim();

const notify = manifest.actions?.cli?.find(entry => entry.verb === 'notify');

describe('the Notify instruction', () => {
  test('says exactly this', () => {
    expect(NOTIFY_RULE).toBe(
      `Notify: a notice is a tap on the shoulder, beside what you wrote for the owner, never instead of it. When they should look soon (a blocker, a decision you made for them): \`fy notify "<summary>" [--body "<detail>"]\`. Add \`--buzz\` only when it must reach their phone now. Never notify progress.`,
    );
  });

  test('is for leads only, and only while the agenda is off: with it on, everything for the owner is an item', () => {
    expect(manifest.instructions?.find(entry => entry.id === 'notify')?.when).toEqual({
      role: 'lead',
      background: false,
      withoutPlugin: 'agenda',
    });
  });

  test('names a verb and a flag that are real', () => {
    expect(notify).toBeDefined();
    expect(notify?.options?.map(option => option.flag.split(/[ ,]+/u))).toEqual(
      expect.arrayContaining([expect.arrayContaining(['--buzz'])]),
    );
    expect(NOTIFY_RULE).not.toContain('--ping');
  });
});
