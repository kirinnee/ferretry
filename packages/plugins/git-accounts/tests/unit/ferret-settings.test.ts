/** The settings file of one ferret: what a start hands over, and what changes for a ferret that runs. Real Git reads it in tests/integration/daemon/ferret-settings-real.test.ts. */
import { describe, expect, test } from 'bun:test';
import { type FerretGit, FerretSettings, type SettingsFolder } from '../../daemon/features/launch/ferret-settings.ts';
import { gitSettingsRenewal, NO_ACCOUNT_NOW } from '../../daemon/features/launch/renewal.ts';
import type { GitAccount } from '../../contract/index.ts';
import { account, project } from '../support/launch-key-unavailable.ts';
import { fakeCheckouts } from './fake-checkouts.ts';

const NAME = 'ferret-f1.gitconfig';
const LINE = `'include.path'='/gh/${NAME}'`;
const CLOSED = "'protocol.ssh.allow'='never' 'protocol.https.allow'='never' 'protocol.http.allow'='never' ";

function rig(options: { readonly folder?: Partial<SettingsFolder>; readonly tools?: undefined } = {}) {
  const files = new Map<string, string>();
  const warned: string[] = [];
  const writes: string[] = [];
  const settings = new FerretSettings({
    folder: {
      path: '/gh',
      isPrivate: async () => true,
      read: async name => files.get(name),
      publish: async (name, text, mode) => {
        writes.push(`${name} ${mode.toString(8)}`);
        files.set(name, text);
      },
      remove: async name => void files.delete(name),
      ...options.folder,
    },
    tools: async () =>
      'tools' in options ? undefined : { sshHelper: '/gh/shims/git-ssh', refuseToSign: '/gh/shims/git-refuse-to-sign' },
    person: async () => ({ rules: [], transports: new Map([['http', 'never']]) }),
    log: { warn: message => void warned.push(message) },
  });
  return { settings, files, warned, writes, text: () => files.get(NAME) ?? '' };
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

describe('a start', () => {
  test('without an account: the bare line, no file, no closed word', async () => {
    const r = rig();
    expect(await r.settings.start('f1', NONE)).toEqual({ env: { GIT_CONFIG_PARAMETERS: LINE }, accountGone: false });
    expect(r.writes).toEqual([]);
  });
  test('with an account: the closed words first, then the line; who the ferret is stands in the file alone', async () => {
    const r = rig();
    const started = await r.settings.start('f1', named('ann'));
    expect(started).toEqual({
      env: { GIT_CONFIG_PARAMETERS: CLOSED + LINE, GIT_SSH_COMMAND: '/gh/shims/git-ssh' },
      accountGone: false,
    });
    expect(r.writes).toEqual([`${NAME} 600`]);
    expect(r.text()).toContain('[user]\n\tname = "ann"\n');
    // The person's own word on a transport stays; the others are open.
    expect(r.text()).toContain('[protocol "http"]\n\tallow = "never"\n');
    expect(r.text()).toContain('[protocol "ssh"]\n\tallow = "always"\n');
  });
  test('an account without a key for pushing names no helper', async () => {
    const started = await rig().settings.start('f1', { kind: 'account', ssh: false, settings: [['user.name', 'ann']] });
    expect(started?.env).toEqual({ GIT_CONFIG_PARAMETERS: CLOSED + LINE });
  });
  test('above linked repositories: the file takes the closed list in, one line for the ferret’s life', async () => {
    const r = rig();
    const started = await r.settings.start('f1', { kind: 'closed', file: '/gh/closed-pushes.gitconfig' });
    expect(started?.env).toEqual({ GIT_CONFIG_PARAMETERS: CLOSED + LINE });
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
      expect(started?.env['GIT_CONFIG_PARAMETERS']).toContain("'commit.gpgsign'='false'");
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
    expect(await r.settings.renew('f1', NONE)).toBe('no-identity');
    const first = r.text();
    expect(first).toContain('name = "ann"');
    expect(await r.settings.renew('f1', NONE)).toBeUndefined();
    await r.settings.start('f1', NONE);
    expect(r.text()).toBe(first);
    expect(await r.settings.renew('f1', named('ann'))).toBe('account');
    expect(r.text()).toContain('[commit]\n\tgpgsign = "true"\n');
  });
  test('not known is not gone: the file stays as it is', async () => {
    const r = rig();
    await r.settings.start('f1', named('ann'));
    const before = r.text();
    expect(await r.settings.renew('f1', { kind: 'unknown' })).toBeUndefined();
    expect(r.text()).toBe(before);
  });
  test('the same answer writes nothing; the file goes with the ferret', async () => {
    const r = rig();
    await r.settings.start('f1', named('ann'));
    await r.settings.renew('f1', named('ann'));
    expect(r.writes).toHaveLength(1);
    await r.settings.removed('f1');
    await r.settings.removed('../x');
    expect(r.files.size).toBe(0);
  });
});

describe('the renewal over every ferret that runs', () => {
  const who = account(1, 'ann');
  const linked = project('/work/app', { accounts: ['github-1'] });
  const renewal = (over: Partial<Parameters<typeof gitSettingsRenewal>[0]> = {}) => {
    const said: string[] = [];
    const warned: string[] = [];
    const told: string[] = [];
    return {
      said,
      warned,
      told,
      run: gitSettingsRenewal({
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
        log: { warn: message => void warned.push(message) },
        ...over,
      }),
    };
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
  test('the ferret is told once that its account is gone; an account that comes or changes, and one that never had any, say nothing', async () => {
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
    accounts = [project('/work/app')];
    await over.run();
    expect(over.told).toHaveLength(2);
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
