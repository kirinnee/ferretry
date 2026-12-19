import { afterEach, describe, expect, it } from 'bun:test';
import { type ChildProcess, spawn } from 'node:child_process';
import {
  clearRecordedChrome,
  type OrphanChromeInspector,
  type ProcessIdentity,
} from '../../../../daemon/worker/control/adapters/orphan-chrome.ts';
import {
  type ProcessTable,
  systemOrphanChromeInspector,
} from '../../../../daemon/worker/control/adapters/profile-store.ts';

const onLinux = process.platform === 'linux';
const children: ChildProcess[] = [];

/**
 * A real idle process carrying `args` on its command line; it ends when its stdin closes. It resolves only once the
 * process has EXECUTED and said so: until then /proc/<pid>/cmdline is still the forking parent's (CI read the test
 * runner's own `bun test …` line instead of the child's, run 49053644433), so a read right after spawn proves nothing.
 */
async function idle(...args: string[]): Promise<ChildProcess> {
  const child = spawn(
    process.execPath,
    [
      '-e',
      "process.stdout.write('up'); process.stdin.resume(); process.stdin.on('end', () => process.exit(0))",
      ...args,
    ],
    { stdio: ['pipe', 'pipe', 'ignore'] },
  );
  children.push(child);
  await new Promise<void>((resolve, reject) => {
    child.stdout?.once('data', () => resolve());
    child.once('error', reject);
    child.once('exit', () => reject(new Error('the idle process ended before it said it was up')));
  });
  return child;
}

const exited = (child: ChildProcess): Promise<void> =>
  new Promise(resolve =>
    child.exitCode !== null || child.signalCode !== null ? resolve() : child.once('exit', () => resolve()),
  );

afterEach(() => {
  for (const child of children.splice(0)) {
    child.stdin?.end();
    child.kill('SIGKILL');
  }
});

describe('the system process inspector over the real /proc and kill (Linux)', () => {
  it.skipIf(!onLinux)('should identify a live process, signal the one that is accepted, and see it go', async () => {
    const child = await idle('--user-data-dir=/p');
    const subject = systemOrphanChromeInspector();
    const found = subject.identify(child.pid as number);
    expect(found?.args).toContain('--user-data-dir=/p');

    const outcome = subject.signalIf(
      child.pid as number,
      'SIGTERM',
      identity => identity.startedAt === found?.startedAt,
    );
    await exited(child);

    expect(outcome).toBe('delivered');
    expect(child.signalCode).toBe('SIGTERM');
    expect(subject.identify(child.pid as number)).toBeUndefined();
  });

  it.skipIf(!onLinux)(
    'should not signal a process the caller does not accept, and call a missing pid gone',
    async () => {
      const child = await idle();
      const subject = systemOrphanChromeInspector();

      expect(subject.signalIf(child.pid as number, 'SIGKILL', () => false)).toBe('rejected');
      expect(child.exitCode).toBeNull();
      expect(child.signalCode).toBeNull();

      child.kill('SIGKILL');
      await exited(child);
      expect(subject.signalIf(child.pid as number, 'SIGKILL', () => true)).toBe('gone');
    },
  );
});

describe('the system process inspector when the process table misbehaves', () => {
  const boot = '/proc/sys/kernel/random/boot_id';
  const stat = (ticks: string): string =>
    `7 (chrome) S ${Array.from({ length: 18 }, () => '0').join(' ')} ${ticks} 0 0`;
  const failure = (code: string): NodeJS.ErrnoException => Object.assign(new Error(code), { code });
  const table = (files: Record<string, string | NodeJS.ErrnoException>, kill?: ProcessTable['kill']): ProcessTable => ({
    readText: file => {
      const found = files[file];
      if (found === undefined) throw failure('ENOENT');
      if (typeof found !== 'string') throw found;
      return found;
    },
    kill: kill ?? (() => undefined),
  });
  const alive = { [boot]: 'boot-a\n', '/proc/7/stat': stat('100'), '/proc/7/cmdline': 'chrome\0--x' };

  it('should read nothing as unreadable when the boot id cannot be read, so nothing is ever signalled', () => {
    const subject = systemOrphanChromeInspector(table({ ...alive, [boot]: failure('EACCES') }));

    expect(subject.identify(7)).toBeUndefined();
    expect(subject.signalIf(7, 'SIGTERM', () => true)).toBe('unreadable');
  });

  it('should tell a vanished process (gone) from one it is not allowed to read (unreadable)', () => {
    const vanished = systemOrphanChromeInspector(table({ ...alive, '/proc/7/cmdline': failure('ENOENT') }));
    const refused = systemOrphanChromeInspector(table({ ...alive, '/proc/7/cmdline': failure('EACCES') }));

    expect(vanished.signalIf(7, 'SIGTERM', () => true)).toBe('gone');
    expect(refused.signalIf(7, 'SIGTERM', () => true)).toBe('unreadable');
  });

  it('should answer a signal the system refuses: ESRCH means it is gone, anything else is denied', () => {
    const killedBy = (code: string) =>
      systemOrphanChromeInspector(
        table(alive, () => {
          throw failure(code);
        }),
      ).signalIf(7, 'SIGTERM', () => true);

    expect(killedBy('ESRCH')).toBe('gone');
    expect(killedBy('EPERM')).toBe('denied');
  });
});

describe('clearing a recorded Chrome', () => {
  const profile = '/state/browser/profile';
  const launched = 'boot:100';
  const holder: ProcessIdentity = { startedAt: launched, args: ['chrome', `--user-data-dir=${profile}`] };

  /** A process table over one pid: what it shows now, and what a signal does to it. */
  function inspector(
    shows: () => ProcessIdentity | undefined,
    onSignal: (signal: string) => void = () => undefined,
  ): OrphanChromeInspector & { readonly signals: string[]; readonly sleeps: number[] } {
    const signals: string[] = [];
    const sleeps: number[] = [];
    return {
      signals,
      sleeps,
      identify: shows,
      signalIf: (_pid, signal, accept) => {
        const found = shows();
        if (found === undefined) return 'gone';
        if (!accept(found)) return 'rejected';
        signals.push(signal);
        onSignal(signal);
        return 'delivered';
      },
      sleep: async milliseconds => {
        sleeps.push(milliseconds);
      },
    };
  }

  it('should refuse a Chrome that is on the recorded launch but not on this profile, and signal nothing', async () => {
    const table = inspector(() => ({ startedAt: launched, args: ['chrome', '--user-data-dir=/elsewhere'] }));

    expect(await clearRecordedChrome(table, { pid: 7, startedAt: launched }, profile)).toBe('refused');
    expect(table.signals).toEqual([]);
  });

  it('should clear a pid that was recycled between the read and the signal, without signalling it', async () => {
    let reads = 0;
    const table = inspector(() => {
      reads += 1;
      return reads === 1 ? holder : { startedAt: 'boot:999', args: ['something-else'] };
    });

    expect(await clearRecordedChrome(table, { pid: 7, startedAt: launched }, profile)).toBe('cleared');
    expect(table.signals).toEqual([]);
  });

  it('should refuse a Chrome that outlives TERM and then KILL, having waited out each stage', async () => {
    const table = inspector(() => holder);

    expect(
      await clearRecordedChrome(table, { pid: 7, startedAt: launched }, profile, { termPolls: 2, killPolls: 3 }),
    ).toBe('refused');
    expect(table.signals).toEqual(['SIGTERM', 'SIGKILL']);
    expect(table.sleeps).toHaveLength(5);
  });
});
