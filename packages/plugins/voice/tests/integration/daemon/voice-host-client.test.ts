/**
 * THE DAEMON'S END OF THE VOICE HOST, over REAL child processes: a fake host (`fake-speech-host.ts`, the same frames on stdin and
 * fd 3 as the real one, with the faults a native library can have) behind the real client, pipe reader and diagnostics, and the
 * real `voice-host.ts` where only the real one can answer. What is proved: a fault in the host ends the host and nothing else,
 * the call that waited fails with a plain sentence, a host that does not answer is ended at its deadline, three misses in a row
 * restart it, an idle host ends, a host that printed never has its words logged, and no host outlives its daemon.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { fileURLToPath } from 'node:url';
import { fixedClock } from '@ferretry/kernel/testing';
import type { ChildHandle } from '@ferretry/kernel/contract';
import type { DiagnosticLog } from '../../../daemon/adapters/host-diagnostics.ts';
import {
  MAX_REAL_TIME_MISSES,
  VoiceHost,
  type VoiceHostParts,
  voiceHostCommand,
} from '../../../daemon/adapters/voice-host-client.ts';
import { MAX_FRAME_BYTES } from '../../../daemon/lib/native/frames.ts';
import { ChildStopped } from '../../../daemon/lib/native/stopped.ts';
import { RoomKeeper } from '../../../daemon/lib/room/room-keeper.ts';
import { codecOverThread, type OpusThread } from '../../../daemon/lib/stream/opus.ts';
import { processSpawn } from '../../support/daemon/process-spawn.ts';

const FAKE_HOST = fileURLToPath(new URL('../../support/daemon/fake-speech-host.ts', import.meta.url));
const spawns = processSpawn();
const fake = { program: process.execPath, args: [FAKE_HOST] };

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
afterAll(() => {
  for (const pid of spawns.pids) if (alive(pid)) process.kill(pid, 'SIGKILL');
});

interface Reply {
  readonly ok: true;
  readonly pid: number;
  readonly samples: Float32Array;
}
type Call = { readonly kind: string; readonly text?: string; readonly speaker?: number };
const speak = (text: string): Call => ({ kind: 'speak', text, speaker: 0 });

const hostOf = (parts: Partial<VoiceHostParts> = {}) =>
  new VoiceHost({ spawn: spawns, clock: fixedClock(), command: fake, ...parts });
const open = (host: VoiceHost, program: 'reply' | 'speech' | 'google' = 'reply') =>
  host.channel<Call, Reply>(program, program === 'reply' ? 'reply voice' : 'speech engine');
/** One channel in a host of its own; `end` ends the channel and then the host, so a test can watch the process go. */
function thread(parts: Partial<VoiceHostParts> = {}) {
  const host = hostOf(parts);
  const channel = open(host);
  return {
    host,
    call: channel.call,
    onEnd: channel.onEnd,
    end: async () => {
      await channel.terminate();
      await host.terminate();
    },
  };
}
const failureOf = async (pending: Promise<unknown>): Promise<Error> =>
  (await pending.then(
    () => undefined,
    e => e,
  )) as Error;

describe('a host answering and being ended', () => {
  test('answers a call with its frames, audio included, and ends the host when asked', async () => {
    const t = thread();
    const reply = await t.call(speak('hello'));
    expect(reply.samples).toBeInstanceOf(Float32Array);
    expect(reply.samples.length).toBe(160);
    expect(reply.samples[0]).toBe(0.25);
    await t.end();
    expect(await gone(reply.pid)).toBe(true);
  });

  test('ending a host twice, or one never started, is harmless', async () => {
    const never = hostOf();
    await never.terminate();
    const t = thread();
    const reply = await t.call(speak('once'));
    await t.end();
    await t.host.terminate();
    expect(await gone(reply.pid)).toBe(true);
  });

  test('it names the programs it holds open, and no longer one that was let go', async () => {
    const host = hostOf();
    const reply = open(host);
    const speech = open(host, 'speech');
    await Promise.all([reply.call(speak('hi')), speech.call(speak('hi'))]);
    expect([...host.programs()].sort()).toEqual(['reply', 'speech']);
    const leaving = reply.terminate();
    expect([...host.programs()].sort()).toEqual(['reply', 'speech']);
    expect([...host.programs(true)]).toEqual(['speech']);
    await leaving;
    expect([...host.programs()]).toEqual(['speech']);
    await host.terminate();
    expect(host.programs().size).toBe(0);
  });

  test('ending a channel twice is harmless, and a call after it fails at once', async () => {
    const host = hostOf();
    const channel = open(host);
    const reply = await channel.call(speak('hi'));
    await channel.terminate();
    await channel.terminate();
    await expect(channel.call(speak('again'))).rejects.toBeInstanceOf(ChildStopped);
    await host.terminate();
    expect(await gone(reply.pid)).toBe(true);
  });

  test('a call made and then a channel ended before the host had opened it fails with a plain sentence', async () => {
    const host = hostOf();
    const channel = open(host);
    const pending = failureOf(channel.call(speak('too late')));
    const ending = channel.terminate();
    expect((await pending).message).toBe('The reply voice was stopped.');
    await ending;
    await host.terminate();
  });

  test('a host that never answers the close still lets its channel end: the close is given up on at its deadline', async () => {
    const clock = fixedClock();
    const host = hostOf({ clock });
    const channel = open(host);
    const warm = await channel.call(speak('HANGCLOSE'));
    const ending = channel.terminate();
    await Bun.sleep(50);
    await clock.advance(16_000);
    await ending;
    await expect(channel.call(speak('after'))).rejects.toBeInstanceOf(ChildStopped);
    expect(alive(warm.pid)).toBe(true);
    await host.terminate();
    expect(await gone(warm.pid)).toBe(true);
  });

  test('releasing reaches the engine', async () => {
    const t = thread();
    expect(await t.call({ kind: 'release' })).toMatchObject({ ok: true, kind: 'release' });
    await t.end();
  });

  test('one host serves every channel: they share a process, and ending one leaves the others answering', async () => {
    const host = hostOf();
    const a = open(host, 'reply');
    const b = open(host, 'speech');
    const first = await a.call(speak('one'));
    const second = await b.call(speak('two'));
    expect(second.pid).toBe(first.pid);
    expect(spawns.pids.filter(pid => pid === first.pid)).toHaveLength(1);
    await a.terminate();
    expect(alive(first.pid)).toBe(true);
    expect((await b.call(speak('still'))).pid).toBe(first.pid);
    await expect(a.call(speak('gone'))).rejects.toBeInstanceOf(ChildStopped);
    await host.terminate();
    expect(await gone(first.pid)).toBe(true);
  });

  test('a request over the frame bound is refused before it is sent, and the host is not hurt', async () => {
    const t = thread();
    const huge = new Float32Array(MAX_FRAME_BYTES / 4 + 1);
    await expect(t.call({ kind: 'transcribe', samples: huge } as Call)).rejects.toThrow(/more than one message/u);
    const ok = await t.call(speak('still here'));
    expect(alive(ok.pid)).toBe(true);
    await t.end();
  });

  test('a request that cannot be encoded as a frame at all fails with its own sentence', async () => {
    const t = thread();
    const circular: Record<string, unknown> = { kind: 'transcribe' };
    circular.self = circular;
    expect((await failureOf(t.call(circular as Call))).message).toBeTruthy();
    await t.end();
  });
});

