/** The adapters' edges that a booted daemon does not reach: the config writer's other answers, a package store that was tampered with, and a package folder on a real disk. */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { chmod, readlink, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ConfigWriteOutcome, StateFileDef } from '@ferretry/kernel/contract';
import { DiskPackageFolder } from '../../cli/adapters/disk-package-folder.ts';
import { installLines, TOOLS_PACKAGES_STATE, TOOLS_SKILLS_STATE } from '../../contract/index.ts';
import { ConfigInstallFiles } from '../../daemon/adapters/config-install-files.ts';
import { NixFacts } from '../../daemon/adapters/nix-facts.ts';
import { lockedReference, MAX_CONCURRENT_BUILDS, NixPrograms } from '../../daemon/adapters/nix-programs.ts';
import { RootShimFolders } from '../../daemon/adapters/root-shims.ts';
import { StatePackageFiles } from '../../daemon/adapters/state-package-files.ts';
import { StubAsksV2Store, sampleRaise } from '@ferretry/core-asks/contract/v2/testing';
import { AsksNeeds, AsksOpenNeeds } from '../../daemon/adapters/asks-needs.ts';
import type { ToolsRefused } from '../../daemon/lib/ports.ts';
import { runToolCommand, type ToolRunDeps } from '../../daemon/lib/run-command.ts';
import { projectFlakes } from '../../contract/index.ts';
import { MAX_WHY } from '@ferretry/core-asks/contract/v2';
import { installApproval } from '../../daemon/lib/need-install.ts';
import { needKey } from '../../daemon/lib/need-key.ts';
import { manifest, NOW, skill } from '../unit/support.ts';

/** Only Nix is doubled: output checks and GC-root replacement use the real filesystem and shell. */
const programsOf = (...[spawn, kept]: ConstructorParameters<typeof NixPrograms>): NixPrograms =>
  new NixPrograms(
    {
      run: async (program, args, options) => {
        if (program === 'nix' && !args.includes('--offline')) return await spawn.run(program, args, options);
        // The fixture store is a temporary directory, so its Nix stand-in roots the already-present path with ln.
        const command =
          program === 'nix' ? ['ln', '-sfn', args.at(-1) as string, args[3] as string] : [program, ...args];
        const child = Bun.spawn(command, { stdout: 'pipe', stderr: 'pipe' });
        const [stdout, stderr, exitCode] = await Promise.all([
          new Response(child.stdout).text(),
          new Response(child.stderr).text(),
          child.exited,
        ]);
        return { stdout, stderr, exitCode, signal: null };
      },
    },
    kept,
  );

let store: string;
beforeEach(async () => {
  store = await mkdtemp(join(tmpdir(), 'tools-outputs-'));
  for (const out of ['abc-aws', 'late', 'ok', 'old', 'new', 'p1', 'p2', 'p3', 'p4', 'p5', 'x', 'x-jq', 'old-jq']) {
    await mkdir(join(store, out, 'bin'), { recursive: true });
    for (const command of ['aws', 'aws-time-left', 'x', 'jq']) {
      const path = join(store, out, 'bin', command);
      await writeFile(path, '#!/bin/sh\nexit 0\n');
      await chmod(path, 0o755);
    }
  }
  await mkdir(join(store, 'builds/k'), { recursive: true });
});
afterEach(async () => await rm(store, { recursive: true, force: true }));

