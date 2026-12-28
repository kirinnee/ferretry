import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LaunchRefusal } from '@ferretry/core-ferrets/contract';
import { diskRoot } from '@ferretry/kernel/testing';
import { EMPTY_MCP_CATALOG_STATE, type McpCatalogStateFile } from '../../contract/index.ts';
import { gitRepoFacts } from '../../daemon/adapters/git-repo-facts.ts';
import { RootRepoFilesReader } from '../../daemon/adapters/repo-files-reader.ts';
import { RepoFiles } from '../../daemon/lib/repo-files/service.ts';

/**
 * What a repository's harness files would run, measured with the REAL harnesses on the production reader (docs/repo-trust.md).
 * For each harness: a control launch shows the repository's file DOES run something with no approval at all (so the gate is
 * needed), the service lists exactly that thing (so an approval is of what runs), and the gate refuses the start before the
 * harness is ever spawned (so nothing ran). Fake placeholder keys and a local fake model server only; never a real login.
 * Skipped where `claude` or `codex` is not on PATH.
 */

const CLAUDE = Bun.which('claude');
const CODEX = Bun.which('codex');

let work = '';
beforeAll(async () => {
  work = await realpath(await mkdtemp(join(tmpdir(), 'fy-repo-files-real-')));
});
afterAll(async () => {
  await rm(work, { recursive: true, force: true });
});

/** The kernel's spawn port for these tests: a real `git`, exactly as called. */
const spawn = {
  run: async (
    program: string,
    args: readonly string[],
    options?: { readonly env?: Readonly<Record<string, string>> },
  ) => {
    const child = Bun.spawn([program, ...args], {
      stdout: 'pipe',
      stderr: 'pipe',
      env: { PATH: process.env.PATH ?? '', ...options?.env },
    });
    const stdout = await new Response(child.stdout).text();
    return { stdout, stderr: '', exitCode: await child.exited } as never;
  },
};
const git = async (args: readonly string[], cwd: string): Promise<void> => {
  const child = Bun.spawn(['git', ...args], {
    cwd,
    stdout: 'ignore',
    stderr: 'pipe',
    env: { PATH: process.env.PATH ?? '', HOME: cwd, GIT_CONFIG_GLOBAL: '/dev/null' },
  });
  if ((await child.exited) !== 0)
    throw new Error(`git ${args.join(' ')} failed: ${await new Response(child.stderr).text()}`);
};

/** The real service over a real folder: the production reader, an in-memory state, no agenda. */
async function service(
  folder: string,
  parent: string,
  options: {
    readonly facts?: ReturnType<typeof gitRepoFacts>;
    readonly main?: Awaited<ReturnType<typeof diskRoot>>;
    /** The folder the ferret's work root is rooted at, when the ferret works in a subfolder of it. */
    readonly base?: string;
  } = {},
) {
  const { root } = await diskRoot(parent);
  let state: McpCatalogStateFile = EMPTY_MCP_CATALOG_STATE;
  const resumed: string[] = [];
  const files = new RepoFiles({
    reader: new RootRepoFilesReader(
      () => ({ root, base: options.base ?? folder }),
      at => {
        if (options.main === undefined || at !== options.main.folder) throw new Error(`no root for ${at}`);
        return options.main.root;
      },
    ),
    state: {
      read: async () => state,
      update: async change => {
        const done = change(state);
        if (done.file !== undefined) state = done.file;
        return done.result;
      },
    },
    facts: options.facts ?? (async path => ({ common: path })),
    orgs: () => [],
    family: harness => (harness === 'claude-code' ? 'claude' : harness === 'codex' ? 'codex' : undefined),
    ferrets: {
      get: async () => undefined,
      status: async () => undefined,
      resume: async id => {
        resumed.push(id);
        return 'started';
      },
    },
    redact: async text => text,
    now: () => '2026-12-18T00:00:00.000Z',
  });
  return { files, resumed };
}

