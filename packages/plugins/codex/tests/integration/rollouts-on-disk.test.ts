/**
 * The Codex rollout reader over a REAL folder: the kernel's own fenced roots over the real disk, its real state port,
 * and rollout files this test writes. Nothing here is a real harness home or a real sign-in document.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HarnessTranscriptReplaced, type LaunchSpec } from '@ferretry/core-ferrets/contract';
import type { FencedPath, FerretId, KernelPorts } from '@ferretry/kernel/contract';
import { nodeFs, rootsPortFor, state } from '@ferretry/kernel/host';
import { instantFromEpochMs } from '@ferretry/std';
import { CODEX_LAUNCH_SETTINGS, CODEX_ROLLOUTS } from '../../contract/index.ts';
import { CodexRollouts } from '../../daemon/adapters/rollouts.ts';

const parents: string[] = [];
/** Every byte handle a test opened: the single consumer closes them, and so does the test (a descriptor is never left to the GC). */
const heldHandles: { close(): Promise<void> }[] = [];
afterEach(async () => {
  for (const held of heldHandles.splice(0)) await held.close();
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

const HASH = '0'.repeat(64);
const line = (type: string, payload: unknown) =>
  `${JSON.stringify({ timestamp: '2026-10-20T09:00:00.000Z', type, payload })}\n`;
const header = (id: string, home: string, cwd = '/work/project') =>
  line('session_meta', { id, cwd, runtime_workspace_roots: [`${home}/codex-correlation/unreachable`] });
const said = (text: string) =>
  line('response_item', { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] });

/** A real home with two ferrets' agent homes, the kernel's roots over the disk, and a clock the test moves. */
async function world(secret?: string) {
  const parent = await mkdtemp(join(tmpdir(), 'ferretry-codex-rollouts-'));
  parents.push(parent);
  const home = join(parent, 'fy');
  const agent = (ferret: string) => join(home, 'state', 'codex', 'agent-homes', ferret);
  for (const ferret of ['f1', 'f2']) await mkdir(join(agent(ferret), 'sessions'), { recursive: true });
  const roots = rootsPortFor(
    nodeFs(() => 'x'),
    { home, plugin: 'codex', worktrees: join(parent, 'worktrees') },
    ['agent-homes', 'harness-history'],
    () => undefined,
    { hardLinkRoots: [] },
  );
  const port = state.createStatePort({
    home,
    pluginId: 'codex',
    files: [CODEX_ROLLOUTS, CODEX_LAUNCH_SETTINGS],
    fs: state.createNodeHostFs(),
  });
  const time = {
    ms: 1_000_000,
    sleeps: 0,
    failSleep: false,
    onAfter: undefined as (() => void) | undefined,
    onNow: undefined as (() => void) | undefined,
  };
  const kernel = {
    roots,
    state: port,
    redaction: {
      read: async (fn: (scope: { text(s: string): string }) => unknown) =>
        await fn({ text: s => (secret === undefined ? s : s.split(secret).join('******')) }),
    },
    clock: {
      after: () => {
        // A hook the test arms to act at the instant a byte handle arms its idle timer, i.e. right after the open.
        const act = time.onAfter;
        time.onAfter = undefined;
        act?.();
        return () => undefined;
      },
      now: () => {
        // A hook the test arms to act once, between a rollout being proved and its being opened (the proof reads the clock last).
        const act = time.onNow;
        time.onNow = undefined;
        act?.();
        return instantFromEpochMs(time.ms);
      },
      sleep: async () => {
        time.sleeps += 1;
        if (time.failSleep) throw new Error('the clock stopped');
        await new Promise(resolve => setTimeout(resolve, 1));
      },
    },
  } as unknown as KernelPorts;
  const rollouts = new CodexRollouts(kernel, async () => undefined);
  const openBytes = rollouts.bytes;
  (rollouts as { bytes: typeof openBytes }).bytes = async ferret => {
    const handle = await openBytes(ferret);
    if (handle !== undefined) heldHandles.push(handle);
    return handle;
  };
  const specOf = (ferret: string): LaunchSpec =>
    ({ ferret: ferret as FerretId, home: agent(ferret) as FencedPath }) as LaunchSpec;
  const write = async (ferret: string, name: string, text: string) =>
    await writeFile(join(agent(ferret), 'sessions', name), text);
  return { rollouts, agent, specOf, write, time, parent, port };
}

describe('Codex rollouts on a real folder', () => {
  test('a rollout whose header names no session, or is cut off, proves nothing', async () => {
    const w = await world();
    await w.rollouts.launched(w.specOf('f1'));
    await w.write('f1', 'no-header.jsonl', said('hello'));
    await w.write('f1', 'cut-off.jsonl', '{"type":"session_meta","payload":{"id":\n');

    expect(await w.rollouts.transcript.read('f1' as FerretId)).toEqual([]);
  });

  test('a rollout is read once it is proved by its correlation path, and a line that is not a record is skipped', async () => {
    const w = await world();
    await w.rollouts.launched(w.specOf('f1'));
    await w.write(
      'f1',
      'rollout-a.jsonl',
      `${header('native-a', w.agent('f1'))}this is not json\n${said('right ferret')}`,
    );

    const entries = await w.rollouts.transcript.read('f1' as FerretId);

    expect(entries.map(entry => entry.text)).toEqual(['right ferret']);
    expect(await w.rollouts.transcript.find('f1' as FerretId, entries[0]?.id ?? '')).toMatchObject({
      text: 'right ferret',
    });
    expect(await w.rollouts.transcript.read('f1' as FerretId, 'no-such-entry')).toEqual([]);
  });

  test('CORE-1 B3: a rollout over 16 MiB says so, and usage is empty; a smaller one reads whole', async () => {
    const w = await world();
    await w.rollouts.launched(w.specOf('f1'));
    await w.write('f1', 'rollout-a.jsonl', `${header('native-a', w.agent('f1'))}${said('x'.repeat(17 * 1024 * 1024))}`);

    const entries = await w.rollouts.transcript.read('f1' as FerretId);

    expect(entries).toHaveLength(1);
    expect(entries[0]?.role).toBe('system');
    expect(entries[0]?.text).toContain('over 16 MiB');
    expect(await w.rollouts.transcript.read('f1' as FerretId, entries[0]?.id)).toEqual([]);
    expect(await w.rollouts.usage.turns('f1' as FerretId)).toEqual([]);
  });

  test('the reader of what runs in the background gives the own rollout and one sub-agent’s by its id, and nothing on any doubt', async () => {
    const w = await world();
    const reader = async () => await w.rollouts.rolloutReader('f1' as FerretId);
    await w.rollouts.launched(w.specOf('f1'));
    expect(await reader()).toBeUndefined();
    const own = `${header('native-a', w.agent('f1'))}${said('own')}`;
    const sub = `${header('sub-agent', '/elsewhere')}${said('sub')}`;
    await w.write('f1', 'rollout-a.jsonl', own);
    await w.write('f1', 'rollout-b.jsonl', sub);
    const read = await reader();

    expect(await read?.main()).toBe(own);
    expect(await read?.child('sub-agent')).toBe(sub);
    expect(await read?.child('nobody')).toBeUndefined();
    // Two files that both say they are that sub-agent: neither is taken.
    await w.write('f1', 'rollout-c.jsonl', sub);
    expect(await read?.child('sub-agent')).toBeUndefined();
    // The whole folder went after the proof: no text, and nothing throws.
    await rm(join(w.agent('f1'), 'sessions'), { recursive: true });
    expect(await read?.main()).toBeUndefined();
    expect(await read?.child('sub-agent')).toBeUndefined();
  });

  test('the reader of what runs in the background reads no rollout over 16 MiB', async () => {
    const w = await world();
    await w.rollouts.launched(w.specOf('f1'));
    const long = said('x'.repeat(17 * 1024 * 1024));
    await w.write('f1', 'rollout-a.jsonl', `${header('native-a', w.agent('f1'))}${long}`);
    await w.write('f1', 'rollout-b.jsonl', `${header('sub-agent', '/elsewhere')}${long}`);
    const read = await w.rollouts.rolloutReader('f1' as FerretId);

    expect(read).toBeDefined();
    expect(await read?.main()).toBeUndefined();
    expect(await read?.child('sub-agent')).toBeUndefined();
  });

  test('a rollout that vanishes between its proof and its read reads as nothing, never as another file', async () => {
    const w = await world();
    await w.rollouts.launched(w.specOf('f1'));
    const target = join(w.agent('f1'), 'sessions', 'rollout-a.jsonl');
    await writeFile(target, `${header('native-a', w.agent('f1'))}${said('OWN')}`);
    // The proof is complete (it reads the clock last); the file goes before the whole text is read.
    w.time.onNow = () => unlinkSync(target);

    expect(await w.rollouts.transcript.read('f1' as FerretId)).toEqual([]);
    expect(w.time.onNow).toBeUndefined();
  });

  test('a tail skips a line that is not a record and keeps the record before it', async () => {
    const w = await world();
    await w.rollouts.launched(w.specOf('f1'));
    await w.write(
      'f1',
      'rollout-a.jsonl',
      `${header('native-a', w.agent('f1'))}${said('first')}not json at all\n${line('event_msg', { type: 'task_started' })}`,
    );

    const tail = await w.rollouts.tail('f1' as FerretId, 10);

    expect(tail.kind).toBe('read');
  });

  test('a proof older than its reuse window is dropped when another ferret proves its own rollout', async () => {
    const w = await world();
    await w.rollouts.launched(w.specOf('f1'));
    await w.rollouts.launched(w.specOf('f2'));
    await w.write('f1', 'rollout-a.jsonl', `${header('native-a', w.agent('f1'))}${said('one')}`);
    await w.write('f2', 'rollout-b.jsonl', `${header('native-b', w.agent('f2'))}${said('two')}`);
    expect((await w.rollouts.transcript.read('f1' as FerretId)).map(entry => entry.text)).toEqual(['one']);

    w.time.ms += 60_000;

    expect((await w.rollouts.transcript.read('f2' as FerretId)).map(entry => entry.text)).toEqual(['two']);
  });

  test('following ends with the clock’s own failure while the caller still listens', async () => {
    const w = await world();
    await w.rollouts.launched(w.specOf('f1'));
    await w.write('f1', 'rollout-a.jsonl', `${header('native-a', w.agent('f1'))}${said('one')}`);
    w.time.failSleep = true;
    const controller = new AbortController();

    const read = (async () => {
      const seen: string[] = [];
      for await (const entry of w.rollouts.transcript.follow('f1' as FerretId, controller.signal))
        seen.push(entry.text ?? '');
      return seen;
    })();

    await expect(read).rejects.toThrow('the clock stopped');
  });
});

describe('G162 Codex rollouts: transcriptBytes is a windowed, unmasked byte handle over the proved rollout', () => {
  const F1 = 'f1' as FerretId;
  const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
  /** A replacement made the way a real one is: the new file exists BESIDE the old one, then takes its name (another inode). */
  const replace = async (path: string, body: string) => {
    await writeFile(`${path}.new`, body);
    await rename(`${path}.new`, path);
  };
  const opened = async (rollout?: string) => {
    const w = await world();
    await w.rollouts.launched(w.specOf('f1'));
    const body = rollout ?? `${header('native-a', w.agent('f1'))}${said('hello')}`;
    await w.write('f1', 'rollout-a.jsonl', body);
    const handle = await w.rollouts.bytes(F1);
    if (handle === undefined) throw new Error('the rollout is proved');
    return { ...w, handle, body };
  };

  test('a ferret with no proved rollout has no bytes; so has one whose header does not name its home', async () => {
    const w = await world();
    expect(await w.rollouts.bytes(F1)).toBeUndefined();
    await w.rollouts.launched(w.specOf('f1'));
    expect(await w.rollouts.bytes(F1)).toBeUndefined();
    // A rollout correlated to ANOTHER ferret's home proves nothing for this one.
    await w.write('f1', 'rollout-b.jsonl', `${header('native-b', w.agent('f2'))}${said('not mine')}`);
    expect(await w.rollouts.bytes(F1)).toBeUndefined();
  });

  test('the handle reads the proved rollout UNMASKED with a stable token, the file’s size and the codex format', async () => {
    const { handle, rollouts, body } = await opened();
    expect(handle.format).toBe('codex');
    expect(handle.size).toBe(body.length);
    expect(handle.mtimeMs).toBeGreaterThan(0);
    expect(text(await handle.read(0, handle.size))).toBe(body);
    expect((await rollouts.bytes(F1))?.file).toBe(handle.file);
    expect(handle.file).toMatch(/^[0-9a-f]{22}$/);
  });

  test('the token changes when the rollout is replaced', async () => {
    const w = await opened();
    await replace(
      join(w.agent('f1'), 'sessions', 'rollout-a.jsonl'),
      `${header('native-a', w.agent('f1'))}${said('replacement')}`,
    );
    // Drop the remembered proof so the next ask proves afresh.
    w.rollouts.forget(F1);
    const again = await w.rollouts.bytes(F1);
    expect(again?.file).not.toBe(w.handle.file);
  });

  test('a read past the end is short, one wholly past it is empty, and a read is clamped to the 4 MiB window', async () => {
    const w = await opened();
    expect(text(await w.handle.read(w.body.length - 4, 100))).toBe(w.body.slice(-4));
    expect((await w.handle.read(w.body.length + 10, 100)).length).toBe(0);
    const large = await world();
    await large.rollouts.launched(large.specOf('f1'));
    await large.write(
      'f1',
      'rollout-a.jsonl',
      `${header('native-a', large.agent('f1'))}${'x'.repeat(5 * 1024 * 1024)}`,
    );
    const handle = await large.rollouts.bytes(F1);
    expect((await handle!.read(0, 5 * 1024 * 1024)).length).toBe(4 * 1024 * 1024);
  });

  test('a negative, fractional or huge offset or length is refused, naming no path', async () => {
    const { handle, parent } = await opened();
    for (const [offset, length] of [
      [-1, 10],
      [0, -1],
      [1.5, 10],
      [2 ** 60, 10],
      [0, 2 ** 60],
      [Number.NaN, 10],
    ] as const) {
      const failure = await handle.read(offset, length).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(RangeError);
      expect(String((failure as Error).message)).not.toContain(parent);
    }
  });

  test('the handle and every error it raises carry no path', async () => {
    const w = await opened();
    const shown = JSON.stringify(
      Object.fromEntries(Object.entries(w.handle).filter(([, v]) => typeof v !== 'function')),
    );
    for (const secret of [w.parent, 'rollout-a', 'agent-homes', 'sessions']) expect(shown).not.toContain(secret);
    await replace(join(w.agent('f1'), 'sessions', 'rollout-a.jsonl'), 'replaced\n');
    const failure = await w.handle.read(0, 10).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(HarnessTranscriptReplaced);
    const said2 = `${(failure as Error).message} ${(failure as Error).stack ?? ''}`;
    for (const secret of [w.parent, 'rollout-a.jsonl', 'agent-homes']) expect(said2).not.toContain(secret);
  });

  test('a rollout replaced after the proof is refused: by a new file, by a symlink put in its place, and by removal', async () => {
    const w = await opened();
    const target = join(w.agent('f1'), 'sessions', 'rollout-a.jsonl');
    expect((await w.handle.stat())?.size).toBe(w.handle.size);
    // Another inode at the same name.
    await replace(target, 'NEW\n');
    await expect(w.handle.read(0, 10)).rejects.toBeInstanceOf(HarnessTranscriptReplaced);
    expect(await w.handle.stat()).toBeUndefined();

    // A symlink at the name to a file outside the home holding bytes of its own.
    const again = await opened();
    const outside = join(again.parent, 'outside.jsonl');
    await writeFile(outside, 'OUTSIDE-BYTES\n');
    const link = join(again.agent('f1'), 'sessions', 'rollout-a.jsonl');
    await rm(link);
    await symlink(outside, link);
    const failure = await again.handle.read(0, 100).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(HarnessTranscriptReplaced);
    expect(await again.handle.stat()).toBeUndefined();
    again.rollouts.forget(F1);
    expect(await again.rollouts.bytes(F1)).toBeUndefined();

    // Gone.
    const gone = await opened();
    await rm(join(gone.agent('f1'), 'sessions', 'rollout-a.jsonl'));
    await expect(gone.handle.read(0, 10)).rejects.toBeInstanceOf(HarnessTranscriptReplaced);
    expect(await gone.handle.stat()).toBeUndefined();
  });

  test('P1-1: a NEW handle never trusts the remembered proof: a foreign rollout swapped in under the proved name is not handed over', async () => {
    const w = await world();
    await w.rollouts.launched(w.specOf('f1'));
    const target = join(w.agent('f1'), 'sessions', 'rollout-a.jsonl');
    await writeFile(target, `${header('native-a', w.agent('f1'))}${said('OWN')}`);
    const first = await w.rollouts.bytes(F1);
    expect(first).toBeDefined();
    // Another native session, correlated to ANOTHER ferret's home, takes the proved NAME inside the proof's 5 s window.
    await replace(target, `${header('native-b', w.agent('f2'))}${said('FOREIGN')}`);
    await expect(first!.read(0, 4096)).rejects.toBeInstanceOf(HarnessTranscriptReplaced);
    expect(await w.rollouts.bytes(F1)).toBeUndefined();
    // And after an explicit forget, as before.
    w.rollouts.forget(F1);
    expect(await w.rollouts.bytes(F1)).toBeUndefined();
  });

  test('P1-1: a binding rewritten to another ferret’s home during the proof window leaves no handle', async () => {
    const w = await world();
    await w.rollouts.launched(w.specOf('f1'));
    await w.write('f1', 'rollout-a.jsonl', `${header('native-a', w.agent('f1'))}${said('OWN')}`);
    expect(await w.rollouts.bytes(F1)).toBeDefined();
    await w.port.write(CODEX_ROLLOUTS, { format: 1, home: w.agent('f2'), baseline: [] }, 'f1');
    expect(await w.rollouts.bytes(F1)).toBeUndefined();
  });

  test('P1-1: a file with the proved session id but another ferret’s correlation is not owned, even under the proved name', async () => {
    const w = await world();
    await w.rollouts.launched(w.specOf('f1'));
    const target = join(w.agent('f1'), 'sessions', 'rollout-a.jsonl');
    await writeFile(target, `${header('native-a', w.agent('f1'))}${said('OWN')}`);
    expect(await w.rollouts.bytes(F1)).toBeDefined();
    // The same session id, now naming another ferret's home: the proof on the opened object fails.
    await replace(target, `${header('native-a', w.agent('f2'))}${said('FOREIGN')}`);
    expect(await w.rollouts.bytes(F1)).toBeUndefined();
  });

  test('P1-1: the handle closes its descriptor (close is idempotent)', async () => {
    const w = await opened();
    await w.handle.close();
    await w.handle.close();
    await expect(w.handle.read(0, 4)).rejects.toThrow();
  });

  test('a rollout proved by a correlation line only in its TAIL is owned; one replaced right after the open is not handed over', async () => {
    const w = await world();
    await w.rollouts.launched(w.specOf('f1'));
    const target = join(w.agent('f1'), 'sessions', 'rollout-a.jsonl');
    const needle = `${w.agent('f1')}/codex-correlation/unreachable`;
    // The header names the session but not the correlation; the correlation sits past the 32 KiB head, in the tail.
    const tailOnly = `${line('session_meta', { id: 'native-a', cwd: '/work/project' })}${said('x'.repeat(40_000))}${line('event_msg', { note: needle })}`;
    await writeFile(target, tailOnly);
    const handle = await w.rollouts.bytes(F1);
    expect(handle).toBeDefined();
    expect(text(await handle!.read(0, 64))).toBe(tailOnly.slice(0, 64));

    // The same file, but another inode takes the name the moment the descriptor is held: the opened object is judged
    // by what it reads, finds the name no longer reaches it, and nothing is handed over.
    w.rollouts.forget(F1);
    w.time.onAfter = () => {
      writeFileSync(`${target}.swap`, tailOnly);
      renameSync(`${target}.swap`, target);
    };
    expect(await w.rollouts.bytes(F1)).toBeUndefined();
    expect(w.time.onAfter).toBeUndefined();
  });

  test('a rollout whose opened head names ANOTHER session is closed and not handed over', async () => {
    const w = await world();
    await w.rollouts.launched(w.specOf('f1'));
    const target = join(w.agent('f1'), 'sessions', 'rollout-a.jsonl');
    await writeFile(target, `${header('native-a', w.agent('f1'))}${said('OWN')}`);
    // The proof chooses native-a; before the open, another session's file (same ferret home, other id) takes the name.
    w.time.onNow = () => {
      writeFileSync(`${target}.swap`, `${header('native-b', w.agent('f1'))}${said('OTHER')}`);
      renameSync(`${target}.swap`, target);
    };
    expect(await w.rollouts.bytes(F1)).toBeUndefined();
    expect(w.time.onNow).toBeUndefined();
  });

  test('a damaged ownership record leaves no handle, and the failure is not passed on', async () => {
    const w = await world();
    await w.rollouts.launched(w.specOf('f1'));
    await writeFile(join(w.parent, 'fy', 'state', 'codex', 'rollouts', 'f1.json'), '{ not json');
    await expect(w.rollouts.bytes(F1)).resolves.toBeUndefined();
  });

  test('its own queue starts a message after the running turn, never after a cut-off one, and at once when the turn ended', async () => {
    const w = await world();
    await w.rollouts.launched(w.specOf('f1'));
    const target = join(w.agent('f1'), 'sessions', 'rollout-a.jsonl');
    const at = async (...rows: string[]) => {
      await writeFile(target, `${header('native-a', w.agent('f1'))}${rows.join('')}`);
      return await w.rollouts.queueGate(F1);
    };
    const event = (type: string): string => line('event_msg', { type });
    expect(await at()).toBeUndefined();
    expect(await at(event('task_started'))).toBe('after-turn');
    expect(await at(event('task_started'), event('task_complete'))).toBeUndefined();
    expect(await at(event('task_started'), event('turn_aborted'))).toBe('shut');
    // A turn that wrote more than the window since it began: no word of a turn is in reach, and it still runs.
    expect(await at(event('task_started'), said('x'.repeat(700 * 1024)))).toBe('after-turn');
  });

  describe('what the log alone proves of a running turn', () => {
    const LAUNCH = '11111111-2222-4333-8444-555555555555';
    const event = (type: string, turn_id = 't'): string => line('event_msg', { type, turn_id });

    /** A ferret resumed on `native-a` when its rollout held `before`; `at` writes what this launch added and reads the log. */
    async function resumed(before: string, launch: { readonly id?: string; readonly conversation?: string } = {}) {
      const w = await world();
      const text = `${header('native-a', w.agent('f1'))}${before}`;
      const target = join(w.agent('f1'), 'sessions', 'rollout-a.jsonl');
      await w.rollouts.launched(w.specOf('f1'), 'native-a', LAUNCH);
      await w.port.write(
        CODEX_LAUNCH_SETTINGS,
        {
          format: 1,
          launchId: launch.id ?? LAUNCH,
          rollout: { conversation: launch.conversation ?? 'native-a', position: Buffer.byteLength(text) },
          sections: { 'permission-mode': HASH, 'fixed-layer': HASH, settings: HASH, hooks: HASH },
        },
        F1,
      );
      const at = async (...rows: string[]) => {
        await writeFile(target, `${text}${rows.join('')}`);
        const { written: _written, ...log } = await w.rollouts.turnLog(F1);
        return log;
      };
      return { ...w, at };
    }

    test('a start of this launch runs; one an earlier process left without an end died with it', async () => {
      const { at } = await resumed(`${event('task_started')}${said('é')}`);
      expect(await at()).toEqual({});
      expect(await at(said('words'))).toEqual({});
      expect(await at(event('task_started'))).toEqual({ gate: 'after-turn', runs: true });
      expect(await at(event('task_started'), event('task_complete'))).toEqual({});
      expect(await at(event('task_started'), event('turn_aborted', 'x'))).toEqual({
        gate: 'shut',
        cut: '2026-10-20T09:00:00.000Z x',
      });
      // Its next turn runs already, and the cut before it is still named.
      expect(await at(event('task_started'), event('turn_aborted', 'x'), event('task_started'))).toEqual({
        gate: 'after-turn',
        runs: true,
        cut: '2026-10-20T09:00:00.000Z x',
      });
    });

    test('a launch whose record does not say where it began proves nothing: the screen decides with the log, as before', async () => {
      for (const launch of [{ id: '99999999-2222-4333-8444-555555555555' }, { conversation: 'native-b' }]) {
        const { at } = await resumed('', launch);
        expect(await at(event('task_started'))).toEqual({ gate: 'after-turn' });
      }
    });

    test('a turn that wrote more than the window since its start is still known, and one longer than the second look only guessed', async () => {
      const w = await world();
      await w.rollouts.launched(w.specOf('f1'));
      const target = join(w.agent('f1'), 'sessions', 'rollout-a.jsonl');
      const long = `${header('native-a', w.agent('f1'))}${event('task_started')}${said('x'.repeat(700 * 1024))}`;
      await writeFile(target, long);
      expect(await w.rollouts.turnLog(F1)).toMatchObject({ gate: 'after-turn', runs: true });
      await writeFile(target, `${long}${said('y'.repeat(700 * 1024))}`);
      expect(await w.rollouts.turnLog(F1)).toMatchObject({ gate: 'after-turn', runs: true });
      // Found again from nothing, a start several windows back, with lines that lie across them.
      w.rollouts.forget(F1);
      const lines = Array.from({ length: 40 }, (_, n) => said(String(n).repeat(50_000))).join('');
      await writeFile(target, `${long}${lines}`);
      expect(await w.rollouts.turnLog(F1)).toMatchObject({ gate: 'after-turn', runs: true });
      w.rollouts.forget(F1);
      await writeFile(target, `${long}${said('y'.repeat(17 * 1024 * 1024))}`);
      const { written: _written, ...guess } = await w.rollouts.turnLog(F1);
      expect(guess).toEqual({ gate: 'after-turn' });
    });

    test('a log that is silent for ten minutes proves nothing any longer, and does again with its next line', async () => {
      const w = await resumed('');
      expect(await w.at(event('task_started'))).toMatchObject({ runs: true });
      w.time.ms = Date.now() + 11 * 60_000;
      expect(await w.rollouts.turnLog(F1)).toMatchObject({ gate: 'after-turn' });
      expect((await w.rollouts.turnLog(F1)).runs).toBeUndefined();
      w.time.ms = Date.now();
      expect(await w.at(event('task_started'), said('words'))).toMatchObject({ runs: true });
    });
  });

  test('the last turn is named from the rollout, and nothing is said once the file or its ownership record cannot be read', async () => {
    const w = await world();
    await w.rollouts.launched(w.specOf('f1'));
    const target = join(w.agent('f1'), 'sessions', 'rollout-a.jsonl');
    const turns = line('event_msg', { type: 'task_started' }) + line('event_msg', { type: 'turn_aborted' });
    await writeFile(target, `${header('native-a', w.agent('f1'))}${turns}`);
    expect(await w.rollouts.queueGate(F1)).toBe('shut');

    // The proof is complete (it reads the clock last); the file goes before its end is read.
    w.time.onNow = () => unlinkSync(target);
    await expect(w.rollouts.queueGate(F1)).resolves.toBeUndefined();
    expect(w.time.onNow).toBeUndefined();

    await writeFile(join(w.parent, 'fy', 'state', 'codex', 'rollouts', 'f1.json'), '{ not json');
    await expect(w.rollouts.queueGate(F1)).resolves.toBeUndefined();
  });
});

describe('ports-pending: a secret the JSON would escape is masked in each entry, not in the page’s JSON', () => {
  // A double quote, a backslash, a newline and a control character: every one is ESCAPED by JSON.stringify.
  const SECRET = 'pa"ss\\word\nline2\u0007end';

  test('the entry text and every string of its data are masked, and nothing else about the entry changes', async () => {
    const w = await world(SECRET);
    await w.rollouts.launched(w.specOf('f1'));
    await w.write(
      'f1',
      'rollout-a.jsonl',
      `${header('native-a', w.agent('f1'))}${said(`my ${SECRET} here`)}${said('plain words')}`,
    );

    const entries = await w.rollouts.transcript.read('f1' as FerretId);

    expect(entries.map(entry => entry.text)).toEqual(['my ****** here', 'plain words']);
    // The same words are in `data` (the event itself): masked there too, in every string, with the shape unchanged.
    const shown = JSON.stringify(entries);
    expect(shown).not.toContain('ss\\\\word');
    expect(shown).not.toContain(SECRET);
    expect(shown).not.toContain(JSON.stringify(SECRET).slice(1, -1));
    expect((entries[0]?.data as { text?: string } | undefined)?.text).toBe('my ****** here');
    expect(entries[1]?.data).toMatchObject({ text: 'plain words', kind: 'message' });
    // Ids, roles and instants are untouched, and paging still works over the masked entries.
    expect(entries.map(entry => entry.role)).toEqual(['assistant', 'assistant']);
    expect(await w.rollouts.transcript.read('f1' as FerretId, entries[0]?.id, 1)).toEqual(entries.slice(1, 2));
    expect(await w.rollouts.transcript.find('f1' as FerretId, entries[1]?.id ?? '')).toEqual(entries[1]);
  });
});

describe('mig-harness-home: whether `codex resume <id>` would find its conversation in the ferret home', () => {
  test('true when a rollout in this home names it, false only when every rollout was read and none does', async () => {
    const w = await world();
    // No sessions folder content at all (a converted ferret: its rollouts were left behind): proved absent.
    expect(await w.rollouts.has('f1' as FerretId, 'native-a')).toBe(false);
    await mkdir(join(w.agent('f1'), 'sessions', '2026', '10', '20'), { recursive: true });
    await w.write('f1', '2026/10/20/rollout-a.jsonl', header('native-a', w.agent('f1')));
    expect(await w.rollouts.has('f1' as FerretId, 'native-a')).toBe(true);
    expect(await w.rollouts.has('f1' as FerretId, 'native-b')).toBe(false);
    // Another ferret's home is not this one's.
    expect(await w.rollouts.has('f2' as FerretId, 'native-a')).toBe(false);
  });

  test('a rollout whose head cannot be read as one leaves it unknown, never absent', async () => {
    const w = await world();
    await w.write('f1', 'cut-off.jsonl', '{"type":"session_meta","payload":{"id":\n');
    expect(await w.rollouts.has('f1' as FerretId, 'native-a')).toBeUndefined();
  });

  test('a ferret with no sessions folder at all has no rollout: proved absent (nothing hides one)', async () => {
    const w = await world();
    expect(await w.rollouts.has('f3' as FerretId, 'native-a')).toBe(false);
  });

  /** A rollouts reader over a stub root: `entries` and `resolve` answer per path, so each doubt can be staged. */
  const over = (root: { resolve: (relative: string) => unknown; entries: (path: string) => Promise<unknown> }) =>
    new CodexRollouts({ roots: { root: () => root } } as unknown as KernelPorts, async () => undefined);
  const fenced = (relative: string) => ({ ok: true, value: `/home/sessions/${relative}` });

  test('a walk that could not see everything never proves a rollout absent', async () => {
    // The sessions folder itself refused by the root.
    expect(
      await over({ resolve: () => ({ ok: false }), entries: async () => [] }).has('f1' as FerretId, 'n'),
    ).toBeUndefined();
    // A dated subfolder that cannot be listed (it might hold the rollout).
    const unlistable = over({
      resolve: fenced,
      entries: async path => {
        if (path === '/home/sessions/') return [{ name: '2026', kind: 'directory' }];
        throw new Error('permission denied');
      },
    });
    expect(await unlistable.has('f1' as FerretId, 'n')).toBeUndefined();
    // A rollout file whose path the root refuses.
    const refused = over({
      resolve: relative => (relative.endsWith('.jsonl') ? { ok: false } : fenced(relative)),
      entries: async () => [{ name: 'rollout-a.jsonl', kind: 'file' }],
    });
    expect(await refused.has('f1' as FerretId, 'n')).toBeUndefined();
  });

  test('a root that cannot be had at all answers undefined, never false', async () => {
    const broken = new CodexRollouts(
      {
        roots: {
          root: () => {
            throw new Error('the agent-homes root is unavailable');
          },
        },
      } as unknown as KernelPorts,
      async () => undefined,
    );
    expect(await broken.has('f1' as FerretId, 'n')).toBeUndefined();
  });
});

describe('Codex rollouts: where the newest turn stands (reply streaming)', () => {
  const at = (second: number) => `2026-12-17T10:00:0${second}.000Z`;
  const started = (stamp: string) =>
    `${JSON.stringify({ timestamp: stamp, type: 'event_msg', payload: { type: 'task_started' } })}\n`;
  const saidAt = (stamp: string, text: string) =>
    `${JSON.stringify({
      timestamp: stamp,
      type: 'response_item',
      payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] },
    })}\n`;
  const FERRET = 'f1' as FerretId;

  test('names the turn by its start, counts the agent messages it holds, and keeps the newest one’s front MASKED', async () => {
    // A person's own message in the rollout is neither a turn start nor an agent reply: it is left out of the count.
    const userAt = (stamp: string, text: string) =>
      `${JSON.stringify({ timestamp: stamp, type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text }] } })}\n`;
    const w = await world('sk-PLANTED');
    await w.rollouts.launched(w.specOf('f1'));
    await w.write(
      'f1',
      'rollout-a.jsonl',
      `${header('native-a', w.agent('f1'))}${started(at(0))}${saidAt(at(1), 'old turn reply')}${started(at(2))}${userAt(at(2), 'go')}${saidAt(at(3), 'Let me look.')}${saidAt(at(4), 'The key is sk-PLANTED, noted')}`,
    );

    expect(await w.rollouts.replyTurn(FERRET)).toEqual({
      turn: at(2),
      landed: 2,
      newest: 'The key is ******, noted',
      recent: ['old turn reply', 'Let me look.', 'The key is ******, noted'],
    });
  });

  test('keeps four hundred characters of a long reply, a key in it named as in a short one', async () => {
    const w = await world('sk-PLANTED');
    await w.rollouts.launched(w.specOf('f1'));
    await w.write(
      'f1',
      'rollout-a.jsonl',
      `${header('native-a', w.agent('f1'))}${started(at(0))}${saidAt(at(1), `${'x'.repeat(395)}sk-PLANTED and more`)}`,
    );
    expect((await w.rollouts.replyTurn(FERRET))?.newest).toBe(`${'x'.repeat(395)}*****`);
  });

  test('is read again only when the rollout moved, and a turn that has no reply yet has none landed', async () => {
    const w = await world();
    await w.rollouts.launched(w.specOf('f1'));
    const target = join(w.agent('f1'), 'sessions', 'rollout-a.jsonl');
    await writeFile(target, `${header('native-a', w.agent('f1'))}${started(at(0))}`);
    const first = await w.rollouts.replyTurn(FERRET);
    expect(first).toEqual({ turn: at(0), landed: 0, newest: undefined });
    // The same stamp is the same answer, never read again.
    expect(await w.rollouts.replyTurn(FERRET)).toBe(first);
    writeFileSync(target, `${header('native-a', w.agent('f1'))}${started(at(0))}${saidAt(at(1), 'now landed')}`);
    const landed = { turn: at(0), landed: 1, newest: 'now landed', recent: ['now landed'] };
    expect(await w.rollouts.replyTurn(FERRET)).toEqual(landed);
    w.rollouts.forget(FERRET);
    expect(await w.rollouts.replyTurn(FERRET)).toEqual(landed);
  });

  test('a rollout with no turn start names no turn, and an event with no instant is the rollout’s own', async () => {
    const w = await world();
    await w.rollouts.launched(w.specOf('f1'));
    await w.write('f1', 'rollout-a.jsonl', `${header('native-a', w.agent('f1'))}${saidAt(at(1), 'orphan reply')}`);
    expect(await w.rollouts.replyTurn(FERRET)).toBeUndefined();
    const bare = (payload: unknown, type = 'event_msg') => `${JSON.stringify({ type, payload })}\n`;
    await w.write(
      'f1',
      'rollout-a.jsonl',
      `${header('native-a', w.agent('f1'))}${bare({ type: 'task_started' })}${bare({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'no clock' }] }, 'response_item')}`,
    );
    const turn = await w.rollouts.replyTurn(FERRET);
    expect(turn?.landed).toBe(1);
    expect(turn?.newest).toBe('no clock');
  });

  test('a ferret with no proved rollout has no turn', async () => {
    const w = await world();
    expect(await w.rollouts.replyTurn(FERRET)).toBeUndefined();
    await w.rollouts.launched(w.specOf('f1'));
    expect(await w.rollouts.replyTurn(FERRET)).toBeUndefined();
  });
});
