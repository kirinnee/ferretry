import { describe, expect, test } from 'bun:test';
import type { BoundProgram } from '@ferretry/kernel/contract';
import { keychainFinder } from '../../../../daemon/adapters/secrets/keychain-finder.ts';
import {
  KEYCHAIN_SERVICE,
  MacosKeychainKeySource,
} from '../../../../daemon/adapters/secrets/macos-keychain-key-source.ts';
import { SecretServiceKeySource } from '../../../../daemon/adapters/secrets/secret-service-key-source.ts';
import type { KeyCommand } from '../../../../daemon/lib/secrets/key-source.ts';

const KEY = Buffer.alloc(32, 7).toString('base64');
const HEX = Buffer.alloc(32, 7).toString('hex');
interface Call {
  readonly program: string;
  readonly args: readonly string[];
  readonly stdin: string | undefined;
}
const recorder = (answer: (call: Call) => { exitCode: number | null; stdout?: string; stderr?: string }) => {
  const calls: Call[] = [];
  const run: KeyCommand = async (program, args, stdin) => {
    const call = { program, args, stdin };
    calls.push(call);
    const result = answer(call);
    return { exitCode: result.exitCode, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
  };
  return { calls, run };
};
const json = (value: unknown) => ({ exitCode: 0, stdout: JSON.stringify(value) });

describe('the macOS Keychain adapter', () => {
  test('create-only command on stdin, never key argv', async () => {
    const { calls, run } = recorder(() => ({ exitCode: 0 }));
    await new MacosKeychainKeySource('/usr/bin/security', 'daemon-1', run).write(KEY);
    expect(calls[0]?.args).toEqual(['-i']);
    expect(calls[0]?.stdin).toBe(`add-generic-password -s ${KEYCHAIN_SERVICE} -a daemon-1 -w ${HEX}\n`);
    expect(JSON.stringify(calls[0]?.args)).not.toContain(HEX);
  });
  test('read hex; only item-not-found is empty', async () => {
    const source = (exitCode: number | null, stdout = '') =>
      new MacosKeychainKeySource('/usr/bin/security', 'd', recorder(() => ({ exitCode, stdout })).run);
    expect(await source(0, HEX).read()).toBe(KEY);
    expect(await source(44).read()).toBeUndefined();
    for (const code of [36, 1, null]) await expect(source(code).read()).rejects.toThrow('did not answer');
    await expect(source(0, 'garbage').read()).rejects.toThrow('not the vault key');
    await expect(source(1).write(KEY)).rejects.toThrow('did not answer');
    for (const error of [new Error('spawn'), 'plain']) {
      const throwing = new MacosKeychainKeySource('/usr/bin/security', 'd', async () => {
        throw error;
      });
      await expect(throwing.read()).rejects.toThrow();
      await expect(throwing.write(KEY)).rejects.toThrow();
    }
  });
});

describe('the noninteractive Secret Service adapter', () => {
  const source = (reply: unknown) => new SecretServiceKeySource('/usr/bin/gjs', 'd', recorder(() => json(reply)).run);
  test('create uses verified helper code and the key on stdin only', async () => {
    const { calls, run } = recorder(() => json({ kind: 'stored' }));
    await new SecretServiceKeySource('/usr/bin/gjs', 'daemon-1', run).write(KEY);
    expect(calls[0]?.args.at(-2)).toBe('create');
    expect(calls[0]?.args.at(-1)).toBe('daemon-1');
    expect(calls[0]?.stdin).toBe(KEY);
    expect(JSON.stringify(calls[0]?.args)).not.toContain(KEY);
  });
  test('service absent, empty item and a usable key are different answers', async () => {
    expect(await source({ kind: 'service-absent' }).available()).toBe(false);
    await expect(source({ kind: 'service-absent' }).read()).rejects.toThrow('backing service is gone');
    expect(await source({ kind: 'empty' }).available()).toBe(true);
    expect(await source({ kind: 'empty' }).read()).toBeUndefined();
    expect(await source({ kind: 'key', text: KEY }).read()).toBe(KEY);
    await expect(source({ kind: 'service-absent' }).write(KEY)).rejects.toThrow('backing service is gone');
  });
  test.each([
    'locked',
    'prompt-required',
    'already-exists',
    'dismissed',
    'unreachable',
    'duplicate-items',
    'no-default-collection',
  ])('%s refuses, never empty', async reason => {
    await expect(source({ kind: 'unavailable', reason }).available()).rejects.toThrow('did not answer');
    await expect(source({ kind: 'unavailable', reason }).read()).rejects.toThrow('did not answer');
    await expect(source({ kind: 'unavailable', reason }).write(KEY)).rejects.toThrow('did not answer');
  });
  test('malformed, failed and timed-out helper replies fail closed without echoing stdout', async () => {
    for (const reply of [null, {}, { kind: 'key', text: 'not-a-key' }, { kind: 'key', text: 0 }, { kind: 'stored' }])
      await expect(source(reply).read()).rejects.toThrow();
    for (const answer of [{ exitCode: 1 }, { exitCode: null }, { exitCode: 0, stdout: 'not json' }]) {
      const value = new SecretServiceKeySource('/usr/bin/gjs', 'd', recorder(() => answer).run);
      await expect(value.read()).rejects.toThrow();
    }
    const timed = new SecretServiceKeySource('/usr/bin/gjs', 'd', async () => {
      throw new Error(KEY);
    });
    await expect(timed.read()).rejects.toThrow('timed out');
    await expect(timed.write(KEY)).rejects.toThrow('timed out');
  });
});

describe('finding the keychain', () => {
  const bound = (program: string, verify = () => true): BoundProgram => ({
    program,
    check: { argv: [], expected: '' },
    verify: async () => verify(),
  });
  const finder = (options: {
    present: Record<string, BoundProgram>;
    answer?: (call: Call) => { exitCode: number | null; stdout?: string; stderr?: string };
    runs?: Call[];
  }) =>
    keychainFinder({
      paths: { bindProgram: async path => options.present[path] },
      spawn: {
        run: async (program, args, opts) => {
          const call = { program, args, stdin: opts?.stdin as string | undefined };
          options.runs?.push(call);
          const r = options.answer?.(call) ?? { exitCode: 44 };
          return { exitCode: r.exitCode, signal: null, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
        },
      },
      daemonId: 'daemon-1',
    });
  test('macOS and Linux bind only absolute trusted paths', async () => {
    const mac = await finder({ present: { '/usr/bin/security': bound('/usr/bin/security') } })();
    expect(mac.kind).toBe('usable');
    if (mac.kind === 'usable') expect(mac.source.location).toBe('macos-keychain');
    const linux = await finder({
      present: { '/run/current-system/sw/bin/gjs': bound('/nix/store/x-gjs/bin/gjs') },
      answer: () => json({ kind: 'empty' }),
    })();
    expect(linux.kind).toBe('usable');
    if (linux.kind === 'usable') expect(linux.source.location).toBe('secret-service');
  });
  test('a missing Linux helper carries the installation rule; existing documents are guarded by placement', async () => {
    expect(await finder({ present: {} })()).toMatchObject({
      kind: 'absent',
      reason: 'install gjs to use the Secret Service',
    });
  });
  test('absence and failures are rechecked immediately; only usable sources are cached', async () => {
    let mode = 'unavailable';
    const runs: Call[] = [];
    const get = finder({
      present: { '/usr/bin/gjs': bound('/usr/bin/gjs') },
      runs,
      answer: () => json({ kind: mode }),
    });
    expect((await get()).kind).toBe('unavailable');
    mode = 'service-absent';
    expect((await get()).kind).toBe('absent');
    mode = 'empty';
    expect((await get()).kind).toBe('usable');
    expect((await get()).kind).toBe('usable');
    expect(runs.length).toBe(3);
  });
  test('a new write probe cannot reuse a doctor absence probe that is still in flight', async () => {
    let release = () => {};
    let entered = () => {};
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    const started = new Promise<void>(resolve => {
      entered = resolve;
    });
    let runs = 0;
    const get = keychainFinder({
      paths: { bindProgram: async path => (path === '/usr/bin/gjs' ? bound(path) : undefined) },
      spawn: {
        run: async () => {
          const first = ++runs === 1;
          if (first) {
            entered();
            await held;
          }
          return { ...json({ kind: first ? 'service-absent' : 'empty' }), signal: null, stderr: '' };
        },
      },
      daemonId: 'overlapping-doctor',
    });
    const report = get();
    await started;
    const writeProbe = get();
    release();
    expect((await report).kind).toBe('absent');
    expect((await writeProbe).kind).toBe('usable');
    expect((await get()).kind).toBe('usable');
    expect(runs).toBe(2);
  });
  test('binding faults and changed binaries refuse; each run re-verifies', async () => {
    let same = true;
    const get = finder({ present: { '/usr/bin/security': bound('/usr/bin/security', () => same) } });
    const result = await get();
    if (result.kind !== 'usable') throw new Error('missing source');
    same = false;
    await expect(result.source.read()).rejects.toThrow('changed');
    expect(
      await keychainFinder({
        paths: {
          bindProgram: async () => {
            throw new Error('io');
          },
        },
        spawn: {
          run: async () => {
            throw new Error('never');
          },
        },
        daemonId: 'd',
      })(),
    ).toMatchObject({ kind: 'unavailable' });
  });
  test('the key remains on stdin through the spawn port', async () => {
    const runs: Call[] = [];
    const result = await finder({
      present: { '/usr/bin/security': bound('/usr/bin/security') },
      runs,
      answer: () => ({ exitCode: 0, stdout: HEX }),
    })();
    if (result.kind !== 'usable') throw new Error('missing source');
    await result.source.write(KEY);
    expect(runs.at(-1)?.stdin).toContain(HEX);
    expect(JSON.stringify(runs.at(-1)?.args)).not.toContain(HEX);
  });
});
