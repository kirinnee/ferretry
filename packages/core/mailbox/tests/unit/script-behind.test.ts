import { describe, expect, test } from 'bun:test';
import { ownerStanding, wardenStanding } from '@ferretry/core-gate/contract/testing';
import { scriptBehind } from '../../daemon/lib/script-behind.ts';
import { callOf } from '../support/mount-call.ts';

/** A send of this computer's own token, as `fy` makes it. */
const call = (query: Record<string, string> = {}, standing = ownerStanding()) => callOf({ query, standing });
const of = (typedIn: () => Promise<string | undefined>, name: string | undefined = 'nova') =>
  scriptBehind({ typedIn, nameOf: async () => name });
const person = async () => undefined;

describe('whose script sent a message', () => {
  test('what runs in a ferret’s terminal is that ferret’s, whether somebody is at it or not', async () => {
    const its = of(async () => 'nova-1');
    expect(await its(call())).toEqual({ name: 'nova' });
    expect(await its(call({ unattended: '1' }))).toEqual({ name: 'nova' });
    // One the records do not hold any more keeps the only name there is.
    expect(await scriptBehind({ typedIn: async () => 'nova-1', nameOf: async () => undefined })(call())).toEqual({
      name: 'nova-1',
    });
  });

  test('with no ferret behind it, only a program with no terminal at all is a script', async () => {
    expect(await of(person)(call())).toBeUndefined();
    expect(await of(person)(call({ unattended: '1' }))).toEqual({});
    expect(await of(person)(call({ unattended: 'yes' }))).toBeUndefined();
  });

  test('where nobody can say whose terminal it is, nothing is refused: what fy says of itself counts', async () => {
    const unread = of(async () => await Promise.reject(new Error('the terminal is not known')));
    expect(await unread(call())).toBeUndefined();
    expect(await unread(call({ unattended: '1' }))).toEqual({});
  });

  test('a word of anybody but this computer’s own token is not read', async () => {
    expect(await of(async () => 'nova-1')(call({ unattended: '1' }, wardenStanding()))).toBeUndefined();
  });
});