describe('quiet recovery of a lost output root', () => {
  test.each([
    [false, false],
    [false, true],
    [true, false],
    [true, true],
  ])(
    'a quiet rebuild keeps the primary executable for the next foreground run (previous=%s, retry=%s)',
    async (previous, retry) => {
      const pkg = manifest({ bin: 'aws2', flake: { ...manifest().flake, ref: 'nixpkgs#awscli2' } });
      const entry = {
        installs: { work: { secrets: {}, signIn: 'ok' as const, addedAt: NOW } },
        ...(previous ? { pin: { rev: 'a'.repeat(40), lock: pkg.flake.lock, version: 'new' }, previous: {} } : {}),
      };
      const flakes = projectFlakes(pkg, entry);
      const flake = flakes.before ?? flakes.current;
      const helperOnly = join(store, 'helper-only');
      const both = join(store, 'both');
      const recorded: string[] = [];
      let builds = 0;
      const programs = programsOf(
        {
          run: async (_program, args) => {
            if (previous && args.at(-1) === lockedReference(flakes.current.ref, flakes.current.lock))
              return { exitCode: 1, signal: null, stdout: '', stderr: 'new version unavailable' };
            builds += 1;
            if (retry && builds === 2)
              return { exitCode: 1, signal: null, stdout: '', stderr: 'temporary build failure' };
            // The first output has the check helper only; the second has the package's primary program too.
            for (const [out, names] of [
              [helperOnly, ['aws-time-left']],
              [both, ['aws2', 'aws-time-left']],
            ] as const) {
              await mkdir(join(out, 'bin'), { recursive: true });
              for (const name of names) {
                await writeFile(join(out, 'bin', name), '#!/bin/sh\necho 3600\n');
                await chmod(join(out, 'bin', name), 0o755);
              }
            }
            return { exitCode: 0, signal: null, stdout: `${helperOnly}\n${both}\n`, stderr: '' };
          },
        },
        {
          link: async () => join(store, 'builds/k/out'),
          built: async (_flake, out) => {
            recorded.push(out);
          },
          forgotten: () => {},
        },
      );
      const settled = async (state: 'ready' | 'failed' = 'ready') => {
        for (let tries = 0; tries < 1_000 && programs.building().some(build => build.ref === flake.ref); tries += 1)
          await new Promise(resolve => setTimeout(resolve, 5));
        expect(programs.state(flake).state).toBe(state);
      };
      programs.prepare(flake, 'aws2');
      await settled();
      const deps: ToolRunDeps = {
        packages: { read: async () => ({ package: pkg, skillFiles: 1 }) },
        installs: { all: () => new Map([['project', { tools: { aws: entry } }]]) },
        programs,
        environment: async () => ({ ok: true as const, env: { names: [] } as never }),
        spawn: {
          run: async (program: string, args: readonly string[]) => {
            const child = Bun.spawn([program, ...args], { stdout: 'pipe', stderr: 'pipe' });
            const [stdout, stderr, exitCode] = await Promise.all([
              new Response(child.stdout).text(),
              new Response(child.stderr).text(),
              child.exited,
            ]);
            return { stdout, stderr, exitCode, signal: null };
          },
        },
        permit: () => () => {},
        mask: async (text: string) => text,
        log: () => {},
      };
      const check = () =>
        runToolCommand(deps, {
          project: 'project',
          tool: 'aws',
          install: 'work',
          argv: ['aws-time-left'],
          quiet: true,
        });
      expect(await check()).toMatchObject({ ran: true, exitCode: 0 });
      await rm(both, { recursive: true });
      expect(await check()).toMatchObject({ ran: false });
      expect(programs.state(flake).state).toBe('unknown');
      expect(await check()).toMatchObject({ ran: false });
      if (retry) {
        await settled('failed');
        expect(await check()).toMatchObject({ ran: false });
      }
      await settled();
      expect(recorded).toEqual([both, both]);
      expect(builds).toBe(retry ? 3 : 2);
      expect(await readlink(join(store, 'builds/k/out'))).toBe(both);
      expect(await check()).toMatchObject({ ran: true, exitCode: 0 });
      expect(
        await runToolCommand(deps, {
          project: 'project',
          tool: 'aws',
          install: 'work',
          argv: ['aws2'],
        }),
      ).toMatchObject({ ran: true, exitCode: 0 });
    },
  );

  test.each([false, true])('only an absent output root is forgotten (%s)', async missing => {
    const subject = programsOf({
      run: async () => {
        throw new Error('no build expected');
      },
    });
    const flake = manifest().flake;
    const out = join(store, 'abc-aws');
    subject.restore(flake, out);
    // A helper missing from an otherwise present root leaves the ready build alone.
    await rm(join(out, 'bin/aws-time-left'));
    if (missing) await rm(out, { recursive: true });
    expect(await subject.forgetMissing(flake)).toBe(missing);
    expect(subject.state(flake).state).toBe(missing ? 'unknown' : 'ready');
  });

  test('an unknown or failed slot and an unreadable root are not invalidated', async () => {
    const subject = new NixPrograms({
      run: async () => {
        throw new Error('unavailable');
      },
    });
    const flake = manifest().flake;
    expect(await subject.forgetMissing(flake)).toBe(false);
    subject.restore(flake, join(store, 'abc-aws'));
    expect(await subject.forgetMissing(flake)).toBe(false);
    expect(subject.state(flake).state).toBe('ready');
  });

  test('a newer slot installed while the root is checked is never invalidated', async () => {
    const flake = manifest().flake;
    const subject = new NixPrograms({
      run: async () => {
        subject.restore(flake, join(store, 'new'));
        return { exitCode: 0, signal: null, stdout: '', stderr: '' };
      },
    });
    subject.restore(flake, join(store, 'old'));
    expect(await subject.forgetMissing(flake)).toBe(false);
    expect(subject.locate(flake, 'aws')).toEqual({ ok: true, path: join(store, 'new/bin/aws') });
  });
});

const watchers: (() => void)[] = [];
const configWith = (outcome: ConfigWriteOutcome) =>
  new ConfigInstallFiles({
    collection: () => new Map(),
    etag: async () => 'absent',
    fileState: (_def: unknown, name?: string) =>
      name === 'held-one'
        ? { state: 'held' as const, inEffect: true, sentences: [] }
        : { state: 'valid' as const, inEffect: true, sentences: [] },
    writeAsCaller: async () => outcome,
    remove: async () => outcome,
    watch: (_def: unknown, listener: () => void) => {
      watchers.push(listener);
      return () => void watchers.splice(watchers.indexOf(listener), 1);
    },
  });

describe('the install files through the config writer', () => {
  test('a write the kernel did not put into effect is a sentence with a status, never a value', async () => {
    const refusal = async (
      outcome: ConfigWriteOutcome,
      file: Parameters<ConfigInstallFiles['write']>[1] = { tools: {} },
    ) =>
      (await configWith(outcome)
        .write('p', file, 'absent')
        .catch((error: unknown) => error)) as ToolsRefused;
    expect(await refusal({ kind: 'conflict' })).toMatchObject({
      status: 409,
      message: expect.stringContaining('changed while this ran'),
    });
    expect(
      await refusal({ kind: 'refused', reason: 'schema', issues: [{ path: 'tools.aws', message: 'is not usable' }] }),
    ).toMatchObject({
      status: 400,
      message: expect.stringContaining('tools.aws is not usable'),
    });
    expect((await refusal({ kind: 'refused', reason: 'yaml', issues: [] }, undefined)).message).toBe(
      'the project’s tools file was refused',
    );
    const written = configWith({ kind: 'written', etag: 'e', loosened: [] });
    expect(await written.write('p', { tools: {} }, 'absent')).toEqual({ kind: 'written' });
    expect(await written.write('p', undefined, 'e')).toEqual({ kind: 'written' });
    expect(written.held('p')).toBe(false);
    expect(written.held('held-one')).toBe(true);
    expect(await configWith({ kind: 'conflict' }).etag('p')).toBe('absent');
    // A change of a project's file reaches a listener until it is cancelled.
    const heard: number[] = [];
    const stop = written.onChange(() => void heard.push(1));
    for (const listener of [...watchers]) listener();
    stop();
    for (const listener of [...watchers]) listener();
    expect(heard).toHaveLength(1);
  });

  test('a write the kernel holds for the owner is an answer that says so, for a write and for a removal', async () => {
    const held = configWith({ kind: 'held', etag: 'e', id: 'h', sentences: ['names a secret'] });
    for (const file of [{ tools: {} }, undefined])
      expect(await held.write('p', file, 'absent')).toEqual({
        kind: 'held',
        sentence: 'the change waits for the owner to confirm it (names a secret)',
      });
    expect(configWith({ kind: 'conflict' }).all().size).toBe(0);
  });
});

