import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChildEnvironment, FerretId } from '@ferretry/kernel/contract';
import type { LaunchSpec } from '@ferretry/core-ferrets/contract';
import { HOME_FILES, homeText } from '../../daemon/lib/harness/launch.ts';
import { claudeRun } from '../../daemon/lib/harness/run.ts';
import { parseTail } from '../../daemon/lib/harness/transcript.ts';

/**
 * WHICH EFFORT THE REAL CLAUDE CODE SENDS for a launch as Ferretry builds it (`homeText` writes the home, `claudeRun` the command),
 * read from the request itself at a local made-up model server with a made-up key; nothing leaves the machine. MEASURED on 2.1.327 and
 * 2.1.353: the `effortLevel` of the home's own `settings.json` reaches no request, so a pick kept only there was lost without a word.
 * Skipped where there is no `claude` on PATH.
 */
const CLAUDE = Bun.which('claude');
const MODEL = 'claude-sonnet-5-5';

let root = '';
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'fy-launch-effort-'));
});
afterAll(async () => {
  await rm(root, { recursive: true, force: true });
});

/** The efforts of every request one short `-p` turn makes, with the command changed by `edit`. */
async function sent(
  name: string,
  picked: string | undefined,
  own: Record<string, unknown>,
  edit: (words: readonly string[]) => readonly string[] = words => words,
  prompt = 'say hi',
): Promise<readonly string[]> {
  const efforts: string[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const body = (await request.json().catch(() => ({}))) as { output_config?: { effort?: string }; model?: string };
      if (body.model === MODEL) efforts.push(body.output_config?.effort ?? 'none');
      return Response.json({
        id: 'msg_1',
        type: 'message',
        role: 'assistant',
        model: MODEL,
        content: [{ type: 'text', text: 'ok' }],
        stop_reason: 'end_turn',
        usage: { input_tokens: 1, output_tokens: 1 },
      });
    },
  });
  try {
    const home = join(root, name);
    const folder = join(home, 'work');
    await mkdir(folder, { recursive: true, mode: 0o700 });
    await mkdir(join(home, 'skills', 'deep'), { recursive: true });
    await writeFile(
      join(home, 'skills', 'deep', 'SKILL.md'),
      '---\nname: deep\ndescription: says hi with much thought\neffort: max\n---\nSay hi.\n',
    );
    const settings = new Map([['mine', { settings: own }]]) as never;
    const text = homeText({
      folder,
      permissionMode: 'auto',
      instructions: [],
      parts: [],
      settings,
      hooks: new Map(),
      effort: picked,
    });
    await writeFile(join(home, HOME_FILES.settings), text.settings);
    await writeFile(join(home, HOME_FILES.overlay), text.overlay);
    await writeFile(join(home, HOME_FILES.claudeJson), text.claudeJson);
    await writeFile(join(home, HOME_FILES.mcp), JSON.stringify({ mcpServers: {} }));
    const run = claudeRun({
      spec: {
        ferret: 'f1' as FerretId,
        folder,
        home,
        parts: [],
        model: MODEL,
        ...(picked === undefined ? {} : { effort: picked }),
      } as unknown as LaunchSpec,
      env: { names: [] } as unknown as ChildEnvironment,
      binary: CLAUDE as string,
      inputs: { permissionMode: 'auto', settings, hooks: new Map(), dangerousRmWaiver: false },
      tokenLogin: false,
      conversation: { kind: 'new', id: crypto.randomUUID() },
    });
    const [program, ...args] = edit(run.start.command) as [string, ...string[]];
    const child = Bun.spawn([Bun.which(program) ?? program, ...args, '-p', prompt], {
      cwd: folder,
      env: {
        PATH: process.env.PATH ?? '',
        HOME: home,
        ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.port}`,
        ANTHROPIC_AUTH_TOKEN: 'made-up',
        CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      },
      stdin: 'ignore',
      stdout: 'ignore',
      stderr: 'ignore',
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), 60_000);
    await child.exited;
    clearTimeout(timer);
    return [...new Set(efforts)];
  } finally {
    server.stop(true);
  }
}

/** The levels set by a command, as the turn watch reads them from the transcripts under one home. */
async function set(name: string): Promise<readonly (string | undefined)[]> {
  const found = await Array.fromAsync(
    new Bun.Glob('**/projects/**/*.jsonl').scan({ cwd: join(root, name), dot: true }),
  );
  expect(found).toHaveLength(1);
  const texts = await Promise.all(found.map(async file => await Bun.file(join(root, name, file)).text()));
  return texts.flatMap(text =>
    parseTail(text, false).flatMap(record => (record.kind === 'settings' ? [record.setEffort] : [])),
  );
}

describe.skipIf(CLAUDE === null)('a level nobody set in the pane (real Claude Code)', () => {
  test('a skill that names its own level sends it for its turn, and it is no choice of the person', async () => {
    expect(await sent('skill', 'low', {}, words => words, '/deep')).toEqual(['max']);
    expect(await set('skill')).toEqual([]);
  }, 60_000);

  test('nor is a message that asks for more thinking by a word', async () => {
    await sent('word', 'low', {}, words => words, 'ultrathink: say hi');
    expect(await set('word')).toEqual([]);
  }, 60_000);

  test('CONTROL: the command itself is read as one', async () => {
    await sent('typed', 'low', {}, words => words, '/effort high');
    expect(await set('typed')).toEqual(['high']);
  }, 60_000);
});

describe.skipIf(CLAUDE === null)('the effort of a launch reaches the model (real Claude Code)', () => {
  test('a picked level is the one that is sent, over the level of the person’s own settings; max too', async () => {
    expect(await sent('low', 'low', { effortLevel: 'high' })).toEqual(['low']);
    expect(await sent('max', 'max', {})).toEqual(['max']);
  }, 120_000);

  test('with nothing picked it is the level of the person’s own settings, and the model’s default where they say none', async () => {
    expect(await sent('own', undefined, { effortLevel: 'low' })).toEqual(['low']);
    expect(await sent('none', undefined, {})).toEqual(['medium']);
  }, 120_000);

  test('CONTROL: without the flag the same home sends the default, so the flag is what carries it', async () => {
    const bare = (words: readonly string[]) =>
      words.filter((word, at) => word !== '--effort' && words[at - 1] !== '--effort');
    expect(await sent('bare', 'low', { effortLevel: 'low' }, bare)).toEqual(['medium']);
  }, 60_000);
});
