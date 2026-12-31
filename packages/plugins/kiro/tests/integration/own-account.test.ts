/**
 * A ferret on an OWN ACCOUNT of Kiro, on a REAL disk: the kernel's real roots, a loan as Logins makes it and this plugin's real daemon half.
 * The stand-in for `kiro-cli whoami` opens the very file Kiro would (`<data folder>/kiro-cli/data.sqlite3`) and says "signed in" by its words,
 * so a row that names account A proves A's file was asked and no other. Every account is made up and nothing of Kiro runs.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, readlink, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ensureInternalRootBases, nodeFs, rootsPortFor } from '@ferretry/kernel/host';
import { emptyChildEnvironment, sampleLaunchSpec } from '@ferretry/core-ferrets/contract/testing';
import type { FerretId, LaunchSpec } from '@ferretry/core-ferrets/contract';
import { err, ok } from '@ferretry/std';
import { toolLoginFolderNotOwn, toolLoginMissing, toolLoginOff } from '@ferretry/plugin-logins/contract';
import { fixture, launched } from '../support/harness-world.ts';
import { lendAccount } from '../support/lent-accounts.ts';

const open: { stop(): Promise<void> }[] = [];
const made: string[] = [];
afterEach(async () => {
  for (const host of open.splice(0)) await host.stop();
  for (const folder of made.splice(0)) await rm(folder, { recursive: true, force: true });
});

const FILE = 'kiro-cli/data.sqlite3';
/** What Kiro would find at the data folder a process is given. */
const signIn = (data: string): string => {
  const at = join(data, FILE);
  return existsSync(at) ? readFileSync(at, 'utf8') : '';
};

async function world(options: Parameters<typeof fixture>[0] = {}) {
  const parent = await mkdtemp(join(tmpdir(), 'kiro-own-'));
  made.push(parent);
  const home = join(parent, 'home');
  await mkdir(home, { mode: 0o700 });
  const fs = nodeFs(() => crypto.randomUUID());
  const place = (plugin: string) => ({ home, plugin, worktrees: join(parent, 'worktrees') });
  await ensureInternalRootBases(fs, { home, plugin: 'logins' }, ['credentials']);
  await ensureInternalRootBases(fs, { home, plugin: 'kiro' }, ['agent-homes']);
  const logins = rootsPortFor(fs, place('logins'), ['credentials'], () => undefined, {
    shareCredentials: ['data.sqlite3', '.refresh.lock'],
  });
  const accounts = new Map<string, { off?: true }>([
    ['work', {}],
    ['home', {}],
  ]);
  const asked: string[] = [];
  const f = await fixture({
    whoami: data => {
      asked.push(signIn(data));
      return signIn(data) === '' ? 'signed-out' : 'signed-in';
    },
    roots: rootsPortFor(fs, place('kiro'), ['agent-homes', 'downloads'], () => undefined),
    logins: {
      toolLogin: id => (accounts.has(id) ? { id, harness: 'kiro' } : undefined),
      get: async id => (id === ('key' as never) ? ({ id } as never) : undefined),
      toolLoginRefusal: id =>
        !accounts.has(id)
          ? toolLoginMissing('Kiro', id)
          : accounts.get(id)?.off === true
            ? toolLoginOff('Kiro', id)
            : undefined,
      toolLoginCredential: async id => {
        const lent = await lendAccount(logins, id);
        return lent === undefined ? err(toolLoginFolderNotOwn('Kiro', id)) : ok(lent);
      },
    },
    ...options,
  });
  open.push(f.host);
  const accountAt = (id: string) => join(home, 'state', 'logins', 'credentials', `kiro.${id}`);
  /** Kiro's own sign-in to this account: it writes into the file that is there. */
  const signInTo = async (id: string, words: string) => {
    await lendAccount(logins, id);
    await writeFile(join(accountAt(id), 'data.sqlite3'), words);
  };
  /** One launch as Ferrets makes it: the sign-in is lent anew each time. */
  const specOn = async (id: string, ferret = f.spec.ferret): Promise<LaunchSpec> => {
    const lent = await lendAccount(logins, id);
    if (lent === undefined) throw new Error('not lent');
    return {
      ...f.spec,
      ferret,
      home: await f.harness.homeFor(ferret),
      login: id,
      credential: lent.credential,
      credentialFiles: lent.files,
    };
  };
  const ferretData = (ferret: string = f.spec.ferret) =>
    join(home, 'state', 'kiro', 'agent-homes', ferret, 'xdg-account');
  const ended = async (ferret: string, event: object = { state: 'stopped' }) =>
    await f.half()?.subscribers?.['ferrets.changed']?.({ ferret, generation: 1, ...event });
  return { ...f, accounts, asked, accountAt, signInTo, specOn, ferretData, ended };
}
type World = Awaited<ReturnType<typeof world>>;
const start = (f: World, spec: LaunchSpec) => f.harness.start(spec, f.runner, emptyChildEnvironment());
const decide = (f: World, login?: string, by: 'owner' | 'resume' = 'owner') =>
  f.probe.decide({
    ferret: sampleLaunchSpec().ferret,
    name: 'Fern',
    role: 'lead',
    harness: 'kiro',
    folder: '/work',
    by,
    ...(login === undefined ? {} : { login }),
  });

