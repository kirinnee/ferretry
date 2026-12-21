import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { openLocalWorkerDb } from '@ferretry/kernel/worker-db';
import { createTailLogWriter } from '../../../../core/ferrets/daemon/lib/tail-log/writer.ts';
import { TAIL_LOG_SCHEMA } from '../../../../core/ferrets/daemon/lib/tail-log/schema.ts';
import { systemClock } from '../../../../core/kernel/host/adapters/clock.ts';
import { testDaemon } from '../../../../core/kernel/testing/test-daemon.ts';

setDefaultTimeout(120_000);

/**
 * SEARCH THE CHAT, THEN JUMP TO A HIT, OVER A REAL DAEMON (X15): a real `fyd` on a port the system picks over a temp `FY_HOME`, real HTTP
 * admission with the owner's admin token, and the Tail host's REAL log on disk, written by the real Tail log writer the way an
 * ENTRIES-BASED harness (the ACP runner's record file: OpenCode, Kiro, Copilot) feeds it: its rows carry NO transcript file place
 * (`identity` empty, one synthetic `start`), so the old chat search (which found a row by a file offset) could not jump to any of them.
 * `GET conversation-search` answers the hit's record id, newest first; `GET conversation-around?recordId=` answers rows that include
 * it. No harness is launched and no real `~/.claude`, `~/.ferretry` or network is touched.
 */

const ROOT = path.resolve(import.meta.dir, '../../../../..');
const STAMP = '2026-11-16T00:00:00.000Z';
const SECRET_FREE = 'quokka';

let child: ReturnType<typeof Bun.spawn> | undefined;
let root = '';
let url = '';
let admin = '';
let logs = '';

const text = (n: number): string =>
  n % 25 === 0 ? `step ${String(n)} found the ${SECRET_FREE} in the parser` : `ordinary words of step ${String(n)}`;

beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'conversation-search-sit-'));
  const home = path.join(root, 'fy-home');
  const project = path.join(root, 'project');
  await mkdir(project, { recursive: true });
  await mkdir(path.join(root, 'user-home'), { recursive: true });
  await mkdir(path.join(home, 'config'), { recursive: true });
  await writeFile(
    path.join(home, 'home.json'),
    JSON.stringify({ format: 1, createdBy: 'search-sit', createdAt: STAMP }),
  );
  await writeFile(path.join(home, 'config/limits.yaml'), 'enabled: false\n');
  // A stopped ferret: the route only needs it to exist; its conversation is the Tail's log.
  await mkdir(path.join(home, 'state/ferrets/F1'), { recursive: true });
  await writeFile(
    path.join(home, 'state/ferrets/F1/ferret.json'),
    JSON.stringify({
      format: 1,
      id: 'F1',
      name: 'search-source',
      role: 'lead',
      mode: 'interactive',
      harness: 'claude-code',
      runner: 'tmux',
      folder: project,
      state: 'stopped',
      birth: 'person',
      createdAt: STAMP,
      stateAt: STAMP,
    }),
  );
  // The Tail host's log, written by the real writer: 200 rows, entries-style (no file place), every 25th says the word.
  const tails = path.join(home, 'state/tails');
  await mkdir(tails, { recursive: true, mode: 0o700 });
  await chmod(tails, 0o700);
  const opened = openLocalWorkerDb({
    file: path.join(tails, 'tails.sqlite'),
    schema: TAIL_LOG_SCHEMA,
    clock: systemClock(),
  });
  if (!opened.ok) throw new Error(`could not open the tail log: ${JSON.stringify(opened.error)}`);
  const db = opened.value;
  const writer = createTailLogWriter({
    db,
    clock: systemClock(),
    limits: { events: 50, bytes: 1 << 24, delayMs: 10 },
  });
  const writes: Promise<unknown>[] = [];
  for (let n = 1; n <= 200; n += 1)
    writes.push(
      writer.append({
        ferret: 'F1' as FerretId,
        recordId: `acp-${String(n)}`,
        kind: n % 2 === 0 ? 'assistant-text' : 'user',
        body: JSON.stringify({ text: text(n) }),
        atMs: Date.UTC(2026, 10, 1, 10, 0, n),
        sourceOffset: n,
      }),
    );
  await writer.flush();
  await Promise.all(writes);
  db.close();
  for (const folder of ['', 'state', 'state/ferrets', 'state/ferrets/F1']) await chmod(path.join(home, folder), 0o700);

  const probe = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('') });
  const port = probe.port;
  await probe.stop(true);
  url = `http://127.0.0.1:${port}`;
  const launch = testDaemon(path.join(ROOT, 'packages/core/kernel/host/fyd.ts'));
  child = Bun.spawn([...launch.cmd], {
    cwd: ROOT,
    env: {
      PATH: process.env.PATH ?? '',
      HOME: path.join(root, 'user-home'),
      FY_HOME: home,
      FY_PORT: String(port),
      FY_URL: url,
      LANG: 'C.UTF-8',
      FY_MODEL_CATALOG: 'off',
      FY_LOCAL_MODELS: 'off',
      FY_RELAY_DIRECTORY_ORIGIN: 'off',
      FY_UPDATE_CHECK: 'off',
      FYD_BACKGROUND_DELAY_SECONDS: '3600',
      ...launch.env,
    },
    stdout: 'pipe',
    stderr: 'pipe',
  });
  let ready = false;
  const pump = async (stream: ReadableStream<Uint8Array>) => {
    for await (const chunk of stream) {
      logs += new TextDecoder().decode(chunk);
      if (/\bfyd \S+ ready \(/u.test(logs)) ready = true;
    }
  };
  void pump(child.stdout as ReadableStream<Uint8Array>);
  void pump(child.stderr as ReadableStream<Uint8Array>);
  const until = Date.now() + 90_000;
  while (!ready && Date.now() < until) {
    if (child.exitCode !== null) throw new Error(`test daemon exited: ${logs.slice(-2000)}`);
    await Bun.sleep(200);
  }
  if (!ready) throw new Error(`test daemon did not become ready: ${logs.slice(-2000)}`);
  admin = (await readFile(path.join(home, 'state/gate/admin-token'), 'utf8')).trim();
}, 180_000);

