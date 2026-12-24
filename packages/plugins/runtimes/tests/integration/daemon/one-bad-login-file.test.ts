import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type FreshDaemon, startFreshDaemon } from '../../support/fresh-daemon.ts';

setDefaultTimeout(300_000);

/**
 * ONE BAD LOGIN FILE STOPS NOTHING ELSE. A REAL `fyd` on a bare machine, invented names, no secret anywhere.
 *
 * Login X has two runtimes and login Y has one. X's file then either WAITS for the owner (a hand edit that loosens it: the old
 * version stays in effect) or has a MISTAKE (its last good version stays in effect). Measured on the live build, every change was
 * then refused with "the login X keeps its variables as ... which Logins withheld": also an add, a rename, a disable and an enable
 * of Y's runtimes, and the removal of one of X's two runtimes, though the sentence offered exactly that.
 *
 * The version IN EFFECT decides: X's runtimes go on working with it, every change is written, and nothing a stand-in could have
 * written is ever written (no wrapper holds the word a stand-in carries).
 */
let daemon: FreshDaemon;

const CLEAN = 'store: environment\nharness: claude-code\nenv:\n  SYNTHETIC_ONE: fixture-one\n';
const PROFILE = 'claude-starter';

const file = async (route: string) => await daemon.call('GET', `/v1/config/file?path=${encodeURIComponent(route)}`);
const put = async (route: string, text: string): Promise<void> => {
  const done = await daemon.call('PUT', '/v1/config/file', { path: route, text });
  expect(done.status, done.text).toBe(200);
};
const apply = async (change: unknown) => {
  const staged = await daemon.call('POST', '/v1/runtimes/proposals', { change });
  if (staged.status !== 200) return staged;
  return await daemon.call('POST', `/v1/runtimes/proposals/${staged.json.id as string}/apply`, {});
};
const applied = async (change: unknown): Promise<void> => {
  const done = await apply(change);
  expect(done.status, `${JSON.stringify(change)}: ${done.text}\n${daemon.logs().slice(-2000)}`).toBe(200);
};
const names = async (): Promise<string[]> =>
  ((await daemon.call('GET', '/v1/runtimes')).json.runtimes as { name: string }[])
    .map(row => row.name)
    .filter(name => /^(x|y|z)-/u.test(name))
    .toSorted();
const eventually = async <T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> => {
  const deadline = Date.now() + 30_000;
  let value = await read();
  while (!done(value) && Date.now() < deadline) {
    await Bun.sleep(250);
    value = await read();
  }
  return value;
};

/** What each way of being bad does to X's file on disk, and the state the daemon must name for it. */
const BAD = {
  held: { text: `${CLEAN}allowAutoMove: true\n`, state: 'pending' },
  broken: { text: `${CLEAN}harness: [this is not\n`, state: 'invalid' },
} as const;

async function breakX(how: keyof typeof BAD): Promise<void> {
  await writeFile(path.join(daemon.home, 'config/logins/x.yaml'), BAD[how].text);
  const seen = await eventually(
    async () => (await file('logins/x.yaml')).json?.state as string | undefined,
    state => state === BAD[how].state,
  );
  expect(seen).toBe(BAD[how].state);
}

beforeEach(async () => {
  daemon = await startFreshDaemon({ signedInToClaude: true });
  await applied({ kind: 'setup.import', include: ['claude-code'] });
  await put('logins/x.yaml', CLEAN);
  await put('logins/y.yaml', CLEAN.replace('fixture-one', 'fixture-two'));
  for (const [name, credential] of [
    ['x-one', 'x'],
    ['x-two', 'x'],
    ['y-one', 'y'],
  ] as const)
    await applied({ kind: 'runtime.put', name, credential, profile: PROFILE, create: true, addAnother: true });
});
afterEach(async () => {
  await daemon?.stop();
});

