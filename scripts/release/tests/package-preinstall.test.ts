/** `scripts/release/package-preinstall.sh`: a deb or rpm of Ferretry 5 that would replace a Ferretry 4 is refused before anything is unpacked. */
import { afterEach, describe, expect, test } from 'bun:test';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = join(import.meta.dir, '..', 'package-preinstall.sh');
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Runs the script with `args`; \`rpmVersion\` is what a stub \`rpm -q\` says the installed package is (or nothing). */
function run(args: string[], rpmVersion?: string) {
  const dir = mkdtempSync(join(tmpdir(), 'preinst-'));
  dirs.push(dir);
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  if (rpmVersion !== undefined) {
    // Answers only the question the script may ask, `rpm -q fy`, in rpm's real shape (name-version-release.arch); any other question (a
    // `--qf` format, another package) gets nothing, as a script that leans on a macro would find out.
    writeFileSync(
      join(bin, 'rpm'),
      `#!/bin/sh\n[ "$*" = "-q fy" ] && printf 'fy-%s-1.x86_64\\n' '${rpmVersion}'\nexit 0\n`,
    );
    chmodSync(join(bin, 'rpm'), 0o755);
  }
  const result = Bun.spawnSync(['sh', SCRIPT, ...args], { env: { PATH: `${bin}:/usr/bin:/bin` } });
  return { code: result.exitCode, err: result.stderr.toString() };
}

describe('package-preinstall.sh', () => {
  test('holds no percent sign: rpm expands macros in a script it carries, so a version macro would name the NEW package', () => {
    expect(readFileSync(SCRIPT, 'utf8')).not.toContain('%');
  });

  test('reads the installed rpm only as `rpm -q fy`, in the real shapes (4.297.4, 5.0.0, 5.0.0~rc.1)', () => {
    expect(run(['2'], '4.297.4').code).toBe(1);
    expect(run(['2'], '5.0.0').code).toBe(0);
    expect(run(['2'], '5.0.0~rc.1').code).toBe(0);
  });

  test('a deb upgrade from 4.x is refused with the sentence, nothing said about changing anything', () => {
    const result = run(['upgrade', '4.297.4']);
    expect(result.code).toBe(1);
    expect(result.err).toContain('Nothing was changed');
    expect(result.err).toContain('fy daemon uninstall');
    expect(result.err).toContain('restart the computer');
  });

  test('a deb install with a 4.x version named (version 4 was REMOVED, only leftovers) goes on: our own words say to install 5 then', () => {
    expect(run(['install', '4.291.18']).code).toBe(0);
  });

  test('dpkg undoing a failed upgrade calls the preinst of the package already installed: abort-upgrade never refuses', () => {
    expect(run(['abort-upgrade', '4.297.4']).code).toBe(0);
    expect(run(['abort-upgrade', '5.0.0']).code).toBe(0);
  });

  test('a deb first install, and an upgrade from 5.x, go on', () => {
    expect(run(['install']).code).toBe(0);
    expect(run(['upgrade', '5.0.0']).code).toBe(0);
  });

  test('an rpm upgrade (count 2) over 4.x is refused; a first install (1) and an upgrade over 5.x go on', () => {
    expect(run(['2'], '4.297.4').code).toBe(1);
    expect(run(['1']).code).toBe(0);
    expect(run(['2'], '5.0.0').code).toBe(0);
  });
});
