import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LaunchRefusal } from '@ferretry/core-ferrets/contract';
import { diskRoot } from '@ferretry/kernel/testing';
import { EMPTY_MCP_CATALOG_STATE, type McpCatalogStateFile } from '../../contract/index.ts';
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

/** The real service over a real folder: the production reader, an in-memory state, no agenda. */
async function service(folder: string, parent: string) {
  const { root } = await diskRoot(parent);
  let state: McpCatalogStateFile = EMPTY_MCP_CATALOG_STATE;
  const resumed: string[] = [];
  const files = new RepoFiles({
    reader: new RootRepoFilesReader(() => ({ root, base: folder })),
    state: {
      read: async () => state,
      update: async change => {
        const done = change(state);
        if (done.file !== undefined) state = done.file;
        return done.result;
      },
    },
    facts: async path => ({ common: path }),
    family: harness => (harness === 'claude-code' ? 'claude' : harness === 'codex' ? 'codex' : undefined),
    ferrets: { get: async () => undefined, resume: async id => void resumed.push(id) === undefined },
    redact: async text => text,
    now: () => '2026-12-18T00:00:00.000Z',
  });
  return { files, resumed };
}

describe.skipIf(CLAUDE === undefined)('Claude Code (real)', () => {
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

describe.skipIf(CODEX === undefined)('Codex (real)', () => {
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
      `approval_policy = "on-request"\nsandbox_mode = "read-only"\ncheck_for_update_on_startup = false\n[projects."${folder}"]\ntrust_level = "trusted"\n`,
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
