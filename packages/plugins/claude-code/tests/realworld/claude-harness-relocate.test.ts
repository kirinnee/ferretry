/**
 * The REAL installed `claude` resumes a conversation the relocation unpacked (see
 * `tests/integration/claude-harness-relocate.test.ts` for every pack and unpack behaviour, proved without it).
 *
 * Realworld, because the outcome depends on the machine's Claude Code as much as on this code. It is SKIPPED, with the
 * reason printed, when no `claude` is on PATH (the CI runners install none). Nothing reaches the network: the model API
 * is a loopback stub, the homes are synthetic and the key is a fixture string.
 */
import { describe, expect, test } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FerretId } from '@ferretry/kernel/contract';
import { claudeProjectFolder } from '../../daemon/lib/harness/claude-path.ts';
import {
  NEW_ID,
  A_FOLDER,
  spelled,
  rig,
  machine,
  spec,
  seedSource,
  poolFiles,
  freshFixtureEachTest,
} from '../integration/support/relocate-rig.ts';

const CLAUDE = Bun.which('claude');
if (CLAUDE === null)
  console.log('skipped: no `claude` on PATH, so the installed Claude Code cannot be asked to resume');

freshFixtureEachTest();

/** The ports a test daemon may take (rules: 7480-7499 only). */
const STUB_PORTS = Array.from({ length: 20 }, (_, index) => 7480 + index);

/** A loopback stand-in for the model API: it answers "OK" in the streaming shape and keeps every request body it was sent. */
function stub(): { readonly url: string; readonly bodies: string[]; readonly stop: () => void } {
  const bodies: string[] = [];
  const sse = (event: string, data: unknown) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  const answer = (streaming: boolean): Response => {
    const message = {
      id: 'msg_stub',
      type: 'message',
      role: 'assistant',
      model: 'claude-stub',
      content: [] as unknown[],
      stop_reason: null as string | null,
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    };
    if (!streaming)
      return Response.json({ ...message, content: [{ type: 'text', text: 'OK' }], stop_reason: 'end_turn' });
    const text =
      sse('message_start', { type: 'message_start', message }) +
      sse('content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }) +
      sse('content_block_delta', {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'text_delta', text: 'OK' },
      }) +
      sse('content_block_stop', { type: 'content_block_stop', index: 0 }) +
      sse('message_delta', {
        type: 'message_delta',
        delta: { stop_reason: 'end_turn', stop_sequence: null },
        usage: { output_tokens: 1 },
      }) +
      sse('message_stop', { type: 'message_stop' });
    return new Response(text, { headers: { 'content-type': 'text/event-stream' } });
  };
  for (const port of STUB_PORTS) {
    try {
      const server = Bun.serve({
        hostname: '127.0.0.1',
        port,
        fetch: async request => {
          const body = await request.text();
          bodies.push(body);
          if (new URL(request.url).pathname.endsWith('/count_tokens')) return Response.json({ input_tokens: 1 });
          return answer((JSON.parse(body || '{}') as { stream?: boolean }).stream === true);
        },
      });
      return { url: `http://127.0.0.1:${port}`, bodies, stop: () => void server.stop(true) };
    } catch {
      // That port is taken: the next one of the allowed range.
    }
  }
  throw new Error('no loopback port of 7480-7499 is free');
}

/** The installed `claude` run in a BUILT environment: nobody's CLAUDE_CONFIG_DIR, no proxy, no real key, only the loopback stub. */
async function runClaude(input: {
  readonly args: readonly string[];
  readonly cwd: string;
  readonly config: string;
  readonly home: string;
  readonly url: string;
}): Promise<{ readonly code: number; readonly out: string; readonly err: string }> {
  await mkdir(input.home, { recursive: true });
  const child = Bun.spawn(['claude', ...input.args, '--output-format', 'text'], {
    cwd: input.cwd,
    stdin: 'ignore',
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      PATH: Bun.env.PATH ?? '',
      HOME: input.home,
      CLAUDE_CONFIG_DIR: input.config,
      ANTHROPIC_BASE_URL: input.url,
      ANTHROPIC_API_KEY: 'sk-ant-FIXTURE-NOT-A-KEY',
      NO_PROXY: '127.0.0.1',
      DISABLE_AUTOUPDATER: '1',
      DISABLE_TELEMETRY: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
    },
  });
  const timer = setTimeout(() => child.kill(), 90_000);
  const [code, out, err] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  clearTimeout(timer);
  return { code, out, err };
}

