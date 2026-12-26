/**
 * `scripts/release/merge-check.sh`: the read-only check run just before the 5.0 merge commit goes to main. Small real git
 * repositories stand in for GitHub (a bare repository is `origin`); the checked commit carries the REAL hosted-app-origin and
 * verify-pwa-release scripts and a throwaway signing key, and the live record is a local folder signed with that key (or a stub
 * `curl` for the transport cases). Each check has a case that turns it red on its own.
 */
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, sign } from 'node:crypto';
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, test } from 'bun:test';

const REPO = join(import.meta.dir, '..', '..', '..');
const SCRIPT = join(REPO, 'scripts', 'release', 'merge-check.sh');
const ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.invalid',
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
};

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  const run = Bun.spawnSync(['git', ...args], { cwd, env: ENV });
  if (run.exitCode !== 0) throw new Error(`git ${args.join(' ')}: ${run.stderr.toString()}`);
  return run.stdout.toString().trim();
}

function write(work: string, path: string, text: string): void {
  mkdirSync(join(work, path, '..'), { recursive: true });
  writeFileSync(join(work, path), text);
}

function copyReal(work: string, path: string): void {
  mkdirSync(join(work, path, '..'), { recursive: true });
  copyFileSync(join(REPO, path), join(work, path));
  chmodSync(join(work, path), 0o755);
}

function commit(work: string, message: string): string {
  git(work, 'add', '-A');
  git(work, 'commit', '-q', '--allow-empty', '-m', message);
  return git(work, 'rev-parse', 'HEAD');
}

const b64url = (buffer: Buffer): string => buffer.toString('base64url');

