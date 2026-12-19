// Free mode's one bash tool and the credentials the agent process holds: `env` and `/proc/$PPID/environ` show only [redacted:NAME].
import { describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, readFileSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ModelMessage, ToolHost, ToolOutcome } from '../../../contract/index.ts';
import { emptyHost, Loop, never, rig, spec, type Rig } from '../../support/free/loop.ts';
import { cleanScratch, scratch } from '../../support/free/tmp.ts';

cleanScratch();

const SESSION = 'session-token-value-0001';
const PROVIDER = 'sk-live-0123456789abcdef';
const SERVICE = 'service-secret-value-02';
const env = (extra: Record<string, string> = {}): Record<string, string | undefined> => ({
  PATH: process.env.PATH,
  HOME: '/tmp',
  FY_SESSION_TOKEN: SESSION,
  ANTHROPIC_AUTH_TOKEN: PROVIDER,
  MY_SERVICE_SECRET: SERVICE,
  ...extra,
});
const bashText = async (r: Rig, command: string): Promise<string> =>
  (await r.driver.tools(emptyHost).call('bash', { command, description: 'x' }, never)).text;

describe('bash in free mode holds no credential', () => {
  test('env shows the session token only as [redacted:NAME]; credential-looking names are not there at all', async () => {
    const r = rig({ options: { env: env(), secretVars: ['ANTHROPIC_AUTH_TOKEN'] } });
    const out = await bashText(r, 'env; test -n "$FY_SESSION_TOKEN" && echo present');
    expect(out).toContain('FY_SESSION_TOKEN=[redacted:FY_SESSION_TOKEN]');
    expect(out).toContain('present');
    expect(out).not.toContain('MY_SERVICE_SECRET');
    expect(out).not.toContain('ANTHROPIC_AUTH_TOKEN');
    for (const value of [SESSION, PROVIDER, SERVICE]) expect(out).not.toContain(value);
    const file = readFileSync(join(r.sessionDir, 'log', 'outputs', 't000_c1.txt'), 'utf8');
    for (const value of [SESSION, PROVIDER, SERVICE]) expect(file).not.toContain(value);
  });

  test('a key a renewal brought after the start is masked in bash output, though the shell never held it', async () => {
    const RENEWED = 'renewed-key-0123456789ab';
    const maskEnv: Record<string, string> = { ANTHROPIC_AUTH_TOKEN: PROVIDER };
    const r = rig({ options: { env: env(), maskEnv, secretVars: ['ANTHROPIC_AUTH_TOKEN'] } });
    maskEnv.ANTHROPIC_AUTH_TOKEN = RENEWED;
    const out = await bashText(r, `echo ${RENEWED}`);
    expect(out).toContain('[redacted:ANTHROPIC_AUTH_TOKEN]');
    expect(out).not.toContain(RENEWED);
  });

  // /proc shows the environment a process was LAUNCHED with, so the agent is a real child started with the keys in it
  test.skipIf(!existsSync('/proc/self/environ'))(
    'env and the parent’s /proc environment show only [redacted:NAME], in the result and in the file',
    async () => {
      const root = scratch();
      const script = join(root, 'agent.ts');
      const loop = join(import.meta.dir, '../../support/free/loop.ts');
      writeFileSync(
        script,
        `import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { rig } from ${JSON.stringify(loop)};
const r = rig({ root: ${JSON.stringify(root)}, options: { env: process.env, secretVars: ['ANTHROPIC_AUTH_TOKEN'] } });
const host = { list: () => [], call: async () => ({ ok: true, text: '' }) };
const out = await r.driver.tools(host).call('bash', { command: 'env; tr "\\\\0" "\\\\n" < /proc/$PPID/environ', description: 'x' }, new AbortController().signal);
const file = readFileSync(join(r.sessionDir, 'log', 'outputs', 't000_c1.txt'), 'utf8');
console.log(JSON.stringify({ text: out.text, file }));`,
      );
      const child = Bun.spawn([process.execPath, script], {
        env: { ...process.env, FY_SESSION_TOKEN: SESSION, ANTHROPIC_AUTH_TOKEN: PROVIDER, MY_SERVICE_SECRET: SERVICE },
        stdout: 'pipe',
        stderr: 'pipe',
      });
      const stdout = await new Response(child.stdout).text();
      await child.exited;
      const got = JSON.parse(stdout) as { text: string; file: string };
      expect(got.text).toContain('ANTHROPIC_AUTH_TOKEN=[redacted:ANTHROPIC_AUTH_TOKEN]');
      expect(got.text).toContain('FY_SESSION_TOKEN=[redacted:FY_SESSION_TOKEN]');
      expect(got.text).toContain('MY_SERVICE_SECRET=[redacted:MY_SERVICE_SECRET]');
      for (const value of [SESSION, PROVIDER, SERVICE]) {
        expect(stdout).not.toContain(value);
      }
    },
  );

  test('a work folder that does not exist is a sentence, not a created folder', async () => {
    const r = rig({ options: { env: env() } });
    rmSync(r.env.cwd, { recursive: true });
    expect(await bashText(r, 'touch ran')).toBe(
      `the working directory ${r.env.cwd} does not exist; no command was run`,
    );
    expect(existsSync(r.env.cwd)).toBe(false);
  });
});

