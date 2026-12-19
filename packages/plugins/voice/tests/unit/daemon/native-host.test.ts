import { afterAll, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { fstatSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { fixedClock } from '@ferretry/kernel/testing';
import type { DiagnosticLog } from '../../../daemon/adapters/host-diagnostics.ts';
import { readHostPipe } from '../../../daemon/adapters/host-pipe.ts';
import {
  MAX_REAL_TIME_MISSES,
  VOICE_HOST_URL,
  VoiceHost,
  voiceHostCommand,
} from '../../../daemon/adapters/voice-host-client.ts';
import type { EngineFile } from '../../../daemon/lib/engine/catalog.ts';
import { SpeechEngine } from '../../../daemon/lib/engine/engine.ts';
import type { EnginePathsPort, ReplyThread, SpeechThread } from '../../../daemon/lib/engine/ports.ts';
import { LOAD_ROLES } from '../../../daemon/lib/engine/protocol.ts';
import type { ReplyCall } from '../../../daemon/lib/reply/protocol.ts';
import { encodeFrame, FrameReader, MAX_FRAME_BYTES } from '../../../daemon/lib/native/frames.ts';
import { NATIVE_ADDON_ROLE, type NativeTarget } from '../../../daemon/lib/native/catalog.ts';
import { ChildStopped } from '../../../daemon/lib/native/stopped.ts';
import { REPLY_ROLES, type ReplyFile } from '../../../daemon/lib/reply/catalog.ts';
import { ReplyVoiceEngine } from '../../../daemon/lib/reply/engine.ts';
import { processSpawn } from '../../support/daemon/process-spawn.ts';
import { putHeld, verifyHeld } from '../../support/daemon/engine-files.ts';

/**
 * THE NATIVE SPEECH HOST AS A CHILD PROCESS (docs/design/voice-modes.md §2.3.1): a REAL child (a fake host that can kill
 * itself with SIGSEGV in the middle of a call, hang, or print noise) behind the real adapter and the real reply engine. What
 * is proved: a fault in the host's native code ends the host and nothing else, the call that was waiting fails with a plain
 * sentence, the next use starts a new host, three stops in a row give the engine up for WebAssembly, a host that does not
 * answer is killed at its deadline, and no host outlives its engine or its daemon.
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
const gone = async (pid: number): Promise<boolean> => {
  for (let tries = 0; tries < 100; tries += 1) {
    if (!alive(pid)) return true;
    await Bun.sleep(20);
  }
  return false;
};
/**
 * One engine's channel in a host of its own, as the engines see a thread. `terminate` ends the channel AND the host, so a test can
 * see the process go; `host` is for the ones that look at the host itself.
 */
const hostOf = (clock = fixedClock(), log?: DiagnosticLog, spawn: typeof spawns = spawns) =>
  new VoiceHost({ spawn, clock, command, ...(log === undefined ? {} : { log }) });
const hostThread = (clock = fixedClock(), log?: DiagnosticLog, spawn: typeof spawns = spawns) => {
  const host = hostOf(clock, log, spawn);
  const channel = host.channel<ReplyCall & { kind: string }, { ok: true; kind: string }>('reply', 'reply voice');
  return {
    host,
    call: channel.call,
    onEnd: channel.onEnd,
    terminate: async () => {
      await channel.terminate();
      await host.terminate();
    },
  };
};

afterAll(() => {
  for (const pid of spawns.pids) if (alive(pid)) process.kill(pid, 'SIGKILL');
});

describe('the child thread', () => {
  test('answers a call with its frames, audio included, and ends the host when asked', async () => {
    const thread = hostThread();
    const reply = (await thread.call({ kind: 'speak', text: 'hello', speaker: 0 } as never)) as unknown as {
      samples: Float32Array;
      pid: number;
    };
    expect(reply.samples).toBeInstanceOf(Float32Array);
    expect(reply.samples.length).toBe(160);
    expect(reply.samples[0]).toBe(0.25);
    await thread.terminate();
    expect(await gone(reply.pid)).toBe(true);
  });

  test('a SEGV in the middle of a call fails that call with a plain sentence, and the daemon (this process) lives', async () => {
    const thread = hostThread();
    const stops: (string | undefined)[] = [];
    thread.onEnd(stopped => void stops.push(stopped));
    const first = (await thread.call({ kind: 'speak', text: 'fine', speaker: 0 } as never)) as unknown as {
      pid: number;
    };
    const failure = await thread.call({ kind: 'speak', text: 'SEGV now', speaker: 0 } as never).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(ChildStopped);
    expect((failure as Error).message).toMatch(/^The reply voice stopped: it crashed \(SIGSEGV\)\.$/u);
    expect(stops).toEqual(['it crashed (SIGSEGV)']);
    expect(await gone(first.pid)).toBe(true);
    // A thread that has ended answers at once, never waits.
    await expect(thread.call({ kind: 'speak', text: 'again', speaker: 0 } as never)).rejects.toBeInstanceOf(
      ChildStopped,
    );
  });

  test('an abort and a plain exit are told apart in words', async () => {
    for (const [text, words] of [
      ['ABORT', /SIGABRT/u],
      ['EXIT', /exited \(code 3\)/u],
    ] as const) {
      const thread = hostThread();
      const failure = (await thread
        .call({ kind: 'speak', text, speaker: 0 } as never)
        .catch((e: unknown) => e)) as Error;
      expect(failure.message).toMatch(words);
    }
  });

  test('a host the system killed (SIGKILL, what out of memory looks like) says so, not "it crashed"', async () => {
    const thread = hostThread();
    const failure = (await thread
      .call({ kind: 'speak', text: 'OOMKILL', speaker: 0 } as never)
      .catch((e: unknown) => e)) as Error;
    expect(failure.message).toBe('The reply voice stopped: it was ended by the system, probably for lack of memory.');
  });

  test('a call that does not answer in time fails that call and ends its channel; the host and the daemon live on', async () => {
    const clock = fixedClock();
    const thread = hostThread(clock);
    const warm = (await thread.call({ kind: 'load', engine: 'native' } as never)) as unknown as { pid: number };
    const stops: (string | undefined)[] = [];
    thread.onEnd(stopped => void stops.push(stopped));
    const waiting = thread.call({ kind: 'speak', text: 'HANG', speaker: 0 } as never).catch((e: unknown) => e);
    await Bun.sleep(100);
    await clock.advance(61_000);
    const failure = (await waiting) as Error;
    expect(failure).toBeInstanceOf(ChildStopped);
    expect(failure.message).toMatch(/did not answer in 60 seconds/u);
    // One miss is not the host's death: its other engines would have been lost with it. The channel is what ended, and it said why.
    expect(stops).toEqual(['it did not answer in 60 seconds']);
    expect(alive(warm.pid)).toBe(true);
    await expect(thread.call({ kind: 'speak', text: 'again', speaker: 0 } as never)).rejects.toBeInstanceOf(
      ChildStopped,
    );
    await thread.terminate();
    expect(await gone(warm.pid)).toBe(true);
  });

  test('three misses in a row, across engines, restart the whole host; an answered call in between starts the count again', async () => {
    const clock = fixedClock();
    const host = hostOf(clock);
    const open = () =>
      host.channel<ReplyCall & { kind: string }, { ok: true; kind: string; pid: number }>('reply', 'reply voice');
    const survivor = open();
    const warm = await survivor.call({ kind: 'load', engine: 'native' } as never);
    const miss = async (): Promise<void> => {
      const channel = open();
      const waiting = channel.call({ kind: 'speak', text: 'HANG', speaker: 0 } as never).catch((e: unknown) => e);
      await Bun.sleep(50);
      await clock.advance(61_000);
      await waiting;
    };
    await miss();
    await miss();
    // An answered real-time call is the host being alive: the two misses are forgotten.
    await survivor.call({ kind: 'speak', text: 'fine', speaker: 0 } as never);
    await miss();
    await miss();
    expect(alive(warm.pid)).toBe(true);
    const stops: (string | undefined)[] = [];
    survivor.onEnd(stopped => void stops.push(stopped));
    await miss();
    expect(MAX_REAL_TIME_MISSES).toBe(3);
    expect(stops).toEqual(['it did not answer in 60 seconds, three times in a row']);
    expect(await gone(warm.pid)).toBe(true);
    // The next use starts a new host.
    const fresh = open();
    const again = await fresh.call({ kind: 'speak', text: 'new host', speaker: 0 } as never);
    expect(again.pid).not.toBe(warm.pid);
    await host.terminate();
  });

  test('one host serves every channel: they share a process, and ending one leaves the others answering', async () => {
    const host = hostOf();
    const a = host.channel<ReplyCall & { kind: string }, { ok: true; pid: number }>('reply', 'reply voice');
    const b = host.channel<ReplyCall & { kind: string }, { ok: true; pid: number }>('speech', 'speech engine');
    const first = await a.call({ kind: 'speak', text: 'one', speaker: 0 } as never);
    const second = await b.call({ kind: 'speak', text: 'two', speaker: 0 } as never);
    expect(second.pid).toBe(first.pid);
    expect(spawns.pids.filter(pid => pid === first.pid)).toHaveLength(1);
    await a.terminate();
    expect(alive(first.pid)).toBe(true);
    expect((await b.call({ kind: 'speak', text: 'still', speaker: 0 } as never)).pid).toBe(first.pid);
    await expect(a.call({ kind: 'speak', text: 'gone', speaker: 0 } as never)).rejects.toBeInstanceOf(ChildStopped);
    await host.terminate();
    expect(await gone(first.pid)).toBe(true);
  });

  test('a host that dies (a fault, the system killing it) ends every channel at once, each in its own words; the next use starts a new one', async () => {
    const host = hostOf();
    const a = host.channel<ReplyCall & { kind: string }, { ok: true; pid: number }>('reply', 'reply voice');
    const b = host.channel<ReplyCall & { kind: string }, { ok: true; pid: number }>('speech', 'speech engine');
    const stops: string[] = [];
    a.onEnd(stopped => void stops.push(`a: ${stopped}`));
    b.onEnd(stopped => void stops.push(`b: ${stopped}`));
    const first = await b.call({ kind: 'speak', text: 'warm', speaker: 0 } as never);
    const failure = (await a
      .call({ kind: 'speak', text: 'OOMKILL', speaker: 0 } as never)
      .catch((e: unknown) => e)) as Error;
    expect(failure.message).toBe('The reply voice stopped: it was ended by the system, probably for lack of memory.');
    expect(stops.sort()).toEqual([
      'a: it was ended by the system, probably for lack of memory',
      'b: it was ended by the system, probably for lack of memory',
    ]);
    expect(await gone(first.pid)).toBe(true);
    const c = host.channel<ReplyCall & { kind: string }, { ok: true; pid: number }>('speech', 'speech engine');
    expect((await c.call({ kind: 'speak', text: 'new', speaker: 0 } as never)).pid).not.toBe(first.pid);
    await host.terminate();
  });

  test('an idle host (no engine open, no bulk work) ends by itself after its idle time, and a new use starts another', async () => {
    const clock = fixedClock();
    const host = new VoiceHost({ spawn: spawns, clock, command, idleMs: 5_000 });
    const channel = host.channel<ReplyCall & { kind: string }, { ok: true; pid: number }>('reply', 'reply voice');
    const first = await channel.call({ kind: 'speak', text: 'hi', speaker: 0 } as never);
    await channel.terminate();
    await clock.advance(4_000);
    expect(alive(first.pid)).toBe(true);
    await clock.advance(1_500);
    expect(await gone(first.pid)).toBe(true);
    const next = host.channel<ReplyCall & { kind: string }, { ok: true; pid: number }>('reply', 'reply voice');
    expect((await next.call({ kind: 'speak', text: 'again', speaker: 0 } as never)).pid).not.toBe(first.pid);
    await host.terminate();
  });

  test('V-U2-r2 RED→GREEN: a host that is slow to stop (its SIGTERM held) takes no new call from the moment it is asked to end', async () => {
    // A synthetic slow stop: the real child, whose SIGTERM the test holds until it chooses to deliver it.
    const signals: string[] = [];
    const writes: number[] = [];
    let held: (() => void) | undefined;
    const slow: typeof spawns = {
      ...spawns,
      start: (program, args, options) => {
        const child = spawns.start(program, args, options);
        return new Proxy(child, {
          get: (target, key) => {
            if (key === 'kill')
              return (signal?: string) => {
                signals.push(signal ?? 'SIGTERM');
                if (signal === 'SIGTERM') held = () => target.kill(signal);
                else target.kill(signal);
              };
            if (key === 'write')
              return (chunk: string | Uint8Array) => {
                writes.push(typeof chunk === 'string' ? chunk.length : chunk.byteLength);
                target.write(chunk);
              };
            const value = Reflect.get(target, key) as unknown;
            return typeof value === 'function' ? (value as () => unknown).bind(target) : value;
          },
        });
      },
    };
    const thread = hostThread(fixedClock(), undefined, slow);
    const warm = (await thread.call({ kind: 'load', engine: 'native' } as never)) as unknown as { pid: number };
    const sent = writes.length;
    const ending = thread.host.terminate();
    await Bun.sleep(20);
    expect(signals).toEqual(['SIGTERM']); // the host is still alive, being asked to end
    await expect(thread.call({ kind: 'speak', text: 'late', speaker: 0 } as never)).rejects.toBeInstanceOf(
      ChildStopped,
    );
    expect(writes.length).toBe(sent); // nothing was written to the dying host
    held?.();
    await ending;
    expect(await gone(warm.pid)).toBe(true);
  });

  test('a library printing on stdout and stderr (partial lines, binary junk, floods) does not hurt the host: every frame arrives intact', async () => {
    const lines: { message: string; fields: Record<string, unknown> | undefined }[] = [];
    const thread = hostThread(fixedClock(), {
      info: (message, fields) => void lines.push({ message, fields: fields as Record<string, unknown> | undefined }),
    });
    const warm = (await thread.call({ kind: 'load', engine: 'native' } as never)) as unknown as { pid: number };
    for (let round = 0; round < 3; round += 1) {
      const reply = (await thread.call({ kind: 'speak', text: 'NOISE', speaker: 0 } as never)) as unknown as {
        samples: Float32Array;
        pid: number;
      };
      expect(reply.pid).toBe(warm.pid);
      expect(reply.samples.length).toBe(160);
      expect(reply.samples.every(sample => sample === 0.25)).toBe(true);
    }
    expect(alive(warm.pid)).toBe(true);
    await thread.terminate();
    // What it printed is a diagnostic and nothing else: the log is told how much, never what.
    const printed = lines.filter(line => line.message.startsWith('voice host printed'));
    expect(printed.map(line => line.fields?.stream).sort()).toEqual(['stderr', 'stdout']);
    for (const line of printed) {
      expect(Object.keys(line.fields ?? {}).sort()).toEqual(['bytes', 'lines', 'pid', 'stream']);
      expect(Number(line.fields?.bytes)).toBeGreaterThan(0);
      expect(Number(line.fields?.lines)).toBeGreaterThan(0);
    }
    expect(JSON.stringify(lines)).not.toMatch(/graph was optimised|libmediapipe|noise line/u);
  });

  test('a host that prints a private sentence on stderr leaves no trace of it in the log', async () => {
    const lines: { message: string; fields: Record<string, unknown> | undefined }[] = [];
    const thread = hostThread(fixedClock(), {
      info: (message, fields) => void lines.push({ message, fields: fields as Record<string, unknown> | undefined }),
    });
    const sentence = 'the quiet river remembers my bank password';
    await thread.call({ kind: 'speak', text: `PRIVATE ${sentence}`, speaker: 0 } as never);
    await thread.terminate();
    await Bun.sleep(100);
    const logged = JSON.stringify(lines);
    expect(logged).not.toContain('quiet river');
    expect(logged).not.toContain('password');
    expect(lines.some(line => line.fields?.stream === 'stderr' && Number(line.fields.bytes) > sentence.length)).toBe(
      true,
    );
  });

  test('a host that writes whole answers and exits at once still delivers every one of them', async () => {
    for (let round = 0; round < 3; round += 1) {
      const thread = hostThread();
      const later = Array.from({ length: 7 }, (_, index) =>
        thread.call({ kind: 'speak', text: `LATER ${index}`, speaker: 0 } as never),
      );
      const last = thread.call({ kind: 'speak', text: 'FLUSHEND', speaker: 0 } as never);
      const replies = (await Promise.all([...later, last])) as unknown as { samples: Float32Array }[];
      expect(replies).toHaveLength(8);
      for (const reply of replies) expect(reply.samples.length).toBe(160);
      // The host has ended: the next call says so at once.
      await expect(thread.call({ kind: 'speak', text: 'again', speaker: 0 } as never)).rejects.toBeInstanceOf(
        ChildStopped,
      );
    }
  });

  test('an answer cut short by a closed frame pipe fails the call at once with a plain sentence, not at its deadline', async () => {
    const thread = hostThread();
    const warm = (await thread.call({ kind: 'load', engine: 'native' } as never)) as unknown as { pid: number };
    const failure = (await thread
      .call({ kind: 'speak', text: 'TRUNCATE', speaker: 0 } as never)
      .catch((e: unknown) => e)) as Error;
    expect(failure).toBeInstanceOf(ChildStopped);
    expect(failure.message).toBe('The reply voice stopped: it sent an answer that was cut short.');
    expect(await gone(warm.pid)).toBe(true);
  });

  test('a frame pipe closed between answers fails what waits at once, and the host is ended', async () => {
    const thread = hostThread();
    const warm = (await thread.call({ kind: 'load', engine: 'native' } as never)) as unknown as { pid: number };
    const failure = (await thread
      .call({ kind: 'speak', text: 'CLOSEPIPE', speaker: 0 } as never)
      .catch((e: unknown) => e)) as Error;
    expect(failure).toBeInstanceOf(ChildStopped);
    expect(failure.message).toBe('The reply voice stopped: it closed the pipe its answers go on.');
    expect(await gone(warm.pid)).toBe(true);
  });

  test('bytes that are not a frame ON THE FRAME DESCRIPTOR end the host: the stream cannot be trusted to find the next frame', async () => {
    const thread = hostThread();
    const warm = (await thread.call({ kind: 'load', engine: 'native' } as never)) as unknown as { pid: number };
    const failure = (await thread
      .call({ kind: 'speak', text: 'BADFRAME', speaker: 0 } as never)
      .catch((e: unknown) => e)) as Error;
    expect(failure.message).toMatch(/could not be read/u);
    expect(await gone(warm.pid)).toBe(true);
  });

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

  test('a request over the frame bound is refused before it is sent, and the host is not hurt', async () => {
    const thread = hostThread();
    const huge = new Float32Array(MAX_FRAME_BYTES / 4 + 1);
    expect(() => encodeFrame({ samples: huge })).toThrow(/more than one message/u);
    await expect(thread.call({ kind: 'transcribe', samples: huge } as never)).rejects.toThrow(/more than one message/u);
    const ok = (await thread.call({ kind: 'speak', text: 'still here', speaker: 0 } as never)) as unknown as {
      pid: number;
    };
    expect(alive(ok.pid)).toBe(true);
    await thread.terminate();
  });

  test('releasing reaches the engine, and ending the host still frees everything', async () => {
    const thread = hostThread();
    expect(await thread.call({ kind: 'release' } as never)).toMatchObject({ ok: true, kind: 'release' });
    await thread.terminate();
  });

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

// ─── the reply engine over a real host ──────────────────────────────────────────────────────────────────────────────

const body = (text: string) => new TextEncoder().encode(text);
const pin = (role: string): EngineFile => ({
  role,
  label: role,
  url: `https://example.test/${role}`,
  bytes: body(role).byteLength,
  sha256: createHash('sha256').update(body(role)).digest('hex'),
});
const TARGET: NativeTarget = {
  key: 'test-x64',
  files: [pin(NATIVE_ADDON_ROLE), pin('libsherpa-onnx-c-api.so'), pin('libonnxruntime.so')],
};
const CATALOG = REPLY_ROLES.map(role => pin(role)) as unknown as readonly ReplyFile[];
const NATIVE_MODEL = pin('model-fp32') as unknown as ReplyFile;

class Files implements EnginePathsPort {
  readonly held = new Map<string, Uint8Array>(
    [...TARGET.files, ...CATALOG, NATIVE_MODEL].map(file => [file.role, body(file.role)]),
  );
  pathOf = (file: { role: string }) => `/state/${file.role}`;
  freeBytes = async () => undefined;
  size = async (file: { role: string }) => this.held.get(file.role)?.byteLength;
  read = async (file: { role: string }) => this.held.get(file.role)?.slice();
  verify = async (wanted: readonly EngineFile[]) => verifyHeld(this.held, wanted);
  put = async (file: EngineFile, chunks: AsyncIterable<Uint8Array>) => await putHeld(this.held, file, chunks);
  write = async (file: { role: string }, bytes: Uint8Array) => void this.held.set(file.role, bytes);
  remove = async (file: { role: string }) => void this.held.delete(file.role);
}

/** A WebAssembly worker thread, scripted: it speaks, and says so. */
const wasmThread = (): ReplyThread => ({
  call: async request =>
    request.kind === 'load'
      ? ({ id: 1, ok: true, kind: 'load', loadMs: 1, memoryMb: 1 } as never)
      : ({ id: 1, ok: true, kind: 'speak', samples: new Float32Array(16).fill(0.5), speakMs: 1 } as never),
  terminate: async () => undefined,
  onEnd: () => undefined,
});

function engineOverHost() {
  const started: string[] = [];
  const logged: string[] = [];
  const engine = new ReplyVoiceEngine({
    http: { request: async () => new Response('no', { status: 404 }) },
    files: new Files(),
    machine: () => 'Studio Mac',
    clock: fixedClock(),
    start: kind => {
      started.push(kind);
      return kind === 'native' ? (hostThread() as unknown as ReplyThread) : wasmThread();
    },
    log: { info: m => void logged.push(m), warn: m => void logged.push(m) },
    catalog: CATALOG,
    nativeModel: NATIVE_MODEL,
    native: { target: TARGET, threads: () => 4, platform: 'test-x64' },
  });
  return { engine, started, logged };
}

const pidOf = (spoken: { readonly samples: Float32Array }): number => {
  void spoken;
  return spawns.pids.at(-1) ?? 0;
};

describe('the reply voice over a native host that crashes', () => {
  test('a crash mid-speak fails that line cleanly, says it stopped, and the next line starts a new host', async () => {
    const { engine, started } = engineOverHost();
    const first = await engine.speak('hello there');
    const firstPid = pidOf(first);
    expect((await engine.view()).runtime?.kind).toBe('native');

    // The fault: the host kills itself in the middle of speaking. Only this line fails.
    await expect(engine.speak('SEGV')).rejects.toThrow(/stopped: it crashed \(SIGSEGV\)/u);
    expect(await gone(firstPid)).toBe(true);
    const stopped = await engine.view();
    expect(stopped.runtime?.kind).toBe('native');
    expect(stopped.runtime?.sentence).toMatch(/stopped on Studio Mac: it crashed \(SIGSEGV\)\. It starts again/u);

    // The next use respawns: a new host, a new pid, the same engine; and it says it is running again.
    const again = await engine.speak('back again');
    expect(again.samples.length).toBe(160);
    expect(pidOf(again)).not.toBe(firstPid);
    expect(started).toEqual(['native', 'native']);
    expect((await engine.view()).runtime?.sentence).not.toMatch(/stopped on/u);
    await engine.unload();
    expect(await gone(pidOf(again))).toBe(true);
  });

  test('three stops in a row give the native voice up for WebAssembly, with the reason said', async () => {
    const { engine, started } = engineOverHost();
    for (let attempt = 0; attempt < 3; attempt += 1) await expect(engine.speak('SEGV')).rejects.toThrow(/stopped/u);
    // The third stop was the last allowed: the voice that speaks next is the WebAssembly one.
    const spoken = await engine.speak('now on the slower voice');
    expect(spoken.samples.length).toBe(16);
    expect(started).toEqual(['native', 'native', 'native', 'wasm']);
    const view = await engine.view();
    expect(view.runtime?.kind).toBe('wasm');
    expect(view.runtime?.sentence).toMatch(
      /could not start on Studio Mac \(it stopped 3 times in a row; the last time it crashed \(SIGSEGV\)\)/u,
    );
  });

  test('a stop that is followed by an answered call does not count toward the three', async () => {
    const { engine, started } = engineOverHost();
    for (let round = 0; round < 4; round += 1) {
      await expect(engine.speak('SEGV')).rejects.toThrow(/stopped/u);
      await engine.speak('it works again');
    }
    expect(started.every(kind => kind === 'native')).toBe(true);
    await engine.unload();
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

// ─── the speech engine over a real host ─────────────────────────────────────────────────────────────────────────────

const SPEECH_CATALOG = LOAD_ROLES.map(role => pin(role));

class SpeechFiles extends Files {
  constructor() {
    super();
    for (const file of [...SPEECH_CATALOG, ...TARGET.files]) this.held.set(file.role, body(file.role));
  }
}

const wasmSpeech = (): SpeechThread => ({
  call: async request =>
    request.kind === 'load'
      ? ({ id: 1, ok: true, kind: 'load', loadMs: 1, memoryMb: 1 } as never)
      : ({ id: 1, ok: true, kind: 'transcribe', text: 'wasm heard', decodeMs: 1 } as never),
  terminate: async () => undefined,
  onEnd: () => undefined,
});

function speechOverHost() {
  const started: string[] = [];
  const engine = new SpeechEngine({
    http: { request: async () => new Response('no', { status: 404 }) },
    files: new SpeechFiles(),
    machine: () => 'Studio Mac',
    clock: fixedClock(),
    start: kind => {
      started.push(kind);
      return kind === 'native' ? (hostThread() as unknown as SpeechThread) : wasmSpeech();
    },
    log: { info: () => undefined, warn: () => undefined },
    catalog: SPEECH_CATALOG,
    native: { target: TARGET, threads: () => 4, platform: 'test-x64' },
  });
  return { engine, started };
}

describe('the speech engine over a native host that crashes', () => {
  test('a crash mid-decode fails that decode cleanly, says it stopped, and the next decode starts a new host', async () => {
    const { engine, started } = speechOverHost();
    expect((await engine.transcribe(new Float32Array(5))).text).toBe('heard 5');
    await expect(engine.transcribe(new Float32Array(7))).rejects.toThrow(/stopped: it crashed \(SIGSEGV\)/u);
    expect((await engine.view()).runtime?.sentence).toMatch(
      /stopped on Studio Mac: it crashed \(SIGSEGV\)\. It starts again/u,
    );
    expect((await engine.transcribe(new Float32Array(5))).text).toBe('heard 5');
    expect((await engine.view()).runtime?.sentence).not.toMatch(/stopped on/u);
    expect(started).toEqual(['native', 'native']);
    await engine.unload();
  });

  test('three stops in a row give the native engine up for WebAssembly, with the reason said', async () => {
    const { engine, started } = speechOverHost();
    for (let attempt = 0; attempt < 3; attempt += 1)
      await expect(engine.transcribe(new Float32Array(7))).rejects.toThrow(/stopped/u);
    expect((await engine.transcribe(new Float32Array(5))).text).toBe('wasm heard');
    expect(started).toEqual(['native', 'native', 'native', 'wasm']);
    const view = await engine.view();
    expect(view.runtime?.kind).toBe('wasm');
    expect(view.runtime?.sentence).toMatch(/it stopped 3 times in a row; the last time it crashed \(SIGSEGV\)/u);
    await engine.remove();
    expect((await engine.view()).runtime).toBeUndefined();
  });
});
