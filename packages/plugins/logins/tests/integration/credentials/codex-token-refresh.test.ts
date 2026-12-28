/**
 * The Codex renewal path, against a real child: a stand-in `codex` on a private PATH that reads the two JSON-RPC lines
 * the daemon writes and answers the way the real app-server was measured to. Only closed-set evidence comes out.
 */
import { afterEach, describe, it } from 'bun:test';
import { THIRD_HARNESS_KEY } from '@ferretry/core-ferrets/contract/testing';
import { bunSpawn, systemClock } from '@ferretry/kernel/host';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { codexTokenRefresh } from '../../../daemon/adapters/credentials/token-refresh.ts';
import {
  type CodexRefreshEvidence,
  classifyCodexRefreshFailure,
} from '../../../daemon/lib/credentials/token-refresh.ts';
import { programAbsent } from '../../../daemon/lib/shared/located-program.ts';

const folders: string[] = [];
afterEach(async () => {
  await Promise.all(folders.splice(0).map(folder => rm(folder, { recursive: true, force: true })));
});

/** A private PATH holding a `codex` script with this body, plus the system tools it needs. */
async function codexOnPath(body: string): Promise<string> {
  const folder = await mkdtemp(join(tmpdir(), 'fy-codex-refresh-'));
  folders.push(folder);
  await writeFile(join(folder, 'codex'), `#!/bin/sh\n${body}\n`, 'utf8');
  await chmod(join(folder, 'codex'), 0o700);
  return `${folder}:/usr/bin:/bin`;
}

/** What the login would be judged as from a refresh attempt that ran and said something; `undefined` when it did not run. */
const verdictOf = (attempt: { readonly outcome: string; readonly evidence?: CodexRefreshEvidence }) =>
  attempt.outcome === 'ran' && attempt.evidence !== undefined
    ? classifyCodexRefreshFailure(attempt.evidence)
    : undefined;

const target = { kind: 'codex', home: '/nonexistent/codex-home' } as never;
const clock = systemClock();
const never = async (): Promise<boolean> => false;

