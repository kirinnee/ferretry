import { afterEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rename,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { FencedPath, FerretId, WorkFolders } from '@ferretry/kernel/contract';
import { nodeFs, rootsPortFor } from '@ferretry/kernel/host';
import { err, ok } from '@ferretry/std';
import { platformRootPinner } from '../../../../../../kernel/host/adapters/pinned/index.ts';
import { PinRegistry } from '../../../../../../kernel/host/pins.ts';
import {
  KernelSessionFileWriter,
  KernelSessionRootPinner,
} from '../../../../../daemon/adapters/session/filesystem/index.ts';
import { SaveLocks, type SaveHooks, SessionFilesystem } from '../../../../../daemon/lib/session/filesystem/index.ts';
import { FakeSessionGit } from '../../../../unit/daemon/session/filesystem/support.ts';

/**
 * A person's SAVE on a REAL disk, through the kernel's real pin and its real atomic write (no fake root): what a link,
 * a second name, the state home and two saves at once do to a file that must not change. Git's answers are scripted
 * (nothing ignored); everything else is the kernel's.
 */
const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

const sha = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
const OLD = 'one\ntwo\n';
const SECRET_FILE = 'token-fixture\n';

/** `<parent>` is the ferret's work folder and also holds the state home `<parent>/.ferretry`. */
async function layout() {
  const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-save-real-`));
  parents.push(parent);
  const home = `${parent}/.ferretry`;
  await mkdir(home, { recursive: true });
  await writeFile(`${home}/api-token`, SECRET_FILE);
  await writeFile(`${parent}/a.txt`, OLD);
  await writeFile(`${parent}/victim.txt`, 'victim\n');
  await mkdir(`${parent}/src`);
  await writeFile(`${parent}/src/config`, 'src config\n');
  await mkdir(`${parent}/.git`);
  await writeFile(`${parent}/.git/config`, '[core]\n');
  const work: WorkFolders = {
    folderOf: () => parent as FencedPath,
    check: (_ferret, path) => (path.startsWith(parent) ? ok(path as FencedPath) : err('outside')),
  };
  const roots = rootsPortFor(
    nodeFs(() => 'r'),
    { home, plugin: 'ferrets', worktrees: `${home}-worktrees` },
    ['work'],
    () => work,
    { privateFiles: ['api-token'], pins: new PinRegistry(() => platformRootPinner()) },
  );
  const root = roots.root('work', { ferret: 'F1' as FerretId });
  const filesystem = new SessionFilesystem(
    new KernelSessionRootPinner(root),
    new FakeSessionGit(),
    undefined,
    undefined,
    new KernelSessionFileWriter(root),
  );
  const locks = new SaveLocks();
  const save = async (path: string, content: string, version: string, hooks: Partial<SaveHooks> = {}) =>
    await filesystem.saveFile(parent, path, { content, version }, { locks, holdsValue: async () => false, ...hooks });
  return { parent, home, save, writer: new KernelSessionFileWriter(root) };
}

/** What a save came to: its version, or the refusal's code. */
const outcome = async (work: Promise<string>): Promise<string> =>
  await work.catch((error: { code?: string }) => `refused:${error.code ?? 'unknown'}`);
const text = async (path: string): Promise<string> => await readFile(path, 'utf8');

describe('SAVE on a real disk', () => {
  test('replaces the text exactly, keeps the file mode, and leaves no temp file behind', async () => {
    const { parent, save } = await layout();
    await chmod(`${parent}/a.txt`, 0o750);
    const sent = '\uFEFFone\r\nTWO';

    expect(await save('a.txt', sent, sha(OLD))).toBe(sha(sent));

    expect(await text(`${parent}/a.txt`)).toBe(sent);
    expect((await stat(`${parent}/a.txt`)).mode & 0o777).toBe(0o750);
    expect((await readdir(parent)).filter(name => name.endsWith('.tmp'))).toEqual([]);
  });

  test('a repeat of the same save writes nothing and answers the same version', async () => {
    const { parent, save } = await layout();
    await save('a.txt', 'new\n', sha(OLD));
    const before = (await stat(`${parent}/a.txt`)).ino;
    expect(await save('a.txt', 'new\n', sha(OLD))).toBe(sha('new\n'));
    expect((await stat(`${parent}/a.txt`)).ino).toBe(before);
  });

  test('a link at the name is refused and its target is untouched', async () => {
    const { parent, save } = await layout();
    await rm(`${parent}/a.txt`);
    await symlink(`${parent}/victim.txt`, `${parent}/a.txt`);
    expect(await outcome(save('a.txt', 'x', sha(OLD)))).toMatch(/^refused:/);
    expect(await text(`${parent}/victim.txt`)).toBe('victim\n');
  });

  test('a name swapped for a link while the save is deciding changes nothing but is said as changed', async () => {
    const { parent, save } = await layout();
    const swap = async () => {
      await rm(`${parent}/a.txt`);
      await symlink(`${parent}/victim.txt`, `${parent}/a.txt`);
    };
    expect(await outcome(save('a.txt', 'x', sha(OLD), { beforeWrite: swap }))).toBe('refused:changed');
    expect(await text(`${parent}/victim.txt`)).toBe('victim\n');
  });

  test('the kernel write alone never goes through a link, nor makes a file', async () => {
    const { parent, writer } = await layout();
    await symlink(`${parent}/victim.txt`, `${parent}/linked.txt`);
    const bytes = new TextEncoder().encode('x');
    for (const name of ['linked.txt', 'missing.txt']) await expect(writer.replace(name, bytes)).rejects.toBeDefined();
    expect(await text(`${parent}/victim.txt`)).toBe('victim\n');
    expect((await readdir(parent)).includes('missing.txt')).toBe(false);
  });

  test('a ferret writing between the early look and the rename is 409, and its text survives, with no temp file left', async () => {
    const { parent, save } = await layout();
    const ferret = async () => {
      await writeFile(`${parent}/a.txt`, 'the ferret wrote this\n');
    };
    expect(await outcome(save('a.txt', 'mine\n', sha(OLD), { afterEarlyLook: ferret }))).toBe('refused:changed');
    expect(await text(`${parent}/a.txt`)).toBe('the ferret wrote this\n');
    expect((await readdir(parent)).filter(name => name.endsWith('.tmp'))).toEqual([]);
  });

  // A ferret that only REWROTE the file (in place, or by a rename over the name) between the first checks must make the save say
  // "changed" (409), never "not found": the page reads "not found" as a deletion. Nothing is written either way.
  for (const [how, rewrite] of [
    [
      'in place',
      async (parent: string) => {
        await writeFile(`${parent}/a.txt`, 'the ferret wrote this\n');
      },
    ],
    [
      'by a rename over the name',
      async (parent: string) => {
        await writeFile(`${parent}/.ferret-tmp`, 'the ferret wrote this\n');
        await rename(`${parent}/.ferret-tmp`, `${parent}/a.txt`);
      },
    ],
  ] as const)
    test(`a ferret rewriting the file ${how} after the first checks is 409 changed, not "not found", and its text survives`, async () => {
      const { parent, save } = await layout();
      const hooks = { afterValidation: async () => await rewrite(parent) };
      expect(await outcome(save('a.txt', 'mine\n', sha(OLD), hooks))).toBe('refused:changed');
      expect(await text(`${parent}/a.txt`)).toBe('the ferret wrote this\n');
    });

  test('a file deleted after the first checks stays "not found", and nothing is made', async () => {
    const { parent, save } = await layout();
    const hooks = { afterValidation: async () => await rm(`${parent}/a.txt`) };
    expect(await outcome(save('a.txt', 'mine\n', sha(OLD), hooks))).toBe('refused:not_found');
    expect((await readdir(parent)).includes('a.txt')).toBe(false);
  });

  test('a folder swapped for a link to .git between the early look and the rename writes nothing into .git', async () => {
    const { parent, save } = await layout();
    const swap = async () => {
      await rm(`${parent}/src`, { recursive: true });
      await symlink(`${parent}/.git`, `${parent}/src`);
    };
    expect(await outcome(save('src/config', 'x\n', sha('src config\n'), { afterEarlyLook: swap }))).toBe(
      'refused:changed',
    );
    expect(await text(`${parent}/.git/config`)).toBe('[core]\n');
    expect(await readdir(`${parent}/.git`)).toEqual(['config']);
  });

  test('a file with a second name is refused, and neither name changes', async () => {
    const { parent, save } = await layout();
    await link(`${parent}/a.txt`, `${parent}/other.txt`);
    expect(await outcome(save('a.txt', 'x', sha(OLD)))).toBe('refused:denied');
    expect([await text(`${parent}/a.txt`), await text(`${parent}/other.txt`)]).toEqual([OLD, OLD]);
  });

  test('the state home is never reached: not by its name, not through a hard link to its file', async () => {
    const { parent, home, save } = await layout();
    await link(`${home}/api-token`, `${parent}/leak.txt`);
    expect(await outcome(save('.ferretry/api-token', 'x', sha(SECRET_FILE)))).toBe('refused:denied');
    expect(await outcome(save('leak.txt', 'x', sha(SECRET_FILE)))).toBe('refused:denied');
    expect(await text(`${home}/api-token`)).toBe(SECRET_FILE);
  });

  test('two saves from one version at once: exactly one lands, the other is refused as changed', async () => {
    const { parent, save } = await layout();
    const results = await Promise.all([
      outcome(save('a.txt', 'first\n', sha(OLD))),
      outcome(save('a.txt', 'second\n', sha(OLD))),
    ]);
    expect(results.filter(result => result === 'refused:changed').length).toBe(1);
    const landed = results.find(result => result !== 'refused:changed');
    expect([sha('first\n'), sha('second\n')]).toContain(landed ?? '');
    expect(sha(await text(`${parent}/a.txt`))).toBe(landed ?? '');
  });
});

describe('the kernel file writer says the root’s refusals in the viewer’s words', () => {
  const rootError = (refusal: string): Error =>
    Object.assign(new Error(`root refused: ${refusal}`), { name: 'RootError', refusal });
  const writerOver = (failure?: Error, resolves = true) =>
    new KernelSessionFileWriter({
      resolve: path => (resolves ? ok(path as FencedPath) : err('outside')),
      writeBytes: async () => {
        if (failure !== undefined) throw failure;
      },
    });
  const bytes = new Uint8Array([1]);
  const codeOf = async (writer: KernelSessionFileWriter): Promise<string> =>
    await writer.replace('a.txt', bytes).then(
      () => 'written',
      (error: { code?: string }) => error.code ?? 'unknown',
    );

  test('each refusal word becomes one code, and one it does not know is raised as it is', async () => {
    const expected: readonly [string, string][] = [
      ['outside', 'not_found'],
      ['link_escape', 'not_a_file'],
      ['device_file', 'not_a_file'],
      ['changed', 'changed'],
      ['fenced', 'denied'],
      ['hard_link', 'denied'],
    ];
    for (const [refusal, code] of expected)
      expect([refusal, await codeOf(writerOver(rootError(refusal)))]).toEqual([refusal, code]);
    const unknown = new Error('disk on fire');
    await expect(writerOver(unknown).replace('a.txt', bytes)).rejects.toBe(unknown);
    expect(await codeOf(writerOver())).toBe('written');
    expect(await codeOf(writerOver(undefined, false))).toBe('escapes_root');
  });
});
