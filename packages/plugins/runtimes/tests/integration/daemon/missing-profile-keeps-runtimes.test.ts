import { afterEach, beforeEach, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type FreshDaemon, startFreshDaemon } from '../../support/fresh-daemon.ts';

setDefaultTimeout(300_000);

/**
 * ONE RUNTIME ON A PROFILE THAT IS NOT THERE STOPS NOTHING ELSE. A REAL `fyd` on a bare machine, invented names.
 *
 * A profile file is deleted by hand (or by the Delete button before it said what it would do) while a runtime still names it.
 * Measured on the live build: the whole reading threw "the runtimes, profiles and model sets on this machine do not fit
 * together", Settings › Runtimes and › Profiles showed only that error, and NO runtime could be added or changed.
 *
 * Now that one runtime is SET ASIDE, said in one plain sentence, and it can be given another profile or removed there; every
 * other runtime is listed, added, changed, renamed, switched off and on and removed as always. It never starts on another
 * profile, no change writes its file but the owner's own, and a change that would SAVE a runtime on a missing profile is still
 * refused.
 */
let daemon: FreshDaemon;

const PROFILE = 'claude-starter';
const SENTENCE = 'Its profile tidy does not exist any more. Pick another profile.';
const TIDY = 'contents:\n  - modelSets/tidy\n';
const TIDY_SET = 'models:\n  - claude-sonnet-5-5\ndefault: claude-sonnet-5-5\n';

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
type Row = { readonly name: string; readonly launch: { readonly available: boolean; readonly reason?: string } };
const rows = async (): Promise<readonly Row[]> => {
  const listed = await daemon.call('GET', '/v1/runtimes');
  expect(listed.status, listed.text).toBe(200);
  return listed.json.runtimes as Row[];
};
const names = async (): Promise<string[]> =>
  (await rows())
    .map(row => row.name)
    .filter(name => /^r-/u.test(name))
    .toSorted();
const onDisk = async (file: string): Promise<string> => await readFile(path.join(daemon.home, 'config', file), 'utf8');
const eventually = async <T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> => {
  const deadline = Date.now() + 30_000;
  let value = await read();
  while (!done(value) && Date.now() < deadline) {
    await Bun.sleep(250);
    value = await read();
  }
  return value;
};

/** The daemon has SEEN the file go (its watcher moved), whatever the machine then makes of it. */
const goneFromTheMachine = async (route: string): Promise<void> => {
  const seen = await eventually(
    async () => (await daemon.call('GET', `/v1/config/file?path=${encodeURIComponent(route)}`)).json,
    answer => answer?.state === 'absent' || answer?.exists === false,
  );
  expect(seen?.state === 'absent' || seen?.exists === false, JSON.stringify(seen)).toBe(true);
  await Bun.sleep(500);
};

/** `r-bad` is on profile tidy, which is then deleted by hand; `r-ok` is on an ordinary profile. */
beforeEach(async () => {
  daemon = await startFreshDaemon({ signedInToClaude: true });
  await applied({ kind: 'setup.import', include: ['claude-code'] });
  await put('model-sets/tidy.yaml', TIDY_SET);
  await put('profiles/tidy.yaml', TIDY);
  await applied({ kind: 'runtime.put', name: 'r-ok', credential: 'claude-you', profile: PROFILE, create: true, addAnother: true });
  await applied({ kind: 'runtime.put', name: 'r-bad', credential: 'claude-you', profile: 'tidy', create: true, addAnother: true });
  await rm(path.join(daemon.home, 'config/profiles/tidy.yaml'));
  await goneFromTheMachine('profiles/tidy.yaml');
});
afterEach(async () => {
  await daemon?.stop();
});

