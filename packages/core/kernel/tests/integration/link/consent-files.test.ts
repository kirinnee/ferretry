import { afterEach, beforeEach, describe, expect, spyOn, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { GeneratedHosted } from '../../../host/generated-registry.ts';
import { consentPlaces, consentStore, hostLogins } from '../../../host/link/adapters/consent-files.ts';
import { realTailsConsentPorts, runRealTailsConsent } from '../../../host/link/adapters/tails-consent-real.ts';
import { realTailsLinkPorts } from '../../../host/link/adapters/tails-link-real.ts';

const REGISTRY: GeneratedHosted = {
  hostedPrograms: [],
  tailHalves: [
    {
      half: 'tail',
      plugin: 'claude-code',
      translator: undefined,
      hostSignIn: { directory: '.', file: 'no-such-sign-in-file' },
    },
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

const put = async (store: ReturnType<typeof consentStore>, text: string) => (await store.lock()).commit(text);

describe('`allow.json` on the disk of a linked machine', () => {
  const folder = () => join(home, 'state', 'tails-link');

  test('is written 0600 in a 0700 folder and read back; none yet is nothing', async () => {
    const store = consentStore(folder());
    expect(await store.read()).toBeUndefined();
    await put(store, 'one');
    await put(store, 'two');
    expect(await store.read()).toBe('two');
    expect((await stat(join(folder(), 'allow.json'))).mode & 0o777).toBe(0o600);
    expect((await stat(folder())).mode & 0o777).toBe(0o700);
    expect(await readFile(join(folder(), 'allow.json'), 'utf8')).toBe('two');
  });

  test('is refused when somebody else could have written it: open to others, or a link', async () => {
    const store = consentStore(folder());
    await put(store, 'mine');
    await chmod(join(folder(), 'allow.json'), 0o620);
    await expect(store.read()).rejects.toThrow("not this user's own private file");
    await rm(join(folder(), 'allow.json'));
    await writeFile(join(root, 'elsewhere'), 'theirs', { mode: 0o600 });
    await symlink(join(root, 'elsewhere'), join(folder(), 'allow.json'));
    await expect(store.read()).rejects.toThrow("not this user's own private file");
  });

  test('is refused when it is larger than anything this command writes', async () => {
    const store = consentStore(folder());
    await put(store, 'x'.repeat(512 * 1024 + 1));
    await expect(store.read()).rejects.toThrow('larger than anything this command writes');
  });

  test('gives one command a turn at a time: the next waits, then says so; a turn let go of writes nothing', async () => {
    const store = consentStore(folder());
    const first = await store.lock();
    await expect(store.lock()).rejects.toThrow('is running on this machine');
    const waiting = store.lock();
    await first.release();
    const second = await waiting;
    await second.commit('second');
    await second.release();
    expect(await store.read()).toBe('second');
    const third = await store.lock();
    await third.release();
    await third.release();
    expect(await store.read()).toBe('second');
  }, 20_000);

  test('a command that died holds nothing: the turn is free the moment it is gone, and what it left is replaced', async () => {
    const store = consentStore(folder());
    await mkdir(folder(), { recursive: true, mode: 0o700 });
    const holder = Bun.spawn(
      [
        process.execPath,
        '-e',
        `import { lockPrivateFile } from ${JSON.stringify(join(import.meta.dir, '../../../host/adapters/private-file-lock.ts'))};
if (lockPrivateFile(${JSON.stringify(folder())}, 'allow.json.lock', 'consent list') === undefined) process.exit(3);
console.log('held');
setInterval(() => {}, 1000);`,
      ],
      { stdout: 'pipe', stderr: 'inherit' },
    );
    try {
      const reader = holder.stdout.getReader();
      expect(new TextDecoder().decode((await reader.read()).value)).toContain('held');
      await expect(store.lock()).rejects.toThrow('is running on this machine');
      holder.kill('SIGKILL');
      await holder.exited;
      // A half-written next text left by the dead command, with open permissions: never trusted, replaced.
      await writeFile(join(folder(), 'allow.json.tmp'), 'half', { mode: 0o644 });
      const lock = await store.lock();
      await lock.commit('after');
    } finally {
      holder.kill('SIGKILL');
    }
    expect(await store.read()).toBe('after');
    expect((await stat(join(folder(), 'allow.json'))).mode & 0o777).toBe(0o600);
  }, 20_000);

  test('a commit that fails ends the turn and leaves no half-written next text behind', async () => {
    const store = consentStore(folder());
    await put(store, 'kept');
    await rm(join(folder(), 'allow.json'));
    await mkdir(join(folder(), 'allow.json'));
    const lock = await store.lock();
    await expect(lock.commit('lost')).rejects.toThrow();
    await rm(join(folder(), 'allow.json'), { recursive: true });
    expect(await Bun.file(join(folder(), 'allow.json.tmp')).exists()).toBe(false);
    await (await store.lock()).release();
  });

  test('fails a turn for any reason but another holding it', async () => {
    await mkdir(folder(), { recursive: true, mode: 0o700 });
    await chmod(folder(), 0o500);
    try {
      await expect(consentStore(folder()).lock()).rejects.toThrow();
    } finally {
      await chmod(folder(), 0o700);
    }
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
      '/home/box/.ferretry/state/copilot/agent-homes',
      '/home/box/.ferretry/state/kiro/agent-homes',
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

describe('where a sign-in is kept', () => {
  test('follows the variable that moves it, when it names an absolute folder', async () => {
    const halves = [
      {
        half: 'tail' as const,
        plugin: 'claude-code',
        translator: undefined,
        hostSignIn: { directory: '.claude', directoryVariable: 'CLAUDE_CONFIG_DIR', file: 'signed' },
      },
    ];
    await mkdir(join(root, 'moved'));
    await writeFile(join(root, 'moved', 'signed'), 'secret');
    const signedIn = async (env: Record<string, string>) => (await hostLogins(halves, root, env)())[0]?.signedIn;
    expect(await signedIn({ CLAUDE_CONFIG_DIR: join(root, 'moved') })).toBe(true);
    expect(await signedIn({ CLAUDE_CONFIG_DIR: 'moved' })).toBe(false);
    expect(await signedIn({})).toBe(false);
  });
});

describe('the logins of a linked machine', () => {
  test('say by name whether each harness that names a sign-in file has it, and nothing of the file', async () => {
    const halves = [
      {
        half: 'tail' as const,
        plugin: 'claude-code',
        translator: undefined,
        hostSignIn: { directory: '.', file: 'signed' },
      },
      { half: 'tail' as const, plugin: 'other', translator: undefined, hostSignIn: { directory: '.', file: 'absent' } },
      { half: 'tail' as const, plugin: 'codex', translator: undefined },
    ];
    await writeFile(join(root, 'signed'), 'secret');
    expect(await hostLogins(halves, root, {})()).toEqual([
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
      // A pairing that cannot be read is no pairing.
      await mkdir(join(home, 'state', 'tails-link', 'link.json'));
      expect(await runRealTailsConsent(['allow', work, '--harness', 'claude-code'], REGISTRY)).toBe(64);
      await rm(join(home, 'state', 'tails-link', 'link.json'), { recursive: true });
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

describe('which folder is at a path', () => {
  test('the same folder keeps its identity; another one put there has another, and a file has none', async () => {
    const places = consentPlaces(join(root, 'user'), home, {});
    const at = join(root, 'told-apart');
    await mkdir(at);
    const first = await places.identity(at);
    await writeFile(join(at, 'inside'), 'x');
    expect(await places.identity(at)).toBe(first as string);
    await rename(at, `${at}-old`);
    await mkdir(at);
    expect(await places.identity(at)).not.toBe(first as string);
    expect(await places.identity(join(`${at}-old`, 'inside'))).toBeUndefined();
    expect(await places.identity(join(root, 'nothing'))).toBeUndefined();
  });
});
