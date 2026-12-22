// scripts/local/bootstrap-model-feed.sh and the two workflows it drives, READ AS TEXT. A unit test starts no process: every
// case that RUNS them (the script against a fake `gh`, a workflow step's shell, openssl, awk, a stand-in php) is
// tests/integration/bootstrap-script.test.ts.
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dir, '../../../../..');
const SCRIPT = join(ROOT, 'scripts/local/bootstrap-model-feed.sh');
const KEY_WORKFLOW = join(ROOT, '.github/workflows/model-feed-key.yaml');
const FEED_WORKFLOW = join(ROOT, '.github/workflows/model-feed.yaml');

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
});

describe('the seal job’s step (.github/workflows/model-feed-key.yaml), read as text', () => {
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
});

describe('the verify job (b): the stored key signs a fixed challenge, the keygen job’s public key checks it', () => {
  const challenge = /^Sign a fixed challenge/u;

  test('the key reaches node on stdin and is removed from its environment', () => {
    const text = stepRun('verify', challenge);
    expect(text).toContain('printf \'%s\\n\' "${MODEL_FEED_SIGNING_KEY}" |');
    expect(text).toContain('env -u MODEL_FEED_SIGNING_KEY node -e');
    expect(text).not.toMatch(/^\s*set -x/mu);
  });
});

describe('the verify job: the keygen run, then the key pull request', () => {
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
