/**
 * `SpawnOptions.tied`: the kernel starts the program the plugin's allowlist names and watches it from beside it. The plugin
 * never holds a shell grant, never writes the watcher and never names the owner.
 */
import { describe, expect, test } from 'bun:test';
import type { ChildHandle, SpawnOptions, SpawnPort } from '../../../contract/ports.ts';
import { TIED_GRACE_SECONDS } from '../../../contract/ports.ts';
import { detachedHandle } from '../../../host/detached.ts';
import { allowDetachedSpawn, PermissionError, restrictSpawn } from '../../../host/permissions.ts';
import { tieHelper } from '../../../host/adapters/tied-watch.ts';
import { tiedAsked, TIED_SHELL, watcherArguments, WATCHER_ENVIRONMENT } from '../../../host/tied-start.ts';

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
  test('hands the adapter the requested program itself, with its arguments and options untouched', () => {
    const base = recording();
    const port = restrictSpawn('browsers', DECLARED, base);
    const env = { A: '1' };

    port.start('chrome', ['--a b', '$(x)'], { env, tied: true });

    expect(base.started).toEqual([{ program: 'chrome', args: ['--a b', '$(x)'], options: { env, tied: true } }]);
  });

  test('judges the REQUESTED program: a shell the plugin did not declare is refused, tied or not', () => {
    const base = recording();
    const port = restrictSpawn('browsers', DECLARED, base);

    expect(() => port.start('sh', ['-c', 'anything'], { tied: true })).toThrow('may not run sh');
    expect(() => port.start('/bin/sh', ['-c', 'anything'])).toThrow('may not run sh');
    expect(() => port.start('curl', ['x'], { tied: true })).toThrow('may not run curl');
    expect(base.started).toEqual([]);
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
  });

  test('gives the watcher only numbers, a start time and the helpers the kernel resolved', () => {
    const [shell, flag, script, name, ...rest] = watcherArguments({ pid: 7, owner: 42, start: '99' }, '/bin/sleep');

    expect([shell, flag, name]).toEqual([TIED_SHELL, '-c', 'tied-watch']);
    expect(rest).toEqual(['7', '42', '99', '/bin/sleep']);
    expect(script).not.toMatch(/\bsleep \d|\$PATH/u);
    expect(WATCHER_ENVIRONMENT).toEqual({ LC_ALL: 'C', TZ: 'UTC0' });
    expect(TIED_GRACE_SECONDS).toBeGreaterThan(0);
  });

  test('takes its `sleep` from a fixed system folder, never a PATH, and refuses a host without one', () => {
    expect(tieHelper(() => true)).toBe('/usr/bin/sleep');
    expect(tieHelper(path => path === TIED_SHELL || path === '/run/current-system/sw/bin/sleep')).toBe(
      '/run/current-system/sw/bin/sleep',
    );
    expect(() => tieHelper(path => path === TIED_SHELL)).toThrow('cannot be tied');
    expect(() => tieHelper(path => path !== TIED_SHELL)).toThrow('cannot be tied');
  });
});
