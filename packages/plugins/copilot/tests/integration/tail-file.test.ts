/**
 * The file Copilot names for the Ferret-tail, over the REAL kernel roots in a temp folder: the roster asks the harness for the
 * transcript it proves (`transcriptStamp`), the tail reads that file, and what the tail makes of it is the same conversation
 * today's reader shows, by id. Nothing here starts Copilot.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FerretId, KernelPorts } from '@ferretry/kernel/contract';
import { nodeFs, rootsPortFor, state } from '@ferretry/kernel/host';
import { instantFromEpochMs } from '@ferretry/std';
import { ensureInternalRootBases } from '../../../../core/kernel/host/roots.ts';
import { harnessTranscriptRoots } from '../../../../core/kernel/host/hosted/adapters/real.ts';
import { COPILOT_SESSIONS } from '../../contract/index.ts';
import { sessionStore } from '../../daemon/adapters/session-store.ts';
import { createCopilotTranslator } from '../../tail/lib/translator.ts';

const SESSION = '3f2b8c1e-9a4d-4e6f-8b7a-0c1d2e3f4a5b';
const OTHER = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const f1 = 'f1' as FerretId;

const line = (value: unknown): string => JSON.stringify(value);
const at = (second: number) => `2026-12-20T09:00:${String(second).padStart(2, '0')}.000Z`;
/** A session in the shape Copilot's log has, with invented words: a person, a reply with a call, its result, an error, a reply. */
const events = [
  line({ id: 'e1', type: 'session.start', timestamp: at(0), data: { sessionId: SESSION, context: { cwd: '/demo' } } }),
  line({ id: 'e2', type: 'user.message', timestamp: at(1), data: { content: 'List the demo folder.' } }),
  line({
    id: 'e3',
    type: 'assistant.message',
    timestamp: at(2),
    data: {
      content: 'Looking.',
      toolRequests: [{ toolCallId: 'c1', name: 'bash', arguments: { command: 'ls demo' } }],
    },
  }),
  line({
    id: 'r1',
    type: 'tool.execution_complete',
    timestamp: at(3),
    data: { toolCallId: 'c1', toolName: 'bash', success: true, result: { content: 'one.txt two.txt' } },
  }),
  line({ id: 'x9', type: 'session.error', timestamp: at(4), data: { message: 'invented error' } }),
  line({ id: 'e5', type: 'assistant.message', timestamp: at(5), data: { content: 'Two files.' } }),
].join('\n');

/** The host's own rule: a transcript is read only from a file below one of its roots. */
const readable = (roots: readonly string[], file: string): boolean => roots.some(root => file.startsWith(`${root}/`));

const worlds: string[] = [];
afterEach(async () => {
  for (const parent of worlds.splice(0)) await rm(parent, { recursive: true, force: true });
});

async function world() {
  const parent = await mkdtemp(join(tmpdir(), 'ferretry-copilot-tail-'));
  worlds.push(parent);
  const home = join(parent, 'fy');
  await mkdir(join(home, 'state/copilot/agent-homes'), { recursive: true });
  for (const folder of ['', 'state', 'state/copilot', 'state/copilot/agent-homes'])
    await chmod(join(home, folder), 0o700);
  const fs = nodeFs(() => crypto.randomUUID());
  await ensureInternalRootBases(fs, { home, plugin: 'copilot' }, ['agent-homes']);
  const kernel = {
    roots: rootsPortFor(
      fs,
      { home, plugin: 'copilot', worktrees: join(parent, 'worktrees') },
      ['agent-homes'],
      () => undefined,
      {
        hardLinkRoots: [],
      },
    ),
    state: state.createStatePort({
      home,
      pluginId: 'copilot',
      files: [COPILOT_SESSIONS],
      fs: state.createNodeHostFs(),
    }),
    clock: {
      now: () => instantFromEpochMs(Date.parse('2026-12-20T09:00:00Z')),
      nowMs: () => Date.parse('2026-12-20T09:00:00Z'),
      after: () => () => undefined,
      sleep: async () => undefined,
    },
    redaction: { read: async (fn: (scope: { text(s: string): string }) => unknown) => await fn({ text: s => s }) },
  } as unknown as KernelPorts;
  const store = sessionStore(kernel);
  const eventsFile = (ferret: string, id: string) =>
    join(home, 'state/copilot/agent-homes', ferret, 'session-state', id, 'events.jsonl');
  const plant = async (ferret: string, id: string, text: string) => {
    const file = eventsFile(ferret, id);
    await mkdir(join(file, '..'), { recursive: true });
    await writeFile(file, text);
    return file;
  };
  return { store, home, parent, eventsFile, plant };
}

