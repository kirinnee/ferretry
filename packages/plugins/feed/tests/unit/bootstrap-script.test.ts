import { afterAll, describe, expect, test } from 'bun:test';
import { generateKeyPairSync } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { WebCryptoCloneCrypto } from '@ferretry/std/sealing';
import { SignedFeedSchema } from '../../contract/index.ts';
import { verifyEnvelope } from '../../daemon/lib/verify.ts';
import { buildFeed, signFeed } from '../../scripts/sign.ts';

const ROOT = resolve(import.meta.dir, '../../../../..');
const SCRIPT = join(ROOT, 'scripts/local/bootstrap-model-feed.sh');
const KEY_WORKFLOW = join(ROOT, '.github/workflows/model-feed-key.yaml');
const FEED_WORKFLOW = join(ROOT, '.github/workflows/model-feed.yaml');
const RULES = join(ROOT, 'packages/plugins/feed/contract/rules.ts');

const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});
function scratch(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

// ── the workflow, read as data ──────────────────────────────────────────────────────────────────
type Step = { name?: string; run?: string; env?: Record<string, string>; uses?: string };
type Job = { steps: Step[]; permissions?: Record<string, string> };
function jobs(file: string): Record<string, Job> {
  return (Bun.YAML.parse(readFileSync(file, 'utf8')) as { jobs: Record<string, Job> }).jobs;
}
function stepRun(job: string, name: RegExp): string {
  const step = jobs(KEY_WORKFLOW)[job]?.steps.find(each => name.test(each.name ?? ''));
  if (step?.run === undefined) throw new Error(`no step ${String(name)} in ${job}`);
  return step.run;
}

function pins(): { id: string; key: string } {
  const text = readFileSync(KEY_WORKFLOW, 'utf8');
  return {
    id: /^ {2}GITHUB_SECRETS_KEY_ID: '(\d+)'/mu.exec(text)?.[1] ?? '',
    key: /^ {2}GITHUB_SECRETS_PUBLIC_KEY: (\S+)$/mu.exec(text)?.[1] ?? '',
  };
}

function ed25519(): { pem: string; publicKey: string } {
  const pair = generateKeyPairSync('ed25519');
  return {
    pem: pair.privateKey.export({ type: 'pkcs8', format: 'pem' }) as string,
    publicKey: Buffer.from(pair.publicKey.export({ type: 'spki', format: 'der' })).toString('base64url'),
  };
}

function executable(path: string, body: string): void {
  writeFileSync(path, body);
  chmodSync(path, 0o755);
}

describe('scripts/local/bootstrap-model-feed.sh --dry-run', () => {
  const run = (...args: string[]) =>
    Bun.spawnSync(['/usr/bin/env', 'bash', SCRIPT, ...args], {
      // An empty PATH but for bash's own: any `gh`, `openssl` or `curl` call would be a command-not-found failure.
      env: { PATH: '/usr/bin:/bin', HOME: tmpdir() },
      cwd: ROOT,
    });

  test('calls nothing and names every step', () => {
    const result = run('--dry-run', '--repo', 'owner/name');
    const out = result.stdout.toString();
    expect(result.exitCode).toBe(0);
    for (const step of [
      'environment model-feed: deployment branches limited to rebuild/5.0-after',
      'environment model-feed-clock: deployment branches limited to rebuild/5.0-after',
      '"wait_timer":60',
      "check that the environment's secrets public key equals the key_id and key pinned in .github/workflows/model-feed-key.yaml",
      'stop if MODEL_FEED_SIGNING_KEY already exists in model-feed (unless --force)',
      'openssl req -x509 -newkey rsa:3072 -nodes -keyout t.key -out t.crt -days 1 -subj /CN=model-feed-transport',
      'gh workflow run model-feed-key.yaml --repo owner/name --ref rebuild/5.0-after -f mode=seal -f transport_cert=<base64 of t.crt>',
      'gh run watch --exit-status',
      'openssl cms -decrypt -inform DER -inkey t.key -recip t.crt',
      '--method PUT repos/owner/name/environments/model-feed/secrets/MODEL_FEED_SIGNING_KEY --input -',
      '-f mode=verify -f key_run_id=<seal run id>',
      'gh pr create --repo owner/name --base rebuild/5.0-after --draft',
      '-f first_publish=true',
      'create the Pages project ferretry-feed',
    ]) {
      expect(out).toContain(step);
    }
    expect(out).not.toMatch(/BEGIN [A-Z ]*PRIVATE KEY/u);
  });

  test('(a) the public key comes only from the attested artifact: verified, then read from the file', () => {
    const out = run('--dry-run', '--repo', 'owner/name').stdout.toString();
    expect(out).toContain('gh run download <seal run> --name model-feed-key-public');
    expect(out).toContain(
      'gh attestation verify <temp>/public-key.txt --repo owner/name --signer-workflow owner/name/.github/workflows/model-feed-key.yaml --source-ref refs/heads/rebuild/5.0-after',
    );
    expect(out).toContain('never typed, never taken from an argument');
  });

  test('it makes only the two feed environments and never writes to pwa-deploy-try', () => {
    const out = run('--dry-run', '--repo', 'owner/name').stdout.toString();
    const writes = out.split('\n').filter(line => /gh api .*environments\//u.test(line));
    expect(writes.length).toBeGreaterThan(0);
    for (const line of writes) expect(line).toMatch(/environments\/model-feed(-clock)?(\/| )/u);
    expect(out).not.toContain('pwa-deploy-try');
    const text = readFileSync(SCRIPT, 'utf8');
    expect(text).toContain('refusing to touch the environment');
    expect(text).toMatch(/environments=\("\$\{signing_env\}" "\$\{clock_env\}"\)/u);
  });

  test('a bad slot or flag is refused before anything runs', () => {
    expect(run('--slot', 'third').exitCode).toBe(64);
    expect(run('--nope').exitCode).toBe(64);
  });
});

describe('scripts/local/bootstrap-model-feed.sh source', () => {
  test('the branch the script locks the environments to is the one the workflows run from', () => {
    const script = readFileSync(SCRIPT, 'utf8');
    const branch = /^feed_branch="([^"]+)"$/mu.exec(script)?.[1];
    expect(branch).toBe('rebuild/5.0-after');
    for (const file of [FEED_WORKFLOW, KEY_WORKFLOW]) {
      const workflow = readFileSync(file, 'utf8');
      expect(workflow).toContain(`  push:\n    branches: [${String(branch)}]\n`);
      expect(workflow).not.toContain('schedule:');
      expect(workflow).toContain(`github.ref == 'refs/heads/${String(branch)}'`);
    }
  });

  test('the key pull request rewrites exactly the one slot line in rules.ts (the awk program is read from the script)', () => {
    const script = readFileSync(SCRIPT, 'utf8');
    const program = /after="\$\(awk -v slot="\$\{slot\}" -v key="\$\{public_key\}" '([\s\S]*?)' <<</u.exec(script)?.[1];
    expect(program).toBeDefined();
    const before = readFileSync(RULES, 'utf8').split('\n');
    for (const slot of ['current', 'next']) {
      // The shell spells a quote inside its single-quoted program as '\''; awk receives a plain quote.
      const awk = String(program).replaceAll("'\\''", "'");
      const run = Bun.spawnSync(['awk', '-v', `slot=${slot}`, '-v', 'key=TEST-key_0', awk, RULES]);
      const after = run.stdout.toString().split('\n');
      const changed = after.flatMap((line, at) => (line === before[at] ? [] : [line]));
      expect(changed).toEqual([`  ${slot}: 'TEST-key_0',`]);
    }
  });

  test('the script never prints, echoes or traces a private key file', () => {
    const text = readFileSync(SCRIPT, 'utf8');
    const uses = text
      .split('\n')
      .filter(
        line => /t\.key|inner\.b64/u.test(line) && !line.trimStart().startsWith('#') && !line.includes('[dry-run]'),
      );
    expect(uses.length).toBeGreaterThan(0);
    for (const line of uses) {
      // Only openssl, shred and the JSON builder may read the key files: nothing prints them.
      expect(line).not.toMatch(/\b(cat|echo)\b/u);
      expect(line).not.toMatch(/printf[^|]*\$\{work_dir\}\/(t\.key|inner\.b64)/u);
      expect(line).not.toContain('set -x');
    }
    expect(text).not.toMatch(/^\s*set -x/mu);
  });

  test('the public half openssl derives (DER, base64url) is the key a daemon compiles in and the signer signs with', async () => {
    const dir = scratch('feed-bootstrap-');
    const pair = ed25519();
    writeFileSync(join(dir, 'k.pem'), pair.pem, { mode: 0o600 });
    const derived = Bun.spawnSync([
      'bash',
      '-c',
      `openssl pkey -in ${join(dir, 'k.pem')} -pubout -outform DER | openssl base64 -A | tr '+/' '-_' | tr -d '='`,
    ])
      .stdout.toString()
      .trim();
    expect(derived).toBe(pair.publicKey);
    const built = buildFeed({ models: { openai: ['gpt-6.2-sol'] } }, undefined, Date.now());
    if (!built.ok) throw new Error(built.error);
    const signed = signFeed(built.value.feed, pair.pem, [derived, '']);
    if (!signed.ok) throw new Error(signed.error);
    const verified = await verifyEnvelope(
      new WebCryptoCloneCrypto(),
      [derived, ''],
      SignedFeedSchema.parse(JSON.parse(JSON.stringify(signed.value))),
    );
    expect(verified.ok).toBe(true);
  });
});

