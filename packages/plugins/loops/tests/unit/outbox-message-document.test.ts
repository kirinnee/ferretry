import { describe, expect, test } from 'bun:test';
import { OutboxMessageSchema } from '../../daemon/lib/rounds/ledger.ts';

describe('the round outbox message document (round_outbox.message)', () => {
  test('a text message is a document; a key it does not know and an unknown type are refused', () => {
    const text = { type: 'text', text: 'hello', note: true, wake: false };
    expect(OutboxMessageSchema.safeParse(text).success).toBe(true);
    expect(OutboxMessageSchema.safeParse({ ...text, extra: 1 }).success).toBe(false);
    expect(OutboxMessageSchema.safeParse({ type: 'other' }).success).toBe(false);
  });
});
