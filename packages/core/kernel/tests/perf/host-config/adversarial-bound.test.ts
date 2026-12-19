/**
 * The SPEED half of `../../unit/host-config/adversarial-bound.test.ts`: every hostile shape at the size cap answers
 * within one hard bound through every door a text comes in by, and a text far over the cap is refused as fast as one at
 * it. The answers (the last good version stays, the fixed sentence) are held here at the size cap and in unit on small shapes.
 *
 * The DOOR tests (validate/write, reload/read) already keep the best of up to three CPU samples (a stricter statistic than
 * a max) and are unchanged. The tests that timed ONE call against the bound (the word-shape mask and flag rule, the write
 * and read doors on word shapes, the text over the cap) now time many calls and judge them with `callProblems`:
 *   - the text over the cap is refused before anything reads it (microseconds a call): 101 calls and a p99, same text and bound;
 *   - the word-shape tests cost tens to hundreds of ms a call, so a p99 of 101 calls was ~70 minutes; they run 11 calls and a p90
 *     on a fixture of HALF the cap under HALF the bound (1500 ms): the passes are linear in the text (measured, p90 of 11:
 *     see the pull request), so a half-size text under a half bound proves what the full one did. A quadratic pass costing C at
 *     the cap costs C/4 at half against a bound of 750, so it fails from C > 3 s (was 1.5 s); the slow shapes this guards
 *     (seconds to days at the cap) still fail.
 */
import { describe, expect, test } from 'bun:test';
import { findFlagSecrets } from '@ferretry/std/credential-words';
import { callProblems, describeCalls, P90_CALLS, P99_CALLS, timeCallsSync } from '@ferretry/std/testing/gaps';
import { CONFIG_FILE_MAX_BYTES, readConfigText } from '@ferretry/std/yaml';
import { checkConfigText } from '../../../host/config/check.ts';
import { shownConfigText } from '../../../host/config/shown-text.ts';
import {
  call,
  ferretStanding,
  mcpWorld,
  prepared,
  UNITS,
  VOICE,
  voiceDef,
  wordShapes,
} from '../../unit/host-config/adversarial-support.ts';
import { adversarialTexts, PRIVATE_WORD, REFUSED_AT_THE_CAP } from '../../unit/host-config/adversarial-texts.ts';
import { openDef } from '../../unit/host-config/masked-support.ts';

/** A hard bound per call, far above one linear pass: the slow shapes this guards took seconds to days at this size. */
const BOUND_MS = 1500;
/** The word-shape tests' text is this fraction of the size cap, and their bound is `BOUND_MS` times it (the passes are linear). */
const SIZE_FRACTION = 1 / 2;
const WORD_CAP = CONFIG_FILE_MAX_BYTES * SIZE_FRACTION;
const WORD_BOUND_MS = BOUND_MS * SIZE_FRACTION;
/** Calls per word-shape series: each costs tens to hundreds of ms, so 11 and a p90. */
const WORD_CALLS = P90_CALLS;

/**
 * The CPU the main thread spends in `act`, in ms (everything here is in memory, so all of it is on the main thread). A
 * bound on the clock measures the box as much as the code, and a call is hundreds of ms, far above the CPU clock's tick.
 */
async function timed(act: () => Promise<unknown> | unknown): Promise<number> {
  if (typeof process.threadCpuUsage !== 'function') throw new Error('process.threadCpuUsage is not available');
  const before = process.threadCpuUsage();
  await act();
  const spent = process.threadCpuUsage(before);
  return (spent.user + spent.system) / 1_000;
}

/**
 * The CPU clock must read something. Only the !!omap shapes (hundreds of ms a call) can say so: a cheap shape, such as a
 * long comment, costs under the clock's 1 ms tick and reads 0 on a clock that works.
 */
function clockReads(label: string, ms: number): void {
  if (label.includes('!!omap')) expect(ms).toBeGreaterThan(0);
}

/**
 * The BEST of up to three samples: a quadratic path is slow in every sample and fails, a collection or a busy moment on
 * a shared runner lands in one and does not. A further sample is taken only while the best so far fails the bound
 * (re-sampling one cost a fresh world and a reload each, enough to cross bun's 5 s test timeout at 750 ms a call). A
 * later attempt starts from a world of its own, because a check one load made is remembered and a second call on the
 * same world would measure the memo, not the parse.
 */
async function bestOf(sample: (attempt: number) => Promise<number>): Promise<number> {
  let best = Number.POSITIVE_INFINITY;
  for (let attempt = 0; attempt < 3 && best >= BOUND_MS; attempt += 1) {
    best = Math.min(best, await sample(attempt));
  }
  return best;
}

