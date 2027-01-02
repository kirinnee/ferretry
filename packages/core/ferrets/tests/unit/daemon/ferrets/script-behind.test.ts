import { describe, expect, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { ownerStanding, wardenStanding } from '@ferretry/core-gate/contract/testing';
import { type FerretId, type FerretRecord, PERSON_ORIGIN } from '../../../../contract/index.ts';
import { scriptBehind } from '../../../../daemon/lib/ferrets/script-behind.ts';
import { IDS, turnFile, world } from '../../../support/daemon/deliver-turns-world.ts';

/** A send of this computer's own token, as `fy` makes it. */
const call = (query: Record<string, string> = {}, standing = ownerStanding()) =>
  ({
    request: { query: new Map(Object.entries(query).map(([name, value]) => [name, [value]])) },
    ...standing,
  }) as never;
const of = (typedIn: () => Promise<string | undefined>, name: string | undefined = 'nova') =>
  scriptBehind({ typedIn, nameOf: () => name });
const person = async () => undefined;

describe('whose script sent a message', () => {
  test('what runs in a ferret’s terminal is that ferret’s, whether somebody is at it or not', async () => {
    const its = of(async () => 'nova-1');
    expect(await its(call())).toEqual({ name: 'nova' });
    expect(await its(call({ unattended: '1' }))).toEqual({ name: 'nova' });
    // One the records do not hold any more keeps the only name there is.
    expect(await scriptBehind({ typedIn: async () => 'nova-1', nameOf: () => undefined })(call())).toEqual({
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
    expect(
      await of(async () => 'nova-1')(call({ unattended: '1' }, wardenStanding('warden-1' as FerretId))),
    ).toBeUndefined();
  });
});

test('words a script sends along with a resume open with the line that says so; a person’s do not', async () => {
  const id = IDS[0] as FerretId;
  const read = async (script?: { readonly name?: string }) => {
    const w = await world();
    await w.service.start({ folder: '/work', by: 'owner', prompt: 'Water the garden' }, PERSON_ORIGIN);
    w.registry.put({ ...(w.registry.get(id) as FerretRecord), state: 'idle' });
    await w.service.stop(id, 'now');
    const resumed = await w.service.resume(id, 'The gate is green', {
      origin: PERSON_ORIGIN,
      actor: 'admin-cli',
      ...(script === undefined ? {} : { script }),
    });
    expect(resumed.ok).toBe(true);
    const file = turnFile(w, id, 2);
    return [
      (await readFile(file, 'utf8')).split('\n')[0],
      JSON.parse(await readFile(file.replace(/\.md$/u, '.by.json'), 'utf8')),
    ];
  };
  expect(await read({ name: 'nova' })).toEqual([
    '[automatic message · from a script of nova · not typed by the owner] The gate is green',
    { kind: 'owner', feature: 'Script', name: 'nova' },
  ]);
  expect(await read()).toEqual(['The gate is green', { kind: 'owner' }]);
});
