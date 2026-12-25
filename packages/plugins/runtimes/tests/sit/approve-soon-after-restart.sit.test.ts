import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { type FreshDaemon, startFreshDaemon } from '../support/fresh-daemon.ts';

setDefaultTimeout(300_000);

/**
 * Two ferrets refused for their repository's files, the daemon restarted, and the person presses Approve ONCE in the first
 * moments (a REAL `fyd` on an empty `FY_HOME` and the repository's fake `claude`). The press ALWAYS meets a refusal, because the
 * test makes it certain: while the daemon is down each ferret's state document says its last stop was never confirmed
 * (`kill_failed`), so the restarted daemon refuses every resume ("stop it successfully before resuming": the code `refused`,
 * before anything is written). That is the gate: the test opens it by putting the document back, and only then may the approved
 * ferrets start — by themselves, each with its first task typed ONCE.
 *
 * Also shown here: a refused try leaves nothing in the ferret's history; a daemon stopped while the loop pauses stops at once
 * and its boot carries on trying (the approval is young); two ferrets waiting on one approval are both started, once each.
 * Made-up repository, made-up task; ports the system picks only; loopback only.
 */
const TASK = 'Say hello from hookrepo';
let daemon: FreshDaemon;
const ferrets: string[] = [];
/** Each ferret's state document as it was, to put back when the gate opens. */
const documents = new Map<string, string>();
/** A ferret's state document (`state.json`), wherever the daemon keeps its sessions under the home. */
async function stateFile(id: string): Promise<string> {
  for await (const found of new Bun.Glob(`state/**/${id}/state.json`).scan({ cwd: daemon.home, absolute: true }))
    return found;
  throw new Error(`no state document of ${id} under ${daemon.home}`);
}

async function apply(change: unknown): Promise<void> {
  const staged = await daemon.call('POST', '/v1/runtimes/proposals', { change });
  expect(staged.status, `${staged.text}\n${daemon.logs().slice(-3000)}`).toBe(200);
  const applied = await daemon.call('POST', `/v1/runtimes/proposals/${staged.json.id as string}/apply`, {});
  expect(applied.status, applied.text).toBe(200);
}

/** What the fake model was typed that points at the first task: the user lines of every transcript it wrote. */
async function firstTaskLines(): Promise<number> {
  let found = 0;
  for await (const file of new Bun.Glob('**/*.jsonl').scan({ cwd: daemon.root, absolute: true })) {
    if (!file.includes(`${path.sep}projects${path.sep}`)) continue;
    for (const line of (await readFile(file, 'utf8')).split('\n')) {
      if (line.includes('"role":"user"') && line.includes('turn-001.md')) found += 1;
    }
  }
  return found;
}

async function waitFor<T>(what: string, read: () => Promise<T>, done: (value: T) => boolean, ms = 120_000): Promise<T> {
  const until = Date.now() + ms;
  let value = await read();
  while (!done(value) && Date.now() < until) {
    await Bun.sleep(300);
    value = await read();
  }
  if (!done(value) || what === 'nothing waits any more') {
    const log = await readFile(path.join(daemon.home, 'logs/fyd.log'), 'utf8').catch(() => 'no log');
    for (const line of log.split('\n')) if (!done(value) || /repo files:/u.test(line)) console.log(`PROBE LOG ${line.slice(0, 420)}`);
    for (const id of ferrets) {
      const state = JSON.parse(await readFile(await stateFile(id), 'utf8').catch(() => '{}')) as Record<string, unknown>;
      console.log(`PROBE STATE ${id} status=${String(state.status)} reason=${String(state.reason)}`);
      const seen = await daemon.call('GET', `/v1/ferrets/${id}`);
      console.log(`PROBE FERRET ${JSON.stringify({ state: seen.json?.state, stateAt: seen.json?.stateAt, cause: seen.json?.cause, launchCount: seen.json?.launchCount })}`);
    }
    console.log(`PROBE WAITING ${JSON.stringify(await waitingRows())} done=${String(done(value))} what=${what} now=${new Date().toISOString()}`);
  }
  expect(done(value), `${what}: ${JSON.stringify(value)}\n${daemon.logs().slice(-3000)}`).toBe(true);
  return value;
}

/** The ferrets still waiting for an approval, as the daemon keeps them (`state/mcp/catalog.json`). */
async function waitingRows(): Promise<string[]> {
  const text = await readFile(path.join(daemon.home, 'state/mcp/catalog.json'), 'utf8').catch(() => '{}');
  return Object.keys((JSON.parse(text) as { waiting?: Record<string, unknown> }).waiting ?? {}).sort();
}

/** A ferret's own journal, as the page's history reads it: every event, in order. */
async function events(id: string): Promise<unknown[]> {
  const read = await daemon.call('GET', `/v1/ferrets/${id}/events?after=0&limit=500`);
  expect(read.status, read.text).toBe(200);
  return read.json as unknown[];
}

