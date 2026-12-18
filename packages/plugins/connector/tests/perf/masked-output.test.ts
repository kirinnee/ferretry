import { describe, expect, it } from 'bun:test';
import { ConnectorTextGuard, redactCredentialPatterns, redactHostTokenShapes } from '../../daemon/lib/mcp/redaction.ts';
import { storedSecretMask } from '../../daemon/lib/mcp/stored-secret-mask.ts';
import { describeGaps, gapsOf, gapsOfRepeated, holdProblems } from '@ferretry/std/testing/gaps';
import { slicedRedaction, type SlicedCalls } from '../support/sliced-redaction.ts';

/**
 * CORE-4c-4: a connector tool's output or argument (a request body is at most 1 MiB, `mcp-endpoint.ts` MCP_MAX_BODY_BYTES)
 * is masked by the Vault's sliced door and never holds the main thread for long. The stand-in Vault spends 120 ns per
 * character (the real keyed matcher on a flood of key prefixes, M: about 1 MiB in 98-152 ms synchronously) in ONE block by
 * `text` and in 16 KiB pieces by `textAsync`; the credential-shape rules and the host-token shape are the REAL ones.
 */
const COST_MS_PER_1000_CHARS = 0.12;
const SECRET = 'stored-secret-value-7f3a';
const ONE_MIB = 1024 * 1024;

const textOf = (unit: string): string => unit.repeat(Math.ceil(ONE_MIB / unit.length)).slice(0, ONE_MIB);
const calls = (): SlicedCalls => ({ sync: [], sliced: [] });

describe('a connector text never holds the main thread for long', () => {
  for (const [kind, unit] of [
    ['ordinary words', `line of ordinary tool output ${SECRET} with words, 12345 and more\n`],
    ['a flood of key prefixes', 'sk-ant-api03sk-ant-'],
    ['assignment-like', 'password = value; api_key: abc; token=xyz\n'],
  ] as const)
    it(`a 1 MiB output (${kind}) through the Vault door: p99 gap under 60 ms`, async () => {
      const text = textOf(unit);
      const before = await gapsOf(async () => {
        await slicedRedaction(SECRET, calls(), COST_MS_PER_1000_CHARS).read(scope => scope.text(text));
      });
      const mask = storedSecretMask(slicedRedaction(SECRET, calls(), COST_MS_PER_1000_CHARS));
      const after = await gapsOfRepeated(async () => await mask(text));
      const beforeWorst = Math.max(...before.gaps);
      console.log(
        `1 MiB through the Vault door, ${kind}: before worst gap ${beforeWorst.toFixed(1)} ms; after ${describeGaps(after.gaps, 60)} (${after.ticks} ticks, ${after.runs} runs)`,
      );
      expect(beforeWorst).toBeGreaterThan(60);
      expect(after.ticks).toBeGreaterThan(20);
      expect(holdProblems(after.gaps, 60)).toEqual([]);
    }, 60_000);

  // DECLARED GAP (CORE-4c-4 finding): the credential-SHAPE rules of `redactCredentialPatterns` are quadratic on a long run
  // with no separator (the assignment rule's nested quantifier, the scheme-userinfo rule): 2.7 s at 64 KiB, 13.9 s at 256 KiB
  // (M). They are not changed here (changing them changes the masks); ordinary text is measured so a regression shows.
  it('a 1 MiB ordinary output through the whole guard (Vault door + shape rules): p99 gap under 60 ms', async () => {
    const text = textOf(`line of ordinary tool output ${SECRET} with words, 12345 and more\n`);
    const guard = new ConnectorTextGuard(storedSecretMask(slicedRedaction(SECRET, calls(), COST_MS_PER_1000_CHARS)));
    const rules = await gapsOf(async () => redactCredentialPatterns(text));
    const after = await gapsOfRepeated(async () => await guard.clean(text));
    console.log(
      `1 MiB ordinary output, whole guard: ${describeGaps(after.gaps, 60)} (${after.runs} runs); shape rules alone worst ${Math.max(...rules.gaps).toFixed(1)} ms`,
    );
    expect(holdProblems(after.gaps, 60)).toEqual([]);
  }, 60_000);

  it('a 1 MiB argument through the host-token shape pass: p99 gap under 60 ms', async () => {
    for (const text of [textOf(`${'A'.repeat(42)} `), textOf(`${'A'.repeat(300)} `), textOf('ordinary words ')]) {
      const { gaps, runs } = await gapsOfRepeated(async () => redactHostTokenShapes(text));
      console.log(`1 MiB host-token shape pass: ${describeGaps(gaps, 60)} (${runs} runs)`);
      expect(holdProblems(gaps, 60)).toEqual([]);
    }
  }, 60_000);
});
