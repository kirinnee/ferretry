import { describe, expect, test } from 'bun:test';
import { InstalledProgramSchema } from '../../../daemon/adapters/tunnel/ferretry-cloudflared.ts';
import { HoldingSchema } from '../../../daemon/adapters/tunnel/file-tunnel-holding.ts';

describe('the tunnel holding document (tunnel.json)', () => {
  test('an empty origin and a key it does not know are refused', () => {
    expect(HoldingSchema.safeParse({ origin: '', tunnelUrl: 'https://a.example' }).success).toBe(false);
    expect(HoldingSchema.safeParse({ origin: 'o', tunnelUrl: 'https://a.example', extra: 1 }).success).toBe(false);
  });
});

describe('the installed program document (tunnel-program.json)', () => {
  test('a version that could name another folder, no size, and a key it does not know are refused', () => {
    const document = { version: '2026.12.2', programBytes: 40 };
    expect(InstalledProgramSchema.safeParse(document).success).toBe(true);
    for (const wrong of [
      { ...document, version: '../elsewhere' },
      { ...document, programBytes: 0 },
      { ...document, extra: 1 },
    ])
      expect(InstalledProgramSchema.safeParse(wrong).success).toBe(false);
  });
});
