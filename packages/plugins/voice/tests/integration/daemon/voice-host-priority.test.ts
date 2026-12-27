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
 * THE PRIORITY OF EACH THREAD OF THE REAL VOICE HOST (Linux: a priority belongs to a thread). The real-time lane (speaking, hearing,
 * voice detection, Opus) keeps the level the host was started with, 0; only the BULK thread lowers itself, to 10, at its own start. Read
 * back from `/proc/<pid>/task/*\/stat`, field 19 (nice), while a hash runs AND the sound codec has a thread of its own. The old host
 * lowered the whole process to 10 at its start, so every lane, speech included, ran behind the ferrets' work.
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
    const rest = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
    const nice = Number(rest[16]);
    if (Number.isFinite(nice)) found.set(Number(tid), nice);
  }
  return found;
}

describe.skipIf(process.platform !== 'linux')('the priority of each thread of the real voice host', () => {
  test('speech, hearing, detection and Opus stay at 0; the bulk thread lowers itself to 10 and only it', async () => {
    const root = await mkdtemp(join(tmpdir(), 'voice-host-priority-'));
    try {
      // A big sparse file to hash: the bulk thread is busy while the priorities are read.
      await makeBigFile(root);
      const host = new VoiceHost({ spawn: spawns, clock: fixedClock(), command: voiceHostCommand() });
      const codec = codecOverThread(() => host.channel('opus', 'sound codec') as unknown as OpusThread, 'clean');
      await codec.encode(new Int16Array(UNIT_SAMPLES));
      const hashing = host.bulk.hash({ dir: root, name: 'big', bytes: 2 * 1024 * 1024 * 1024, sha256: '0'.repeat(64) });
      await Bun.sleep(400);
      const pid = spawns.pids.at(-1) as number;
      const seen = [...(await nices(pid)).values()];
      // The main thread (the host's own, thread id = pid) and the Opus worker run at the host's own level, 0; one thread, the bulk lane, runs at 10.
      expect((await nices(pid)).get(pid)).toBe(0);
      expect(seen.filter(nice => nice === 10)).toHaveLength(1);
      expect(seen.filter(nice => nice === 0).length).toBeGreaterThanOrEqual(2);
      expect(seen.every(nice => nice === 0 || nice === 10)).toBe(true);
      await hashing.catch(() => undefined);
      await host.terminate();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);
});

async function makeBigFile(root: string): Promise<void> {
  await writeFile(join(root, 'big'), '');
  await truncate(join(root, 'big'), 2 * 1024 * 1024 * 1024);
}
