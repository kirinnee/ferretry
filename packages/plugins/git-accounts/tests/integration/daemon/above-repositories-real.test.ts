/**
 * A FERRET IN THE FOLDER ABOVE ITS REPOSITORIES pushes with real git: the start gives it its environment (`accountLaunchParts` over real folders),
 * git runs in it, the managed helper asks the push check, and a stand-in for `ssh` runs the remote command on this machine. Two of those
 * stand-ins tell the two identities apart: the project's key, and this computer's own user.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LaunchPart, LaunchSpec } from '@ferretry/core-ferrets/contract';
import type { SpawnPort } from '@ferretry/kernel/contract';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import { checkoutCommonDirectory } from '../../../daemon/adapters/checkout.ts';
import { readOnce } from '../../../daemon/lib/account-for-folder.ts';
import { closedPushSettings } from '../../../daemon/features/launch/closed-push-settings.ts';
import { accountLaunchParts } from '../../../daemon/features/launch/parts.ts';
import { GitSshCheck } from '../../../daemon/features/push-check/check.ts';
import { account, kit, other, project } from '../../support/push-check-world.ts';

const roots: string[] = [];
const servers: { stop(now?: boolean): unknown }[] = [];
afterEach(() => {
  for (const server of servers.splice(0)) void server.stop(true);
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const PLAIN = {
  PATH: process.env.PATH ?? '',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'x',
  GIT_AUTHOR_EMAIL: 'x@example.invalid',
  GIT_COMMITTER_NAME: 'x',
  GIT_COMMITTER_EMAIL: 'x@example.invalid',
};
const git = (cwd: string, ...args: string[]): string => {
  const done = Bun.spawnSync(['git', ...args], { cwd, env: PLAIN });
  if (done.exitCode !== 0) throw new Error(done.stderr.toString());
  return done.stdout.toString().trim();
};
const executable = (path: string, text: string): string => {
  writeFileSync(path, text);
  chmodSync(path, 0o755);
  return path;
};

type Repo = NonNullable<ProjectInfo['repos']>[number];
const row = (name: string, extra: Partial<Repo> = {}): Repo => ({
  path: name,
  remote: `https://github.com/acme/${name}`,
  ...extra,
});

/** A project folder that is no repository, with a real checkout of `acme/<name>` in each of `names`. */
function folderAbove(names: readonly string[]) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'fy-above-')));
  roots.push(root);
  const above = join(root, 'above');
  const remotes = join(root, 'remotes');
  mkdirSync(above);
  for (const name of names) {
    const remote = join(remotes, 'acme', `${name}.git`);
    git(root, 'init', '-q', '--bare', '-b', 'main', remote);
    git(above, 'init', '-q', '-b', 'main', name);
    git(join(above, name), 'commit', '-q', '--allow-empty', '-m', 'one');
    git(join(above, name), 'remote', 'add', 'origin', `git@github.com:acme/${name}.git`);
  }
  const ssh = (name: string, folder: string): string =>
    executable(
      join(folder, name),
      // No key is offered: GitHub turns such a login away. Otherwise the last word is the remote command.
      `#!/bin/sh\necho "${name}" >> '${root}/used'\ncase "$*" in *IdentityAgent=none*) echo 'Permission denied (publickey).' >&2; exit 255;; esac\n` +
        `for last; do :; done\ncd '${remotes}' || exit 9\nPATH="$(git --exec-path):$PATH"\nexport PATH\n# The path of an ssh:// address starts with a slash, as at GitHub.\nexec sh -c "$(printf %s "$last" | sed "s#'/#'#")"\n`,
    );
  const bin = join(root, 'bin');
  mkdirSync(bin);
  // What git finds on its own is this computer's user.
  ssh('ssh', bin);
  return {
    root,
    above,
    bin,
    projectSsh: ssh('project-key-ssh', root),
    /** What the remote has: every branch. */
    heads: (name: string) =>
      git(join(remotes, 'acme', `${name}.git`), 'for-each-ref', '--format=%(refname:short)', 'refs/heads'),
    used: () =>
      existsSync(join(root, 'used')) ? [...new Set(readFileSync(join(root, 'used'), 'utf8').trim().split('\n'))] : [],
  };
}

