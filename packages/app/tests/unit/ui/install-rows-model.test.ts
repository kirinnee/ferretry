import { describe, expect, it } from 'bun:test';
import {
  barOf,
  bytesLine,
  type InstallRow,
  NO_SHORT_REASON,
  shortReason,
  wholeReason,
  wordOf,
} from '../../../src/ui/install-rows-model.ts';

const MB = 1_000_000;
const row = (stage: InstallRow['stage'], extra: Partial<InstallRow> = {}): InstallRow => ({
  key: 'codex',
  label: 'Codex',
  stage,
  ...extra,
});

describe('one word per row', () => {
  it('Waiting, Installing, Checking, Ready', () => {
    expect(['waiting', 'installing', 'checking', 'done'].map(stage => wordOf(stage as InstallRow['stage']))).toEqual([
      'Waiting',
      'Installing',
      'Checking',
      'Ready',
    ]);
  });
});

describe('a number only when both numbers are known (never invented)', () => {
  it('says "84 of 169 MB" and fills the bar while it downloads', () => {
    const downloading = row('installing', { bytes: { received: 84 * MB, total: 169 * MB } });
    expect(bytesLine(downloading)).toBe('84 of 169 MB');
    expect(barOf(downloading)).toBeCloseTo(84 / 169, 5);
  });
  it('says nothing without the bytes, and nothing outside the installing step', () => {
    expect(bytesLine(row('installing'))).toBeUndefined();
    expect(barOf(row('installing'))).toBeUndefined();
    const counted = { received: 10 * MB, total: 20 * MB };
    for (const stage of ['waiting', 'checking', 'done', 'failed'] as const) {
      expect(bytesLine(row(stage, { bytes: counted }))).toBeUndefined();
      expect(barOf(row(stage, { bytes: counted }))).toBeUndefined();
    }
  });
  it('refuses numbers that cannot be true: no total, a negative count, not a number', () => {
    for (const bytes of [
      { received: 5, total: 0 },
      { received: -1, total: 10 },
      { received: Number.NaN, total: 10 },
      { received: 5, total: Number.POSITIVE_INFINITY },
    ])
      expect(bytesLine(row('installing', { bytes }))).toBeUndefined();
  });
  it('never reads above the total, and a small program is in KB', () => {
    expect(bytesLine(row('installing', { bytes: { received: 200 * MB, total: 169 * MB } }))).toBe('169 of 169 MB');
    expect(bytesLine(row('installing', { bytes: { received: 100_000, total: 400_000 } }))).toBe('100 of 400 KB');
  });
  it('shows a small total with one decimal', () => {
    expect(bytesLine(row('installing', { bytes: { received: 1.5 * MB, total: 4 * MB } }))).toBe('1.5 of 4 MB');
  });
});

describe('the reason of a failed row', () => {
  it('is the first sentence when it is short, the whole sentence is kept', () => {
    const whole =
      'Codex could not be installed: the download stopped. Check this computer is online, then press Try again.';
    expect(shortReason(whole, 'Codex')).toBe('Codex could not be installed: the download stopped.');
    expect(wholeReason(whole, 'Codex')).toBe(whole);
  });
  it('is "It could not be installed." when the first sentence is longer than 90 letters', () => {
    const long = `Could not download it: ${'x'.repeat(80)}. Then more.`;
    expect(shortReason(long, 'Codex')).toBe(NO_SHORT_REASON);
    expect(wholeReason(long, 'Codex')).toBe(long);
  });
  it('says the plain sentence when the daemon said none', () => {
    expect(shortReason(undefined, 'Codex')).toBe('Codex could not be installed.');
    expect(shortReason('  ', 'Codex')).toBe('Codex could not be installed.');
  });
});
