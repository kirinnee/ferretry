import { spawnSync } from 'node:child_process';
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

describe('claudeStatuslineCommand', () => {
  it('should spell the plain command from the derived binary name', () => {
    const command = claudeStatuslineCommand('fy');
    should(command.endsWith("; exec 'fy' statusline")).be.true();
    should(command).containEql('&& exit 0');
    should(claudeStatuslineCommand('fy', '   ')).equal(command);
  });

  it("should chain the person's own command as one inert word, never replace it", () => {
    const command = claudeStatuslineCommand('fy', " echo 'hi' $(whoami) ");
    const own = "'echo '\\''hi'\\'' $(whoami)'";
    should(command).containEql(`&& exec sh -c ${own}`);
    should(command.endsWith(`; exec 'fy' statusline --then ${own}`)).be.true();
  });

  describe('as a shell script', () => {
    let directory: string;
    const log = (): string =>
      existsSync(join(directory, 'fy.log')) ? readFileSync(join(directory, 'fy.log'), 'utf8') : '';
    const run = (command: string, environment: Record<string, string>) =>
      spawnSync('sh', ['-c', command], {
        input: '{"rate_limits":{}}',
        encoding: 'utf8',
        env: { PATH: `${join(directory, 'bin')}:/usr/bin:/bin`, ...environment },
      });
    const known = (): Record<string, string> => ({ FY_HOME: directory, FY_CREDENTIAL: 'work' });

    beforeEach(() => {
      directory = mkdtempSync(join(tmpdir(), 'statusline-'));
      mkdirSync(join(directory, 'bin'));
      mkdirSync(join(directory, 'state'));
      const fake = join(directory, 'bin', 'fy');
      writeFileSync(fake, `#!/bin/sh\ncat >/dev/null\necho "ran $*" >> '${join(directory, 'fy.log')}'\n`);
      chmodSync(fake, 0o755);
    });
    afterEach(() => rmSync(directory, { recursive: true, force: true }));

    it('should start fy once, then only the own command within the minute, with the same stdin and exit code', () => {
      // Arrange
      const command = claudeStatuslineCommand('fy', 'wc -c; exit 7');

      // Act
      const first = run(command, known());
      const second = run(command, known());

      // Assert
      should(log()).equal('ran statusline --then wc -c; exit 7\n');
      should(first.status).equal(0);
      should(second.stdout.trim()).equal('18');
      should(second.status).equal(7);
    });

    it('should start fy again once the stamp is a minute old, and for another credential', () => {
      // Arrange
      const command = claudeStatuslineCommand('fy');
      run(command, known());
      const stamp = join(directory, 'state', 'statusline-work.stamp');
      const old = new Date(Date.now() - 61_000);
      utimesSync(stamp, old, old);

      // Act
      run(command, known());
      run(command, { ...known(), FY_CREDENTIAL: 'play' });

      // Assert
      should(log().split('\n').filter(Boolean)).have.length(3);
    });

    it('should start fy every time when it cannot tell the credential or the state home', () => {
      // Arrange
      const command = claudeStatuslineCommand('fy');

      // Act
      run(command, {});
      run(command, { FY_HOME: directory });

      // Assert
      should(log().split('\n').filter(Boolean)).have.length(2);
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
