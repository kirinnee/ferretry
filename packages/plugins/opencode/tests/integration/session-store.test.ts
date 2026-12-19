/**
 * The OpenCode session store over the REAL kernel state port, the REAL spawn adapter and a REAL child process: a small
 * executable stands in for `opencode` at the outside edge and answers `session export <id> --standalone` from files. Proved:
 * the binding is persisted where the kernel allows, the export is read in the ferret's isolated home, every failure of the
 * child or its output is a plain sentence, redaction masks text and structured tool data, and a reader follows a session.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FencedPath, FerretId, KernelPorts } from '@ferretry/kernel/contract';
import { bunSpawn, state } from '@ferretry/kernel/host';
import { instantFromEpochMs } from '@ferretry/std';
import { OPENCODE_SESSIONS } from '../../contract/index.ts';
import { sessionStore } from '../../daemon/adapters/session-store.ts';

const SESSION = 'ses_one_001';
const f1 = 'f1' as FerretId;
const f2 = 'f2' as FerretId;
const SECRET = 'sk-SYNTHETICSECRET';

const tokens = { input: 100, output: 20, reasoning: 5, cache: { read: 10, write: 0 } };
const model = { id: 'deepseek-flash', providerID: 'deepseek' };
/** An export in the V2 shape: a question, a finished answer with a tool call, a still-streaming answer, and an idle marker. */
const exported = (id: string, directory = '/work/project', extra: readonly unknown[] = []) => ({
  info: {
    id,
    tokens,
    cost: 0.002,
    model,
    time: { created: 1795666788045, updated: 1795666818486 },
    title: `Title ${SECRET}`,
    location: { directory },
  },
  messages: [
    { type: 'user', id: 'm1', time: { created: 1795666788359 }, text: `use ${SECRET}` },
    {
      type: 'assistant',
      id: 'm2',
      time: { created: 1795666788378, completed: 1795666789603 },
      model,
      tokens,
      cost: 0.001,
      content: [
        { type: 'text', text: 'Running.' },
        { type: 'reasoning', text: 'thinking' },
        {
          type: 'tool',
          id: 't1',
          name: 'bash',
          state: {
            status: 'completed',
            input: { command: `echo ${SECRET}`, args: [SECRET, 4, null] },
            output: `out ${SECRET}`,
          },
        },
        {
          type: 'tool',
          id: 't2',
          name: 'read',
          state: { status: 'error', error: { type: 'x', message: `denied ${SECRET}` } },
        },
        { type: 'tool', id: 't3', name: 'bash', state: { status: 'running' } },
      ],
    },
    {
      type: 'assistant',
      id: 'm3',
      time: { created: 1795666790000 },
      model,
      tokens,
      cost: 0.001,
      content: [{ type: 'text', text: 'streaming' }],
    },
    { type: 'idle', id: 'm4', time: { created: 1795666791000 }, outcome: 'succeeded' },
    ...extra,
  ],
});

/** The stand-in for `opencode`: prints `export-<id>.json` beside it, or fails the way a real one can. */
const SCRIPT = `#!/bin/sh
here=$(dirname "$0")
[ "$1" = session ] && [ "$2" = export ] && [ "$4" = --standalone ] || { echo "unexpected: $*" >&2; exit 64; }
printf '%s\\n' "$HOME" > "$here/home-of-$3.txt"
printf '%s\\n' "$PWD" > "$here/cwd-of-$3.txt"
[ -f "$here/exit-$3" ] && exit "$(cat "$here/exit-$3")"
cat "$here/export-$3.json"
`;

const folders: string[] = [];
afterEach(async () => {
  for (const folder of folders.splice(0)) await rm(folder, { recursive: true, force: true });
});

