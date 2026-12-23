/**
 * `kill -9` at every disk step of a save of the private-file ledger, then a start. Three promises: the start always
 * answers (a cut-off save never closes a machine), it never forgets a private file the marker or the ledger had, and what
 * it cannot know it says in the log.
 */
import { afterEach, expect, test } from 'bun:test';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeFs } from '../../../host/adapters/node-fs.ts';
import { departedStore } from '../../../host/fence-departed.ts';
import { identityKey, type IndexedPlace } from '../../../host/fence-index.ts';

const CHILD = join(import.meta.dir, 'fixtures/departed-crash-child.ts');
const declarations = ['state/holder/*'];
const NEVER = 1_000_000;
const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

const disk = nodeFs(() => crypto.randomUUID());
async function rowOf(path: string): Promise<IndexedPlace> {
  const id = await disk.identity(path);
  if (id === undefined) throw new Error('missing fixture');
  return { ...id, key: identityKey(id), path };
}
/** A home with `old` already in the ledger (unless `fresh`), and two new private files no look has seen. */
async function world(fresh: boolean) {
  const home = await mkdtemp(join(tmpdir(), 'departed-crash-'));
  homes.push(home);
  const at = (name: string): string => join(home, 'state/holder', name);
  await mkdir(join(home, 'state/holder'), { recursive: true, mode: 0o700 });
  for (const name of ['old', 'moved', 'kept']) await writeFile(at(name), `FAKE-${name}`, { mode: 0o600 });
  if (!fresh) await departedStore(disk, home).hold([await rowOf(at('old'))], declarations);
  return {
    home,
    at,
    marker: join(home, 'state/kernel/fence-departed.dirty'),
    limit: join(home, 'state/kernel/fence-departed.limit.txt'),
  };
}
/** One look in a process of its own, killed before disk step `step`. */
async function look(home: string, step: number, files: readonly string[]) {
  const child = Bun.spawn([process.execPath, CHILD, home, String(step), ...files], { stdout: 'pipe', stderr: 'pipe' });
  const [out, err] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text()]);
  await child.exited;
  const answered = /answered (\d+)/u.exec(out);
  if (answered === null && child.signalCode !== 'SIGKILL') throw new Error(`the look failed by itself: ${err}`);
  return { answered: answered !== null, steps: Number(answered?.[1] ?? 0), told: out.includes('told: ') ? out : '' };
}
/** The start after the crash, by the store itself: what it answers and what it says. */
async function start(home: string, files: readonly string[]) {
  const told: string[] = [];
  const store = departedStore(disk, home, sentence => void told.push(sentence));
  const answer = await store.hold(await Promise.all(files.map(rowOf)), declarations);
  return { departed: answer.departed, told: told.join('\n') };
}

for (const fresh of [true, false])
  test(`a save killed at every step, ${fresh ? 'on a fresh home' : 'with a ledger already there'}: the next start answers and knows the file that moved`, async () => {
    const whole = await world(fresh);
    const names = ['old', 'moved', 'kept'];
    const { steps } = await look(whole.home, NEVER, names.map(whole.at));
    expect(steps).toBeGreaterThan(8);
    let landed = false;
    for (let step = 0; step <= steps; step += 1) {
      const w = await world(fresh);
      const moved = await rowOf(w.at('moved'));
      const crash = await look(w.home, step, names.map(w.at));
      const marked = (await disk.identity(w.marker)) !== undefined;
      await rename(w.at('moved'), join(w.home, 'moved-out'));
      const after = await start(w.home, ['old', 'kept'].map(w.at));
      // Before the marker's own rename nothing was saved AND nothing was answered; from it on, the entry is never lost.
      landed ||= marked;
      expect({ step, known: after.departed.has(moved.key) }).toEqual({ step, known: landed });
      if (crash.answered) expect(landed).toBe(true);
      expect(after.told.includes('none is lost')).toBe(marked);
      expect(await disk.identity(w.marker)).toBeUndefined();
      // Finished once: an ordinary start after it says nothing and still knows.
      const again = await start(w.home, ['old', 'kept'].map(w.at));
      expect(again.told).toBe('');
      expect(again.departed.has(moved.key)).toBe(landed);
    }
    expect(landed).toBe(true);
  }, 120_000);

for (const older of [false, true])
  test(`a recovery killed at every step can be repeated${older ? ', and a marker of an older build says its limit until it is finished' : ' and loses nothing'}`, async () => {
    /** A home whose save was cut off right after its marker, with one file moved out since. */
    const cutOff = async () => {
      const w = await world(false);
      const moved = await rowOf(w.at('moved'));
      if (older) await writeFile(w.marker, '{"format":1}', { mode: 0o600 });
      else {
        for (let step = 0; (await disk.identity(w.marker)) === undefined; step += 1)
          await look(w.home, step, ['old', 'moved', 'kept'].map(w.at));
        await rename(w.at('moved'), join(w.home, 'moved-out'));
      }
      return { ...w, moved, files: (older ? ['old', 'moved', 'kept'] : ['old', 'kept']).map(w.at) };
    };
    const whole = await cutOff();
    const { steps } = await look(whole.home, NEVER, whole.files);
    for (let step = 0; step <= steps; step += 1) {
      const w = await cutOff();
      const crash = await look(w.home, step, w.files);
      const unfinished = (await disk.identity(w.marker)) !== undefined;
      if (older && !unfinished) expect(await disk.readText(w.limit)).toContain('The limit:');
      const after = await start(w.home, w.files);
      expect({ step, known: after.departed.has(w.moved.key) }).toEqual({ step, known: !older });
      const sentence = older ? 'The limit:' : 'none is lost';
      expect(crash.told).toContain(sentence);
      expect(after.told.includes(sentence)).toBe(unfinished);
      // The limit is on disk before the marker that proves it goes, so no lost log line hides it.
      expect(await disk.readText(w.limit).catch(() => '')).toContain(older ? 'The limit:' : '');
      if (!older) expect(await disk.identity(w.limit)).toBeUndefined();
      if (older) expect(after.told).not.toContain('none is lost');
      expect(await disk.identity(w.marker)).toBeUndefined();
    }
  }, 120_000);

test('a damaged marker is not guessed at: every start refuses, and the marker stays as it is', async () => {
  const w = await world(false);
  const row = await rowOf(w.at('moved'));
  const places = [[String(row.device), String(row.inode), '1', 'state/holder/moved']];
  for (const text of [
    JSON.stringify({ unnamed: false, places, checksum: 'FAKE' }),
    '{"unnamed":false,"pla',
    'null',
    '',
    '{"format":1',
  ]) {
    await writeFile(w.marker, text, { mode: 0o600 });
    for (let at = 0; at < 2; at += 1)
      await expect(start(w.home, [w.at('old')])).rejects.toThrow('cannot be read or is damaged');
    expect(await disk.readText(w.marker)).toBe(text);
  }
});
