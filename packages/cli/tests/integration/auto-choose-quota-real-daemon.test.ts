import { afterEach, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * `fy new --auto` on a REAL daemon when the machine's DEFAULT login is out of quota. The default runtime ra (Claude) has a
 * login whose own five-hour reading says 100% used; rb (Codex) is fine. The routing prompt names both models, the
 * default's first. `--auto` must start on rb and say so; with BOTH logins used up it must refuse in words and start
 * nothing, never fall back to the default. (Invented names and numbers only; two stand-in programs on PATH.)
 */

setDefaultTimeout(240_000);

const PROMPT = 'Everyday coding: claude-opus-5-5, then gpt-6.1-sol.';

const usedUp = () =>
  JSON.stringify({
    version: 1,
    source: 'claude-statusline',
    at: Date.now(),
    fiveHour: { usedPercent: 100, resetAt: Date.now() + 3_600_000 },
  });

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0)) await clean();
});

async function boot(used: readonly ('la' | 'lb')[]): Promise<RealDaemon> {
  const bin = await mkdtemp(join(tmpdir(), 'fy-auto-bin-'));
  for (const program of ['claude', 'codex']) {
    await writeFile(join(bin, program), '#!/bin/sh\nexit 0\n');
    await chmod(join(bin, program), 0o755);
  }
  const pathWas = process.env.PATH;
  process.env.PATH = `${bin}:${pathWas ?? ''}`;
  const daemon = await bootRealDaemon([{ id: 'f1', mode: 'auto' }], {
    'config/logins/la.yaml': 'harness: claude-code\nstore: ferretry\n',
    'config/logins/lb.yaml': 'harness: codex\nstore: ferretry\n',
    'config/model-sets/set-a.yaml': 'models:\n  - claude-opus-5-5\ndefault: claude-opus-5-5\n',
    'config/model-sets/set-b.yaml': 'models:\n  - gpt-6.1-sol\ndefault: gpt-6.1-sol\n',
    'config/profiles/pa.yaml': 'contents:\n  - modelSets/set-a\n',
    'config/profiles/pb.yaml': 'contents:\n  - modelSets/set-b\n',
    'config/runtimes/ra.yaml': 'login: la\nprofile: pa\n',
    'config/runtimes/rb.yaml': 'login: lb\nprofile: pb\n',
    'config/runtimes.yaml': 'defaultRuntime: ra\n',
    'config/packs.yaml': `routing:\n  prompt: ${JSON.stringify(PROMPT)}\n`,
    'state/logins/credentials/la/.credentials.json': JSON.stringify({
      claudeAiOauth: { accessToken: 'test-access', refreshToken: 'test-refresh', expiresAt: 4_102_444_800_000 },
    }),
    'state/logins/credentials/lb/auth.json': JSON.stringify({ OPENAI_API_KEY: 'sk-test' }),
    ...Object.fromEntries(used.map(login => [`state/logins/credentials/${login}/usage.json`, usedUp()])),
  });
  cleanups.push(async () => {
    await daemon.dispose();
    if (pathWas === undefined) delete process.env.PATH;
    else process.env.PATH = pathWas;
    await rm(bin, { recursive: true, force: true });
  });
  return daemon;
}

const startAuto = async (daemon: RealDaemon) =>
  await daemon.call(
    'POST',
    '/v1/ferrets',
    { folder: daemon.home, prompt: 'x', mode: 'auto', auto: true, detach: true },
    { 'x-fy-request-id': crypto.randomUUID() },
  );

const startedIds = async (daemon: RealDaemon): Promise<string[]> => {
  const body = JSON.parse((await daemon.call('GET', '/v1/ferrets')).text) as unknown;
  const rows = (Array.isArray(body) ? body : ((body as { ferrets?: unknown[] }).ferrets ?? [])) as { id: string }[];
  return rows.map(row => row.id).sort();
};

const waitUntilSettled = async (daemon: RealDaemon): Promise<void> => {
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const ran = await daemon.fy('owner', ['recommend', '--json']);
    const rows = (ran.json as { available?: { ready: boolean }[] } | undefined)?.available ?? [];
    if (rows.length > 0 && rows.every(row => row.ready || true) && rows.some(row => row.ready)) return;
    if (rows.length > 0 && attempt > 6) return;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
};

describe('fy new --auto when the default login is out of quota (real daemon)', () => {
  it('starts on the other ready login, never on the used-up default, and says login, model and why', async () => {
    const daemon = await boot(['la']);
    await waitUntilSettled(daemon);
    const started = await startAuto(daemon);
    expect(started.status, started.text).toBe(201);
    const answer = JSON.parse(started.text) as { id: string; notice?: string };
    expect(answer.notice).toContain('GPT-6.1 Sol');
    expect(answer.notice).toContain('rb');
    expect(answer.notice).toContain('login lb');
    const record = await daemon.call('GET', `/v1/ferrets/${answer.id}`);
    expect(record.text).toContain('"runtime":"rb"');
  });

  it('with every login used up it refuses in words, starts nothing and never uses the default', async () => {
    const daemon = await boot(['la', 'lb']);
    await waitUntilSettled(daemon);
    const before = await startedIds(daemon);
    const refused = await startAuto(daemon);
    expect(refused.status, refused.text).toBe(409);
    expect(refused.text).toContain('nothing was started');
    expect(refused.text).toContain('fy recommend');
    expect(await startedIds(daemon)).toEqual(before);
  });
});