async function world(options: { binary?: boolean; sleep?: KernelPorts['clock']['sleep'] } = {}) {
  const parent = await mkdtemp(join(tmpdir(), 'ferretry-opencode-store-'));
  folders.push(parent);
  const home = join(parent, 'fy');
  await mkdir(join(home, 'state/opencode'), { recursive: true });
  for (const folder of ['', 'state', 'state/opencode']) await chmod(join(home, folder), 0o700);
  const bin = join(parent, 'bin');
  await mkdir(bin);
  const binary = join(bin, 'opencode');
  await writeFile(binary, SCRIPT);
  await chmod(binary, 0o755);
  let now = 1_000_000;
  const kernel = {
    spawn: bunSpawn({ PATH: process.env.PATH ?? '/usr/bin:/bin' }),
    state: state.createStatePort({
      home,
      pluginId: 'opencode',
      files: [OPENCODE_SESSIONS],
      fs: state.createNodeHostFs(),
    }),
    clock: {
      now: () => instantFromEpochMs(now),
      nowMs: () => now,
      after: () => () => undefined,
      sleep: options.sleep ?? (async () => undefined),
    },
    redaction: {
      read: async (fn: (scope: { text(s: string): string }) => unknown) =>
        await fn({ text: s => s.replaceAll(SECRET, '[masked]') }),
    },
  } as unknown as KernelPorts;
  const homes = join(parent, 'homes');
  const homeFor = async (ferret: FerretId) => {
    const path = join(homes, ferret);
    await mkdir(path, { recursive: true });
    return path as FencedPath;
  };
  const located: string[] = [];
  const store = sessionStore(kernel, homeFor, async () => {
    located.push('asked');
    return options.binary === false ? undefined : binary;
  });
  return {
    store,
    bin,
    homes,
    located,
    advance: (ms: number) => {
      now += ms;
    },
    write: (name: string, text: string) => writeFile(join(bin, name), text),
    plant: (id: string, value: unknown = exported(id)) =>
      writeFile(join(bin, `export-${id}.json`), JSON.stringify(value)),
    bindingFile: (ferret: string) => join(home, 'state/opencode/bindings', `${ferret}.json`),
  };
}

describe('binding and snapshotting', () => {
  test('bind persists where the kernel allows, and a ferret with none reads nothing', async () => {
    const w = await world();
    await expect(w.store.snapshot(f1)).rejects.toThrow('OpenCode has no proved session for this ferret');
    await w.store.bind(f1, SESSION);
    expect(JSON.parse(await readFile(w.bindingFile('f1'), 'utf8'))).toEqual({ format: 1, session: SESSION });
  });

  test('the export is read by the real child in the ferret’s isolated home, and masked nowhere by the snapshot itself', async () => {
    const w = await world();
    await w.plant(SESSION);
    await w.store.bind(f1, SESSION);
    const snapshot = await w.store.snapshot(f1);
    expect(snapshot.info.id).toBe(SESSION);
    expect(snapshot.messages).toHaveLength(4);
    expect((await readFile(join(w.bin, `home-of-${SESSION}.txt`), 'utf8')).trim()).toBe(join(w.homes, 'f1/home'));
    expect((await readFile(join(w.bin, `cwd-of-${SESSION}.txt`), 'utf8')).trim()).toBe(join(w.homes, 'f1'));
  });

  test('a session id that is not an OpenCode id never reaches the child', async () => {
    const w = await world();
    await expect(w.store.snapshot(f1, '../../etc/passwd')).rejects.toThrow('OpenCode needs a valid session ID');
    await expect(w.store.snapshot(f1, 'sess_wrong_prefix')).rejects.toThrow('valid session ID');
    expect(w.located).toEqual([]);
  });

  test('a machine with no OpenCode V2 says so', async () => {
    const w = await world({ binary: false });
    await w.store.bind(f1, SESSION);
    await expect(w.store.snapshot(f1)).rejects.toThrow('OpenCode V2 could not be found');
  });

  test('a child that fails is a complete-read refusal, never a partial snapshot', async () => {
    const w = await world();
    await w.plant(SESSION);
    await w.write(`exit-${SESSION}`, '1');
    await expect(w.store.snapshot(f1, SESSION)).rejects.toThrow(
      'The OpenCode session export could not be read completely',
    );
  });

  test('output that is not JSON, not a V2 export, or another session’s export is refused with a sentence that quotes nothing', async () => {
    const w = await world();
    await w.write(`export-${SESSION}.json`, `<html>${SECRET}`);
    await expect(w.store.snapshot(f1, SESSION)).rejects.toThrow(
      'OpenCode did not return a complete JSON session export',
    );
    await w.write(`export-${SESSION}.json`, JSON.stringify({ info: { id: SESSION }, messages: 'nope' }));
    await expect(w.store.snapshot(f1, SESSION)).rejects.toThrow('not a supported V2 session snapshot');
    await w.plant(SESSION, exported('ses_other_999'));
    await expect(w.store.snapshot(f1, SESSION)).rejects.toThrow('OpenCode exported another session');
    await w.plant(
      SESSION,
      exported(SESSION, '/work/project', [{ type: 'user', id: 'm1', time: { created: 1 }, text: 'dup' }]),
    );
    await expect(w.store.snapshot(f1, SESSION)).rejects.toThrow('duplicate message IDs');
  });
});