describe('a host that fails', () => {
  test('a SEGV in the middle of a call fails that call with a plain sentence, and this process lives', async () => {
    const t = thread();
    const stops: (string | undefined)[] = [];
    t.onEnd(stopped => void stops.push(stopped));
    const first = await t.call(speak('fine'));
    const failure = await failureOf(t.call(speak('SEGV now')));
    expect(failure).toBeInstanceOf(ChildStopped);
    expect(failure.message).toBe('The reply voice stopped: it crashed (SIGSEGV).');
    expect(stops).toEqual(['it crashed (SIGSEGV)']);
    expect(await gone(first.pid)).toBe(true);
    await expect(t.call(speak('again'))).rejects.toBeInstanceOf(ChildStopped);
  });

  test('an abort, a plain exit and a system kill are told apart in words', async () => {
    for (const [text, words] of [
      ['ABORT', 'it crashed (SIGABRT)'],
      ['EXIT', 'it exited (code 3)'],
      ['OOMKILL', 'it was ended by the system, probably for lack of memory'],
    ] as const) {
      const t = thread();
      expect((await failureOf(t.call(speak(text)))).message).toBe(`The reply voice stopped: ${words}.`);
    }
  });

  test('a host that dies ends every channel at once, each in its own words; the next use starts a new one', async () => {
    const host = hostOf();
    const a = open(host, 'reply');
    const b = open(host, 'speech');
    const stops: string[] = [];
    a.onEnd(stopped => void stops.push(`a: ${stopped}`));
    b.onEnd(stopped => void stops.push(`b: ${stopped}`));
    const first = await b.call(speak('warm'));
    const failure = await failureOf(a.call(speak('OOMKILL')));
    expect(failure.message).toBe('The reply voice stopped: it was ended by the system, probably for lack of memory.');
    expect(stops.sort()).toEqual([
      'a: it was ended by the system, probably for lack of memory',
      'b: it was ended by the system, probably for lack of memory',
    ]);
    expect(await gone(first.pid)).toBe(true);
    const c = open(host, 'speech');
    expect((await c.call(speak('new'))).pid).not.toBe(first.pid);
    await host.terminate();
  });

  test('a host that exits before it answered the open fails the call that waited, with the reason', async () => {
    const host = hostOf({ command: { program: 'sh', args: ['-c', 'exit 3'] } });
    const channel = open(host);
    const failure = await failureOf(channel.call(speak('hello')));
    expect(failure).toBeInstanceOf(ChildStopped);
    expect(failure.message).toMatch(/^The reply voice stopped/u);
    await host.terminate();
  });

  test('a program the real host does not have is refused in its own words, and the host goes on', async () => {
    const host = new VoiceHost({ spawn: spawns, clock: fixedClock(), command: voiceHostCommand() });
    const channel = host.channel<Call, Reply>('no-such-program' as never, 'imaginary engine');
    const failure = await failureOf(channel.call(speak('hello')));
    expect(failure.message).toBe('The voice host was asked for a program it does not have.');
    const other = host.channel<Call, Reply>('reply', 'reply voice');
    expect(await failureOf(other.call({ kind: 'no-such-call' }))).toBeInstanceOf(Error);
    await host.terminate();
  });

  test('a failed answer with no sentence is still a failure with words', async () => {
    const t = thread();
    expect((await failureOf(t.call(speak('REFUSE')))).message).toBe('The voice host failed.');
    expect((await failureOf(t.call({ kind: 'unheard-of' }))).message).toBe('The fake host does not know that.');
    await t.end();
  });

  test('an answer nobody asked for, and a message that is no answer, are ignored', async () => {
    const t = thread();
    const reply = await t.call(speak('STRAY'));
    expect(reply.samples.length).toBe(160);
    await t.end();
  });

  test('a worker that ended on its own ends its channel, in its own words, and the host lives on', async () => {
    const host = hostOf();
    const a = open(host, 'reply');
    const b = open(host, 'speech');
    const stops: (string | undefined)[] = [];
    a.onEnd(stopped => void stops.push(stopped));
    const first = await b.call(speak('warm'));
    const failure = await failureOf(a.call(speak('ENDCHANNEL')));
    expect(failure.message).toBe('The reply voice stopped: its worker stopped (fake).');
    expect(stops).toEqual(['its worker stopped (fake)']);
    expect(alive(first.pid)).toBe(true);
    const c = open(host, 'reply');
    const again = await failureOf(c.call(speak('ENDCHANNELNOWORDS')));
    expect(again.message).toBe('The reply voice stopped: its worker stopped.');
    await host.terminate();
  });

  test('a host that cannot be written to is ended, and what waited is told why', async () => {
    const broken: typeof spawns = {
      ...spawns,
      start: (program, args, options) => {
        const child = spawns.start(program, args, options);
        return new Proxy(child, {
          get: (target, key) => {
            if (key === 'write')
              return () => {
                throw new Error('EPIPE');
              };
            const value = Reflect.get(target, key) as unknown;
            return typeof value === 'function' ? (value as () => unknown).bind(target) : value;
          },
        }) as ChildHandle;
      },
    };
    const host = hostOf({ spawn: broken });
    const failure = await failureOf(open(host).call(speak('hello')));
    expect(failure.message).toBe('The voice host stopped: it could not be written to.');
    await host.terminate();
  });

  test('a host that writes whole answers and exits at once still delivers every one of them', async () => {
    const t = thread();
    const later = Array.from({ length: 7 }, (_, index) => t.call(speak(`LATER ${index}`)));
    const last = t.call(speak('FLUSHEND'));
    const replies = await Promise.all([...later, last]);
    expect(replies).toHaveLength(8);
    for (const reply of replies) expect(reply.samples.length).toBe(160);
    await expect(t.call(speak('again'))).rejects.toBeInstanceOf(ChildStopped);
  });

  test('an answer cut short by a closed frame pipe fails the call at once, not at its deadline', async () => {
    const t = thread();
    const warm = await t.call({ kind: 'load' });
    const failure = await failureOf(t.call(speak('TRUNCATE')));
    expect(failure).toBeInstanceOf(ChildStopped);
    expect(failure.message).toBe('The reply voice stopped: it sent an answer that was cut short.');
    expect(await gone(warm.pid)).toBe(true);
  });

  test('a frame pipe closed between answers fails what waits at once, and the host is ended', async () => {
    const t = thread();
    const warm = await t.call({ kind: 'load' });
    const failure = await failureOf(t.call(speak('CLOSEPIPE')));
    expect(failure.message).toBe('The reply voice stopped: it closed the pipe its answers go on.');
    expect(await gone(warm.pid)).toBe(true);
  });

  test('bytes that are not a frame on the frame descriptor end the host', async () => {
    const t = thread();
    const warm = await t.call({ kind: 'load' });
    expect((await failureOf(t.call(speak('BADFRAME')))).message).toMatch(/could not be read/u);
    expect(await gone(warm.pid)).toBe(true);
  });
});

