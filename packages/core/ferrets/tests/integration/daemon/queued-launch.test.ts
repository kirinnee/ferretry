import { expect, test } from 'bun:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

async function step(directory: string, action: string, harness: string, scenario?: string) {
  const child = Bun.spawn(
    [
      process.execPath,
      join(import.meta.dir, '../../fixtures/queued-launch-process.ts'),
      directory,
      action,
      harness,
      ...(scenario === undefined ? [] : [scenario]),
    ],
    {
      stdout: 'pipe',
      stderr: 'pipe',
      timeout: 30_000,
    },
  );
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  expect(code, err).toBe(0);
  return JSON.parse(out) as {
    pid: number;
    decides: number;
    reads: number;
    starts: number;
    parts: { kind: string; at?: number }[];
    fast?: boolean;
    notice?: string;
    checked?: { harness: string; runtime?: string; login?: string };
    identity?: { harness: string; runtime?: string; login?: string };
    state: string;
    queue: number;
    texts?: string[];
    queuedRequestOptions?: object;
    modes?: Record<string, boolean>;
    result?: { ok: boolean; error?: { code: string; reason: string } };
    history: { type: string; data: { reason?: string; code?: string; settled?: boolean } }[];
  };
}

for (const scenario of ['queued-notice', 'restored-notice']) {
  test(`Codex ${scenario}: a fast-mode downgrade notice stays on the started ferret across a process restart`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'fy-queued-notice-'));
    try {
      const beforeQueue = scenario === 'queued-notice';
      const first = await step(directory, 'queue', 'codex', scenario);
      expect(first).toMatchObject({ decides: beforeQueue ? 2 : 1, starts: 0, queue: 1 });
      const stored = JSON.parse(await readFile(join(directory, 'start-queue.json'), 'utf8'));
      expect(stored.request.options.fast).toBe(!beforeQueue);
      expect(stored.notice).toBe(beforeQueue ? 'fast mode could not be verified before queueing' : undefined);
      const second = await step(directory, 'release', 'codex', scenario);
      expect(second.pid).not.toBe(first.pid);
      expect(second).toMatchObject({
        decides: beforeQueue ? 1 : 2,
        starts: 1,
        queue: 0,
        fast: false,
        notice: beforeQueue
          ? 'fast mode could not be verified before queueing'
          : 'fast mode could not be verified after restart',
        result: { ok: true },
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
}

for (const scenario of ['default', 'alias']) {
  test(`a changed ${scenario} keeps the canonical runtime admitted before the process restart`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'fy-queued-binding-'));
    try {
      await step(directory, 'queue', 'claude-code', scenario);
      const result = await step(directory, 'release', 'claude-code', scenario);
      const identity = {
        harness: 'claude-code',
        runtime: scenario === 'default' ? 'old-default' : 'stable-id',
        login: 'old-login',
      };
      expect(result).toMatchObject({
        decides: 1,
        reads: 1,
        starts: 1,
        result: { ok: true },
        checked: identity,
        identity,
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
}

for (const action of ['same-process-rename', 'rename-during-release']) {
  test(`${action}: a real runtime repoint refuses identity drift clearly before spending a different launch snapshot`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'fy-queued-repoint-'));
    try {
      if (action === 'rename-during-release') await step(directory, 'queue', 'claude-code');
      const result = await step(directory, action, 'claude-code');
      expect(result).toMatchObject({
        decides: 1,
        reads: 1,
        starts: 0,
        state: 'stopped',
        queue: 0,
        result: {
          ok: false,
          error: {
            code: 'refused',
            reason: 'its runtime, harness or login changed while it waited to start, so it did not start; ask again',
          },
        },
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
}

test('a runtime repointed before a process restart is freshly checked and starts on its renamed identity', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'fy-queued-renamed-restart-'));
  try {
    expect(await step(directory, 'queue-rename', 'claude-code')).toMatchObject({ starts: 0, queue: 1 });
    expect(await step(directory, 'release', 'claude-code')).toMatchObject({
      decides: 1,
      reads: 1,
      starts: 1,
      result: { ok: true },
      checked: { runtime: 'renamed' },
      identity: { runtime: 'renamed' },
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('a canonical runtime id that now resolves to a different identity is refused before launch', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'fy-queued-identity-refusal-'));
  try {
    await step(directory, 'queue', 'claude-code', 'identity');
    const result = await step(directory, 'release', 'claude-code', 'identity');
    expect(result).toMatchObject({
      starts: 0,
      state: 'stopped',
      result: {
        ok: false,
        error: {
          code: 'refused',
          reason: 'there is no runtime stable-id on this machine any more; pick a runtime to continue',
        },
      },
    });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('a changed harness/login binding is refused plainly instead of checking one identity and launching another', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'fy-queued-binding-refusal-'));
  try {
    await step(directory, 'queue', 'claude-code', 'binding');
    const result = await step(directory, 'release', 'claude-code', 'binding');
    expect(result).toMatchObject({ starts: 0, state: 'stopped', result: { ok: false, error: { code: 'refused' } } });
    expect(result.result?.error?.reason).toContain('runs the codex harness, not claude-code');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('a different starting child still fills the parent width when the restored queued start is re-decided', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'fy-queued-width-'));
  try {
    await step(directory, 'queue', 'claude-code');
    const result = await step(directory, 'different-child', 'claude-code');
    expect(result).toMatchObject({
      decides: 1,
      starts: 0,
      state: 'stopped',
      queue: 0,
      result: { ok: false, error: { code: 'refused' } },
    });
    expect(result.result?.error?.reason).toContain('already has 1 running helper');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

for (const harness of ['claude-code', 'codex', 'other-harness']) {
  test(`${harness}: a queued start crosses a process restart and checks today's publication before launching`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'fy-queued-launch-'));
    try {
      const first = await step(directory, 'queue', harness);
      expect(first).toMatchObject({ decides: 1, starts: 0, state: 'starting', queue: 1 });
      const stored = JSON.parse(await readFile(join(directory, 'start-queue.json'), 'utf8'));
      expect(Object.keys(stored).sort()).toEqual(['format', 'name', 'origin', 'request', 'since', 'waitingFor']);
      const second = await step(directory, 'release', harness);
      expect(second.pid).not.toBe(first.pid);
      expect(second).toMatchObject({ decides: 1, reads: 1, starts: 1, queue: 0, result: { ok: true } });
      expect(second.parts).toEqual(harness === 'other-harness' ? [] : [{ kind: 'compact', at: 200_000 }]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test(`${harness}: after restart a current refusal keeps decide's own sentence and starts nothing`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'fy-queued-refusal-'));
    try {
      await step(directory, 'queue', harness);
      const second = await step(directory, 'refuse', harness);
      const reason =
        harness === 'claude-code'
          ? 'the published runtimes could not be read, so runtime work was not started: its compaction trigger cannot be checked against its model'
          : harness === 'codex'
            ? "200k is larger than this model's 121,600 window, so it could never trigger. Pick 121,600 or less."
            : "200k is larger than this model's 128k window, so it could never trigger. Pick 128k or less.";
      expect(second).toMatchObject({
        decides: 1,
        reads: 1,
        starts: 0,
        state: 'stopped',
        queue: 0,
        result: { ok: false, error: { code: 'refused', reason } },
      });
      expect(second.history).toContainEqual({ type: 'start.failed', data: { code: 'refused', reason, settled: true } });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  test(`${harness}: a start decided by this process is not decided twice`, async () => {
    const directory = await mkdtemp(join(tmpdir(), 'fy-queued-same-process-'));
    try {
      expect(await step(directory, 'same-process', harness)).toMatchObject({
        decides: 1,
        reads: 1,
        starts: 1,
        queue: 0,
        result: { ok: true },
      });
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
}

test('the New ferret ticks are kept once: Work off at the start, Topics pressed off while it waits, a restart, the release: both off, and the first texts are without both', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'fy-queued-ticks-'));
  try {
    const first = await step(directory, 'queue', 'codex', 'ticks');
    expect(first).toMatchObject({ starts: 0, queue: 1 });
    // The waiting request holds no ticks at all; they went to the plugins' own files when the start was accepted.
    expect(first.queuedRequestOptions).not.toHaveProperty('modes');
    expect(first.modes).toEqual({ agenda: true, work: false, topics: true });
    // Kirin turns Topics off while it waits (the plugin's own file, as a press writes it).
    await writeFile(join(directory, 'modes.json'), JSON.stringify({ ...first.modes, topics: false }));
    const second = await step(directory, 'release', 'codex', 'ticks');
    expect(second.pid).not.toBe(first.pid);
    expect(second).toMatchObject({ starts: 1, queue: 0, result: { ok: true } });
    // Not written again over the press: both stay off, and neither part's text is in what the ferret first reads.
    expect(second.modes).toEqual({ agenda: true, work: false, topics: false });
    expect(second.texts).toEqual(['rules']);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
