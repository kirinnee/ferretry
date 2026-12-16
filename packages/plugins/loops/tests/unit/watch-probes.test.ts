import { describe, expect, test } from 'bun:test';
import type { SpawnPort, SpawnResult, SpawnRunOptions } from '@ferretry/kernel/contract';
import { err, ok } from '@ferretry/std';
import { approvedWatch, specDigest } from '../../daemon/lib/watch/approval.ts';
import { httpArgv, lastNumber } from '../../daemon/lib/watch/probes.ts';
import { clipTail } from '../../daemon/lib/watch/clip.ts';
import { MAX_OBSERVATION_TEXT, WatchSpecSchema } from '../../contract/index.ts';
import { approve, commandSpec, folderRoot, LEAD, probeRunner } from '../support/watch-probe-rig.ts';
import { spec } from '../support/watch-rig.ts';

interface Call {
  readonly program: string;
  readonly args: readonly string[];
  readonly options: SpawnRunOptions | undefined;
}
const recorder = (result: Partial<SpawnResult> = {}) => {
  const calls: Call[] = [];
  const port: SpawnPort = {
    run: async (program, args, options) => {
      calls.push({ program, args, options });
      return { exitCode: 0, signal: null, stdout: 'ok', stderr: '', ...result };
    },
    runBytes: async () => {
      throw new Error('not used');
    },
    start: () => {
      throw new Error('not used');
    },
  };
  return { port, calls };
};
const signal = new AbortController().signal;

describe('approval is the only door (rule 1)', () => {
  test('a row is approved only while active and only for the digest it holds now', () => {
    const watch = spec();
    const row = { task: 'F1', state: 'active', spec: watch, lead: LEAD, approvedDigest: specDigest(watch) };
    expect(approvedWatch(row)).toBeDefined();
    expect(approvedWatch({ ...row, approvedDigest: null })).toBeUndefined();
    expect(approvedWatch({ ...row, state: 'stopped' })).toBeUndefined();
    expect(approvedWatch({ ...row, spec: spec({ everySec: 90 }) })).toBeUndefined();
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
    expect(Number(call.options?.timeout)).toBe(7000);
    expect(call.options?.maxBytes).toBe(1024 * 1024);
    // the spec can never hand the child an environment or stdin
    expect(call.options?.env).toBeUndefined();
    expect(call.options?.stdin).toBeUndefined();
    expect(got.observation.status).toBe('ok');
    expect(got.observation.exitCode).toBe(0);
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

  test('a child ended by a signal is a timeout; a spawn that throws is a failed probe, never an exception', async () => {
    const killed = probeRunner({ spawn: recorder({ exitCode: null, signal: 'SIGTERM' }).port, folder: '/w' });
    expect((await killed.run(approve(commandSpec('sleep 99')), signal)).observation.status).toBe('timeout');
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
