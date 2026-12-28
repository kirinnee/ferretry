import { afterAll, describe, expect, test } from 'bun:test';
import { mkdtemp, readdir, readFile, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixedClock } from '@ferretry/kernel/testing';
import { UNIT_SAMPLES } from '../../../contract/index.ts';
import { VoiceHost, voiceHostCommand } from '../../../daemon/adapters/voice-host-client.ts';
import { codecOverThread, type OpusThread } from '../../../daemon/lib/stream/opus.ts';
import { processSpawn } from '../../support/daemon/process-spawn.ts';

/**
 * THE PRIORITY OF EACH THREAD OF THE REAL VOICE HOST (Linux: a priority belongs to a thread, read back from `/proc/<pid>/task/*\/stat`,
 * field 19). The host lowers nothing at its start, so its real-time lane (speaking, hearing, voice detection, Opus) runs at the level the host
 * was STARTED with, whatever that is (0 for a person's shell, 10 under a `nice -n 10` or a unit); only the BULK thread (hashes, downloads) lowers
 * itself when the HOST tells it to (`bulk.behind`, sent on Linux alone, before the first request), ten behind that level and at most 19. The old host lowered the whole process to 10 at its start, so every lane,
 * speech included, ran behind the ferrets' work.
 */
const spawns = processSpawn();
afterAll(() => {
  for (const pid of spawns.pids)
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Already gone.
    }
});

/** `{ tid: nice }` of every thread of `pid`. */
async function nices(pid: number): Promise<Map<number, number>> {
  const found = new Map<number, number>();
  for (const tid of await readdir(`/proc/${String(pid)}/task`)) {
    const stat = await readFile(`/proc/${String(pid)}/task/${tid}/stat`, 'utf8').catch(() => '');
    // The name (field 2) may hold spaces and brackets: the fields after the LAST ')' start at field 3, so nice (19) is the 17th of them.
    const nice = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[16]);
    if (Number.isFinite(nice)) found.set(Number(tid), nice);
  }
  return found;
}

describe.skipIf(process.platform !== 'linux')('the priority of each thread of the real voice host', () => {
  test('the real-time lane keeps the host\u2019s own level; the bulk thread lowers itself ten behind it, at most 19, and nothing else moves', async () => {
    const root = await mkdtemp(join(tmpdir(), 'voice-host-priority-'));
    try {
      // A big sparse file to hash: the bulk thread is busy while the levels are read.
      await writeFile(join(root, 'big'), '');
      await truncate(join(root, 'big'), 2 * 1024 * 1024 * 1024);
      const host = new VoiceHost({ spawn: spawns, clock: fixedClock(), command: voiceHostCommand() });
      // The sound codec runs on a thread of its own (a stand-in for the speech, hearing and detection threads of the same lane).
      const codec = codecOverThread(() => host.channel('opus', 'sound codec') as unknown as OpusThread, 'clean');
      await codec.encode(new Int16Array(UNIT_SAMPLES));
      const pid = spawns.pids.at(-1) as number;
      const before = await nices(pid);
      // Out of memory, the computer ends speech first (docs/ferret-limits.md, "Who is ended first").
      expect((await readFile(`/proc/${String(pid)}/oom_score_adj`, 'utf8')).trim()).toBe('1000');
      // The host's own level is the one it was started with (the main thread's, thread id = pid): the lane's threads all stand at it.
      const level = before.get(pid) as number;
      expect([...before.values()].every(nice => nice === level)).toBe(true);
      const hashing = host.bulk.hash({ dir: root, name: 'big', bytes: 2 * 1024 * 1024 * 1024, sha256: '0'.repeat(64) });
      // Look every 50 ms until a thread is behind, at most 10 s: a loaded computer may not have the worker up after a fixed 400 ms.
      let after = await nices(pid);
      for (let waited = 0; waited < 10_000 && level < 19; waited += 50) {
        if ([...after.entries()].some(([tid, nice]) => !before.has(tid) && nice > level)) break;
        await Bun.sleep(50);
        after = await nices(pid);
      }
      // No thread that was there moved (a normal process never raises itself, and this one lowers nothing but the bulk lane).
      for (const [tid, nice] of before) if (after.has(tid)) expect(after.get(tid)).toBe(nice);
      // At least one thread is behind, by ten and at most 19: the bulk lane.
      const behind = [...after.entries()].filter(([tid, nice]) => !before.has(tid) && nice > level);
      // A host started at 19 has no room to go behind: nothing is lowered, and nothing is expected to be.
      if (level < 19) {
        expect(behind.length).toBeGreaterThanOrEqual(1);
        for (const [, nice] of behind) expect(nice).toBe(Math.min(19, level + 10));
      }
      // For a reader: the names of the threads that are behind while the hash runs (and which are not), printed once.
      const names = async (tids: number[]): Promise<string> =>
        (
          await Promise.all(
            tids.map(async tid =>
              (await readFile(`/proc/${String(pid)}/task/${String(tid)}/comm`, 'utf8').catch(() => '?')).trim(),
            ),
          )
        ).join(', ');
      console.log(
        `voice host level ${String(level)}; behind (${String(behind.length)}): ${await names(behind.map(([tid]) => tid))}; at the level (${String(before.size)}): ${await names([...before.keys()])}`,
      );
      await hashing.catch(() => undefined);
      await host.terminate();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);
});