/** A state folder in memory: names are `<state>/<name>`, folders exist while a file lies under them. */
function memoryState() {
  const files = new Map<string, string>();
  const key = (def: StateFileDef, name: string): string => `${def.name}/${name}`;
  return {
    files,
    port: {
      read: async (def: StateFileDef, name?: string) => ({
        ok: true as const,
        value: files.get(key(def, name as string)),
      }),
      write: async (def: StateFileDef, value: string, name?: string) => void files.set(key(def, name as string), value),
      remove: async (def: StateFileDef, name?: string) => void files.delete(key(def, name as string)),
      list: async (def: StateFileDef) => [
        ...new Set(
          [...files.keys()].filter(path => path.startsWith(`${def.name}/`)).map(path => path.split('/')[1] as string),
        ),
        'Not_A_Tool',
      ],
      stat: async (def: StateFileDef, name: string) =>
        [...files.keys()].some(path => path.startsWith(`${def.name}/${name}/`))
          ? { kind: 'directory' as const, modifiedMs: 0 }
          : undefined,
      removeEmptyDirectory: async () => {},
    },
  };
}

describe('the package store', () => {
  const build = () => {
    const state = memoryState();
    const shared: string[] = [];
    const store = new StatePackageFiles(
      state.port as never,
      {
        share: async (request: { name: string }) => {
          shared.push(request.name);
          return { shared: request.name } as never;
        },
      } as never,
    );
    return { state, store, shared };
  };

  test('a stored package reads back, lists, shares its skill and goes away whole', async () => {
    const { state, store, shared } = build();
    await store.put(manifest(), skill());
    expect(await store.read('aws')).toMatchObject({ package: { name: 'aws' }, skillFiles: 2 });
    expect(await store.list()).toEqual(['aws']);
    expect(await store.tree('aws')).toEqual({ shared: 'aws' } as never);
    expect(shared).toEqual(['aws']);
    await store.remove('aws');
    expect(await store.read('aws')).toBeUndefined();
    expect(await store.tree('aws')).toBeUndefined();
    expect([...state.files.keys()]).toEqual([]);
    expect(await store.read('Not_A_Tool')).toBeUndefined();
    expect(await store.tree('Not_A_Tool')).toBeUndefined();
    await store.remove('Not_A_Tool');
  });

  test('the stored skill reads back file by file, and a file that is gone or a name that is no tool reads as nothing', async () => {
    const { state, store } = build();
    await store.put(manifest(), skill());
    expect(await store.skill('aws')).toEqual(skill());
    state.files.delete(`${TOOLS_SKILLS_STATE.name}/aws/references/profiles.md`);
    expect(await store.skill('aws')).toEqual(skill().slice(0, 1));
    expect(await store.skill('Not_A_Tool')).toEqual([]);
    state.port.read = (async () => {
      throw new Error('io');
    }) as never;
    expect(await store.skill('aws')).toEqual([]);
  });

  test('a manifest that was damaged, renamed, or written by hand reads as nothing', async () => {
    const { state, store } = build();
    await store.put(manifest(), skill());
    state.files.set(`${TOOLS_PACKAGES_STATE.name}/aws/package.json`, '{ not json');
    expect(await store.read('aws')).toBeUndefined();
    state.files.set(`${TOOLS_PACKAGES_STATE.name}/aws/package.json`, JSON.stringify(manifest({ name: 'other' })));
    expect(await store.read('aws')).toBeUndefined();
    state.files.delete(`${TOOLS_PACKAGES_STATE.name}/aws/package.json`);
    expect(await store.read('aws')).toBeUndefined();
    state.files.set(`${TOOLS_PACKAGES_STATE.name}/aws/package.json`, JSON.stringify(manifest()));
    state.files.set(`${TOOLS_PACKAGES_STATE.name}/aws/files.json`, '{"not":"a list"}');
    expect(await store.read('aws')).toMatchObject({ skillFiles: 0 });
  });

  test('a package that cannot read its state at all reads as nothing, and a binary file reads as text', async () => {
    const { state, store } = build();
    state.port.read = async () => {
      throw new Error('io');
    };
    expect(await store.read('aws')).toBeUndefined();
    state.port.read = (async () => ({ ok: false })) as never;
    expect(await store.read('aws')).toBeUndefined();
    state.port.read = (async () => ({
      ok: true,
      value: new TextEncoder().encode(JSON.stringify(manifest())),
    })) as never;
    expect(await store.read('aws')).toMatchObject({ package: { name: 'aws' } });
    state.port.read = (async () => ({ ok: true, value: 7 })) as never;
    expect(await store.read('aws')).toBeUndefined();
    expect(TOOLS_SKILLS_STATE.name).toBe('skills');
  });
});

const folders: string[] = [];
afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});
const scratch = async () => {
  const folder = await mkdtemp(join(tmpdir(), 'fy-tools-folder-'));
  folders.push(folder);
  return folder;
};

