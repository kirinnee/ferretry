/** The settings file of one ferret: what a start hands over, and what changes for a ferret that runs. Real Git reads it in tests/integration/daemon/ferret-settings-real.test.ts. */
import { describe, expect, test } from 'bun:test';
import { type FerretGit, FerretSettings, type SettingsFolder } from '../../daemon/features/launch/ferret-settings.ts';
import { accountLaunchParts } from '../../daemon/features/launch/parts.ts';
import { GIT_IS_BACK, gitSettingsRenewal, NO_ACCOUNT_NOW } from '../../daemon/features/launch/renewal.ts';
import type { GitAccount } from '../../contract/index.ts';
import { CHECKOUT_UNREAD } from '../../daemon/lib/account-for-folder.ts';
import { shippedHarnessFacts } from '../support/harness-facts.ts';
import { account, project } from '../support/launch-key-unavailable.ts';
import { fakeCheckouts } from './fake-checkouts.ts';

const NAME = 'ferret-f1.gitconfig';
const LINE = ['include.path', `/gh/${NAME}`] as const;
const CLOSED = (['ssh', 'https', 'http'] as const).map(name => [`protocol.${name}.allow`, 'never'] as const);
const NO_NAME = ['user.name', ''] as const;
/** What a start says to Git, both ways: a sandbox of a harness may take the first away. */
const words = (...settings: readonly (readonly [string, string])[]): Record<string, string> => ({
  GIT_CONFIG_PARAMETERS: settings.map(([key, value]) => `'${key}=${value}'`).join(' '),
  GIT_CONFIG_COUNT: String(settings.length),
  ...Object.fromEntries(
    settings.flatMap(([key, value], at) => [
      [`GIT_CONFIG_KEY_${String(at)}`, key],
      [`GIT_CONFIG_VALUE_${String(at)}`, value],
    ]),
  ),
});
const lineOf = (ferret: string) => ['include.path', `/gh/ferret-${ferret}.gitconfig`] as const;

function rig(
  options: { readonly folder?: Partial<SettingsFolder>; readonly tools?: undefined; readonly helper?: string } = {},
) {
  const files = new Map<string, string>();
  const warned: string[] = [];
  const writes: string[] = [];
  const transports = new Map([['http', 'never']]);
  const settings = new FerretSettings({
    folder: {
      path: '/gh',
      isPrivate: async () => true,
      read: async name => files.get(name),
      publish: async (name, text, mode) => {
        writes.push(`${name} ${mode.toString(8)}`);
        files.set(name, text);
      },
      ...options.folder,
    },
    tools: async () =>
      'tools' in options
        ? undefined
        : { sshHelper: options.helper ?? '/gh/shims/git-ssh', refuseToSign: '/gh/shims/git-refuse-to-sign' },
    person: async () => ({ rules: [], transports }),
    log: { warn: message => void warned.push(message) },
  });
  return { settings, files, warned, writes, transports, text: () => files.get(NAME) ?? '' };
}
const named = (name: string): FerretGit => ({
  kind: 'account',
  ssh: true,
  settings: [
    ['user.name', name],
    ['user.email', `${name}@example.com`],
    ['commit.gpgsign', 'true'],
  ],
});
const NONE: FerretGit = { kind: 'none' };
const CLOSED_LIST: FerretGit = { kind: 'closed', file: '/gh/closed-pushes.gitconfig' };

