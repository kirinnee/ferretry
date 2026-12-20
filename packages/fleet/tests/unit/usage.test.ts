import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'bun:test';
import should from 'should';
import {
  claudeStatuslineCommand,
  clampUsagePercent,
  isAtLimit,
  normalizeResetAt,
  PassiveUsageRecordSchema,
  ProviderResponseFingerprintSchema,
  STATUSLINE_RECORD_MAX_SECONDS,
  STATUSLINE_RECORD_MIN_SECONDS,
  statuslineRecordSeconds,
} from '../../src/lib/usage.ts';

describe('fleet usage normalization', () => {
  it('clamps percentages into the public range', () => {
    // Arrange
    const over = 180;

    // Act
    const clamped = clampUsagePercent(over);

    // Assert
    should(clamped).equal(100);
    should(clampUsagePercent(-5)).equal(0);
    should(clampUsagePercent(Number.NaN)).equal(undefined);
  });

  it('normalizes ISO values and epoch seconds into milliseconds', () => {
    // Arrange
    const iso = '2024-01-01T00:00:00.000Z';

    // Act
    const fromIso = normalizeResetAt(iso);
    const fromSeconds = normalizeResetAt(1_704_067_200);

    // Assert
    should(fromIso).equal(1_704_067_200_000);
    should(fromSeconds).equal(1_704_067_200_000);
    should(normalizeResetAt('not a date')).equal(undefined);
  });

  it('exhausts on either known window reaching the threshold', () => {
    // Arrange
    const exhausted = { usedPercent: 100, resetAt: 1_700_000_000_000 };
    const spare = { usedPercent: 20, resetAt: 1_700_100_000_000 };

    // Act / Assert
    should(isAtLimit(exhausted, spare)).equal(true);
    should(isAtLimit(spare, exhausted)).equal(true);
    should(isAtLimit(spare, spare)).equal(false);
    should(isAtLimit(undefined, undefined)).equal(false);
    should(isAtLimit(spare, undefined, 20)).equal(true);
  });

  it('keeps provider-controlled response text outside the public fingerprint schema', () => {
    // Arrange — persistence validates this schema, so accepting one arbitrary value here would give
    // an edge response a durable free-text channel despite the producer's own categorization.
    const fingerprint = {
      status: 401,
      contentType: 'application/json',
      headerNames: ['content-type'],
      bodyLength: 2,
      bodySha256: 'a'.repeat(64),
      json: { type: 'object', fields: [{ path: 'error.type', type: 'string' }] },
    };
    const parse =
      (patch: Record<string, unknown>): (() => unknown) =>
      () =>
        ProviderResponseFingerprintSchema.parse({ ...fingerprint, ...patch });

    // Act / Assert
    should(parse({ contentType: 'application/opaque-secret' })).throw();
    should(parse({ headerNames: ['x-opaque-secret'] })).throw();
    should(parse({ headers: { server: 'opaque-secret' } })).throw();
    should(parse({ json: { type: 'object', fields: [{ path: 'opaque-secret', type: 'string' }] } })).throw();
    should(parse({ json: { type: 'object', fields: [], errorCode: 'opaque-secret' } })).throw();
  });
});

describe('statuslineRecordSeconds', () => {
  it('should be half the usage interval, never below 10 s nor above 60 s', () => {
    should(statuslineRecordSeconds(30)).equal(15);
    should(statuslineRecordSeconds(60)).equal(30);
    should(statuslineRecordSeconds(1)).equal(STATUSLINE_RECORD_MIN_SECONDS);
    should(statuslineRecordSeconds(300)).equal(STATUSLINE_RECORD_MAX_SECONDS);
  });

  it('should use the schema default interval when none is declared or it is unusable', () => {
    should(statuslineRecordSeconds(undefined)).equal(30);
    should(statuslineRecordSeconds(0)).equal(30);
    should(statuslineRecordSeconds(Number.NaN)).equal(30);
  });
});