describe('a start on an own account', () => {
  test('asks Kiro about THAT account, and runs with a data folder of its own that leads to that account alone', async () => {
    const f = await world();
    await f.signInTo('work', 'work signed in');
    await f.signInTo('home', 'home signed in');
    expect(await decide(f, 'work')).toEqual({ allow: true });
    expect(f.asked).toEqual(['work signed in']);
    f.spec = await f.specOn('work');
    const { run } = await launched(f, 'start');
    expect(run.command).toContain(`XDG_DATA_HOME=${f.ferretData()}`);
    expect(run.command[run.command.indexOf('KIRO_API_KEY') - 1]).toBe('-u');
    expect(signIn(f.ferretData())).toBe('work signed in');
    expect(await readlink(join(f.ferretData(), FILE))).toBe(join(f.accountAt('work'), 'data.sqlite3'));
    expect(await readlink(join(f.ferretData(), 'kiro-cli/.refresh.lock'))).toBe(
      join(f.accountAt('work'), '.refresh.lock'),
    );
    // Nothing of the other account and nothing of this computer's own sign-in is named anywhere in the command.
    expect(run.command.join(' ')).not.toContain('kiro.home');
    expect(run.command.join(' ')).not.toContain('.local/share');
    expect(new Set(f.asked)).toEqual(new Set(['work signed in']));
  });

  test('a key a profile, a project or the Vault put in its environment is gone before Kiro runs: the account is what it spends', async () => {
    const f = await world();
    await f.signInTo('work', 'work signed in');
    f.spec = await f.specOn('work');
    const { run } = await launched(f, 'start');
    // The very command of the launch, with a program in Kiro's place that prints what it was given.
    const before = run.command.slice(0, run.command.indexOf(run.command.find(part => part.endsWith('kiro-cli')) ?? ''));
    expect(before.length).toBeGreaterThan(3);
    const given = (command: readonly string[]) =>
      Bun.spawnSync([...command], { env: { PATH: process.env.PATH ?? '', KIRO_API_KEY: 'made-up' } }).stdout.toString();
    expect(given(['printenv'])).toContain('KIRO_API_KEY=made-up');
    const seen = given([...before, 'printenv']);
    expect(seen).toContain(`XDG_DATA_HOME=${f.ferretData()}`);
    expect(seen).not.toContain('KIRO_API_KEY');
  });

  test('its account is gone: a ferret that ended says so by the account’s name and starts on nothing else', async () => {
    const f = await world();
    for (const id of ['work', 'home']) await f.signInTo(id, `${id} signed in`);
    await start(f, await f.specOn('work'));
    await f.ended(f.spec.ferret);
    f.accounts.delete('work');
    f.asked.length = 0;
    const again = await decide(f, 'work');
    expect(again).toMatchObject({ allow: false });
    expect(JSON.stringify(again)).toContain(toolLoginMissing('Kiro', 'work'));
    expect(f.asked).toEqual([]);
  });

  test('two ferrets on one account: a data folder each, one sign-in, and nothing else in common', async () => {
    const f = await world();
    await f.signInTo('work', 'work signed in');
    for (const ferret of ['f1', 'f2'] as FerretId[]) await start(f, await f.specOn('work', ferret));
    await writeFile(join(f.ferretData('f1'), 'kiro-cli/notes'), 'of f1');
    expect((await readdir(join(f.ferretData('f2'), 'kiro-cli'))).toSorted()).toEqual(['.refresh.lock', 'data.sqlite3']);
    expect([signIn(f.ferretData('f1')), signIn(f.ferretData('f2'))]).toEqual(['work signed in', 'work signed in']);
  });

  test('signed out: refused by its name with what to do next, though the other account and this computer are signed in', async () => {
    const f = await world({ signIn: 'host' });
    await f.signInTo('home', 'home signed in');
    const answer = await decide(f, 'work');
    expect(answer.allow).toBe(false);
    expect(answer.reason).toBe(
      'The Kiro account work is not signed in. Sign in to work in Settings, Logins, or choose another account at the runtime',
    );
    // A sign-in that ended after the yes: the launch itself refuses, and nothing starts.
    await expect(start(f, await f.specOn('work'))).rejects.toThrow('The Kiro account work is not signed in');
    expect(f.runner.starts).toBe(0);
  });

  test('an ended ferret whose record names the account alone: the account removed and a new one made under the same shown name, it is refused as gone', async () => {
    const f = await world();
    await f.signInTo('work', 'work signed in');
    expect((await decide(f, 'work', 'resume')).allow).toBe(true);
    f.asked.length = 0;
    // Removed; the next one that is called Work has the next id (Logins never gives out one that a kept ferret names).
    f.accounts.delete('work');
    await rm(f.accountAt('work'), { recursive: true });
    f.accounts.set('work-2', {});
    await f.signInTo('work-2', 'somebody else signed in');
    expect(await decide(f, 'work', 'resume')).toEqual({
      allow: false,
      reason:
        'There is no Kiro account work on this computer. Choose another account at the runtime, or add one in Settings, Logins',
    });
    expect(f.asked).toEqual([]);
  });

  test('switched off, or its folder not only its own: refused by its name', async () => {
    const f = await world();
    await f.signInTo('work', 'work signed in');
    f.accounts.set('work', { off: true });
    expect((await decide(f, 'work')).reason).toContain('work is switched off');
    f.accounts.set('work', {});
    await rm(join(f.accountAt('work'), 'data.sqlite3'));
    await writeFile(join(f.accountAt('home'), 'data.sqlite3'), 'home signed in').catch(() => undefined);
    await f.signInTo('home', 'home signed in');
    await symlink(join(f.accountAt('home'), 'data.sqlite3'), join(f.accountAt('work'), 'data.sqlite3'));
    const answer = await decide(f, 'work');
    expect(answer.allow).toBe(false);
    expect(answer.reason).toContain('work');
    expect(answer.reason).not.toContain(f.accountAt('work'));
    expect(f.asked).toEqual([]);
  });

  test('another plugin’s loan is no loan for Kiro: the launch is refused and leads nowhere', async () => {
    const f = await world();
    await f.signInTo('work', 'work signed in');
    const spec = await f.specOn('work');
    await expect(f.harness.prepareHome({ ...spec, credential: {} as never })).rejects.toThrow('could not be linked');
    await expect(lstat(join(f.ferretData(), FILE))).rejects.toThrow();
  });
});

