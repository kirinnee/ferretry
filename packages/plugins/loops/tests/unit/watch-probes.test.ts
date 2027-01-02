import { describe, expect, test } from 'bun:test';
import type { ChildHandle, SpawnOptions, SpawnPort } from '@ferretry/kernel/contract';
import { err, ok } from '@ferretry/std';
import { approvedWatch, bindingDigest, specDigest } from '../../daemon/lib/watch/approval.ts';
import { type GithubReader, httpArgv, lastNumber } from '../../daemon/lib/watch/probes.ts';
import { clipTail } from '../../daemon/lib/watch/clip.ts';
import { MAX_OBSERVATION_TEXT, WatchSpecSchema } from '../../contract/index.ts';
import { approve, commandSpec, folderRoot, LEAD, probeRunner } from '../support/watch-probe-rig.ts';
import { spec } from '../support/watch-rig.ts';

interface Call {
  readonly program: string;
  readonly args: readonly string[];
  readonly options: SpawnOptions | undefined;
}

const streamOf = (text: string): ReadableStream<Uint8Array> =>
  new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });

/** A child that has already finished with this exit code and output. */
const finished = (result: { exitCode?: number; stdout?: string; stderr?: string }): ChildHandle => ({
  pid: 1,
  stdout: streamOf(result.stdout ?? 'ok'),
  stderr: streamOf(result.stderr ?? ''),
  write: () => undefined,
  kill: () => undefined,
  exited: Promise.resolve(result.exitCode ?? 0),
  pipes: [],
  closePipes: () => undefined,
});

const portOf = (make: (call: Call) => ChildHandle) => {
  const calls: Call[] = [];
  const port: SpawnPort = {
    run: async () => {
      throw new Error('a probe streams its output: it never uses run');
    },
    runBytes: async () => {
      throw new Error('not used');
    },
    start: (program, args, options) => {
      const call = { program, args, options };
      calls.push(call);
      return make(call);
    },
  };
  return { port, calls };
};

const recorder = (result: { exitCode?: number; stdout?: string; stderr?: string } = {}) =>
  portOf(() => finished(result));

/** A clock whose timers fire when the test says so. */
const handClock = () => {
  const timers: { at: number; fn: () => void; live: boolean }[] = [];
  let now = 0;
  return {
    clock: {
      after: (delay: unknown, fn: () => void) => {
        const timer = { at: now + Number(delay), fn, live: true };
        timers.push(timer);
        return () => {
          timer.live = false;
        };
      },
    },
    advance: (ms: number) => {
      now += ms;
      for (const timer of timers) if (timer.live && timer.at <= now) (timer.live = false), timer.fn();
    },
  };
};

/** A child that runs until it is killed, then ends with 128 + the signal, as the kernel reports it. */
const hanging = () => {
  const killed: string[] = [];
  const ended = Promise.withResolvers<number>();
  let close: () => void = () => undefined;
  const handle: ChildHandle = {
    ...finished({}),
    stdout: new ReadableStream<Uint8Array>({
      start: controller => {
        close = () => controller.close();
      },
    }),
    kill: name => {
      killed.push(name ?? 'SIGTERM');
      close();
      ended.resolve(name === 'SIGKILL' ? 137 : 143);
    },
    exited: ended.promise,
  };
  return { handle, killed };
};
const signal = new AbortController().signal;

describe('approval is the only door (rule 1)', () => {
  test('a row is approved only while active and only for the digest it holds now', () => {
    const watch = spec();
    const binding = { spec: watch, lead: LEAD, folder: '/w', startedAt: 1, generation: 1 };
    const row = { task: 'F1', state: 'active', ...binding, approvedDigest: bindingDigest(binding) };
    expect(approvedWatch(row)).toBeDefined();
    expect(approvedWatch({ ...row, approvedDigest: null })).toBeUndefined();
    expect(approvedWatch({ ...row, state: 'stopped' })).toBeUndefined();
    expect(approvedWatch({ ...row, spec: spec({ everySec: 90 }) })).toBeUndefined();
    // The same command under another lead, another folder or another start is another thing to approve.
    expect(approvedWatch({ ...row, lead: 'another-lead' })).toBeUndefined();
    expect(approvedWatch({ ...row, folder: '/elsewhere' })).toBeUndefined();
    expect(approvedWatch({ ...row, folder: undefined })).toBeUndefined();
    expect(approvedWatch({ ...row, startedAt: 2 })).toBeUndefined();
    expect(approvedWatch({ ...row, generation: 2 })).toBeUndefined();
    // An approval stored before the binding digest existed (the spec alone) stands until its watch stops.
    expect(approvedWatch({ ...row, approvedDigest: specDigest(watch) })).toBeDefined();
  });
});