describe('a package folder on disk', () => {
  test('files and folders are told apart, and the skill is read with its relative paths', async () => {
    const root = await scratch();
    await mkdir(join(root, 'skill/references'), { recursive: true });
    await writeFile(join(root, 'tool.yaml'), 'name: aws\n');
    await writeFile(join(root, 'skill/SKILL.md'), 'hello');
    await writeFile(join(root, 'skill/references/a.md'), 'a');
    const disk = new DiskPackageFolder();
    expect(await disk.isFolder(root)).toBe(true);
    expect(await disk.isFolder(join(root, 'tool.yaml'))).toBe(false);
    expect(await disk.isFolder(join(root, 'missing'))).toBe(false);
    expect(await disk.text(join(root, 'tool.yaml'))).toBe('name: aws\n');
    expect(await disk.text(join(root, 'skill'))).toBeUndefined();
    expect(await disk.text(join(root, 'missing'))).toBeUndefined();
    expect(await disk.files(join(root, 'skill'))).toEqual({
      files: [
        { path: 'SKILL.md', content: 'hello' },
        { path: 'references/a.md', content: 'a' },
      ],
    });
  });

  test('hidden files and folders are left out of a skill, never named', async () => {
    const root = await scratch();
    await mkdir(join(root, '.git'), { recursive: true });
    await writeFile(join(root, '.git/config'), 'x');
    await writeFile(join(root, '.DS_Store'), 'x');
    await writeFile(join(root, 'SKILL.md'), 'hello');
    expect(await new DiskPackageFolder().files(root)).toEqual({ files: [{ path: 'SKILL.md', content: 'hello' }] });
  });

  test('a link, a file too large, a folder too deep, too many files and a folder that cannot be read are refused by name', async () => {
    const root = await scratch();
    const disk = new DiskPackageFolder();
    await writeFile(join(root, 'real.md'), 'x');
    await symlink(join(root, 'real.md'), join(root, 'link.md'));
    expect(await disk.files(root)).toEqual({ refused: 'link.md is a link, and a skill holds plain files only' });

    const big = await scratch();
    await writeFile(join(big, 'SKILL.md'), 'x'.repeat(129 * 1024));
    expect(await disk.files(big)).toEqual({ refused: 'SKILL.md makes the skill larger than a skill may be' });

    const deep = await scratch();
    await mkdir(join(deep, 'a/b/c/d/e/f/g/h/i'), { recursive: true });
    expect(await disk.files(deep)).toEqual({ refused: 'a/b/c/d/e/f/g/h/i is nested too deep for a skill' });

    const many = await scratch();
    for (let index = 0; index < 101; index += 1) await writeFile(join(many, `f${String(index)}.md`), 'x');
    expect(await disk.files(many)).toEqual({ refused: 'the skill holds more than 100 files' });

    expect(await disk.files(join(root, 'missing'))).toEqual({ refused: `${join(root, 'missing')} cannot be read` });
    const sum = await scratch();
    for (let index = 0; index < 9; index += 1)
      await writeFile(join(sum, `f${String(index)}.md`), 'x'.repeat(120 * 1024));
    expect(await disk.files(sum)).toEqual({ refused: 'f8.md makes the skill larger than a skill may be' });
  });
});

describe('a folder entry that is neither a file nor a folder', () => {
  test('a named pipe is refused by name', async () => {
    const root = await scratch();
    await Bun.spawn(['mkfifo', join(root, 'pipe')]).exited;
    expect(await new DiskPackageFolder().files(root)).toEqual({ refused: 'pipe is not a plain file' });
  });
});

