import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { STAND_CAP_MS } from '../../../../daemon/prompts/adapters/prompt-asks.ts';

/**
 * The first page and the Agenda name a ferret that "just asked something" for as long as no line can stand for it. A screen whose
 * reading flips is told only after {@link STAND_CAP_MS}, so the app's appWindow (`JUST_ASKED_WITHIN_MS`, another package, read here as
 * text because a test may not import another package's source) must stay above that cap plus one wake of the sweep: otherwise both
 * pages would say "All done" over a parked ferret between the two.
 */
const WAKE_MS = 30_000;
const source = await Bun.file(resolve(import.meta.dir, '../../../../../../app/src/home/just-asked.ts')).text();
const appWindow = Number(/export const JUST_ASKED_WITHIN_MS = ([\d_]+);/u.exec(source)?.[1]?.replaceAll('_', ''));

describe('the first page appWindow and the three-minute cap', () => {
  test('the app appWindow is read from its source, and is a number', () => {
    expect(Number.isFinite(appWindow)).toBe(true);
  });

  test('stays above the cap plus one wake, so no stretch has neither a line nor the "just asked" word', () => {
    expect(appWindow).toBeGreaterThanOrEqual(STAND_CAP_MS + WAKE_MS);
  });
});
