import { afterAll, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// packages/plugins/feed/scripts/clock.sh: the feed's own hourly clock. `gh` and `curl` are fakes on PATH, so nothing here
// reaches GitHub or the feed: `curl` answers FAKE_STATUS, `gh api` answers FAKE_WAITING, and `gh workflow run` is logged
// (and fails FAKE_DISPATCH_FAILS times).
const SCRIPT = resolve(import.meta.dir, '../../scripts/clock.sh');
const dirs: string[] = [];
afterAll(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
});

function fakes(): string {
  const dir = mkdtempSync(join(tmpdir(), 'feed-clock-'));
  dirs.push(dir);
  writeFileSync(join(dir, 'curl'), '#!/usr/bin/env bash\nprintf "%s" "${FAKE_STATUS}"\n');
  writeFileSync(
    join(dir, 'gh'),
    [
      '#!/usr/bin/env bash',
      'echo "gh $*" >>"${FAKE_LOG}"',
      'if [[ $1 == api ]]; then echo "${FAKE_WAITING}"; exit 0; fi',
      'if [[ $1 == workflow ]]; then',
      '  n="$(cat "${FAKE_LOG}.fails" 2>/dev/null || echo 0)"',
      '  if (( n < ${FAKE_DISPATCH_FAILS:-0} )); then echo $((n + 1)) >"${FAKE_LOG}.fails"; exit 1; fi',
      '  exit 0',
      'fi',
      'exit 2',
    ].join('\n'),
  );
  writeFileSync(join(dir, 'sleep'), '#!/usr/bin/env bash\nexit 0\n');
  for (const name of ['curl', 'gh', 'sleep']) chmodSync(join(dir, name), 0o755);
  return dir;
}

function run(args: string[], fake: { status: string; waiting: string; dispatchFails?: number }) {
  const dir = fakes();
  const log = join(dir, 'log');
  writeFileSync(log, '');
  const result = Bun.spawnSync(['bash', SCRIPT, ...args], {
    env: {
      PATH: `${dir}:/usr/bin:/bin`,
      GH_REPO: 'owner/name',
      RUN_ID: '42',
      REF_NAME: 'rebuild/5.0-after',
      WORKFLOW: 'model-feed.yaml',
      FEED_ORIGIN: 'https://feed.invalid',
      FAKE_STATUS: fake.status,
      FAKE_WAITING: fake.waiting,
      FAKE_DISPATCH_FAILS: String(fake.dispatchFails ?? 0),
      FAKE_LOG: log,
    },
  });
  return {
    code: result.exitCode,
    out: result.stdout.toString(),
    err: result.stderr.toString(),
    calls: readFileSync(log, 'utf8'),
  };
}

describe('clock.sh start', () => {
  test('a dispatched run always runs, and asks nobody', () => {
    const r = run(['start', 'workflow_dispatch'], { status: '404', waiting: '0' });
    expect(r.out).toBe('run=true\n');
    expect(r.calls).toBe('');
  });

  test('a push before set-up has published runs nothing (no red runs before the first publish)', () => {
    const r = run(['start', 'push'], { status: '404', waiting: '0' });
    expect(r.out).toBe('run=false\n');
    expect(r.err).toContain('set-up has not published');
  });

  test('a push while a clock is waiting runs nothing', () => {
    const r = run(['start', 'push'], { status: '200', waiting: '1' });
    expect(r.out).toBe('run=false\n');
    expect(r.calls).toContain('status=waiting');
  });

  test('a push with a live feed and no waiting clock starts the clock again', () => {
    const r = run(['start', 'push'], { status: '200', waiting: '0' });
    expect(r.out).toBe('run=true\n');
  });
});

describe('clock.sh rearm', () => {
  test('dispatches the next run on the same branch', () => {
    const r = run(['rearm'], { status: '200', waiting: '0' });
    expect(r.code).toBe(0);
    expect(r.calls).toContain('gh workflow run model-feed.yaml --repo owner/name --ref rebuild/5.0-after');
  });

  test('two clocks become one: another waiting clock means this one stops', () => {
    const r = run(['rearm'], { status: '200', waiting: '1' });
    expect(r.code).toBe(0);
    expect(r.calls).not.toContain('workflow run');
  });

  test('with no live feed the clock stops, with a warning rather than a red run', () => {
    const r = run(['rearm'], { status: '404', waiting: '0' });
    expect(r.code).toBe(0);
    expect(r.out).toContain('::warning::');
    expect(r.calls).not.toContain('workflow run');
  });

  test('a dispatch that fails is retried, and a clock that cannot re-arm fails its run', () => {
    expect(run(['rearm'], { status: '200', waiting: '0', dispatchFails: 2 }).code).toBe(0);
    const r = run(['rearm'], { status: '200', waiting: '0', dispatchFails: 3 });
    expect(r.code).toBe(1);
    expect(r.err).toContain('the hourly feed has stopped');
  });

  test('an unknown mode is refused', () => {
    expect(run(['tick'], { status: '200', waiting: '0' }).code).toBe(64);
  });
});