describe.skipIf(CLAUDE === null)('the installed Claude Code resumes an unpacked conversation', () => {
  test('claude -p --resume finds it in the new folder and sends the carried history to a loopback stub', async () => {
    const a = await machine('a');
    const b = await machine('b');
    const bFolder = join(rig.fixture, 'b/worktrees/app-wt');
    await mkdir(bFolder, { recursive: true });
    await seedSource(a);
    const packed = await a.harness.packConversation!('src' as FerretId);
    if (!packed.ok) throw new Error(packed.error.reason);
    const target = spec(b, 'dst', bFolder, NEW_ID);
    // The home Claude runs in is the one a launch prepares: its `projects` link reaches the pool the pack was unpacked into.
    await b.harness.prepareHome(target);
    const done = await b.harness.unpackConversation!(target, packed.value);
    if (!done.ok) throw new Error(done.error.reason);

    const server = stub();
    const resume = (id: string) =>
      runClaude({
        args: ['-p', 'and now?', '--resume', id],
        cwd: bFolder,
        config: b.homeOf('dst'),
        home: join(rig.fixture, 'b/home'),
        url: server.url,
      });
    try {
      // The control: a conversation id nobody unpacked is not resumed, so the run below proves the unpacked file did it.
      const missing = await resume('7e3f9a10-5b2c-4d8e-9f01-123456789abc');
      expect(missing.code).not.toBe(0);
      expect(server.bodies.some(body => body.includes('question 1'))).toBe(false);

      const resumed = await resume(NEW_ID);
      expect(resumed.code).toBe(0);
      expect(resumed.out).toContain('OK');
      const sent = server.bodies.find(body => body.includes('and now?'));
      expect(sent).toBeDefined();
      for (const carried of ['question 1', 'answer 1', 'question 3', 'answer 3']) expect(sent).toContain(carried);
      expect(sent).not.toContain(A_FOLDER);
    } finally {
      server.stop();
    }
  }, 120_000);
});