describe('the Codex renewal path', () => {
  it('should leave a Claude login alone, because Claude renews its own on its next use', async () => {
    const refresh = codexTokenRefresh(bunSpawn({ PATH: '/usr/bin:/bin' }), clock);

    const attempt = await refresh.refresh({ kind: 'claude' } as never, never);

    should(attempt.outcome).equal('unavailable');
  });

  it('should refuse a harness it has no renewal for by name, and never start a command for it', async () => {
    const refresh = codexTokenRefresh(bunSpawn({ PATH: '/usr/bin:/bin' }), clock);

    const attempt = await refresh.refresh({ kind: THIRD_HARNESS_KEY } as never, never);

    should(attempt).deepEqual({ outcome: 'unavailable', reason: `${THIRD_HARNESS_KEY} is not supported here` });
  });

  it('should run the Codex `prepare` found, by its path, when no PATH has it', async () => {
    const path = (await codexOnPath('cat >/dev/null & echo "refresh_token_expired" >&2; sleep 1')).split(':')[0];
    const refresh = codexTokenRefresh(bunSpawn({ PATH: '/usr/bin:/bin' }), clock, async () => ({
      found: true,
      path: `${path}/codex`,
    }));

    await refresh.prepare?.();
    const attempt = await refresh.refresh(target, never);

    should(attempt).match({ outcome: 'ran', evidence: { codes: ['refresh_token_expired'] } });
  });

  it('should start nothing when `prepare` found no Codex', async () => {
    const refresh = codexTokenRefresh(bunSpawn({ PATH: '/usr/bin:/bin' }), clock, async () => programAbsent('Codex'));

    await refresh.prepare?.();

    should(await refresh.refresh(target, never)).deepEqual({
      outcome: 'unavailable',
      reason: 'Codex is not on this machine yet.',
    });
  });

  it('should hand back the closed-set words the app-server printed, and nothing else it said', async () => {
    const path = await codexOnPath(
      'cat >/dev/null & echo "secret-looking-payload sk-TESTONLY" ; echo "refresh_token_expired: please sign in" >&2; echo "token refresh failed 401" >&2; sleep 1',
    );
    const refresh = codexTokenRefresh(bunSpawn({ PATH: path }), clock);

    const attempt = await refresh.refresh(target, never);

    should(attempt).deepEqual({
      outcome: 'ran',
      evidence: { codes: ['refresh_token_expired'], unauthorized: true },
    });
    should(JSON.stringify(attempt)).not.containEql('sk-TESTONLY');
  });

  it('should read the refusal RECORDED from the real provider (401, token_expired) as a login that must sign in again', async () => {
    // The two lines the pinned Codex printed on its own stderr when the real token endpoint answered HTTP 401 to a made-up
    // refresh token, word for word (recorded on a real run; nothing of that run's headers or ids is kept here).
    const path = await codexOnPath(
      'cat >/dev/null & echo "Failed to refresh token status=401 Unauthorized" >&2; echo "Failed to refresh token: Your access token could not be refreshed. Please log out and sign in again." >&2; sleep 1',
    );
    const refresh = codexTokenRefresh(bunSpawn({ PATH: path }), clock);

    const attempt = await refresh.refresh(target, never);

    should(attempt).deepEqual({ outcome: 'ran', evidence: { codes: [], unauthorized: true } });
    should(verdictOf(attempt)).equal('rejected');
  });

  it('should NOT judge a login from the recorded words when no 401 stands on a refresh line', async () => {
    const path = await codexOnPath(
      'cat >/dev/null & echo "Failed to refresh token: Your access token could not be refreshed. Please log out and sign in again." >&2; sleep 1',
    );
    const refresh = codexTokenRefresh(bunSpawn({ PATH: path }), clock);

    const attempt = await refresh.refresh(target, never);

    should(verdictOf(attempt)).equal('transient');
  });

  it('should stop at once when the credential says the work is done, killing the child', async () => {
    const path = await codexOnPath('cat >/dev/null; sleep 30');
    const refresh = codexTokenRefresh(bunSpawn({ PATH: path }), clock);

    const attempt = await refresh.refresh(target, async () => true);

    should(attempt).deepEqual({ outcome: 'ran', evidence: { codes: [], unauthorized: false } });
  });

  it('should keep polling a quiet child until it is done, and end it when its deadline passes', async () => {
    // Arrange — the same real clock with the 30 s deadline brought down to what a test can wait for.
    const quick = {
      ...clock,
      after: (_delay: unknown, fn: () => void) => {
        const handle = setTimeout(fn, 150);
        return () => clearTimeout(handle);
      },
    };
    const path = await codexOnPath('cat >/dev/null; sleep 30');
    const refresh = codexTokenRefresh(bunSpawn({ PATH: path }), quick as never);

    // Act
    const attempt = await refresh.refresh(target, never);

    // Assert
    should(attempt).deepEqual({ outcome: 'ran', evidence: { codes: [], unauthorized: false } });
  });

  it('should say the renewal could not be run when there is no codex to run', async () => {
    const refresh = codexTokenRefresh(bunSpawn({ PATH: '/nonexistent-bin' }), clock);

    const attempt = await refresh.refresh(target, never);

    should(attempt).deepEqual({ outcome: 'error', reason: 'the renewal could not be run' });
  });

  it('should keep what it found when a stream dies before the child does', async () => {
    const path = await codexOnPath('cat >/dev/null & echo "invalid_grant" >&2; sleep 1');
    const real = bunSpawn({ PATH: path });
    const dying = {
      ...real,
      start: (...given: Parameters<typeof real.start>) => {
        const handle = real.start(...given);
        return {
          ...handle,
          stdout: new ReadableStream<Uint8Array>({
            start: controller => controller.error(new Error('the pipe broke')),
          }),
        };
      },
    };

    const attempt = await codexTokenRefresh(dying as never, clock).refresh(target, never);

    should(attempt).deepEqual({ outcome: 'ran', evidence: { codes: ['invalid_grant'], unauthorized: false } });
  });

  it('should force file storage, so a Check now can never move the credential into a keyring', async () => {
    // Arrange — a stand-in that records the argument list it was started with.
    const log = join(await mkdtemp(join(tmpdir(), 'fy-codex-argv-')), 'argv');
    folders.push(join(log, '..'));
    const path = await codexOnPath(`printf '%s\\n' "$@" > ${log}; cat >/dev/null; sleep 1`);
    const refresh = codexTokenRefresh(bunSpawn({ PATH: path }), clock);

    // Act — the look says true only once the stand-in's text is IN the file: its `printf > file` makes the file empty first, and a look
    // that only asked "can it be read" passed on that empty file and the assert below read nothing (red by chance, 1 in many).
    await refresh.refresh(
      target,
      async () =>
        await readFile(log, 'utf8').then(
          text => text.includes('app-server'),
          () => false,
        ),
    );

    // Assert — the same key the sign-in passes (credentials-service), and the subcommand it runs.
    const argv = (await readFile(log, 'utf8')).trim().split('\n');
    should(argv).containEql('app-server');
    const at = argv.indexOf('-c');
    should(at).aboveOrEqual(0);
    should(argv[at + 1]).equal('cli_auth_credentials_store="file"');
  });
});

