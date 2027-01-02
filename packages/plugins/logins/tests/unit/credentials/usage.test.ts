import { describe, it } from 'bun:test';
import should from 'should';
import {
  askedTooOften,
  claudeStatuslineCommand,
  clampUsagePercent,
  growingPassiveUsage,
  rebasedPassiveUsage,
  isAtLimit,
  normalizeResetAt,
  PassiveUsageRecordSchema,
  ProviderResponseFingerprintSchema,
} from '../../../daemon/lib/credentials/usage.ts';

describe('fleet usage normalization', () => {
  it('clamps percentages into the public range', () => {
    // Arrange
    const over = 180;

    // Act
    const clamped = clampUsagePercent(over);

    // Assert
    should(clamped).equal(100);
    should(clampUsagePercent(-5)).equal(0);
    should(clampUsagePercent(Number.NaN)).equal(undefined);
  });

  it('normalizes ISO values and epoch seconds into milliseconds', () => {
    // Arrange
    const iso = '2024-01-01T00:00:00.000Z';

    // Act
    const fromIso = normalizeResetAt(iso);
    const fromSeconds = normalizeResetAt(1_704_067_200);

    // Assert
    should(fromIso).equal(1_704_067_200_000);
    should(fromSeconds).equal(1_704_067_200_000);
    should(normalizeResetAt('not a date')).equal(undefined);
  });

  it('exhausts on either known window reaching the threshold', () => {
    // Arrange
    const exhausted = { usedPercent: 100, resetAt: 1_700_000_000_000 };
    const spare = { usedPercent: 20, resetAt: 1_700_100_000_000 };

    // Act / Assert
    should(isAtLimit(exhausted, spare)).equal(true);
    should(isAtLimit(spare, exhausted)).equal(true);
    should(isAtLimit(spare, spare)).equal(false);
    should(isAtLimit(undefined, undefined)).equal(false);
    should(isAtLimit(spare, undefined, 20)).equal(true);
  });

  it('keeps provider-controlled response text outside the public fingerprint schema', () => {
    // Arrange — persistence validates this schema, so accepting one arbitrary value here would give
    // an edge response a durable free-text channel despite the producer's own categorization.
    const fingerprint = {
      status: 401,
      contentType: 'application/json',
      headerNames: ['content-type'],
      bodyLength: 2,
      bodySha256: 'a'.repeat(64),
      json: { type: 'object', fields: [{ path: 'error.type', type: 'string' }] },
    };
    const parse =
      (patch: Record<string, unknown>): (() => unknown) =>
      () =>
        ProviderResponseFingerprintSchema.parse({ ...fingerprint, ...patch });

    // Act / Assert
    should(parse({ contentType: 'application/opaque-secret' })).throw();
    should(parse({ headerNames: ['x-opaque-secret'] })).throw();
    should(parse({ headers: { server: 'opaque-secret' } })).throw();
    should(parse({ json: { type: 'object', fields: [{ path: 'opaque-secret', type: 'string' }] } })).throw();
    should(parse({ json: { type: 'object', fields: [], errorCode: 'opaque-secret' } })).throw();
  });
});

describe('claudeStatuslineCommand', () => {
  it('should spell the plain command from the derived binary name', () => {
    should(claudeStatuslineCommand('fy')).equal("'fy' statusline");
    should(claudeStatuslineCommand('fy', '   ')).equal("'fy' statusline");
  });

  it("should chain the person's own command as one inert word, never replace it", () => {
    should(claudeStatuslineCommand('fy', " echo 'hi' $(whoami) ")).equal(
      "'fy' statusline --then 'echo '\\''hi'\\'' $(whoami)'",
    );
  });
});

describe('PassiveUsageRecordSchema', () => {
  it('should accept a reading with unknown windows and refuse an unknown version or source', () => {
    should(PassiveUsageRecordSchema.parse({ version: 1, source: 'codex-rollout', at: 5 })).deepEqual({
      version: 1,
      source: 'codex-rollout',
      at: 5,
    });
    should(PassiveUsageRecordSchema.safeParse({ version: 2, source: 'codex-rollout', at: 5 }).success).be.false();
    should(PassiveUsageRecordSchema.safeParse({ version: 1, source: 'guess', at: 5 }).success).be.false();
  });
});