describe('deadlines', () => {
  test('a call that does not answer in time fails that call and ends its channel; the host lives on', async () => {
    const clock = fixedClock();
    const t = thread({ clock });
    const warm = await t.call({ kind: 'load' });
    const stops: (string | undefined)[] = [];
    t.onEnd(stopped => void stops.push(stopped));
    const waiting = failureOf(t.call(speak('HANG')));
    await Bun.sleep(100);
    await clock.advance(61_000);
    const failure = await waiting;
    expect(failure).toBeInstanceOf(ChildStopped);
    expect(failure.message).toMatch(/did not answer in 60 seconds/u);
    expect(stops).toEqual(['it did not answer in 60 seconds']);
    expect(alive(warm.pid)).toBe(true);
    await expect(t.call(speak('again'))).rejects.toBeInstanceOf(ChildStopped);
    await t.end();
    expect(await gone(warm.pid)).toBe(true);
  });

  test('a call answered in time never misses its deadline afterwards', async () => {
    const clock = fixedClock();
    const t = thread({ clock });
    const reply = await t.call(speak('quick'));
    await clock.advance(61_000);
    expect(alive(reply.pid)).toBe(true);
    expect((await t.call(speak('quick again'))).pid).toBe(reply.pid);
    await t.end();
  });

  test('three misses in a row restart the whole host; an answered call in between starts the count again', async () => {
    const clock = fixedClock();
    const host = hostOf({ clock });
    const survivor = open(host);
    const warm = await survivor.call({ kind: 'load' });
    const miss = async (): Promise<void> => {
      const waiting = failureOf(open(host).call(speak('HANG')));
      await Bun.sleep(50);
      await clock.advance(61_000);
      await waiting;
    };
    await miss();
    await miss();
    await survivor.call(speak('fine'));
    await miss();
    await miss();
    expect(alive(warm.pid)).toBe(true);
    const stops: (string | undefined)[] = [];
    survivor.onEnd(stopped => void stops.push(stopped));
    await miss();
    expect(MAX_REAL_TIME_MISSES).toBe(3);
    expect(stops).toEqual(['it did not answer in 60 seconds, three times in a row']);
    expect(await gone(warm.pid)).toBe(true);
    expect((await open(host).call(speak('new host'))).pid).not.toBe(warm.pid);
    await host.terminate();
  });

  test('a stuck bulk call ends only that call: the host and its engines are not counted as missing', async () => {
    const clock = fixedClock();
    const host = hostOf({ clock });
    const channel = open(host);
    const warm = await channel.call({ kind: 'load' });
    // The fake host has no bulk lane, so a bulk call never answers.
    const hashing = failureOf(host.bulk.hash({ dir: '/nowhere', name: 'x', bytes: 1, sha256: 'a'.repeat(64) }));
    await Bun.sleep(50);
    await clock.advance(901_000);
    expect((await hashing).message).toMatch(/did not answer in 900 seconds/u);
    expect(alive(warm.pid)).toBe(true);
    expect((await channel.call(speak('still'))).pid).toBe(warm.pid);
    await host.terminate();
  });

  test('an idle host ends by itself after its idle time, and a new use starts another', async () => {
    const clock = fixedClock();
    const host = hostOf({ clock, idleMs: 5_000 });
    const channel = open(host);
    const first = await channel.call(speak('hi'));
    await channel.terminate();
    await clock.advance(4_000);
    expect(alive(first.pid)).toBe(true);
    await clock.advance(1_500);
    expect(await gone(first.pid)).toBe(true);
    expect((await open(host).call(speak('again'))).pid).not.toBe(first.pid);
    await host.terminate();
  });

  test('a host whose last engine left for want of use ends at once, and not before the last one', async () => {
    const host = hostOf({ clock: fixedClock(), idleMs: 5_000 });
    const a = open(host, 'reply');
    const b = open(host, 'speech');
    const { pid } = await a.call(speak('one'));
    await a.terminate('idle');
    expect((await b.call(speak('two'))).pid).toBe(pid);
    await b.terminate('idle');
    expect(await gone(pid)).toBe(true);
    await host.terminate();
  });

  test('a host whose last engine left after the proof of an Install ends at once: the first call finds a new one', async () => {
    const host = hostOf({ clock: fixedClock(), idleMs: 5_000 });
    const proof = open(host);
    const { pid } = await proof.call(speak('one'));
    await proof.terminate('tested');
    expect(await gone(pid)).toBe(true);
    expect((await open(host).call(speak('the first call'))).pid).not.toBe(pid);
    await host.terminate();
  });

  test('two proofs that overlap: the host stays for the second, and ends with it', async () => {
    const host = hostOf({ clock: fixedClock(), idleMs: 5_000 });
    const hearing = open(host, 'speech');
    const { pid } = await hearing.call(speak('one'));
    const speaking = open(host, 'reply');
    await hearing.terminate('tested');
    expect((await speaking.call(speak('two'))).pid).toBe(pid);
    await speaking.terminate('tested');
    expect(await gone(pid)).toBe(true);
    await host.terminate();
  });

  test.each(['idle', 'tested', 'pick'] as const)(
    'an engine opened in the very moment the last one leaves (%s) is answered, by a new host',
    async why => {
      const host = hostOf({ clock: fixedClock(), idleMs: 5_000 });
      const first = open(host);
      const { pid } = await first.call(speak('hi'));
      let heard: (stopped?: string) => void = () => undefined;
      const stopped = new Promise<string | undefined>(resolve => {
        heard = resolve;
      });
      first.onEnd(reason => heard(reason));
      await first.terminate(why);
      const next = await open(host).call(speak('again'));
      expect(next.pid).not.toBe(pid);
      // Ended on purpose: the engine is told no reason, so it counts no stop.
      expect(await stopped).toBeUndefined();
      expect(alive(pid)).toBe(false);
      await host.terminate();
    },
  );

  test.each(['before hearing is asked for', 'while the voice is leaving'])(
    'after a fresh pick, hearing needs the room of a voice that only rests: the first sound comes %s, and its codec does not keep the used program',
    async when => {
      const GB = 1e9;
      const clock = fixedClock();
      const host = hostOf({ clock, idleMs: 5_000 });
      const resting = open(host, 'reply');
      const { pid: used } = await resting.call(speak('of the last call'));
      const small = open(host, 'google');
      let read = { bytes: 2.6 * GB, held: 0 };
      const keeper = new RoomKeeper({
        clock,
        hostPid: () => host.pid,
        programs: staying => host.programs(staying),
        settled: async () => await host.settled(),
        // What the used program holds is only free once it is gone, whatever has left it.
        room: async pid => ({
          cores: 1,
          hard: true,
          ...(pid === used ? read : { bytes: 2.6 * GB }),
        }),
        end: () => undefined,
        streams: () => 1,
        giveWay: async () => {
          const left = resting.terminate('pick');
          if (when === 'while the voice is leaving') firstSound();
          await left;
          return true;
        },
        log: { info: () => undefined },
      });
      // The last call heard with the small Google.
      (await keeper.take('google-small'))();
      await small.call(speak('of the last call'));
      read = { bytes: 1.7 * GB, held: 0.9 * GB };
      let codecIn: number | undefined;
      const codec = codecOverThread(
        () => {
          const channel = host.channel<Call, Reply>('opus', 'sound codec');
          return {
            call: async () => {
              codecIn = (await channel.call(speak('a unit'))).pid;
              return { id: 1, ok: true, kind: 'opus.decode', samples: new Uint8Array(0) };
            },
            terminate: async () => await channel.terminate(),
            onEnd: () => undefined,
          } as OpusThread;
        },
        'clean',
        async () => await keeper.hearingAnswered(),
      );
      let heard: Promise<unknown> | undefined;
      const firstSound = (): void => {
        heard = codec.decode([Uint8Array.of(1)]);
      };
      // The larger one was picked: the small one is still on its way out when the call opens.
      const old = small.terminate('pick');
      keeper.opens(0);
      if (when === 'before hearing is asked for') firstSound();
      await old;
      await Bun.sleep(20);
      expect(codecIn).toBeUndefined();
      const loaded = await keeper.take('google');
      const hearing = await open(host, 'google').call(speak('hearing'));
      loaded();
      await heard;
      expect(alive(used)).toBe(false);
      expect(hearing.pid).not.toBe(used);
      expect(codecIn).toBe(hearing.pid);
      codec.close();
      await host.terminate();
    },
  );

  test('hearing was let in and its host is only being placed: the first sound does not wait, and one host serves both', async () => {
    const clock = fixedClock();
    const placed = Promise.withResolvers<string | undefined>();
    const host = hostOf({ clock, place: async () => await placed.promise });
    const keeper = new RoomKeeper({
      clock,
      hostPid: () => host.pid,
      programs: staying => host.programs(staying),
      settled: async () => await host.settled(),
      room: async () => ({ bytes: 9e9, cores: 1, hard: true }),
      end: () => undefined,
      streams: () => 1,
      log: { info: () => undefined },
    });
    const loaded = await keeper.take('google');
    const hearing = open(host, 'google').call(speak('hearing'));
    let may = false;
    const codec = keeper.hearingAnswered().then(async () => {
      may = true;
      return await host.channel<Call, Reply>('opus', 'sound codec').call(speak('a unit'));
    });
    await Bun.sleep(20);
    expect(host.pid).toBeUndefined();
    expect(may).toBe(true);
    placed.resolve(undefined);
    expect((await codec).pid).toBe((await hearing).pid);
    loaded();
    await host.terminate();
  });

  test('the host never comes: the codec is told so in time and nothing hangs, and the next one waits for hearing again', async () => {
    const clock = fixedClock();
    const late: string[] = [];
    const placed = Promise.withResolvers<string | undefined>();
    const host = hostOf({ clock, place: async () => await placed.promise });
    const keeper = new RoomKeeper({
      clock,
      hostPid: () => host.pid,
      programs: staying => host.programs(staying),
      settled: async () => await host.settled(),
      room: async () => ({ bytes: 9e9, cores: 1, hard: true }),
      end: () => undefined,
      streams: () => 1,
      log: { info: event => void late.push(event) },
    });
    const loaded = await keeper.take('google');
    // As the engine does it: the promise is given back when the load is over, whichever way it ended.
    const hearing = failureOf(open(host, 'google').call(speak('hearing'))).finally(loaded);
    await keeper.hearingAnswered();
    const codec = failureOf(host.channel<Call, Reply>('opus', 'sound codec').call(speak('a unit')));
    await clock.advance(20_000);
    expect((await codec).message).toContain('this computer did not make its place ready in time');
    expect((await hearing).message).toContain('this computer did not make its place ready in time');
    expect(late).toEqual([]);

    let may = false;
    const next = keeper.hearingAnswered().then(() => {
      may = true;
    });
    await Bun.sleep(20);
    expect(may).toBe(false);
    // First for the host that is given up on to be gone, ten seconds at most, then for hearing.
    await clock.advance(10_000);
    await Bun.sleep(20);
    expect(may).toBe(false);
    await clock.advance(5_000);
    await next;
    expect(late).toEqual(['voice.room.hearing_late']);
    placed.resolve(undefined);
    await host.terminate();
  });

  test.each(['install', 'removed', 'stuck'] as const)(
    'a last engine let go for another reason (%s) leaves the host its idle time',
    async why => {
      const clock = fixedClock();
      const host = hostOf({ clock, idleMs: 5_000 });
      const first = open(host);
      const { pid } = await first.call(speak('hi'));
      await first.terminate(why);
      await clock.advance(3_000);
      expect((await open(host, 'speech').call(speak('next'))).pid).toBe(pid);
      await host.terminate();
    },
  );

  describe('a use while the host before is still ending', () => {
    /** A host that went idle and was asked to end, but does not go until `release` (its SIGKILL is held too); every later host stops at once. */
    const leaving = async (failNext = false) => {
      const clock = fixedClock();
      const started: number[] = [];
      const kills: (() => void)[] = [];
      let held = true;
      const slow: typeof spawns = {
        ...spawns,
        start: (program, args, options) => {
          if (failNext && started.length === 1) {
            failNext = false;
            throw new Error('spawn: no more processes');
          }
          const child = spawns.start(program, args, options);
          started.push(child.pid);
          const isFirst = started.length === 1;
          return new Proxy(child, {
            get: (target, key) => {
              if (key === 'kill')
                return (signal?: 'SIGTERM' | 'SIGKILL') => {
                  if (isFirst && held) kills.push(() => target.kill(signal));
                  else target.kill(signal);
                };
              const value = Reflect.get(target, key) as unknown;
              return typeof value === 'function' ? (value as () => unknown).bind(target) : value;
            },
          }) as ChildHandle;
        },
      };
      const host = hostOf({ clock, idleMs: 5_000, spawn: slow });
      const first = open(host);
      const { pid } = await first.call(speak('hi'));
      await first.terminate();
      await clock.advance(5_500);
      expect(kills).toHaveLength(1);
      expect(alive(pid)).toBe(true);
      const release = (): void => {
        held = false;
        for (const kill of kills.splice(0)) kill();
      };
      return { host, clock, started, old: pid, release };
    };
    test('is taken, not told "it stopped", and runs on a new host started only when the old one is really gone', async () => {
      const { host, clock, started, old, release } = await leaving();
      const pending = open(host).call(speak('again'));
      // Past the kill at the end of the grace: asked to die is not gone.
      await clock.advance(3_000);
      await Bun.sleep(100);
      expect(started).toEqual([old]);
      release();
      const { pid } = await pending;
      expect(alive(old)).toBe(false);
      expect(started).toEqual([old, pid]);
      await host.terminate();
      expect(await gone(pid)).toBe(true);
    });

    test('and who asks for its memory waits until it is gone, also when a new host waits already; with none on its way out nobody waits', async () => {
      const { host, old, release } = await leaving();
      let free = 0;
      const first = host.settled().then(() => {
        free += 1;
      });
      const pending = open(host).call(speak('again'));
      const second = host.settled().then(() => {
        free += 1;
      });
      await Bun.sleep(50);
      expect(free).toBe(0);
      release();
      await Promise.all([first, second]);
      expect(alive(old)).toBe(false);
      const { pid } = await pending;
      await host.settled();
      expect(alive(pid)).toBe(true);
      await host.terminate();
      await host.settled();
    });

    test('and who asks for its memory waits 10 s at most', async () => {
      const { host, clock, old, release } = await leaving();
      const asked = host.settled();
      await clock.advance(10_500);
      expect(await asked).toEqual({ downloading: false });
      expect(alive(old)).toBe(true);
      release();
      await host.terminate();
    });

    test('bulk work waits the same way', async () => {
      const { host, started, old, release } = await leaving();
      const pending = failureOf(host.bulk.hash({ dir: '/x', name: 'y', bytes: 1, sha256: 'z' }));
      await Bun.sleep(100);
      expect(started).toEqual([old]);
      release();
      for (let tries = 0; tries < 100 && started.length < 2; tries += 1) await Bun.sleep(20);
      expect(started).toHaveLength(2);
      expect(alive(old)).toBe(false);
      await host.terminate();
      expect(await pending).toBeInstanceOf(ChildStopped);
    });

    test('is told after 10 s when the old one will not go; the next use waits for it again', async () => {
      const { host, clock, started, old, release } = await leaving();
      const pending = failureOf(open(host).call(speak('again')));
      await clock.advance(10_500);
      const failure = await pending;
      expect(failure).toBeInstanceOf(ChildStopped);
      const next = open(host).call(speak('later'));
      await Bun.sleep(100);
      expect(started).toEqual([old]);
      release();
      expect((await next).pid).not.toBe(old);
      expect(started).toHaveLength(2);
      await host.terminate();
    });

    test('is told when the new host cannot be started after the wait; the use after that starts one', async () => {
      const { host, started, old, release } = await leaving(true);
      const pending = failureOf(open(host).call(speak('again')));
      release();
      expect(await pending).toBeInstanceOf(ChildStopped);
      expect(started).toEqual([old]);
      const { pid } = await open(host).call(speak('later'));
      expect(started).toEqual([old, pid]);
      await host.terminate();
    });

    test('and a daemon that stops then waits for the old one, and starts no other', async () => {
      const { host, started, old, release } = await leaving();
      const pending = failureOf(open(host).call(speak('again')));
      let ended = false;
      const ending = host.terminate().then(() => {
        ended = true;
      });
      expect(await pending).toBeInstanceOf(ChildStopped);
      // Work that comes after the stop began (an install cleaning up behind itself) is told so, and starts nothing.
      expect(() => open(host)).toThrow(ChildStopped);
      const late = host.bulk.hash({ dir: '/x', name: 'y', bytes: 1, sha256: 'z' });
      expect(await failureOf(late)).toBeInstanceOf(ChildStopped);
      await Bun.sleep(100);
      expect(ended).toBe(false);
      release();
      await ending;
      await Bun.sleep(100);
      expect(alive(old)).toBe(false);
      expect(started).toEqual([old]);
    });
  });

  test('a use inside the idle time keeps the host, and the timer starts again when it is over', async () => {
    const clock = fixedClock();
    const host = hostOf({ clock, idleMs: 5_000 });
    const first = open(host);
    const warm = await first.call(speak('hi'));
    await first.terminate();
    await clock.advance(3_000);
    const second = open(host);
    expect((await second.call(speak('busy'))).pid).toBe(warm.pid);
    await clock.advance(10_000);
    expect(alive(warm.pid)).toBe(true);
    await second.terminate();
    await clock.advance(5_500);
    expect(await gone(warm.pid)).toBe(true);
    await host.terminate();
  });

  test('a host slow to stop (its SIGTERM held) takes no new call from the moment it is asked to end', async () => {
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
        }) as ChildHandle;
      },
    };
    const t = thread({ spawn: slow });
    const warm = await t.call({ kind: 'load' });
    const sent = writes.length;
    const ending = t.host.terminate();
    await Bun.sleep(20);
    expect(signals).toEqual(['SIGTERM']);
    await expect(t.call(speak('late'))).rejects.toBeInstanceOf(ChildStopped);
    expect(writes.length).toBe(sent);
    held?.();
    await ending;
    expect(await gone(warm.pid)).toBe(true);
  });

  test('a host that ignores its SIGTERM is killed when its grace is over', async () => {
    const clock = fixedClock();
    const signals: string[] = [];
    const stubborn: typeof spawns = {
      ...spawns,
      start: (program, args, options) => {
        const child = spawns.start(program, args, options);
        return new Proxy(child, {
          get: (target, key) => {
            if (key === 'kill')
              return (signal?: string) => {
                signals.push(signal ?? 'SIGTERM');
                if (signal !== 'SIGTERM') target.kill(signal);
              };
            const value = Reflect.get(target, key) as unknown;
            return typeof value === 'function' ? (value as () => unknown).bind(target) : value;
          },
        }) as ChildHandle;
      },
    };
    const t = thread({ spawn: stubborn, clock });
    const warm = await t.call({ kind: 'load' });
    const ending = t.host.terminate();
    await Bun.sleep(20);
    await clock.advance(2_500);
    await ending;
    expect(signals).toEqual(['SIGTERM', 'SIGKILL']);
    expect(await gone(warm.pid)).toBe(true);
  });
});

