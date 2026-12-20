import { describe, expect, test } from 'bun:test';
import type { FerretCausesRead } from '../../contract/causes.ts';
import { FakeFerrets, ferretId, T0 } from '../../contract/testing/index.ts';

describe('the Ferrets fake’s cause reads', () => {
  const fern = ferretId('fern');
  const fake = () => {
    const ferrets = new FakeFerrets();
    ferrets.add({ id: fern });
    return ferrets;
  };

  test('should read a known ferret as clean and empty until a test says otherwise, and an unknown one as absent', async () => {
    // Arrange
    const ferrets = fake();

    // Act / Assert
    expect(await ferrets.causes(fern)).toEqual({ kind: 'read', causes: [] });
    expect(await ferrets.causes(ferretId('nobody'))).toEqual({ kind: 'absent' });
  });

  test('should model every way a read can come out: read, damaged, absent and unavailable', async () => {
    // Arrange
    const ferrets = fake();
    const line = { at: T0, act: 'stop' as const, actor: { kind: 'owner' as const }, bootId: 'boot-1' };
    const cases: FerretCausesRead[] = [
      { kind: 'read', causes: [line] },
      { kind: 'damaged', causes: [line], unreadable: 2 },
      { kind: 'absent' },
      { kind: 'unavailable' },
    ];

    // Act / Assert
    for (const answer of cases) {
      ferrets.setCauses(fern, answer);
      expect(await ferrets.causes(fern)).toEqual(answer);
    }
  });

  test('should answer the boot id a test set, and none until then', async () => {
    // Arrange
    const ferrets = fake();
    expect(await ferrets.bootId()).toBeUndefined();

    // Act
    ferrets.setBootId('boot-3');

    // Assert
    expect(await ferrets.bootId()).toBe('boot-3');
  });
});
