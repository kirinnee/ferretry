import { describe, expect, test } from 'bun:test';
import type { BoundProgram } from '@ferretry/kernel/contract';
import { keychainFinder, NO_KEYCHAIN_FOR_MS } from '../../../../daemon/adapters/secrets/keychain-finder.ts';
import {
  KEYCHAIN_SERVICE,
  MacosKeychainKeySource,
} from '../../../../daemon/adapters/secrets/macos-keychain-key-source.ts';
import {
  SECRET_SERVICE_NAME,
  SecretServiceKeySource,
} from '../../../../daemon/adapters/secrets/secret-service-key-source.ts';
import type { KeyCommand } from '../../../../daemon/lib/secrets/key-source.ts';
import { keyDoctor } from '../../../../daemon/lib/secrets/key-doctor.ts';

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

describe('the macOS Keychain adapter', () => {
  test('the key goes to `security -i` on STDIN only, never in argv', async () => {
    const { calls, run } = recorder(() => ({ exitCode: 0 }));

    await new MacosKeychainKeySource('/usr/bin/security', 'daemon-1', run).write(`${KEY}\n`);

    expect(calls).toHaveLength(1);
    expect(calls[0]?.args).toEqual(['-i']);
    expect(calls[0]?.stdin).toBe(`add-generic-password -U -s ${KEYCHAIN_SERVICE} -a daemon-1 -w ${HEX}\n`);
    expect(JSON.stringify(calls[0]?.args)).not.toContain(HEX);
    expect(JSON.stringify(calls[0]?.args)).not.toContain(KEY);
  });

  test('a read asks by service and account and turns the hex back into the key text', async () => {
    const { calls, run } = recorder(() => ({ exitCode: 0, stdout: `${HEX}\n` }));

    expect(await new MacosKeychainKeySource('/usr/bin/security', 'daemon-1', run).read()).toBe(KEY);

    expect(calls[0]?.args).toEqual(['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', 'daemon-1', '-w']);
    expect(calls[0]?.stdin).toBeUndefined();
  });

  test('exit 44 is "nothing there"; any other failure, an odd answer or a throw is "did not answer"', async () => {
    const source = (answer: Parameters<typeof recorder>[0]) =>
      new MacosKeychainKeySource('/usr/bin/security', 'd', recorder(answer).run);

    expect(await source(() => ({ exitCode: 44 })).read()).toBeUndefined();
    await expect(source(() => ({ exitCode: 36 })).read()).rejects.toThrow('did not answer');
    await expect(source(() => ({ exitCode: null })).read()).rejects.toThrow('did not answer');
    await expect(source(() => ({ exitCode: 0, stdout: 'not-hex' })).read()).rejects.toThrow('not the vault key');
    await expect(source(() => ({ exitCode: 1 })).write(KEY)).rejects.toThrow('did not answer');
    const throwing = new MacosKeychainKeySource('/usr/bin/security', 'd', async () => {
      throw new Error('spawn');
    });
    await expect(throwing.read()).rejects.toThrow('spawn');
    await expect(throwing.write(KEY)).rejects.toThrow('spawn');
    const odd = new MacosKeychainKeySource('/usr/bin/security', 'd', async () => {
      throw 'plain';
    });
    await expect(odd.read()).rejects.toThrow('it could not be asked');
    await expect(odd.write(KEY)).rejects.toThrow('it could not be asked');
  });
});

describe('the Secret Service adapter', () => {
  test('the key goes to `secret-tool store` on STDIN only, never in argv', async () => {
    const { calls, run } = recorder(() => ({ exitCode: 0 }));

    await new SecretServiceKeySource('/usr/bin/secret-tool', 'daemon-1', run).write(`${KEY}\n`);

    expect(calls[0]?.args).toEqual([
      'store',
      '--label',
      'Ferretry vault key',
      'service',
      SECRET_SERVICE_NAME,
      'daemon',
      'daemon-1',
    ]);
    expect(calls[0]?.stdin).toBe(KEY);
    expect(JSON.stringify(calls[0]?.args)).not.toContain(KEY);
  });

  test('lookup: the key, "nothing there" (exit 1, silent), or "did not answer"', async () => {
    const source = (answer: Parameters<typeof recorder>[0]) =>
      new SecretServiceKeySource('/usr/bin/secret-tool', 'd', recorder(answer).run);
    const found = recorder(() => ({ exitCode: 0, stdout: KEY }));

    expect(await new SecretServiceKeySource('/usr/bin/secret-tool', 'daemon-1', found.run).read()).toBe(KEY);
    expect(found.calls[0]?.args).toEqual(['lookup', 'service', SECRET_SERVICE_NAME, 'daemon', 'daemon-1']);
    expect(await source(() => ({ exitCode: 1 })).read()).toBeUndefined();
    await expect(source(() => ({ exitCode: 1, stderr: 'Cannot autolaunch D-Bus' })).read()).rejects.toThrow(
      'did not answer',
    );
    await expect(source(() => ({ exitCode: 0, stdout: 'garbage' })).read()).rejects.toThrow('not the vault key');
    await expect(source(() => ({ exitCode: 2 })).write(KEY)).rejects.toThrow('did not answer');
    const throwing = new SecretServiceKeySource('/usr/bin/secret-tool', 'd', async () => {
      throw new Error('timed out');
    });
    await expect(throwing.read()).rejects.toThrow('timed out');
    await expect(throwing.write(KEY)).rejects.toThrow('timed out');
    const odd = new SecretServiceKeySource('/usr/bin/secret-tool', 'd', async () => {
      throw 'plain';
    });
    await expect(odd.read()).rejects.toThrow('it could not be asked');
    await expect(odd.write(KEY)).rejects.toThrow('it could not be asked');
  });
});

