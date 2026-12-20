import { describe, expect, test } from 'bun:test';
import type { HolderId, ModeProof } from '@ferretry/kernel/contract';
import { linkMode } from '../../../../daemon/lib/hosts/link-mode.ts';
import { fakeWatch, keyN, world } from './support.ts';

const proof = (body: unknown): ModeProof => ({ mode: 'link', body });

describe('the link session mode', () => {
  test('answers the id and public key of a paired host, for the host its credential names', async () => {
    // Arrange
    const subject = world();
    await subject.registry.enroll({ name: 'box', key: keyN(1) });
    const mode = linkMode(subject.registry);

    // Act
    const actual = await mode.holder?.(proof({ linkId: 'host-1', appSession: 'x' }));

    // Assert
    expect(mode.principalKind).toBe('link');
    expect(actual).toEqual({ holder: 'host-1' as HolderId, key: keyN(1) });
  });

  test.each([
    ['an unknown host', { linkId: 'host-9' }],
    ['a body that names no host', { appSession: 'x' }],
    ['an id that cannot be an id', { linkId: '../etc' }],
    ['no body at all', undefined],
  ])('answers nothing for %s: one refusal', async (_label, body) => {
    // Arrange
    const subject = world();
    await subject.registry.enroll({ name: 'box', key: keyN(1) });
    const mode = linkMode(subject.registry);

    // Act
    const actual = await mode.holder?.(proof(body));

    // Assert
    expect(actual).toBeUndefined();
  });

  test('a revoked host answers nothing, and its open session is ended', async () => {
    // Arrange
    const subject = world();
    await subject.registry.enroll({ name: 'box', key: keyN(1) });
    const mode = linkMode(subject.registry);
    const watch = fakeWatch('s1');
    const release = mode.watch?.('host-1' as HolderId, watch);

    // Act
    await subject.registry.revoke('host-1', { kind: 'host' });

    // Assert
    expect(release).toBeDefined();
    expect(watch.calls).toEqual(['revoked']);
    expect(await mode.holder?.(proof({ linkId: 'host-1' }))).toBeUndefined();
    expect(mode.watch?.('host-1' as HolderId, fakeWatch('s2'))).toBeUndefined();
  });

  test('says revoked only of an id it remembers revoking, also after a restart', async () => {
    const subject = world();
    await subject.registry.enroll({ name: 'box', key: keyN(1) });
    const mode = linkMode(subject.registry);
    expect(await mode.wasRevoked?.(proof({ linkId: 'host-1' }))).toBe(false);
    expect(await mode.wasRevoked?.(proof({ appSession: 'x' }))).toBe(false);
    expect(await mode.wasRevoked?.(proof({ linkId: 'host-9' }))).toBe(false);
    await subject.registry.revoke('host-1', { kind: 'host' });
    expect(await mode.wasRevoked?.(proof({ linkId: 'host-1' }))).toBe(true);
    expect(await linkMode(subject.restarted()).wasRevoked?.(proof({ linkId: 'host-1' }))).toBe(true);
  });

  test('a list that was lost, then saved with another host, revokes nobody', async () => {
    const subject = world();
    await subject.registry.enroll({ name: 'this one', key: keyN(1) });
    expect(await linkMode(subject.registry).wasRevoked?.(proof({ linkId: 'host-of-before' }))).toBe(false);
  });

  test('keeps the newest 256 revoked ids; an older one is only unknown', async () => {
    const subject = world();
    for (let at = 1; at <= 257; at += 1) {
      await subject.registry.enroll({ name: 'box', key: keyN(at) });
      await subject.registry.revoke(`host-${String(at)}`, { kind: 'host' });
    }
    expect(await linkMode(subject.registry).wasRevoked?.(proof({ linkId: 'host-1' }))).toBe(false);
    expect(await linkMode(subject.registry).wasRevoked?.(proof({ linkId: 'host-2' }))).toBe(true);
  });

  test('says nothing was revoked while the records cannot be read', async () => {
    const subject = world();
    subject.failReads = true;
    expect(await linkMode(subject.registry).wasRevoked?.(proof({ linkId: 'host-9' }))).toBe(false);
  });
});