describe.each(['held', 'broken'] as const)('login X is %s', how => {
  it('every change on login Y is written: add, rename, disable, enable', async () => {
    await breakX(how);

    await applied({
      kind: 'runtime.put',
      name: 'y-two',
      credential: 'y',
      profile: PROFILE,
      create: true,
      addAnother: true,
    });
    await applied({ kind: 'runtime.rename', name: 'y-one', to: 'y-renamed' });
    await applied({ kind: 'runtime.disable', name: 'y-renamed' });
    expect((await names()).includes('y-renamed')).toBe(true);
    await applied({ kind: 'runtime.enable', name: 'y-renamed' });

    expect(await names()).toEqual(['x-one', 'x-two', 'y-renamed', 'y-two']);
  });

  it('one of X’s two runtimes can be removed, and the other goes on', async () => {
    await breakX(how);

    await applied({ kind: 'runtime.remove', name: 'x-two' });

    expect(await names()).toEqual(['x-one', 'y-one']);
  });

  it('X’s own runtimes keep running on the version in effect: a change of one is written too', async () => {
    await breakX(how);

    await applied({ kind: 'runtime.rename', name: 'x-one', to: 'x-renamed' });

    expect(await names()).toEqual(['x-renamed', 'x-two', 'y-one']);
  });

  it('after a restart with the file still that way, the same changes are written', async () => {
    await breakX(how);
    await daemon.restart();
    const again = await eventually(
      async () => (await file('logins/x.yaml')).json?.state as string | undefined,
      state => state === BAD[how].state,
    );
    expect(again).toBe(BAD[how].state);

    await applied({
      kind: 'runtime.put',
      name: 'y-two',
      credential: 'y',
      profile: PROFILE,
      create: true,
      addAnother: true,
    });
    await applied({ kind: 'runtime.remove', name: 'x-two' });

    expect(await names()).toEqual(['x-one', 'y-one', 'y-two']);
  });

  it('nothing a stand-in carries is ever written into a wrapper', async () => {
    await breakX(how);
    await applied({
      kind: 'runtime.put',
      name: 'y-two',
      credential: 'y',
      profile: PROFILE,
      create: true,
      addAnother: true,
    });

    const wrappers = [...new Bun.Glob('**/bin/*').scanSync({ cwd: daemon.home, onlyFiles: true })];
    expect(wrappers.some(name => name.endsWith('/x-one'))).toBe(true);
    for (const wrapper of wrappers) {
      const text = await readFile(path.join(daemon.home, wrapper), 'utf8');
      expect(text, wrapper).not.toContain('NOT_READ');
      expect(text, wrapper).not.toContain('not-read');
    }
  });
});

describe('login Z has NO version in effect (its first file never checked) and a runtime file names it', () => {
  it('that runtime is set aside alone: every change on the other logins is written, now and after a restart', async () => {
    await writeFile(path.join(daemon.home, 'config/logins/z.yaml'), `${CLEAN}harness: [this is not\n`);
    await writeFile(path.join(daemon.home, 'config/runtimes/z-one.yaml'), `login: z\nprofile: ${PROFILE}\n`);
    const seen = await eventually(
      async () => (await file('logins/z.yaml')).json?.state as string | undefined,
      state => state === 'invalid',
    );
    expect(seen).toBe('invalid');

    await applied({
      kind: 'runtime.put',
      name: 'y-two',
      credential: 'y',
      profile: PROFILE,
      create: true,
      addAnother: true,
    });
    await applied({ kind: 'runtime.remove', name: 'x-two' });
    await daemon.restart();
    await applied({ kind: 'runtime.rename', name: 'y-one', to: 'y-renamed' });

    expect(await names()).not.toContain('z-one');
    expect(await names()).toEqual(expect.arrayContaining(['x-one', 'y-renamed', 'y-two']));
  });
});

/**
 * THE ADDRESS THAT WAITS REACHES NOTHING. Login X's file is edited so it names ANOTHER address for its key, and the edit waits
 * for the owner (held) or does not check (broken). Until the owner's yes (or the fix) every wrapper, home and settings file on
 * disk holds the OLD address and the new one is nowhere, whatever is added, renamed or published meanwhile, and after a restart;
 * after the yes the new one arrives. The file itself (config/) and the kernel's own record are not a reader of the address.
 */
const OLD = 'old.example.test';
const NEW = 'new.example.test';
const WITH_ADDRESS = (host: string): string =>
  `store: environment\nharness: claude-code\nenv:\n  ANTHROPIC_BASE_URL: https://${host}\n  SYNTHETIC_ONE: fixture-one\n`;

/** Every file on the machine, outside its config folder and the kernel's record, that holds `needle`: relative paths. */
const holding = async (needle: string): Promise<string[]> => {
  const found: string[] = [];
  for (const relative of new Bun.Glob('**/*').scanSync({ cwd: daemon.home, onlyFiles: true, dot: true })) {
    if (relative.startsWith('config/') || relative.startsWith('state/kernel/') || relative.startsWith('logs/'))
      continue;
    const text = await readFile(path.join(daemon.home, relative), 'utf8').catch(() => '');
    if (text.includes(needle)) found.push(relative);
  }
  return found.toSorted();
};

