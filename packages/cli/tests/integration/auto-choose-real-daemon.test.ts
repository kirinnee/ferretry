import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bootRealDaemon, type RealDaemon } from './support/real-daemon.ts';

/**
 * `fy new --auto` on a REAL daemon: the machine's default runtime is not the model the routing prompt asks for, and
 * `--auto` must start on the model the prompt names, never on the default. (R1 of step 2; invented names only.)
 * The two harness programs are stand-ins that exist on PATH, so "installed" is true without a real harness.
 */

setDefaultTimeout(240_000);

const PROMPT = 'Everyday coding: gpt-6.1-sol. Never claude-opus-5-5.';

let daemon: RealDaemon;
let bin: string;
let pathWas: string | undefined;
beforeAll(async () => {
  bin = await mkdtemp(join(tmpdir(), 'fy-auto-bin-'));
  for (const program of ['claude', 'codex']) {
    await writeFile(join(bin, program), '#!/bin/sh\nexit 0\n');
    await chmod(join(bin, program), 0o755);
  }
  pathWas = process.env.PATH;
  process.env.PATH = `${bin}:${pathWas ?? ''}`;
  daemon = await bootRealDaemon([{ id: 'f1', mode: 'auto' }], {
    'config/logins/la.yaml': 'harness: claude-code\nstore: ferretry\n',
    'config/logins/lb.yaml': 'harness: codex\nstore: ferretry\n',
    'config/model-sets/set-a.yaml': 'models:\n  - claude-opus-5-5\ndefault: claude-opus-5-5\n',
    'config/model-sets/set-b.yaml': 'models:\n  - gpt-6.1-sol\ndefault: gpt-6.1-sol\n',
    'config/profiles/pa.yaml': 'contents:\n  - modelSets/set-a\n',
    'config/profiles/pb.yaml': 'contents:\n  - modelSets/set-b\n',
    'config/runtimes/ra.yaml': 'login: la\nprofile: pa\n',
    'config/runtimes/rb.yaml': 'login: lb\nprofile: pb\n',
    'config/runtimes.yaml': 'defaultRuntime: ra\n',
    ...signedInFiles(),
    'config/packs.yaml': `routing:\n  prompt: ${JSON.stringify(PROMPT)}\n`,
  });
});
afterAll(async () => {
  await daemon?.dispose();
  if (pathWas === undefined) delete process.env.PATH;
  else process.env.PATH = pathWas;
  await rm(bin, { recursive: true, force: true });
});

interface Row {
  model: string;
  runtime: string;
  ready: boolean;
  named?: number;
  forbidden?: boolean;
  refusal?: { code: string; message: string };
}

const signedInFiles = (): Record<string, string> => ({
  // Claude's own sign-in file, as `store: ferretry` keeps it (made-up tokens, far-away expiry).
  'state/logins/credentials/la/.credentials.json': JSON.stringify({
    claudeAiOauth: { accessToken: 'test-access', refreshToken: 'test-refresh', expiresAt: 4_102_444_800_000 },
  }),
  // Codex's: an API key is a sign-in with nothing to refresh.
  'state/logins/credentials/lb/auth.json': JSON.stringify({ OPENAI_API_KEY: 'sk-test' }),
});

