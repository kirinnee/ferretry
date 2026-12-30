import { afterAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { fixedClock } from '@ferretry/kernel/testing';
import { readTinyLibrary } from '../../../daemon/adapters/tiny-library.ts';
import { TINY_LIBRARY_PATH } from '../../../daemon/adapters/tiny-library-path.ts';
import { VoiceHost, voiceHostCommand } from '../../../daemon/adapters/voice-host-client.ts';
import type { SpeechCall } from '../../../daemon/lib/engine/protocol.ts';
import { ChildStopped } from '../../../daemon/lib/native/stopped.ts';
import { TINY_TARGETS, tinyTargetFor } from '../../../daemon/lib/tiny/catalog.ts';
import { processSpawn } from '../../support/daemon/process-spawn.ts';

/** OUR OWN BUILD OF TINYASR, the file itself: it is the pinned one, this computer's voice host loads it, and a crash inside it ends that host alone. */
const spawns = processSpawn();
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
afterAll(() => {
  for (const pid of spawns.pids) if (alive(pid)) process.kill(pid, 'SIGKILL');
});
const speech = (command: ReturnType<typeof voiceHostCommand>) => {
  const host = new VoiceHost({ spawn: spawns, clock: fixedClock(), command });
  return { host, thread: host.channel<SpeechCall, { ok: true; kind: string }>('speech', 'speech engine') };
};

test.each(TINY_TARGETS.map(target => [target.key, target] as const))(
  'the file of %s is the one the catalog names',
  async (_key, target) => {
    const bytes = await Bun.file(new URL(`../../../native/tinyasr/${target.file}`, import.meta.url)).bytes();
    expect([bytes.length, createHash('sha256').update(bytes).digest('hex')]).toEqual([target.bytes, target.sha256]);
  },
);

test('the daemon reads the library of the machine it runs on; a build without one says so', async () => {
  const chunks: Uint8Array[] = [];
  for await (const chunk of readTinyLibrary()) chunks.push(chunk);
  expect(Buffer.concat(chunks).length).toBe(tinyTargetFor(process.platform, process.arch)?.bytes as number);
  await expect(readTinyLibrary(null).next()).rejects.toThrow('no TinyASR for this machine');
});

describe('in the real voice host', () => {
  test('it loads, and a file that is no library is an answer in words', async () => {
    const { host, thread } = speech(voiceHostCommand());
    expect(await thread.call({ kind: 'probe-tiny', library: TINY_LIBRARY_PATH as string })).toMatchObject({
      kind: 'probe-tiny',
    });
    const failure = (await thread
      .call({ kind: 'probe-tiny', library: '/nonexistent/libtinyasr.so' })
      .catch((error: unknown) => error)) as Error;
    expect(failure).not.toBeInstanceOf(ChildStopped);
    expect(failure.message).toMatch(/could not probe: .*libtinyasr/u);
    await thread.terminate();
    await host.terminate();
  }, 30_000);

  test('a crash inside it ends the host and nothing else: the call is answered with a stop, and the next one gets a new host', async () => {
    const { host, thread } = speech({
      program: process.execPath,
      args: [fileURLToPath(new URL('../../support/daemon/crashing-tiny-host.ts', import.meta.url))],
    });
    const failure = await thread
      .call({ kind: 'transcribe', samples: new Float32Array(16) })
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(ChildStopped);
    expect((failure as Error).message).toContain('crashed');
    const next = host.channel<SpeechCall, { ok: true; kind: string }>('speech', 'speech engine');
    expect(await next.call({ kind: 'release' })).toMatchObject({ kind: 'release' });
    await next.terminate();
    await host.terminate();
  }, 30_000);
});
