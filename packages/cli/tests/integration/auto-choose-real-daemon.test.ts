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

const PROMPT = 'Everyday coding: gpt-6.1-sol. Never claude-opus-5-6.';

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
    'config/profiles/plain.yaml': 'contents: []\n',
    'config/runtimes/ra.yaml': 'login: la\nprofile: plain\n',
    'config/runtimes/rb.yaml': 'login: lb\nprofile: plain\n',
    'config/runtimes.yaml': 'defaultRuntime: ra\n',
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

describe('fy new --auto on a real daemon', () => {
  it('PROBE: what recommend lists and what a bare auto start answers', async () => {
    const recommended = await daemon.fy('owner', ['recommend', '--json']);
    const started = await daemon.call(
      'POST',
      '/v1/ferrets',
      { folder: daemon.home, prompt: 'x', mode: 'auto', auto: true },
      { 'x-fy-request-id': crypto.randomUUID() },
    );
    const json = recommended.json as { available?: Row[]; next?: string } | undefined;
    const rows = new Map<string, unknown>();
    for (const row of json?.available ?? [])
      if (!rows.has(row.runtime))
        rows.set(row.runtime, [row.model, row.ready, row.named, row.refusal?.code, row.refusal?.message]);
    expect(
      JSON.stringify({
        code: recommended.code,
        rows: [...rows],
        count: json?.available?.length,
        next: json?.next,
        err: recommended.err.slice(0, 300),
        started,
      }),
    ).toBe('probe');
  });
});
