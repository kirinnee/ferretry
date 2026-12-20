import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GeneratedHosted } from '../../../host/generated-registry.ts';
import { consentPlaces, consentStore, hostLogins } from '../../../host/link/adapters/consent-files.ts';
import { realTailsConsentPorts, runRealTailsConsent } from '../../../host/link/adapters/tails-consent-real.ts';
import { realTailsLinkPorts } from '../../../host/link/adapters/tails-link-real.ts';

const REGISTRY: GeneratedHosted = {
  hostedPrograms: [],
  tailHalves: [
    { half: 'tail', plugin: 'claude-code', translator: undefined, hostSignInFile: 'no-such-sign-in-file' },
    { half: 'tail', plugin: 'codex', translator: undefined },
  ],
};
let root = '';
let home = '';
let work = '';
let saved: string | undefined;

beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), 'consent-files-')));
  home = join(root, 'ferretry');
  work = join(root, 'work');
  await mkdir(home, { mode: 0o700 });
  await mkdir(work);
  saved = process.env.FY_HOME;
  process.env.FY_HOME = home;
});

afterEach(async () => {
  if (saved === undefined) delete process.env.FY_HOME;
  else process.env.FY_HOME = saved;
  await rm(root, { recursive: true, force: true });
});

describe('`allow.json` on the disk of a linked machine', () => {
  const folder = () => join(home, 'state', 'tails-link');

  test('is written 0600 in a 0700 folder and read back; none yet is nothing', async () => {
    const store = consentStore(folder());
    expect(await store.read()).toBeUndefined();
    await store.write('one');
    await store.write('two');
    expect(await store.read()).toBe('two');
    expect((await stat(join(folder(), 'allow.json'))).mode & 0o777).toBe(0o600);
    expect((await stat(folder())).mode & 0o777).toBe(0o700);
    expect(await readFile(join(folder(), 'allow.json'), 'utf8')).toBe('two');
  });

  test('is refused when somebody else could have written it: open to others, or a link', async () => {
    const store = consentStore(folder());
    await store.write('mine');
    await chmod(join(folder(), 'allow.json'), 0o620);
    await expect(store.read()).rejects.toThrow("not this user's own private file");
    await rm(join(folder(), 'allow.json'));
    await writeFile(join(root, 'elsewhere'), 'theirs', { mode: 0o600 });
    await symlink(join(root, 'elsewhere'), join(folder(), 'allow.json'));
    await expect(store.read()).rejects.toThrow("not this user's own private file");
  });

  test('is refused when it is larger than anything this command writes', async () => {
    const store = consentStore(folder());
    await store.write('x'.repeat(512 * 1024 + 1));
    await expect(store.read()).rejects.toThrow('larger than anything this command writes');
  });

  test('fails a read for any reason but a missing file', async () => {
    await writeFile(join(root, 'a-file'), '');
    await expect(consentStore(join(root, 'a-file')).read()).rejects.toThrow();
  });
});

describe('where a folder may not be allowed', () => {
  test("is the Ferretry home and every harness home, a moved one included; a relative variable isn't one", () => {
    const places = consentPlaces('/home/box', '/home/box/.ferretry', {
      CLAUDE_CONFIG_DIR: '/srv/claude',
      CODEX_HOME: 'relative',
    });
    expect(places.forbidden).toEqual([
      '/home/box/.ferretry',
      '/home/box/.claude',
      '/home/box/.codex',
      '/home/box/.ferretry/fleet/homes',
      '/srv/claude',
    ]);
  });

  test('resolves a folder through links, and finds none at a file or a missing path', async () => {
    const places = consentPlaces(root, home, {});
    await symlink(work, join(root, 'link'));
    await writeFile(join(root, 'file'), '');
    expect(await places.realFolder(join(root, 'link'))).toBe(work);
    expect(await places.realFolder(join(root, 'file'))).toBeUndefined();
    expect(await places.realFolder(join(root, 'nothing'))).toBeUndefined();
  });
});

describe('the logins of a linked machine', () => {
  test('say by name whether each harness that names a sign-in file has it, and nothing of the file', async () => {
    const halves = [
      { half: 'tail' as const, plugin: 'claude-code', translator: undefined, hostSignInFile: 'signed' },
      { half: 'tail' as const, plugin: 'other', translator: undefined, hostSignInFile: 'absent' },
      { half: 'tail' as const, plugin: 'codex', translator: undefined },
    ];
    await writeFile(join(root, 'signed'), 'secret');
    expect(await hostLogins(halves, root)()).toEqual([
      { harness: 'claude-code', name: 'host', signedIn: true },
      { harness: 'other', name: 'host', signedIn: false },
    ]);
  });
});

describe('`fyd tails allow` on this machine', () => {
  test('allows a real folder once paired, and the link offers it by name with the logins', async () => {
    await mkdir(join(home, 'state'), { mode: 0o700 });
    await mkdir(join(home, 'state', 'tails-link'), { mode: 0o700 });
    const write = spyOn(process.stderr, 'write').mockImplementation((() => true) as never);
    try {
      expect(await runRealTailsConsent(['allow', work, '--harness', 'claude-code'], REGISTRY)).toBe(64);
      expect(write.mock.calls.join('')).toContain('pair first');
      await writeFile(join(home, 'state', 'tails-link', 'link.json'), '{"daemonId":"daemon-one"}', { mode: 0o600 });
      expect(await runRealTailsConsent(['allow', work, '--harness', 'claude-code'], REGISTRY)).toBe(0);
      expect(write.mock.calls.join('')).toContain(`fyd tails: Allowed ${work} as "work"`);
      expect(realTailsConsentPorts([], REGISTRY).user.length).toBeGreaterThan(0);
      expect((await realTailsLinkPorts([], REGISTRY).offer?.('daemon-two'))?.folders).toEqual([]);
      expect(await realTailsLinkPorts([], REGISTRY).offer?.('daemon-one')).toEqual({
        folders: [{ name: 'work', harness: ['claude-code'], auto: false }],
        logins: [{ harness: 'claude-code', name: 'host', signedIn: false }],
      });
      await chmod(join(home, 'state', 'tails-link', 'allow.json'), 0o644);
      expect((await realTailsLinkPorts([], REGISTRY).offer?.('daemon-one'))?.folders).toEqual([]);
      expect(write.mock.calls.join('')).toContain("not this user's own private file");
    } finally {
      write.mockRestore();
    }
  });
});