describe.skipIf(CLAUDE === null)('a conversation moved with the installed Claude Code', () => {
  test('a 328-character folder is spelled the way Claude spells it (hashed), and the real claude resumes it there', async () => {
    const a = await machine('a');
    const b = await machine('b');
    await seedSource(a);
    const packed = await a.harness.packConversation!('src' as FerretId);
    if (!packed.ok) throw new Error(packed.error.reason);
    const longFolder = join(
      rig.fixture,
      'b/worktrees',
      'd0'.padEnd(100, 'x'),
      'd1'.padEnd(100, 'x'),
      'd2'.padEnd(60, 'x'),
    );
    expect(longFolder.length).toBeGreaterThan(300);
    await mkdir(longFolder, { recursive: true });
    const target = spec(b, 'dst', longFolder, NEW_ID);
    await b.harness.prepareHome(target);
    const done = await b.harness.unpackConversation!(target, packed.value);
    if (!done.ok) throw new Error(done.error.reason);
    const spelling = claudeProjectFolder(longFolder);
    expect(spelling).toHaveLength(207);
    expect(await poolFiles(b)).toEqual([`${spelling}/${NEW_ID}.jsonl`]);

    const server = stub();
    try {
      const resumed = await runClaude({
        args: ['-p', 'and now?', '--resume', NEW_ID],
        cwd: longFolder,
        config: b.homeOf('dst'),
        home: join(rig.fixture, 'b/home'),
        url: server.url,
      });
      expect(resumed.err).toBe('');
      expect(resumed.code).toBe(0);
      const sent = server.bodies.find(body => body.includes('and now?'));
      for (const carried of ['question 1', 'answer 3']) expect(sent).toContain(carried);
    } finally {
      server.stop();
    }
  }, 120_000);

  test('a conversation the real `claude --worktree` wrote leaves no path of the source checkout, and the real claude resumes it', async () => {
    const a = await machine('a');
    const b = await machine('b');
    const source = join(rig.fixture, 'a-src');
    const repo = join(source, 'repo');
    await mkdir(repo, { recursive: true });
    const git = (...args: string[]) =>
      Bun.spawnSync(['git', '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', ...args], {
        cwd: repo,
        env: { PATH: Bun.env.PATH ?? '', HOME: join(source, 'home'), GIT_CONFIG_NOSYSTEM: '1' },
      });
    await writeFile(join(repo, 'notes.txt'), 'a file\n');
    for (const args of [
      ['init', '-q', '-b', 'main'],
      ['add', '.'],
      ['commit', '-qm', 'start'],
    ])
      git(...args);

    const server = stub();
    let transcript: string;
    const worktree = join(repo, '.claude/worktrees/wt1');
    try {
      // Machine A's ferret runs the REAL `claude --worktree`: its home is the one a launch prepares, so the conversation
      // lands in A's pool exactly where a started ferret's does.
      await a.harness.prepareHome(spec(a, 'src', repo));
      const wrote = await runClaude({
        args: ['--worktree', 'wt1', '-p', 'first question about the worktree'],
        cwd: repo,
        config: a.homeOf('src'),
        home: join(source, 'home'),
        url: server.url,
      });
      expect(wrote.code).toBe(0);
      const written = (await poolFiles(a)).filter(name => name.startsWith(`${spelled(worktree)}/`));
      expect(written).toHaveLength(1);
      const id = (written[0] ?? '').split('/')[1]?.replace(/\.jsonl$/u, '') ?? '';
      await writeFile(join(a.homeOf('src'), 'conversation.json'), JSON.stringify({ format: 1, id, cwd: worktree }));
      transcript = await readFile(a.pool(`projects/${written[0]}`), 'utf8');
      // The fixture is a REAL worktree transcript: the checkout it entered from is not the folder it worked in.
      const state = transcript
        .split('\n')
        .filter(line => line.startsWith('{'))
        .map(line => JSON.parse(line) as Record<string, any>)
        .find(record => record.type === 'worktree-state');
      expect(state?.worktreeSession.originalCwd).toBe(repo);
      expect(state?.worktreeSession.preEnterOriginalCwd).toBe(repo);
      expect(state?.worktreeSession.worktreePath).toBe(worktree);
      expect(transcript).toContain(repo);

      const packed = await a.harness.packConversation!('src' as FerretId);
      if (!packed.ok) throw new Error(packed.error.reason);
      // Machine B holds the project as a git checkout with a worktree of it (the folder the ferret works in), as a moved
      // ferret's folder is: Claude Code refuses to resume a worktree conversation from a folder that is no git worktree.
      const bRepo = join(rig.fixture, 'b/checkout');
      const bFolder = join(rig.fixture, 'b/worktrees/app-wt');
      await mkdir(bRepo, { recursive: true });
      const gitB = (...args: string[]) =>
        Bun.spawnSync(['git', '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid', ...args], {
          cwd: bRepo,
          env: { PATH: Bun.env.PATH ?? '', HOME: join(rig.fixture, 'b/home'), GIT_CONFIG_NOSYSTEM: '1' },
        });
      await writeFile(join(bRepo, 'notes.txt'), 'a file\n');
      for (const args of [
        ['init', '-q', '-b', 'main'],
        ['add', '.'],
        ['commit', '-qm', 'start'],
        ['worktree', 'add', '-q', bFolder],
      ])
        gitB(...args);
      const target = spec(b, 'dst', bFolder, NEW_ID);
      await b.harness.prepareHome(target);
      const done = await b.harness.unpackConversation!(target, packed.value);
      if (!done.ok) throw new Error(done.error.reason);

      // Every file B holds for it: no folder of the source checkout, as a path or as Claude's dashed spelling of one, no
      // old id, and none of machine A's own folders either.
      const unpacked = await readFile(b.pool(`projects/${spelled(bFolder)}/${NEW_ID}.jsonl`), 'utf8');
      for (const gone of [source, spelled(source), id, a.fyHome]) expect(unpacked).not.toContain(gone);
      const records = unpacked
        .split('\n')
        .filter(line => line.startsWith('{'))
        .map(line => JSON.parse(line) as Record<string, any>);
      // The binding to the source checkout is not carried: Claude refuses to resume into a worktree that is the checkout it
      // launched from, and the checkout this conversation was entered from is not on B.
      expect(records.some(record => record.type === 'worktree-state')).toBe(false);
      for (const record of records) if (typeof record.cwd === 'string') expect(record.cwd).toBe(bFolder);

      // And the real Claude Code carries the conversation on in the new folder.
      const resumed = await runClaude({
        args: ['-p', 'and now?', '--resume', NEW_ID],
        cwd: bFolder,
        config: b.homeOf('dst'),
        home: join(rig.fixture, 'b/home'),
        url: server.url,
      });
      expect(resumed.err).toBe('');
      expect(resumed.code).toBe(0);
      const sent = server.bodies.find(body => body.includes('and now?'));
      expect(sent).toContain('first question about the worktree');
      expect(sent).not.toContain(source);
    } finally {
      server.stop();
    }
  }, 180_000);
});
