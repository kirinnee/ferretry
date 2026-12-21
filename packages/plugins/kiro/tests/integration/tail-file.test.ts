/**
 * The file Kiro names for the Ferret-tail, over the REAL kernel roots in a temp folder: the roster asks the harness for the file
 * its CURRENT launch is in (`tailFile`), the tail reads that file, and what the tail makes of it is the conversation today's reader
 * shows, by id. Nothing here starts Kiro.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FerretId, KernelPorts, RootHandle } from '@ferretry/kernel/contract';
import { nodeFs, rootsPortFor } from '@ferretry/kernel/host';
import { ensureInternalRootBases } from '../../../../core/kernel/host/roots.ts';
import { harnessTranscriptRoots } from '../../../../core/kernel/host/hosted/adapters/real.ts';
import { sessionStore } from '../../daemon/adapters/session-store.ts';
import { createKiroTranslator } from '../../tail/lib/translator.ts';

const f1 = 'f1' as FerretId;
const f2 = 'f2' as FerretId;
const HASH = 'd99a65eea9039456';
const FOLDER = '/work/project';
const FIXTURES = join(import.meta.dir, '../fixtures/tail/kiro-3.11.1');
const sessionJson = (id: string, at: string): string =>
  JSON.stringify({ id, createdAt: at, lastModifiedAt: at, title: 'T', workspacePaths: [FOLDER] });

/** The host's own rule: a transcript is read only from a file below one of its roots. */
const readable = (roots: readonly string[], file: string): boolean => roots.some(root => file.startsWith(`${root}/`));

const worlds: string[] = [];
afterEach(async () => {
  for (const parent of worlds.splice(0)) await rm(parent, { recursive: true, force: true });
});

async function world(wrap: (handle: RootHandle) => RootHandle = handle => handle) {
  const parent = await mkdtemp(join(tmpdir(), 'ferretry-kiro-tail-'));
  worlds.push(parent);
  const home = join(parent, 'fy');
  await mkdir(join(home, 'state/kiro/agent-homes'), { recursive: true });
  for (const folder of ['', 'state', 'state/kiro', 'state/kiro/agent-homes']) await chmod(join(home, folder), 0o700);
  const fs = nodeFs(() => crypto.randomUUID());
  await ensureInternalRootBases(fs, { home, plugin: 'kiro' }, ['agent-homes']);
  const roots = rootsPortFor(
    fs,
    { home, plugin: 'kiro', worktrees: join(parent, 'worktrees') },
    ['agent-homes'],
    () => undefined,
    {
      hardLinkRoots: [],
    },
  );
  for (const ferret of ['f1', 'f2'])
    await mkdir(join(home, 'state/kiro/agent-homes', ferret, 'kiro'), { recursive: true });
  const kernel = {
    roots: { ...roots, root: (...args: Parameters<typeof roots.root>) => wrap(roots.root(...args)) },
    clock: { sleep: async () => undefined },
    redaction: { read: async (fn: (scope: { text(s: string): string }) => unknown) => await fn({ text: s => s }) },
  } as unknown as KernelPorts;
  const store = sessionStore(kernel);
  const sessionDir = (ferret: string, id: string) =>
    join(home, 'state/kiro/agent-homes', ferret, 'kiro/sessions', HASH, id);
  const plant = async (ferret: string, id: string, body: string) => {
    const dir = sessionDir(ferret, id);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'session.json'), sessionJson(id, '2026-12-20T09:00:00.000Z'));
    await writeFile(join(dir, 'messages.jsonl'), body);
    return join(dir, 'messages.jsonl');
  };
  const bind = async (ferret: FerretId) => await store.commit(ferret, await store.prepare(ferret, FOLDER));
  return { store, home, parent, sessionDir, plant, bind };
}