describe('claudeStatuslineCommand', () => {
  it('should spell the plain command from the derived binary name', () => {
    const command = claudeStatuslineCommand('fy');
    should(command.endsWith("; exec 'fy' statusline")).be.true();
    should(command).containEql('exit 0');
    should(claudeStatuslineCommand('fy', '   ')).equal(command);
  });

  it("should chain the person's own command as one inert word, never replace it", () => {
    const command = claudeStatuslineCommand('fy', " echo 'hi' $(whoami) ");
    const own = "'echo '\\''hi'\\'' $(whoami)'";
    should(command).containEql(`exec sh -c ${own}`);
    should(command.endsWith(`; exec 'fy' statusline --then ${own}`)).be.true();
  });

  describe('as a shell script', () => {
    let directory: string;
    const now = (): number => Math.floor(Date.now() / 1000);
    const stamp = (): string => join(directory, 'state', 'statusline-work.stamp');
    const lock = (): string => join(directory, 'state', 'statusline-work.lock');
    const starts = (): string[] =>
      (existsSync(join(directory, 'fy.log')) ? readFileSync(join(directory, 'fy.log'), 'utf8') : '')
        .split('\n')
        .filter(Boolean);
    const environment = (extra: Record<string, string>): Record<string, string> => ({
      PATH: `${join(directory, 'bin')}:/usr/bin:/bin`,
      ...extra,
    });
    const run = (command: string, extra: Record<string, string>) =>
      spawnSync('sh', ['-c', command], { input: '{"rate_limits":{}}', encoding: 'utf8', env: environment(extra) });
    const runAsync = async (command: string, extra: Record<string, string>): Promise<void> => {
      const child = spawn('sh', ['-c', command], { env: environment(extra), stdio: ['pipe', 'ignore', 'ignore'] });
      child.stdin.on('error', () => undefined);
      child.stdin.end('{"rate_limits":{}}');
      await new Promise<void>(resolve => child.on('close', () => resolve()));
    };
    const known = (): Record<string, string> => ({ FY_HOME: directory, FY_CREDENTIAL: 'work' });
    /** A stamp as if the last start was `ageSeconds` ago. */
    const stampedAgo = (ageSeconds: number): void => writeFileSync(stamp(), `${now() - ageSeconds}\n`);

    beforeEach(() => {
      directory = mkdtempSync(join(tmpdir(), 'statusline-'));
      mkdirSync(join(directory, 'bin'));
      mkdirSync(join(directory, 'state'));
      const fake = join(directory, 'bin', 'fy');
      // A real start is slow; the pause keeps a racing second start inside the first one's window.
      writeFileSync(fake, `#!/bin/sh\ncat >/dev/null\nsleep 0.2\necho "ran $*" >> '${join(directory, 'fy.log')}'\n`);
      chmodSync(fake, 0o755);
    });
    afterEach(() => rmSync(directory, { recursive: true, force: true }));

    it('should start fy once, then only the own command within the window, with the same stdin and exit code', () => {
      // Arrange
      const command = claudeStatuslineCommand('fy', 'wc -c; exit 7');

      // Act
      const first = run(command, known());
      const second = run(command, known());

      // Assert
      should(starts()).deepEqual(['ran statusline --then wc -c; exit 7']);
      should(first.status).equal(0);
      should(second.stdout.trim()).equal('18');
      should(second.status).equal(7);
      should(existsSync(lock())).be.false();
    });

    it('should start fy again once the stamp is a window old, and for another credential', () => {
      // Arrange
      const command = claudeStatuslineCommand('fy');
      run(command, known());
      stampedAgo(31);

      // Act
      run(command, known());
      run(command, { ...known(), FY_CREDENTIAL: 'play' });

      // Assert
      should(starts()).have.length(3);
    });

    it.each([
      { interval: 60, window: 30 },
      { interval: 30, window: 15 },
    ])('should keep a $window s window for a $interval s usage interval', ({ interval, window }) => {
      // Arrange
      const command = claudeStatuslineCommand('fy', undefined, interval);

      // Act
      stampedAgo(window - 3);
      run(command, known());
      const inside = starts().length;
      stampedAgo(window + 1);
      run(command, known());

      // Assert
      should(inside).equal(0);
      should(starts()).have.length(1);
    });

    it('should start fy again when the stamp is from the future or unreadable', () => {
      // Arrange
      const command = claudeStatuslineCommand('fy');
      writeFileSync(stamp(), `${now() + 3600}\n`);
      run(command, known());
      writeFileSync(stamp(), 'garbage\n');

      // Act
      run(command, known());

      // Assert
      should(starts()).have.length(2);
    });

    it('should treat a stamp a few seconds ahead (a session whose clock read ran just earlier) as current', () => {
      // Arrange
      const command = claudeStatuslineCommand('fy');
      writeFileSync(stamp(), `${now() + 2}\n`);

      // Act
      run(command, known());

      // Assert
      should(starts()).have.length(0);
    });

    it('should start fy exactly once when many sessions see an expired stamp at the same moment', async () => {
      // Arrange
      const command = claudeStatuslineCommand('fy', 'true');

      for (const round of [1, 2, 3]) {
        // Act
        stampedAgo(120);
        await Promise.all(Array.from({ length: 12 }, () => runAsync(command, known())));

        // Assert
        should(starts()).have.length(round);
        should(existsSync(lock())).be.false();
      }
    });

    it('should start fy exactly once when many sessions race with no stamp at all', async () => {
      // Arrange
      const command = claudeStatuslineCommand('fy');

      // Act
      await Promise.all(Array.from({ length: 12 }, () => runAsync(command, known())));

      // Assert
      should(starts()).have.length(1);
    });

    it('should leave a fresh claim alone, and recover one abandoned by a killed session', () => {
      // Arrange
      const command = claudeStatuslineCommand('fy');
      mkdirSync(lock());
      writeFileSync(join(lock(), 't'), `${now()}\n`);

      // Act
      run(command, known());
      const whileHeld = starts().length;
      writeFileSync(join(lock(), 't'), `${now() - 30}\n`);
      run(command, known());
      const recovering = starts().length;
      run(command, known());

      // Assert
      should(whileHeld).equal(0);
      should(recovering).equal(0);
      should(existsSync(lock())).be.false();
      should(starts()).have.length(1);
    });

    /** The lock directory as if it was made `ageSeconds` ago. */
    const lockAged = (ageSeconds: number): void => {
      const then = new Date(Date.now() - ageSeconds * 1000);
      utimesSync(lock(), then, then);
    };

    it.each([
      { name: 'no time at all', time: undefined },
      { name: 'an empty time (killed after truncating it)', time: '' },
      { name: 'a malformed time', time: 'garbage\n' },
    ])('should recover a claim with $name once the lock is old, and never write its time itself', ({ time }) => {
      // Arrange
      const command = claudeStatuslineCommand('fy');
      mkdirSync(lock());
      if (time !== undefined) writeFileSync(join(lock(), 't'), time);

      // Act
      run(command, known());
      const whileFresh = starts().length;
      const timeWritten = existsSync(join(lock(), 't')) && readFileSync(join(lock(), 't'), 'utf8') !== (time ?? '');
      lockAged(300);
      run(command, known());
      const recovering = starts().length;
      run(command, known());

      // Assert
      should(whileFresh).equal(0);
      should(timeWritten).be.false();
      should(recovering).equal(0);
      should(existsSync(lock())).be.false();
      should(starts()).have.length(1);
    });

    it('should recover a claim whose time is in the future (the clock moved back), but not one a few seconds ahead', () => {
      // Arrange
      const command = claudeStatuslineCommand('fy');
      mkdirSync(lock());
      writeFileSync(join(lock(), 't'), `${now() + 5}\n`);

      // Act
      run(command, known());
      const nearby = starts().length;
      writeFileSync(join(lock(), 't'), `${now() + 3600}\n`);
      run(command, known());
      const recovering = starts().length;
      run(command, known());

      // Assert
      should(nearby).equal(0);
      should(recovering).equal(0);
      should(existsSync(lock())).be.false();
      should(starts()).have.length(1);
    });

    it('should start fy every time when it cannot tell the credential or the state home', () => {
      // Arrange
      const command = claudeStatuslineCommand('fy');

      // Act
      run(command, {});
      run(command, { FY_HOME: directory });

      // Assert
      should(starts()).have.length(2);
    });

    it('should start fy every time when the state directory cannot be written', () => {
      // Arrange
      const command = claudeStatuslineCommand('fy');
      rmSync(join(directory, 'state'), { recursive: true });

      // Act
      run(command, known());
      run(command, known());

      // Assert
      should(starts()).have.length(2);
    });
  });
});

describe('PassiveUsageRecordSchema', () => {
  it('should accept a reading with unknown windows and refuse an unknown version or source', () => {
    should(PassiveUsageRecordSchema.parse({ version: 1, source: 'codex-rollout', at: 5 })).deepEqual({
      version: 1,
      source: 'codex-rollout',
      at: 5,
    });
    should(PassiveUsageRecordSchema.safeParse({ version: 2, source: 'codex-rollout', at: 5 }).success).be.false();
    should(PassiveUsageRecordSchema.safeParse({ version: 1, source: 'guess', at: 5 }).success).be.false();
  });
});
