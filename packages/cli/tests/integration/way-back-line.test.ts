/**
 * The way back counts only when the REAL old thing accepts the line: the printed `curl ... | ... bash` line is run under dash
 * (Debian's `sh`) against a stand-in `curl` that hands out Ferretry 4.297.4's own installer (kept as a fixture, byte for byte) and a
 * stand-in release, and the 4.297.4 stand-in programs must land in the folder the line names. `sh -n` would only prove it parses.
 */
import { afterEach, describe, it } from 'bun:test';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { wayBackLine } from '../../src/adapters/daemon/foreign-home.ts';

const roots: string[] = [];
afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const DASH = Bun.which('dash');
const OS_OK = process.platform === 'linux';
const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';

/** A sandbox: HOME, a PATH whose first entry is the stand-in curl, the release files and the real installer. */
function sandbox() {
  const root = mkdtempSync(join(tmpdir(), 'fy-wayback-'));
  roots.push(root);
  const home = join(root, 'home');
  const bin = join(root, 'bin');
  const rel = join(root, 'release');
  mkdirSync(home, { recursive: true });
  mkdirSync(bin);
  mkdirSync(rel);
  const contents = join(root, 'contents');
  mkdirSync(contents);
  for (const name of ['fy', 'fyd']) {
    writeFileSync(join(contents, name), `#!/bin/sh\necho "${name} 4.297.4 stand-in"\n`);
    chmodSync(join(contents, name), 0o755);
  }
  const archive = `fy_linux_${arch}.tar.gz`;
  const made = Bun.spawnSync(['tar', '-czf', join(rel, archive), '-C', contents, 'fy', 'fyd']);
  should(made.exitCode).equal(0);
  const digest = createHash('sha256')
    .update(readFileSync(join(rel, archive)))
    .digest('hex');
  writeFileSync(join(rel, 'checksums.txt'), `${digest}  ${archive}\n`);
  writeFileSync(join(rel, 'install.sh'), readFileSync(join(import.meta.dir, 'support', 'v4-297-4-install.fixture')));
  // The stand-in curl: serves only the three files, and says plainly for anything else.
  writeFileSync(
    join(bin, 'curl'),
    `#!/bin/sh
out=""; url=""
while [ $# -gt 0 ]; do
  case "$1" in
  -o) out="$2"; shift 2 ;;
  http*) url="$1"; shift ;;
  *) shift ;;
  esac
done
name="\${url##*/}"
[ -f "${rel}/$name" ] || { echo "stand-in curl: no $url" >&2; exit 22; }
case "$url" in
*/releases/download/v4.297.4/*) ;;
*) echo "stand-in curl: not the 4.297.4 release: $url" >&2; exit 22 ;;
esac
if [ -n "$out" ]; then cp "${rel}/$name" "$out"; else cat "${rel}/$name"; fi
`,
  );
  chmodSync(join(bin, 'curl'), 0o755);
  // The stand-in fy the way back ends by calling: it only logs, so a test can count the restarts.
  writeFileSync(join(bin, 'fy'), `#!/bin/sh\necho "\$*" >> "${join(root, 'fy.log')}"\n`);
  chmodSync(join(bin, 'fy'), 0o755);
  return { root, home, bin };
}

function lineFor(directory: string | undefined, defaultBinDirectory: string): string {
  const line = wayBackLine(
    directory === undefined ? { kind: 'unknown', reason: 'x' } : { kind: 'standalone', directory },
    defaultBinDirectory,
  );
  should(line.split('\n').length).equal(1);
  should(line.endsWith(' && fy daemon restart')).equal(true);
  return line;
}

function runUnderDash(line: string, home: string, bin: string) {
  return Bun.spawnSync([DASH ?? 'dash', '-c', line], {
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home },
    stdin: new Blob(['']),
  });
}