// ── the whole script against a fake `gh` ────────────────────────────────────────────────────────
// The fake logs every argument, answers like GitHub would, and plays the CI job: on `mode=seal` it wraps a known "sealed"
// blob for the transport certificate the script sent, so the script's own unwrap is exercised for real.
const SEALED_BLOB = 'U0VBTEVEQkxPQg=='; // stands for GitHub's sealed box; the script only checks it is base64
type World = {
  dir: string;
  env: Record<string, string>;
  keygenPublic: string;
};
function world(
  options: { existing?: boolean; liveKey?: string; attestRc?: number; artifactPublic?: string } = {},
): World {
  const dir = scratch('feed-bootstrap-gh-');
  const bin = join(dir, 'bin');
  mkdirSync(bin);
  const pin = pins();
  const keygen = ed25519();
  executable(join(bin, 'curl'), '#!/usr/bin/env bash\nprintf 200\n');
  executable(join(bin, 'sleep'), '#!/usr/bin/env bash\nexit 0\n');
  executable(
    join(bin, 'gh'),
    String.raw`#!/usr/bin/env bash
printf '%s\n' "$*" >>"@{FAKE_DIR}/argv.log"
n() { cat "@{FAKE_DIR}/runs" 2>/dev/null || echo 100; }
if [[ $1 == auth ]]; then exit 0; fi
if [[ $1 == repo ]]; then echo owner/name; exit 0; fi
if [[ $1 == secret && $2 == list ]]; then [[ @{FAKE_EXISTING:-0} == 1 ]] && echo MODEL_FEED_SIGNING_KEY; exit 0; fi
if [[ $1 == attestation ]]; then exit "@{FAKE_ATTEST_RC:-0}"; fi
if [[ $1 == workflow ]]; then
  echo $(($(n) + 1)) >"@{FAKE_DIR}/runs"
  for a in "$@"; do
    case "$a" in
    transport_cert=*)
      printf '%s' "@{a#transport_cert=}" | openssl base64 -d -A >"@{FAKE_DIR}/transport.crt"
      printf '%s' "@{FAKE_SEALED}" >"@{FAKE_DIR}/inner.b64"
      openssl cms -encrypt -binary -aes-256-cbc -outform DER -in "@{FAKE_DIR}/inner.b64" "@{FAKE_DIR}/transport.crt" | openssl base64 -A >"@{FAKE_DIR}/wrapped"
      ;;
    esac
  done
  exit 0
fi
if [[ $1 == run && $2 == list ]]; then n; exit 0; fi
if [[ $1 == run && $2 == watch ]]; then exit 0; fi
if [[ $1 == run && $2 == view ]]; then
  if [[ $3 == 101 ]]; then
    printf 'seal\tSeal\t2026-12-12T00:00:00Z FEED_KEY_PUBLIC=%s\n' "@{FAKE_LOG_PUBLIC}"
    printf 'seal\tSeal\t2026-12-12T00:00:00Z FEED_KEY_WRAPPED=%s\n' "$(cat "@{FAKE_DIR}/wrapped")"
    printf 'seal\tSeal\t2026-12-12T00:00:00Z FEED_KEY_ID=%s\n' "@{FAKE_KEY_ID}"
  else
    echo 'verify  Compare  2026-12-12T00:00:00Z FEED_KEY_MATCH=yes'
  fi
  exit 0
fi
if [[ $1 == run && $2 == download ]]; then
  while [[ $# -gt 0 ]]; do [[ $1 == --dir ]] && dir="$2"; shift; done
  printf '%s\n' "@{FAKE_ARTIFACT_PUBLIC}" >"@{dir}/public-key.txt"
  exit 0
fi
if [[ $1 == pr && $2 == create ]]; then echo https://github.com/owner/name/pull/7; exit 0; fi
if [[ $1 == api ]]; then
  shift
  method=GET; target=""; accept=""; content=""
  while [[ $# -gt 0 ]]; do
    case "$1" in
    --method) method="$2"; shift 2 ;;
    -H) accept="$2"; shift 2 ;;
    -f) case "$2" in content=*) content="@{2#content=}" ;; esac; shift 2 ;;
    --input) cat >"@{FAKE_DIR}/stdin-$(date +%s%N)"; shift 2 ;;
    --jq) shift 2 ;;
    *) target="$1"; shift ;;
    esac
  done
  case "@{target}" in
  */deployment-branch-policies) [[ @{method} == GET ]] && printf '1\trebuild/5.0-after\n' ;;
  */secrets/public-key) printf '%s\t%s\n' "@{FAKE_LIVE_ID}" "@{FAKE_LIVE_KEY}" ;;
  */git/ref/heads/*) echo 1111111111111111111111111111111111111111 ;;
  */contents/*)
    if [[ @{method} == PUT ]]; then printf '%s' "@{content}" | openssl base64 -d -A >"@{FAKE_DIR}/rules-after.ts"
    elif [[ @{accept} == *raw* ]]; then cat "@{FAKE_RULES}"
    else echo 2222222222222222222222222222222222222222; fi ;;
  esac
  exit 0
fi
exit 0
`.replaceAll('@{', '$' + '{'),
  );
  const liveKey = options.liveKey ?? pin.key;
  return {
    dir,
    keygenPublic: keygen.publicKey,
    env: {
      PATH: `${bin}:${process.env.PATH ?? '/usr/bin:/bin'}`,
      HOME: dir,
      FAKE_DIR: dir,
      FAKE_EXISTING: options.existing === true ? '1' : '0',
      FAKE_LIVE_ID: pin.id,
      FAKE_LIVE_KEY: liveKey,
      FAKE_KEY_ID: pin.id,
      FAKE_SEALED: SEALED_BLOB,
      FAKE_LOG_PUBLIC: keygen.publicKey,
      FAKE_ARTIFACT_PUBLIC: options.artifactPublic ?? keygen.publicKey,
      FAKE_ATTEST_RC: String(options.attestRc ?? 0),
      FAKE_RULES: RULES,
      FEED_BOOTSTRAP_POLL_SECONDS: '0',
    },
  };
}
function bootstrap(w: World, ...args: string[]) {
  const result = Bun.spawnSync(['bash', SCRIPT, '--repo', 'owner/name', ...args], { env: w.env, cwd: ROOT });
  const argv = existsSync(join(w.dir, 'argv.log')) ? readFileSync(join(w.dir, 'argv.log'), 'utf8') : '';
  return { status: result.exitCode, out: result.stdout.toString(), err: result.stderr.toString(), argv };
}

