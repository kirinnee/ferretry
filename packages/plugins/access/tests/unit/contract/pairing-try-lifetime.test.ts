/**
 * A pairing code lives two minutes everywhere EXCEPT a try build (a fy-try test instance), where it lives an hour. The switch is a
 * compile-time define, so the proof is a real compile of the real contract with and without it.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  PAIRING_CODE_MAX_ATTEMPTS,
  PAIRING_CODE_TTL_SECONDS,
  pairingCodeTtlSeconds,
  TRY_PAIRING_CODE_TTL_SECONDS,
} from '../../../contract/pairing.ts';

const scratch = mkdtempSync(join(tmpdir(), 'fy-try-lifetime-'));
afterAll(() => rmSync(scratch, { recursive: true, force: true }));
const contract = join(import.meta.dir, '../../../contract/pairing.ts');

/** One entry per build: a path no earlier build used, so the module loaded below is always a fresh graph. */
let builds = 0;

/**
 * The lifetime and the words a build of the contract carries, from a real `Bun.build` with `define`. The built file is
 * loaded HERE, in a fresh module graph of its own, not handed to a second `bun` process: a unit test starts none, and the
 * compile is what is under proof.
 */
async function lifetimeOf(define: Record<string, string>) {
  const entry = join(scratch, `entry-${String(builds++)}.ts`);
  writeFileSync(
    entry,
    `import { PAIRING_CODE_LIFETIME_WORDS, pairingCodeTtlSeconds } from ${JSON.stringify(contract)};
console.log(JSON.stringify({ seconds: pairingCodeTtlSeconds(), words: PAIRING_CODE_LIFETIME_WORDS }));
`,
  );
  const built = await Bun.build({ entrypoints: [entry], target: 'bun', define });
  expect(built.success).toBe(true);
  const out = `${entry}.js`;
  const [output] = built.outputs;
  if (output === undefined) throw new Error('the build made no output');
  writeFileSync(out, await output.text());
  // The program says its answer on `console.log`, exactly as it did in a child: keep the line, give the console back.
  const said: string[] = [];
  const log = console.log;
  console.log = (...args: unknown[]) => void said.push(args.map(String).join(' '));
  try {
    await import(out);
  } finally {
    console.log = log;
  }
  // It ran to its end (an import that throws rejects here) and said its one line, as the child's exit code 0 and stdout did.
  expect(said).toHaveLength(1);
  return JSON.parse(said[0] ?? '') as { seconds: number; words: string };
}

describe('how long a pairing code lives', () => {
  test('the constants: two minutes, or two hours in a try build; five guesses per code either way', () => {
    expect(PAIRING_CODE_TTL_SECONDS).toBe(120);
    expect(TRY_PAIRING_CODE_TTL_SECONDS).toBe(7200);
    expect(PAIRING_CODE_MAX_ATTEMPTS).toBe(5);
  });

  test('the function picks by build kind, and this test run (no define) is not a try build', () => {
    expect(pairingCodeTtlSeconds(false)).toBe(120);
    expect(pairingCodeTtlSeconds(true)).toBe(7200);
    expect(pairingCodeTtlSeconds()).toBe(120);
  });

  test('a normal build, compiled, mints two-minute codes and says "two minutes"', async () => {
    expect(await lifetimeOf({})).toEqual({ seconds: 120, words: 'two minutes' });
  });

  test('a try build, compiled with the define, mints two-hour codes', async () => {
    const built = await lifetimeOf({ __FY_TRY_INSTANCE__: 'true' });
    expect(built.seconds).toBe(7200);
    expect(built.words).toBe('120 minutes');
  });

  test('a define that is not exactly true (the string "true", 1) is not a try build', async () => {
    expect((await lifetimeOf({ __FY_TRY_INSTANCE__: '"true"' })).seconds).toBe(120);
    expect((await lifetimeOf({ __FY_TRY_INSTANCE__: '1' })).seconds).toBe(120);
  });
});
