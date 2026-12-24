/**
 * ROUND_WAITS, section B: the START LINE with the REAL Loops door. Core/ferrets' real service, line and look joined to Loops' real
 * money service (`support/line-world.ts`); the clock moves in looks of 5 s (Loops' own look every 15 s) and timers really fire.
 * A row that is red on today's code is a finding for the builder of the wait, not a cure here.
 */
import { describe, expect, test } from 'bun:test';
import { ferretId } from '../../../../core/ferrets/contract/testing/index.ts';
import { lineWorld } from '../support/line-world.ts';

const MONEY_WORDS = /waiting for the money check of its task/u;
const kid = ferretId('kid1');

describe('line-unknown: a helper waits for the figure of the builder that is not read yet', () => {
  test('told: the line words, once; the helper stays; nothing launches', async () => {
    const w = await lineWorld();
    await w.member('builder', 1);
    const started = await w.startHelper();
    if (!started.ok) throw new Error(JSON.stringify(started.error));
    // The one yes of its start is in; now the builder's figure cannot be read (Usage has not caught up).
    w.unread('builder');
    expect(w.line.has(kid)).toBe(true);
    w.open();
    await w.looksFor(60_000);
    expect(w.shown.get('kid1') ?? '').toMatch(MONEY_WORDS);
    expect(w.line.has(kid)).toBe(true);
    expect(w.f.runner.starts).toBe(0);
  });
});