describe('a command probe runs as the lead, sealed and bounded (rules 2-4)', () => {
  test('it is placed in the lead slice, spawned sealed, in the lead folder, with the timeout and a byte cap', async () => {
    const r = recorder({ stdout: 'fine', stderr: '' });
    const placed: string[][] = [];
    const run = probeRunner({
      spawn: r.port,
      folder: '/work/lead',
      place: async (ferret, command) => {
        expect(ferret).toBe(LEAD);
        placed.push([...command]);
        return ok(['env', 'XDG_RUNTIME_DIR=/run/user/1', ...command]);
      },
    });
    const got = await run.run(approve(commandSpec('tail -n 5 app.log', 7)), signal);
    expect(placed).toEqual([['sh', '-c', 'tail -n 5 app.log']]);
    expect(r.calls).toHaveLength(1);
    const call = r.calls[0]!;
    expect(call.program).toBe('env');
    expect(call.options?.sealed).toBe(true);
    expect(call.options?.forFerret).toBe(LEAD);
    expect(call.options?.cwd as string).toBe('/work/lead');
    // the child leads its own group, and the deadline is ours (it is killed by the clock, not by a byte cap)
    expect(call.options?.ownGroup).toBe(true);
    expect(call.options?.timeout).toBeUndefined();
    // the spec can never hand the child an environment or stdin: the one name in it says whose a start in it is
    expect(call.options?.env).toEqual({ FY_TERMINAL: 'its/fy-lead' });
    expect(call.options?.stdin).toBeUndefined();
    expect(got.observation.status).toBe('ok');
    expect(got.observation.exitCode).toBe(0);
  });

  test('a check the lead chose alone has no name a start could go by, only the lead’s id and a closed GitHub', async () => {
    const r = recorder({ stdout: '', stderr: '' });
    const run = probeRunner({ spawn: r.port, folder: '/w' });
    await run.run({ ...approve(commandSpec('true')), alone: true }, signal);
    expect(r.calls.map(call => call.options?.env)).toEqual([
      { FY_SESSION_ID: 'fy-lead', GH_CONFIG_DIR: '/dev/null/closed' },
    ]);
  });

  test('a placement that refuses means the probe does not start, and the check is a failed probe', async () => {
    const r = recorder();
    const run = probeRunner({ spawn: r.port, folder: '/w', place: async () => err('limits cannot be applied') });
    const got = await run.run(approve(commandSpec('true')), signal);
    expect(r.calls).toEqual([]);
    expect(got.observation.status).toBe('error');
  });

  test('a lead folder the fence refuses means no child is started', async () => {
    const r = recorder();
    const run = probeRunner({ spawn: r.port, folder: '/w', root: { resolve: () => err('outside') } as never });
    expect((await run.run(approve(commandSpec('true')), signal)).observation.status).toBe('error');
    expect(r.calls).toEqual([]);
  });

  test('a child that is killed by something else (a signal, an OOM kill) is an ERROR that says so, never a timeout', async () => {
    for (const exitCode of [137, 143, 139]) {
      const got = await probeRunner({ spawn: recorder({ exitCode, stdout: '' }).port, folder: '/w' }).run(
        approve(commandSpec('sleep 99')),
        signal,
      );
      expect(got.observation.status).toBe('error');
    }
  });

  test('the deadline is the only timeout: the child is sent SIGTERM at timeoutSec, SIGKILL a second later', async () => {
    const child = hanging();
    const time = handClock();
    const run = probeRunner({ spawn: portOf(() => child.handle).port, folder: '/w', clock: time.clock });
    const pending = run.run(approve(commandSpec('sleep 99', 5)), signal);
    await Bun.sleep(5);
    time.advance(4_999);
    expect(child.killed).toEqual([]);
    time.advance(1);
    const got = await pending;
    expect(got.observation.status).toBe('timeout');
    expect(child.killed[0]).toBe('SIGTERM');
  });

  test('a stop kills the child at once and the result is not a timeout', async () => {
    const child = hanging();
    const time = handClock();
    const control = new AbortController();
    const run = probeRunner({ spawn: portOf(() => child.handle).port, folder: '/w', clock: time.clock });
    const pending = run.run(approve(commandSpec('sleep 99', 50)), control.signal);
    await Bun.sleep(5);
    control.abort();
    expect((await pending).observation.status).toBe('error');
    expect(child.killed).toEqual(['SIGKILL']);
  });

  test('2 MiB of output with the marker at the END is read whole to its end: ok, and the marker is in the text', async () => {
    const big = `${'x'.repeat(2 * 1024 * 1024)}\nERROR-AT-END\n`;
    const got = await probeRunner({ spawn: recorder({ stdout: big }).port, folder: '/w' }).run(
      approve(commandSpec('cat app.log')),
      signal,
    );
    expect(got.observation.status).toBe('ok');
    expect(got.observation.truncated).toBe(true);
    expect(got.observation.text).toContain('ERROR-AT-END');
  });

  test('output in many chunks keeps only the tail in memory and still ends with the last bytes', async () => {
    const chunks = Array.from({ length: 300 }, (_, index) => `line ${String(index)} ${'y'.repeat(10_000)}\n`);
    const stdout = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
        controller.enqueue(new TextEncoder().encode('ERROR final\n'));
        controller.close();
      },
    });
    const got = await probeRunner({
      spawn: portOf(() => ({ ...finished({}), stdout })).port,
      folder: '/w',
    }).run(approve(commandSpec('tail -f x')), signal);
    expect(got.observation.status).toBe('ok');
    expect(got.observation.text).toContain('ERROR final');
    expect(got.observation.text).toContain('line 299');
    expect(got.observation.text).not.toContain('line 0 ');
  });

  test('a spawn that throws is a failed probe, never an exception', async () => {
    const boom: SpawnPort = {
      run: async () => {
        throw new Error('no such program');
      },
      runBytes: async () => {
        throw new Error('x');
      },
      start: () => {
        throw new Error('x');
      },
    };
    expect(
      (await probeRunner({ spawn: boom, folder: '/w' }).run(approve(commandSpec('true')), signal)).observation.status,
    ).toBe('error');
  });

  test('the observation carries the exit code, the stderr after the stdout, a number from the last line and a fingerprint', async () => {
    const r = recorder({ exitCode: 3, stdout: 'p99\n812.5', stderr: '' });
    const got = (await probeRunner({ spawn: r.port, folder: '/w' }).run(approve(commandSpec('probe')), signal))
      .observation;
    expect(got.exitCode).toBe(3);
    expect(got.value).toBe(812.5);
    expect(got.fingerprint).toMatch(/^[0-9a-f]{64}$/u);
    const withErr = recorder({ stdout: 'a', stderr: 'ERROR b' });
    expect(
      (await probeRunner({ spawn: withErr.port, folder: '/w' }).run(approve(commandSpec('x')), signal)).observation
        .text,
    ).toBe('a\nERROR b');
  });
});

