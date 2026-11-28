import { expect, test } from 'bun:test';
import { VaultRedaction } from '../../../../daemon/lib/secrets/read-scope.ts';
import { EphemeralValues } from '../../../../daemon/lib/inputs/ephemeral-values.ts';

// Real Vault + typed-value composition, with a new scope for each first-file scan. No fake redactor.
for (const mib of [4, 8, 32]) {
  test(`V-B37 real first-file scan of ${mib} MiB stays below the synchronous stop budget`, async () => {
    const credential = 'synthetic-file-perf-credential-431432';
    const held = new EphemeralValues({ now: () => 1000 });
    held.hold('synthetic', 'y', 'short', 600);
    const redaction = new VaultRedaction({ values: async () => new Map([['FIXTURE', credential]]) }, scrub =>
      held.compose(scrub),
    );
    const bytes = Buffer.alloc(mib * 1024 * 1024, 0x79);
    const durations: number[] = [];
    for (const match of [false, true]) {
      if (match)
        Buffer.from(credential, 'utf16le')
          .swap16()
          .copy(bytes, bytes.length - 2 * credential.length - 1);
      const start = performance.now();
      const found = await redaction.read(scope => scope.holdsEncodedValue?.(bytes, 8));
      durations.push(performance.now() - start);
      expect(found).toBe(match);
    }
    // The regressed decoded-view path takes ~312/611/2691 ms. This leaves ample runner margin
    // while preventing that multi-second synchronous stall; it does not raise a test timeout.
    expect(Math.max(...durations)).toBeLessThan(50 + mib * 4);
  });
}

for (const [shape, value] of [
  ['leading LF', '\nsynthetic-file-perf-credential'],
  ['leading CRLF', '\r\nsynthetic-file-perf-credential'],
  ['trailing LF', 'synthetic-file-perf-credential\n'],
  ['trailing CRLF', 'synthetic-file-perf-credential\r\n'],
  ['LF only', '\n'.repeat(8)],
  ['CRLF only', '\r\n'.repeat(4)],
] as const) {
  test(`V-B37 real first-file scan with ${shape} skips absent line breaks`, async () => {
    const held = new EphemeralValues({ now: () => 1000 });
    held.hold('synthetic', value, 'newline-fixture', 600);
    const redaction = new VaultRedaction({ values: async () => new Map() }, scrub => held.compose(scrub));
    const bytes = Buffer.alloc(4 * 1024 * 1024, 0x79);
    const start = performance.now();
    expect(await redaction.read(scope => scope.holdsEncodedValue?.(bytes, 8))).toBe(false);
    // Empty needles previously visited every byte (~1.6 s per 4 MiB scan). Same budget as above.
    expect(performance.now() - start).toBeLessThan(66);
  });
}
