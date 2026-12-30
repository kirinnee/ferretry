import { describe, expect, test } from 'bun:test';
import {
  WARDEN_SETUP_ANSWER,
  WardenSetupAnswerBodySchema,
  WardenSetupAnswerFileSchema,
  WardenSetupAnswerSchema,
  WardenSetupAnswerViewSchema,
} from '../../contract/index.ts';

describe('the Warden setup answer contract', () => {
  test('an answer is saved, skipped or declined, and nothing else', () => {
    for (const answer of ['saved', 'skipped', 'declined'] as const)
      expect(WardenSetupAnswerSchema.parse(answer)).toBe(answer);
    for (const answer of ['none', 'yes', '', 'Saved', 1])
      expect(WardenSetupAnswerSchema.safeParse(answer).success).toBe(false);
  });

  test('the view may say none, with no instant, and an answer carries its instant (canonical UTC)', () => {
    expect(WardenSetupAnswerViewSchema.parse({ answer: 'none' })).toEqual({ answer: 'none' });
    expect(WardenSetupAnswerViewSchema.parse({ answer: 'saved', at: '2026-12-29T10:00:00+00:00' })).toEqual({
      answer: 'saved',
      at: '2026-12-29T10:00:00.000Z' as never,
    });
    expect(WardenSetupAnswerViewSchema.safeParse({ answer: 'maybe' }).success).toBe(false);
    expect(WardenSetupAnswerViewSchema.safeParse({ answer: 'none', at: 'yesterday' }).success).toBe(false);
    expect(WardenSetupAnswerViewSchema.safeParse({ answer: 'none', extra: 1 }).success).toBe(false);
  });

  test('the body is exactly one answer: none is not an answer, and no other field is taken', () => {
    expect(WardenSetupAnswerBodySchema.parse({ answer: 'declined' })).toEqual({ answer: 'declined' });
    expect(WardenSetupAnswerBodySchema.safeParse({ answer: 'none' }).success).toBe(false);
    expect(WardenSetupAnswerBodySchema.safeParse({ answer: 'saved', key: 'x' }).success).toBe(false);
    expect(WardenSetupAnswerBodySchema.safeParse({}).success).toBe(false);
  });

  test('the file holds the format, the answer and the instant, and is declared small with a narrower damage reading', () => {
    expect(
      WardenSetupAnswerFileSchema.safeParse({ format: 1, answer: 'skipped', at: '2026-12-29T10:00:00.000Z' }).success,
    ).toBe(true);
    expect(WardenSetupAnswerFileSchema.safeParse({ format: 1, answer: 'skipped' }).success).toBe(false);
    expect(WARDEN_SETUP_ANSWER).toMatchObject({ path: 'setup-answer.json', format: 1, maxBytes: 512 });
    expect(WARDEN_SETUP_ANSWER.onDamaged).toEqual({ narrower: expect.stringContaining('no answer') });
  });
});