describe('the way back line, run for real under dash against Ferretry 4.297.4’s own installer', () => {
  it.skipIf(DASH === null || !OS_OK)('should land the 4.297.4 programs in ~/.local/bin for the default folder', () => {
    const { home, bin } = sandbox();
    const line = lineFor(join(home, '.local', 'bin'), join(home, '.local', 'bin'));
    should(line).not.containEql('BIN_DIR');
    const result = runUnderDash(line, home, bin);
    should(result.exitCode).equal(0, result.stderr.toString());
    should(existsSync(join(home, '.local', 'bin', 'fy'))).equal(true);
    should(existsSync(join(home, '.local', 'bin', 'fyd'))).equal(true);
  });

  it.skipIf(DASH === null || !OS_OK)(
    'should put them back where fy lives when that is another folder (a space and a quote in it)',
    () => {
      const { root, home, bin } = sandbox();
      const elsewhere = join(root, 'my tools', "it's here");
      const line = lineFor(elsewhere, join(home, '.local', 'bin'));
      should(line).containEql('BIN_DIR=');
      const result = runUnderDash(line, home, bin);
      should(result.exitCode).equal(0, result.stderr.toString());
      should(existsSync(join(elsewhere, 'fy'))).equal(true);
      should(existsSync(join(elsewhere, 'fyd'))).equal(true);
      should(existsSync(join(home, '.local', 'bin', 'fy'))).equal(false);
    },
  );
});

describe('the way back is ONE line: a command that asks for something cannot eat a second line', () => {
  /** Stand-ins: curl (writes the file), sudo (READS A LINE from its input as a password, then runs the rest), apt, dpkg, fy (logs). */
  function boxWithSudoPassword() {
    const root = mkdtempSync(join(tmpdir(), 'fy-sudo-'));
    roots.push(root);
    const bin = join(root, 'bin');
    mkdirSync(bin);
    const log = join(root, 'calls.log');
    const tool = (name: string, body: string) => {
      writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
      chmodSync(join(bin, name), 0o755);
    };
    tool('curl', `echo "curl $*" >> "${log}"`);
    tool('dpkg', 'echo amd64');
    tool('sudo', `read -r password || password=; echo "sudo password-line=[$password]" >> "${log}"; exec "$@"`);
    tool('apt', `echo "apt $*" >> "${log}"`);
    tool('fy', `echo "fy $*" >> "${log}"`);
    return { root, bin, log };
  }
  const restarts = (log: string) =>
    readFileSync(log, 'utf8')
      .split('\n')
      .filter(line => line === 'fy daemon restart').length;

  it.skipIf(!OS_OK)(
    'should run fy daemon restart once when the deb line is pasted and sudo asks for a password',
    () => {
      const { bin, log } = boxWithSudoPassword();
      const line = wayBackLine({ kind: 'system-package', manager: 'apt' } as Parameters<typeof wayBackLine>[0]);
      should(line.split('\n').length).equal(1);
      // A terminal paste: the script is typed into bash's input, the password after it, nothing else.
      const result = Bun.spawnSync(['bash'], {
        env: { PATH: `${bin}:/usr/bin:/bin` },
        stdin: new Blob([`${line}\npassword\n`]),
      });
      should(result.exitCode).equal(0, result.stderr.toString());
      should(restarts(log)).equal(1);
      should(readFileSync(log, 'utf8')).containEql('apt install -y --allow-downgrades');
    },
  );

  it.skipIf(!OS_OK)('should be red for the old three-line block: the restart line is eaten as the password', () => {
    const { bin, log } = boxWithSudoPassword();
    const oldBlock = [
      'curl -fsSLO https://example.invalid/fy.deb',
      'sudo apt install --allow-downgrades ./fy.deb',
      'fy daemon restart',
    ].join('\n');
    Bun.spawnSync(['bash'], { env: { PATH: `${bin}:/usr/bin:/bin` }, stdin: new Blob([`${oldBlock}\npassword\n`]) });
    should(restarts(log)).equal(0);
  });
});
