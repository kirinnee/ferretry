import { describe, it } from 'bun:test';
import { callProblems, describeCalls, P99_CALLS, timeCallsSync } from '@ferretry/std/testing/gaps';
import should from 'should';
import { LoginFileSchema } from '../../../contract/index.ts';

// R6: a login file is judged in linear time, however long a value is. That a value over 4096 characters is refused is
// tests/unit/contract/login-env.test.ts; this file holds only the time. Each value is judged 101 times, the calls
// taking the names in turn, and the p99 of those calls is held to the bound.

const BOUND_MS = 100;

describe('R6: a login file is judged in linear time', () => {
  const file = (env: Record<string, string>) => ({ harness: 'claude-code', store: 'environment', env });

  /** Judges `value` under each name in turn, 101 calls, and holds the p99 of them to the bound. */
  const judgedUnderEvery = (value: string, names: readonly string[]): void => {
    const files = names.map(name => file({ [name]: value }));
    const { durations } = timeCallsSync(index => LoginFileSchema.safeParse(files[index % files.length]), P99_CALLS);
    console.info(describeCalls(durations, BOUND_MS));
    should(callProblems(durations, BOUND_MS)).deepEqual([]);
  };

  for (const character of [':', '@', '=', '%', ' ', ',', '\n', '?', '#', '/', '&', ';', '-', 'e']) {
    it(`should judge a 256 KiB value of ${JSON.stringify(character)} in well under 100 ms, under every kind of name`, () => {
      judgedUnderEvery(character.repeat(256 * 1024), [
        'GATEWAY_TOKEN',
        'GATEWAY_NOTE',
        'ANTHROPIC_CUSTOM_HEADERS',
        'GATEWAY_URL',
      ]);
    });
  }

  it('should judge 256 KiB of repeated token and address openings in well under 100 ms', () => {
    for (const piece of ['eyJ', 'sk-', 'a://', 'a:b@', '${secret:K}', 'x?k=', 'Bearer ']) {
      judgedUnderEvery(piece.repeat(Math.ceil((256 * 1024) / piece.length)), [
        'GATEWAY_TOKEN',
        'GATEWAY_NOTE',
        'OTEL_EXPORTER_OTLP_HEADERS',
      ]);
    }
  });
});
