/**
 * The Kiro session store over the REAL kernel roots (a fenced temp folder): the transcript a launch is bound to is read from
 * that ferret's own `agent-homes` folder and nowhere else, a launch passes over every session already there (readable or
 * half-written), redaction masks what the transcript shows, and every refusal is empty or a plain sentence, never a guess.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { FerretId, KernelPorts } from '@ferretry/kernel/contract';
import { nodeFs, rootsPortFor } from '@ferretry/kernel/host';
import { ensureInternalRootBases } from '../../../../core/kernel/host/roots.ts';
import { sessionStore } from '../../daemon/adapters/session-store.ts';

const f1 = 'f1' as FerretId;
const f2 = 'f2' as FerretId;
const SECRET = 'kiro_SYNTHETICSECRET';
const HASH = 'd99a65eea9039456';

const reply = (id: string, text: string): string =>
  `${JSON.stringify({ id, timestamp: '2026-12-17T09:00:00.000Z', payload: { type: 'assistant', operationType: 'Say', content: text } })}\n`;
const prompt = (id: string, text: string): string =>
  `${JSON.stringify({ id, timestamp: '2026-12-17T08:59:00.000Z', payload: { type: 'user', content: text } })}\n`;
const FOLDER = '/work/project';
const sessionJson = (id: string, at: string, folder = FOLDER, named = id): string =>
  JSON.stringify({ id: named, createdAt: at, lastModifiedAt: at, title: 'T', workspacePaths: [folder] });

const worlds: string[] = [];
afterEach(async () => {
  for (const parent of worlds.splice(0)) await rm(parent, { recursive: true, force: true });
});

interface WorldOptions {
  readonly sleep?: KernelPorts['clock']['sleep'];
  readonly sliced?: boolean;
  readonly roots?: (real: KernelPorts['roots']) => KernelPorts['roots'];
}

async function world(options: WorldOptions = {}) {
  const parent = await mkdtemp(join(tmpdir(), 'ferretry-kiro-store-'));
  worlds.push(parent);
  const home = join(parent, 'fy');
  await mkdir(join(home, 'state/kiro/agent-homes'), { recursive: true });
  for (const folder of ['', 'state', 'state/kiro', 'state/kiro/agent-homes']) await chmod(join(home, folder), 0o700);
  const fs = nodeFs(() => crypto.randomUUID());
  await ensureInternalRootBases(fs, { home, plugin: 'kiro' }, ['agent-homes']);
  const real = rootsPortFor(
    fs,
    { home, plugin: 'kiro', worktrees: join(parent, 'worktrees') },
    ['agent-homes'],
    () => undefined,
    { hardLinkRoots: [] },
  );
  // What the harness's prepareHome leaves before a launch: the ferret's home with Kiro's own folder in it.
  for (const ferret of ['f1', 'f2'])
    await mkdir(join(home, 'state/kiro/agent-homes', ferret, 'kiro'), { recursive: true });
  const mask = (s: string) => s.replaceAll(SECRET, '[masked]');
  const kernel = {
    roots: options.roots === undefined ? real : options.roots(real),
    clock: { sleep: options.sleep ?? (async () => undefined) },
    redaction: {
      read: async (fn: (scope: { text(s: string): string; textAsync?(s: string): Promise<string> }) => unknown) =>
        await fn(options.sliced === true ? { text: mask, textAsync: async s => mask(s) } : { text: mask }),
    },
  } as unknown as KernelPorts;
  const store = sessionStore(kernel);
  const homeOf = (ferret: string) => join(home, 'state/kiro/agent-homes', ferret);
  const sessionDir = (ferret: string, id: string, hash = HASH) => join(homeOf(ferret), 'kiro/sessions', hash, id);
  const plant = async (ferret: string, id: string, at: string, body: string, hash = HASH) => {
    const dir = sessionDir(ferret, id, hash);
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'session.json'), sessionJson(id, at));
    await writeFile(join(dir, 'messages.jsonl'), body);
    return dir;
  };
  return { store, home, homeOf, sessionDir, plant };
}

/** A launch of `ferret` in the work folder: what the harness does once its runner has started. */
const bind = async (w: Awaited<ReturnType<typeof world>>, ferret: FerretId, resume?: string) =>
  await w.store.commit(ferret, await w.store.prepare(ferret, FOLDER, resume));