describe('transcript', () => {
  const seeded = async () => {
    const w = await world();
    await w.plant(SESSION);
    await w.store.bind(f1, SESSION);
    return w;
  };

  test('reads completed records only, with the secret masked in text and in structured tool data', async () => {
    const w = await seeded();
    const entries = await w.store.transcript.read(f1);
    expect(entries.map(entry => entry.id)).toEqual(['m1', 'm2', 'm2:tool:t1', 'm2:tool:t2', 'm4']);
    const everything = JSON.stringify(entries);
    expect(everything).not.toContain(SECRET);
    expect(everything).toContain('[masked]');
    // A tool with no result yet is not an entry, and a streaming answer is not one either.
    expect(entries.find(entry => entry.id === 'm2:tool:t2')?.text).toBe('denied [masked]');
  });

  test('pages after a known entry, bounds the page, and says nothing for an unknown cursor', async () => {
    const w = await seeded();
    expect((await w.store.transcript.read(f1, 'm2')).map(entry => entry.id)).toEqual([
      'm2:tool:t1',
      'm2:tool:t2',
      'm4',
    ]);
    expect((await w.store.transcript.read(f1, undefined, 2)).map(entry => entry.id)).toEqual(['m1', 'm2']);
    expect(await w.store.transcript.read(f1, 'm1', -1)).toEqual([]);
    expect(await w.store.transcript.read(f1, 'unknown')).toEqual([]);
    expect((await w.store.transcript.find(f1, 'm4'))?.role).toBe('system');
    expect(await w.store.transcript.find(f1, 'nope')).toBeUndefined();
  });

  test('one reader per ferret reuses a fresh export and rebinding or forgetting starts a new one', async () => {
    const w = await seeded();
    await w.store.transcript.read(f1);
    // Inside the poll window the child is not asked again, so a changed export is not seen yet.
    await w.plant(SESSION, exported(SESSION, '/work/changed'));
    await w.write(`export-${SESSION}.json`, 'broken');
    expect(await w.store.transcript.read(f1)).toHaveLength(5);
    w.store.forget(f1);
    await expect(w.store.transcript.read(f1)).rejects.toThrow('complete JSON');
    await w.plant(SESSION);
    await w.store.bind(f1, SESSION);
    expect(await w.store.transcript.read(f1)).toHaveLength(5);
  });

  test('follow yields each entry once, waits on the clock, and a later answer arrives', async () => {
    const waits: number[] = [];
    const abort = new AbortController();
    let appended = false;
    let w: Awaited<ReturnType<typeof world>> | undefined;
    w = await world({
      sleep: async ms => {
        waits.push(Number(ms));
        if (!appended) {
          appended = true;
          w?.advance(10_000);
          await w?.plant(
            SESSION,
            exported(SESSION, '/work/project', [
              { type: 'user', id: 'm5', time: { created: 1795666795000 }, text: 'one more' },
            ]),
          );
          return;
        }
        abort.abort();
      },
    });
    await w.plant(SESSION);
    await w.store.bind(f1, SESSION);
    const seen: string[] = [];
    for await (const entry of w.store.transcript.follow(f1, abort.signal)) seen.push(entry.id);
    expect(seen).toEqual(['m1', 'm2', 'm2:tool:t1', 'm2:tool:t2', 'm4', 'm5']);
    expect(waits).toEqual([3000, 3000]);
  });

  test('follow stops at once when aborted, mid-pass, or by the abort that interrupts the sleep, and surfaces another sleep failure', async () => {
    const w = await seeded();
    const already = new AbortController();
    already.abort();
    for await (const _entry of w.store.transcript.follow(f1, already.signal)) throw new Error('nothing to yield');
    const mid = new AbortController();
    const some: string[] = [];
    for await (const entry of w.store.transcript.follow(f1, mid.signal)) {
      some.push(entry.id);
      mid.abort();
    }
    expect(some).toEqual(['m1']);

    const abort = new AbortController();
    const interrupted = await world({
      sleep: async () => {
        abort.abort();
        throw new Error('aborted');
      },
    });
    await interrupted.plant(SESSION);
    await interrupted.store.bind(f1, SESSION);
    const ids: string[] = [];
    for await (const entry of interrupted.store.transcript.follow(f1, abort.signal)) ids.push(entry.id);
    expect(ids).toHaveLength(5);

    const broken = await world({
      sleep: async () => {
        throw new Error('clock failed');
      },
    });
    await broken.plant(SESSION);
    await broken.store.bind(f1, SESSION);
    const drain = async () => {
      for await (const _entry of broken.store.transcript.follow(f1, new AbortController().signal)) void _entry;
    };
    await expect(drain()).rejects.toThrow('clock failed');
  });

  test('follow stops when the abort lands on the last entry of a pass', async () => {
    const w = await seeded();
    const abort = new AbortController();
    let count = 0;
    for await (const _entry of w.store.transcript.follow(f1, abort.signal)) {
      void _entry;
      if (++count === 5) abort.abort();
    }
    expect(count).toBe(5);
  });
});