describe('the reading kept (D11)', () => {
  test('a command keeps the LAST 16 KiB and says it was cut, so an ERROR at the end is seen', async () => {
    const big = `${'a'.repeat(MAX_OBSERVATION_TEXT + 500)}ERROR at the end`;
    const clipped = clipTail(big);
    expect(clipped.truncated).toBe(true);
    expect(clipped.text).toHaveLength(MAX_OBSERVATION_TEXT);
    expect(clipped.text.endsWith('ERROR at the end')).toBe(true);
    const got = (
      await probeRunner({ spawn: recorder({ stdout: big }).port, folder: '/w' }).run(approve(commandSpec('x')), signal)
    ).observation;
    expect(got.truncated).toBe(true);
    expect(got.text?.endsWith('ERROR at the end')).toBe(true);
  });

  test('a small reading is whole; a cut never starts inside a surrogate pair', () => {
    expect(clipTail('short')).toEqual({ text: 'short', truncated: false });
    const pair = `${'a'.repeat(MAX_OBSERVATION_TEXT - 1)}\u{1F600}${'b'.repeat(MAX_OBSERVATION_TEXT - 1)}`;
    const cut = clipTail(`x${pair}`);
    expect(cut.text.charCodeAt(0) >= 0xdc00 && cut.text.charCodeAt(0) <= 0xdfff).toBe(false);
  });

  test('only a last line that is a number is a value', () => {
    expect(lastNumber('x\n12\n')).toBe(12);
    expect(lastNumber('12\nx')).toBeUndefined();
    expect(lastNumber('')).toBeUndefined();
  });
});

