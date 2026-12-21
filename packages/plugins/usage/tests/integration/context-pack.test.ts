/**
 * THE FIRST OPEN OF A PACK OF 60 over the real route, analyzer and fold (the rig in support/): the answer is whole (every member
 * read, nothing partial, repeats, insights and the costliest turns filled) and a second open reads on from the kept folds.
 * How FAST it is lives in tests/realworld/context-pack-speed.test.ts: a clock claim does not belong in this tier.
 */
import { describe, expect, test } from 'bun:test';
import type { ContextAnalysis } from '../../contract/index.ts';
import { bootPack, MEMBERS, TURNS } from './support/context-pack-rig.ts';

const open = async (h: Awaited<ReturnType<typeof bootPack>>): Promise<ContextAnalysis> =>
  await (await h.request('GET', '/v1/ferrets/lead/context', { query: { scope: 'pack' } })).json<ContextAnalysis>();

describe('the first open of a pack of 60', () => {
  test('answers whole, with every section filled, and the second open resumes from the kept folds', async () => {
    const h = await bootPack();
    const first = await open(h);
    expect(first.partial).toBeNull();
    expect(first.members).toHaveLength(MEMBERS);
    expect(first.kpis.turns).toBe(MEMBERS * TURNS);
    expect(first.repeats.length).toBeGreaterThan(0);
    expect(first.insights.length).toBeGreaterThan(0);
    expect(first.costliest.length).toBeGreaterThan(0);
    const second = await open(h);
    expect(second.kpis).toEqual(first.kpis);
    await h.stop();
  });
});