const confirmX = async (): Promise<void> => {
  const status = await daemon.call('GET', '/v1/config/status');
  const held = ((status.json?.pending ?? []) as { path: string; etag: string }[]).find(
    item => item.path === 'logins/x.yaml',
  );
  expect(held, status.text).toBeDefined();
  const done = await daemon.call('POST', '/v1/config/confirm', { path: held?.path, etag: held?.etag });
  expect(done.status, done.text).toBe(200);
};

describe.each(['held', 'broken'] as const)('login X names another address and the edit is %s', how => {
  beforeEach(async () => {
    await put('logins/x.yaml', WITH_ADDRESS(OLD));
    await applied({ kind: 'runtime.rename', name: 'x-two', to: 'x-also' });
    expect(await holding(OLD), 'the old address must be read by something for this row to mean anything').not.toEqual(
      [],
    );
  });

  it('adds, renames and publishes runtimes on X, restarts once: the new address is on no disk, the old one still is', async () => {
    const edit =
      how === 'held' ? `${WITH_ADDRESS(NEW)}allowAutoMove: true\n` : `${WITH_ADDRESS(NEW)}harness: [this is not\n`;
    await writeFile(path.join(daemon.home, 'config/logins/x.yaml'), edit);
    const seen = await eventually(
      async () => (await file('logins/x.yaml')).json?.state as string | undefined,
      state => state === BAD[how].state,
    );
    expect(seen).toBe(BAD[how].state);

    await applied({
      kind: 'runtime.put',
      name: 'x-three',
      credential: 'x',
      profile: PROFILE,
      create: true,
      addAnother: true,
    });
    await applied({ kind: 'runtime.rename', name: 'x-one', to: 'x-renamed' });
    await daemon.restart();
    await applied({
      kind: 'runtime.put',
      name: 'x-four',
      credential: 'x',
      profile: PROFILE,
      create: true,
      addAnother: true,
    });

    expect(await holding(NEW)).toEqual([]);
    expect(await holding(OLD)).not.toEqual([]);
  });

  it('after the owner’s yes (or the fix) the new address arrives, and only then', async () => {
    if (how === 'held') {
      await writeFile(path.join(daemon.home, 'config/logins/x.yaml'), `${WITH_ADDRESS(NEW)}allowAutoMove: true\n`);
      await eventually(
        async () => (await file('logins/x.yaml')).json?.state as string | undefined,
        state => state === 'pending',
      );
      await applied({ kind: 'runtime.rename', name: 'x-one', to: 'x-renamed' });
      expect(await holding(NEW)).toEqual([]);
      await confirmX();
    } else {
      await writeFile(path.join(daemon.home, 'config/logins/x.yaml'), `${WITH_ADDRESS(NEW)}harness: [this is not\n`);
      await eventually(
        async () => (await file('logins/x.yaml')).json?.state as string | undefined,
        state => state === 'invalid',
      );
      await applied({ kind: 'runtime.rename', name: 'x-one', to: 'x-renamed' });
      expect(await holding(NEW)).toEqual([]);
      await put('logins/x.yaml', WITH_ADDRESS(NEW));
    }

    await applied({
      kind: 'runtime.put',
      name: 'x-three',
      credential: 'x',
      profile: PROFILE,
      create: true,
      addAnother: true,
    });

    expect(await holding(NEW)).not.toEqual([]);
  });
});

describe('a raw secret in the version in effect', () => {
  // A write that holds a raw-looking value is refused, and so is a hand edit of one, so no version in effect can hold one: the
  // value stays in the file the person wrote and reaches no wrapper, home or settings file, and nothing else is stopped.
  const RAW = `${'sk-ant-api03-'}${'A'.repeat(50)}`;

  it('cannot be put in effect: the file does not check, other changes are written, the value is on no disk but its own file', async () => {
    await writeFile(path.join(daemon.home, 'config/logins/x.yaml'), `${CLEAN}  SYNTHETIC_TWO: ${RAW}\n`);
    const seen = await eventually(
      async () => (await file('logins/x.yaml')).json?.state as string | undefined,
      state => state === 'invalid',
    );
    expect(seen).toBe('invalid');

    await applied({
      kind: 'runtime.put',
      name: 'y-two',
      credential: 'y',
      profile: PROFILE,
      create: true,
      addAnother: true,
    });
    await applied({ kind: 'runtime.remove', name: 'x-two' });
    await daemon.restart();
    await applied({ kind: 'runtime.rename', name: 'y-one', to: 'y-renamed' });

    expect(await holding(RAW)).toEqual([]);
  });
});
