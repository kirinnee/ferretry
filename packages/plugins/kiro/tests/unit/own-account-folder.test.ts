/** What of an own account stands in a ferret's folder, and until when. The links on a real disk: `tests/integration/own-account.test.ts`. */
import { afterEach, expect, test } from 'bun:test';
import type { RootsPort } from '@ferretry/kernel/contract';
import { fixture, launched } from '../support/harness-world.ts';

const open: { stop(): Promise<void> }[] = [];
afterEach(async () => {
  for (const host of open.splice(0)) await host.stop();
});

const LINKS = 'f1/xdg-account/kiro-cli';

/** The flat world, where a loan is a planted link: whom the kernel lends to is its own to say. */
async function world(options: Parameters<typeof fixture>[0] = {}, looks: (at: string) => void = () => undefined) {
  const linked: string[] = [];
  let flat: RootsPort | undefined;
  const f = await fixture({
    ...options,
    roots: roots => {
      flat = roots;
      return {
        ...roots,
        root: (name, scope) => ({
          ...roots.root(name, scope),
          lstat: async at => {
            looks(at);
            return await roots.root(name, scope).lstat(at);
          },
          linkCredential: async (_credential, to) => {
            const at = to.slice('/agent-homes/'.length);
            linked.push(at);
            f.host.putRootLink('agent-homes', at);
          },
        }),
      };
    },
  });
  open.push(f.host);
  const there = async (relative: string) => {
    const all = flat?.root('agent-homes');
    const at = all?.resolve(relative);
    return at?.ok === true ? (await all?.lstat(at.value))?.kind : undefined;
  };
  const spec = { ...f.spec, login: 'work', credential: {} as never, credentialFiles: { '.refresh.lock': {} as never } };
  const ended = async (state: string) =>
    await f.half()?.subscribers?.['ferrets.changed']?.({ ferret: 'f1', generation: 1, state });
  return { ...f, spec, linked, there, ended };
}

test('the lock and the sign-in are linked once, though a launch writes the folder twice', async () => {
  const f = await world();
  await f.harness.prepareHome(f.spec);
  await f.harness.prepareHome(f.spec);
  expect(f.linked).toEqual([`${LINKS}/.refresh.lock`, `${LINKS}/data.sqlite3`]);
});

test('an end takes away what leads to the account, a file in a link’s place too, and nothing else; not while the ferret runs', async () => {
  let now = 'working';
  const f = await world({ stateOf: () => now });
  await f.harness.prepareHome(f.spec);
  f.host.putRoot('agent-homes', `${LINKS}/data.sqlite3-wal`, 'made by Kiro');
  f.host.putRoot('agent-homes', `${LINKS}/history`, 'its own');
  await f.ended('stopped');
  expect(await f.there(`${LINKS}/data.sqlite3`)).toBe('symlink');
  now = 'stopped';
  await f.ended('stopped');
  for (const name of ['data.sqlite3', '.refresh.lock', 'data.sqlite3-wal'])
    expect(await f.there(`${LINKS}/${name}`)).toBeUndefined();
  expect(await f.there(`${LINKS}/history`)).toBe('file');
});

test('a ferret on a key: a browser sign-in in its own folder is taken out before Kiro runs', async () => {
  const f = await world();
  f.host.putRoot('agent-homes', 'f1/xdg-data/kiro-cli/data.sqlite3', 'made by hand');
  f.host.putRoot('agent-homes', 'f1/xdg-data/kiro-cli/data.sqlite3-wal', 'made by hand');
  const { credential: _none, credentialFiles: _nor, ...spec } = f.spec;
  await launched({ ...f, spec: { ...spec, login: 'key' as never } }, 'start');
  expect(await f.there('f1/xdg-data/kiro-cli/data.sqlite3')).toBeUndefined();
  expect(await f.there('f1/xdg-data/kiro-cli/data.sqlite3-wal')).toBeUndefined();
  expect(f.linked).toEqual([]);
});

/** On a key, with no account lent. */
const onKey = (f: Awaited<ReturnType<typeof world>>) => {
  const { credential: _none, credentialFiles: _nor, ...spec } = f.spec;
  return { ...f, spec: { ...spec, login: 'key' as never } };
};

for (const at of ['f1/xdg-data', 'f1/xdg-data/kiro-cli'])
  test(`a ferret on a key: ${at} is a link to somebody else’s, so the link goes before Kiro runs`, async () => {
    const f = await world();
    f.host.putRootLink('agent-homes', at);
    await launched(onKey(f), 'start');
    expect(await f.there(at)).not.toBe('symlink');
  });

test('a ferret on a key whose folder cannot be looked at is refused in words: not known is not no', async () => {
  const f = await world({}, at => {
    if (at.endsWith('/xdg-data')) throw new Error('link_escape');
  });
  await expect(launched(onKey(f), 'start')).rejects.toThrow('could not be checked for a browser sign-in');
});