describe('a start', () => {
  test('without an account: the bare line, no file, no closed word', async () => {
    const r = rig();
    expect(await r.settings.start('f1', NONE)).toEqual({ env: words(LINE), accountGone: false, held: false });
    expect(r.writes).toEqual([]);
  });
  test('with an account: the closed words first, then the line; who the ferret is stands in the file alone', async () => {
    const r = rig();
    const started = await r.settings.start('f1', named('ann'));
    expect(started).toEqual({
      env: { ...words(...CLOSED, NO_NAME, LINE), GIT_SSH_COMMAND: '/gh/shims/git-ssh' },
      accountGone: false,
      held: true,
    });
    expect(r.writes).toEqual([`${NAME} 600`]);
    expect(r.text()).toContain('[user]\n\tname = "ann"\n');
    // The person's own word on a transport stays; the others are open.
    expect(r.text()).toContain('[protocol "http"]\n\tallow = "never"\n');
    expect(r.text()).toContain('[protocol "ssh"]\n\tallow = "always"\n');
  });
  test('an account without a key for pushing names no helper', async () => {
    const started = await rig().settings.start('f1', { kind: 'account', ssh: false, settings: [['user.name', 'ann']] });
    expect(started?.env).toEqual(words(...CLOSED, NO_NAME, LINE));
  });
  test('above linked repositories: the file takes the closed list in, one line for the ferret’s life', async () => {
    const r = rig();
    const started = await r.settings.start('f1', { kind: 'closed', file: '/gh/closed-pushes.gitconfig' });
    // Git is the person's there, their name too.
    expect(started?.env).toEqual(words(...CLOSED, LINE));
    expect(r.text()).toBe('[include]\n\tpath = "/gh/closed-pushes.gitconfig"\n');
  });
  test('the account went while the ferret was stopped: no identity, the last name stays, and the start says so', async () => {
    const r = rig();
    await r.settings.start('f1', named('ann'));
    const again = await r.settings.start('f1', NONE);
    expect(again?.accountGone).toBe(true);
    expect(again?.env['GIT_SSH_COMMAND']).toBe('/gh/shims/git-ssh');
    expect(r.text()).toContain('name = "ann"');
    expect(r.text()).toContain('[commit]\n\tgpgsign = "false"\n');
    expect(r.text()).toContain('[gpg "ssh"]\n\tprogram = "/gh/shims/git-refuse-to-sign"\n');
  });
  test.each([
    ['the folder is not private', { folder: { isPrivate: async () => false } }],
    ['the programs cannot be made ready', { tools: undefined }],
  ] as const)('%s: undefined, so the start hands everything over as before', async (_why, options) => {
    expect(await rig(options).settings.start('f1', named('ann'))).toBeUndefined();
  });
  test.each([
    ['the folder is not private any more', { isPrivate: async () => false }, {}],
    ['the programs cannot be made ready', {}, { tools: undefined }],
    ['the file cannot be written', { publish: async () => Promise.reject(new TypeError('disk')) }, {}],
  ] as const)(
    'the account went and %s: no identity with the last name, never the person’s own Git',
    async (_why, folder, rest) => {
      const before = rig();
      await before.settings.start('f1', named('ann'));
      const r = rig({ folder: { read: async () => before.text(), ...folder }, ...rest });
      const started = await r.settings.start('f1', NONE);
      expect(started?.accountGone).toBe(true);
      expect(started?.env['GIT_SSH_COMMAND']).toContain('IdentityAgent=none');
      expect(Object.values(started?.env ?? {})).toContain('ann@example.com');
      expect(started?.env['GIT_CONFIG_PARAMETERS']).toContain("'commit.gpgsign=false'");
      expect(r.warned).toContain('git-accounts: a ferret starts without its own Git settings file');
    },
  );
  test('something unreadable in the file’s place: the ferret had one, so no identity', async () => {
    const r = rig({ folder: { read: async () => Promise.reject(new Error('a link')) } });
    expect((await r.settings.start('f1', NONE))?.env['GIT_SSH_COMMAND']).toContain('IdentityAgent=none');
  });
  test.each([
    ['there is no file', async (): Promise<undefined> => undefined],
    ['nobody can tell', async (): Promise<undefined> => Promise.reject(new Error('refused'))],
  ] as const)(
    'never an account as far as we know, in a folder that is not private (%s): as before there were files',
    async (_why, read) => {
      const r = rig({ folder: { isPrivate: async () => false, read } });
      expect(await r.settings.start('f1', NONE)).toBeUndefined();
      expect(r.warned).toContain('git-accounts: a ferret starts without its own Git settings file');
    },
  );
  test('a file that cannot be written is said and answered undefined; the next one goes on', async () => {
    let broken = true;
    const r = rig({
      folder: {
        publish: async () => {
          if (broken) throw new TypeError('disk');
        },
      },
    });
    expect(await r.settings.start('f1', named('ann'))).toBeUndefined();
    expect(r.warned).toEqual([
      'git-accounts: the Git settings of a ferret could not be written',
      'git-accounts: a ferret starts without its own Git settings file',
    ]);
    broken = false;
    expect(await r.settings.start('f1', named('ann'))).toBeDefined();
  });
  test('a blank in the path of Ferretry’s home: a shell reads the helper as one word', async () => {
    const r = rig({ helper: '/my home/gh/git-ssh' });
    expect((await r.settings.start('f1', named('ann')))?.env['GIT_SSH_COMMAND']).toBe("'/my home/gh/git-ssh'");
    expect((await r.settings.start('f1', NONE))?.env['GIT_SSH_COMMAND']).toBe("'/my home/gh/git-ssh'");
    expect(r.text()).toContain(`sshCommand = "'/my home/gh/git-ssh'"`);
  });
  test('Git could not be asked about the folder: a file that is there stays and is used; without one the start is as it was', async () => {
    const r = rig();
    const ann = named('ann');
    if (ann.kind !== 'account') throw new Error('an account');
    await r.settings.start('f1', { ...ann, settings: [...ann.settings, ['core.sshCommand', '/gh/shims/git-ssh']] });
    const before = r.text();
    expect(await r.settings.start('f1', NONE, true)).toEqual({
      env: { ...words(...CLOSED, NO_NAME, LINE), GIT_SSH_COMMAND: '/gh/shims/git-ssh' },
      accountGone: false,
      held: true,
    });
    expect(r.text()).toBe(before);
    expect((await r.settings.start('f2', NONE, true))?.env).toEqual(words(lineOf('f2')));
    // An answer by the path alone may be another project's account: it does not replace the file either.
    await r.settings.start('f1', named('bob'), true);
    expect(r.text()).toBe(before);
    // A closed list stays closed, with its words.
    await r.settings.start('f3', CLOSED_LIST);
    expect((await r.settings.start('f3', NONE, true))?.env).toEqual(words(...CLOSED, lineOf('f3')));
    expect(r.files.get('ferret-f3.gitconfig')).toContain('closed-pushes');
  });
  test('a name that is no ferret is never a file', async () => {
    expect(await rig().settings.start('../x', named('ann'))).toBeUndefined();
  });
});

