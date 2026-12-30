import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import should from 'should';
import { bootWithLoops, steps, TINY } from './support/never-tiny-steps.ts';
import type { RealDaemon } from './support/real-daemon.ts';

/**
 * WHAT STARTS WITH NO QUESTION (docs/board.md "Never tiny"), run by the real `fy` of a ferret against a real daemon: a colour, and a line of text
 * that only names an amount. What is held to a plan, the whole way: `never-tiny-real-daemon.test.ts`.
 */

setDefaultTimeout(120_000);

describe('what starts at once', () => {
  let daemon: RealDaemon;
  beforeAll(async () => {
    daemon = await bootWithLoops();
  });
  afterAll(async () => await daemon?.dispose());

  it('should let a colour start at once', async () => {
    const { ran, stageOf, wish } = steps(daemon);
    const id = await wish('Kitchen clock', 'Make the kitchen clock green.');
    await ran('f1', 'task', 'triage', id, ...TINY);
    should(await stageOf(id)).equal('work');
  });

  it('should let a line of text that names an amount start at once, and hold what is bought to a plan', async () => {
    const { ran, stageOf, wish } = steps(daemon);
    const line = await wish(
      'Order line',
      'I want a line of text for an order: "2 x Apple, 0.90 dollars". Plan it first.',
    );
    await ran('f1', 'task', 'triage', line, ...TINY);
    should(await stageOf(line)).equal('work');

    const shoes = await wish('Shoes', 'Order shoes, the label says "only 40 euros today".');
    const refused = await daemon.fy('f1', ['task', 'triage', shoes, ...TINY]);
    expect(refused.code).not.toBe(0);
    should(refused.err).containEql(`&${shoes} is about money ("40 euros"), which always gets a plan first`);
    should(await stageOf(shoes)).equal('triage');
  });
});