describe('http and file probes keep to their own doors (rule 5)', () => {
  test('http is curl with no config, http(s) only, no redirects and a time and size bound; the status is the value', async () => {
    const probe = spec({ probe: { kind: 'http', target: 'https://example.com/health', timeoutSec: 9 } }).probe;
    const argv = httpArgv(probe);
    expect(argv.slice(0, 2)).toEqual(['curl', '-q']);
    for (const word of ['--proto', '=http,https', '--max-redirs', '0', '--max-time', '9', '--max-filesize'])
      expect(argv).toContain(word);
    expect(argv.at(-2)).toBe('--');
    expect(argv.at(-1)).toBe('https://example.com/health');
    const r = recorder({ stdout: 'body text\n503' });
    const got = (
      await probeRunner({ spawn: r.port, folder: '/w' }).run(
        approve(spec({ probe: { kind: 'http', target: 'https://example.com/health', timeoutSec: 9 } })),
        signal,
      )
    ).observation;
    expect(r.calls[0]?.program).toBe('curl');
    expect(got.value).toBe(503);
    expect(got.text).toBe('body text');
    const bigBody = recorder({ stdout: `${'b'.repeat(900_000)}\n200` });
    const wide = (
      await probeRunner({ spawn: bigBody.port, folder: '/w' }).run(
        approve(spec({ probe: { kind: 'http', target: 'https://example.com/big', timeoutSec: 9 } })),
        signal,
      )
    ).observation;
    // a body over the head cap with no Content-Length is read, not mistaken for a timeout
    expect(wide.status).toBe('ok');
    expect(wide.value).toBe(200);
    expect(wide.truncated).toBe(true);
    const slow = recorder({ exitCode: 28 });
    expect(
      (
        await probeRunner({ spawn: slow.port, folder: '/w' }).run(
          approve(spec({ probe: { kind: 'http', target: 'https://example.com', timeoutSec: 9 } })),
          signal,
        )
      ).observation.status,
    ).toBe('timeout');
  });

  test('a file is read through the lead root only: a path the fence refuses is a failed probe and nothing is read', async () => {
    let read = 0;
    const root = folderRoot('/w', {
      stat: async () => ({ kind: 'file', size: 10 }),
      read: async () => {
        read += 1;
        return 'a\nERROR';
      },
    });
    const file = (target: string) => approve(spec({ probe: { kind: 'file', target, timeoutSec: 5 } }));
    const run = probeRunner({ spawn: recorder().port, folder: '/w', root });
    expect((await run.run(file('logs/app.log'), signal)).observation.text).toBe('a\nERROR');
    read = 0;
    // the write-time check refuses `..` already; the fence is the second lock, for a row written another way
    const sneaky = approve(
      WatchSpecSchema.parse(spec({ probe: { kind: 'file', target: 'logs/app.log', timeoutSec: 5 } })),
    );
    const forged = { ...sneaky, spec: { ...sneaky.spec, probe: { ...sneaky.spec.probe, target: 'a/../../x' } } };
    expect((await run.run(forged, signal)).observation.status).toBe('error');
    expect(read).toBe(0);
  });

  test('the approval is asked again directly before the file is read: taken back after the stat, nothing is read', async () => {
    let read = 0;
    let stats = 0;
    const root = folderRoot('/w', {
      stat: async () => {
        stats += 1;
        return { kind: 'file', size: 10 };
      },
      read: async () => {
        read += 1;
        return 'a\nERROR';
      },
    });
    const file = approve(spec({ probe: { kind: 'file', target: 'logs/app.log', timeoutSec: 5 } }));
    // the approval stands for the first question (before the stat) and is gone for the second (before the read)
    let asks = 0;
    const run = probeRunner({
      spawn: recorder().port,
      folder: '/w',
      root,
      confirm: async () => {
        asks += 1;
        return asks < 2 && 'free';
      },
    });
    expect((await run.run(file, signal)).observation.status).toBe('error');
    expect(stats).toBe(1);
    expect(asks).toBe(2);
    expect(read).toBe(0);
  });

  test('cancelled while the approval is being confirmed, directly before the read: nothing is read', async () => {
    let read = 0;
    const root = folderRoot('/w', {
      stat: async () => ({ kind: 'file', size: 10 }),
      read: async () => {
        read += 1;
        return 'a';
      },
    });
    const file = approve(spec({ probe: { kind: 'file', target: 'logs/app.log', timeoutSec: 5 } }));
    const controller = new AbortController();
    let asks = 0;
    const run = probeRunner({
      spawn: recorder().port,
      folder: '/w',
      root,
      confirm: async () => {
        asks += 1;
        if (asks === 2) controller.abort();
        return 'free';
      },
    });
    expect((await run.run(file, controller.signal)).observation.status).toBe('error');
    expect(asks).toBe(2);
    expect(read).toBe(0);
  });

  test('a file over the cap and a directory are failed probes; a github probe with no reader is a failed probe', async () => {
    const big = folderRoot('/w', { stat: async () => ({ kind: 'file', size: 99_000_000 }), read: async () => 'x' });
    const file = approve(spec({ probe: { kind: 'file', target: 'huge.log', timeoutSec: 5 } }));
    expect(
      (await probeRunner({ spawn: recorder().port, folder: '/w', root: big }).run(file, signal)).observation.status,
    ).toBe('error');
    const dir = folderRoot('/w', { stat: async () => ({ kind: 'directory', size: 0 }), read: async () => 'x' });
    expect(
      (await probeRunner({ spawn: recorder().port, folder: '/w', root: dir }).run(file, signal)).observation.status,
    ).toBe('error');
    const gh = approve(spec({ probe: { kind: 'github', target: 'a/b#1', timeoutSec: 5 } }));
    expect((await probeRunner({ spawn: recorder().port, folder: '/w' }).run(gh, signal)).observation.status).toBe(
      'error',
    );
  });
});