describe('a ferret that runs', () => {
  test('never had an account: a file for an account alone, nothing for the other answers', async () => {
    const r = rig();
    for (const git of [
      NONE,
      { kind: 'no-identity' },
      { kind: 'closed', file: '/x' },
      { kind: 'unknown' },
    ] as FerretGit[])
      expect(await r.settings.renew('f1', git)).toBeUndefined();
    expect(r.writes).toEqual([]);
    expect(await r.settings.renew('f1', named('ann'))).toBe('account');
    expect(r.text()).toContain('name = "ann"');
  });
  test('from one account to the next: nothing of the first is left', async () => {
    const r = rig();
    await r.settings.start('f1', named('ann'));
    expect(await r.settings.renew('f1', named('bob'))).toBe('account');
    expect(r.text()).not.toContain('ann');
  });
  test('taken away: no identity with the last name, also when asked again and after a restart; then linked again', async () => {
    const r = rig();
    await r.settings.start('f1', named('ann'));
    expect(await r.settings.renew('f1', NONE)).toBe('account-gone');
    const first = r.text();
    expect(first).toContain('name = "ann"');
    expect(await r.settings.renew('f1', NONE)).toBeUndefined();
    await r.settings.start('f1', NONE);
    expect(r.text()).toBe(first);
    expect(await r.settings.renew('f1', named('ann'))).toBe('back');
    expect(r.text()).toContain('[commit]\n\tgpgsign = "true"\n');
  });
  test('no identity already and the file is written anew for another reason: nobody is told a second time', async () => {
    const r = rig();
    await r.settings.start('f1', named('ann'));
    expect(await r.settings.renew('f1', NONE)).toBe('account-gone');
    const first = r.text();
    r.transports.set('ssh', 'user');
    expect(await r.settings.renew('f1', NONE)).toBe('changed');
    expect(r.text()).not.toBe(first);
    expect(await r.settings.renew('f1', { kind: 'no-identity' })).toBeUndefined();
  });
  test('an account that is back counts once: at the look, or at the look after the start that found it', async () => {
    const r = rig();
    await r.settings.start('f1', named('ann'));
    await r.settings.renew('f1', NONE);
    // Stopped, linked again and started: the file is right already, and the word that waits for this ferret is not.
    await r.settings.start('f1', named('ann'));
    expect(await r.settings.renew('f1', { kind: 'unknown' })).toBeUndefined();
    expect(await r.settings.renew('f1', named('ann'))).toBe('back');
    expect(await r.settings.renew('f1', named('ann'))).toBeUndefined();
    // Through the closed list: Git works again there, and the account after it is no second news.
    await r.settings.renew('f1', NONE);
    expect(await r.settings.renew('f1', CLOSED_LIST)).toBe('back');
    expect(await r.settings.renew('f1', named('ann'))).toBe('account');
    // Claimed twice from its start: it had no account, so none is back.
    const never = rig();
    await never.settings.start('f1', { kind: 'no-identity' });
    expect(await never.settings.renew('f1', named('ann'))).toBe('account');
  });
  test('never had an account, above linked repositories: when the links go the person’s own Git is back at once, and a start is that of a new ferret', async () => {
    const r = rig();
    await r.settings.start('f1', CLOSED_LIST);
    expect(await r.settings.renew('f1', NONE)).toBe('changed');
    // The transports alone, with the person's own word on http.
    expect(r.text()).not.toMatch(/user|sign|sshCommand|include/u);
    expect(r.text()).toContain('[protocol "ssh"]\n\tallow = "always"\n');
    expect(r.text()).toContain('[protocol "http"]\n\tallow = "never"\n');
    expect(await r.settings.start('f1', NONE)).toEqual({ env: words(LINE), accountGone: false, held: false });
    // Linked again below: closed again.
    expect(await r.settings.renew('f1', CLOSED_LIST)).toBe('changed');
    expect(r.text()).toContain('closed-pushes');
  });
  test('had an account, then the closed list, then nothing: no identity, for the file still says that it had one', async () => {
    const r = rig();
    await r.settings.start('f1', named('ann'));
    expect(await r.settings.renew('f1', CLOSED_LIST)).toBe('changed');
    // The start took the name away before the line, so the file gives the last one: without it Git would make no commit there.
    expect(r.text()).toContain('name = "ann"');
    expect(r.text()).not.toMatch(/sign|sshCommand/u);
    expect(await r.settings.renew('f1', NONE)).toBe('account-gone');
    expect(r.text()).toContain('name = "ann"');
    expect(r.text()).toContain('program = "/gh/shims/git-refuse-to-sign"');
    expect((await r.settings.start('f1', NONE))?.accountGone).toBe(true);
    // Also through a folder nobody can place, and for an account whose key was late at its start.
    const late = rig();
    await late.settings.start('f1', { kind: 'no-identity', who: [['user.name', 'ann']] });
    await late.settings.renew('f1', { kind: 'no-identity' });
    expect(await late.settings.start('f1', NONE)).toMatchObject({ accountGone: true });
  });
  test('not known is not gone: the file stays as it is', async () => {
    const r = rig();
    await r.settings.start('f1', named('ann'));
    const before = r.text();
    expect(await r.settings.renew('f1', { kind: 'unknown' })).toBeUndefined();
    expect(r.text()).toBe(before);
  });
  test('the same answer writes nothing', async () => {
    const r = rig();
    await r.settings.start('f1', named('ann'));
    await r.settings.renew('f1', named('ann'));
    expect(r.writes).toHaveLength(1);
  });
});