interface Keys {
  readonly publicPem: string;
  readonly privatePem: string;
}
function newKeys(): Keys {
  const pair = generateKeyPairSync('ed25519');
  return {
    publicPem: pair.publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    privatePem: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

/** The signature line the verifier reads: `<fingerprint of the public key>.<signature over the manifest bytes>`. */
function signature(keys: Keys, manifest: string): string {
  const der = createPublicKey(keys.publicPem).export({ type: 'spki', format: 'der' });
  const fingerprint = b64url(createHash('sha256').update(der).digest());
  return `${fingerprint}.${b64url(sign(null, Buffer.from(manifest), createPrivateKey(keys.privatePem)))}`;
}

interface World {
  readonly root: string;
  readonly work: string;
  readonly live: string;
  readonly keys: Keys;
  /** The good merge commit: 5.0's tree, main's Casks/, main merged in with `-s ours`. */
  readonly candidate: string;
  /** A folder holding a record for `commit`, signed with `keys` (the world's own by default). */
  readonly record: (commit: string, keys?: Keys, trailing?: string, signTrailing?: boolean) => string;
}

function world(): World {
  const root = mkdtempSync(join(tmpdir(), 'merge-check-'));
  dirs.push(root);
  const origin = join(root, 'origin.git');
  const work = join(root, 'work');
  const keys = newKeys();
  git(root, 'init', '-q', '--bare', origin);
  git(root, 'init', '-q', '-b', 'base', work);
  write(work, 'Casks/ferretry.rb', 'version "4.291.18"\n');
  write(work, 'scripts/release/everyone-major', '4\n');
  write(work, 'app.txt', 'v4\n');
  for (const path of [
    'scripts/ci/hosted-app-origin.sh',
    'scripts/ci/verify-pwa-release.sh',
    'packages/core/kernel/contract/hosted-app.ts',
  ])
    copyReal(work, path);
  write(work, 'packages/app/release-signing-key.preview.pub', keys.publicPem);
  // the same key in both files: the check must be green whichever one the hosted-app-origin script selects (the preview address today, the default once it is the app's address)
  write(work, 'packages/app/release-signing-key.pub', keys.publicPem);
  commit(work, 'base');
  // main moved on: a newer cask.
  git(work, 'checkout', '-q', '-b', 'main');
  write(work, 'Casks/ferretry.rb', 'version "4.297.4"\n');
  commit(work, 'main: newer cask');
  // the live app's commit, then rebuild/5.0-after with the SAME tree and another commit.
  git(work, 'checkout', '-q', '-b', 'preview', 'base');
  write(work, 'app.txt', 'v5\n');
  const live = commit(work, 'preview: the live app');
  git(work, 'checkout', '-q', '-b', 'rebuild-after', 'base');
  write(work, 'app.txt', 'v5\n');
  commit(work, 'after: same tree, another commit');
  // the candidate: cut from preview, main merged with -s ours, Casks/ from main.
  git(work, 'checkout', '-q', '-b', 'candidate', 'preview');
  git(work, 'merge', '-q', '-s', 'ours', '--no-commit', 'main');
  git(work, 'checkout', 'main', '--', 'Casks/');
  git(work, 'commit', '-q', '-m', 'merge main');
  const candidate = git(work, 'rev-parse', 'HEAD');
  git(work, 'remote', 'add', 'origin', origin);
  git(work, 'push', '-q', 'origin', 'main:main', 'rebuild-after:rebuild/5.0-after');
  const record = (c: string, signer: Keys = keys, trailing = '', signTrailing = false): string => {
    const dir = mkdtempSync(join(root, 'record-'));
    const manifest = JSON.stringify({ version: '5.0.0', commit: c }) + trailing;
    writeFileSync(join(dir, 'release-manifest.json'), manifest);
    // a signature over the JSON as a signer saw it, WITHOUT the trailing bytes
    writeFileSync(
      join(dir, 'release-manifest.sig'),
      signature(signer, signTrailing ? manifest : JSON.stringify({ version: '5.0.0', commit: c })),
    );
    return dir;
  };
  return { root, work, live, keys, candidate, record };
}

function run(w: World, commit: string, recordDir: string, opts: { cwd?: string; remote?: string; path?: string } = {}) {
  const out = Bun.spawnSync(['bash', SCRIPT, commit], {
    cwd: opts.cwd ?? w.work,
    env: {
      ...ENV,
      MERGE_CHECK_RECORD_DIR: recordDir,
      MERGE_CHECK_REMOTE: opts.remote ?? 'origin',
      ...(opts.path === undefined ? {} : { PATH: `${opts.path}:${process.env.PATH ?? ''}` }),
    },
  });
  return { code: out.exitCode, text: out.stdout.toString() + out.stderr.toString() };
}

/** A candidate built from `preview` by `build`, starting from a fresh branch. */
function candidateWith(w: World, name: string, build: () => void): string {
  git(w.work, 'checkout', '-q', '-b', name, 'preview');
  build();
  return git(w.work, 'rev-parse', 'HEAD');
}

function mergeMainWith(w: World, message: string, edit: () => void): void {
  git(w.work, 'merge', '-q', '-s', 'ours', '--no-commit', 'main');
  git(w.work, 'checkout', 'main', '--', 'Casks/');
  edit();
  commit(w.work, message);
}

/** Sets the app address wherever the checked commit holds it today: the `preview_origin` line of the hosted-app-origin script while it has one, else the source module's default (once the default is the app's address). */
function setAddress(w: World, origin: string): void {
  const script = join(w.work, 'scripts/ci/hosted-app-origin.sh');
  const source = join(w.work, 'packages/core/kernel/contract/hosted-app.ts');
  const text = readFileSync(script, 'utf8');
  if (/^preview_origin='/m.test(text))
    writeFileSync(script, text.replace(/^preview_origin='[^']*'$/m, `preview_origin='${origin}'`));
  else
    writeFileSync(
      source,
      readFileSync(source, 'utf8').replace(
        /^export const DEFAULT_HOSTED_APP_ORIGIN = '[^']*';$/m,
        `export const DEFAULT_HOSTED_APP_ORIGIN = '${origin}';`,
      ),
    );
}

const V4_ADDRESS = `https://ferretry${'.'}pages.dev`;

describe('merge-check.sh', () => {
  test('green: eight lines OK, the address read from the commit, shas printed, exit 0', () => {
    const w = world();
    const r = run(w, w.candidate, w.record(w.live));
    expect(r.text).not.toContain('FAIL');
    expect(r.code).toBe(0);
    expect(r.text.match(/^OK /gm)?.length).toBe(8);
    expect(r.text).toContain('OK   app address https://ferretry-v5.pages.dev');
    expect(r.text).toContain(`used: commit=${w.candidate}`);
    expect(r.text).toContain(`main=${git(w.work, 'rev-parse', 'main')}`);
  });

  test('red 7: a skip marker in the checked message, where GitHub would start nothing', () => {
    const w = world();
    const c = candidateWith(w, 'skips', () => mergeMainWith(w, 'Merge 5.0\n\nonly docs [skip ci]', () => {}));
    const r = run(w, c, w.record(w.live));
    expect(r.code).toBe(1);
    expect(r.text).toContain("FAIL the commit's message has [skip ci]");
    expect(r.text.match(/^FAIL/gm)?.length).toBe(1);
  });

  test('red 7: a message that is empty or cannot be read is never "no marker"', () => {
    const w = world();
    const c = candidateWith(w, 'silent', () => {
      mergeMainWith(w, 'Merge 5.0', () => {});
      git(w.work, 'commit', '-q', '--amend', '--allow-empty-message', '-m', '');
    });
    const r = run(w, c, w.record(w.live));
    expect(r.code).toBe(1);
    expect(r.text).toContain("FAIL the commit's message could not be read for skip markers");
    expect(r.text.match(/^FAIL/gm)?.length).toBe(1);
  });

  test('red 1: main is not an ancestor', () => {
    const w = world();
    const c = candidateWith(w, 'no-merge', () => {
      git(w.work, 'checkout', 'main', '--', 'Casks/');
      commit(w.work, 'plain commit, main not merged');
    });
    const r = run(w, c, w.record(w.live));
    expect(r.code).toBe(1);
    expect(r.text).toContain('FAIL main');
  });

  test('red 2: Casks/ differs from main', () => {
    const w = world();
    const c = candidateWith(w, 'old-casks', () => {
      git(w.work, 'merge', '-q', '-s', 'ours', '-m', 'merge main, old casks', 'main');
    });
    const r = run(w, c, w.record(w.live));
    expect(r.code).toBe(1);
    expect(r.text).toContain("FAIL Casks/ differs from main's");
  });

  test('red 3: tree differs from rebuild/5.0-after outside Casks/', () => {
    const w = world();
    const c = candidateWith(w, 'extra-file', () =>
      mergeMainWith(w, 'merge main plus a stray file', () => write(w.work, 'extra.txt', 'x\n')),
    );
    const r = run(w, c, w.record(w.live));
    expect(r.code).toBe(1);
    expect(r.text).toContain('FAIL tree differs');
  });

  test('red 3b: a difference OUTSIDE the folder the script is run from is still found', () => {
    const w = world();
    const c = candidateWith(w, 'root-file', () =>
      mergeMainWith(w, 'merge main plus a stray root file', () => write(w.work, 'stray-root.txt', 'x\n')),
    );
    mkdirSync(join(w.work, 'scripts', 'ci'), { recursive: true });
    const r = run(w, c, w.record(w.live), { cwd: join(w.work, 'scripts', 'ci') });
    expect(r.code).toBe(1);
    expect(r.text).toContain('FAIL tree differs');
  });

  test('red 4: the live app commit is not an ancestor, or not in this repository', () => {
    const w = world();
    git(w.work, 'checkout', '-q', '-b', 'stranger', 'base');
    write(w.work, 'other.txt', 'o\n');
    const stranger = commit(w.work, 'a commit the candidate does not contain');
    const notAncestor = run(w, w.candidate, w.record(stranger));
    expect(notAncestor.code).toBe(1);
    expect(notAncestor.text).toContain('NOT an ancestor');
    const unknown = run(w, w.candidate, w.record('f'.repeat(40)));
    expect(unknown.text).toContain('is not in this repository');
  });

  test("red 5: the live record is not signed by the commit's key, or is not what was signed", () => {
    const w = world();
    const other = run(w, w.candidate, w.record(w.live, newKeys()));
    expect(other.code).toBe(1);
    expect(other.text).toContain('FAIL live record does not verify');
    // a valid record followed by broken bytes: the signature no longer covers the bytes
    const trailing = run(w, w.candidate, w.record(w.live, w.keys, '\n{broken'));
    expect(trailing.code).toBe(1);
    expect(trailing.text).toContain('FAIL live record does not verify');
    expect(trailing.text).not.toMatch(/^OK .*live/m);
  });

  test('red 5b: a second JSON object behind the record, even a signed one, is refused', () => {
    const w = world();
    const r = run(w, w.candidate, w.record(w.live, w.keys, '\n{"version":"x"}', true));
    expect(r.code).toBe(1);
    expect(r.text).toContain('FAIL live record is signed but has no readable commit');
  });

  test('red 6: the live record is missing', () => {
    const w = world();
    const empty = join(w.root, 'empty');
    mkdirSync(empty);
    const r = run(w, w.candidate, empty);
    expect(r.code).toBe(1);
    expect(r.text).toContain('FAIL live record could not be fetched');
  });

  test('the network path: a fresh, uncached request that must answer 200 for both files', () => {
    const w = world();
    const bin = join(w.root, 'bin');
    const files = join(w.root, 'served');
    mkdirSync(bin);
    mkdirSync(files);
    const good = w.record(w.live);
    for (const name of ['release-manifest.json', 'release-manifest.sig'])
      copyFileSync(join(good, name), join(files, name));
    // a stub curl: writes the served file to -o and prints 200, or prints 404 when there is none; logs its arguments
    writeFileSync(
      join(bin, 'curl'),
      [
        '#!/usr/bin/env bash',
        `echo "$*" >> ${join(w.root, 'curl.log')}`,
        'out=""; url=""',
        'while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift 2 ;; -w|-H|--max-time) shift 2 ;; -*) shift ;; *) url="$1"; shift ;; esac; done',
        'name="${url##*/}"; name="${name%%\\?*}"',
        `if [ -f "${files}/$name" ]; then cp "${files}/$name" "$out"; printf 200; else : > "$out"; printf 404; fi`,
      ].join('\n'),
    );
    chmodSync(join(bin, 'curl'), 0o755);
    const ok = Bun.spawnSync(['bash', SCRIPT, w.candidate], {
      cwd: w.work,
      env: { ...ENV, PATH: `${bin}:${process.env.PATH ?? ''}` },
    });
    expect(ok.stdout.toString()).toContain('OK   live record is signed');
    const log = readFileSync(join(w.root, 'curl.log'), 'utf8');
    expect(log).toContain('Cache-Control: no-cache');
    expect(log).toContain('release-manifest.json?merge-check=');
    expect(log).toContain('release-manifest.sig?merge-check=');
    rmSync(join(files, 'release-manifest.sig'));
    const missing = Bun.spawnSync(['bash', SCRIPT, w.candidate], {
      cwd: w.work,
      env: { ...ENV, PATH: `${bin}:${process.env.PATH ?? ''}` },
    });
    expect(missing.exitCode).toBe(1);
    expect(missing.stdout.toString()).toContain('release-manifest.sig: HTTP 404');
    expect(missing.stdout.toString()).toContain('FAIL live record could not be fetched');
  });

  test("red 7: the address read is version 4's own app, or is malformed", () => {
    const w = world();
    const v4 = candidateWith(w, 'v4-address', () =>
      mergeMainWith(w, 'merge main, v4 address', () => setAddress(w, V4_ADDRESS)),
    );
    const a = run(w, v4, w.record(w.live));
    expect(a.code).toBe(1);
    expect(a.text).toContain("FAIL app address is version 4's own app");
    const bad = candidateWith(w, 'bad-address', () =>
      mergeMainWith(w, 'merge main, bad address', () => setAddress(w, 'not an origin')),
    );
    const b = run(w, bad, w.record(w.live));
    expect(b.code).toBe(1);
    expect(b.text).toContain('FAIL app address not readable');
  });

  test('red 8: the fact file does not say 4', () => {
    const w = world();
    const c = candidateWith(w, 'major-five', () =>
      mergeMainWith(w, 'merge main, everybody gets 5', () => write(w.work, 'scripts/release/everyone-major', '5\n')),
    );
    const r = run(w, c, w.record(w.live));
    expect(r.code).toBe(1);
    expect(r.text).toContain("FAIL scripts/release/everyone-major is '5'");
  });

  test('a failed fetch fails closed and a missing commit is refused', () => {
    const w = world();
    const r = run(w, w.candidate, w.record(w.live), { remote: join(w.root, 'nowhere.git') });
    expect(r.code).toBe(1);
    expect(r.text).toContain('FAIL fetch');
    expect(r.text).not.toContain('OK ');
    expect(run(w, 'nosuchrev', w.record(w.live)).text).toContain('FAIL commit');
  });

  test('it fetches main at that minute: a main that moved after the candidate was cut fails', () => {
    const w = world();
    git(w.work, 'checkout', '-q', 'main');
    write(w.work, 'Casks/ferretry.rb', 'version "4.297.5"\n');
    commit(w.work, 'main moved on');
    git(w.work, 'push', '-q', 'origin', 'main:main');
    // the local branch name `main` is stale on purpose: reset it, so only the fetch can know the truth
    git(w.work, 'checkout', '-q', 'candidate');
    git(w.work, 'branch', '-f', 'main', 'base');
    const r = run(w, w.candidate, w.record(w.live));
    expect(r.code).toBe(1);
    expect(r.text).toContain('FAIL main');
    expect(r.text).toContain("FAIL Casks/ differs from main's");
  });
});