/** One ferret started in `folder` of these projects, and everything the owner was asked about its pushes. */
async function started(
  world: ReturnType<typeof folderAbove>,
  projects: ProjectInfo[],
  options: { home?: string; yes?: boolean; person?: string } = {},
) {
  const asked: string[] = [];
  // The person's own Git settings, for the ferret's git and for Ferretry's look at them.
  const person = join(world.root, 'person');
  mkdirSync(person, { recursive: true });
  writeFileSync(join(person, '.gitconfig'), options.person ?? '');
  const program = async () => ({ program: Bun.which('git') as string, path: PLAIN.PATH });
  const spawn: Pick<SpawnPort, 'run'> = {
    run: async (command, args, opts) => {
      const answer = Bun.spawnSync([command, ...args], { env: opts?.env as Record<string, string> });
      return {
        exitCode: answer.exitCode,
        signal: null,
        stdout: answer.stdout.toString(),
        stderr: answer.stderr.toString(),
      };
    },
  };
  const deps = {
    commonDirectory: readOnce(
      checkoutCommonDirectory(spawn, program, async path => await realpath(path).catch(() => undefined)),
    ),
    home: async () => options.home ?? '/home/nobody-here',
    projects: async () => projects,
  };
  const accounts = async () => [account, other];
  const check = new GitSshCheck({
    ...deps,
    accounts: { list: accounts },
    workFolder: async () => world.above,
    kit: async () => kit,
    ssh: async () => world.projectSsh,
    decidePush: async push => {
      asked.push(`${push.repo} ${push.ref}`);
      return options.yes === true
        ? ({ allowed: true, source: { kind: 'owner', ref: 'A1' } } as never)
        : { allowed: false, sentence: 'The owner said no.' };
    },
    audit: async () => {},
    defaultBranch: async () => 'main',
  });
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: async request => {
      const body = await request.json();
      return Response.json(
        new URL(request.url).pathname === '/ask'
          ? await check.ask('mine', body, { kind: 'ferret', id: 'mine' } as never)
          : await check.check('mine', body),
      );
    },
  });
  servers.push(server);
  const at = `http://127.0.0.1:${String(server.port)}`;
  // The managed helper, as `fy git-ssh` runs it: the daemon's answer, then the push read before a byte is sent.
  const helper = join(world.root, 'helper.ts');
  writeFileSync(
    helper,
    `import { runGitSsh } from ${JSON.stringify(join(import.meta.dir, '../../../cli/adapters/ssh.ts'))};\n` +
      `const say = async (path, body) => await (await fetch(${JSON.stringify(at)} + path, { method: 'POST', body: JSON.stringify(body) })).json();\n` +
      `const argv = process.argv.slice(2);\nconst answer = await say('/check', { argv });\n` +
      `if (answer.refused !== undefined) { console.error(answer.refused); process.exit(1); }\n` +
      `process.exit(await runGitSsh(answer.program, answer.argv, { protect: answer.protect, createOnly: answer.createOnly, ask: async change => (await say('/ask', { argv, ...change })).refused }));\n`,
  );
  const parts = await accountLaunchParts({
    ...deps,
    accounts,
    kit: async () => kit,
    closedPushes: closedPushSettings(
      {
        path: world.root,
        isPrivate: async () => true,
        publish: async (name, text) => writeFileSync(join(world.root, name), text),
      },
      async () => projects,
      { spawn, paths: { home: () => person }, log: { warn: () => undefined } },
      program,
    ),
    sshHelper: async () =>
      executable(join(world.root, 'git-ssh'), `#!/bin/sh\nexec '${process.execPath}' '${helper}' "$@"\n`),
  }).parts({ folder: world.above } as unknown as Omit<LaunchSpec, 'parts' | 'credential'>);
  const env = Object.assign({}, ...parts.flatMap(part => (part.kind === 'pane-env' ? [part.env] : []))) as Record<
    string,
    string
  >;
  const words = (list: readonly LaunchPart[]): string =>
    list.flatMap(part => (part.kind === 'instruction' ? [part.text] : [])).join('\n');
  const push = async (cwd: string, ...args: string[]) => {
    const done = Bun.spawn(['git', ...args], {
      cwd,
      env: { ...PLAIN, GIT_CONFIG_GLOBAL: join(person, '.gitconfig'), PATH: `${world.bin}:${PLAIN.PATH}`, ...env },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [said, out] = await Promise.all([new Response(done.stderr).text(), new Response(done.stdout).text()]);
    return { ok: (await done.exited) === 0, said, out };
  };
  return { push, asked, said: words(parts), started: parts.length > 0 };
}

const above = (world: { above: string }, repos: Repo[], extra: Partial<ProjectInfo> = {}): ProjectInfo =>
  ({ ...project, name: 'garden', path: world.above, repos, ...extra }) as ProjectInfo;

describe('a push from the folder above the repositories', () => {
  test('main comes to the owner’s question first, however git is told where to push; a no lands nothing', async () => {
    const world = folderAbove(['app']);
    const ferret = await started(world, [above(world, [row('app')])]);
    const app = join(world.above, 'app');
    for (const [cwd, ...args] of [
      [world.above, '-C', 'app', 'push', 'origin', 'HEAD:main'],
      [app, 'push', 'origin', 'HEAD:main'],
      [app, 'push', 'git@github.com:acme/app.git', 'HEAD:main'],
      [app, 'push', 'https://github.com/acme/app.git', 'HEAD:main'],
    ] as const) {
      const pushed = await ferret.push(cwd, ...args);
      expect([pushed.ok, world.heads('app')]).toEqual([false, '']);
      expect(pushed.said).toContain('The owner said no.');
    }
    expect(ferret.asked).toEqual(Array.from({ length: 4 }, () => 'acme/app refs/heads/main'));
    // Not one of them was this computer's own user.
    expect(world.used()).not.toContain('ssh');
  });

  test('a yes lets main through, and a branch needs none: both with the project’s key', async () => {
    const world = folderAbove(['app']);
    const ferret = await started(world, [above(world, [row('app')])], { yes: true });
    const app = join(world.above, 'app');
    expect((await ferret.push(app, 'push', 'origin', 'HEAD:refs/heads/apples')).ok).toBe(true);
    expect(ferret.asked).toEqual([]);
    expect((await ferret.push(app, 'push', 'origin', 'HEAD:main')).ok).toBe(true);
    expect(ferret.asked).toHaveLength(1);
    expect(world.heads('app').split('\n')).toEqual(['apples', 'main']);
    expect(world.used()).toEqual(['project-key-ssh']);
  });

  test('two accounts: the ferret starts, both repositories are named, a push to them is closed, and fetching goes on', async () => {
    const world = folderAbove(['app', 'api']);
    const ferret = await started(world, [above(world, [row('app'), row('api', { account: other.id })])]);
    expect(ferret.said).toContain('acme/app as @octo, acme/api as @right');
    expect(ferret.said).toContain("started in the repository's own folder");
    for (const name of ['app', 'api']) {
      for (const ref of ['main', 'refs/heads/apples']) {
        const pushed = await ferret.push(join(world.above, name), 'push', 'origin', `HEAD:${ref}`);
        expect([pushed.ok, world.heads(name)]).toEqual([false, '']);
        expect(pushed.said).toContain(`start-this-ferret-in-the-own-folder-of/acme/${name}`);
      }
      expect(world.used()).toEqual(name === 'app' ? [] : ['ssh']);
      expect((await ferret.push(join(world.above, name), 'fetch', 'origin')).ok).toBe(true);
    }
  });

  test('a repository that joined the project after the start is pushed the same way', async () => {
    const world = folderAbove(['app', 'later']);
    const projects = [above(world, [row('app')])];
    const ferret = await started(world, projects);
    const later = join(world.above, 'later');
    expect((await ferret.push(later, 'push', 'origin', 'HEAD:refs/heads/apples')).said).toContain(
      'is not a repo of project garden',
    );
    projects[0] = above(world, [row('app'), row('later')]);
    expect((await ferret.push(later, 'push', 'origin', 'HEAD:refs/heads/apples')).ok).toBe(true);
    expect((await ferret.push(later, 'push', 'origin', 'HEAD:main')).ok).toBe(false);
    expect(ferret.asked).toEqual(['acme/later refs/heads/main']);
  });

  test('with no linked account, and in the home project, nothing is given: git is the person’s own, as before', async () => {
    for (const [extra, home] of [
      [{ accounts: [] }, undefined],
      [{}, 'it'],
    ] as const) {
      const world = folderAbove(['app']);
      const ferret = await started(
        world,
        [above(world, [row('app')], extra as Partial<ProjectInfo>)],
        home === undefined ? {} : { home: world.above },
      );
      expect(ferret.started).toBe(false);
      expect((await ferret.push(join(world.above, 'app'), 'push', 'origin', 'HEAD:refs/heads/apples')).ok).toBe(true);
      expect(world.used()).toEqual(['ssh']);
    }
  });
});

describe('a folder no linked project holds, above repositories linked to projects of their own', () => {
  const PERSON =
    '[url "git@github.com:"]\n\tinsteadOf = gh:\n\tinsteadOf = https://github.com/\n[person]\n\town = kept\n';
  /** `app` is linked in its own project, and so is `far`, which stands elsewhere; the others nobody linked. */
  const code = async () => {
    const world = folderAbove(['app', 'app-two', 'app.github.io', 'web', 'far']);
    const linked = (name: string, at: string, extra: Partial<Repo> = {}) =>
      ({ ...project, id: name, name, path: at, repos: [row(name, { ...extra, path: '.' })] }) as unknown as ProjectInfo;
    const projects = [linked('app', join(world.above, 'app'), { via: 'work' }), linked('far', '/srv/far')];
    return { world, ferret: await started(world, projects, { person: PERSON }) };
  };

  test('every spelling of the linked one is closed for a push, for main and for a branch, before any program runs', async () => {
    const { world, ferret } = await code();
    expect(ferret.said).toContain('(acme/app as @octo)');
    expect(ferret.said).toContain('any other repository linked to a Ferretry project');
    const both = ['git@github.com:', 'https://github.com/', 'ssh://git@github.com/', 'work:', 'git@work:', 'gh:'];
    const rare = [
      'github.com:',
      'ssh://github.com/',
      'ssh://git@ssh.github.com:443/',
      'http://github.com/',
      'ssh://git@work/',
    ];
    const addresses = [
      'origin',
      ...both.flatMap(at => [`${at}acme/app`, `${at}acme/app.git`]),
      ...rare.map(at => `${at}acme/app.git`),
    ];
    for (const address of addresses)
      for (const ref of ['main', 'refs/heads/apples']) {
        const pushed = await ferret.push(join(world.above, 'app'), 'push', address, `HEAD:${ref}`);
        expect([address, pushed.ok, pushed.said.includes('start-this-ferret-in-the-own-folder-of/acme/app')]).toEqual([
          address,
          false,
          true,
        ]);
      }
    expect([world.heads('app'), world.used()]).toEqual(['', []]);
  });

  test('fetching it, and everything about the ones nobody linked, is the person’s own as before', async () => {
    const { world, ferret } = await code();
    const app = join(world.above, 'app');
    expect((await ferret.push(app, 'fetch', 'origin')).ok).toBe(true);
    for (const address of ['git@github.com:', 'https://github.com/', 'gh:', 'ssh://git@github.com/'])
      for (const name of ['app-two', 'app-two.git', 'app.github.io', 'web']) {
        const pushed = await ferret.push(
          app,
          'push',
          `${address}acme/${name}`,
          `HEAD:refs/heads/${address.replace(/[^a-z]/gu, '')}-${name.replace('.', '-')}`,
        );
        expect([address, name, pushed.ok, pushed.said.split('\n').filter(line => line.startsWith('fatal'))]).toEqual([
          address,
          name,
          true,
          [],
        ]);
      }
    expect(world.used()).toEqual(['ssh']);
    expect((await ferret.push(app, 'config', 'person.own')).out).toBe('kept\n');
  });

  test('with the settings file gone or broken nothing is pushed or fetched, and Git says so; written again, all is as before', async () => {
    const { world, ferret } = await code();
    const app = join(world.above, 'app');
    const file = join(world.root, 'closed-pushes.gitconfig');
    const text = readFileSync(file, 'utf8');
    for (const [spoil, said] of [
      [() => rmSync(file), "transport 'ssh' not allowed"],
      [() => writeFileSync(file, 'broken ['), 'bad config line 1'],
    ] as const) {
      spoil();
      for (const args of [
        ['push', 'origin', 'HEAD:main'],
        ['push', 'git@github.com:acme/web', 'HEAD:refs/heads/apples'],
        ['fetch', 'origin'],
      ]) {
        const tried = await ferret.push(app, ...args);
        expect([args[1], tried.ok, tried.said.includes(said)]).toEqual([args[1], false, true]);
      }
    }
    expect(world.used()).toEqual([]);
    expect(ferret.said).toContain('If Git says that a transport is not allowed');
    writeFileSync(file, text);
    expect((await ferret.push(app, 'push', 'git@github.com:acme/web', 'HEAD:refs/heads/apples')).ok).toBe(true);
  });

  test('a linked repository it copies there itself is closed too, though it was not below at the start', async () => {
    const { world, ferret } = await code();
    git(join(world.above, 'far'), 'push', '-q', join(world.root, 'remotes', 'acme', 'far.git'), 'HEAD:refs/heads/main');
    const before = world.heads('far');
    expect((await ferret.push(world.above, 'clone', '-q', 'gh:acme/far', 'mine')).ok).toBe(true);
    const mine = join(world.above, 'mine');
    git(mine, 'commit', '-q', '--allow-empty', '-m', 'two');
    const pushed = await ferret.push(mine, 'push', 'origin', 'HEAD:main');
    expect([pushed.ok, pushed.said.includes('own-folder-of/acme/far'), world.heads('far')]).toEqual([
      false,
      true,
      before,
    ]);
  });
});