beforeAll(async () => {
  daemon = await startFreshDaemon({ signedInToClaude: true });
  await mkdir(path.join(daemon.home, 'config'), { recursive: true });
  await writeFile(path.join(daemon.home, 'config/limits.yaml'), 'enabled: false\n');
  const until = Date.now() + 30_000;
  for (;;) {
    const status = await daemon.call('GET', '/v1/config/status');
    const held = ((status.json?.pending ?? []) as { path: string; etag: string }[]).filter(item =>
      item.path.startsWith('limits'),
    );
    for (const item of held)
      expect((await daemon.call('POST', '/v1/config/confirm', { path: item.path, etag: item.etag })).status).toBe(200);
    if (held.length > 0 || Date.now() > until) break;
    await Bun.sleep(300);
  }
  await apply({ kind: 'setup.import', include: ['claude-code'] });
  // The made-up repository: one command hook, which the harness would run, so the files need an approval.
  await mkdir(path.join(daemon.project, '.claude'), { recursive: true });
  await writeFile(
    path.join(daemon.project, '.claude/settings.json'),
    JSON.stringify({
      hooks: {
        SessionStart: [
          { hooks: [{ type: 'command', command: `echo started >> ${path.join(daemon.root, 'hook-count.txt')}` }] },
        ],
      },
    }),
  );
});

afterAll(async () => {
  await daemon?.stop();
});

describe('an approval right after a daemon restart starts the waiting ferrets by itself (SIT)', () => {
  it('two ferrets are refused for the files; the daemon restarts with their last stop unconfirmed; their rows survive', async () => {
    for (let at = 0; at < 2; at += 1) {
      const started = await daemon.call('POST', '/v1/ferrets', {
        folder: daemon.project,
        harness: 'claude-code',
        mode: 'interactive',
        prompt: TASK,
      });
      expect(started.status, started.text).not.toBe(201);
    }
    const listed = await daemon.call('GET', '/v1/ferrets');
    const all = (Array.isArray(listed.json) ? listed.json : (listed.json?.ferrets ?? [])) as { id: string }[];
    expect(all, listed.text).toHaveLength(2);
    ferrets.push(...all.map(ferret => ferret.id).sort());
    expect(await waitingRows()).toEqual(ferrets);
    expect(await firstTaskLines()).toBe(0);
    // The gate: each ferret's last stop reads as unconfirmed when the daemon comes back.
    await daemon.restart(async () => {
      for (const id of ferrets) {
        const file = await stateFile(id);
        const original = await readFile(file, 'utf8');
        documents.set(id, original);
        await writeFile(file, JSON.stringify({ ...JSON.parse(original), status: 'kill_failed' }));
      }
    });
    expect(await waitingRows()).toEqual(ferrets);
  });

  it('is approved once at once: the start is refused (stop unconfirmed), the refused tries write nothing to either ferret', async () => {
    let read = await daemon.call('GET', `/v1/ferrets/${ferrets[0]}/mcp/repo-files`);
    const until = Date.now() + 60_000;
    while (read.status !== 200 && Date.now() < until) {
      await Bun.sleep(100);
      read = await daemon.call('GET', `/v1/ferrets/${ferrets[0]}/mcp/repo-files`);
    }
    expect(read.status, `${read.text}\n${daemon.logs().slice(-2000)}`).toBe(200);
    const approved = await daemon.call('POST', `/v1/ferrets/${ferrets[0]}/mcp/repo-files/approve`, {
      digest: read.json.digest,
    });
    expect(approved.status, approved.text).toBe(200);
    // The press met the refusal, always: nothing started, and the answer came at once.
    expect(approved.json.resumed).toBe(0);
    // Two or more tries (at 2 s and 7 s) go by: the chat's history of each ferret did not move.
    const before = await Promise.all(ferrets.map(events));
    await Bun.sleep(9_000);
    const after = await Promise.all(ferrets.map(events));
    expect(after).toEqual(before);
    expect(await firstTaskLines()).toBe(0);
    expect(await waitingRows()).toEqual(ferrets);
  });

  it('a daemon stopped while the loop pauses stops at once, and its boot carries on trying for the young approval', async () => {
    const { stopMs } = await daemon.restart();
    expect(stopMs, `the stop took ${stopMs} ms`).toBeLessThan(8_000);
    expect(await firstTaskLines()).toBe(0);
    expect(await waitingRows()).toEqual(ferrets);
  });

  it('opens the gate (the stops read as confirmed again): both start by themselves, and each is typed the first task exactly once', async () => {
    {
      const seen = new Map<string, string>();
      const from = Date.now();
      while (Date.now() - from < 4_000) {
        for (const id of ferrets) {
          const file = await stateFile(id);
          const facts = await import('node:fs/promises').then(fs => fs.stat(file));
          const mark = `${facts.ino} ${facts.mtimeMs}`;
          if (seen.get(id) !== mark) console.log(`PROBE WRITE ${id} at +${Date.now() - from} ms ${mark}`);
          seen.set(id, mark);
        }
        await Bun.sleep(4);
      }
    }
    console.log(`PROBE GATE ${new Date().toISOString()}`);
  for (const [id, original] of documents) await writeFile(await stateFile(id), original);
    await waitFor('both are typed the first task', firstTaskLines, count => count >= 2);
    await waitFor('nothing waits any more', waitingRows, rows => rows.length === 0);
    // Nothing more arrives: two lines in all while the harness settles, and no ferret was tried a second time.
    await Bun.sleep(8_000);
    expect(await firstTaskLines()).toBe(2);
  });
});