describe('what a host prints', () => {
  const logged = () => {
    const lines: { message: string; fields: Record<string, unknown> | undefined }[] = [];
    const log: DiagnosticLog = {
      info: (message, fields) => void lines.push({ message, fields: fields as Record<string, unknown> | undefined }),
    };
    return { lines, log };
  };

  test('a library printing partial lines, binary junk and floods does not hurt it: every frame arrives intact, and the log is told how much, never what', async () => {
    const { lines, log } = logged();
    const t = thread({ log });
    const warm = await t.call({ kind: 'load' });
    for (let round = 0; round < 3; round += 1) {
      const reply = await t.call(speak('NOISE'));
      expect(reply.pid).toBe(warm.pid);
      expect(reply.samples.every(sample => sample === 0.25)).toBe(true);
    }
    await t.end();
    const printed = lines.filter(line => line.message.startsWith('voice host printed'));
    expect(printed.map(line => line.fields?.stream).sort()).toEqual(['stderr', 'stdout']);
    for (const line of printed) {
      expect(Object.keys(line.fields ?? {}).sort()).toEqual(['bytes', 'lines', 'pid', 'stream']);
      expect(Number(line.fields?.bytes)).toBeGreaterThan(0);
    }
    expect(JSON.stringify(lines)).not.toMatch(/graph was optimised|libmediapipe|noise line/u);
  });

  test('a private sentence a host prints on stderr leaves no trace in the log', async () => {
    const { lines, log } = logged();
    const t = thread({ log });
    const sentence = 'the quiet river remembers my bank password';
    await t.call(speak(`PRIVATE ${sentence}`));
    await t.end();
    await Bun.sleep(100);
    expect(JSON.stringify(lines)).not.toMatch(/quiet river|password/u);
    expect(lines.some(line => line.fields?.stream === 'stderr' && Number(line.fields.bytes) > sentence.length)).toBe(
      true,
    );
  });

  test('a host that printed nothing says nothing about it, and without a log what it printed is read and dropped', async () => {
    const quiet = logged();
    const a = thread({ log: quiet.log });
    await a.call(speak('quiet'));
    await a.end();
    const noLog = thread();
    await noLog.call(speak('NOISE'));
    await noLog.end();
    expect(quiet.lines.filter(line => line.message.startsWith('voice host printed'))).toEqual([]);
  });

  type Line = ReturnType<typeof logged>['lines'][number];
  /** What was said of engines and hosts, once there are `count` such lines (a host's end is said only when its process is gone). */
  const hostLines = async (lines: readonly Line[], count: number): Promise<Line[]> => {
    const said = (): Line[] => lines.filter(line => line.message.startsWith('voice.host.'));
    for (let tries = 0; tries < 100 && said().length < count; tries += 1) await Bun.sleep(20);
    return said();
  };

  test('each engine that is let go is one line (which, why, how long, how many are left), and so is the host that ends for want of any', async () => {
    const { lines, log } = logged();
    const clock = fixedClock();
    const host = hostOf({ log, clock, idleMs: 5_000 });
    const a = open(host, 'reply');
    const b = open(host, 'speech');
    const first = await a.call(speak('one'));
    await b.call(speak('two'));
    await clock.advance(3_000);
    await a.terminate('idle');
    await a.terminate('removed');
    await clock.advance(1_500);
    await b.terminate();
    await clock.advance(5_000);
    expect(await gone(first.pid)).toBe(true);
    expect(await hostLines(lines, 3)).toEqual([
      {
        message: 'voice.host.let_go',
        fields: { engine: 'reply voice', program: 'reply', reason: 'idle', seconds: 3, open: 1 },
      },
      {
        message: 'voice.host.let_go',
        fields: { engine: 'speech engine', program: 'speech', reason: 'closed', seconds: 4.5, open: 0 },
      },
      { message: 'voice.host.ended', fields: { reason: 'idle', seconds: 9.5 } },
    ]);
  });

  test('an engine whose host crashed, and one still open when the daemon stops, are said with that reason', async () => {
    const { lines, log } = logged();
    const host = hostOf({ log });
    await failureOf(open(host, 'reply').call(speak('SEGV')));
    await open(host, 'speech').call(speak('hi'));
    await host.terminate();
    const said = await hostLines(lines, 4);
    expect(said.map(line => [line.message, line.fields?.engine, line.fields?.reason])).toEqual([
      ['voice.host.let_go', 'reply voice', 'it crashed (SIGSEGV)'],
      ['voice.host.ended', undefined, 'it crashed (SIGSEGV)'],
      ['voice.host.let_go', 'speech engine', 'stopping'],
      ['voice.host.ended', undefined, 'stopping'],
    ]);
  });

  test('a host that is given up is said to have ended only when its process is gone', async () => {
    const seen: { readonly message: string; readonly alive: boolean }[] = [];
    let pid = 0;
    const kills: (() => void)[] = [];
    // Its kill is held back: the process outlives the moment it is given up.
    const slow: typeof spawns = {
      ...spawns,
      start: (program, args, options) => {
        const child = spawns.start(program, args, options);
        return new Proxy(child, {
          get: (target, key) => {
            if (key === 'kill') return (signal?: string) => void kills.push(() => target.kill(signal));
            const value = Reflect.get(target, key) as unknown;
            return typeof value === 'function' ? (value as () => unknown).bind(target) : value;
          },
        }) as ChildHandle;
      },
    };
    const log: DiagnosticLog = { info: message => void seen.push({ message, alive: alive(pid) }) };
    const t = thread({ log, spawn: slow });
    pid = (await t.call({ kind: 'load' })).pid;
    await failureOf(t.call(speak('BADFRAME')));
    await Bun.sleep(50);
    expect(seen).toEqual([{ message: 'voice.host.let_go', alive: true }]);
    for (const kill of kills) kill();
    expect(await gone(pid)).toBe(true);
    for (let tries = 0; tries < 100 && seen.length < 2; tries += 1) await Bun.sleep(20);
    expect(seen).toEqual([
      { message: 'voice.host.let_go', alive: true },
      { message: 'voice.host.ended', alive: false },
    ]);
  });

  test('a worker that ended by itself is said in fixed words, never in the ones the host sent', async () => {
    const { lines, log } = logged();
    const host = hostOf({ log });
    const failure = await failureOf(open(host).call(speak('ENDCHANNEL')));
    expect(failure.message).toContain('(fake)');
    await host.terminate();
    const said = await hostLines(lines, 2);
    expect(said[0]?.fields?.reason).toBe('its worker stopped');
    expect(JSON.stringify(said)).not.toContain('(fake)');
  });
});

