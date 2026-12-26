import { describe, expect, test } from 'bun:test';
import { HoldingSchema } from '../../../daemon/adapters/tunnel/file-tunnel-holding.ts';

describe('the tunnel holding document (tunnel.json)', () => {
  test('an empty origin and a key it does not know are refused', () => {
    expect(HoldingSchema.safeParse({ origin: '', tunnelUrl: 'https://a.example' }).success).toBe(false);
    expect(HoldingSchema.safeParse({ origin: 'o', tunnelUrl: 'https://a.example', extra: 1 }).success).toBe(false);
  });
});
