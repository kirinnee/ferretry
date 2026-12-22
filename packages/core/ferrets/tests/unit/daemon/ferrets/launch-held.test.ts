import { PERSON_ORIGIN } from '../../../../contract/index.ts';
import { describe, expect, test } from 'bun:test';

import { FerretsService } from '../../../../daemon/lib/ferrets/service.ts';
import { KeyedSerialExecutor } from '../../../../daemon/adapters/storage/keyed-serial-executor.ts';
import { additivesFixture } from './additives-fixture.ts';

/** Runtime control stops on the same per-ferret queue it already holds. */
function holding() {
  const shared = new KeyedSerialExecutor();
  const base = additivesFixture();
  const service = new FerretsService(base.registry, base.tokens, {
    ...base.ports,
    serial: shared,
  });
  return { ...base, service, shared };
}

describe('stopHeld', () => {
  test('should stop a running ferret while the caller holds its key, instead of waiting for the key', async () => {
    // Arrange
    const f = holding();
    await f.service.resume(f.id, undefined, { origin: PERSON_ORIGIN });
    const handle = f.registry.get(f.id)?.handle;

    // Act
    await f.shared.run(f.id, async () => await f.service.stopHeld(f.id, 'now', 'for a test', { kind: 'stopped' }));

    // Assert
    expect(f.registry.get(f.id)?.state).toBe('stopped');
    expect(await f.runner.alive(handle as never)).toBe(false);
  });
});