describe('growingPassiveUsage (inside one window usage only grows)', () => {
  const MIN = 60_000;
  const HOUR = 60 * MIN;
  const reading = (
    at: number,
    five?: { usedPercent: number; resetAt: number },
    week?: { usedPercent: number; resetAt: number },
  ) => ({
    version: 1 as const,
    source: 'claude-statusline' as const,
    at,
    ...(five === undefined ? {} : { fiveHour: five }),
    ...(week === undefined ? {} : { weekly: week }),
  });

  it('keeps the stored window for the same reset and a lower percent, so an idle ferret cannot make an old number fresh', () => {
    const kept = reading(1_000, { usedPercent: 96, resetAt: 5 * HOUR });

    should(growingPassiveUsage(kept, reading(2_000, { usedPercent: 40, resetAt: 5 * HOUR + 20_000 }))).equal(undefined);
  });

  it('takes a later reset (the new window) and a higher percent of the same window', () => {
    const kept = reading(1_000, { usedPercent: 96, resetAt: 5 * HOUR });

    should(growingPassiveUsage(kept, reading(2_000, { usedPercent: 3, resetAt: 10 * HOUR }))?.fiveHour).eql({
      usedPercent: 3,
      resetAt: 10 * HOUR,
    });
    should(
      growingPassiveUsage(kept, reading(2_000, { usedPercent: 97, resetAt: 5 * HOUR }))?.fiveHour?.usedPercent,
    ).equal(97);
  });

  it('drops a window with an earlier reset than the stored one', () => {
    const kept = reading(1_000, { usedPercent: 96, resetAt: 5 * HOUR });

    should(growingPassiveUsage(kept, reading(2_000, { usedPercent: 40, resetAt: 5 * HOUR - 2 * MIN }))).equal(
      undefined,
    );
  });

  it('decides each window on its own and renews the time only when something was taken', () => {
    const kept = reading(1_000, { usedPercent: 96, resetAt: 5 * HOUR }, { usedPercent: 10, resetAt: 100 * HOUR });

    const merged = growingPassiveUsage(
      kept,
      reading(2_000, { usedPercent: 40, resetAt: 5 * HOUR }, { usedPercent: 12, resetAt: 100 * HOUR }),
    );

    should(merged?.at).equal(2_000);
    should(merged?.fiveHour).eql({ usedPercent: 96, resetAt: 5 * HOUR });
    should(merged?.weekly).eql({ usedPercent: 12, resetAt: 100 * HOUR });
  });

  it('takes a reading as it comes when nothing is stored, and leaves a stored one that is not older', () => {
    const next = reading(2_000, { usedPercent: 40, resetAt: 5 * HOUR });

    should(growingPassiveUsage(undefined, next)).equal(next);
    should(growingPassiveUsage(reading(2_000, { usedPercent: 1, resetAt: HOUR }), next)).equal(undefined);
  });

  describe('rebasedPassiveUsage (a real read beats the stored passive number, also a lower one)', () => {
    const MIN = 60_000;
    const HOUR = 60 * MIN;
    const stored = {
      version: 1 as const,
      source: 'claude-statusline' as const,
      at: 1_000,
      fiveHour: { usedPercent: 96, resetAt: 5 * HOUR },
      weekly: { usedPercent: 10, resetAt: 100 * HOUR },
    };

    it('replaces the window the real read found LOWER with the same reset, and takes the other window the real read carries as read', () => {
      const rebased = rebasedPassiveUsage(stored, {
        at: 2_000,
        fiveHour: { usedPercent: 3, resetAt: 5 * HOUR + 20_000 },
        weekly: { usedPercent: 12, resetAt: 100 * HOUR },
      });

      should(rebased?.at).equal(2_000);
      should(rebased?.fiveHour).eql({ usedPercent: 3, resetAt: 5 * HOUR + 20_000 });
      should(rebased?.weekly).eql({ usedPercent: 12, resetAt: 100 * HOUR });
    });

    it('shows 40 where 40 is true: one window lowered, the other HIGHER in the real read (stored 5h 96 / week 20, real 5h 3 / week 40)', () => {
      const old = { ...stored, weekly: { usedPercent: 20, resetAt: 100 * HOUR } };

      const rebased = rebasedPassiveUsage(old, {
        at: 2_000,
        fiveHour: { usedPercent: 3, resetAt: 5 * HOUR },
        weekly: { usedPercent: 40, resetAt: 100 * HOUR },
      });

      should(rebased?.fiveHour?.usedPercent).equal(3);
      should(rebased?.weekly?.usedPercent).equal(40);
    });

    it('keeps the stored window only where the real read carries none', () => {
      const rebased = rebasedPassiveUsage(stored, { at: 2_000, fiveHour: { usedPercent: 3, resetAt: 5 * HOUR } });

      should(rebased?.fiveHour?.usedPercent).equal(3);
      should(rebased?.weekly).eql({ usedPercent: 10, resetAt: 100 * HOUR });
    });

    it('does nothing when the real read is higher or equal, has another reset, or is older than the stored one', () => {
      should(rebasedPassiveUsage(stored, { at: 2_000, fiveHour: { usedPercent: 97, resetAt: 5 * HOUR } })).equal(
        undefined,
      );
      should(rebasedPassiveUsage(stored, { at: 2_000, fiveHour: { usedPercent: 3, resetAt: 10 * HOUR } })).equal(
        undefined,
      );
      should(rebasedPassiveUsage(stored, { at: 500, fiveHour: { usedPercent: 3, resetAt: 5 * HOUR } })).equal(
        undefined,
      );
      should(rebasedPassiveUsage(undefined, { at: 2_000, fiveHour: { usedPercent: 3, resetAt: 5 * HOUR } })).equal(
        undefined,
      );
    });

    it('lets the next status-line number count again after the rebase', () => {
      const rebased = rebasedPassiveUsage(stored, { at: 2_000, fiveHour: { usedPercent: 3, resetAt: 5 * HOUR } });

      const next = growingPassiveUsage(rebased, {
        version: 1,
        source: 'claude-statusline',
        at: 3_000,
        fiveHour: { usedPercent: 4, resetAt: 5 * HOUR },
      });

      should(next?.fiveHour?.usedPercent).equal(4);
      should(
        growingPassiveUsage(stored, {
          version: 1,
          source: 'claude-statusline',
          at: 3_000,
          fiveHour: { usedPercent: 4, resetAt: 5 * HOUR },
        }),
      ).equal(undefined);
    });
  });
});

describe('askedTooOften', () => {
  it('should hear a 429 alone, with the wait it names in whole seconds and no other kind of wait', () => {
    // Act
    const actual = [
      askedTooOften(429, '120'),
      askedTooOften(429, ' 9 '),
      askedTooOften(429, 'Wed, 21 Oct 2026 07:28:00 GMT'),
      askedTooOften(429, null),
      askedTooOften(429, undefined),
      askedTooOften(200, '120'),
      askedTooOften(503, '120'),
    ];

    // Assert
    should(actual).deepEqual([
      { limited: { retryAfterMs: 120_000 } },
      { limited: { retryAfterMs: 9_000 } },
      { limited: {} },
      { limited: {} },
      { limited: {} },
      {},
      {},
    ]);
  });
});
