/**
 * THE SWAP UNDER A RUNNING FERRET, on a real home with the real programs: an earlier pin is installed (Claude Code 2.1.337, from
 * the registry, checked against the SHA-256 the earlier release.ts carried), a real `claude` of that version is RUNNING (a ferret
 * mid-turn, answered by a loopback stand-in model with a made-up key), then the program with the new pin arrives: the real
 * background download of the pinned version runs beside it. Nothing may be switched or removed under the running ferret: it must
 * go on to search in files and start a subagent, and a ferret started
 * before the swap gets the earlier version, one started after it the pinned one. Only then, with nobody running from it, is the
 * earlier folder removed.
 *
 * It downloads ~360 MB and runs only when `FY_REALWORLD_PINNED_SWAP` names a fresh empty folder to use as the machine (left for
 * the caller to delete). Without it the test is skipped, with the reason printed. No sign-in, no real credential, no real model.
 */
import { createHash } from 'node:crypto';
import { describe, expect, test } from 'bun:test';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { bunSpawn } from '@ferretry/kernel/host';
import { nodeFs } from '../../../../core/kernel/host/adapters/node-fs.ts';
import { rootsPortFor } from '../../../../core/kernel/host/roots.ts';
import type { KernelPorts } from '@ferretry/kernel/contract';
import { pinnedClaude, START_GRACE_MS, SWEEP_EVERY_MS } from '../../daemon/adapters/pinned-claude.ts';
import { CLAUDE_VERSION } from '../../daemon/lib/release.ts';

const machine = process.env['FY_REALWORLD_PINNED_SWAP'];
if (machine === undefined) console.log('skipped: FY_REALWORLD_PINNED_SWAP names no throwaway folder');

/** The earlier pin: the exact linux-x64 release the previous release.ts carried (2.1.337). */
const EARLIER = {
  version: '2.1.337',
  url: 'https://registry.npmjs.org/@anthropic-ai/claude-code-linux-x64/-/claude-code-linux-x64-2.1.337.tgz',
  bytes: 196_161_336,
  sha256: '707ad7e061a871d06bb8bc6ef2d0b8ea9b75402b106bfc31fae0b3e0806740e9',
};
const NEEDLE = 'needle-found-xyz';
const KEY = 'sk-made-up-pin-row-0000000000000000';

/** A loopback stand-in for the model API: R runs a Bash, then (held by the model until the swap is over) a search in files, then a subagent, then says R-DONE. */
function standInModel() {
  const seen = {
    grep: false,
    subagent: false,
    held: false,
    steps: [] as string[],
    requests: [] as string[],
    results: [] as string[],
  };
  /** The model holds its answer to the step after the first tool, so the ferret is MID-TURN (waiting on the model) at the swap. */
  const gate = Promise.withResolvers<void>();
  const enc = new TextEncoder();
  const sse = (event: string, data: object) => `event: ${event}\ndata: ${JSON.stringify({ type: event, ...data })}\n\n`;
  const textOf = (content: unknown): string =>
    typeof content === 'string'
      ? content
      : ((content ?? []) as { type: string; text?: string; content?: unknown }[])
          .map(block =>
            block.type === 'text' ? (block.text ?? '') : block.type === 'tool_result' ? textOf(block.content) : '',
          )
          .join('\n');
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    idleTimeout: 120,
    fetch: async request => {
      const path = new URL(request.url).pathname;
      const raw = await request.text();
      if (path.endsWith('/count_tokens')) return Response.json({ input_tokens: 1 });
      const body = JSON.parse(raw || '{}') as {
        model?: string;
        stream?: boolean;
        tools?: { name: string }[];
        messages?: { role: string; content: unknown }[];
      };
      const messages = body.messages ?? [];
      const names = (body.tools ?? []).map(tool => tool.name);
      const everything = messages.map(message => textOf(message.content)).join('\n');
      if (
        everything.includes(NEEDLE) &&
        messages.some(m => Array.isArray(m.content) && textOf(m.content).includes(NEEDLE))
      )
        seen.grep = true;
      if (
        /SUB-OK/u.test(
          messages
            .filter(m => m.role === 'user')
            .map(m => textOf(m.content))
            .join('\n'),
        )
      )
        seen.subagent = true;
      const firstUser = messages.find(message => message.role === 'user');
      const first = firstUser === undefined ? '' : textOf(firstUser.content);
      const last = messages.at(-1);
      if (last?.role === 'user' && Array.isArray(last.content))
        seen.results.push(textOf(last.content).replace(/\s+/gu, ' ').slice(0, 160));
      seen.requests.push(
        `${new Date().toISOString().slice(14, 19)} tools=${names.length} msgs=${messages.length} first=${first.slice(0, 40).replace(/\s+/gu, ' ')}`,
      );
      let blocks: ({ text: string } | { tool: string; input: unknown })[];
      if (!names.includes('Bash')) blocks = [{ text: 'OK' }];
      // The main conversation always holds the typed prompt; anything else with the main tools is the subagent.
      else if (!raw.includes('R-START')) blocks = [{ text: 'SUB-OK' }];
      else {
        // Which step: the assistant messages so far (the one typed prompt is the first message; other user messages may be injected).
        const step = messages.filter(message => message.role === 'assistant').length;
        const taskTool = ['Task', 'Agent'].find(name => names.includes(name)) ?? 'Task';
        const STEPS: ({ text: string } | { tool: string; input: unknown })[][] = [
          [{ tool: 'Bash', input: { command: 'echo r-start', description: 'first step' } }],
          [
            {
              tool: 'Bash',
              input: {
                command: `grep -rn needle-found ${process.env['PIN_ROW_WORK']}`,
                description: 'search in files',
              },
            },
          ],
          [
            {
              tool: taskTool,
              input: { description: 'ping', subagent_type: 'general-purpose', prompt: 'SUBAGENT-PING please answer' },
            },
          ],
          [{ text: 'R-DONE' }],
        ];
        blocks = STEPS[step] ?? [{ text: 'R-DONE' }];
        if (step === 1) {
          seen.held = true;
          await gate.promise;
        }
        seen.steps.push(`step${step}:${'tool' in (blocks[0] ?? {}) ? (blocks[0] as { tool: string }).tool : 'text'}`);
      }
      const message = {
        id: `msg_${Date.now()}`,
        type: 'message',
        role: 'assistant',
        model: body.model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 100, output_tokens: 1 },
      };
      const stream = new ReadableStream({
        start(controller) {
          const put = (event: string, data: object) => controller.enqueue(enc.encode(sse(event, data)));
          put('message_start', { message });
          let tool = false;
          for (const [index, block] of blocks.entries()) {
            if ('text' in block) {
              put('content_block_start', { index, content_block: { type: 'text', text: '' } });
              put('content_block_delta', { index, delta: { type: 'text_delta', text: block.text } });
            } else {
              tool = true;
              put('content_block_start', {
                index,
                content_block: { type: 'tool_use', id: `toolu_${Date.now()}_${index}`, name: block.tool, input: {} },
              });
              put('content_block_delta', {
                index,
                delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) },
              });
            }
            put('content_block_stop', { index });
          }
          put('message_delta', {
            delta: { stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null },
            usage: { output_tokens: 40 },
          });
          put('message_stop', {});
          controller.close();
        },
      });
      return new Response(stream, { headers: { 'content-type': 'text/event-stream' } });
    },
  });
  return { seen, port: server.port, release: () => gate.resolve(), stop: () => server.stop(true) };
}