const texts = async (w: Awaited<ReturnType<typeof world>>, ferret: FerretId) =>
  (await w.store.transcript.read(ferret)).map(entry => entry.text);

describe('the transcript is the launch’s own session in the ferret’s own home', () => {
  test('before any launch nothing is read, never the newest file', async () => {
    const w = await world();
    await w.plant('f1', 'sess_a', '2026-12-17T08:00:00.000Z', reply('r1', 'old'));
    expect(await texts(w, f1)).toEqual([]);
    expect(await w.store.transcript.find(f1, 'r1')).toBeUndefined();
  });

  test('a fresh launch passes over what was saved before it and reads the first session saved since', async () => {
    const w = await world();
    await w.plant('f1', 'sess_previous', '2026-12-17T08:00:00.000Z', reply('p', 'previous'));
    await bind(w, f1);
    expect(await texts(w, f1)).toEqual([]);
    await w.plant('f1', 'sess_second', '2026-12-17T09:40:00.000Z', reply('s', 'second'), 'bbbbbbbbbbbbbbbb');
    await w.plant('f1', 'sess_first', '2026-12-17T09:30:00.000Z', reply('f', 'first'), 'cccccccccccccccc');
    // The earlier-created of two new sessions is the pane's; a later `/new` never takes its place.
    expect(await texts(w, f1)).toEqual(['first']);
    await w.plant('f1', 'sess_previous', '2026-12-17T10:00:00.000Z', reply('p', 'previous again'));
    expect(await texts(w, f1)).toEqual(['first']);
  });

  test('a session folder with files still missing at launch is already there: its files arriving later are never the pane’s', async () => {
    const w = await world();
    const previous = w.sessionDir('f1', 'sess_previous');
    await mkdir(previous, { recursive: true });
    await writeFile(join(previous, 'session.json'), sessionJson('sess_previous', '2026-12-17T08:00:00.000Z'));
    await mkdir(w.sessionDir('f1', 'sess_empty'), { recursive: true });
    await bind(w, f1);
    await writeFile(join(previous, 'messages.jsonl'), reply('p', 'previous reply'));
    await writeFile(
      join(w.sessionDir('f1', 'sess_empty'), 'session.json'),
      sessionJson('sess_empty', '2026-12-17T08:30:00.000Z'),
    );
    await writeFile(join(w.sessionDir('f1', 'sess_empty'), 'messages.jsonl'), reply('e', 'empty one'));
    expect(await texts(w, f1)).toEqual([]);
    expect(await w.store.transcript.find(f1, 'p')).toBeUndefined();
    await w.plant('f1', 'sess_fresh', '2026-12-17T09:30:00.000Z', reply('n', 'fresh'), 'bbbbbbbbbbbbbbbb');
    expect(await texts(w, f1)).toEqual(['fresh']);
  });

  test('resuming reads that session by its folder name or its bare id; an id nothing saved reads as empty', async () => {
    const w = await world();
    await w.plant('f1', 'sess_older', '2026-12-17T08:00:00.000Z', reply('o', 'older'), 'aaaaaaaaaaaaaaaa');
    await w.plant('f1', 'sess_newer', '2026-12-17T09:30:00.000Z', reply('n', 'newer'), 'bbbbbbbbbbbbbbbb');
    await bind(w, f1, 'sess_older');
    expect(await texts(w, f1)).toEqual(['older']);
    await bind(w, f1, 'newer');
    expect(await texts(w, f1)).toEqual(['newer']);
    await bind(w, f1, 'sess_missing');
    expect(await texts(w, f1)).toEqual([]);
  });

  test('a launch record this reader did not write is unknown, never a guess', async () => {
    const w = await world();
    await w.plant('f1', 'sess_a', '2026-12-17T08:00:00.000Z', reply('a', 'a'));
    for (const bad of [
      'not json',
      '{"known":"x"}',
      '{"resume":"has space","known":[]}',
      '[]',
      '{"known":[]}',
      '{"folder":"/work/project","known":[],"session":"../escape"}',
    ]) {
      await writeFile(join(w.homeOf('f1'), 'launch.json'), bad);
      expect(await texts(w, f1)).toEqual([]);
    }
  });

  test('a history file, an unreadable session, a lone session.json and stray files are passed over', async () => {
    const w = await world();
    await bind(w, f1);
    const sessions = join(w.homeOf('f1'), 'kiro/sessions');
    await mkdir(join(sessions, 'cli'), { recursive: true });
    await writeFile(join(sessions, 'cli', 'sess_a.history'), 'reply with ok\n');
    await mkdir(join(sessions, 'bad name'), { recursive: true });
    await mkdir(join(sessions, 'hashhashhashhash/sess_broken'), { recursive: true });
    await writeFile(join(sessions, 'hashhashhashhash/sess_broken/session.json'), 'not json');
    await writeFile(join(sessions, 'hashhashhashhash/sess_broken/messages.jsonl'), reply('b', 'broken'));
    await mkdir(join(sessions, 'hashhashhashhash/sess_nomessages'), { recursive: true });
    await writeFile(
      join(sessions, 'hashhashhashhash/sess_nomessages/session.json'),
      sessionJson('sess_nomessages', '2026-12-17T10:00:00.000Z'),
    );
    await writeFile(join(sessions, 'hashhashhashhash/notes.txt'), 'a file where a session folder would be');
    await mkdir(join(sessions, 'hashhashhashhash/not_a_session'), { recursive: true });
    expect(await texts(w, f1)).toEqual([]);
    expect(await w.store.transcript.find(f1, 'x')).toBeUndefined();
  });

  test('another ferret’s conversation is never reached; an unplain ferret id reads nothing and cannot bind', async () => {
    const w = await world();
    await bind(w, f1);
    await w.plant('f2', 'sess_other', '2026-12-17T09:00:00.000Z', reply('o', 'other'));
    expect(await texts(w, f1)).toEqual([]);
    await bind(w, f2);
    expect(await texts(w, f1)).toEqual([]);
    expect(await w.store.transcript.read('../f2' as FerretId)).toEqual([]);
    await expect(bind(w, '../f2' as FerretId)).rejects.toThrow('The Kiro session could not be placed');
  });

  test('only a session proven to be this launch’s is read: its folder and its own id must match, and an earlier unfinished chat is waited for', async () => {
    const w = await world();
    await bind(w, f1);
    await w.plant('f1', 'sess_other_folder', '2026-12-17T09:00:00.000Z', reply('o', 'elsewhere'));
    await writeFile(
      join(w.sessionDir('f1', 'sess_other_folder'), 'session.json'),
      sessionJson('sess_other_folder', '2026-12-17T09:00:00.000Z', '/work/other'),
    );
    await w.plant('f1', 'sess_renamed', '2026-12-17T09:01:00.000Z', reply('r', 'renamed'));
    await writeFile(
      join(w.sessionDir('f1', 'sess_renamed'), 'session.json'),
      sessionJson('sess_renamed', '2026-12-17T09:01:00.000Z', FOLDER, 'sess_someone_else'),
    );
    expect(await texts(w, f1)).toEqual([]);
    // Two new chats, written one file at a time: the later one is complete first and is NOT served.
    await w.plant('f1', 'sess_later', '2026-12-17T09:30:00.000Z', reply('l', 'later'), 'bbbbbbbbbbbbbbbb');
    await mkdir(w.sessionDir('f1', 'sess_first', 'cccccccccccccccc'), { recursive: true });
    await writeFile(join(w.sessionDir('f1', 'sess_first', 'cccccccccccccccc'), 'messages.jsonl'), reply('f', 'first'));
    expect(await texts(w, f1)).toEqual([]);
    await writeFile(
      join(w.sessionDir('f1', 'sess_first', 'cccccccccccccccc'), 'session.json'),
      sessionJson('sess_first', '2026-12-17T09:10:00.000Z'),
    );
    expect(await texts(w, f1)).toEqual(['first']);
    // Pinned: a chat that now looks earlier cannot take its place, and the pin is what the binding file says.
    await w.plant('f1', 'sess_even_earlier', '2026-12-17T08:00:00.000Z', reply('e', 'earlier'), 'dddddddddddddddd');
    expect(await texts(w, f1)).toEqual(['first']);
    expect(await w.store.bound(f1)).toBe(true);
    expect(await w.store.bound(f2)).toBe(false);
  });

  test('a session.json over the cap is refused for that session alone: a resume and a new chat still find theirs', async () => {
    const w = await world();
    await w.plant('f1', 'sess_target', '2026-12-17T08:00:00.000Z', reply('t', 'target'));
    await bind(w, f1, 'sess_target');
    expect(await texts(w, f1)).toEqual(['target']);
    // A new chat: an unrelated session saved since the launch whose session.json is over the cap is passed over, not waited for.
    await bind(w, f1);
    await w.plant('f1', 'sess_huge', '2026-12-17T08:30:00.000Z', reply('h', 'huge'), 'bbbbbbbbbbbbbbbb');
    await writeFile(
      join(w.sessionDir('f1', 'sess_huge', 'bbbbbbbbbbbbbbbb'), 'session.json'),
      'x'.repeat(1024 * 1024 + 1),
    );
    await w.plant('f1', 'sess_new', '2026-12-17T09:30:00.000Z', reply('n', 'new'), 'cccccccccccccccc');
    expect(await texts(w, f1)).toEqual(['new']);
  });

  test('preparing a launch writes nothing: the binding the ferret has stays until a started launch commits', async () => {
    const w = await world();
    await w.plant('f1', 'sess_old', '2026-12-17T08:00:00.000Z', reply('o', 'old'));
    await bind(w, f1, 'sess_old');
    expect(await texts(w, f1)).toEqual(['old']);
    const before = await readFile(join(w.homeOf('f1'), 'launch.json'), 'utf8');
    await w.store.prepare(f1, FOLDER);
    expect(await readFile(join(w.homeOf('f1'), 'launch.json'), 'utf8')).toBe(before);
    expect(await texts(w, f1)).toEqual(['old']);
  });

  test('a read in flight across a relaunch never restores the old launch’s binding: the new pane reads its own chat', async () => {
    let gate: (() => void) | undefined;
    let reached: (() => void) | undefined;
    const holding = new Promise<void>(resolve => (reached = resolve));
    const released = new Promise<void>(resolve => (gate = resolve));
    let armed = true;
    const w = await world({
      roots: real => ({
        ...real,
        root: (...args: Parameters<typeof real.root>) =>
          new Proxy(real.root(...args), {
            get(target, property) {
              const value = Reflect.get(target, property) as unknown;
              if (typeof value !== 'function') return value;
              if (property !== 'readText') return value.bind(target);
              return async (...call: Parameters<typeof target.readText>) => {
                // The first look at a session.json stops here, AFTER the launch record was read.
                if (armed && String(call[0]).endsWith('session.json')) {
                  armed = false;
                  reached?.();
                  await released;
                }
                return await target.readText(...call);
              };
            },
          }),
      }),
    });
    await bind(w, f1);
    await w.plant('f1', 'sess_a', '2026-12-17T09:00:00.000Z', reply('a', 'first launch chat'));
    const inFlight = texts(w, f1);
    await holding;
    // The pane is relaunched while that read is still looking at the first launch's session.
    await bind(w, f1);
    gate?.();
    expect(await inFlight).toEqual([]);
    const record = JSON.parse(await readFile(join(w.homeOf('f1'), 'launch.json'), 'utf8')) as {
      session?: string;
      known: string[];
    };
    expect(record.session).toBeUndefined();
    expect(record.known).toEqual(['sess_a']);
    expect(await texts(w, f1)).toEqual([]);
    await w.plant('f1', 'sess_b', '2026-12-17T09:30:00.000Z', reply('b', 'second launch chat'), 'bbbbbbbbbbbbbbbb');
    expect(await texts(w, f1)).toEqual(['second launch chat']);
  });

  test('a record that cannot be written fails that launch alone: the next commit still goes through', async () => {
    let failing = true;
    const w = await world({
      roots: real => ({
        ...real,
        root: (...args: Parameters<typeof real.root>) =>
          new Proxy(real.root(...args), {
            get(target, property) {
              const value = Reflect.get(target, property) as unknown;
              if (typeof value !== 'function') return value;
              if (property !== 'writeText') return value.bind(target);
              return async (...call: Parameters<typeof target.writeText>) => {
                if (failing) {
                  failing = false;
                  throw new Error('the disk refused the record');
                }
                return await target.writeText(...call);
              };
            },
          }),
      }),
    });
    await w.plant('f1', 'sess_old', '2026-12-17T08:00:00.000Z', reply('o', 'old'));
    await expect(bind(w, f1, 'sess_old')).rejects.toThrow('the disk refused the record');
    await bind(w, f1, 'sess_old');
    expect(await texts(w, f1)).toEqual(['old']);
  });

  test('two reads of one launch pin the session once and agree', async () => {
    const w = await world();
    await bind(w, f1);
    await w.plant('f1', 'sess_a', '2026-12-17T09:00:00.000Z', reply('a', 'chat'));
    expect(await Promise.all([texts(w, f1), texts(w, f1)])).toEqual([['chat'], ['chat']]);
  });

  test('a launch is refused with a plain sentence when the fence cannot place the record', async () => {
    const w = await world({
      roots: real => ({
        ...real,
        root: (...args: Parameters<typeof real.root>) => {
          const root = real.root(...args);
          return { ...root, resolve: () => ({ ok: false, error: 'outside' }) } as unknown as typeof root;
        },
      }),
    });
    await expect(bind(w, f1)).rejects.toThrow('The Kiro session could not be placed');
  });
});