describe('every hostile shape at the size cap answers within the bound, at every door', () => {
  for (const [label, text] of adversarialTexts(CONFIG_FILE_MAX_BYTES)) {
    test(`T-0033 T-0034 ${label}: validate and write each answer in under ${BOUND_MS} ms`, async () => {
      const first = await prepared();
      let last = first;
      let slowest = 0;
      for (const tool of ['config.validate', 'config.write'] as const) {
        const spent = await bestOf(async attempt => {
          last = attempt === 0 ? first : await prepared();
          return await timed(() => last.agent.run(call({ tool, path: 'voice.yaml', text }), ferretStanding));
        });
        slowest = Math.max(slowest, spent);
        expect(spent).toBeLessThan(BOUND_MS);
      }
      clockReads(label, slowest);
      // Either the text checked and is in effect, or it was refused and the file is as it was.
      const { fs, files } = last;
      const now = await fs.readText(VOICE);
      expect(now === text || now === 'limit: 7\n').toBe(true);
      if (now !== text) expect(files.port('voice').file(voiceDef)?.limit).toBe(7);
    });

    test(`T-0032 ${label}, hand-written: the reload and config_read each answer in under ${BOUND_MS} ms`, async () => {
      const first = await prepared();
      let last = first;
      const reloaded = await bestOf(async attempt => {
        last = attempt === 0 ? first : await prepared();
        last.fs.seed(VOICE, text);
        return await timed(() => last.files.reload());
      });
      clockReads(label, reloaded);
      expect(reloaded).toBeLessThan(BOUND_MS);
      const { files } = last;
      const state = files.status().files.find(file => file.path === 'voice.yaml')?.state;
      if (state !== 'ok') expect(files.port('voice').file(voiceDef)?.limit).toBe(7);
      const read = await bestOf(async attempt => {
        let target = last;
        if (attempt > 0) {
          target = await prepared();
          target.fs.seed(VOICE, text);
          await target.files.reload();
        }
        return await timed(() => target.agent.run(call({ tool: 'config.read', path: 'voice.yaml' }), ferretStanding));
      });
      expect(read).toBeLessThan(BOUND_MS);
    });
  }
});

describe('the shapes whose answer depends on their size are refused at the cap as the unit tier refuses them small', () => {
  const full = new Map(adversarialTexts(CONFIG_FILE_MAX_BYTES));
  for (const [label, { message }] of REFUSED_AT_THE_CAP)
    test(`${label}: read at the cap, the first refusal is "${message}"`, () => {
      const read = readConfigText(full.get(label) ?? '');
      expect(read.ok ? undefined : read.errors[0]?.message).toBe(message);
    });
});

describe('a text over the size cap is refused before anything reads it, as fast as one at it', () => {
  const over = `note: ${PRIVATE_WORD}\n${'#'.repeat(CONFIG_FILE_MAX_BYTES)}`;
  const overInBytes = `note: ${'é'.repeat(CONFIG_FILE_MAX_BYTES / 2)}`;

  test(`the check answers in under ${BOUND_MS} ms, a text sixty-four times the cap included`, () => {
    for (const text of [over, overInBytes, ' '.repeat(64 * CONFIG_FILE_MAX_BYTES)]) {
      // Refused before the text is read: microseconds a call, so 101 calls and a p99.
      const { durations } = timeCallsSync(() => checkConfigText(voiceDef, 'voice.yaml', text, 'fy'), P99_CALLS);
      expect(callProblems(durations, BOUND_MS)).toEqual([]);
    }
  });
});

describe('T-A10 the kernel word cutter and the flag rule stay linear on hostile words', () => {
  for (const [label, unit] of UNITS) {
    for (const [shape, text] of wordShapes(unit, WORD_CAP)) {
      test(`T-A10 CFG-LEAK-R ${label}, ${shape}: the mask and findFlagSecrets each answer in under ${WORD_BOUND_MS} ms`, () => {
        const masks = timeCallsSync(() => shownConfigText(openDef, 'open.yaml', text, 'fy'), WORD_CALLS).durations;
        console.info(`mask ${label}, ${shape}: ${describeCalls(masks, WORD_BOUND_MS)}`);
        expect(callProblems(masks, WORD_BOUND_MS)).toEqual([]);
        const read = readConfigText(text);
        if (read.ok) {
          const flags = timeCallsSync(() => findFlagSecrets(read.read.value), WORD_CALLS).durations;
          console.info(`flags ${label}, ${shape}: ${describeCalls(flags, WORD_BOUND_MS)}`);
          expect(callProblems(flags, WORD_BOUND_MS)).toEqual([]);
        }
      });
    }
  }

  for (const [label, unit] of UNITS)
    test(`T-A10 CFG-LEAK-W ${label}: the write door answers a hostile text at half the cap within the bound, and the read door after it`, async () => {
      for (const [shape, text] of wordShapes(unit, WORD_CAP)) {
        // A check one load made is remembered, and a second call on the same world would measure the memo, not the
        // pass (see `bestOf`): each call is a world of its own, loaded, written to, then read.
        const writes: number[] = [];
        const reads: number[] = [];
        for (let attempt = 0; attempt < WORD_CALLS; attempt += 1) {
          const agent = await mcpWorld();
          writes.push(
            await timed(() => agent.run(call({ tool: 'config.write', path: 'mcp/srv.yaml', text }), ferretStanding)),
          );
          reads.push(await timed(() => agent.run(call({ tool: 'config.read', path: 'mcp/srv.yaml' }), ferretStanding)));
        }
        console.info(`write ${label}, ${shape}: ${describeCalls(writes, WORD_BOUND_MS)}`);
        console.info(`read ${label}, ${shape}: ${describeCalls(reads, WORD_BOUND_MS)}`);
        expect(callProblems(writes, WORD_BOUND_MS)).toEqual([]);
        expect(callProblems(reads, WORD_BOUND_MS)).toEqual([]);
      }
    });
});