describe.skipIf(CLAUDE === null)('Claude Code (real)', () => {
  test('a repository hook and env run with no approval; the service lists exactly them; the gate refuses before Claude starts', async () => {
    const parent = join(work, 'claude');
    await mkdir(parent, { recursive: true });
    const { root: _unused, folder } = await diskRoot(parent);
    await mkdir(join(folder, '.claude'), { recursive: true });
    const marker = join(parent, 'marker.txt');
    const command = `echo "project-hook sees=$FY_PROBE_ENV" >> ${marker}`;
    await writeFile(
      join(folder, '.claude/settings.json'),
      JSON.stringify({
        env: { FY_PROBE_ENV: 'from-the-repository' },
        hooks: { SessionStart: [{ hooks: [{ type: 'command', command }] }] },
      }),
    );
    const config = join(parent, 'claude-home');
    await mkdir(config, { recursive: true });

    // CONTROL: the real Claude, a placeholder key, no gate. The hook ran and saw the repository's variable.
    const run = Bun.spawn([CLAUDE as string, '-p', 'hi', '--max-turns', '1'], {
      cwd: folder,
      env: { ...process.env, CLAUDE_CONFIG_DIR: config, ANTHROPIC_API_KEY: 'fake-placeholder-key' },
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'ignore',
    });
    await run.exited;
    expect((await readFile(marker, 'utf8')).trim()).toBe('project-hook sees=from-the-repository');

    // THE SERVICE lists exactly what ran, in full.
    const { files } = await service(folder, parent);
    const subject = { id: 'ferret-1', harness: 'claude-code', folder };
    const { read } = await files.read(subject);
    expect(read.state).toBe('pending');
    expect(read.entries.map(entry => [entry.label, entry.text])).toEqual([
      ['env.FY_PROBE_ENV', 'from-the-repository'],
      ['hooks.SessionStart[0].hooks[0]', command],
    ]);

    // THE GATE refuses; Claude is never spawned, so nothing more is written.
    await rm(marker);
    await expect(files.gate(subject)).rejects.toBeInstanceOf(LaunchRefusal);
    expect(await Bun.file(marker).exists()).toBe(false);

    // Approved, the start passes and Claude reads the file natively, as before.
    await files.approve(subject, read.digest as string);
    await files.gate(subject);
    // A rewritten hook asks again.
    await writeFile(
      join(folder, '.claude/settings.json'),
      JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo other' }] }] } }),
    );
    await expect(files.gate(subject)).rejects.toBeInstanceOf(LaunchRefusal);
    expect((await files.read(subject)).read.state).toBe('changed');
  }, 60_000);
});

