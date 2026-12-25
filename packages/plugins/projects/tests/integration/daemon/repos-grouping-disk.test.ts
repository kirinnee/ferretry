/**
 * Nickname hosts and grouped checkouts over the kernel's REAL `imports` root on a temp disk: two repositories in three
 * checkouts each (clones on SSH nicknames, one of them also by https, plus a linked work tree), with an `ssh` stub on a
 * private PATH answering `ssh -G <nickname>`. Linux only for the held-folder reach, as `repos-disk.test.ts`.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { KernelPorts, SpawnPort } from '@ferretry/kernel/contract';
import { nodeFs } from '../../../../../core/kernel/host/adapters/node-fs.ts';
import { platformRootPinner } from '../../../../../core/kernel/host/adapters/pinned/index.ts';
import { PinRegistry } from '../../../../../core/kernel/host/pins.ts';
import { rootsPortFor } from '../../../../../core/kernel/host/roots.ts';
import { kernelBrowser } from '../../../daemon/features/folders/adapter.ts';
import { isAtOrUnder } from '../../../daemon/features/folders/fence.ts';
import type { FolderBrowser } from '../../../daemon/features/folders/port.ts';
import { scanRepos } from '../../../daemon/features/repos/scan.ts';
import { sshHostOf } from '../../../daemon/features/repos/ssh-alias.ts';

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

const CONFIG = (url: string) => `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${url}\n`;

/** `ssh` as a script that logs every call and answers `-G` like the real one, for two nicknames and nothing else. */
const STUB = (log: string) => `#!/bin/sh
echo "$@" >> '${log}'
[ "$1" = "-G" ] || exit 2
case "$2" in
  github-acorn|github-durian) printf 'user git\\nhostname github.com\\nport 22\\n' ;;
  *) printf 'hostname %s\\n' "$2" ;;
esac
`;

async function world() {
  const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-nick-`));
  parents.push(parent);
  const user = join(parent, 'user');
  const project = join(user, 'lantern');
  const bin = join(parent, 'bin');
  const log = join(parent, 'ssh.log');
  for (const folder of [
    join(project, 'iron', '.git'),
    join(project, 'iron-2', '.git'),
    join(project, 'durian', '.git'),
    join(project, 'durian-2', '.git'),
    join(project, 'durian-wt'),
    join(project, 'misc', 'tool', '.git'),
    join(parent, 'fy-home', 'state'),
    bin,
  ])
    await mkdir(folder, { recursive: true });
  await writeFile(join(project, 'iron', '.git', 'config'), CONFIG('git@github-acorn:AcmeHarbor/lantern.iron.git'));
  await writeFile(join(project, 'iron-2', '.git', 'config'), CONFIG('https://github.com/acmeharbor/lantern.iron'));
  await writeFile(join(project, 'durian', '.git', 'config'), CONFIG('ssh://git@github-durian/ProtoDurian/app'));
  await writeFile(join(project, 'durian-2', '.git', 'config'), CONFIG('git@github-durian:ProtoDurian/app.git'));
  await writeFile(
    join(project, 'durian-wt', '.git'),
    `gitdir: ${join(project, 'durian', '.git', 'worktrees', 'wt')}\n`,
  );
  await writeFile(join(project, 'misc', 'tool', '.git', 'config'), CONFIG('git@work-git:team/tool.git'));
  await writeFile(join(bin, 'ssh'), STUB(log));
  await chmod(join(bin, 'ssh'), 0o755);
  const pins = new PinRegistry(() => platformRootPinner());
  const roots = rootsPortFor(
    nodeFs(() => crypto.randomUUID()),
    { home: join(parent, 'fy-home'), plugin: 'projects', worktrees: `${join(parent, 'fy-home')}-w` },
    ['imports'],
    () => undefined,
    { pins },
  );
  const kernel = { roots, paths: { home: () => user } } as unknown as Pick<KernelPorts, 'roots' | 'paths'>;
  const real = kernelBrowser({ ...kernel, spawn: {} as SpawnPort });
  const browser: FolderBrowser = {
    ...real,
    holdsSignIn: path => (isAtOrUnder(path, parent) ? real.holdsSignIn(path) : Promise.resolve(false)),
  };
  // Only `ssh` is run, and only from the stub's folder: a program that is not there is a failed run.
  const spawn = {
    run: async (program: string, args: readonly string[]) => {
      const found = Bun.which(program, { PATH: bin });
      if (found === null) throw new Error(`no ${program}`);
      const child = Bun.spawn([found, ...args], { stdout: 'pipe', stderr: 'pipe', env: { PATH: bin } });
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
        child.exited,
      ]);
      return { exitCode, stdout, stderr };
    },
  } as unknown as Pick<SpawnPort, 'run'>;
  return { project, log, deps: { browser, hostOf: sshHostOf(spawn) } };
}

describe('nicknames and grouped checkouts over the real imports root', () => {
  test('six checkouts are three repositories, the nicknames read as GitHub, and ssh is asked once per nickname', async () => {
    const w = await world();
    const found = await scanRepos(w.project, w.deps);
    expect(found.truncated).toBe(false);
    expect(found.repos).toEqual([
      {
        path: 'durian',
        remote: 'https://github.com/ProtoDurian/app',
        provider: 'github',
        via: 'github-durian',
        checkouts: 3,
        checkoutPaths: ['durian', 'durian-2', 'durian-wt'],
      },
      { path: 'misc/tool', remote: 'https://work-git/team/tool' },
      {
        path: 'iron',
        remote: 'https://github.com/AcmeHarbor/lantern.iron',
        provider: 'github',
        via: 'github-acorn',
        checkouts: 2,
        checkoutPaths: ['iron', 'iron-2'],
      },
    ]);
    expect(found.checkoutPaths).toHaveLength(6);
    const asked = (await Bun.file(w.log).text()).trim().split('\n').sort();
    expect(asked).toEqual(['-G github-acorn', '-G github-durian', '-G work-git']);
  });
  test('with no ssh at all the scan still answers: a nickname just stays a host of its own', async () => {
    const w = await world();
    const found = await scanRepos(w.project, {
      browser: w.deps.browser,
      hostOf: sshHostOf({
        run: async () => {
          throw new Error('no ssh');
        },
      }),
    });
    // the https checkout is GitHub by its own spelling; the nickname ones are not recognised, and nothing threw
    expect(found.truncated).toBe(false);
    expect(found.repos.find(repo => repo.path === 'iron')?.provider).toBeUndefined();
    expect(found.repos.find(repo => repo.path === 'iron-2')?.provider).toBe('github');
  });
});