describe('a child that misbehaves is still one bounded reading', () => {
  test('a stdout that errors part way ends the reading: what was read is what there is', async () => {
    let pulls = 0;
    const stdout = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulls += 1;
          if (pulls === 1) controller.enqueue(new TextEncoder().encode('half a line'));
          else controller.error(new Error('pipe broke'));
        },
      },
      { highWaterMark: 0 },
    );
    const got = await probeRunner({ spawn: portOf(() => ({ ...finished({}), stdout })).port, folder: '/w' }).run(
      approve(commandSpec('tail -f x')),
      signal,
    );
    expect(got.observation.status).toBe('ok');
    expect(got.observation.text).toBe('half a line');
  });

  test('a grandchild that holds the pipe open is given a second, then killed and the pipes are given up', async () => {
    const killed: string[] = [];
    let cancelled = 0;
    const stdout = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('ERROR before the stall'));
      },
      cancel() {
        cancelled += 1;
      },
    });
    const handle: ChildHandle = {
      ...finished({}),
      stdout,
      kill: name => {
        killed.push(name ?? 'SIGTERM');
      },
    };
    const time = handClock();
    const pending = probeRunner({ spawn: portOf(() => handle).port, folder: '/w', clock: time.clock }).run(
      approve(commandSpec('daemonize', 30)),
      signal,
    );
    await Bun.sleep(5);
    expect(killed).toEqual([]);
    time.advance(1000);
    const got = await pending;
    expect(killed).toEqual(['SIGKILL']);
    expect(cancelled).toBe(1);
    expect(got.observation.status).toBe('ok');
    expect(got.observation.text).toBe('ERROR before the stall');
  });

  test('a child that is already gone when it is killed (the kill throws) still ends the probe', async () => {
    const ended = Promise.withResolvers<number>();
    let close: () => void = () => undefined;
    const handle: ChildHandle = {
      ...finished({}),
      stdout: new ReadableStream<Uint8Array>({
        start: controller => {
          close = () => controller.close();
        },
      }),
      kill: () => {
        close();
        ended.resolve(137);
        throw new Error('no such process');
      },
      exited: ended.promise,
    };
    const control = new AbortController();
    const pending = probeRunner({ spawn: portOf(() => handle).port, folder: '/w' }).run(
      approve(commandSpec('sleep 99', 50)),
      control.signal,
    );
    await Bun.sleep(5);
    control.abort();
    expect((await pending).observation.status).toBe('error');
  });
});