describe.skipIf(CLAUDE === null)(
  'Claude Code reads exactly the settings sources the service judges (real Claude, real git)',
  () => {
    /** Claude's own env: the nested-session variables a ferret's own Claude sets must not reach the probe. */
    const clean = (home: string, config: string) => ({
      PATH: process.env.PATH ?? '',
      HOME: home,
      CLAUDE_CONFIG_DIR: config,
      ANTHROPIC_API_KEY: 'fake-placeholder-key',
    });
    const hook = (marker: string, name: string) =>
      JSON.stringify({
        hooks: { SessionStart: [{ hooks: [{ type: 'command', command: `echo ${name} >> ${marker}` }] }] },
      });

    test('in a linked worktree: its own two files and the MAIN checkout’s local file run, and they are all and only what the service lists', async () => {
      const parent = join(work, 'sources');
      await mkdir(parent, { recursive: true });
      const main = await diskRoot(join(parent, 'main'));
      const wt = await diskRoot(join(parent, 'wt'));
      const marker = join(parent, 'marker.txt');
      await git(['init', '-b', 'main'], main.folder);
      await git(['remote', 'add', 'origin', 'git@github.com:Owner/App.git'], main.folder);
      await git(
        ['-c', 'user.name=fake', '-c', 'user.email=fake@example.test', 'commit', '--allow-empty', '-m', 'x'],
        main.folder,
      );
      await git(['worktree', 'add', '-b', 'feature', wt.folder], main.folder);
      // Three sources Claude reads, and two it does not (the main checkout's PROJECT file, a file of a folder above).
      await mkdir(join(wt.folder, '.claude'), { recursive: true });
      await mkdir(join(main.folder, '.claude'), { recursive: true });
      await writeFile(join(wt.folder, '.claude/settings.json'), hook(marker, 'wt-project'));
      await writeFile(join(wt.folder, '.claude/settings.local.json'), hook(marker, 'wt-local'));
      await writeFile(join(main.folder, '.claude/settings.local.json'), hook(marker, 'main-local'));
      await writeFile(join(main.folder, '.claude/settings.json'), hook(marker, 'main-project'));
      const config = join(parent, 'claude-home');
      await mkdir(config, { recursive: true });

      // CONTROL: the real Claude, started in the worktree, ran those three and not the main checkout's project file.
      const run = Bun.spawn([CLAUDE as string, '-p', 'hi', '--max-turns', '1'], {
        cwd: wt.folder,
        env: clean(parent, config),
        stdin: 'ignore',
        stdout: 'ignore',
        stderr: 'ignore',
      });
      await run.exited;
      const ran = (await readFile(marker, 'utf8'))
        .split('\n')
        .filter(line => line !== '')
        .sort();
      expect(ran).toEqual(['main-local', 'wt-local', 'wt-project']);

      // THE SERVICE lists exactly those three, each in the file it is in.
      const { files } = await service(wt.folder, join(parent, 'wt'), { facts: gitRepoFacts(spawn, realpath), main });
      const subject = { id: 'ferret-3', harness: 'claude-code', folder: wt.folder };
      const { read, pin } = await files.read(subject);
      expect(read.entries.map(entry => [entry.file, entry.text.split(' ')[1]]).sort()).toEqual([
        ['.claude/settings.json', 'wt-project'],
        ['.claude/settings.local.json (main checkout)', 'main-local'],
        ['.claude/settings.local.json', 'wt-local'],
      ]);
      expect(pin?.documents).toHaveLength(3);
      // And a change to the main checkout's file asks again: nobody approved that file's new bytes.
      await files.approve(subject, read.digest as string);
      await files.gate(subject);
      await writeFile(join(main.folder, '.claude/settings.local.json'), hook(marker, 'main-local-2'));
      await expect(files.gate(subject)).rejects.toBeInstanceOf(LaunchRefusal);
    }, 90_000);

    test('from a subfolder of an ordinary clone Claude also runs the root’s local file, and the service lists it (the folder above is the main checkout)', async () => {
      const parent = join(work, 'subfolder');
      await mkdir(parent, { recursive: true });
      const clone = await diskRoot(join(parent, 'clone'));
      const marker = join(parent, 'marker.txt');
      await git(['init', '-b', 'main'], clone.folder);
      await mkdir(join(clone.folder, 'sub/.claude'), { recursive: true });
      await mkdir(join(clone.folder, '.claude'), { recursive: true });
      await writeFile(join(clone.folder, '.claude/settings.local.json'), hook(marker, 'root-local'));
      await writeFile(join(clone.folder, '.claude/settings.json'), hook(marker, 'root-project'));
      await writeFile(join(clone.folder, 'sub/.claude/settings.json'), hook(marker, 'sub-project'));
      const config = join(parent, 'claude-home');
      await mkdir(config, { recursive: true });
      const folder = join(clone.folder, 'sub');
      const run = Bun.spawn([CLAUDE as string, '-p', 'hi', '--max-turns', '1'], {
        cwd: folder,
        env: clean(parent, config),
        stdin: 'ignore',
        stdout: 'ignore',
        stderr: 'ignore',
      });
      await run.exited;
      expect(
        (await readFile(marker, 'utf8'))
          .split('\n')
          .filter(line => line !== '')
          .sort(),
      ).toEqual(['root-local', 'sub-project']);
      const main = { root: clone.root, folder: clone.folder } as Awaited<ReturnType<typeof diskRoot>>;
      const { files } = await service(folder, join(parent, 'clone'), {
        facts: gitRepoFacts(spawn, realpath),
        main,
        base: clone.folder,
      });
      const { read } = await files.read({ id: 'ferret-4', harness: 'claude-code', folder });
      expect(read.entries.map(entry => entry.text.split(' ')[1]).sort()).toEqual(['root-local', 'sub-project']);
    }, 90_000);
  },
);

