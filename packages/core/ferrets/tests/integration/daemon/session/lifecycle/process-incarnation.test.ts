import { describe, it } from 'bun:test';
import should from 'should';
import {
  type IncarnationSpawn,
  processIncarnationFor,
} from '../../../../../daemon/adapters/session/lifecycle/process-incarnation.ts';

const STAT = `4242 (a b) S ${Array.from({ length: 18 }, () => '0').join(' ')} 987654 0 0`;
const never: IncarnationSpawn = {
  run: async () => {
    throw new Error('ps must not run here');
  },
};

describe('processIncarnationFor', () => {
  it('should read a Linux process start from the kernel host facts, never from a path of its own', async () => {
    // Arrange
    const asked: [number | 'self', string][] = [];
    const host = {
      platform: 'linux',
      procFile: async (pid: number | 'self', file: string) => {
        asked.push([pid, file]);
        return STAT;
      },
    };

    // Act
    const ticks = await processIncarnationFor(host, never).startOf(4242);

    // Assert
    should(ticks).equal(987654);
    should(asked).deepEqual([[4242, 'stat']]);
  });

  it('should answer nothing for a Linux process that has gone', async () => {
    // Arrange
    const host = {
      platform: 'linux',
      procFile: async () => {
        throw new Error('ENOENT');
      },
    };

    // Act / Assert
    should(await processIncarnationFor(host, never).startOf(1)).be.undefined();
  });

  it('should read a macOS start from ps run through the kernel spawn with a fixed locale and zone', async () => {
    // Arrange
    const calls: { program: string; args: readonly string[]; env: unknown }[] = [];
    const spawn: IncarnationSpawn = {
      run: async (program, args, options) => {
        calls.push({ program, args, env: options?.env });
        return { exitCode: 0, signal: null, stdout: 'Mon Aug  3 10:11:12 2026\n', stderr: '' };
      },
    };

    // Act
    const seconds = await processIncarnationFor({ platform: 'darwin', procFile: never.run as never }, spawn).startOf(
      77,
    );

    // Assert
    should(seconds).equal(Date.UTC(2026, 7, 3, 10, 11, 12) / 1000);
    should(calls).deepEqual([{ program: 'ps', args: ['-o', 'lstart=', '-p', '77'], env: { LC_ALL: 'C', TZ: 'UTC0' } }]);
  });

  it('should answer nothing when ps fails or the pid is not a positive integer, without running ps for the latter', async () => {
    // Arrange
    const failing: IncarnationSpawn = { run: async () => ({ exitCode: 1, signal: null, stdout: '', stderr: '' }) };
    const host = { platform: 'darwin', procFile: never.run as never };

    // Act / Assert
    should(await processIncarnationFor(host, failing).startOf(77)).be.undefined();
    should(await processIncarnationFor(host, never).startOf(0)).be.undefined();
  });

  it('should answer nothing when ps cannot be run at all', async () => {
    // Arrange: `never` throws as a spawn that cannot start would.
    const host = { platform: 'darwin', procFile: never.run as never };

    // Act / Assert
    should(await processIncarnationFor(host, never).startOf(77)).be.undefined();
  });

  it('should refuse to start sessions on a platform it cannot prove processes on, saying which', async () => {
    // Arrange
    const subject = processIncarnationFor({ platform: 'freebsd', procFile: never.run as never }, never);

    // Act / Assert
    await should(subject.startOf(1)).rejectedWith(/sessions cannot start on freebsd/u);
  });
});

describe('processIncarnationFor probe', () => {
  const failing = (code: string) => ({
    platform: 'linux',
    procFile: async () => {
      throw Object.assign(new Error(code), { code });
    },
  });

  it('should say a Linux process is running, with its start, or running with none when the start cannot be read', async () => {
    // Arrange
    const readable = { platform: 'linux', procFile: async () => STAT };
    const unreadable = { platform: 'linux', procFile: async () => 'garbage' };

    // Act / Assert
    should(await processIncarnationFor(readable, never).probe(4242)).eql({ state: 'running', start: 987654 });
    should(await processIncarnationFor(unreadable, never).probe(4242)).eql({ state: 'running', start: undefined });
  });

  it('should say gone only when the host says there is no such process, and unknown for any other error', async () => {
    // Act / Assert
    should(await processIncarnationFor(failing('ENOENT'), never).probe(4242)).eql({ state: 'gone' });
    should(await processIncarnationFor(failing('ESRCH'), never).probe(4242)).eql({ state: 'gone' });
    should(await processIncarnationFor(failing('EACCES'), never).probe(4242)).eql({ state: 'unknown' });
    should(await processIncarnationFor(failing('EMFILE'), never).probe(4242)).eql({ state: 'unknown' });
    should(await processIncarnationFor(failing('ENOENT'), never).probe(-1)).eql({ state: 'unknown' });
  });

  it('should read ps on macOS: a start when it answers, gone when ps says nothing is there, unknown otherwise', async () => {
    // Arrange
    const ps = (
      result: { exitCode: number | null; stdout: string; stderr?: string; signal?: string | null } | Error,
    ): IncarnationSpawn => ({
      run: (async () => {
        if (result instanceof Error) throw result;
        return { stderr: '', signal: null, ...result };
      }) as never,
    });
    const host = { platform: 'darwin', procFile: never.run as never };

    // Act / Assert
    should(await processIncarnationFor(host, ps({ exitCode: 0, stdout: 'Sat Sep  6 18:48:09 2026\n' })).probe(77)).eql({
      state: 'running',
      start: Date.parse('2026-09-06T18:48:09Z') / 1000,
    });
    should(await processIncarnationFor(host, ps({ exitCode: 1, stdout: '' })).probe(77)).eql({ state: 'gone' });
    should(await processIncarnationFor(host, ps({ exitCode: 2, stdout: '' })).probe(77)).eql({ state: 'unknown' });
    should(await processIncarnationFor(host, ps(new Error('no ps'))).probe(77)).eql({ state: 'unknown' });
  });

  it('should keep a lease when ps exits 1 with a message, is missing, is killed or times out: only a silent exit 1 is gone', async () => {
    // Arrange
    const ps = (result: object | Error): IncarnationSpawn => ({
      run: (async () => {
        if (result instanceof Error) throw result;
        return { exitCode: 1, signal: null, stdout: '', stderr: '', ...result };
      }) as never,
    });
    const host = { platform: 'darwin', procFile: never.run as never };
    const probe = async (result: object | Error) => await processIncarnationFor(host, ps(result)).probe(77);

    // Act / Assert
    should(await probe({})).eql({ state: 'gone' });
    should(await probe({ stderr: 'ps: malloc failed\n' })).eql({ state: 'unknown' });
    should(await probe({ stdout: 'something' })).eql({ state: 'unknown' });
    should(await probe(Object.assign(new Error('spawn ps ENOENT'), { code: 'ENOENT' }))).eql({ state: 'unknown' });
    should(await probe({ exitCode: null, signal: 'SIGKILL' })).eql({ state: 'unknown' });
    should(await probe({ exitCode: null, signal: 'SIGTERM' })).eql({ state: 'unknown' });
  });

  it('should confirm nothing on a platform it cannot prove processes on', async () => {
    // Act / Assert
    should(await processIncarnationFor({ platform: 'freebsd', procFile: never.run as never }, never).probe(1)).eql({
      state: 'unknown',
    });
  });
});