describe('what the transcript shows', () => {
  test('entries come back newest last, can be paged and found by id, and a planted secret is masked (sliced scan too)', async () => {
    for (const sliced of [false, true]) {
      const w = await world({ sliced });
      await bind(w, f1);
      await w.plant(
        'f1',
        'sess_a',
        '2026-12-17T09:00:00.000Z',
        prompt('u1', 'first') + reply('a1', `used ${SECRET}`) + reply('a2', 'last'),
      );
      const all = await w.store.transcript.read(f1);
      expect(all.map(entry => entry.text)).toEqual(['first', 'used [masked]', 'last']);
      const [first, second, third] = all;
      expect((await w.store.transcript.read(f1, first?.id)).map(entry => entry.text)).toEqual([
        'used [masked]',
        'last',
      ]);
      expect((await w.store.transcript.read(f1, first?.id, 1)).map(entry => entry.text)).toEqual(['used [masked]']);
      expect(await w.store.transcript.read(f1, undefined, -3)).toEqual([]);
      expect(await w.store.transcript.read(f1, 'nope')).toEqual([]);
      expect((await w.store.transcript.find(f1, third?.id ?? ''))?.text).toBe('last');
      expect((await w.store.transcript.find(f1, second?.id ?? ''))?.text).toBe('used [masked]');
      expect(await w.store.transcript.find(f1, 'nope')).toBeUndefined();
    }
  });

  test('following yields each entry once as the file grows, and ends quietly when told to stop', async () => {
    const controller = new AbortController();
    let polls = 0;
    const w = await world({
      sleep: async () => {
        polls += 1;
        if (polls === 1)
          await w.plant('f1', 'sess_a', '2026-12-17T09:00:00.000Z', prompt('u1', 'one') + reply('a1', 'two'));
        else controller.abort();
      },
    });
    await bind(w, f1);
    const seen: string[] = [];
    for await (const entry of w.store.transcript.follow(f1, controller.signal)) seen.push(entry.text ?? '');
    expect(seen).toEqual(['one', 'two']);
  });

  test('a sleep that fails while not stopping is thrown; one cut short by the stop is not', async () => {
    const failing = await world({
      sleep: async () => {
        throw new Error('clock broke');
      },
    });
    await bind(failing, f1);
    await expect(
      (async () => {
        for await (const _ of failing.store.transcript.follow(f1, new AbortController().signal)) void _;
      })(),
    ).rejects.toThrow('clock broke');

    const controller = new AbortController();
    const stopped = await world({
      sleep: async () => {
        controller.abort();
        throw new Error('woken by the stop');
      },
    });
    await bind(stopped, f1);
    for await (const _ of stopped.store.transcript.follow(f1, controller.signal)) void _;
  });

  test('stopping before the first read ends the follow, and stopping mid-batch yields nothing more', async () => {
    const before = await world();
    const early = new AbortController();
    early.abort();
    for await (const _ of before.store.transcript.follow(f1, early.signal)) void _;

    const w = await world();
    await bind(w, f1);
    await w.plant('f1', 'sess_a', '2026-12-17T09:00:00.000Z', prompt('u1', 'one') + reply('a1', 'two'));
    const controller = new AbortController();
    const seen: string[] = [];
    for await (const entry of w.store.transcript.follow(f1, controller.signal)) {
      seen.push(entry.text ?? '');
      controller.abort();
    }
    expect(seen).toEqual(['one']);
  });
});
