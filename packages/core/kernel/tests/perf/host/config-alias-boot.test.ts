/**
 * The SPEED half of `../../unit/host/config-alias-boot.test.ts`: a configuration file full of YAML aliases at HALF the
 * size limit, and every hostile shape at half the size cap, is read at boot (and a reload) within one hard bound. The
 * answers (the refusal, the last good version, no alias name said) are unit's.
 *
 * A call costs a whole boot, so a p99 of 101 calls was ~33 minutes. Each shape is instead booted 11 times over one home
 * and judged by its p90 (`callProblems`). The fixture is half the size and the bound half the old one (1500 ms): the read
 * is linear in the text, so a half-size file under a half bound proves what the full one did. It cannot shrink further
 * and keep the shapes this guards: a quadratic read costing C at the full size costs C/4 at half against a bound of 750,
 * so it fails from C > 3 s (was 1.5 s); the read this guards took minutes, and still fails.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { callProblems, describeCalls, P90_CALLS } from '@ferretry/std/testing/gaps';
import { AGENT_CONFIG_TEXT_MAX_BYTES } from '../../../contract/agent-config.ts';
import { CONFIG_FILE_MAX_BYTES } from '@ferretry/std/yaml';
import { adversarialTexts, PRIVATE_WORD } from '../../unit/host-config/adversarial-texts.ts';
import {
  aliasesAt,
  boot,
  bootOnce,
  cleanup,
  home,
  namesNothing,
  stopWorld,
  writeVoice,
} from '../../unit/host/config-alias-world.ts';

/** The files are this fraction of the size limit; the bound is the old one times it (the read is linear in the text). */
const SIZE_FRACTION = 1 / 2;
/** A hard bound, far above one linear read (1500 ms at the full size); the quadratic read this guards took minutes. */
const BOUND_MS = 1500 * SIZE_FRACTION;
/** Boots per shape: one costs hundreds of ms, so 11 and a p90 (`sorted[floor(11 * 0.9)]` drops the worst one). */
const CALLS = P90_CALLS;

afterEach(cleanup);

/** A home whose last good version is \`limit: 7\`, then \`text\` as the file: every boot of it is the cold read of \`text\`. */
async function homeHolding(text: string): Promise<string> {
  const at = await home();
  await bootOnce(at, async first => {
    await writeVoice(at, 'limit: 7\n');
    await first.reload();
  });
  await writeVoice(at, text);
  return at;
}

describe('a file at half the size limit is read in one pass at boot and on reload', () => {
  test('a 128 KiB file of aliases, the last unresolved: boot and the reload each read it in under the bound', async () => {
    // A file at half the agent door's size limit, every line an alias, the last one unresolved.
    const at = await homeHolding(aliasesAt(AGENT_CONFIG_TEXT_MAX_BYTES * SIZE_FRACTION));
    const boots: number[] = [];
    const reloads: number[] = [];
    for (let call = 0; call < CALLS; call += 1) {
      const booting = performance.now();
      const world = await boot(at);
      boots.push(performance.now() - booting);
      expect(world.limit()).toBe(7);
      expect(world.voiceIssues()[0]?.message).toContain('not set before it');

      const reloading = performance.now();
      await world.reload();
      reloads.push(performance.now() - reloading);
      expect(world.limit()).toBe(7);
      namesNothing(world);
      await stopWorld(world);
    }
    // Boot does more than read one file; the read itself is what the bound is about, so it is given the bound twice.
    console.info(`aliases boot: ${describeCalls(boots, BOUND_MS * 2)}; reload: ${describeCalls(reloads, BOUND_MS)}`);
    expect(callProblems(boots, BOUND_MS * 2)).toEqual([]);
    expect(callProblems(reloads, BOUND_MS)).toEqual([]);
  });
});

describe('every hostile shape at half the size cap: boot reads it within the bound and never fails', () => {
  for (const [label, text] of adversarialTexts(CONFIG_FILE_MAX_BYTES * SIZE_FRACTION)) {
    test(`${label}: boot answers in under ${BOUND_MS} ms, and the last good version stays unless the file checks`, async () => {
      const at = await homeHolding(text);
      const boots: number[] = [];
      for (let call = 0; call < CALLS; call += 1) {
        const booting = performance.now();
        const world = await boot(at);
        boots.push(performance.now() - booting);
        if (world.voiceState() !== 'ok') expect(world.limit()).toBe(7);
        namesNothing(world, PRIVATE_WORD);
        await stopWorld(world);
      }
      console.info(`${label}: ${describeCalls(boots, BOUND_MS)}`);
      expect(callProblems(boots, BOUND_MS)).toEqual([]);
    });
  }
});
