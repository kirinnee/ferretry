import { afterEach, describe, expect, test } from 'bun:test';
import type { RunnerHandle } from '@ferretry/core-ferrets/contract';
import type { AcpExtensionMethod } from '../../contract/index.ts';
import { type Gauge, MASKED, SECRET, standIn } from '../support/masking-stand-in.ts';
import { FERRET, type World, world } from '../support/world.ts';

/** CORE-4c-3: an extension answer is masked through the scope's sliced `textAsync` (cap MAX_EXTENSION_RESULT_BYTES 4 MiB, extension.ts). */
const worlds: World[] = [];
const handles: [World, RunnerHandle][] = [];
afterEach(async () => {
  for (const [made, handle] of handles.splice(0)) await made.runner.stop(handle, 'now').catch(() => undefined);
  for (const made of worlds.splice(0)) await made.done();
});

async function started(gauge: Gauge, withAsync: boolean): Promise<World> {
  const w = await world(undefined, [], undefined, false, standIn(gauge, withAsync));
  worlds.push(w);
  const result = await w.runner.start(await w.spec({}));
  if (!result.ok) throw new Error(`start refused: ${result.error}\n${w.logLines()}`);
  handles.push([w, result.value.handle]);
  return w;
}
const ask = (w: World, params: unknown) =>
  w.runner.request(FERRET, '_ferretry/echo' as AcpExtensionMethod, params, 10_000);

describe('CORE-4c-3: an extension answer through textAsync', () => {
  test('the sliced answer equals the sync text’s (values and keys masked), and a large answer never asks the sync text', async () => {
    const gauges = { sync: { big: 0, sliced: 0 }, sliced: { big: 0, sliced: 0 } };
    const params = { a: `x ${SECRET} y`, [SECRET]: 1, list: [SECRET] };
    const sync = await ask(await started(gauges.sync, false), params);
    const sliced = await ask(await started(gauges.sliced, true), params);
    expect(sliced).toEqual(sync);
    expect(JSON.stringify(sliced)).not.toContain(SECRET);
    expect(JSON.stringify(sliced)).toContain(MASKED);
    expect(gauges.sliced.sliced).toBeGreaterThan(0);

    const large = await ask(await started(gauges.sliced, true), { text: `${SECRET} ${'y'.repeat(900 * 1024)}` });
    expect(large.ok).toBe(true);
    expect(gauges.sliced.big).toBe(0);
  });
});
