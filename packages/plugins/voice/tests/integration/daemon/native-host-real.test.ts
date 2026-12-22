import { afterAll, describe, expect, test } from 'bun:test';
import { fstatSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fixedClock } from '@ferretry/kernel/testing';
import { readHostPipe } from '../../../daemon/adapters/host-pipe.ts';
import { VOICE_HOST_URL, VoiceHost, voiceHostCommand } from '../../../daemon/adapters/voice-host-client.ts';
import { encodeFrame, FrameReader } from '../../../daemon/lib/native/frames.ts';
import { ChildStopped } from '../../../daemon/lib/native/stopped.ts';
import { processSpawn } from '../../support/daemon/process-spawn.ts';

/**
 * THE REAL VOICE HOST AS A CHILD PROCESS: what only a real process proves. The frames come out of file descriptor 3 and stdout carries nothing
 * of them, the descriptor has one owner and is given back (60 sequential hosts leave no more open), a host whose daemon is gone (its stdin
 * closed) ends itself, and the real speech worker answers an addon it cannot load in words. The logic around a crash (the sentences, the
 * three stops, the fall to WebAssembly) is the unit tier's, over a scripted thread (tests/unit/daemon/native-host.test.ts).
 */
const FAKE_HOST = fileURLToPath(new URL('../../support/daemon/fake-speech-host.ts', import.meta.url));
const spawns = processSpawn();
const command = { program: process.execPath, args: [FAKE_HOST] };
const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
const hostThread = () => {
  const host = new VoiceHost({ spawn: spawns, clock: fixedClock(), command });
  const channel = host.channel<{ kind: string; text?: string; speaker?: number }, { ok: true; kind: string }>(
    'reply',
    'reply voice',
  );
  return {
    call: channel.call,
    terminate: async () => {
      await channel.terminate();
      await host.terminate();
    },
  };
};
afterAll(() => {
  for (const pid of spawns.pids) if (alive(pid)) process.kill(pid, 'SIGKILL');
});

describe('the real native host process', () => {
  test('the real voice host answers on fd 3 and prints nothing but its own diagnostics on stdout', async () => {
    const child = Bun.spawn([process.execPath, fileURLToPath(VOICE_HOST_URL)], {
      stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
      env: { PATH: process.env.PATH ?? '' },
    });
    spawns.pids.push(child.pid);
    const fd = (child.stdio as unknown as readonly (number | null)[])[3] as number;
    const stdout = new Response(child.stdout).text();
    // Open the reply program on channel 1, then ask it its probe: the host answers the open itself and the program the probe.
    child.stdin.write(encodeFrame({ id: 1, kind: 'host.open', ch: 1, program: 'reply' }));
    child.stdin.write(encodeFrame({ id: 2, kind: 'probe-check', ch: 1, probe: true }));
    child.stdin.flush();
    const reader = new FrameReader();
    const answers: unknown[] = [];
    const watchdog = Bun.sleep(20_000).then(() => 'timeout' as const);
    const read = (async () => {
      for await (const chunk of readHostPipe(fd, () => false)) {
        for (const frame of reader.push(chunk)) answers.push(frame.message);
        if (answers.length >= 2) return;
      }
    })();
    await Promise.race([read, watchdog]);
    expect(answers).toContainEqual({ id: 1, ok: true, kind: 'host.open' });
    expect(answers).toContainEqual({ probe: true, ok: true });
    child.stdin.end();
    expect(await child.exited).toBe(0);
    expect(await stdout).toBe('');
  });

  test('the frame pipe has one owner: reading it to its end does not close it, and sequential hosts across finalization all answer', async () => {
    const spawnReal = async (): Promise<number> => {
      const child = Bun.spawn([process.execPath, fileURLToPath(VOICE_HOST_URL)], {
        stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
        env: { PATH: process.env.PATH ?? '' },
      });
      spawns.pids.push(child.pid);
      const fd = (child.stdio as unknown as readonly (number | null)[])[3] as number;
      child.stdin.write(encodeFrame({ id: 1, kind: 'host.open', ch: 1, program: 'reply' }));
      child.stdin.flush();
      const reader = new FrameReader();
      for await (const chunk of readHostPipe(fd, () => false)) if (reader.push(chunk).length > 0) break;
      child.stdin.end();
      await child.exited;
      for await (const _ of readHostPipe(fd, () => false)) void _;
      // Read to its end: the descriptor is still open, because it is not ours to close.
      await Bun.sleep(20);
      expect(() => fstatSync(fd)).not.toThrow();
      return fd;
    };
    for (let round = 0; round < 3; round += 1) {
      await spawnReal();
      Bun.gc(true);
      await Bun.sleep(30);
      Bun.gc(true);
      const thread = hostThread();
      const reply = (await thread.call({
        kind: 'speak',
        text: `after host ${round}`,
        speaker: 0,
      } as never)) as unknown as {
        samples: Float32Array;
      };
      expect(reply.samples.length).toBe(160);
      await thread.terminate();
    }
  }, 30_000);

  test('retired hosts give their frame descriptor back: after 60 sequential real hosts the process holds no more descriptors', async () => {
    const open = (): number => readdirSync('/dev/fd').length;
    const retire = async (round: number): Promise<void> => {
      const thread = hostThread();
      await thread.call({ kind: 'speak', text: `host ${round}`, speaker: 0 } as never);
      await thread.terminate();
    };
    // One host first, so what a first start allocates once (a pool, a cache) is not counted as a leak.
    await retire(-1);
    const settle = async (): Promise<void> => {
      for (let pass = 0; pass < 3; pass += 1) {
        await Bun.sleep(50);
        Bun.gc(true);
      }
    };
    await settle();
    const before = open();
    for (let round = 0; round < 60; round += 1) {
      await retire(round);
      if (round % 20 === 19) Bun.gc(true);
    }
    await settle();
    // A leak is one descriptor per host (60 here); the allowance is for whatever the runtime itself opens meanwhile.
    expect(open() - before).toBeLessThanOrEqual(6);
  }, 120_000);

  test('a host whose daemon is gone (its stdin closed) ends itself: no orphan', async () => {
    const child = Bun.spawn([process.execPath, FAKE_HOST], { stdio: ['pipe', 'pipe', 'pipe', 'pipe'] });
    spawns.pids.push(child.pid);
    child.stdin.write(encodeFrame({ id: 1, kind: 'probe' }));
    child.stdin.flush();
    for await (const _ of readHostPipe((child.stdio as unknown as readonly number[])[3] as number, () => false)) break;
    child.stdin.end();
    expect(await Promise.race([child.exited, Bun.sleep(5000).then(() => 'still running')])).toBe(0);
  });
});

describe('the real host program', () => {
  test('the voice host runs the real speech worker on a thread and answers for an addon it cannot load, in words', async () => {
    const host = new VoiceHost({ spawn: spawns, clock: fixedClock(), command: voiceHostCommand() });
    const thread = host.channel<{ kind: string }, { ok: true; kind: string }>('speech', 'speech engine');
    const failure = (await thread
      .call({ kind: 'probe', addon: '/nonexistent/sherpa-onnx.node' } as never)
      .catch((error: unknown) => error)) as Error;
    // An ordinary failure of the library to load is an answer, not a stop: the host is still there to be ended on purpose.
    expect(failure).not.toBeInstanceOf(ChildStopped);
    expect(failure.message).toMatch(/could not probe/u);
    await thread.terminate();
    await host.terminate();
  }, 30_000);
});