describe('the renewal over every ferret that runs', () => {
  const who = account(1, 'ann');
  const linked = project('/work/app', { accounts: ['github-1'] });
  const renewal = (over: Partial<Parameters<typeof gitSettingsRenewal>[0]> = {}) => {
    const said: string[] = [];
    const warned: string[] = [];
    const told: string[] = [];
    const timers: { minutes: number; look: () => void; off: boolean }[] = [];
    const made = gitSettingsRenewal({
      commonDirectory: fakeCheckouts([linked]),
      projects: async () => [linked],
      accounts: async () => [who],
      kit: async () => ({ socket: '/s', publicKeyFile: '/p', knownHosts: '/k', auth: false, signing: false }),
      settings: {
        renew: async (ferret, git) => {
          said.push(`${ferret} ${git.kind}`);
          return undefined;
        },
      },
      ferrets: async () => ['a', 'b'],
      workFolder: async ferret => (ferret === 'a' ? '/work/app' : '/elsewhere'),
      tell: async (ferret, message) => void told.push(`${ferret}: ${message}`),
      after: (minutes, look) => {
        const timer = { minutes, look, off: false };
        timers.push(timer);
        return () => {
          timer.off = true;
        };
      },
      log: { warn: message => void warned.push(message) },
      ...over,
    });
    return { said, warned, told, timers, run: made.all, one: made.one };
  };
  test('each by its own folder', async () => {
    const r = renewal();
    await r.run();
    expect(r.said).toEqual(['a account', 'b none']);
  });
  test('Projects cannot be asked: nobody is touched', async () => {
    const r = renewal({ projects: async () => undefined });
    await r.run();
    expect(r.said).toEqual([]);
    const thrown = renewal({ projects: async () => Promise.reject(new Error('off')) });
    await thrown.run();
    expect(thrown.warned).toEqual(['git-accounts: the Git settings of the running ferrets stay as they are']);
  });
  test('a key that is late is not known; a folder that cannot be told is left; one failure takes nobody with it', async () => {
    const late = renewal({ kit: async () => Promise.reject(new Error('starting')) });
    await late.run();
    expect(late.said).toEqual(['a unknown', 'b none']);
    const noFolder = renewal({ workFolder: async ferret => (ferret === 'a' ? undefined : '/elsewhere') });
    await noFolder.run();
    expect(noFolder.said).toEqual(['b none']);
    const one = renewal({
      workFolder: async ferret => (ferret === 'a' ? Promise.reject(new TypeError('x')) : '/elsewhere'),
    });
    await one.run();
    expect(one.said).toEqual(['b none']);
    expect(one.warned).toHaveLength(1);
  });
  test('an account that is gone is no identity', async () => {
    const r = renewal({ accounts: async (): Promise<readonly GitAccount[]> => [] });
    await r.run();
    expect(r.said[0]).toBe('a no-identity');
  });
  test('the ferret is told once that its account is gone and once that it is back; an account that comes or changes, and one that never had any, say nothing', async () => {
    const r = rig();
    await r.settings.start('a', named('ann'));
    let accounts = [linked];
    const over = renewal({ settings: r.settings, projects: async () => accounts });
    await over.run();
    expect(over.told).toEqual([]);
    accounts = [project('/work/app')];
    await over.run();
    await over.run();
    expect(over.told).toEqual([`a: ${NO_ACCOUNT_NOW}`]);
    // A daemon that starts again finds the same file: nothing is new.
    const again = renewal({ settings: r.settings, projects: async () => accounts });
    await again.run();
    expect(again.told).toEqual([]);
    accounts = [linked];
    await over.run();
    await over.run();
    expect(over.told.splice(0)).toEqual([`a: ${NO_ACCOUNT_NOW}`, `a: ${GIT_IS_BACK}`]);
    accounts = [project('/work/app')];
    await over.run();
    expect(over.told).toEqual([`a: ${NO_ACCOUNT_NOW}`]);
  });
  test('Git does not answer for a work tree outside its project: the file stays, and it is looked at again until Git does', async () => {
    const r = rig();
    await r.settings.start('a', named('ann'));
    const before = r.files.get('ferret-a.gitconfig');
    const checkouts = fakeCheckouts([linked], { '/trees/x': '/work/app' });
    let silent = true;
    const over = renewal({
      settings: r.settings,
      commonDirectory: async folder => (silent ? CHECKOUT_UNREAD : await checkouts(folder)),
      ferrets: async () => ['a'],
      workFolder: async () => '/trees/x',
      kit: async () => ({ socket: '/s', publicKeyFile: '/p', knownHosts: '/k', auth: false, signing: false }),
    });
    await over.run();
    expect(r.files.get('ferret-a.gitconfig')).toBe(before);
    expect(over.told).toEqual([]);
    for (const minutes of [1, 2, 5, 15, 60, 60]) {
      expect(over.timers.at(-1)?.minutes).toBe(minutes);
      over.timers.at(-1)?.look();
      // Any call joins the look that waits, so this one ends with it.
      await over.run();
    }
    const count = over.timers.length;
    silent = false;
    over.timers.at(-1)?.look();
    await over.run();
    expect(over.timers).toHaveLength(count);
    expect(r.files.get('ferret-a.gitconfig')).toContain('name = "ann"');
    // A true "no repository" beside it: that folder has no account, and the ferret had one.
    const none = renewal({ settings: r.settings, ferrets: async () => ['a'], workFolder: async () => '/trees/x' });
    await none.run();
    expect(none.told).toHaveLength(1);
    expect(none.timers).toEqual([]);
  });
  test.each([
    ['its own file', true],
    ['no file that can be used', false],
  ] as const)(
    '%s: only a start of Claude has the numbered settings, in every folder, and a move to another harness leaves none',
    async (_what, file) => {
      const r = rig(file ? {} : { folder: { isPrivate: async () => false } });
      const start = async (folder: string, harness: string, servable = true) => {
        const parts = await accountLaunchParts({
          settings: r.settings,
          harnessFacts: shippedHarnessFacts,
          commonDirectory: fakeCheckouts([linked]),
          projects: async () => [linked],
          accounts: async () => [account(1, 'ann')],
          kit: async () => {
            if (!servable) throw new Error('no agent');
            return { socket: '/s', publicKeyFile: '/p', knownHosts: '/k', auth: true, signing: false };
          },
          sshHelper: async () => '/gh/shims/git-ssh',
        }).parts({ ferret: 'f1', folder, harness } as never);
        return parts.flatMap(part => (part.kind === 'pane-env' ? [part.env] : []))[0] ?? {};
      };
      const names = (env: Readonly<Record<string, string>>) =>
        Object.keys(env).filter(name => /COUNT|KEY|VALUE/u.test(name));
      for (const [folder, servable] of [
        ['/elsewhere', true],
        ['/work/app', true],
        ['/work/app', false],
      ] as const) {
        const claude = await start(folder, 'claude-code', servable);
        // Without an account and without a file a start says nothing to Git at all.
        if (!file && folder === '/elsewhere') expect(claude).toEqual({});
        else expect(claude['GIT_CONFIG_COUNT']).toBeDefined();
        for (const harness of ['dsh', 'codex', 'claude-code', 'dsh']) {
          const env = await start(folder, harness, servable);
          // All the same words, and not half of them by one way and half by the other.
          expect(env['GIT_CONFIG_PARAMETERS']).toBe(claude['GIT_CONFIG_PARAMETERS'] as string);
          expect(names(env)).toEqual(harness === 'claude-code' ? names(claude) : []);
        }
      }
    },
  );
  test('a ferret that starts while Git gives no answer: it has the line, so the later look gives it its account without a restart', async () => {
    const r = rig();
    const checkouts = fakeCheckouts([linked], { '/trees/x': '/work/app' });
    let silent = true;
    const deps = {
      settings: r.settings,
      commonDirectory: async (folder: string) => (silent ? CHECKOUT_UNREAD : await checkouts(folder)),
      projects: async () => [linked],
      accounts: async () => [account(1, 'ann')],
      kit: async () => ({ socket: '/s', publicKeyFile: '/p', knownHosts: '/k', auth: false, signing: false }),
      sshHelper: async () => '/gh/shims/git-ssh',
    };
    const parts = await accountLaunchParts(deps).parts({
      ferret: 'f1',
      folder: '/trees/x',
      harness: 'claude-code',
    } as never);
    expect(parts).toEqual([{ kind: 'pane-env', plugin: 'git-accounts', env: words(LINE) }]);
    expect(r.files.size).toBe(0);
    const over = renewal({ ...deps, ferrets: async () => ['f1'], workFolder: async () => '/trees/x' });
    await over.one('f1');
    expect(over.timers).toMatchObject([{ minutes: 1 }]);
    silent = false;
    over.timers[0]?.look();
    await over.run();
    expect(r.text()).toContain('name = "ann"');
    expect(over.told).toEqual([]);
  });
  test('the later look asks for the open ferret alone, and for nobody once that one is gone', async () => {
    const asked: string[] = [];
    let live = ['a', 'b', 'c'];
    const r = renewal({
      ferrets: async () => live,
      workFolder: async ferret => {
        asked.push(ferret);
        return ferret === 'b' ? '/trees/gone' : '/work/app';
      },
      commonDirectory: async folder => (folder === '/trees/gone' ? CHECKOUT_UNREAD : '/work/app/.git'),
      kit: async () => ({ socket: '/s', publicKeyFile: '/p', knownHosts: '/k', auth: false, signing: false }),
    });
    const settled = async () => {
      for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
    };
    await r.run();
    expect(asked.splice(0)).toEqual(['a', 'b', 'c']);
    r.timers.at(-1)?.look();
    await settled();
    expect(asked.splice(0)).toEqual(['b']);
    expect(r.timers.map(timer => timer.minutes)).toEqual([1, 2]);
    live = ['a', 'c'];
    r.timers.at(-1)?.look();
    await settled();
    expect(asked).toEqual([]);
    expect(r.timers).toHaveLength(2);
  });
  test('each open ferret has its own count: a new one is looked at after a minute while an old one waits for its hour', async () => {
    const silent = new Set(['/trees/old']);
    const asked: string[] = [];
    let live = ['old'];
    const r = renewal({
      ferrets: async () => live,
      workFolder: async ferret => {
        asked.push(ferret);
        return `/trees/${ferret}`;
      },
      commonDirectory: async folder => (silent.has(folder) ? CHECKOUT_UNREAD : '/work/app/.git'),
    });
    const settled = async () => {
      for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
    };
    const minutes = () => r.timers.map(timer => timer.minutes);
    await r.one('old');
    for (let look = 0; look < 5; look += 1) {
      r.timers.at(-1)?.look();
      await settled();
    }
    expect(minutes()).toEqual([1, 2, 5, 15, 60, 60]);
    asked.length = 0;
    live = ['old', 'new'];
    silent.add('/trees/new');
    await r.one('new');
    expect(minutes().slice(6)).toEqual([1]);
    silent.delete('/trees/new');
    r.timers.at(-1)?.look();
    await settled();
    expect(asked).toEqual(['new', 'new']);
    expect(r.timers).toHaveLength(7);
    expect(r.timers[5]?.off).toBe(false);
    // What is settled takes its count with it.
    silent.delete('/trees/old');
    await r.one('old');
    expect(r.timers[5]?.off).toBe(true);
    silent.add('/trees/old');
    await r.one('old');
    expect(minutes().slice(7)).toEqual([1]);
  });
  test('a look at everybody that fails is tried again, later each time; one ferret’s own look that fails asks for that one alone', async () => {
    let down = true;
    const r = renewal({
      projects: async () => (down ? Promise.reject(new Error('off')) : [linked]),
    });
    const settled = async () => {
      for (let turn = 0; turn < 50; turn += 1) await Promise.resolve();
    };
    await r.run();
    r.timers[0]?.look();
    await settled();
    await r.one('a');
    expect(r.timers.map(timer => timer.minutes)).toEqual([1, 2, 1]);
    down = false;
    r.timers[2]?.look();
    await settled();
    expect(r.said.splice(0)).toEqual(['a account']);
    r.timers[1]?.look();
    await settled();
    expect(r.said).toEqual(['a account', 'b none']);
    expect(r.timers).toHaveLength(3);
  });
  test('a look that settles everything calls the next one off; one ferret can be looked at alone', async () => {
    let late = true;
    const r = renewal({
      kit: async () => {
        if (late) throw new Error('starting');
        return { socket: '/s', publicKeyFile: '/p', knownHosts: '/k', auth: false, signing: false };
      },
    });
    await r.one('a');
    expect(r.said).toEqual(['a unknown']);
    expect(r.timers).toMatchObject([{ minutes: 1, off: false }]);
    await r.run();
    expect(r.timers).toHaveLength(1);
    late = false;
    await r.run();
    expect(r.timers).toMatchObject([{ minutes: 1, off: true }]);
  });
  test('any number of calls while one runs make one more, never two at once', async () => {
    let now = 0;
    let most = 0;
    let runs = 0;
    const r = renewal({
      ferrets: async () => {
        runs += 1;
        most = Math.max(most, ++now);
        await Promise.resolve();
        now -= 1;
        return [];
      },
    });
    const first = r.run();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.all([first, r.run(), r.run(), r.run()]);
    expect({ most, runs }).toEqual({ most: 1, runs: 2 });
  });
});