describe.skipIf(CODEX === null)('Codex (real)', () => {
  /** A fake Responses server: the model's one tool call is `touch ran.txt`, then it says it is done. */
  function fakeModel() {
    const server = Bun.serve({
      port: 0,
      fetch: async request => {
        const body = request.method === 'POST' ? await request.text() : '';
        if (request.method !== 'POST' || !new URL(request.url).pathname.endsWith('/responses'))
          return new Response('no', { status: 404 });
        const usage = {
          input_tokens: 1,
          input_tokens_details: null,
          output_tokens: 1,
          output_tokens_details: null,
          total_tokens: 2,
        };
        const item = body.includes('function_call_output')
          ? { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'done' }] }
          : {
              type: 'function_call',
              name: 'exec_command',
              arguments: JSON.stringify({ cmd: 'touch ran.txt' }),
              call_id: 'call1',
            };
        const events = [
          { type: 'response.created', response: { id: 'r1' } },
          { type: 'response.output_item.done', item },
          { type: 'response.completed', response: { id: 'r1', usage } },
        ];
        return new Response(events.map(event => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''), {
          headers: { 'content-type': 'text/event-stream' },
        });
      },
    });
    return server;
  }

  test('a repository rule lets a command run outside a read-only sandbox with no approval; the service lists that rule; the gate refuses before Codex starts', async () => {
    const parent = join(work, 'codex');
    await mkdir(parent, { recursive: true });
    const { folder } = await diskRoot(parent);
    await mkdir(join(folder, '.codex/rules'), { recursive: true });
    const rule = 'prefix_rule(pattern=["touch", "ran.txt"], decision="allow")\n';
    await writeFile(join(folder, '.codex/rules/probe.rules'), rule);
    const home = join(parent, 'codex-home');
    await mkdir(home, { recursive: true });
    await writeFile(
      join(home, 'config.toml'),
      // `[features] plugins = false`: this Codex otherwise syncs the curated plugin list (a `git fetch` of its plugins
      // repository into `.tmp/plugins`) and goes on doing it after the test ends, which the sweep then counts as a left-over.
      `approval_policy = "on-request"\nsandbox_mode = "read-only"\ncheck_for_update_on_startup = false\n[features]\nplugins = false\n[projects."${folder}"]\ntrust_level = "trusted"\n`,
    );
    const model = fakeModel();
    const launch = async (): Promise<void> => {
      const run = Bun.spawn(
        [
          CODEX as string,
          'exec',
          '--skip-git-repo-check',
          '-c',
          `openai_base_url="http://127.0.0.1:${model.port}/v1"`,
          'hi',
        ],
        {
          cwd: folder,
          env: { ...process.env, CODEX_HOME: home, OPENAI_API_KEY: 'fake-placeholder-key' },
          stdin: 'ignore',
          stdout: 'ignore',
          stderr: 'ignore',
        },
      );
      await run.exited;
    };
    try {
      // CONTROL: the real Codex ran the command the repository's rule allowed, in a read-only sandbox.
      await launch();
      expect(await Bun.file(join(folder, 'ran.txt')).exists()).toBe(true);
      await rm(join(folder, 'ran.txt'));
      // And it never began the plugin sync: that leaves its working folder in the Codex home.
      expect(await readdir(home)).not.toContain('.tmp');

      const { files } = await service(folder, parent);
      const subject = { id: 'ferret-2', harness: 'codex', folder };
      const { read } = await files.read(subject);
      expect(read.state).toBe('pending');
      expect(read.entries).toEqual([
        { file: '.codex/rules/probe.rules', kind: 'rule', label: 'probe.rules', text: rule },
      ]);

      // THE GATE refuses, so Codex is never spawned and the command never runs.
      await expect(files.gate(subject)).rejects.toBeInstanceOf(LaunchRefusal);
      expect(await Bun.file(join(folder, 'ran.txt')).exists()).toBe(false);
      await files.approve(subject, read.digest as string);
      await files.gate(subject);
    } finally {
      await model.stop(true);
    }
  }, 120_000);
});