describe('Kiro names the file the roster hands the Tail', () => {
  test('a launch bound to a session with its messages names that file, with its size and time', async () => {
    const w = await world();
    await w.bind(f1);
    const body = await readFile(join(FIXTURES, 'plain-turn.jsonl'), 'utf8');
    const file = await w.plant('f1', 'sess_one', body);
    const stamp = await w.store.stamp(f1);
    expect(stamp?.file).toBe(file);
    expect(stamp?.size).toBe(new TextEncoder().encode(body).length);
    expect(stamp?.mtimeMs).toBeGreaterThan(0);
  });

  test('it names nothing while there is no launch, the session is not proven yet, or no file is there', async () => {
    const w = await world();
    expect(await w.store.stamp(f1)).toBeUndefined();
    await w.plant('f1', 'sess_before', 'x');
    await w.bind(f1);
    // Saved before the launch: never the pane's.
    expect(await w.store.stamp(f1)).toBeUndefined();
    await mkdir(w.sessionDir('f1', 'sess_new'), { recursive: true });
    await writeFile(
      join(w.sessionDir('f1', 'sess_new'), 'session.json'),
      sessionJson('sess_new', '2026-12-20T09:30:00.000Z'),
    );
    // Proven, but its messages are not written yet.
    expect(await w.store.stamp(f1)).toBeUndefined();
  });

  test('it never follows a link where the file belongs', async () => {
    const w = await world();
    await w.bind(f1);
    await mkdir(w.sessionDir('f1', 'sess_one'), { recursive: true });
    await writeFile(
      join(w.sessionDir('f1', 'sess_one'), 'session.json'),
      sessionJson('sess_one', '2026-12-20T09:30:00.000Z'),
    );
    const elsewhere = join(w.parent, 'elsewhere.jsonl');
    await writeFile(elsewhere, 'x\n');
    await symlink(elsewhere, join(w.sessionDir('f1', 'sess_one'), 'messages.jsonl'));
    expect(await w.store.stamp(f1)).toBeUndefined();
  });

  test('a look at the file that fails names nothing and never rejects', async () => {
    const w = await world(handle => ({
      ...handle,
      lstat: async at => {
        if (at.endsWith('/messages.jsonl')) throw new Error('the disk said no');
        return await handle.lstat(at);
      },
    }));
    await w.bind(f1);
    await w.plant('f1', 'sess_one', 'x\n');
    expect(await w.store.stamp(f1)).toBeUndefined();
  });

  test('a ferret never gets the file of another ferret', async () => {
    const w = await world();
    await w.bind(f1);
    await w.plant('f2', 'sess_other', 'x\n');
    expect(await w.store.stamp(f1)).toBeUndefined();
    expect(await w.store.stamp(f2)).toBeUndefined();
  });
});

describe('what the tail makes of that file is the conversation today’s reader shows, by id', () => {
  for (const name of ['plain-turn', 'tool-turn']) {
    test(`${name}: every id today’s reader shows is a tail record; the only extras are the turn markers`, async () => {
      const w = await world();
      await w.bind(f1);
      const body = await readFile(join(FIXTURES, `${name}.jsonl`), 'utf8');
      const file = await w.plant('f1', 'sess_one', body);
      const old = (await w.store.transcript.read(f1)).map(entry => entry.id);
      const out = createKiroTranslator().translate({
        input: { source: 'transcript', bytes: new TextEncoder().encode(body), from: 0, file },
      });
      const tail = out.records.map(record => record.recordId);
      expect(old.length).toBeGreaterThan(0);
      expect(new Set(tail).size).toBe(tail.length);
      // The only extras are the turn's own start and end, which today's reader does not show.
      expect(tail.filter(id => !old.includes(id)).every(id => /-turn-(start|end)$/u.test(id))).toBe(true);
      expect(old.filter(id => !tail.includes(id))).toEqual([]);
    });
  }
});

describe('the Tail host may read the file Kiro names', () => {
  test('a Kiro home under the state home is inside the roots the daemon gives the host, so the tap is not "missing"', async () => {
    const w = await world();
    await w.bind(f1);
    const file = await w.plant('f1', 'sess_one', 'x\n');
    expect((await w.store.stamp(f1))?.file).toBe(file);
    expect(readable(harnessTranscriptRoots(join(w.parent, 'user'), w.home), file)).toBe(true);
  });

  test('a file beside the agent homes in the state home (the devices’ or the vault’s) is refused', async () => {
    const w = await world();
    expect(
      readable(harnessTranscriptRoots(join(w.parent, 'user'), w.home), join(w.home, 'state', 'devices', 'x.jsonl')),
    ).toBe(false);
    expect(
      readable(
        harnessTranscriptRoots(join(w.parent, 'user'), w.home),
        join(w.home, 'state', 'kiro', 'other', 'x.jsonl'),
      ),
    ).toBe(false);
  });
});
