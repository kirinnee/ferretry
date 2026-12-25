import { describe, it } from 'bun:test';
import should from 'should';
import type { WardenInvestigationRecord } from '../../daemon/lib/triage.ts';
import { at, enabled, harness, NOW } from './sweep-harness.ts';

/**
 * What one sweep spends on the investigations it keeps for a day: one keyed price per UNPRICED record. v4 re-read and
 * re-priced the whole analytics history once per unpriced investigation (33 × 11.5k rows, ~12 s of main thread).
 */

const COUNT = 40;

const records = (): WardenInvestigationRecord[] =>
  Array.from({ length: COUNT }, (_, index) => ({
    id: `w${String(index)}`,
    scope: 'fleet' as const,
    origin: 'sweep' as const,
    startedAt: at(-60),
    finishedAt: at(-30),
    reportPath: `reports/w${String(index)}.md`,
  }));

describe('the sweep over a day of finished investigations', () => {
  it('should price every unpriced investigation with one keyed ask each, and never ask again for a priced one', async () => {
    // Arrange
    const asked: string[] = [];
    const subject = harness({
      config: enabled(),
      state: { investigations: records() },
      cost: async id => {
        asked.push(id);
        return 0.25;
      },
    });

    // Act
    await subject.service.run({ force: false });
    await subject.service.run({ force: false });

    // Assert
    const priced = (subject.state().investigations ?? []).filter(record => record.costUsd === 0.25);
    should(priced).have.length(COUNT);
    should(asked).have.length(COUNT);
    should(subject.state().costAverage).deepEqual({ count: COUNT, totalUsd: COUNT * 0.25, maxUsd: 0.25 });
  });

  it('should ask again next sweep for an investigation that is not priced yet', async () => {
    // Arrange
    const asked: string[] = [];
    const subject = harness({
      config: enabled(),
      state: { investigations: records() },
      cost: async id => {
        asked.push(id);
        return undefined;
      },
    });

    // Act
    await subject.service.run({ force: false });
    await subject.service.run({ force: false });

    // Assert
    should(asked).have.length(COUNT * 2);
    should((subject.state().investigations ?? []).some(record => record.costUsd !== undefined)).be.false();
  });

  describe('a price taken too early is final: it is taken from ten minutes after the look ended', () => {
    const ended = (): WardenInvestigationRecord => ({
      id: 'long',
      scope: 'fleet',
      origin: 'sweep',
      startedAt: at(-120),
      reportPath: '/long.md',
    });
    const MIN = 60_000;

    it('should not take the price seen at the end, and take the higher one ten minutes later', async () => {
      // Arrange: Usage first holds a row from a pass made while the look ran (half its price), later the whole one
      let nowMs = NOW;
      let price = 0.2;
      const asked: number[] = [];
      const subject = harness({
        config: enabled(),
        now: () => nowMs,
        state: { investigations: [ended()] },
        cost: async () => {
          asked.push(nowMs);
          return price;
        },
      });

      // Act
      await subject.service.run({ force: false });
      nowMs += 9 * MIN + 59_000;
      await subject.service.run({ force: false });
      const early = subject.state().investigations?.[0];
      price = 0.6;
      nowMs += 1_000;
      await subject.service.run({ force: false });

      // Assert: nothing asked or taken before the ten minutes; then the whole price, which replaces the estimate
      should(asked).have.length(1);
      should(early).not.have.property('costUsd');
      should(subject.state().investigations?.[0]).match({ costUsd: 0.6 });
      should(subject.state().costAverage).deepEqual({ count: 1, totalUsd: 0.6, maxUsd: 0.6 });
    });

    it('should hold the same after a daemon restart in between: the end of the look is kept in the stored state', async () => {
      // Arrange
      let nowMs = NOW;
      const first = harness({
        config: enabled(),
        now: () => nowMs,
        state: { investigations: [ended()] },
        cost: async () => 0.2,
      });
      await first.service.run({ force: false });
      const stored = JSON.parse(JSON.stringify(first.state()));
      nowMs += 5 * MIN;
      const asked: number[] = [];
      let price = 0.2;
      const second = harness({
        config: enabled(),
        now: () => nowMs,
        state: stored,
        cost: async () => {
          asked.push(nowMs);
          return price;
        },
      });

      // Act
      await second.service.run({ force: false });
      const early = second.state().investigations?.[0];
      price = 0.6;
      nowMs += 5 * MIN;
      await second.service.run({ force: false });

      // Assert
      should(asked).deepEqual([nowMs]);
      should(early).not.have.property('costUsd');
      should(second.state().investigations?.[0]).match({ costUsd: 0.6 });
    });
  });
});