describe('Copilot names the file the roster hands the Tail', () => {
  test('a ferret bound to a session with a log names that log, with its size and time', async () => {
    const w = await world();
    await w.store.bind(f1, SESSION);
    const file = await w.plant('f1', SESSION, `${events}\n`);
    const stamp = await w.store.stamp(f1);
    expect(stamp?.file).toBe(file);
    expect(stamp?.size).toBe(new TextEncoder().encode(`${events}\n`).length);
    expect(stamp?.mtimeMs).toBeGreaterThan(0);
  });

  test('it names nothing while there is no binding, no file yet, or a folder where the file belongs', async () => {
    const w = await world();
    expect(await w.store.stamp(f1)).toBeUndefined();
    await w.store.bind(f1, SESSION);
    expect(await w.store.stamp(f1)).toBeUndefined();
    await mkdir(w.eventsFile('f1', SESSION), { recursive: true });
    expect(await w.store.stamp(f1)).toBeUndefined();
  });

  test('it never follows a link where the file belongs', async () => {
    const w = await world();
    await w.store.bind(f1, SESSION);
    await mkdir(join(w.eventsFile('f1', SESSION), '..'), { recursive: true });
    const elsewhere = join(w.parent, 'elsewhere.jsonl');
    await writeFile(elsewhere, `${events}\n`);
    await symlink(elsewhere, w.eventsFile('f1', SESSION));
    expect(await w.store.stamp(f1)).toBeUndefined();
  });

  test('it follows the CURRENT launch: a ferret bound again to another session names that session’s log', async () => {
    const w = await world();
    await w.plant('f1', SESSION, `${events}\n`);
    const second = await w.plant('f1', OTHER, `${events}\n${events}\n`);
    await w.store.bind(f1, SESSION);
    expect((await w.store.stamp(f1))?.file).toBe(w.eventsFile('f1', SESSION));
    await w.store.bind(f1, OTHER);
    expect((await w.store.stamp(f1))?.file).toBe(second);
  });

  test('a ferret never gets the file of another ferret', async () => {
    const w = await world();
    await w.store.bind(f1, SESSION);
    await w.plant('f2', SESSION, `${events}\n`);
    expect(await w.store.stamp(f1)).toBeUndefined();
  });
});

describe('what the tail makes of that file is the conversation today’s reader shows, by id', () => {
  test('every id of today’s reader is a tail record, one for one; the only extras are the calls and there is no gap', async () => {
    const w = await world();
    await w.store.bind(f1, SESSION);
    const file = await w.plant('f1', SESSION, `${events}\n`);
    const old = (await w.store.transcript.read(f1)).map(entry => entry.id);
    const bytes = new Uint8Array(await Bun.file(file).arrayBuffer());
    const out = createCopilotTranslator().translate({ input: { source: 'transcript', bytes, from: 0, file } });
    const tail = out.records.map(record => record.recordId);
    const calls = out.records.filter(record => record.kind === 'tool-call').map(record => record.recordId);
    expect(old).toEqual(['e2', 'e3', 'r1', 'x9', 'e5']);
    // The error (x9) is an `error` record of the tail now, so no id of today's reader is missing.
    expect(old.filter(id => !tail.includes(id))).toEqual([]);
    expect(out.records.find(record => record.recordId === 'x9')?.kind).toBe('error');
    expect(tail.filter(id => !old.includes(id))).toEqual(calls);
    expect(calls).toEqual(['e3:c1']);
    expect(new Set(tail).size).toBe(tail.length);
  });
});

describe('the Tail host may read the file Copilot names', () => {
  test('a Copilot home under the state home is inside the roots the daemon gives the host, so the tap is not "missing"', async () => {
    const w = await world();
    await w.store.bind(f1, SESSION);
    const file = await w.plant('f1', SESSION, `${events}\n`);
    const stamp = await w.store.stamp(f1);
    expect(stamp?.file).toBe(file);
    expect(readable(harnessTranscriptRoots(join(w.parent, 'user'), w.home), file)).toBe(true);
  });

  test('a file beside the agent homes in the state home (the devices’ or the vault’s) is refused', async () => {
    const w = await world();
    const beside = join(w.home, 'state', 'devices', 'x.jsonl');
    await mkdir(join(beside, '..'), { recursive: true });
    await writeFile(beside, `${events}\n`);
    expect(readable(harnessTranscriptRoots(join(w.parent, 'user'), w.home), beside)).toBe(false);
  });

  test('a file outside every root is still refused', async () => {
    const w = await world();
    const elsewhere = join(w.parent, 'elsewhere.jsonl');
    await writeFile(elsewhere, `${events}\n`);
    expect(readable(harnessTranscriptRoots(join(w.parent, 'user'), w.home), elsewhere)).toBe(false);
  });
});
