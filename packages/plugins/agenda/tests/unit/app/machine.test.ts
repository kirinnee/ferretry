/** THE MACHINE AN AGENDA IS READ FROM: its identity, the ferret scope inside it, and the keys state is stored under. */
import { describe, expect as strictExpect, test } from 'bun:test';

/** The branded ids compare with plain strings here. */
const expect = (actual: unknown) => strictExpect(actual);
import {
  THIS_MACHINE,
  daemonConnection,
  daemonId,
  daemonSessionKey,
  daemonSessionScope,
  ferretScopeOf,
} from '../../../app/lib/machine.ts';

describe('a machine', () => {
  test('is named by a non-empty id, and a blank one is refused', () => {
    expect(daemonId('daemon-a')).toBe('daemon-a');
    expect(() => daemonId('  ')).toThrow('daemonId must not be empty');
    expect(() => daemonConnection({ daemonId: '' })).toThrow('daemonId must not be empty');
  });

  test('carries the name the reader knows it by, trimmed, only when there is one', () => {
    expect(daemonConnection({ daemonId: 'd', daemonName: '  Home box ' })).toEqual({
      daemonId: 'd',
      daemonName: 'Home box',
    });
    expect(daemonConnection({ daemonId: 'd', daemonName: '   ' })).toEqual({ daemonId: 'd' });
    expect(daemonConnection({ daemonId: 'd' })).toEqual({ daemonId: 'd' });
  });

  test('has a fixed identity for a client the shell did not make, which cannot be changed', () => {
    expect(THIS_MACHINE.daemonId).toBe('this');
    expect(Object.isFrozen(THIS_MACHINE)).toBe(true);
  });
});

describe('a ferret scope inside a machine', () => {
  const machine = daemonConnection({ daemonId: 'daemon-a' });

  test('names the ferret, and an ask’s own draft slot when there is one', () => {
    expect(daemonSessionScope(machine, 'f1')).toEqual({ daemonId: 'daemon-a', sessionId: 'f1' });
    expect(daemonSessionScope(machine, 'f1', 'A1')).toEqual({ daemonId: 'daemon-a', sessionId: 'f1', item: 'A1' });
    expect(() => daemonSessionScope(machine, ' ')).toThrow('sessionId must not be empty');
  });

  test('keys state so two scopes never collide', () => {
    expect(daemonSessionKey(daemonSessionScope(machine, 'f1'))).toBe('["daemon-a","f1"]');
    expect(daemonSessionKey(daemonSessionScope(machine, 'f1', 'A1'))).toBe('["daemon-a","f1","A1"]');
    expect(daemonSessionKey(daemonSessionScope(machine, 'a","b'))).not.toBe(
      daemonSessionKey(daemonSessionScope(machine, 'a', 'b')),
    );
  });

  test('is the app’s own scope: `sessionId` becomes `ferretId`', () => {
    expect(ferretScopeOf(daemonSessionScope(machine, 'f1'))).toEqual({ daemonId: 'daemon-a', ferretId: 'f1' });
    expect(ferretScopeOf(daemonSessionScope(machine, 'f1', 'A1'))).toEqual({
      daemonId: 'daemon-a',
      ferretId: 'f1',
      item: 'A1',
    });
  });
});
