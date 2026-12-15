/**
 * A job log with the bearer taken out (P4): the credential is found across line breaks and window edges, only the lines it
 * touches are replaced, and a check that cannot finish replaces the rest of the log instead of letting it through.
 */
import { describe, expect, test } from 'bun:test';
import { echoMask } from '@ferretry/core-vault/contract';
import { MASK_LIMITS, maskLog } from '../../daemon/adapters/log-mask.ts';

const TOKEN = 'ghu_FAKE_TOKEN_FOR_THE_TEST_0123456789';
const around = echoMask([TOKEN, `Bearer ${TOKEN}`], '[redacted]');
const B64 = Buffer.from(TOKEN).toString('base64');
const R = '[redacted]';
const filler = (count: number, label = 'ordinary') => Array.from({ length: count }, (_, at) => `${label} ${at}`);

describe('maskLog', () => {
  test('keeps every ordinary line and replaces only the line that holds the token, raw or encoded', () => {
    const lines = filler(5000);
    lines[10] = `token ${TOKEN} here`;
    lines[20] = `encoded ${B64} here`;
    const out = maskLog(lines.join('\n'), around).split('\n');
    expect(out).toHaveLength(5000);
    expect(out.flatMap((line, at) => (line === R ? [at] : []))).toEqual([10, 20]);
    expect(out[11]).toBe('ordinary 11');
  });

  test('finds a credential folded across line breaks (raw and base64), and replaces exactly the lines it touches', () => {
    const lines = filler(100);
    lines[30] = `start ${TOKEN.slice(0, 15)}`;
    lines[31] = `${TOKEN.slice(15, 30)}`;
    lines[32] = `${TOKEN.slice(30)} end`;
    lines[60] = `b64 ${B64.slice(0, 20)}`;
    lines[61] = `   ${B64.slice(20, 40)}   `;
    lines[62] = `${B64.slice(40)} done`;
    const out = maskLog(lines.join('\n'), around).split('\n');
    expect(out.flatMap((line, at) => (line === R ? [at] : []))).toEqual([30, 31, 32, 60, 61, 62]);
    expect(out.join('\n')).not.toContain(TOKEN.slice(0, 15));
  });

  test('however much whitespace folds the credential, it is still found (runs of whitespace are collapsed)', () => {
    const gap = `\n${' \t'.repeat(30_000)}\n\n`;
    const folded = `${TOKEN.slice(0, 12)}${gap}${TOKEN.slice(12, 26)}${gap}${TOKEN.slice(26)}`;
    const out = maskLog(`before\n${folded}\nafter`, around);
    expect(out.startsWith('before\n')).toBe(true);
    expect(out.endsWith('\nafter')).toBe(true);
    expect(out).not.toContain(TOKEN.slice(0, 12));
    expect(out).not.toContain(TOKEN.slice(26));
  });

  test('finds a credential on a window edge, whole or folded across a line break, wherever the edge falls', () => {
    const edge = MASK_LIMITS.window;
    for (const shift of [-50, -38, -30, -20, -10, -1, 0, 5]) {
      // lines of 100 characters; the token starts `shift` characters before the first window's end
      const before = 'y'.repeat(edge + shift - 1);
      const whole = maskLog(`${before} ${TOKEN} z\nok`, around);
      expect(whole).toBe(`${R}\nok`);
      const split = maskLog(`${before} ${TOKEN.slice(0, 19)}\n${TOKEN.slice(19)} z\nok`, around);
      expect(split).toBe(`${R}\n${R}\nok`);
      const encoded = maskLog(`${before} ${B64.slice(0, 33)}\n${B64.slice(33)} z\nok`, around);
      expect(encoded).toBe(`${R}\n${R}\nok`);
    }
  });

  test('a credential on a window edge is found when lines are short too, and a second one in the same window', () => {
    const lines = filler(9000, 'a line of ordinary text'); // ~ 200 KB: several windows
    const middle = Math.floor(MASK_LIMITS.window / 24);
    lines[middle] = `x ${TOKEN.slice(0, 7)}`;
    lines[middle + 1] = `${TOKEN.slice(7)} y`;
    lines[middle + 40] = `again ${TOKEN}`;
    lines[8000] = `last ${B64}`;
    const out = maskLog(lines.join('\n'), around).split('\n');
    expect(out.flatMap((line, at) => (line === R ? [at] : []))).toEqual([middle, middle + 1, middle + 40, 8000]);
  });

  test('a log that runs out of checks replaces the REST of it, never lets it through', () => {
    const lines = filler(30_000, 'a line of ordinary text');
    const out = maskLog(lines.join('\n'), around, { ...MASK_LIMITS, checks: 3 }).split('\n');
    expect(out).toHaveLength(30_000);
    expect(out[0]).toBe(lines[0]);
    const firstReplaced = out.indexOf(R);
    expect(firstReplaced).toBeGreaterThan(0);
    expect(out.slice(firstReplaced).every(line => line === R)).toBe(true);
  });

  test('a log that runs out of time replaces the rest, and a token in what is left is gone', () => {
    let clock = 0;
    const lines = filler(30_000, 'a line of ordinary text');
    lines[29_000] = `late ${TOKEN}`;
    const out = maskLog(lines.join('\n'), around, {
      ...MASK_LIMITS,
      now: () => {
        clock += 10;
        return clock;
      },
      budgetMs: 25,
    });
    expect(out).not.toContain(TOKEN);
    expect(out.split('\n').at(-1)).toBe(R);
  });

  test('a credential too long for the overlap to cover replaces everything', () => {
    const long = echoMask(['t'.repeat(5000)], R);
    expect(maskLog('one\ntwo', long)).toBe(`${R}\n${R}`);
  });

  test('a spent budget replaces every remaining line and lets no token through (small size; the speed is in tests/perf)', () => {
    const lines = Array.from({ length: 100 }, (_, at) => `debug ${at} auth=${TOKEN}`);
    lines.push(...filler(3000, 'ok'));
    const out = maskLog(lines.join('\n'), around, { ...MASK_LIMITS, checks: 5 }).split('\n');
    expect(out).toHaveLength(lines.length);
    expect(out.join('\n')).not.toContain(TOKEN);
    expect(out.every(line => line === R)).toBe(true);
  });

  test('blank lines and an empty log pass through', () => {
    expect(maskLog('', around)).toBe('');
    expect(maskLog('a\n\n   \nb', around)).toBe('a\n\n   \nb');
  });
});
