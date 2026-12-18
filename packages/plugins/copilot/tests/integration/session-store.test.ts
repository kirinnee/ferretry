/**
 * The Copilot session store over the REAL kernel roots and state port in a temp folder: the events file a ferret's launch
 * named is read from that ferret's own home and nowhere else, redaction masks what the transcript and listing show, and
 * every refusal (no binding, bad id, unplaceable path, unreadable file) is a plain sentence, never a guess.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FencedPath, FerretId, KernelPorts } from '@ferretry/kernel/contract';
import { nodeFs, rootsPortFor, state } from '@ferretry/kernel/host';
import { instantFromEpochMs, milliseconds } from '@ferretry/std';
import { ensureInternalRootBases } from '../../../../core/kernel/host/roots.ts';
import { COPILOT_SESSIONS } from '../../contract/index.ts';
import { DRAFT_TAIL_BYTES, scrub, sessionStore } from '../../daemon/adapters/session-store.ts';

const SESSION = '3f2b8c1e-9a4d-4e6f-8b7a-0c1d2e3f4a5b';
const OTHER = '9a8b7c6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d';
const f1 = 'f1' as FerretId;
const f2 = 'f2' as FerretId;
const SECRET = 'ghp_SYNTHETICSECRET';

const line = (value: unknown): string => JSON.stringify(value);
/** A session in the shape the Copilot CLI writes: a start, a titled turn with a tool call, usage, and a secret in the answer. */
const events = (id: string, folder: string, extra: readonly string[] = []): string =>
  [
    line({
      id: 'e1',
      type: 'session.start',
      timestamp: '2026-11-28T08:00:00.000Z',
      data: { sessionId: id, context: { cwd: folder } },
    }),
    line({ id: 'e2', type: 'user.message', timestamp: '2026-11-28T08:00:01.000Z', data: { content: `use ${SECRET}` } }),
    line({
      id: 'e3',
      type: 'assistant.message',
      timestamp: '2026-11-28T08:00:03.000Z',
      data: {
        content: 'Looking.',
        toolRequests: [
          { toolCallId: 'c1', name: 'bash', arguments: { command: `echo ${SECRET}`, nested: [`${SECRET}`, 4] } },
        ],
      },
    }),
    line({
      id: 'e4',
      type: 'assistant.usage',
      timestamp: '2026-11-28T08:00:03.100Z',
      data: { model: 'claude-sonnet-5.5', inputTokens: 1200, outputTokens: 40 },
    }),
    line({
      id: 'r1',
      type: 'tool.execution_complete',
      timestamp: '2026-11-28T08:00:04.000Z',
      data: { toolCallId: 'c1', toolName: `run-${SECRET}`, success: true, result: { content: `out ${SECRET}` } },
    }),
    line({
      id: 'x9',
      type: 'session.error',
      timestamp: '2026-11-28T08:00:04.500Z',
      data: { message: `failed ${SECRET}` },
    }),
    line({ id: 'e5', type: 'assistant.message', timestamp: '2026-11-28T08:00:05.000Z', data: { content: 'Done.' } }),
    line({
      id: 'e6',
      type: 'assistant.usage',
      timestamp: '2026-11-28T08:00:05.100Z',
      data: { model: 'claude-sonnet-5.5', inputTokens: 1300, outputTokens: 20 },
    }),
    line({
      id: 'e7',
      type: 'session.title_changed',
      timestamp: '2026-11-28T08:00:06.000Z',
      data: { title: `Title ${SECRET}` },
    }),
    ...extra,
  ].join('\n');

const worlds: string[] = [];
afterEach(async () => {
  for (const parent of worlds.splice(0)) await rm(parent, { recursive: true, force: true });
});

async function world(options: { sleep?: KernelPorts['clock']['sleep'] } = {}) {
  const parent = await mkdtemp(join(tmpdir(), 'ferretry-copilot-store-'));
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
      now: () => instantFromEpochMs(Date.parse('2026-11-28T08:00:00Z')),
      nowMs: () => Date.parse('2026-11-28T08:00:00Z'),
      after: () => () => undefined,
      sleep: options.sleep ?? (async () => undefined),
    },
    // Redaction masks a made-up token, the way a configured one would.
    redaction: {
      read: async (fn: (scope: { text(s: string): string }) => unknown) =>
        await fn({ text: s => s.replaceAll(SECRET, '[masked]') }),
    },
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
  return {
    store,
    kernel,
    home,
    eventsFile,
    plant,
    bindingFile: (ferret: string) => join(home, 'state/copilot/bindings', `${ferret}.json`),
  };
}