afterAll(async () => {
  if (child !== undefined) {
    child.kill('SIGTERM');
    await Promise.race([child.exited, Bun.sleep(10_000)]);
    if (child.exitCode === null) child.kill('SIGKILL');
    await child.exited;
  }
  if (root !== '') await rm(root, { recursive: true, force: true });
});

/** A GET that waits out the Tail host's start: it answers 503 (`host-down`, `masks-unavailable`) until it is up. */
const get = async (route: string) => {
  const until = Date.now() + 60_000;
  for (;;) {
    const response = await fetch(`${url}${route}`, {
      headers: { authorization: `Bearer ${admin}`, 'x-fy-request-id': crypto.randomUUID() },
    });
    const body = await response.text();
    if (response.status !== 503 || Date.now() > until)
      return { status: response.status, body, json: () => JSON.parse(body) as Record<string, unknown> };
    await Bun.sleep(300);
  }
};

describe('search the chat and jump to a hit over a real daemon (SIT)', () => {
  it('finds the rows that say the word newest first, then reads around a hit by its record id', async () => {
    const found = await get(`/v1/ferrets/F1/conversation-search?q=${SECRET_FREE.toUpperCase()}`);
    expect(found.status, `${found.body}\n${logs.slice(-1500)}`).toBe(200);
    const answer = found.json() as {
      hits: { recordId: string; snippet: string; version: { seq: number } }[];
      more: string | null;
    };
    // Rows 25, 50, … 200 say the word; the newest comes first.
    expect(answer.hits.map(hit => hit.recordId)).toEqual(
      [200, 175, 150, 125, 100, 75, 50, 25].map(n => `acp-${String(n)}`),
    );
    expect(answer.more).toBeNull();
    expect(answer.hits[0]?.snippet).toBe(`step 200 found the ${SECRET_FREE} in the parser`);
    const hit = answer.hits[4];
    if (hit === undefined) throw new Error('the fixture has a fifth hit');
    // The old route had to find a row by a file place; these rows have none, so the jump is by the record id.
    const around = await get(
      `/v1/ferrets/F1/conversation-around?recordId=${encodeURIComponent(hit.recordId)}&before=3&after=3`,
    );
    expect(around.status, `${around.body}\n${logs.slice(-1500)}`).toBe(200);
    const rows = around.json() as { hit: string; rows: { id: string }[]; below: string; above: string };
    expect(rows.hit).toBe('acp-100');
    expect(rows.rows.map(row => row.id)).toEqual([97, 98, 99, 100, 101, 102, 103].map(n => `acp-${String(n)}`));
    expect(rows.rows.map(row => row.id)).toContain(hit.recordId);
    expect([rows.below, rows.above]).toEqual(['more', 'more']);
  });

  it('refuses a record the log never held, and a place and a record named together', async () => {
    const missing = await get('/v1/ferrets/F1/conversation-around?recordId=nope');
    expect(missing.status, missing.body).toBe(404);
    const both = await get(`/v1/ferrets/F1/conversation-around?recordId=acp-1&identity=${'a'.repeat(16)}&offset=0`);
    expect(both.status, both.body).toBe(400);
    const nothing = await get('/v1/ferrets/F1/conversation-search?q=');
    expect(nothing.status, nothing.body).toBe(400);
  });
});
