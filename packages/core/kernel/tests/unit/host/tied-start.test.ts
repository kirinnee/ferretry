/**
 * `SpawnOptions.tied`: the kernel runs its own wrapper around a program the plugin's allowlist names. The plugin never
 * holds a shell grant, never writes the wrapper and never names the owner.
 */
import { describe, expect, test } from 'bun:test';
import type { ChildHandle, SpawnOptions, SpawnPort } from '../../../contract/ports.ts';
import { TIED_GRACE_SECONDS } from '../../../contract/ports.ts';
import { detachedHandle } from '../../../host/detached.ts';
import { allowDetachedSpawn, PermissionError, restrictSpawn } from '../../../host/permissions.ts';
import { tiedAsked, tiedStartArguments, TIED_SHELL, withoutTied } from '../../../host/tied-start.ts';

interface Call {
  readonly program: string;
  readonly args: readonly string[];
  readonly options: SpawnOptions | undefined;
}

function recording(): SpawnPort & { readonly started: Call[]; readonly ran: Call[] } {
  const started: Call[] = [];
  const ran: Call[] = [];
  return {
    started,
    ran,
    run: async (program, args, options) => {
      ran.push({ program, args, options });
      return { exitCode: 0, signal: null, stdout: '', stderr: '' };
    },
    runBytes: async (program, args, options) => {
      ran.push({ program, args, options });
      return {
        exitCode: 0,
        stdout: new Uint8Array(),
        stderr: '',
        stdoutTruncated: false,
        stderrTruncated: false,
        timedOut: false,
      };
    },
    start: (program, args, options): ChildHandle => {
      started.push({ program, args, options });
      return detachedHandle(7);
    },
  };
}

/** Browsers as it declares itself now: Chrome, never a shell. */
const DECLARED = ['chrome', 'Xvfb'] as const;

describe('a tied start', () => {
  test('runs the kernel’s wrapper around the requested program, owned by this daemon, with its arguments untouched', () => {
    const base = recording();
    const port = restrictSpawn('browsers', DECLARED, base);
    const env = { A: '1' };

    port.start('chrome', ['--a b', '$(x)'], { env, tied: true });

    const [call] = base.started;
    expect(call?.program).toBe(TIED_SHELL);
    expect(call?.args[0]).toBe('-c');
    expect(call?.args[2]).toBe('tied-start');
    expect(call?.args[3]).toBe(String(process.pid));
    expect(call?.args.slice(5)).toEqual(['chrome', '--a b', '$(x)']);
    // The adapter below does not know the option, and the rest of the options are the plugin's own.
    expect(call?.options).toEqual({ env });
    expect(call?.options).not.toHaveProperty('tied');
  });

  test('judges the REQUESTED program: a shell the plugin did not declare is refused, tied or not', () => {
    const base = recording();
    const port = restrictSpawn('browsers', DECLARED, base);

    expect(() => port.start('sh', ['-c', 'anything'], { tied: true })).toThrow('may not run sh');
    expect(() => port.start('/bin/sh', ['-c', 'anything'])).toThrow('may not run sh');
    expect(() => port.start('curl', ['x'], { tied: true })).toThrow('may not run curl');
    expect(base.started).toEqual([]);
  });

  test('gives a plugin that DOES declare a shell no more than it had: its arguments are its own, the wrapper is not', () => {
    const base = recording();
    const port = restrictSpawn('odd', ['sh'], base);

    port.start('sh', ['-c', 'echo hi'], { tied: true });

    // It runs the kernel's wrapper around the shell it asked for; it never chose the wrapper's own arguments.
    expect(base.started[0]?.args.slice(5)).toEqual(['sh', '-c', 'echo hi']);
  });

  test('is a start only: run and runBytes refuse it, and so does a detached start', async () => {
    const base = recording();
    const restricted = restrictSpawn('browsers', DECLARED, base);
    const port = allowDetachedSpawn('browsers', ['chrome'], DECLARED, restricted, base);

    await expect(restricted.run('chrome', ['--version'], { tied: true })).rejects.toThrow(PermissionError);
    await expect(restricted.runBytes('chrome', ['--version'], { tied: true })).rejects.toThrow(PermissionError);
    await expect(port.run('chrome', ['--version'], { tied: true })).rejects.toThrow(PermissionError);
    expect(() => port.start('chrome', [], { tied: true, detached: true })).toThrow('both detached and tied');
    expect(() => restricted.start('chrome', [], { tied: true, detached: true })).toThrow('detached');
    expect(base.ran).toEqual([]);
    expect(base.started).toEqual([]);
  });

  test('never wraps the daemon’s own plugin child, whose environment the adapter sanitizes by program and first argument', () => {
    const base = recording();
    const port = restrictSpawn('voice', ['$daemon'], base);

    expect(() => port.start(process.execPath, ['--plugin-child', 'engine'], { tied: true })).toThrow('plugin child');
    expect(base.started).toEqual([]);
  });

  test('an untied start is the program itself, as it was', () => {
    const base = recording();
    restrictSpawn('browsers', DECLARED, base).start('Xvfb', [':99']);

    expect(base.started).toEqual([{ program: 'Xvfb', args: [':99'], options: undefined }]);
  });

  test('`tied` is true or absent, never another value', () => {
    expect(tiedAsked(undefined)).toBe(false);
    expect(tiedAsked({})).toBe(false);
    expect(tiedAsked({ tied: true })).toBe(true);
    expect(() => tiedAsked({ tied: false })).toThrow('true or absent');
    expect(withoutTied({ tied: true, env: { A: '1' } })).toEqual({ env: { A: '1' } });
  });

  test('names the owner it is given and a grace a supervisor can plan its own escalation inside', () => {
    expect(tiedStartArguments(42, 'p', ['a']).args.slice(3, 4)).toEqual(['42']);
    expect(TIED_GRACE_SECONDS).toBeGreaterThan(0);
  });
});
