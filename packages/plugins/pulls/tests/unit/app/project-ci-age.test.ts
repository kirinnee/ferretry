import { describe, expect, it } from 'bun:test';
import { ageWords } from '../../../app/features/list/project-ci-model.ts';

const NOW = Date.parse('2026-02-03T12:00:00Z');
const before = (ms: number): string => new Date(NOW - ms).toISOString();

describe('the age a CI row shows', () => {
  it('says "just now" under a minute and "ago" after it', () => {
    expect(ageWords(NOW, before(20_000))).toBe('just now');
    expect(ageWords(NOW, before(3 * 60_000))).toBe('3 min ago');
    expect(ageWords(NOW, before(3 * 3_600_000))).toBe('3 h ago');
    expect(ageWords(NOW, before(72 * 3_600_000))).toBe('3 d ago');
  });
  it('gives back an instant it cannot read, as it came', () => {
    expect(ageWords(NOW, 'never')).toBe('never');
  });
});