describe('what a ferret leaves in its own folder', () => {
  test('a copy in the link’s place goes at the next start: a sign-out of the account reaches the ferret again', async () => {
    const f = await world();
    await f.signInTo('work', 'work signed in');
    await start(f, await f.specOn('work'));
    await rm(join(f.ferretData(), FILE));
    await writeFile(join(f.ferretData(), FILE), 'a copy of my own');
    await start(f, await f.specOn('work'));
    expect((await lstat(join(f.ferretData(), FILE))).isSymbolicLink()).toBe(true);
    expect(signIn(f.ferretData())).toBe('work signed in');
  });

  test('moved to another account: the next start leads to that one, and the first keeps its words', async () => {
    const f = await world();
    await f.signInTo('work', 'work signed in');
    await f.signInTo('home', 'home signed in');
    await start(f, await f.specOn('work'));
    await start(f, await f.specOn('home'));
    expect(signIn(f.ferretData())).toBe('home signed in');
    expect(await readFile(join(f.accountAt('work'), 'data.sqlite3'), 'utf8')).toBe('work signed in');
  });

  for (const event of [{ state: 'stopped' }, { gone: true }])
    test(`it ended (${JSON.stringify(event)}): the links go, a copy goes too, and the account’s own files stay`, async () => {
      const f = await world();
      await f.signInTo('work', 'work signed in');
      await start(f, await f.specOn('work'));
      const own = join(f.ferretData(), 'kiro-cli');
      await rm(join(own, 'data.sqlite3'));
      await writeFile(join(own, 'data.sqlite3'), 'a copy of my own');
      await writeFile(join(own, 'data.sqlite3-journal'), 'beside it');
      await writeFile(join(own, 'kept'), 'not a sign-in');
      await f.ended(f.spec.ferret, event);
      expect(await readdir(own)).toEqual(['kept']);
      expect((await readdir(f.accountAt('work'))).toSorted()).toEqual(['.refresh.lock', 'data.sqlite3']);
      expect(await readFile(join(f.accountAt('work'), 'data.sqlite3'), 'utf8')).toBe('work signed in');
    });

  test('a late word of an end, when the ferret runs again: its links stay; once its record says stopped, they go', async () => {
    let state = 'starting';
    const f = await world({ stateOf: () => state });
    await f.signInTo('work', 'work signed in');
    await start(f, await f.specOn('work'));
    await f.ended(f.spec.ferret);
    expect(signIn(f.ferretData())).toBe('work signed in');
    state = 'stopped';
    await f.ended(f.spec.ferret);
    expect(signIn(f.ferretData())).toBe('');
  });

  test('a ferret that only changed, and one that never had an account, are left as they are', async () => {
    const f = await world();
    await f.signInTo('work', 'work signed in');
    await start(f, await f.specOn('work'));
    await f.ended(f.spec.ferret, { state: 'working' });
    expect(signIn(f.ferretData())).toBe('work signed in');
    await f.ended('f9');
  });
});

