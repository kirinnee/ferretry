/**
 * What is left on the person's OWN sign-in (`store: host`), over the kernel's REAL pinned file rule and the REAL probes: one
 * GET to the login's own company, only numbers back, and no request at all when there is nothing good to ask with. Every
 * token is fake; nothing reaches a network.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { FetchPort } from '@ferretry/kernel/contract';
import { nodeFs, rootsPortFor } from '@ferretry/kernel/host';
import { AnthropicUsageProbe, quotaFetch } from '../../../daemon/adapters/credentials/anthropic-usage-probe.ts';
import { CodexUsageProbe } from '../../../daemon/adapters/credentials/codex-usage-probe.ts';
import { MAX_SIGN_IN_FILE_BYTES } from '../../../daemon/adapters/credentials/host-claude-file.ts';
import { readHostSignInUsage } from '../../../daemon/adapters/credentials/host-sign-in-usage.ts';
import { realClock } from '../../support/real-ports.ts';

const NOW = Date.parse('2026-10-16T09:00:00Z');
const TOKEN = 'host-access-TESTONLY-token';
const RENEWAL = 'host-renewal-TESTONLY-token';
const homes: string[] = [];
afterEach(async () => {
  await Promise.all(homes.splice(0).map(home => rm(home, { recursive: true, force: true })));
});

const jwt = (claims: unknown) => `${TOKEN}.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.fixture`;
const claude = (expiresAt = NOW + 3_600_000) => ({
  claudeAiOauth: { accessToken: TOKEN, refreshToken: RENEWAL, expiresAt },
});
const codex = (exp = NOW / 1_000 + 3_600) => ({
  tokens: { access_token: jwt({ exp }), refresh_token: RENEWAL, account_id: 'fixture-account' },
});
const FILES = { claude: '.claude/.credentials.json', codex: '.codex/auth.json' } as const;
const CLAUDE_BODY = { five_hour: { utilization: 42 }, seven_day: { utilization: 11 } };
const CODEX_BODY = { rate_limit: { primary_window: { used_percent: 37, limit_window_seconds: 18_000 } } };

async function world(answer: () => Response | Promise<Response>) {
  const root = await mkdtemp(join(tmpdir(), 'logins-host-usage-'));
  homes.push(root);
  const fyHome = join(root, 'fy');
  const userHome = join(root, 'user');
  await mkdir(join(fyHome, 'state'), { recursive: true });
  await mkdir(userHome, { recursive: true });
  const roots = rootsPortFor(
    nodeFs(() => 'fixture'),
    { home: fyHome, plugin: 'logins', worktrees: `${fyHome}-worktrees` },
    ['credentials'],
    () => undefined,
    { harnessFiles: ['.credentials.json', 'auth.json'], ownerHome: () => userHome },
  );
  const sent: { readonly url: string; readonly method: string; readonly headers: Headers }[] = [];
  const port: FetchPort = {
    request: async (url, init) => {
      sent.push({ url: String(url), method: init?.method ?? 'GET', headers: new Headers(init?.headers) });
      return await answer();
    },
  };
  const fetch = quotaFetch(port, realClock);
  const put = async (path: string, value: unknown) => {
    await mkdir(dirname(join(userHome, path)), { recursive: true });
    await writeFile(join(userHome, path), typeof value === 'string' ? value : JSON.stringify(value), { mode: 0o600 });
  };
  const read = async (harness: 'claude' | 'codex') =>
    await readHostSignInUsage(
      {
        roots,
        userHome: () => userHome,
        now: () => NOW,
        anthropic: new AnthropicUsageProbe({ fetch }),
        codex: new CodexUsageProbe({ fetch, now: () => NOW }),
      },
      harness,
    );
  return { userHome, put, sent, read };
}

describe('the free usage read of a sign-in shared with the terminal', () => {
  test('Claude: one GET to Anthropic with the terminal’s token, and only numbers come back', async () => {
    const w = await world(() => Response.json(CLAUDE_BODY));
    await w.put(FILES.claude, claude());
    const before = await readFile(join(w.userHome, FILES.claude), 'utf8');

    const usage = await w.read('claude');

    expect(usage).toEqual({
      source: 'anthropic-usage',
      at: NOW,
      fiveHour: { usedPercent: 42 },
      weekly: { usedPercent: 11 },
    });
    expect(w.sent.map(({ url, method }) => [method, url])).toEqual([
      ['GET', 'https://api.anthropic.com/api/oauth/usage'],
    ]);
    expect(w.sent[0]?.headers.get('authorization')).toBe(`Bearer ${TOKEN}`);
    expect(await readFile(join(w.userHome, FILES.claude), 'utf8')).toBe(before);
  });

  test('Codex: one GET to ChatGPT, and only numbers come back', async () => {
    const w = await world(() => Response.json(CODEX_BODY));
    await w.put(FILES.codex, codex());

    const usage = await w.read('codex');

    expect(usage).toMatchObject({ source: 'codex-usage', at: NOW, fiveHour: { usedPercent: 37 } });
    expect(JSON.stringify(usage)).not.toContain('TESTONLY');
    expect(w.sent.map(({ url, method }) => [method, url])).toEqual([
      ['GET', 'https://chatgpt.com/backend-api/wham/usage'],
    ]);
  });

  test('a sign-in that ran out sends no request and is never renewed: for either company', async () => {
    const w = await world(() => Response.json(CLAUDE_BODY));
    await w.put(FILES.claude, claude(NOW - 1_000));
    await w.put(FILES.codex, codex(NOW / 1_000 - 1));
    expect([await w.read('claude'), await w.read('codex')]).toEqual([undefined, undefined]);
    expect(w.sent).toEqual([]);
  });

  test('no file, one that is not a sign-in, an API key and one past the size cap send no request', async () => {
    const w = await world(() => Response.json(CLAUDE_BODY));
    expect([await w.read('claude'), await w.read('codex')]).toEqual([undefined, undefined]);
    await w.put(FILES.claude, 'not json');
    await w.put(FILES.codex, { OPENAI_API_KEY: 'sk-example-not-a-key' });
    expect([await w.read('claude'), await w.read('codex')]).toEqual([undefined, undefined]);
    await w.put(FILES.claude, { ...claude(), padding: 'x'.repeat(MAX_SIGN_IN_FILE_BYTES) });
    await w.put(FILES.codex, { ...codex(), padding: 'x'.repeat(MAX_SIGN_IN_FILE_BYTES) });
    expect([await w.read('claude'), await w.read('codex')]).toEqual([undefined, undefined]);
    expect(w.sent).toEqual([]);
  });

  test('a link is never followed: neither the file nor its folder', async () => {
    const w = await world(() => Response.json(CODEX_BODY));
    await w.put('elsewhere/auth.json', codex());
    await mkdir(join(w.userHome, '.codex'));
    await symlink(join(w.userHome, 'elsewhere/auth.json'), join(w.userHome, FILES.codex));
    expect(await w.read('codex')).toBeUndefined();
    await rm(join(w.userHome, '.codex'), { recursive: true });
    await symlink(join(w.userHome, 'elsewhere'), join(w.userHome, '.codex'));
    expect(await w.read('codex')).toBeUndefined();
    expect(w.sent).toEqual([]);
  });

  const quoting = (status: number) => () => Response.json({ error: { message: `bad ${TOKEN}` } }, { status });
  for (const [what, answer] of [
    ['401', quoting(401)],
    ['500', quoting(500)],
    ['200 with no numbers', quoting(200)],
    [
      'a broken connection that quotes the token',
      () => {
        throw new Error(`socket closed while sending Bearer ${TOKEN}`);
      },
    ],
  ] as const)
    test(`${what}: nothing comes back, once per company, with no second try`, async () => {
      const w = await world(answer);
      await w.put(FILES.claude, claude());
      await w.put(FILES.codex, codex());
      const bytes = async () => [
        await readFile(join(w.userHome, FILES.claude), 'utf8'),
        await readFile(join(w.userHome, FILES.codex), 'utf8'),
      ];
      const stamps = async () => [
        (await stat(join(w.userHome, FILES.claude))).mtimeMs,
        (await stat(join(w.userHome, FILES.codex))).mtimeMs,
      ];
      const folders = async () => [
        await readdir(join(w.userHome, '.claude')),
        await readdir(join(w.userHome, '.codex')),
      ];
      const [before, stampBefore, foldersBefore] = [await bytes(), await stamps(), await folders()];
      expect([await w.read('claude'), await w.read('codex')]).toEqual([undefined, undefined]);
      expect(w.sent).toHaveLength(2);
      // The terminal's own files are left exactly as they were: the same bytes, the same stamp, no temp file or lock beside them.
      expect([await bytes(), await stamps(), await folders()]).toEqual([before, stampBefore, foldersBefore]);
    });
});
