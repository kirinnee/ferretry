import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import manifest from '../../manifest.ts';

/** What the Warden adds to a lead's brief: ask, never only think it. WHERE to ask is said by the agenda's text, or the chat's. */

describe('the reaching-owner brief', () => {
  const entry = manifest.instructions?.find(each => each.id === 'reaching-owner');

  test('is declared for every ferret, lead or helper, on every harness', () => {
    expect(entry).toBeDefined();
    expect(entry?.when).toEqual({ role: 'lead' });
  });

  test('says to ask when the Warden says so, and how a password is asked for; it names no plugin that may be off', () => {
    const text = readFileSync(join(import.meta.dir, '../..', entry?.text ?? 'missing'), 'utf8');
    expect(text).toContain('If the Warden tells you to ask them, do it now.');
    expect(text).toContain('ask for the input, never for the value in a text');
    expect(text).not.toMatch(/agenda|\btask|\btopic|\bloop/iu);
  });
});
