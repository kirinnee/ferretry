import { describe, expect, test } from 'bun:test';
import type { CallContext } from '@ferretry/kernel/contract';
import { callerIsWarden, causeActorOf } from '../../../../daemon/features/caller.ts';
import { ferretId } from '../../../../contract/testing/index.ts';

/** A call as Gate stamped it: only the standing is read, never a request value. */
const call = (standing: { readonly credential?: unknown; readonly actor?: string }): CallContext =>
  standing as unknown as CallContext;

describe('who a stop on a call is by', () => {
  test('should be the Warden for the Warden token', () => {
    // Arrange / Act / Assert
    expect(
      causeActorOf(call({ credential: { kind: 'authenticated', tokenClass: 'warden' }, actor: 'warden' })),
    ).toEqual({ kind: 'warden' });
  });

  test('should be that ferret for a ferret token', () => {
    // Arrange
    const standing = {
      credential: { kind: 'authenticated', tokenClass: 'ferret', ferret: ferretId('lead') },
      actor: `ferret:${ferretId('lead')}`,
    };

    // Act / Assert
    expect(causeActorOf(call(standing))).toEqual({ kind: 'ferret', id: ferretId('lead') });
  });

  test('should be the daemon, never the owner, for an admin token acting as an agent with no ferret behind it', () => {
    // Arrange
    const standing = { credential: { kind: 'authenticated', tokenClass: 'admin' }, actor: 'agent' };

    // Act / Assert
    expect(causeActorOf(call(standing))).toEqual({ kind: 'daemon' });
  });

  test.each([
    ['a device', { credential: { kind: 'authenticated', tokenClass: 'device' }, actor: 'device:phone' }],
    ['the admin CLI', { actor: 'admin-cli' }],
    ['the admin UI', { actor: 'admin-ui' }],
  ])('should be the owner for %s', (_who, standing) => {
    // Arrange / Act / Assert
    expect(causeActorOf(call(standing))).toEqual({ kind: 'owner' });
  });
});

describe('whether the Warden made a call', () => {
  test('should be true for the Warden token only', () => {
    expect(callerIsWarden(call({ credential: { kind: 'authenticated', tokenClass: 'warden' } }))).toBe(true);
    expect(callerIsWarden(call({ credential: { kind: 'authenticated', tokenClass: 'admin' } }))).toBe(false);
    expect(callerIsWarden(call({ credential: { kind: 'authenticated', tokenClass: 'ferret' } }))).toBe(false);
    expect(callerIsWarden(call({ actor: 'admin-cli' }))).toBe(false);
  });
});