describe('the real voice host', () => {
  test('answers an open and a call for an engine in its own words, and prints nothing on stdout', async () => {
    const host = new VoiceHost({ spawn: spawns, clock: fixedClock(), command: voiceHostCommand() });
    const channel = host.channel<Call, Reply>('speech', 'speech engine');
    const failure = await failureOf(channel.call({ kind: 'probe', addon: '/nowhere/sherpa.node' } as Call));
    expect(failure.message).toBeTruthy();
    await channel.terminate();
    await host.terminate();
  });

  test('run from source the daemon’s own runtime runs the module; compiled, its --plugin-child mode runs the embedded program', () => {
    expect(voiceHostCommand()).toEqual({
      program: process.execPath,
      args: [fileURLToPath(new URL('../../../daemon/worker/voice-host.ts', import.meta.url))],
    });
    expect(voiceHostCommand('file:///$bunfs/root/fyd.js')).toEqual({
      program: process.execPath,
      args: ['--plugin-child', 'voice-host'],
    });
  });
});

describe('a host whose own handles misbehave', () => {
  const wrapped = (replace: Record<string, unknown>): typeof spawns => ({
    ...spawns,
    start: (program, args, options) => {
      const child = spawns.start(program, args, options);
      return new Proxy(child, {
        get: (target, key) => {
          if (typeof key === 'string' && key in replace) return replace[key];
          const value = Reflect.get(target, key) as unknown;
          return typeof value === 'function' ? (value as () => unknown).bind(target) : value;
        },
      }) as ChildHandle;
    },
  });

  test('a stdout that cannot be read is only a diagnostic lost: the host still answers', async () => {
    const broken = {
      [Symbol.asyncIterator]: () => ({
        next: () => Promise.reject(new Error('stream destroyed')),
      }),
    };
    const t = thread({ spawn: wrapped({ stdout: broken }) });
    expect((await t.call(speak('hello'))).samples.length).toBe(160);
    await t.end();
  });

  test('an exit that cannot be learned still ends the calls that wait, with a plain sentence', async () => {
    const spawnedPids: number[] = [];
    const t = thread({
      spawn: {
        start: (program, args, options) => {
          const child = spawns.start(program, args, options);
          spawnedPids.push(child.pid);
          return new Proxy(child, {
            get: (target, key) => {
              if (key === 'exited') return Promise.reject(new Error('wait failed'));
              const value = Reflect.get(target, key) as unknown;
              return typeof value === 'function' ? (value as () => unknown).bind(target) : value;
            },
          }) as ChildHandle;
        },
      },
    });
    await t.call(speak('warm'));
    const failure = await failureOf(t.call(speak('SEGV')));
    expect(failure.message).toBe('The reply voice stopped: it stopped unexpectedly.');
    for (const pid of spawnedPids) expect(await gone(pid)).toBe(true);
  });
});