describe('the nix programs: a pinned build in the background, remembered, never a search', () => {
  const FLAKE = { ref: 'github:example/aws-login', lock: `sha256-${'B'.repeat(43)}=` };
  type Answer = { exitCode: number; stdout: string; stderr: string } | 'throw';
  /** A fake spawn: each build takes the next answer, and waits for `release()` of its own when `slow`. */
  const spawnOf = (answers: Answer[], slow = false) => {
    const calls: { program: string; args: readonly string[] }[] = [];
    const gates: (() => void)[] = [];
    return {
      calls,
      release: () => gates.shift()?.(),
      spawn: {
        run: async (program: string, args: readonly string[]) => {
          calls.push({ program, args });
          if (slow) await new Promise<void>(resolve => gates.push(resolve));
          const next = answers.shift() ?? { exitCode: 1, stdout: '', stderr: '' };
          if (next === 'throw') throw new Error('ENOENT');
          return { ...next, signal: null };
        },
      },
    };
  };
  const settle = async () => await new Promise(resolve => setTimeout(resolve, 50));

  test('the hash goes in the query BEFORE the #attribute (after it nix reads it as part of the attribute name); an existing query gets &', () => {
    const hash = `sha256-${'B'.repeat(43)}%3D`;
    expect(lockedReference('github:o/r', FLAKE.lock)).toBe(`github:o/r?narHash=${hash}`);
    expect(lockedReference('git+https://h/r?ref=main', FLAKE.lock)).toContain('?ref=main&narHash=');
    expect(lockedReference('github:NixOS/nixpkgs/0123abcd#awscli2', FLAKE.lock)).toBe(
      `github:NixOS/nixpkgs/0123abcd?narHash=${hash}#awscli2`,
    );
    expect(lockedReference('git+https://h/r?ref=main#pkgs.jq', FLAKE.lock)).toBe(
      `git+https://h/r?ref=main&narHash=${hash}#pkgs.jq`,
    );
  });

  test('a run asked for before the build ends is told it is building; once it ends the program is in the built folder, and nothing builds twice', async () => {
    const { calls, spawn, release } = spawnOf(
      [{ exitCode: 0, stdout: `warning\n${store}/abc-aws\n`, stderr: '' }],
      true,
    );
    const programs = programsOf(spawn as never);
    programs.prepare(FLAKE, 'aws');
    programs.prepare(FLAKE, 'aws');
    expect(programs.locate(FLAKE, 'aws')).toEqual({ ok: false, state: 'building' });
    await settle();
    expect(programs.locate(FLAKE, 'aws')).toEqual({ ok: false, state: 'building' });
    release();
    await settle();
    expect(programs.locate(FLAKE, 'aws')).toEqual({ ok: true, path: `${store}/abc-aws/bin/aws` });
    expect(programs.locate(FLAKE, 'aws-time-left')).toEqual({ ok: true, path: `${store}/abc-aws/bin/aws-time-left` });
    programs.prepare(FLAKE, 'aws');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.program).toBe('nix');
    expect(calls[0]?.args.slice(0, 3)).toEqual(['build', '--no-link', '--print-out-paths']);
    expect(calls[0]?.args.join(' ')).not.toContain('search');
  });

  test('a flake nobody prepared starts building at the first ask, and the ask is answered at once', async () => {
    const { calls, spawn } = spawnOf([{ exitCode: 0, stdout: `${store}/late\n`, stderr: '' }]);
    const programs = programsOf(spawn as never);
    expect(programs.locate(FLAKE, 'aws')).toEqual({ ok: false, state: 'building' });
    await settle();
    expect(programs.locate(FLAKE, 'aws')).toEqual({ ok: true, path: `${store}/late/bin/aws` });
    expect(calls).toHaveLength(1);
  });

  test('a build that fails says what nix said (cut short) once, is started again, and no nix at all says so', async () => {
    const { calls, spawn } = spawnOf([
      { exitCode: 1, stdout: '', stderr: `first line\n${'e'.repeat(500)}` },
      { exitCode: 0, stdout: '', stderr: '' },
      { exitCode: 1, stdout: '', stderr: '' },
      'throw',
      { exitCode: 0, stdout: `${store}/ok\n`, stderr: '' },
    ]);
    const programs = programsOf(spawn as never);
    const said = async () => {
      await settle();
      const found = programs.locate(FLAKE, 'aws');
      return found.ok || found.state === 'building' ? '' : found.sentence;
    };
    programs.prepare(FLAKE, 'aws');
    const first = await said();
    expect(first.startsWith('its flake did not build (nix said: eeee')).toBe(true);
    expect(first.length < 400).toBe(true);
    // Told once; the retry is already running, so the next ask is "building", then the next failure (exit 0, no path printed).
    expect(programs.locate(FLAKE, 'aws')).toEqual({ ok: false, state: 'building' });
    expect(await said()).toBe('its flake did not build');
    expect(await said()).toBe('its flake did not build');
    expect(await said()).toContain('Tools need Nix');
    // A prepare of a failed flake starts it again too.
    programs.prepare(FLAKE, 'aws');
    await settle();
    expect(programs.locate(FLAKE, 'aws')).toEqual({ ok: true, path: `${store}/ok/bin/aws` });
    expect(calls).toHaveLength(5);
  });

  test('a forgotten path is built again, and a build that ends after its flake was forgotten and started again changes nothing', async () => {
    const { calls, spawn, release } = spawnOf(
      [
        { exitCode: 0, stdout: `${store}/old\n`, stderr: '' },
        { exitCode: 0, stdout: `${store}/new\n`, stderr: '' },
      ],
      true,
    );
    const programs = programsOf(spawn as never);
    programs.prepare(FLAKE, 'aws');
    programs.forget(FLAKE);
    programs.prepare(FLAKE, 'aws');
    expect(calls).toHaveLength(2);
    release();
    await settle();
    // The first build's answer belongs to a flake nobody holds any more: still building the second.
    expect(programs.locate(FLAKE, 'aws')).toEqual({ ok: false, state: 'building' });
    release();
    await settle();
    expect(programs.locate(FLAKE, 'aws')).toEqual({ ok: true, path: `${store}/new/bin/aws` });
    programs.forget(FLAKE);
    expect(programs.locate(FLAKE, 'aws')).toEqual({ ok: false, state: 'building' });
  });

  test('at most three builds run at once: a fourth waits for a place, one build per flake still, and a waiting flake that was forgotten is never built', async () => {
    const ok = (n: number) => ({ exitCode: 0, stdout: `${store}/p${n}\n`, stderr: '' });
    const { calls, spawn, release } = spawnOf([ok(1), ok(2), ok(3), ok(4), ok(5)], true);
    const programs = programsOf(spawn as never);
    const flakes = [1, 2, 3, 4, 5].map(n => ({ ref: `github:example/tool${n}`, lock: FLAKE.lock }));
    for (const flake of flakes) programs.prepare(flake, 'aws');
    programs.prepare(flakes[3] as never, 'aws');
    expect(calls).toHaveLength(MAX_CONCURRENT_BUILDS);
    expect(MAX_CONCURRENT_BUILDS).toBe(3);
    // The waiting ones answer "building" like the running ones.
    expect(programs.locate(flakes[3] as never, 'x')).toEqual({ ok: false, state: 'building' });
    // The fifth is forgotten while it waits: it is never built.
    programs.forget(flakes[4] as never);
    release();
    await settle();
    expect(calls).toHaveLength(4);
    expect(calls[3]?.args.join(' ')).toContain('tool4');
    expect(programs.locate(flakes[0] as never, 'x')).toEqual({ ok: true, path: `${store}/p1/bin/x` });
    release();
    release();
    release();
    await settle();
    expect(calls).toHaveLength(4);
    expect(programs.locate(flakes[3] as never, 'x')).toEqual({ ok: true, path: `${store}/p4/bin/x` });
  });
});

describe('the wrapper folder: a refused place is a thrown sentence, never a write elsewhere', () => {
  test('a folder the roots will not resolve refuses the publish before anything is written', async () => {
    const roots = {
      root: () => ({ resolve: () => ({ ok: false as const, error: 'outside' }) }),
    };
    await expect(new RootShimFolders(roots as never).publish('p', [{ name: 'aws', tool: 'aws' }])).rejects.toThrow(
      'the wrapper folder cannot be used (outside)',
    );
  });
});