describe('fy-mcp answers are masked', () => {
  const host: ToolHost = {
    list: () => [spec('files__read', 'Read a file.')],
    call: async (_name, input): Promise<ToolOutcome> => ({
      ok: true,
      text: `contents of ${(input as { path?: string }).path}, token ${PROVIDER}`,
    }),
  };

  test('a secret value in an MCP tool’s text never reaches the command’s output', async () => {
    const r = rig({ options: { env: env(), secretVars: ['ANTHROPIC_AUTH_TOKEN'] } });
    const loop = new Loop(r);
    r.driver.tools(host);
    loop.prompt('task');
    await loop.prepare();
    try {
      const out = (
        await r.driver
          .tools(host)
          .call('bash', { command: `fy-mcp files read '{"path":"p"}'`, description: 'x' }, never)
      ).text;
      expect(out).toStartWith('contents of p, token [redacted:ANTHROPIC_AUTH_TOKEN]');
      expect(out).not.toContain(PROVIDER);
    } finally {
      r.driver.close();
    }
  });
});

describe('a transcript.json over the load limit', () => {
  const OVER = 17 * 1024 * 1024;
  const NOTE = '[harness] transcript.json is 17.0 MB, over the 16 MB limit; not loaded, previous transcript used';
  const last = (messages: readonly ModelMessage[]): string => JSON.stringify(messages.at(-1));

  test('a resumed session does not load it: the loop’s history is used, with a note', async () => {
    const r = rig();
    mkdirSync(r.sessionDir, { recursive: true });
    const file = join(r.sessionDir, 'transcript.json');
    writeFileSync(file, '');
    truncateSync(file, OVER); // zero bytes: reading it would fail to parse, and say so differently
    const loop = new Loop(r);
    loop.prompt('carry on');
    const sent = await loop.prepare();
    expect(JSON.stringify(sent[0])).toContain('<context>');
    expect(last(sent)).toContain(NOTE);
    expect(last(sent)).not.toContain('could not be loaded');
    expect(readFileSync(file, 'utf8').length).toBeLessThan(OVER);
  });

  test('an edit that made it huge is refused once, with a note; the next call is clean', async () => {
    const r = rig();
    const loop = new Loop(r);
    loop.prompt('task');
    await loop.prepare();
    loop.answer([{ type: 'text', text: 'done' }]);
    loop.prompt('again');
    truncateSync(join(r.sessionDir, 'transcript.json'), OVER);
    const second = await loop.prepare();
    expect(last(second)).toContain(NOTE);
    expect(second.map(m => JSON.stringify(m)).join('')).toContain('again');
    loop.answer([{ type: 'text', text: 'ok' }]);
    loop.prompt('third');
    expect(last(await loop.prepare())).not.toContain('over the 16 MB limit');
  });

  test('a history this mode itself wrote above the limit is not announced as an edit', async () => {
    const r = rig();
    const loop = new Loop(r);
    loop.prompt('task');
    await loop.prepare();
    loop.answer([{ type: 'text', text: 'x'.repeat(OVER) }]);
    loop.prompt('again');
    await loop.prepare(); // writes a file over the limit
    loop.answer([{ type: 'text', text: 'y' }]);
    loop.prompt('third');
    const sent = await loop.prepare();
    expect(sent.map(m => JSON.stringify(m)).join('')).not.toContain('over the 16 MB limit');
  });
});
