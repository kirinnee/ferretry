import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import manifest from '../../manifest.ts';

/** Every ferret's brief carries the three ways to reach the owner (Warden › People: "Every ferret's brief carries this table"). */

describe('the reaching-owner brief', () => {
  const entry = manifest.instructions?.find(each => each.id === 'reaching-owner');

  test('is declared for every ferret, lead or helper, on every harness', () => {
    expect(entry).toBeDefined();
    expect(entry?.when).toEqual({ role: 'lead' });
  });

  test('names the three kinds with what each is for, and the one rule for a question', () => {
    const text = readFileSync(join(import.meta.dir, '../..', entry?.text ?? 'missing'), 'utf8');
    for (const kind of ['Agenda item', 'Input', 'Notice']) expect(text).toContain(kind);
    for (const how of ['fy agenda add', 'fy notify']) expect(text).toContain(how);
    expect(text).toContain('Never end a turn on a question or a result in chat only');
    // A result is an agenda item, never only a notice.
    expect(text).not.toContain('Only news: a notice, never an ask');
  });
});
