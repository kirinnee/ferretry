import { afterAll, describe, expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// packages/plugins/feed/scripts/clock.sh: the feed's own hourly clock, RUN. Every case starts the script in a real `bash`,
// so the file lives in the integration tier (it was tests/unit/clock-script.test.ts): a unit test starts no process.
// `gh` and `curl` are fakes on PATH, so nothing here
// reaches GitHub or the feed: `curl` answers FAKE_STATUS; `gh api` answers this run's start (FAKE_STARTED), the waiting runs
// (FAKE_WAITING) and the recently created dispatched runs (FAKE_RECENT); `gh workflow run` is logged (and fails
// FAKE_DISPATCH_FAILS times).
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
      'if [[ $1 == api && $2 == */actions/runs/* ]]; then echo "${FAKE_STARTED}"; exit 0; fi',
      'if [[ $1 == api && $2 == *status=waiting* ]]; then echo "${FAKE_WAITING}"; exit 0; fi',
      'if [[ $1 == api && $2 == *created=* ]]; then echo "${FAKE_RECENT}"; exit 0; fi',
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

const minutesAgo = (minutes: number): string =>
  new Date(Date.now() - minutes * 60_000).toISOString().replace(/\.\d+Z$/u, 'Z');

function run(
  args: string[],
  fake: {
    status: string;
    waiting: string;
    recent?: string;
    startedMinutesAgo?: number;
    started?: string;
    dispatchFails?: number;
  },
) {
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
      FAKE_RECENT: fake.recent ?? '0',
      // A clock elapses after its 60-minute wait timer, so a run normally started an hour ago.
      FAKE_STARTED: fake.started ?? minutesAgo(fake.startedMinutesAgo ?? 61),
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

  test('FLOOR: a run that started under 50 minutes ago means the wait timer is gone, so it fails red and dispatches nothing', () => {
    const r = run(['rearm'], { status: '200', waiting: '0', startedMinutesAgo: 2 });
    expect(r.code).toBe(1);
    expect(r.err).toContain('the wait timer is missing');
    expect(r.calls).not.toContain('workflow run');
    // At the floor's edge it still dispatches.
    expect(run(['rearm'], { status: '200', waiting: '0', startedMinutesAgo: 51 }).calls).toContain('workflow run');
  });

  test('FLOOR: a start time it cannot read fails red rather than dispatching without the floor', () => {
    const r = run(['rearm'], { status: '200', waiting: '0', started: 'null' });
    expect(r.code).toBe(1);
    expect(r.err).toContain('not dispatching without the floor');
    expect(r.calls).not.toContain('workflow run');
  });

  test('DEDUPE: another dispatched run created in the last few minutes means this clock stops, so two chains cannot lock in step', () => {
    const r = run(['rearm'], { status: '200', waiting: '0', recent: '1' });
    expect(r.code).toBe(0);
    expect(r.err).toContain('created in the last 5 minutes');
    expect(r.calls).toContain('event=workflow_dispatch&created=%3E%3D');
    expect(r.calls).not.toContain('workflow run');
  });

  test('an unknown mode is refused', () => {
    expect(run(['tick'], { status: '200', waiting: '0' }).code).toBe(64);
  });
});