const listed = async (): Promise<Row[]> => {
  let rows: Row[] = [];
  for (let attempt = 0; attempt < 30; attempt += 1) {
    const ran = await daemon.fy('owner', ['recommend', '--json']);
    rows = (ran.json as { available?: Row[] } | undefined)?.available ?? [];
    if (rows.some(row => row.ready)) break;
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  return rows;
};

/** What `fy new --auto` sends, with the caller's own narrowing on top. */
const startAuto = async (extra: Record<string, unknown> = {}, requestId: string = crypto.randomUUID()) =>
  await daemon.call(
    'POST',
    '/v1/ferrets',
    { folder: daemon.home, prompt: 'x', mode: 'auto', auto: true, detach: true, ...extra },
    { 'x-fy-request-id': requestId },
  );

const startedIds = async (): Promise<string[]> => {
  const listing = await daemon.call('GET', '/v1/ferrets');
  const body = JSON.parse(listing.text) as unknown;
  const rows = (Array.isArray(body) ? body : ((body as { ferrets?: unknown[] }).ferrets ?? [])) as { id: string }[];
  return rows.map(row => row.id).sort();
};

describe('fy new --auto on a real daemon', () => {
  it('sees the prompt-named model ready on rb while the default runtime is ra', async () => {
    const rows = await listed();
    expect(rows.find(row => row.model === 'gpt-6.1-sol')).toMatchObject({ runtime: 'rb', ready: true, named: 1 });
    expect(rows.find(row => row.model === 'claude-opus-5-5')?.runtime).toBe('ra');
  });

  it('starts on the model the prompt names (runtime rb), never on the default runtime (ra), and says why', async () => {
    const started = await startAuto();
    expect(started.status, started.text).toBe(201);
    const answer = JSON.parse(started.text) as { id: string; notice?: string };
    expect(answer.notice).toContain('GPT-6.1 Sol');
    expect(answer.notice).toContain('rb');
    expect(answer.notice).toContain('login lb');
    const record = await daemon.call('GET', `/v1/ferrets/${answer.id}`);
    expect(record.text, record.text).toContain('"runtime":"rb"');
    expect(record.text).not.toContain('"runtime":"ra"');
  });

  it('a repeat of the same request answers the one ferret and starts no second', async () => {
    const id = crypto.randomUUID();
    const before = await startedIds();
    const first = await startAuto({}, id);
    const again = await startAuto({}, id);
    expect(first.status, first.text).toBe(201);
    expect(again.text).toBe(first.text);
    expect((await startedIds()).length).toBe(before.length + 1);
  });

  it('a model the prompt forbids is refused in words and nothing starts, even when the caller names it', async () => {
    const before = await startedIds();
    const refused = await startAuto({ model: 'claude-opus-5-5' });
    expect(refused.status, refused.text).toBe(409);
    expect(refused.text).toContain('nothing was started');
    expect(await startedIds()).toEqual(before);
  });

  it('a ready model the prompt does not name is never started on quota alone, even when the caller names it', async () => {
    const before = await startedIds();
    const refused = await startAuto({ model: 'gpt-6-astra' });
    expect(refused.status, refused.text).toBe(409);
    expect(await startedIds()).toEqual(before);
  });

  it('--auto with a login or a runtime is refused before anything starts', async () => {
    const before = await startedIds();
    for (const extra of [{ login: 'la' }, { runtime: 'ra' }]) {
      const refused = await startAuto(extra);
      expect(refused.status, refused.text).toBe(400);
      expect(refused.text).toContain('--auto picks');
    }
    expect(await startedIds()).toEqual(before);
  });

  it('says before the start what auto will use, from the one reading the start chooses from', async () => {
    const preview = await daemon.call('POST', '/v1/ferrets/auto-preview', {});
    expect(preview.status, preview.text).toBe(200);
    const shown = JSON.parse(preview.text) as { ready: boolean; sentence: string };
    expect(shown.ready).toBe(true);
    expect(shown.sentence).toStartWith('Auto will use GPT-6.1 Sol');
    expect(shown.sentence).toContain('Never: ');
    // `fy recommend` carries the same sentence at its top.
    const recommended = await daemon.fy('owner', ['recommend', '--json']);
    expect((recommended.json as { autoSummary?: string }).autoSummary).toBe(shown.sentence);
    // And the start names the model the sentence named first.
    const started = await startAuto();
    expect(started.status, started.text).toBe(201);
    expect((JSON.parse(started.text) as { notice?: string }).notice).toContain('GPT-6.1 Sol');
  });

  it('the preview takes only a model, a harness and an effort, and starts nothing', async () => {
    const before = await startedIds();
    const bad = await daemon.call('POST', '/v1/ferrets/auto-preview', { runtime: 'ra' });
    expect(bad.status, bad.text).toBe(400);
    const narrowed = await daemon.call('POST', '/v1/ferrets/auto-preview', { model: 'claude-opus-5-5' });
    expect(narrowed.status, narrowed.text).toBe(200);
    expect((JSON.parse(narrowed.text) as { ready: boolean }).ready).toBe(false);
    expect(await startedIds()).toEqual(before);
  });
});
