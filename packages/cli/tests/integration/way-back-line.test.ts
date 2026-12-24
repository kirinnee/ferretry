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
import { wayBackLines } from '../../src/adapters/daemon/foreign-home.ts';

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
  return { root, home, bin };
}

function lineFor(directory: string | undefined, defaultBinDirectory: string): string {
  const lines = wayBackLines(
    directory === undefined ? { kind: 'unknown', reason: 'x' } : { kind: 'standalone', directory },
    defaultBinDirectory,
  );
  should(lines.length).equal(1);
  return lines[0] ?? '';
}

function runUnderDash(line: string, home: string, bin: string) {
  return Bun.spawnSync([DASH ?? 'dash', '-c', line], {
    env: { PATH: `${bin}:/usr/bin:/bin`, HOME: home },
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