describe('binding a ferret to the session its launch named', () => {
  test('bind persists the session in the plugin state, and a ferret with none reads nothing', async () => {
    const w = await world();
    await expect(w.store.events(f1)).rejects.toThrow('Copilot has no proved session for this ferret');
    await w.store.bind(f1, SESSION);
    await mkdir(join(w.home, 'state/copilot/agent-homes/f1'), { recursive: true });
    expect(JSON.parse(await readFile(w.bindingFile('f1'), 'utf8'))).toEqual({ format: 1, session: SESSION });
    // No events file yet: the CLI has not written one, which is not an error.
    expect(await w.store.events(f1)).toBeUndefined();
    expect(await w.store.transcript.read(f1)).toEqual([]);
    expect(await w.store.usage.turns(f1)).toEqual([]);
  });

  test('a session id that is not a Copilot id is refused before any file is touched', async () => {
    const w = await world();
    await expect(w.store.events(f1, '../../etc/passwd')).rejects.toThrow('Copilot needs a valid session ID');
    await expect(w.store.events(f1, 'not-a-session')).rejects.toThrow('valid session');
  });

  test('a session id that is a link out of the ferret home is not followed, and a folder where the file belongs is not read', async () => {
    const w = await world();
    const outside = join(await mkdtemp(join(tmpdir(), 'ferretry-copilot-outside-')), 'events.jsonl');
    worlds.push(join(outside, '..'));
    await writeFile(outside, events(SESSION, '/work/outside'));
    const file = w.eventsFile('f1', SESSION);
    await mkdir(join(file, '..'), { recursive: true });
    await symlink(outside, file);
    expect(await w.store.events(f1, SESSION)).toBeUndefined();
    await rm(file);
    await mkdir(file);
    expect(await w.store.events(f1, SESSION)).toBeUndefined();
  });

  test('the events of one ferret are never read through another ferret', async () => {
    const w = await world();
    await w.plant('f1', SESSION, events(SESSION, '/work/one'));
    await w.store.bind(f1, SESSION);
    await w.store.bind(f2, SESSION);
    await mkdir(join(w.home, 'state/copilot/agent-homes/f2'), { recursive: true });
    expect(await w.store.events(f1)).toHaveLength(9);
    // f2 is bound to the same id but has no file in its own home.
    expect(await w.store.events(f2)).toBeUndefined();
  });
});

describe('transcript', () => {
  const seeded = async () => {
    const w = await world();
    await w.plant('f1', SESSION, events(SESSION, '/work/project', ['not json at all']));
    await w.store.bind(f1, SESSION);
    return w;
  };

  test('reads the entries with the secret masked in text and in nested tool data', async () => {
    const w = await seeded();
    const entries = await w.store.transcript.read(f1);
    expect(entries.length).toBeGreaterThan(2);
    const everything = JSON.stringify(entries);
    expect(everything).not.toContain(SECRET);
    expect(everything).toContain('[masked]');
    expect(entries.map(entry => entry.id)).toContain('e5');
  });

  test('pages after a known entry, bounds the page, and says nothing for an unknown cursor', async () => {
    const w = await seeded();
    const all = await w.store.transcript.read(f1);
    const first = all[0];
    if (first === undefined) throw new Error('no entries');
    expect((await w.store.transcript.read(f1, first.id)).map(entry => entry.id)).toEqual(
      all.slice(1).map(entry => entry.id),
    );
    expect((await w.store.transcript.read(f1, undefined, 2)).map(entry => entry.id)).toEqual(
      all.slice(0, 2).map(entry => entry.id),
    );
    expect(await w.store.transcript.read(f1, first.id, 0)).toEqual([]);
    expect(await w.store.transcript.read(f1, first.id, -3)).toEqual([]);
    expect(await w.store.transcript.read(f1, 'missing-entry')).toEqual([]);
  });

  test('finds one entry by id, masked, and undefined for a stranger', async () => {
    const w = await seeded();
    const all = await w.store.transcript.read(f1);
    const target = all.find(entry => entry.text === 'Done.');
    if (target === undefined) throw new Error('no final answer');
    expect((await w.store.transcript.find(f1, target.id))?.text).toBe('Done.');
    expect(await w.store.transcript.find(f1, 'nope')).toBeUndefined();
  });

  test('follow yields each entry once, sleeps on the clock between polls, and a later append arrives', async () => {
    const sleeps: number[] = [];
    let w: Awaited<ReturnType<typeof world>> | undefined;
    const abort = new AbortController();
    let appended = false;
    w = await world({
      sleep: async ms => {
        sleeps.push(Number(ms));
        if (!appended) {
          appended = true;
          const file = w?.eventsFile('f1', SESSION) ?? '';
          await writeFile(
            file,
            `${await readFile(file, 'utf8')}\n${line({ id: 'e8', type: 'assistant.message', timestamp: '2026-11-28T08:00:07.000Z', data: { content: 'Later.' } })}`,
          );
          return;
        }
        abort.abort();
      },
    });
    await w.plant('f1', SESSION, events(SESSION, '/work/project'));
    await w.store.bind(f1, SESSION);
    const seen: string[] = [];
    for await (const entry of w.store.transcript.follow(f1, abort.signal)) seen.push(entry.id);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toContain('e5');
    expect(seen.at(-1)).toBe('e8');
    expect(sleeps).toEqual([1000, 1000]);
  });

  test('follow stops at once when already aborted, and mid-pass when aborted while yielding', async () => {
    const w = await seeded();
    const already = new AbortController();
    already.abort();
    const none: string[] = [];
    for await (const entry of w.store.transcript.follow(f1, already.signal)) none.push(entry.id);
    expect(none).toEqual([]);
    const mid = new AbortController();
    const some: string[] = [];
    for await (const entry of w.store.transcript.follow(f1, mid.signal)) {
      some.push(entry.id);
      mid.abort();
    }
    expect(some).toHaveLength(1);
  });

  test('follow stops quietly when the abort interrupts the sleep, and surfaces any other sleep failure', async () => {
    const abort = new AbortController();
    const quiet = await world({
      sleep: async () => {
        abort.abort();
        throw new Error('sleep aborted');
      },
    });
    await quiet.plant('f1', SESSION, events(SESSION, '/work/project'));
    await quiet.store.bind(f1, SESSION);
    const seen: string[] = [];
    for await (const entry of quiet.store.transcript.follow(f1, abort.signal)) seen.push(entry.id);
    expect(seen.length).toBeGreaterThan(0);

    const broken = await world({
      sleep: async () => {
        throw new Error('clock failed');
      },
    });
    await broken.plant('f1', SESSION, events(SESSION, '/work/project'));
    await broken.store.bind(f1, SESSION);
    const run = async () => {
      for await (const _entry of broken.store.transcript.follow(f1, new AbortController().signal)) void _entry;
    };
    await expect(run()).rejects.toThrow('clock failed');
  });

  test('follow stops when the abort lands after the last entry of a pass and before the sleep', async () => {
    const w = await world();
    await w.plant('f1', SESSION, events(SESSION, '/work/project'));
    await w.store.bind(f1, SESSION);
    const abort = new AbortController();
    const all = (await w.store.transcript.read(f1)).length;
    let count = 0;
    for await (const _entry of w.store.transcript.follow(f1, abort.signal)) {
      void _entry;
      if (++count === all) abort.abort();
    }
    expect(count).toBe(all);
  });
});

