import { describe, expect, test } from 'bun:test';
import { echoMask } from '@ferretry/core-vault/contract';
import { maskLog } from '../../daemon/adapters/log-mask.ts';

const TOKEN = 'ghu_FAKE_TOKEN_FOR_THE_TEST_0123456789';
const R = '[redacted]';

/** The speed half of tests/unit/log-mask.test.ts: the fail-closed path (budget spent) is linear in the log. */
describe('maskLog stays linear once its budget is spent', () => {
  test('100 token lines then 2 MiB of short lines finish well under 2 s and redact correctly', () => {
    const around = echoMask([TOKEN, `Bearer ${TOKEN}`], R);
    const lines = Array.from({ length: 100 }, (_, at) => `debug ${at} auth=${TOKEN}`);
    let size = 0;
    for (let at = 0; size < 2 * 1024 * 1024; at += 1) {
      const line = `ok ${at}`;
      lines.push(line);
      size += line.length + 1;
    }
    const text = lines.join('\n');
    const started = performance.now();
    const out = maskLog(text, around).split('\n');
    expect(performance.now() - started).toBeLessThan(2000);
    expect(out).toHaveLength(lines.length);
    expect(out.join('\n')).not.toContain(TOKEN);
    expect(out.slice(0, 100).every(line => line === R)).toBe(true);
    expect(out.at(-1)).toBe(R);
  });
});
