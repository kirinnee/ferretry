import { describe, expect, test } from 'bun:test';
import manifest from '../../manifest.ts';

/**
 * DDD IS ON FOR EVERYBODY WHO NEVER TOUCHED ITS SWITCH (docs/ddd.md): its manifest does not say that it starts off. What the host makes of that
 * is proved where the host is: the switch's own rows in the kernel's `boot.test.ts`, and a real daemon whose file never names ddd
 * (`ddd-no-file-real-daemon.test.ts`) or says `off` (`ddd-off-real-daemon.test.ts`).
 */
describe('the switch of ddd', () => {
  test('its manifest does not say that it starts off', () => {
    expect(Object.keys(manifest)).not.toContain('startsOff');
  });
});