test('many who ask about one account at once start Kiro twice at most: the one that runs, and one more for all who came later', async () => {
  const f = await world();
  await f.signInTo('work', 'work signed in');
  const own = f.half()?.hooks?.['logins.tool-sign-in:kiro'] as { signedIn(id: string): Promise<string> };
  const answers = await Promise.all(Array.from({ length: 12 }, async () => await own.signedIn('work')));
  expect(new Set(answers)).toEqual(new Set(['yes']));
  expect(f.asked).toEqual(['work signed in', 'work signed in']);
  // Asked later, Kiro is asked again: an answer is never kept.
  await writeFile(join(f.accountAt('work'), 'data.sqlite3'), '');
  expect(await own.signedIn('work')).toBe('no');
});

describe('a ferret on a key', () => {
  test('finds no browser sign-in: one made in its own folder by hand is taken out before Kiro starts, and nobody else’s is touched', async () => {
    const f = await world();
    await f.signInTo('work', 'work signed in');
    const key: LaunchSpec = { ...f.spec, login: 'key' as never };
    const { run } = await launched({ ...f, spec: key }, 'start');
    const data = run.command.find(part => part.startsWith('XDG_DATA_HOME='))?.slice('XDG_DATA_HOME='.length) ?? '';
    expect(data.endsWith('/xdg-data')).toBe(true);
    expect(run.command).not.toContain('KIRO_API_KEY');
    await mkdir(join(data, 'kiro-cli'), { recursive: true });
    await writeFile(join(data, FILE), 'made by hand');
    await start(f, key);
    expect(existsSync(join(data, FILE))).toBe(false);
    expect(signIn(join(f.ferretData(), '..', 'xdg-account'))).toBe('');
    expect(await readFile(join(f.accountAt('work'), 'data.sqlite3'), 'utf8')).toBe('work signed in');
  });

  for (const [what, at, target] of [
    ['the folder of the sign-in', 'xdg-data/kiro-cli', 'kiro-cli'],
    ['the whole data folder', 'xdg-data', ''],
  ] as const)
    test(`${what} a link to a signed-in one elsewhere: the link goes before Kiro starts, and the other one is untouched`, async () => {
      const f = await world();
      const key: LaunchSpec = { ...f.spec, login: 'key' as never };
      await start(f, key);
      const elsewhere = await mkdtemp(join(tmpdir(), 'kiro-elsewhere-'));
      made.push(elsewhere);
      await mkdir(join(elsewhere, 'kiro-cli'));
      await writeFile(join(elsewhere, FILE), 'somebody signed in');
      const home = join(f.ferretData(), '..');
      await rm(join(home, at), { recursive: true, force: true });
      await symlink(join(elsewhere, target), join(home, at));
      // As Kiro would find it.
      expect(signIn(join(home, 'xdg-data'))).toBe('somebody signed in');
      await start(f, key);
      expect(signIn(join(home, 'xdg-data'))).toBe('');
      expect((await lstat(join(home, 'xdg-data'))).isSymbolicLink()).toBe(false);
      expect(await readFile(join(elsewhere, FILE), 'utf8')).toBe('somebody signed in');
    });

  test('its folder cannot be looked at: not known is not no, so it is not started', async () => {
    const f = await world();
    const key: LaunchSpec = { ...f.spec, login: 'key' as never };
    await start(f, key);
    const data = join(f.ferretData(), '..', 'xdg-data');
    await mkdir(join(data, 'kiro-cli'), { recursive: true });
    await writeFile(join(data, FILE), 'made by hand');
    await chmod(data, 0o000);
    const starts = f.runner.starts;
    try {
      await expect(start(f, key)).rejects.toThrow('could not be checked for a browser sign-in');
    } finally {
      await chmod(data, 0o700);
    }
    expect(f.runner.starts).toBe(starts);
  });
});

