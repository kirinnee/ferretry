import { describe, expect, test } from 'bun:test';
import { resolve } from 'node:path';
import { HELPER_HOLD_MS, STAND_CAP_MS } from '../../../../daemon/prompts/adapters/prompt-asks.ts';

/**
 * The first page and the Agenda name a ferret that "just asked something" for as long as no line can stand for it. A screen whose
 * reading flips is told only after {@link STAND_CAP_MS}, so the app's window (`JUST_ASKED_WITHIN_MS`, another package, read here as
 * text because a test may not import another package's source) must stay above that cap plus one wake of the sweep: otherwise both
 * pages would say "All done" over a parked ferret between the two.
 */
const WAKE_MS = 30_000;
const source = await Bun.file(resolve(import.meta.dir, '../../../../../../app/src/home/just-asked.ts')).text();
const appWindow = Number(/export const JUST_ASKED_WITHIN_MS = ([\d_]+);/u.exec(source)?.[1]?.replaceAll('_', ''));

const appLeadHold = Number(/export const LEAD_HOLD_MS = ([\d_]+);/u.exec(source)?.[1]?.replaceAll('_', ''));

const statusSource = await Bun.file(
  resolve(import.meta.dir, '../../../../../../core/ferrets/cli/lib/session/status-controller.ts'),
).text();
const statusLeadHold = Number(/export const LEAD_HOLD_MS = ([\d_]+);/u.exec(statusSource)?.[1]?.replaceAll('_', ''));

describe("fy status and the five minutes a helper question is its lead's", () => {
  test('says "waiting for its lead" for exactly as long as Conversation holds a helper question', () => {
    expect(statusLeadHold).toBe(HELPER_HOLD_MS);
  });
});

describe("the list and the five minutes a helper's question is its lead's", () => {
  test('the app says "waits for its lead" for exactly as long as Conversation holds a helper question', () => {
    expect(appLeadHold).toBe(HELPER_HOLD_MS);
  });
});

describe('the first page window and the three-minute cap', () => {
  test('the app window is read from its source, and is a number', () => {
    expect(Number.isFinite(appWindow)).toBe(true);
  });

  test('stays above the cap plus one wake, so no stretch has neither a line nor the "just asked" word', () => {
    expect(appWindow).toBeGreaterThanOrEqual(STAND_CAP_MS + WAKE_MS);
  });
});