describe('a host and its memory', () => {
  test('one the system ended is told before the call that waited is, so an open call can say why', async () => {
    const order: string[] = [];
    const host = hostOf({ ranOut: () => void order.push('ran out') });
    const channel = open(host);
    channel.onEnd(() => void order.push('the engine'));
    await failureOf(channel.call(speak('OOMKILL'))).then(() => order.push('the call'));
    expect(order).toEqual(['ran out', 'the engine', 'the call']);
  });

  test('a listener that fails keeps neither the others from hearing the end nor the host from going', async () => {
    const host = hostOf({});
    const channel = open(host);
    const heard: string[] = [];
    channel.onEnd(() => {
      throw new Error('a listener');
    });
    channel.onEnd(reason => void heard.push(reason ?? 'none'));
    const { pid } = await channel.call(speak('one'));
    await failureOf(channel.call(speak('SEGV')));
    expect(heard).toHaveLength(1);
    expect(await gone(pid)).toBe(true);
    const next = await open(host).call(speak('two'));
    expect(next.pid).not.toBe(pid);
    await host.terminate();
  });

  test('one the system ended for memory is counted, one that crashed or was let go is not; the next use starts another', async () => {
    let ranOut = 0;
    const host = hostOf({
      ranOut: () => {
        ranOut += 1;
      },
    });
    expect(host.pid).toBeUndefined();
    const first = await open(host).call(speak('one'));
    expect(host.pid).toBe(first.pid);
    await failureOf(open(host).call(speak('SEGV')));
    expect([ranOut, host.pid]).toEqual([0, undefined]);
    await failureOf(open(host).call(speak('OOMKILL')));
    expect(ranOut).toBe(1);
    const third = await open(host).call(speak('three'));
    // Nobody looks at a host that is on its way out: one ending must not be counted twice.
    const going = host.letGo(false);
    expect(host.pid).toBeUndefined();
    // Pressed again in that very moment: it waits for a new host and is not told "it stopped".
    const at = open(host).call(speak('at once'));
    await going;
    expect(await gone(third.pid)).toBe(true);
    const fourth = await at;
    expect([ranOut, host.pid]).toEqual([1, fourth.pid]);
    expect(fourth.pid).not.toBe(third.pid);
    await host.terminate();
    expect(await gone(fourth.pid)).toBe(true);
  });
});