describe.skipIf(machine === undefined)('the pinned swap under a running ferret, on a real home', () => {
  test('a running ferret keeps its program through the swap; new ferrets follow it; the folder goes when nobody runs from it', async () => {
    const home = `${machine}/home`;
    const downloads = `${home}/state/claude-code/downloads`;
    const work = `${machine}/work`;
    await mkdir(downloads, { recursive: true });
    await mkdir(work, { recursive: true });
    await writeFile(`${work}/notes.txt`, `${NEEDLE}\n`);
    process.env['PIN_ROW_WORK'] = work;
    const spawn = bunSpawn({ PATH: '/usr/bin:/bin', HOME: `${machine}/user` });
    let fetches = 0;
    const kernel = {
      fetch: {
        request: async (url: string | URL, init?: RequestInit) => {
          fetches += 1;
          return await fetch(url, init);
        },
      },
      roots: rootsPortFor(
        nodeFs(() => 'r'),
        { home, plugin: 'claude-code', worktrees: `${home}-worktrees` },
        ['downloads'],
        () => undefined,
      ),
      spawn,
    } as unknown as Pick<KernelPorts, 'fetch' | 'roots' | 'spawn'>;
    const row = (text: string) => console.log(`ROW ${text}`);
    /** Every broken promise is recorded and printed, so one run shows ALL of what went wrong, then fails once at the end. */
    const problems: string[] = [];
    const check = (ok: boolean, what: string) => {
      if (!ok) problems.push(what);
    };
    const folders = async () => (await readdir(`${downloads}/claude-code`).catch(() => [])).toSorted();
    const printed = async (path: string) => (await spawn.run(path, ['--version'], {})).stdout.trim();

    // ── the earlier pin, installed the way an earlier Ferretry installed it ──────────────────────────────────────────────
    const archive = new Uint8Array(await (await fetch(EARLIER.url)).arrayBuffer());
    expect(archive.byteLength).toBe(EARLIER.bytes);
    expect(createHash('sha256').update(archive).digest('hex')).toBe(EARLIER.sha256);
    const older = `${downloads}/claude-code/${EARLIER.version}`;
    await mkdir(older, { recursive: true });
    await writeFile(`${machine}/earlier.tgz`, archive);
    expect((await spawn.run('tar', ['-xzf', `${machine}/earlier.tgz`, '-C', older], {})).exitCode).toBe(0);
    const olderClaude = `${older}/package/claude`;
    row(
      `earlier pin installed: ${EARLIER.version} sha256 ${EARLIER.sha256} -> claude --version: ${await printed(olderClaude)}`,
    );

    // ── R: a real ferret on the earlier program, mid-turn ────────────────────────────────────────────────────────────────
    const model = standInModel();
    const clock = { now: 0 };
    const pinned = pinnedClaude(kernel, undefined, { now: () => clock.now });
    const forR = await pinned.located();
    expect(forR).toBe(olderClaude);
    const environment = {
      PATH: '/usr/bin:/bin',
      HOME: `${machine}/home-r`,
      CLAUDE_CONFIG_DIR: `${machine}/home-r/.claude`,
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${model.port}`,
      ANTHROPIC_API_KEY: KEY,
      DISABLE_AUTOUPDATER: '1',
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
      NO_PROXY: '127.0.0.1',
      CI: '1',
    };
    await mkdir(`${machine}/home-r`, { recursive: true });
    const r = Bun.spawn(
      [
        forR as string,
        '-p',
        'R-START do the steps',
        '--permission-mode',
        'bypassPermissions',
        '--model',
        'claude-sonnet-4-5',
      ],
      {
        cwd: work,
        env: environment,
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    const rOut = new Response(r.stdout).text();
    const rErr = new Response(r.stderr).text();
    // R is mid-turn once its first tool is done and it waits for the model (which holds that answer until the swap is over).
    for (let wait = 0; wait < 240 && !model.seen.held; wait += 1) await Bun.sleep(500);
    expect(model.seen.held).toBe(true);
    row(`R running on ${EARLIER.version} (pid ${r.pid}), mid-turn; model steps so far: ${model.seen.steps.join(' ')}`);

    // ── N1: a ferret started before the swap ─────────────────────────────────────────────────────────────────────────────
    const forN1 = await pinned.located();
    row(`N1 started before the swap runs ${await printed(forN1 as string)} (${forN1})`);

    // ── the swap: the real background download of the pinned version, beside R ───────────────────────────────────────────
    await pinned.refreshed();
    const afterDownload = await folders();
    row(
      `download done (fetches: ${fetches}); folders: ${afterDownload.join(', ')}; R still running: ${r.exitCode === null}`,
    );
    check(
      afterDownload.join() === [EARLIER.version, CLAUDE_VERSION].toSorted().join(),
      `after the download the folders are ${afterDownload.join(', ')}`,
    );

    // ── N2: a ferret started after the swap (past the start grace) ──────────────────────────────────────────────────────
    clock.now += START_GRACE_MS + 1;
    const forN2 = await pinned.located();
    row(`N2 started after the swap runs ${await printed(forN2 as string)} (${forN2})`);
    await pinned.refreshed();
    row(`R is running from the earlier folder, so it stays: folders ${(await folders()).join(', ')}`);
    check(
      (await folders()).join() === [EARLIER.version, CLAUDE_VERSION].toSorted().join(),
      'the folder of the running ferret was removed',
    );

    model.release();
    // ── R goes on: it must search in files (the program, still on disk, keeps working) and start a subagent ───────────
    const code = await Promise.race([r.exited, Bun.sleep(150_000).then(() => 'timeout' as const)]);
    // Only our own child, by the handle we hold (never by name).
    if (code === 'timeout') r.kill('SIGTERM');
    const out = await Promise.race([rOut, Bun.sleep(5_000).then(() => '')]);
    const err = await Promise.race([rErr, Bun.sleep(5_000).then(() => '')]);
    row(`tool results the model was handed: ${model.seen.results.join(' | ')}`);
    row(
      `R ended: exit ${String(code)}; model saw the search result: ${model.seen.grep}; the subagent answered: ${model.seen.subagent}; steps: ${model.seen.steps.join(' ')}`,
    );
    row(`R said: ${out.trim().slice(-80)}`);
    if (code !== 0) row(`R stderr: ${err.trim().slice(-300)}`);
    model.stop();
    check(code === 0, `R ended with ${String(code)}`);
    check(out.includes('R-DONE'), 'R did not finish its turn');
    check(model.seen.grep, "R's search in files did not work");
    check(model.seen.subagent, "R's subagent did not answer");

    // ── nobody runs from the earlier folder any more: a later look removes it ───────────────────────────────────────────
    clock.now += SWEEP_EVERY_MS + 1;
    check((await pinned.located()) === forN2, 'the next look hands out another program');
    await pinned.refreshed();
    row(`R ended; the next look removed it: folders ${(await folders()).join(', ')}; fetches in total: ${fetches}`);
    check((await folders()).join() === CLAUDE_VERSION, 'the earlier folder was not removed once nobody ran from it');
    row(`problems: ${problems.length === 0 ? 'none' : problems.join('; ')}`);
    expect(problems).toEqual([]);
  }, 900_000);
});