describe('refresh cancellation owns the child lifetime', () => {
  it('never spawns after cancellation', async () => {
    const controller = new AbortController();
    controller.abort();
    let started = false;
    const spawn = {
      start: () => {
        started = true;
        throw new Error('unexpected spawn');
      },
    };
    const result = await codexTokenRefresh(spawn as never, clock).refresh(target, never, controller.signal);
    should(result.outcome).equal('error');
    should(started).be.false();
  });

  it('aborts a real child even when the credential poll never answers', async () => {
    const path = await codexOnPath('exec cat >/dev/null');
    const controller = new AbortController();
    const real = bunSpawn({ PATH: path });
    let exited = false;
    const spawn = {
      ...real,
      start: (...args: Parameters<typeof real.start>) => {
        const child = real.start(...args);
        void child.exited.then(() => {
          exited = true;
        });
        return child;
      },
    };
    const work = codexTokenRefresh(spawn, clock).refresh(target, () => new Promise(() => undefined), controller.signal);
    controller.abort();
    should((await work).outcome).equal('ran');
    should(exited).be.true();
  });

  it('the child deadline ends a real child despite a credential poll that never answers', async () => {
    const path = await codexOnPath('exec cat >/dev/null');
    const quick = {
      ...clock,
      after: (_delay: unknown, fn: () => void) => {
        const timer = setTimeout(fn, 50);
        return () => clearTimeout(timer);
      },
    };
    const result = await codexTokenRefresh(bunSpawn({ PATH: path }), quick as never).refresh(
      target,
      () => new Promise(() => undefined),
    );
    should(result.outcome).equal('ran');
  });
});

describe('refresh child failures still await exit', () => {
  for (const failure of ['write', 'kill'] as const)
    it(`waits for a real child after ${failure} throws`, async () => {
      const path = await codexOnPath('exec cat >/dev/null');
      const real = bunSpawn({ PATH: path });
      let exited = false;
      const spawn = {
        ...real,
        start: (...args: Parameters<typeof real.start>) => {
          const child = real.start(...args);
          void child.exited.then(() => {
            exited = true;
          });
          return {
            ...child,
            write: (chunk: string | Uint8Array) => {
              if (failure === 'write') throw new Error('write');
              child.write(chunk);
            },
            kill: (signal?: string) => {
              child.kill(signal);
              if (failure === 'kill') throw new Error('kill');
            },
          };
        },
      };
      const result = await codexTokenRefresh(spawn, clock).refresh(target, async () => true);
      should(result.outcome).equal(failure === 'write' ? 'error' : 'ran');
      should(exited).be.true();
    });
});