describe('usage and conversations', () => {
  test('usage lists the completed turns, and only those since an instant', async () => {
    const w = await world();
    await w.plant(SESSION, exported(SESSION));
    await w.store.bind(f1, SESSION);
    const turns = await w.store.usage.turns(f1);
    expect(turns).toMatchObject([{ turn: 1, model: 'deepseek/deepseek-flash', inputTokens: 100, outputTokens: 20 }]);
    const first = turns[0];
    if (first === undefined) throw new Error('no turn');
    expect(await w.store.usage.turns(f1, first.at)).toHaveLength(1);
    expect(await w.store.usage.turns(f1, instantFromEpochMs(Date.parse(String(first.at)) + 1))).toEqual([]);
  });

  test('lists the bound sessions, masked, filtered by folder, skipping a session whose export fails', async () => {
    const w = await world();
    await w.plant(SESSION, exported(SESSION, '/work/project'));
    await w.store.bind(f1, SESSION);
    await w.plant('ses_two_002', exported('ses_two_002', '/work/other'));
    await w.store.bind(f2, 'ses_two_002');
    const f3 = 'f3' as FerretId;
    await w.store.bind(f3, 'ses_broken_3');
    await w.write('exit-ses_broken_3', '2');

    const all = await w.store.conversations.list();
    expect(all.map(found => found.id).sort()).toEqual([SESSION, 'ses_two_002']);
    expect(all.find(found => found.id === SESSION)).toMatchObject({ folder: '/work/project', title: 'Title [masked]' });
    expect(await w.store.conversations.list('/work/project' as FencedPath)).toHaveLength(1);
    expect(await w.store.conversations.list('/nowhere' as FencedPath)).toEqual([]);
  });

  test('a session without a title lists without one, dated by its last update or creation', async () => {
    const w = await world();
    const value = exported(SESSION);
    const { title: _title, ...info } = value.info;
    void _title;
    await w.plant(SESSION, { ...value, info });
    await w.store.bind(f1, SESSION);
    const [only] = await w.store.conversations.list();
    expect(only && 'title' in only).toBe(false);
    expect(only?.updatedAt).toBe(instantFromEpochMs(1795666818486));
    const created = { ...value, info: { ...info, time: { created: 1795666788045 } } };
    await w.plant(SESSION, created);
    w.advance(10_000);
    expect((await w.store.conversations.list())[0]?.updatedAt).toBe(instantFromEpochMs(1795666788045));
  });
});