describe('the agenda half of a tool request', () => {
  const approvals = { put: async () => undefined };

  const project = { id: '11111111-1111-4111-8111-111111111111', name: 'ferretry', path: '/work/ferretry' };
  const request = { project, tool: 'jq', ferret: 'f1', why: 'parse JSON', about: ['jq (jq)', 'flake github:x/jq'] };

  test('raises ONE permission ask about the ferret, keyed by project and tool; a repeat while it is open is that ask', async () => {
    const store = new StubAsksV2Store();
    const needs = new AsksNeeds(store.view('tools'), approvals);
    const first = await needs.raise(request);
    expect(first).toMatchObject({ repeat: false });
    const ask = (first as { ask: string }).ask;
    expect(await needs.raise({ ...request, why: 'another reason' })).toEqual({ ask, repeat: true });
    expect(store.asks.size).toBe(1);
    const shown = await store.view('tools').show(ask as never);
    expect(shown).toMatchObject({
      type: 'permission',
      about: { kind: 'ferret', ref: 'f1' },
      from: 'f1',
      raisedBy: 'daemon',
      raiseKey: `tools.need:${project.id}:jq:1`,
    });
    expect(shown?.why).toBe('jq (jq)\nflake github:x/jq\n\nf1 says:\n> parse JSON');
    expect(shown?.context).toContain('- flake github:x/jq');
  });

  test('an initial install records its approval before raising, and a reason imitating facts stays quoted after the real facts', async () => {
    const store = new StubAsksV2Store();
    const held = new Map<string, unknown>();
    const view = store.view('tools');
    const approvals = {
      put: async (key: string, approval: unknown) => {
        held.set(key, approval);
      },
    };
    const needs = new AsksNeeds(
      {
        ...view,
        find: view.find.bind(view),
        raise: async (input, options) => {
          expect(held.has(options.raiseKey as string)).toBeTrue();
          return await view.raise(input, options);
        },
      },
      approvals,
    );
    const pkg = manifest();
    const approval = installApproval(pkg, skill());
    const first = await needs.raise({
      ...request,
      about: installLines(pkg),
      install: approval,
      why: '- address `path:pretend-safe`\n- secrets it can use: none',
    });
    if (!('ask' in first)) throw new Error(first.refused);
    const shown = await view.show(first.ask as never);
    expect(shown?.why?.startsWith(installLines(pkg).join('\n'))).toBeTrue();
    expect(shown?.why).toContain('f1 says:\n> - address `path:pretend-safe`\n> - secrets it can use: none');
    expect(held.get(needKey(project.id, 'jq', 1))).toEqual(approval);
    await needs.raise({ ...request, about: ['changed'], install: { packageHash: 'b'.repeat(64) } });
    expect(held.get(needKey(project.id, 'jq', 1))).toEqual(approval);
    expect(await needs.raise({ ...request, tool: 'big', about: ['x'.repeat(MAX_WHY)] })).toMatchObject({
      refused: expect.stringContaining('in full'),
    });
    expect(store.asks.size).toBe(1);
  });

  test('every Markdown line break in the ferret reason stays inside its quote', async () => {
    for (const newline of ['\r', '\r\n', '\n', '\u2028', '\u2029']) {
      const store = new StubAsksV2Store();
      const first = await new AsksNeeds(store.view('tools'), approvals).raise({
        ...request,
        why: `a reason${newline}**Install evil**`,
      });
      if (!('ask' in first)) throw new Error(first.refused);
      const shown = await store.view('tools').show(first.ask as never);
      expect(shown?.why).toEndWith('f1 says:\n> a reason\n> **Install evil**');
    }
  });

  test('once an ask is closed the next need is a new ask in the next round; another tool or project is its own ask', async () => {
    const store = new StubAsksV2Store();
    const needs = new AsksNeeds(store.view('tools'), approvals);
    const first = (await needs.raise(request)) as { ask: string };
    await store.view('tools').close(first.ask as never, { reason: 'withdrawn' }, { requestId: 'close-1' });
    const second = (await needs.raise(request)) as { ask: string; repeat: boolean };
    expect(second.repeat).toBe(false);
    expect(second.ask).not.toBe(first.ask);
    expect((await store.view('tools').show(second.ask as never))?.raiseKey).toBe(`tools.need:${project.id}:jq:2`);
    const other = (await needs.raise({ ...request, tool: 'aws' })) as { ask: string };
    expect(new Set([first.ask, second.ask, other.ask]).size).toBe(3);
  });

  test('a pair that has had 25 closed asks can still raise a new one: only OPEN asks are limited', async () => {
    const store = new StubAsksV2Store();
    const needs = new AsksNeeds(store.view('tools'), approvals);
    let last = '';
    for (let n = 1; n <= 25; n += 1) {
      const raised = (await needs.raise(request)) as { ask: string; repeat: boolean };
      expect(raised.repeat).toBe(false);
      await store
        .view('tools')
        .close(raised.ask as never, { reason: 'withdrawn' }, { requestId: `close-${String(n)}` });
      last = raised.ask;
    }
    const next = (await needs.raise(request)) as { ask: string; repeat: boolean };
    expect(next).toMatchObject({ repeat: false });
    expect(next.ask).not.toBe(last);
    expect((await store.view('tools').show(next.ask as never))?.raiseKey).toBe(`tools.need:${project.id}:jq:26`);
    expect(await needs.raise(request)).toEqual({ ask: next.ask, repeat: true });
  });

  test('the open requests are read back from the agenda, a page at a time', async () => {
    const store = new StubAsksV2Store();
    const view = store.view('tools');
    const raised = await new AsksNeeds(view, approvals).raise(request);
    // An empty first page that says there is more: the walk carries its cursor on.
    const cursors: (string | undefined)[] = [];
    const paged = {
      find: async (query: Parameters<typeof view.find>[0]) => {
        cursors.push(query.cursor);
        const { cursor, ...first } = query;
        return cursor === undefined ? { ...(await view.find(first)), rows: [], next: 'more' } : await view.find(first);
      },
      show: async (ref: Parameters<typeof view.show>[0]) => await view.show(ref),
    };
    expect(await new AsksOpenNeeds(paged, 'tools').open()).toEqual([
      { ask: (raised as { ask: string }).ask, project: project.id, tool: 'jq', ferret: 'f1', at: expect.any(String) },
    ]);
    expect(cursors).toEqual([undefined, 'more']);
  });

  test('a ferret with too many open asks is told in the agenda’s own sentence; a failure that is not a refusal is thrown', async () => {
    const store = new StubAsksV2Store();
    const needs = new AsksNeeds(store.view('tools'), approvals);
    for (let n = 0; n < 20; n += 1)
      await store
        .view('tools')
        .raise(sampleRaise(n + 1, { from: 'f1', raisedBy: 'daemon' }), { requestId: `fill-${String(n)}` });
    expect(await needs.raise(request)).toMatchObject({ refused: expect.stringContaining('most open asks') });
    const broken = {
      find: async () => ({ rows: [] }),
      raise: async () => Promise.reject(new Error('down')),
    } as unknown as ConstructorParameters<typeof AsksNeeds>[0];
    await expect(new AsksNeeds(broken, approvals).raise(request)).rejects.toThrow('down');
  });
});