describe('the place of a host', () => {
  const told = (slice: () => string | undefined) => {
    const starts: (string | undefined)[] = [];
    return {
      starts,
      spawn: {
        // The slice is the kernel's to honour; here it is written down and the child starts as any.
        start: (program: string, args: readonly string[], options?: { readonly slice?: string }) => {
          const { slice: asked, ...rest } = options ?? {};
          starts.push(asked);
          return spawns.start(program, args, rest);
        },
      },
      place: async () => slice(),
    };
  };

  test('is asked before each start, and the child is started in it', async () => {
    let slice: string | undefined = 'ferretry_fleet-voice.slice';
    const { starts, spawn, place } = told(() => slice);
    const host = hostOf({ spawn, place });
    const first = open(host);
    const one = await first.call(speak('one'));
    await expect(first.call(speak('SEGV now'))).rejects.toBeInstanceOf(ChildStopped);
    slice = undefined;
    const two = await open(host).call(speak('two'));
    expect(two.pid).not.toBe(one.pid);
    expect(starts).toEqual(['ferretry_fleet-voice.slice', undefined]);
    await host.terminate();
    expect(await gone(two.pid)).toBe(true);
  });

  test('that is refused starts nothing, and what waited is told the sentence; the next use asks again', async () => {
    let refused = true;
    const { starts, spawn } = told(() => undefined);
    const host = hostOf({
      spawn,
      place: async () => {
        if (refused) throw new Error('limits are switched on in limits.yaml but cannot be applied: no user manager');
        return undefined;
      },
    });
    const why = await failureOf(open(host).call(speak('one')));
    expect(why).toBeInstanceOf(ChildStopped);
    expect(why.message).toContain('limits are switched on in limits.yaml but cannot be applied: no user manager');
    expect(starts).toEqual([]);
    refused = false;
    const reply = await open(host).call(speak('three'));
    expect(reply.samples.length).toBe(160);
    await host.terminate();
    expect(await gone(reply.pid)).toBe(true);
  });

  test('that never gets ready is given up after its own time, in its own words, and starts nothing when it comes after all', async () => {
    const { starts, spawn } = told(() => undefined);
    const clock = fixedClock();
    const late = Promise.withResolvers<string | undefined>();
    const host = hostOf({ spawn, clock, place: async () => await late.promise });
    let answered = false;
    const waiting = failureOf(open(host).call(speak('one'))).finally(() => (answered = true));
    await Bun.sleep(5);
    await clock.advance(19_000);
    await Bun.sleep(5);
    expect(answered).toBe(false);
    await clock.advance(1_000);
    expect((await waiting).message).toBe(
      'The reply voice stopped: this computer did not make its place ready in time.',
    );
    late.resolve('ferretry_fleet-voice.slice');
    await Bun.sleep(5);
    expect(starts).toEqual([]);
  });

  test('that comes after the host was ended starts nothing', async () => {
    const { starts, spawn } = told(() => undefined);
    const late = Promise.withResolvers<string | undefined>();
    const host = hostOf({ spawn, place: async () => await late.promise });
    const waiting = failureOf(open(host).call(speak('one')));
    const ended = host.terminate();
    late.resolve('ferretry_fleet-voice.slice');
    await ended;
    expect(await waiting).toBeInstanceOf(ChildStopped);
    expect(starts).toEqual([]);
  });
});