describe('finding the keychain this machine has', () => {
  const bound = (program: string, verified = () => true): BoundProgram => ({
    program,
    check: { argv: [], expected: '' },
    verify: async () => verified(),
  });
  const finder = (options: {
    present: Record<string, BoundProgram>;
    answer?: (call: Call) => { exitCode: number | null; stdout?: string; stderr?: string };
    now?: () => number;
    runs?: Call[];
  }) =>
    keychainFinder({
      paths: { bindProgram: async path => options.present[path] },
      spawn: {
        run: async (program, args, runOptions) => {
          const call = { program, args, stdin: runOptions?.stdin as string | undefined };
          options.runs?.push(call);
          const result = options.answer?.(call) ?? { exitCode: 44 };
          return { exitCode: result.exitCode, signal: null, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
        },
      },
      daemonId: 'daemon-1',
      now: options.now ?? (() => 0),
    });

  test('macOS: only /usr/bin/security, proved, and only once the keychain has answered a look', async () => {
    const runs: Call[] = [];
    const found = await finder({ present: { '/usr/bin/security': bound('/usr/bin/security') }, runs })();

    expect(found?.location).toBe('macos-keychain');
    expect(runs[0]?.program).toBe('/usr/bin/security');
  });

  test('Linux: the first secret-tool path that binds', async () => {
    const found = await finder({
      present: { '/run/current-system/sw/bin/secret-tool': bound('/nix/store/x-libsecret/bin/secret-tool') },
      answer: () => ({ exitCode: 1 }),
    })();

    expect(found?.location).toBe('secret-service');
  });

  test('a program the kernel does not bind, or one that throws on binding, is no keychain', async () => {
    expect(await finder({ present: {} })()).toBeUndefined();
    const throwing = keychainFinder({
      paths: { bindProgram: () => Promise.reject(new Error('no')) },
      spawn: { run: () => Promise.reject(new Error('never')) },
      daemonId: 'd',
      now: () => 0,
    });
    expect(await throwing()).toBeUndefined();
  });

  test('a keychain that does not answer the first look is no keychain for five minutes, then asked again', async () => {
    let at = 0;
    let working = false;
    const runs: Call[] = [];
    const get = finder({
      present: { '/usr/bin/secret-tool': bound('/usr/bin/secret-tool') },
      answer: () => (working ? { exitCode: 1 } : { exitCode: 1, stderr: 'no session bus' }),
      now: () => at,
      runs,
    });

    expect(await get()).toBeUndefined();
    working = true;
    at = NO_KEYCHAIN_FOR_MS - 1;
    expect(await get()).toBeUndefined();
    expect(runs).toHaveLength(1);
    at = NO_KEYCHAIN_FOR_MS;
    expect((await get())?.location).toBe('secret-service');
    expect((await get())?.location).toBe('secret-service'); // kept
    expect(runs).toHaveLength(2);
  });

  test('the program is proved again before every run, and a changed one is refused', async () => {
    let same = true;
    const get = finder({ present: { '/usr/bin/security': bound('/usr/bin/security', () => same) } });
    const source = await get();
    expect(source).toBeDefined();

    same = false;

    await expect(source?.read()).rejects.toThrow('changed');
  });

  test('the key goes on stdin through the spawn port and never reaches an argument', async () => {
    const runs: Call[] = [];
    const get = finder({
      present: { '/usr/bin/security': bound('/usr/bin/security') },
      runs,
      answer: () => ({ exitCode: 0, stdout: `${HEX}\n` }),
    });
    const source = await get();

    await source?.write(KEY);

    const write = runs.at(-1);
    expect(write?.stdin).toContain(HEX);
    expect(JSON.stringify(write?.args)).not.toContain(HEX);
  });
});

describe('the vault key row of fy doctor', () => {
  const report = (found: Awaited<ReturnType<Parameters<typeof keyDoctor>[0]>>) => keyDoctor(async () => found)();

  test('a keychain is ok; a file chosen by the owner is ok; a file with no keychain warns in the exact words', async () => {
    expect(
      await report({
        location: 'secret-service',
        rule: 'vault.key.moved',
        protects: 'key: the Secret Service keyring',
      }),
    ).toMatchObject({ state: 'ok' });
    expect(
      await report({ location: 'file', rule: 'config/vault.yaml key: file', protects: 'key: file' }),
    ).toMatchObject({ state: 'ok' });
    const warning = await report({
      location: 'file',
      rule: 'no keychain program on this machine',
      protects: 'key: file beside the store — protects against a stray copy of the store file only',
    });
    expect(warning).toMatchObject({ state: 'warn', requirement: 'optional', name: 'vault key' });
    expect(warning?.detail).toContain('(no keychain program on this machine)');
  });

  test('a move that did not complete says why; a key that cannot be located fails', async () => {
    expect(await report({ location: 'file', rule: 'x', protects: 'p', problem: 'a sentence' })).toMatchObject({
      state: 'warn',
    });
    expect(
      await keyDoctor(async () => {
        throw new Error("can't open: damaged");
      })(),
    ).toMatchObject({ state: 'fail', detail: "can't open: damaged" });
    expect(
      await keyDoctor(async () => {
        throw 'x';
      })(),
    ).toMatchObject({ state: 'fail' });
  });
});