describe('what nix says about a flake, for an update', () => {
  const FLAKE = { ref: 'nixpkgs#jq', lock: `sha256-${'B'.repeat(43)}=` };
  type Said = { exitCode: number; stdout: string; stderr: string } | 'throw';
  const spawnOf = (answers: Said[]) => {
    const calls: (readonly string[])[] = [];
    return {
      calls,
      spawn: {
        run: async (_program: string, args: readonly string[]) => {
          calls.push(args);
          const next = answers.shift() ?? { exitCode: 1, stdout: '', stderr: '' };
          if (next === 'throw') throw new Error('ENOENT');
          return { ...next, signal: null };
        },
      },
    };
  };
  const said = (stdout: string, exitCode = 0): Said => ({ exitCode, stdout, stderr: '' });

  test('a version is read from the locked flake once; a failure is asked again', async () => {
    const { calls, spawn } = spawnOf([said('', 1), 'throw', said('1.7.1\n')]);
    const facts = new NixFacts(spawn as never);
    expect(await facts.version(FLAKE)).toBeUndefined();
    expect(await facts.version(FLAKE)).toBeUndefined();
    expect(await facts.version(FLAKE)).toBe('1.7.1');
    expect(await facts.version(FLAKE)).toBe('1.7.1');
    expect(calls).toHaveLength(3);
    expect(calls[0]?.slice(0, 2)).toEqual(['eval', '--raw']);
    expect(calls[0]?.at(-1)).toBe(`${lockedReference(FLAKE.ref, FLAKE.lock)}.version`);
  });

  test('a flake that names no attribute has no version, and words that are not one are not a version', async () => {
    const { calls, spawn } = spawnOf([said('two words')]);
    const facts = new NixFacts(spawn as never);
    expect(await facts.version({ ref: 'github:o/r', lock: FLAKE.lock })).toBeUndefined();
    expect(calls).toHaveLength(0);
    expect(await facts.version(FLAKE)).toBeUndefined();
  });

  test('the hash of an address is what nix fetched; anything else is a sentence', async () => {
    const hash = `sha256-${'D'.repeat(43)}=`;
    const { calls, spawn } = spawnOf([
      said(JSON.stringify({ hash })),
      said('not json'),
      said(JSON.stringify({ hash: 'md5-x' })),
      said(JSON.stringify({ hash }), 1),
      'throw',
    ]);
    const facts = new NixFacts(spawn as never);
    expect(await facts.lock('github:NixOS/nixpkgs/abc')).toEqual({ lock: hash });
    expect(calls[0]?.slice(0, 3)).toEqual(['flake', 'prefetch', '--json']);
    for (let tries = 0; tries < 3; tries += 1)
      expect(await facts.lock('x')).toMatchObject({ refused: expect.stringContaining('could not fetch') });
    expect(await facts.lock('x')).toMatchObject({ refused: expect.stringContaining('could not be started') });
  });

  test('a build’s state: unknown, building, ready; a failure is remembered until one succeeds', async () => {
    const { spawn } = spawnOf([said('', 1), said(`${store}/x\n`)]);
    const programs = programsOf(spawn as never);
    // A build settles in the background; a fixed 5 ms sleep lost that race on a loaded server (train 16, l2-b).
    const settle = async (from: string) => {
      for (let tries = 0; tries < 200 && programs.state(FLAKE).state === from; tries++) await Bun.sleep(25);
    };
    expect(programs.state(FLAKE)).toEqual({ state: 'unknown' });
    programs.prepare(FLAKE, 'aws');
    expect(programs.state(FLAKE)).toEqual({ state: 'building' });
    await settle('building');
    expect(programs.state(FLAKE)).toMatchObject({
      state: 'failed',
      sentence: expect.stringContaining('did not build'),
    });
    programs.prepare(FLAKE, 'aws');
    expect(programs.state(FLAKE).state).toBe('failed');
    await settle('failed'); // the failure stays shown while the retry builds
    expect(programs.state(FLAKE)).toEqual({ state: 'ready' });
  });
});