describe('the masking walk over tool data', () => {
  const mask = async (text: string): Promise<string> => text.replaceAll(SECRET, '[masked]');

  test('an array stays an array, its strings masked, its other items untouched (it was once walked as an object, {"0": ...})', async () => {
    const value = { command: `echo ${SECRET}`, nested: [SECRET, 4, null, [SECRET], { deep: [SECRET] }] };
    const actual = await scrub(value, mask);
    expect(actual).toEqual({
      command: 'echo [masked]',
      nested: ['[masked]', 4, null, ['[masked]'], { deep: ['[masked]'] }],
    });
    expect(Array.isArray((actual as { nested: unknown }).nested)).toBe(true);
    expect(await scrub([], mask)).toEqual([]);
    expect(await scrub(7, mask)).toBe(7);
  });
});

describe('usage and conversations', () => {
  test('usage lists the turns, and only those since an instant when one is given', async () => {
    const w = await world();
    await w.plant('f1', SESSION, events(SESSION, '/work/project'));
    await w.store.bind(f1, SESSION);
    const turns = await w.store.usage.turns(f1);
    expect(turns).toHaveLength(2);
    const second = turns[1];
    if (second === undefined) throw new Error('no second turn');
    expect(await w.store.usage.turns(f1, second.at)).toEqual([second]);
  });

  test('lists the bound sessions with a folder, masked, filtered by folder, skipping the unreadable and the folderless', async () => {
    const w = await world();
    await w.plant('f1', SESSION, events(SESSION, '/work/project'));
    await w.store.bind(f1, SESSION);
    // f2: bound, file written, but the CLI never recorded a folder.
    await w.plant(
      'f2',
      OTHER,
      line({ id: 'x1', type: 'user.message', timestamp: '2026-11-28T08:00:01.000Z', data: { content: 'hi' } }),
    );
    await w.store.bind(f2, OTHER);
    // f3: bound, but its events file is an unreadable folder-shaped thing: skipped without a guess.
    const f3 = 'f3' as FerretId;
    await mkdir(w.eventsFile('f3', SESSION), { recursive: true });
    await w.store.bind(f3, SESSION);
    // f4: a binding file that fails its schema is skipped.
    await writeFile(w.bindingFile('f4'), '{"format":1,"session":"nope"}');

    const listed = await w.store.conversations.list();
    expect(listed).toHaveLength(1);
    expect(listed[0]).toMatchObject({ id: SESSION, folder: '/work/project', title: 'Title [masked]' });
    expect(await w.store.conversations.list('/work/project' as FencedPath)).toHaveLength(1);
    expect(await w.store.conversations.list('/elsewhere' as FencedPath)).toEqual([]);
  });

  test('a session with a folder but no title lists without one', async () => {
    const w = await world();
    await w.plant(
      'f1',
      SESSION,
      line({
        id: 'e1',
        type: 'session.start',
        timestamp: '2026-11-28T08:00:00.000Z',
        data: { sessionId: SESSION, context: { cwd: '/work/untitled' } },
      }),
    );
    await w.store.bind(f1, SESSION);
    const [only] = await w.store.conversations.list();
    expect(only?.folder).toBe('/work/untitled');
    expect(only && 'title' in only).toBe(false);
  });
});

