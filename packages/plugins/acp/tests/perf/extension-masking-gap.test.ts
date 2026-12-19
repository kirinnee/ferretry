/**
 * CORE-4c-3 (perf tier): an extension answer is masked without holding the main thread over 60 ms. Cap: an answer up to
 * MAX_EXTENSION_RESULT_BYTES, 4 MiB (extension.ts); the echo fixture can send 900 KiB (the request is capped at 1 MiB). The
 * stand-in scope holds the thread as the Vault's sync `text` does; see `../support/masking-stand-in.ts`.
 */
import { afterEach, expect, test } from 'bun:test';
import type { AcpExtensionMethod } from '../../contract/index.ts';
import { describeGaps, gapsOfRepeated, holdProblems } from '@ferretry/std/testing/gaps';
import { SECRET, standIn } from '../support/masking-stand-in.ts';
import { FERRET, type World, world } from '../support/world.ts';

const worlds: World[] = [];
afterEach(async () => {
  for (const made of worlds.splice(0)) await made.done();
});

test('a 900 KiB extension answer: p90 gap under 60 ms', async () => {
  const gauge = { big: 0, sliced: 0 };
  const w = await world(undefined, [], undefined, false, standIn(gauge, true));
  worlds.push(w);
  const result = await w.runner.start(await w.spec({}));
  if (!result.ok) throw new Error(`start refused: ${result.error}`);
  const params = { text: `${SECRET} ${'y'.repeat(900 * 1024)}` };
  const request = () => w.runner.request(FERRET, '_ferretry/echo' as AcpExtensionMethod, params, 10_000);
  await request(); // warm

  const { gaps } = await gapsOfRepeated(async () => expect((await request()).ok).toBe(true));

  console.log(`acp extension answer 900 KiB: ${describeGaps(gaps, 60)}`);
  expect(gauge.big).toBe(0);
  expect(holdProblems(gaps, 60)).toEqual([]);
  await w.runner.stop(result.value.handle, 'now').catch(() => undefined);
}, 60_000);
