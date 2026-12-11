import { describe, expect, it } from 'bun:test';
import { ConnectorTextGuard, redactCredentialPatterns } from '../../../daemon/lib/mcp/redaction.ts';

/**
 * CORE-4d: a tool output is text a ferret chose, so the credential-shape rules must cost the same per character whatever it
 * holds. Before, `abc-def_ghi-` repeated cost 13.9 s at 256 KiB (quadratic) and a 1 MiB output held the daemon for ~80 s.
 * The answer's correctness (the same masks as the old rules) is the unit tier's `redaction-equivalence.test.ts`.
 */

const repeatTo = (unit: string, size: number): string => unit.repeat(Math.ceil(size / unit.length)).slice(0, size);
/** Pseudo-random base64 (a fixed seed: the same bytes every run). */
const base64Run = (size: number): string => {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let seed = 12345;
  let out = '';
  while (out.length < size) {
    seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff;
    out += alphabet[seed % 64];
  }
  return out;
};

const HOSTILE: Readonly<Record<string, (size: number) => string>> = {
  'assignment: abc-def_ghi- repeated': size => repeatTo('abc-def_ghi-', size),
  'assignment: one long chain, then token=': size => `${repeatTo('a_', size)}token=x`,
  'scheme: a-b-c- repeated, no ://': size => repeatTo('a-b-c-', size),
  'scheme: h:// repeated, no @': size => repeatTo('h://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', size),
  'jwt: eyJ- repeated': size => repeatTo('eyJ-', size),
  'jwt: eyJabcdefg- repeated': size => repeatTo('eyJabcdefg-', size),
  'jwt: eyJabcdefg. repeated': size => repeatTo('eyJabcdefg.', size),
  'one base64 run': base64Run,
  'a hex run': size => repeatTo('a1b2c3d4e5f6', size),
  '= only': size => '='.repeat(size),
  'a=b& repeated': size => repeatTo('a=b&', size),
  'token=x repeated': size => repeatTo('token=x ', size),
  'token=" unclosed': size => repeatTo('token="x', size),
  "password='q repeated": size => repeatTo("password='x ", size),
  'Bearer then blanks': size => `Bearer${' '.repeat(size)}`,
  'sha256: then blanks': size => `sha256:${' '.repeat(size)}`,
  'BEGIN repeated': size => repeatTo('-----BEGIN A ', size),
  'sk- repeated': size => repeatTo('sk-', size),
};

const MIB = 1024 * 1024;
/** Longest stretch the main thread did not run anything else, while `work` ran (a 1 ms timer measures it). */
const longestHold = async (work: () => Promise<unknown>): Promise<{ maxGap: number; total: number }> => {
  let last = performance.now();
  let maxGap = 0;
  const timer = setInterval(() => {
    const now = performance.now();
    maxGap = Math.max(maxGap, now - last);
    last = now;
  }, 1);
  const started = performance.now();
  last = started;
  await work();
  const total = performance.now() - started;
  maxGap = Math.max(maxGap, performance.now() - last);
  clearInterval(timer);
  return { maxGap, total };
};

describe('the credential-shape rules cost the same per character on any text', () => {
  const guard = new ConnectorTextGuard(async text => text);

  for (const [name, make] of Object.entries(HOSTILE)) {
    it(`${name}: 256 KiB takes under a second, whole`, () => {
      const text = make(256 * 1024);
      const started = performance.now();
      redactCredentialPatterns(text);
      const took = performance.now() - started;
      console.log(`${name} 256 KiB: ${took.toFixed(1)} ms`);
      expect(took).toBeLessThan(1000);
    }, 120_000);

    it(`${name}: 1 MiB through the guard never holds the thread for 60 ms`, async () => {
      const text = make(MIB);
      await guard.clean(text.slice(0, 4096)); // warm: the first pass is never the steady state
      const { maxGap, total } = await longestHold(async () => await guard.clean(text));
      console.log(`${name} 1 MiB: max gap ${maxGap.toFixed(1)} ms, total ${total.toFixed(0)} ms`);
      expect(maxGap).toBeLessThan(60);
    }, 120_000);
  }
});