describe('the last question before a launch (the approval is checked directly before the start)', () => {
  test('zero launches when the approval stops holding DURING the preparation, and the child is never started', async () => {
    let valid = true;
    const spawn = recorder({});
    const run = probeRunner({
      spawn: spawn.port,
      folder: '/w',
      // the placement awaits: the watch is stopped (or its folder moves) while it does
      place: async (_ferret, command) => {
        valid = false;
        return ok(command);
      },
      confirm: async () => valid && 'free',
    });
    const got = await run.run(approve(commandSpec('true')), signal);
    expect(got.observation.status).toBe('error');
    expect(spawn.calls).toHaveLength(0);
  });

  test('the folder the run is about to use is handed to the question, so another folder can be refused', async () => {
    const asked: string[] = [];
    const spawn = recorder({});
    await probeRunner({
      spawn: spawn.port,
      folder: '/w',
      confirm: async (_approved, folder) => {
        asked.push(folder);
        return folder === '/approved-elsewhere' && 'free';
      },
    }).run(approve(commandSpec('true')), signal);
    expect(asked).toEqual(['/w']);
    expect(spawn.calls).toHaveLength(0);
  });
});
describe('a github probe reads through the reader E8 wires', () => {
  const gh = approve(spec({ probe: { kind: 'github', target: 'a/b#1', timeoutSec: 5 } }));
  const readerOf = (answer: Awaited<ReturnType<GithubReader['read']>>): { reader: GithubReader; seen: string[] } => {
    const seen: string[] = [];
    return {
      seen,
      reader: {
        read: async target => {
          seen.push(target);
          return answer;
        },
      },
    };
  };

  test('an answer is the reading: its text, and its number when it has one', async () => {
    const withValue = readerOf(ok({ text: 'checks: 3 passing', value: 3 }));
    const got = (await probeRunner({ spawn: recorder().port, folder: '/w', github: withValue.reader }).run(gh, signal))
      .observation;
    expect(withValue.seen).toEqual(['a/b#1']);
    expect(got.status).toBe('ok');
    expect(got.text).toBe('checks: 3 passing');
    expect(got.value).toBe(3);
    const plain = readerOf(ok({ text: 'open' }));
    const none = (await probeRunner({ spawn: recorder().port, folder: '/w', github: plain.reader }).run(gh, signal))
      .observation;
    expect(none.status).toBe('ok');
    expect(none.value).toBeUndefined();
  });

  test('a reader that refuses is a failed probe', async () => {
    const refusing = readerOf(err('rate limited'));
    expect(
      (await probeRunner({ spawn: recorder().port, folder: '/w', github: refusing.reader }).run(gh, signal)).observation
        .status,
    ).toBe('error');
  });
});