test('signed out after a sign-in from the page: once Kiro was asked, the page offers the sign-in again', async () => {
  const f = await world();
  await f.signInTo('work', 'work signed in');
  const here = {
    credential: { kind: 'authenticated', tokenClass: 'admin' },
    actor: 'admin-ui',
    governance: { governed: false },
  };
  const state = async () => (await f.route('GET /v1/kiro/sign-in', here)).body as { flow: { state: string } };
  await f.route('POST /v1/kiro/sign-in', here, { with: 'google', account: 'work' });
  expect((await state()).flow.state).toBe('signed-in');
  await writeFile(join(f.accountAt('work'), 'data.sqlite3'), '');
  const own = f.half()?.hooks?.['logins.tool-sign-in:kiro'] as { signedIn(id: string): Promise<string> };
  expect(await own.signedIn('work')).toBe('no');
  expect((await state()).flow.state).toBe('idle');
});

test('an account that is removed takes the folders it was asked and signed in from along, and what was said of it', async () => {
  const f = await world();
  await f.signInTo('work', 'work signed in');
  await decide(f, 'work');
  const homes = join(f.ferretData(), '..', '..');
  expect(await readdir(homes)).toContain('account.work.look');
  const own = f.half()?.hooks?.['logins.tool-sign-in:kiro'] as {
    lastSaid(id: string): string | undefined;
    release(id: string): Promise<void>;
  };
  expect(own.lastSaid('work')).toBe('yes');
  await own.release('work');
  expect((await readdir(homes)).filter(name => name.startsWith('account.'))).toEqual([]);
  expect(await readFile(join(f.accountAt('work'), 'data.sqlite3'), 'utf8')).toBe('work signed in');
});