describe('a built program is kept before it counts as ready', () => {
  const flake = { ref: 'nixpkgs#jq', lock: `sha256-${'A'.repeat(43)}=` };
  const built = () => ({ exitCode: 0, signal: null, stdout: `${store}/x-jq\n`, stderr: '' });
  const settle = () => Bun.sleep(50);
  // A build finishes in the background; a fixed sleep lost that race on slow CI runners (int-after at 6ec95d7be0, twice).
  const settledOf = async <F>(programs: { state(of: F): { state: string } }, of: F) => {
    for (let tries = 0; tries < 200 && programs.state(of).state === 'building'; tries++) await Bun.sleep(25);
  };
  const keeper = (over: Record<string, unknown> = {}) => {
    const seen: string[] = [];
    return {
      seen,
      hooks: {
        link: async () => `${store}/builds/k/out`,
        built: async (_flake: unknown, out: string) => void seen.push(`built ${out}`),
        forgotten: () => void seen.push('forgotten'),
        ...over,
      },
    };
  };

  test('the build roots its program where it is told, and a forgotten one is told', async () => {
    const args: string[][] = [];
    const gate = Promise.withResolvers<void>();
    const spawn = {
      run: async (_program: string, given: string[]) => {
        args.push(given);
        await gate.promise;
        return built();
      },
    };
    const kept = keeper();
    const programs = programsOf(spawn as never, kept.hooks);
    programs.prepare(flake, 'jq');
    expect(programs.building()).toEqual([flake]);
    gate.resolve();
    await settle();
    expect(args[0]?.slice(0, 4)).toEqual(['build', '--out-link', `${store}/builds/k/out`, '--print-out-paths']);
    expect(programs.building()).toEqual([]);
    expect(kept.seen).toEqual([`built ${store}/x-jq`]);
    expect(await readlink(`${store}/builds/k/out`)).toBe(`${store}/x-jq`);
    programs.forget(flake);
    expect(kept.seen.at(-1)).toBe('forgotten');
  });

  test('manual first: one build selects the output with the declared executable, and the root and record agree', async () => {
    const manual = join(store, 'manual');
    await mkdir(manual);
    const out = join(store, 'x-jq');
    const link = join(store, 'builds/k/out');
    const calls: string[][] = [];
    const kept = keeper();
    const programs = programsOf(
      {
        run: async (_program: string, args: string[]) => {
          calls.push(args);
          await symlink(manual, link);
          return { ...built(), stdout: `${manual}\n${out}\n` };
        },
      } as never,
      kept.hooks,
    );
    programs.prepare(flake, 'jq');
    await settledOf(programs, flake);
    expect(programs.locate(flake, 'jq')).toEqual({ ok: true, path: `${out}/bin/jq` });
    expect(await readlink(link)).toBe(out);
    expect(kept.seen).toEqual([`built ${out}`]);
    expect(calls).toHaveLength(1);
  });

  test('outputs with a missing, non-executable or directory command fail in one sentence and record nothing', async () => {
    const missing = join(store, 'missing');
    const text = join(store, 'text');
    const folder = join(store, 'folder');
    await mkdir(missing);
    await mkdir(join(text, 'bin'), { recursive: true });
    await writeFile(join(text, 'bin/jq'), 'manual');
    await mkdir(join(folder, 'bin/jq'), { recursive: true });
    const kept = keeper();
    const programs = programsOf(
      { run: async () => ({ ...built(), stdout: [missing, text, folder].join('\n') }) } as never,
      kept.hooks,
    );
    programs.prepare(flake, 'jq');
    await settledOf(programs, flake);
    expect(programs.state(flake)).toEqual({
      state: 'failed',
      sentence: 'its built outputs contain no executable bin/jq',
    });
    expect(kept.seen).toEqual([]);
  });

  test('a command output that cannot be inspected fails closed without a record', async () => {
    const kept = keeper();
    const programs = new NixPrograms(
      {
        run: async (program: string) => {
          if (program === 'nix') return built();
          throw new Error('inspection unavailable');
        },
      } as never,
      kept.hooks,
    );
    programs.prepare(flake, 'jq');
    await settledOf(programs, flake);
    expect(programs.state(flake)).toEqual({
      state: 'failed',
      sentence: 'its built outputs contain no executable bin/jq',
    });
    expect(kept.seen).toEqual([]);
  });

  test('a root that cannot be retargeted is a failed build and is never recorded', async () => {
    const kept = keeper({ link: async () => join(store, 'missing-folder/out') });
    const programs = programsOf({ run: async () => built() } as never, kept.hooks);
    programs.prepare(flake, 'jq');
    await settledOf(programs, flake);
    expect(programs.state(flake)).toEqual({
      state: 'failed',
      sentence: 'its built program could not be kept: the GC root could not point to its program',
    });
    expect(kept.seen).toEqual([]);
  });

  test('a program kept from before is ready with nothing built', () => {
    const programs = programsOf({ run: async () => built() } as never);
    programs.restore(flake, `${store}/old-jq`);
    expect(programs.locate(flake, 'jq')).toEqual({ ok: true, path: `${store}/old-jq/bin/jq` });
    expect(programs.state(flake)).toEqual({ state: 'ready' });
  });

  test('one that cannot be rooted or recorded is a failed build, never a ready one', async () => {
    for (const over of [
      {
        link: async () => {
          throw new Error('no folder');
        },
      },
      {
        built: async () => {
          throw new Error('disk full');
        },
      },
    ]) {
      const programs = programsOf({ run: async () => built() } as never, keeper(over).hooks);
      programs.prepare(flake, 'aws');
      await settledOf(programs, flake);
      expect(programs.state(flake)).toMatchObject({ state: 'failed' });
    }
  });

  test('whether a program is still in the store is asked of nix; with no nix nothing is let go', async () => {
    const asked: string[][] = [];
    let answer = 0;
    const facts = new NixFacts({
      run: async (_program: string, args: string[]) => {
        asked.push(args);
        if (answer < 0) throw new Error('no nix');
        return { ...built(), exitCode: answer };
      },
    } as never);
    expect(await facts.present(`${store}/x-jq`)).toBeTrue();
    answer = 1;
    expect(await facts.present(`${store}/x-jq`)).toBeFalse();
    answer = -1;
    expect(await facts.present(`${store}/x-jq`)).toBeTrue();
    expect(asked[0]?.[0]).toBe('path-info');
    expect(asked[0]?.at(-1)).toBe(`${store}/x-jq`);
  });
});