describe('a runtime on a profile that does not exist any more', () => {
  it('stays in Settings › Runtimes, set aside, with one plain sentence; the others are listed as always', async () => {
    const listed = await rows();

    expect(listed.map(row => row.name)).toEqual(expect.arrayContaining(['r-bad', 'r-ok']));
    const bad = listed.find(row => row.name === 'r-bad') as Row;
    expect(bad.launch).toEqual({ available: false, reason: SENTENCE });
    expect((listed.find(row => row.name === 'r-ok') as Row).launch.reason ?? '').not.toContain('does not exist');
  });

  it('every other change is written: add, rename, switch off and on, change another runtime, and a profile of its own', async () => {
    await applied({ kind: 'runtime.put', name: 'r-new', credential: 'claude-you', profile: PROFILE, create: true, addAnother: true });
    await applied({ kind: 'runtime.rename', name: 'r-ok', to: 'r-renamed' });
    await applied({ kind: 'runtime.disable', name: 'r-renamed' });
    await applied({ kind: 'runtime.enable', name: 'r-renamed' });
    await applied({ kind: 'profile.put', name: 'other', layers: ['modelSets/tidy'], create: true });

    expect(await names()).toEqual(['r-bad', 'r-new', 'r-renamed']);
    // The set-aside runtime's own file is untouched by all of it.
    expect(await onDisk('runtimes/r-bad.yaml')).toContain('profile: tidy');
  });

  it('it is given another profile on the page’s own picker, and then it is an ordinary runtime', async () => {
    await applied({ kind: 'runtime.put', name: 'r-bad', credential: 'claude-you', profile: PROFILE, create: false, addAnother: true });

    expect(await onDisk('runtimes/r-bad.yaml')).toContain(`profile: ${PROFILE}`);
    const bad = (await rows()).find(row => row.name === 'r-bad') as Row;
    expect(bad.launch.reason ?? '').not.toContain('does not exist');
  });

  it('it can be removed, and nothing else goes with it', async () => {
    await applied({ kind: 'runtime.remove', name: 'r-bad' });

    expect(await names()).toEqual(['r-ok']);
  });

  it('a change that would SAVE a second runtime on the missing profile is still refused, and writes nothing', async () => {
    const done = await apply({ kind: 'runtime.put', name: 'r-two', credential: 'claude-you', profile: 'tidy', create: true, addAnother: true });

    expect(done.status, done.text).toBeGreaterThanOrEqual(400);
    expect(await names()).toEqual(['r-bad', 'r-ok']);
  });

  it('after a restart with the file still gone it is the same: set aside, the rest writable, nothing moved to another profile', async () => {
    await daemon.restart();
    const bad = await eventually(
      async () => (await rows()).find(row => row.name === 'r-bad'),
      row => row !== undefined,
    );
    expect(bad?.launch).toEqual({ available: false, reason: SENTENCE });

    await applied({ kind: 'runtime.put', name: 'r-new', credential: 'claude-you', profile: PROFILE, create: true, addAnother: true });

    expect(await onDisk('runtimes/r-bad.yaml')).toContain('profile: tidy');
    expect(await names()).toEqual(['r-bad', 'r-new', 'r-ok']);
  });

  it('its wrapper stays where it was: setting it aside removes nothing of it', async () => {
    const wrappers = (): string[] => [...new Bun.Glob('**/bin/r-bad').scanSync({ cwd: daemon.home, onlyFiles: true })];
    const before = wrappers();
    expect(before.length).toBeGreaterThan(0);

    await applied({ kind: 'runtime.put', name: 'r-new', credential: 'claude-you', profile: PROFILE, create: true, addAnother: true });

    expect(wrappers()).toEqual(before);
    for (const wrapper of before) expect((await readFile(path.join(daemon.home, wrapper), 'utf8')).length).toBeGreaterThan(0);
  });
});

describe('a profile that names a base or a model set that is not there', () => {
  it.each([
    ['a base profile', 'contents:\n  - profile/gone-base\n', 'gone-base'],
    ['a model set', 'contents:\n  - modelSets/gone-set\n', 'gone-set'],
  ])('%s: the runtimes on it are set aside, in words, and the rest of the machine goes on', async (_what, text, word) => {
    await put('profiles/tidy.yaml', text);
    await rm(path.join(daemon.home, 'config/model-sets/tidy.yaml'));
    const bad = await eventually(
      async () => (await daemon.call('GET', '/v1/runtimes')).json?.runtimes?.find((row: Row) => row.name === 'r-bad') as Row | undefined,
      row => row?.launch.available === false && (row.launch.reason ?? '').includes(word),
    );
    expect(bad?.launch.reason).toContain('Pick another profile.');

    await applied({ kind: 'runtime.put', name: 'r-new', credential: 'claude-you', profile: PROFILE, create: true, addAnother: true });
    expect(await names()).toEqual(['r-bad', 'r-new', 'r-ok']);
    expect(await onDisk('profiles/tidy.yaml')).toBe(text);
  });
});