describe('scripts/local/bootstrap-model-feed.sh against a fake gh', () => {
  test('the happy path: sealed key stored through stdin, key from the attested artifact, draft PR, verify twice', () => {
    const w = world();
    const run = bootstrap(w);
    expect(run.err).toBe('');
    expect(run.status).toBe(0);
    // The two environments are the only ones written.
    const writes = run.argv
      .split('\n')
      .filter(line => /^api --method (PUT|POST|DELETE) repos\/owner\/name\/environments\//u.test(line));
    expect(writes.length).toBeGreaterThan(0);
    for (const line of writes) expect(line).toMatch(/environments\/model-feed(-clock)?[/ ]/u);
    expect(run.argv).not.toContain('pwa-deploy-try');
    // The seal dispatch carries a certificate, never a key; the verify dispatches carry the run id, then the PR number.
    expect(run.argv).toContain(
      'workflow run model-feed-key.yaml --repo owner/name --ref rebuild/5.0-after -f mode=seal -f transport_cert=',
    );
    expect(run.argv).toContain('-f mode=verify -f key_run_id=101\n');
    expect(run.argv).toContain('-f mode=verify -f key_run_id=101 -f pr=7');
    // The sealed value goes through stdin; no argument carries it, and none carries any private key material.
    expect(run.argv).toContain(
      'api --method PUT repos/owner/name/environments/model-feed/secrets/MODEL_FEED_SIGNING_KEY --input -',
    );
    expect(run.argv).not.toContain('encrypted_value');
    expect(run.argv).not.toContain(SEALED_BLOB);
    expect(run.argv).not.toMatch(/PRIVATE KEY/u);
    const stdins = readdirSync(w.dir).filter(name => name.startsWith('stdin-'));
    const bodies = stdins.map(name => readFileSync(join(w.dir, name), 'utf8'));
    const body = bodies.find(text => text.includes('encrypted_value'));
    expect(JSON.parse(String(body))).toEqual({ encrypted_value: SEALED_BLOB, key_id: pins().id });
    // (a) the key in the PR is the attested artifact's, and it is a draft.
    expect(readFileSync(join(w.dir, 'rules-after.ts'), 'utf8')).toContain(`  current: '${w.keygenPublic}',`);
    expect(run.argv).toContain(
      'pr create --repo owner/name --base rebuild/5.0-after --head feed/model-feed-key-current-',
    );
    expect(run.argv).toContain('--draft');
    expect(run.argv).toContain('run download 101 --repo owner/name --name model-feed-key-public');
    expect(run.argv).toContain('attestation verify');
    expect(run.argv).toContain(
      '--signer-workflow owner/name/.github/workflows/model-feed-key.yaml --source-ref refs/heads/rebuild/5.0-after',
    );
    expect(run.out).toContain('https://github.com/owner/name/pull/7');
    expect(run.out).toContain(w.keygenPublic);
    // The only values in any argument are public ones: the transport CERTIFICATE and the public key.
    expect(run.argv).not.toContain('t.key');
  });

  test('(a) a public key that does not carry the keygen job’s attestation is refused before anything is stored', () => {
    const w = world({ attestRc: 1 });
    const run = bootstrap(w);
    expect(run.status).toBe(1);
    expect(run.err).toContain('has no attestation from model-feed-key.yaml on rebuild/5.0-after');
    expect(run.argv).not.toContain('secrets/MODEL_FEED_SIGNING_KEY');
    expect(run.argv).not.toContain('pr create');
  });

  test('(a) an artifact whose key differs from the seal run’s own log is refused', () => {
    const w = world({ artifactPublic: ed25519().publicKey });
    const run = bootstrap(w);
    expect(run.status).toBe(1);
    expect(run.err).toContain('differs from the one in the seal run');
    expect(run.argv).not.toContain('secrets/MODEL_FEED_SIGNING_KEY');
  });

  test('it refuses without --force when the signing key already exists, and stores nothing', () => {
    const w = world({ existing: true });
    const run = bootstrap(w);
    expect(run.status).toBe(1);
    expect(run.err).toContain('MODEL_FEED_SIGNING_KEY is already set in model-feed');
    expect(run.argv).not.toContain('workflow run');
    expect(run.argv).not.toContain('MODEL_FEED_SIGNING_KEY --input');
    expect(bootstrap(world({ existing: true }), '--force').status).toBe(0);
  });

  test('it stops when GitHub’s secrets key is no longer the pinned one', () => {
    const w = world({ liveKey: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=' });
    const run = bootstrap(w);
    expect(run.status).toBe(1);
    expect(run.err).toContain(
      "the pin in model-feed-key.yaml is not the model-feed environment's current secrets key; pin it in a reviewed PR",
    );
    expect(run.err).toContain('model-feed ENVIRONMENT itself');
    expect(run.err).toContain('gh api repos/owner/name/environments/model-feed/secrets/public-key');
    expect(run.err).toContain('script never updates it');
    expect(run.argv).not.toContain('workflow run');
  });
});

// ── the seal job's shell, run locally ───────────────────────────────────────────────────────────
function phpSodium(): boolean {
  try {
    return Bun.spawnSync(['php', '-r', 'exit(extension_loaded("sodium") ? 0 : 1);']).exitCode === 0;
  } catch {
    return false;
  }
}
function transportCert(
  bits: number,
  kind: 'rsa' | 'ec' = 'rsa',
): { dir: string; crt: string; key: string; b64: string } {
  const dir = scratch('feed-transport-');
  const key = join(dir, 't.key');
  const crt = join(dir, 't.crt');
  const algorithm =
    kind === 'rsa' ? ['-newkey', `rsa:${bits}`] : ['-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1'];
  const made = Bun.spawnSync([
    'openssl',
    'req',
    '-x509',
    ...algorithm,
    '-nodes',
    '-keyout',
    key,
    '-out',
    crt,
    '-days',
    '1',
    '-subj',
    '/CN=t',
  ]);
  if (made.exitCode !== 0) throw new Error('openssl req failed');
  return { dir, crt, key, b64: Buffer.from(readFileSync(crt)).toString('base64') };
}
function seal(options: { cert: string; php?: string; githubKey?: string }) {
  const dir = scratch('feed-seal-');
  const bin = join(dir, 'bin');
  const temp = join(dir, 'tmp');
  mkdirSync(bin);
  mkdirSync(temp);
  if (options.php !== undefined) executable(join(bin, 'php'), options.php);
  const script = join(dir, 'seal.sh');
  writeFileSync(script, stepRun('seal', /^Seal$/u));
  const summary = join(dir, 'summary.md');
  writeFileSync(summary, '');
  const pin = pins();
  const result = Bun.spawnSync(['bash', script], {
    env: {
      PATH: options.php === undefined ? (process.env.PATH ?? '') : `${bin}:${process.env.PATH ?? ''}`,
      HOME: dir,
      RUNNER_TEMP: temp,
      GITHUB_STEP_SUMMARY: summary,
      FAKE_LOG_DIR: dir,
      TRANSPORT_CERT: options.cert,
      GITHUB_SECRETS_KEY_ID: pin.id,
      GITHUB_SECRETS_PUBLIC_KEY: options.githubKey ?? pin.key,
    },
  });
  return {
    status: result.exitCode,
    out: result.stdout.toString(),
    err: result.stderr.toString(),
    temp,
    summary: readFileSync(summary, 'utf8'),
    dir,
  };
}
// A stand-in for PHP that records the key file it was handed (a PKCS#8 Ed25519 PEM) and prints a fixed "sealed box".
const FAKE_PHP = String.raw`#!/usr/bin/env bash
if [[ $2 == *extension_loaded* ]]; then exit "@{FAKE_SODIUM_RC:-0}"; fi
head -n 1 "@{KEY_FILE}" >"@{FAKE_LOG_DIR}/php-saw-header"
openssl pkey -in "@{KEY_FILE}" -pubout -outform DER | openssl base64 -A | tr '+/' '-_' | tr -d '=' >"@{FAKE_LOG_DIR}/php-saw-public"
printf 'U0VBTEVEQkxPQg=='
`.replaceAll('@{', '$' + '{');

describe('the seal job’s step (.github/workflows/model-feed-key.yaml), run locally', () => {
  test('prints exactly the three markers, wraps for the transport key, and leaves no key behind', () => {
    const cert = transportCert(3072);
    const run = seal({ cert: cert.b64, php: FAKE_PHP });
    expect(run.err).toBe('');
    expect(run.status).toBe(0);
    const lines = run.out.trim().split('\n');
    expect(lines.map(line => line.split('=')[0])).toEqual(['FEED_KEY_PUBLIC', 'FEED_KEY_WRAPPED', 'FEED_KEY_ID']);
    expect(run.out).not.toMatch(/PRIVATE KEY/u);
    const [public_, wrapped, id] = lines.map(line => line.slice(line.indexOf('=') + 1));
    expect(id).toBe(pins().id);
    // The public half is the half of the key PHP was given (PKCS#8 PEM), and is written for the attested artifact.
    expect(readFileSync(join(run.dir, 'php-saw-header'), 'utf8').trim()).toBe('-----BEGIN PRIVATE KEY-----');
    expect(public_).toBe(readFileSync(join(run.dir, 'php-saw-public'), 'utf8'));
    expect(readFileSync(join(run.temp, 'feed-key-public/public-key.txt'), 'utf8')).toBe(`${String(public_)}\n`);
    expect(run.summary).toContain(String(public_));
    // Unwrapping with the transport key gives back exactly the sealed blob.
    const unwrapped = Bun.spawnSync(
      [
        'bash',
        '-c',
        `printf '%s' "$WRAPPED" | openssl base64 -d -A | openssl cms -decrypt -inform DER -inkey ${cert.key} -recip ${cert.crt}`,
      ],
      { env: { ...process.env, WRAPPED: String(wrapped) } },
    );
    expect(unwrapped.stdout.toString()).toBe(SEALED_BLOB);
    // No key file survives; only the public file is left under RUNNER_TEMP.
    expect(readdirSync(run.temp).sort()).toEqual(['feed-key-public']);
  });

  test('it refuses a weak, wrong-kind or missing transport certificate, and generates nothing', () => {
    for (const cert of [
      transportCert(2048).b64,
      transportCert(0, 'ec').b64,
      '',
      Buffer.from('not a certificate').toString('base64'),
    ]) {
      const run = seal({ cert, php: FAKE_PHP });
      expect(run.status).toBe(1);
      expect(run.out).toBe('');
      expect(existsSync(join(run.dir, 'php-saw-header'))).toBe(false);
    }
  });

  test('it fails closed, saying so, when the runner image has no PHP sodium', () => {
    const cert = transportCert(3072);
    const result = seal({ cert: cert.b64, php: '#!/usr/bin/env bash\nexit 1\n' });
    expect(result.status).toBe(1);
    expect(result.err).toContain('the runner image has no PHP sodium; nothing was generated');
    expect(result.out).toBe('');
  });

  test('the key is never printed, traced or placed in an argument or output', () => {
    const text = stepRun('seal', /^Seal$/u);
    expect(text).not.toMatch(/^\s*set -x/mu);
    expect(text).not.toMatch(/GITHUB_OUTPUT/u);
    expect(text).toContain('KEY_FILE="${d}/key.pem" php -r');
    const keyUses = text
      .split('\n')
      .filter(line => line.includes('key.pem') && !line.includes('php -r') && !line.trimStart().startsWith('#'));
    for (const line of keyUses) expect(line).not.toMatch(/\b(cat|echo)\b/u);
  });

  // A declared gap when PHP sodium is not in the shell: the real seal is proven by the live evidence runs (see the PR body).
  test.skipIf(!phpSodium())(
    'with real PHP sodium: unwrap, then sodium_crypto_box_seal_open, gives back a PKCS#8 Ed25519 PEM',
    () => {
      const pair = Bun.spawnSync([
        'php',
        '-r',
        '$k = sodium_crypto_box_keypair(); echo base64_encode(sodium_crypto_box_publickey($k)), "\\n", base64_encode(sodium_crypto_box_secretkey($k));',
      ])
        .stdout.toString()
        .split('\n');
      const cert = transportCert(3072);
      const run = seal({ cert: cert.b64, githubKey: String(pair[0]) });
      expect(run.status).toBe(0);
      const wrapped = /^FEED_KEY_WRAPPED=(\S+)$/mu.exec(run.out)?.[1] ?? '';
      const inner = Bun.spawnSync(
        [
          'bash',
          '-c',
          `printf '%s' "$WRAPPED" | openssl base64 -d -A | openssl cms -decrypt -inform DER -inkey ${cert.key} -recip ${cert.crt}`,
        ],
        { env: { ...process.env, WRAPPED: wrapped } },
      ).stdout.toString();
      const opened = Bun.spawnSync(
        [
          'php',
          '-r',
          '$k = base64_decode(getenv("SECRET")); $pub = sodium_crypto_box_publickey_from_secretkey($k); echo sodium_crypto_box_seal_open(base64_decode(getenv("INNER")), sodium_crypto_box_keypair_from_secretkey_and_publickey($k, $pub));',
        ],
        { env: { ...process.env, SECRET: String(pair[1]), INNER: inner } },
      ).stdout.toString();
      expect(opened.startsWith('-----BEGIN PRIVATE KEY-----')).toBe(true);
      const check = Bun.spawnSync(['openssl', 'pkey', '-noout', '-text'], { stdin: new TextEncoder().encode(opened) });
      expect(check.exitCode).toBe(0);
      expect(check.stdout.toString()).toContain('ED25519');
    },
  );
});

// ── the verify job: (b) a fixed challenge signed by the stored key, checked against the keygen job's public key ──
function runStep(job: string, name: RegExp, env: Record<string, string>, extra: Record<string, string> = {}) {
  const dir = scratch('feed-verify-');
  const script = join(dir, 'step.sh');
  writeFileSync(script, stepRun(job, name));
  const output = join(dir, 'output');
  writeFileSync(output, '');
  const result = Bun.spawnSync(['bash', script], {
    env: {
      PATH: `${join(dir, 'bin')}:${process.env.PATH ?? ''}`,
      HOME: dir,
      RUNNER_TEMP: dir,
      GITHUB_OUTPUT: output,
      ...env,
    },
    ...extra,
  });
  return {
    dir,
    status: result.exitCode,
    out: result.stdout.toString(),
    err: result.stderr.toString(),
    output: readFileSync(output, 'utf8'),
  };
}

describe('the verify job (b): the stored key signs a fixed challenge, the keygen job’s public key checks it', () => {
  const challenge = /^Sign a fixed challenge/u;
  test('the key that was made signs for its own public key', () => {
    const pair = ed25519();
    const run = runStep('verify', challenge, { MODEL_FEED_SIGNING_KEY: pair.pem, KEYGEN_PUBLIC_KEY: pair.publicKey });
    expect(run.status).toBe(0);
    expect(run.out.trim()).toBe('FEED_KEY_MATCH=yes');
    expect(run.out + run.err).not.toContain('PRIVATE KEY');
  });

  test('a substituted key (made elsewhere) does NOT verify against the keygen job’s public key: red, and nothing leaks', () => {
    const stored = ed25519();
    const keygen = ed25519();
    const run = runStep('verify', challenge, {
      MODEL_FEED_SIGNING_KEY: stored.pem,
      KEYGEN_PUBLIC_KEY: keygen.publicKey,
    });
    expect(run.status).toBe(1);
    expect(run.out.trim()).toBe('FEED_KEY_MATCH=no');
    expect(run.out + run.err).not.toContain(stored.pem.split('\n')[1] ?? 'x');
  });

  test('garbage in either place is a no, a missing secret a sentence', () => {
    const pair = ed25519();
    expect(
      runStep('verify', challenge, { MODEL_FEED_SIGNING_KEY: 'nope', KEYGEN_PUBLIC_KEY: pair.publicKey }).out.trim(),
    ).toBe('FEED_KEY_MATCH=no');
    expect(runStep('verify', challenge, { MODEL_FEED_SIGNING_KEY: pair.pem, KEYGEN_PUBLIC_KEY: 'bad' }).status).toBe(1);
    const missing = runStep('verify', challenge, { MODEL_FEED_SIGNING_KEY: '', KEYGEN_PUBLIC_KEY: pair.publicKey });
    expect(missing.status).toBe(1);
    expect(missing.err).toContain('MODEL_FEED_SIGNING_KEY is not set');
  });

  test('the key reaches node on stdin and is removed from its environment', () => {
    const text = stepRun('verify', challenge);
    expect(text).toContain('printf \'%s\\n\' "${MODEL_FEED_SIGNING_KEY}" |');
    expect(text).toContain('env -u MODEL_FEED_SIGNING_KEY node -e');
    expect(text).not.toMatch(/^\s*set -x/mu);
  });
});

// A `gh` that plays GitHub's API for the verify job's two other steps.
function verifyGh(dir: string): void {
  mkdirSync(join(dir, 'bin'), { recursive: true });
  executable(
    join(dir, 'bin', 'gh'),
    String.raw`#!/usr/bin/env bash
printf '%s\n' "$*" >>"@{FAKE_DIR}/argv.log"
if [[ $1 == attestation ]]; then exit "@{FAKE_ATTEST_RC:-0}"; fi
if [[ $1 == pr && $2 == ready ]]; then echo ready >>"@{FAKE_DIR}/ready"; exit 0; fi
if [[ $1 == run && $2 == download ]]; then
  while [[ $# -gt 0 ]]; do [[ $1 == --dir ]] && d="$2"; shift; done
  printf '%s\n' "@{FAKE_ARTIFACT}" >"@{d}/public-key.txt"
  [[ -z @{FAKE_EXTRA_FILE:-} ]] || echo x >"@{d}/extra"
  exit 0
fi
if [[ $1 == api ]]; then
  shift
  while [[ $# -gt 0 ]]; do
    case "$1" in
    -f) printf '%s\n' "$2" >>"@{FAKE_DIR}/status.log"; shift 2 ;;
    --method) shift 2 ;;
    *) target="$1"; shift ;;
    esac
  done
  case "@{target}" in
  */actions/runs/*) cat "@{FAKE_DIR}/run.json" ;;
  */pulls/*) cat "@{FAKE_DIR}/pull.json" ;;
  */compare/*) cat "@{FAKE_DIR}/compare.json" ;;
  esac
  exit 0
fi
`.replaceAll('@{', '$' + '{'),
  );
}

describe('the verify job: the keygen run, then the key pull request', () => {
  const keygenStep = /^Take the keygen job/u;
  const prStep = /^Check the key pull request/u;
  const rules = 'packages/plugins/feed/contract/rules.ts';

  function fixture(overrides: {
    run?: object;
    pull?: object;
    files?: object[];
    patch?: string | ((key: string) => string);
    artifact?: string;
  }) {
    const dir = scratch('feed-verify-gh-');
    verifyGh(dir);
    const pair = ed25519();
    const run = {
      path: '.github/workflows/model-feed-key.yaml',
      head_branch: 'rebuild/5.0-after',
      event: 'workflow_dispatch',
      status: 'completed',
      conclusion: 'success',
      ...overrides.run,
    };
    const pull = {
      state: 'open',
      base: { ref: 'rebuild/5.0-after' },
      head: { sha: 'a'.repeat(40), repo: { full_name: 'owner/name' } },
      ...overrides.pull,
    };
    writeFileSync(join(dir, 'run.json'), JSON.stringify(run));
    writeFileSync(join(dir, 'pull.json'), JSON.stringify(pull));
    writeFileSync(
      join(dir, 'compare.json'),
      JSON.stringify({
        files: overrides.files ?? [
          {
            filename: rules,
            additions: 1,
            deletions: 1,
            patch:
              typeof overrides.patch === 'function'
                ? overrides.patch(pair.publicKey)
                : (overrides.patch ?? `@@ -1 +1 @@\n-  current: '',\n+  current: '${pair.publicKey}',`),
          },
        ],
      }),
    );
    return { dir, pair, artifact: overrides.artifact ?? pair.publicKey };
  }
  const env = (f: ReturnType<typeof fixture>, more: Record<string, string> = {}) => ({
    FAKE_DIR: f.dir,
    FAKE_ARTIFACT: f.artifact,
    GH_TOKEN: 'x',
    GH_REPO: 'owner/name',
    GITHUB_SERVER_URL: 'https://github.com',
    GITHUB_RUN_ID: '9',
    PATH: `${join(f.dir, 'bin')}:${process.env.PATH ?? ''}`,
    ...more,
  });

  test('the keygen run: only this workflow’s successful seal dispatch on the branch, with an attested artifact, is trusted', () => {
    const good = fixture({});
    const ok = runStep('verify', keygenStep, env(good, { KEY_RUN_ID: '101' }));
    expect(ok.err).toBe('');
    expect(ok.status).toBe(0);
    expect(ok.output).toBe(`public=${good.pair.publicKey}\n`);
    expect(readFileSync(join(good.dir, 'argv.log'), 'utf8')).toContain('attestation verify');
    for (const run of [
      { path: '.github/workflows/other.yaml' },
      { head_branch: 'main' },
      { event: 'push' },
      { conclusion: 'failure' },
    ]) {
      const bad = fixture({ run });
      expect(runStep('verify', keygenStep, env(bad, { KEY_RUN_ID: '101' })).status).toBe(1);
    }
    expect(runStep('verify', keygenStep, env(fixture({}), { KEY_RUN_ID: '1; rm -rf /' })).status).toBe(1);
    // No attestation, a stray extra file in the artifact, or a file that is not a public key: refused.
    expect(runStep('verify', keygenStep, env(fixture({}), { KEY_RUN_ID: '101', FAKE_ATTEST_RC: '1' })).err).toContain(
      'no attestation',
    );
    expect(runStep('verify', keygenStep, env(fixture({}), { KEY_RUN_ID: '101', FAKE_EXTRA_FILE: '1' })).status).toBe(1);
    expect(runStep('verify', keygenStep, env(fixture({ artifact: 'short' }), { KEY_RUN_ID: '101' })).status).toBe(1);
  });

  test('the key pull request: exactly one changed line, to the attested key, then a success status and ready', () => {
    const f = fixture({});
    const run = runStep('verify', prStep, env(f, { PR: '7', PUBLIC_KEY: f.pair.publicKey }));
    expect(run.err).toBe('');
    expect(run.status).toBe(0);
    expect(readFileSync(join(f.dir, 'status.log'), 'utf8')).toContain('state=success');
    expect(readFileSync(join(f.dir, 'status.log'), 'utf8')).toContain('context=model-feed-key/verified');
    expect(existsSync(join(f.dir, 'ready'))).toBe(true);
  });

  test('a substituted key in the pull request, extra files or lines, or a fork are all refused with a failure status and no ready', () => {
    const otherKey = ed25519().publicKey;
    const cases: Array<[string, ReturnType<typeof fixture>, string]> = [];
    const wrongKey = fixture({});
    cases.push(['the line the pull request adds is not the keygen job', wrongKey, otherKey]);
    const extraFile = fixture({
      files: [
        { filename: rules, additions: 1, deletions: 1, patch: '' },
        { filename: 'scripts/evil.sh', additions: 5, deletions: 0 },
      ],
    });
    cases.push(['exactly one line', extraFile, extraFile.pair.publicKey]);
    const twoLines = fixture({ files: [{ filename: rules, additions: 2, deletions: 1, patch: '' }] });
    cases.push(['exactly one line', twoLines, twoLines.pair.publicKey]);
    const fork = fixture({ pull: { head: { sha: 'b'.repeat(40), repo: { full_name: 'someone/else' } } } });
    cases.push(['not an open one from this repository', fork, fork.pair.publicKey]);
    const closed = fixture({
      pull: { state: 'closed', head: { sha: 'c'.repeat(40), repo: { full_name: 'owner/name' } } },
    });
    cases.push(['not an open one from this repository', closed, closed.pair.publicKey]);
    const sneaky = fixture({ patch: `@@ -1 +1 @@\n-  current: '',\n+  current: 'x',\n+  next: 'y',` });
    cases.push(["the line the pull request adds is not the keygen job's public key", sneaky, sneaky.pair.publicKey]);
    // The removed line must be the same slot's line: deleting any other line of rules.ts while adding the key is refused.
    const otherLine = fixture({
      patch: key => `@@ -1 +1 @@\n-export const FEED_LIFETIME_MS = 1;\n+  current: '${key}',`,
    });
    cases.push(['the line the pull request removes', otherLine, otherLine.pair.publicKey]);
    const otherSlot = fixture({ patch: key => `@@ -1 +1 @@\n-  next: '',\n+  current: '${key}',` });
    cases.push(['the line the pull request removes', otherSlot, otherSlot.pair.publicKey]);
    for (const [message, f, key] of cases) {
      const run = runStep('verify', prStep, env(f, { PR: '7', PUBLIC_KEY: key }));
      expect(run.status).toBe(1);
      expect(run.err).toContain(message.startsWith('the line the pull request adds') ? message.slice(0, 20) : message);
      expect(existsSync(join(f.dir, 'ready'))).toBe(false);
    }
    expect(readFileSync(join(wrongKey.dir, 'status.log'), 'utf8')).toContain('state=failure');
  });

  test('the workflow holds it to the right permissions: the signing key step never has a write token', () => {
    const verify = jobs(KEY_WORKFLOW).verify;
    expect(verify?.permissions).toEqual({
      actions: 'read',
      attestations: 'read',
      contents: 'read',
      'pull-requests': 'write',
      statuses: 'write',
    });
    for (const step of verify?.steps ?? []) {
      const env = step.env ?? {};
      const holdsKey = 'MODEL_FEED_SIGNING_KEY' in env;
      expect(holdsKey && 'GH_TOKEN' in env).toBe(false);
    }
  });
});