void milliseconds;

describe('reply draft', () => {
  const at = '2026-11-28T08:00:07.000Z';
  const delta = (id: string, piece: string) =>
    line({ id, type: 'assistant.message_delta', timestamp: at, data: { deltaContent: piece } });
  const filler = (count: number) =>
    Array.from({ length: count }, (_, index) =>
      line({ id: `t${index}`, type: 'session.title_changed', timestamp: at, data: { title: 'x'.repeat(900) } }),
    );
  const draftWorld = async (body: string) => {
    const w = await world();
    await w.plant('f1', SESSION, body);
    await w.store.bind(f1, SESSION);
    return w;
  };

  test('the deltas after the last block end are the draft, masked like a transcript entry', async () => {
    const w = await draftWorld(
      events(SESSION, '/work/p', [delta('d1', `key ${SECRET.slice(0, 8)}`), delta('d2', `${SECRET.slice(8)} done`)]),
    );
    expect(await w.store.draft(f1)).toEqual({ id: 'd1', text: 'key [masked] done' });
  });

  test('no draft: no deltas, a final message after them, no events file yet, or a folder where the file belongs', async () => {
    expect(await (await draftWorld(events(SESSION, '/work/p'))).store.draft(f1)).toBeUndefined();
    const done = await draftWorld(
      events(SESSION, '/work/p', [
        delta('d1', 'Do'),
        line({ id: 'm', type: 'assistant.message', timestamp: at, data: { content: 'Done.' } }),
      ]),
    );
    expect(await done.store.draft(f1)).toBeUndefined();
    const w = await world();
    await w.store.bind(f1, SESSION);
    await mkdir(join(w.home, 'state/copilot/agent-homes/f1'), { recursive: true });
    expect(await w.store.draft(f1)).toBeUndefined();
    const file = w.eventsFile('f1', SESSION);
    await mkdir(file, { recursive: true });
    expect(await w.store.draft(f1)).toBeUndefined();
  });

  test('a ferret with no proved session is a refusal (read as no draft by the caller)', async () => {
    await expect((await world()).store.draft(f1)).rejects.toThrow('no proved session');
  });

  test('a file that has not moved is not read again, and one that grew gives the longer draft', async () => {
    const w = await draftWorld(events(SESSION, '/work/p', [delta('d1', 'aa')]));
    const file = w.eventsFile('f1', SESSION);
    const first = await w.store.draft(f1);
    expect(first).toEqual({ id: 'd1', text: 'aa' });
    // Same size and mtime, different bytes: only a cache could answer the old text.
    const before = await stat(file);
    await writeFile(file, (await readFile(file, 'utf8')).replace('"aa"', '"bb"'));
    await utimes(file, before.atime, before.mtime);
    expect(await w.store.draft(f1)).toBe(first);
    await writeFile(file, `${await readFile(file, 'utf8')}\n${delta('d2', 'cc')}`);
    expect(await w.store.draft(f1)).toEqual({ id: 'd1', text: 'bbcc' });
  });

  test('only the last window of a big file is read: a block that ended inside it gives a draft, one that began before it gives none', async () => {
    const big = Math.ceil((DRAFT_TAIL_BYTES * 2) / 1000);
    const proved = await draftWorld(
      [
        ...filler(big),
        line({ id: 'm', type: 'assistant.message', timestamp: at, data: { content: 'x' } }),
        delta('d1', 'ab'),
        delta('d2', 'cd'),
      ].join('\n'),
    );
    expect(await proved.store.draft(f1)).toEqual({ id: 'd1', text: 'abcd' });
    const longRun = await draftWorld(
      [
        line({ id: 'm', type: 'assistant.message', timestamp: at, data: { content: 'x' } }),
        ...Array.from({ length: big }, (_, index) => delta(`g${index}`, 'y'.repeat(900))),
      ].join('\n'),
    );
    expect(await longRun.store.draft(f1)).toBeUndefined();
  });
});
