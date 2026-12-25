import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'bun:test';
import manifest from '../../manifest.ts';

/** The Notify rule a lead ferret reads (`instructions/notify.md`), pinned exactly; the runtimes wrapper says the same words. */
const NOTIFY_RULE = readFileSync(new URL('../../instructions/notify.md', import.meta.url), 'utf8').trim();

const notify = manifest.actions?.cli?.find(entry => entry.verb === 'notify');

describe('the Notify instruction', () => {
  test('says exactly this', () => {
    expect(NOTIFY_RULE).toBe(
      `Notify: a notice is a tap on the shoulder, not the place where something stands. Every result, answer and question for the owner is an agenda item. Beside it, when they should look soon (a blocker, a decision you made for them): \`fy notify "<summary>" [--body "<detail>"]\`, a quiet notice. Add \`--buzz\` only when it must reach their phone now. Never notify progress or chatter.`,
    );
  });

  test('is for leads only: a helper reports to its lead, never to the owner', () => {
    expect(manifest.instructions?.find(entry => entry.id === 'notify')?.when).toEqual({ role: 'lead' });
  });

  test('names a verb and a flag that are real', () => {
    expect(notify).toBeDefined();
    expect(notify?.options?.map(option => option.flag.split(/[ ,]+/u))).toEqual(
      expect.arrayContaining([expect.arrayContaining(['--buzz'])]),
    );
    expect(NOTIFY_RULE).not.toContain('--ping');
  });
});
