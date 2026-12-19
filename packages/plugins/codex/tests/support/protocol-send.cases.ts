import { afterEach, describe, expect, test } from 'bun:test';
import type { RunSpec } from '@ferretry/core-ferrets/contract';
import { registeredCodex } from './registered.ts';

/** ONE body, registered by the unit tier and the integration tier (the same shape as `registered-harness.cases.ts`). */
export function protocolSendCases(): void {
  const ENV = {} as RunSpec['env'];
  const cleanups: (() => void)[] = [];
  afterEach(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
  });
  const line = (type: string, payload: unknown) =>
    `${JSON.stringify({ timestamp: '2026-10-20T09:00:00.000Z', type, payload })}\n`;
  const header = (id: string, home: string) =>
    line('session_meta', {
      id,
      cwd: '/work/project',
      runtime_workspace_roots: [`${home}/codex-correlation/unreachable`],
    });

  /** A launched ferret whose conversation is proved (`native-proved`), so `inject` has a thread to name. */
  async function proved() {
    const box = registeredCodex();
    cleanups.push(box.cleanup);
    const harness = box.build();
    const spec = box.spec();
    await harness.start(spec, box.runner, ENV);
    box.files.set(`${spec.home}/sessions/2026/10/20/rollout-native.jsonl`, header('native-proved', spec.home));
    return { box, harness, spec };
  }
  const queued = 'Queued message 0197-aa for thread native-proved\n';

  describe('codex-protocol-send: inject hands a message to Codex’s own queue, typing nothing', () => {
    test('the child is exactly `<codex> queue --thread <id> --message=<text>` with CODEX_HOME and CODEX_SQLITE_HOME in its env (no `env` program, no --resume), under a ~10 s deadline', async () => {
      const { box, harness, spec } = await proved();
      box.answerQueue({ exitCode: 0, stdout: queued });
      expect(await harness.inject?.(spec.ferret, 'hello there')).toBe('handed');
      expect(box.queueRuns).toEqual([
        {
          program: '/opt/bin/codex',
          args: ['queue', '--thread', 'native-proved', '--message=hello there'],
          // Always both: the launch names both, so nothing inherited can decide where Codex keeps its queue.
          env: { CODEX_HOME: spec.home, CODEX_SQLITE_HOME: spec.home },
          timeout: 10_000,
        },
      ]);
      expect(box.queueRuns[0]?.args).not.toContain('--resume');
    });

    test('an agent send is queued with its banner VERBATIM — the exact text a typed send would have carried — and an owner send with none', async () => {
      const { box, harness, spec } = await proved();
      box.answerQueue({ exitCode: 0, stdout: queued });
      const banner =
        '[message · action from ferret torrey (session mvtorre1-a41c8b02) — not from the owner] To reply: fy send torrey "<reply>"\n';
      const agent = `${banner}Review is done — three findings.`;
      expect(await harness.inject?.(spec.ferret, agent)).toBe('handed');
      expect(await harness.inject?.(spec.ferret, 'Please land it.')).toBe('handed');
      const messages = box.queueRuns.map(run =>
        run.args.find(arg => arg.startsWith('--message='))?.slice('--message='.length),
      );
      expect(messages).toEqual([agent, 'Please land it.']);
      expect(messages[0]?.startsWith('[message · action from ferret torrey')).toBe(true);
      expect(messages[1]).not.toContain('not from the owner');
    });

    test('a POOLED ferret is queued into the database its TUI reads: the launch’s own CODEX_SQLITE_HOME, not the home’s copy', async () => {
      // 16 Dec 2026 (Codex 0.170.0): the TUI ran on the pool’s queue_1.sqlite, `codex queue` wrote the home’s; Codex
      // acknowledged both messages and the idle TUI never saw either.
      const box = registeredCodex();
      cleanups.push(box.cleanup);
      box.poolSessions();
      const harness = box.build();
      const spec = box.spec();
      await harness.start(spec, box.runner, ENV);
      const launched = box.commands[0]?.command ?? [];
      expect(launched).toContain(`CODEX_SQLITE_HOME=${box.poolSqlite}`);
      // A pooled ferret's rollouts are read from the pool's `sessions`, which its home's link leads to.
      box.files.set(`${box.pool}/sessions/2026/10/20/rollout-native.jsonl`, header('native-proved', spec.home));
      box.answerQueue({ exitCode: 0, stdout: queued });
      expect(await harness.inject?.(spec.ferret, 'the second message')).toBe('handed');
      expect(box.queueRuns.map(run => run.env)).toEqual([{ CODEX_HOME: spec.home, CODEX_SQLITE_HOME: box.poolSqlite }]);
    });

    test('an unpooled launch is recorded as the ferret’s own home, and the launch argv names it', async () => {
      const { box, spec } = await proved();
      expect(box.commands[0]?.command).toContain(`CODEX_SQLITE_HOME=${spec.home}`);
      expect((box.state.get('launchSettings/f1') as { sqlite?: string }).sqlite).toBe('own');
    });

    test('a pooled launch is recorded as pooled', async () => {
      const box = registeredCodex();
      cleanups.push(box.cleanup);
      box.poolSessions();
      await box.build().start(box.spec(), box.runner, ENV);
      expect((box.state.get('launchSettings/f1') as { sqlite?: string }).sqlite).toBe('pooled');
    });

    for (const [why, break_] of [
      ['no launch record', (box: ReturnType<typeof registeredCodex>) => box.state.delete('launchSettings/f1')],
      [
        'a record written before it named the database',
        (box: ReturnType<typeof registeredCodex>) => {
          const { sqlite: _dropped, ...older } = box.state.get('launchSettings/f1') as Record<string, unknown>;
          box.state.set('launchSettings/f1', older);
        },
      ],
      ['a record that cannot be read', (box: ReturnType<typeof registeredCodex>) => box.breakStateRead('answers')],
      ['a record read that fails', (box: ReturnType<typeof registeredCodex>) => box.breakStateRead('throws')],
    ] as const) {
      test(`${why}: unavailable (the message is typed), never queued into a database it cannot name`, async () => {
        const { box, harness, spec } = await proved();
        break_(box);
        box.answerQueue({ exitCode: 0, stdout: queued });
        expect(await harness.inject?.(spec.ferret, 'hi')).toBe('unavailable');
        expect(box.queueRuns).toEqual([]);
      });
    }

    test('a pooled record whose pool cannot be placed now: unavailable, nothing queued', async () => {
      const box = registeredCodex();
      cleanups.push(box.cleanup);
      box.poolSessions();
      const harness = box.build();
      const spec = box.spec();
      await harness.start(spec, box.runner, ENV);
      box.files.set(`${box.pool}/sessions/2026/10/20/rollout-native.jsonl`, header('native-proved', spec.home));
      box.losePool();
      box.answerQueue({ exitCode: 0, stdout: queued });
      expect(await harness.inject?.(spec.ferret, 'hi')).toBe('unavailable');
      expect(box.queueRuns).toEqual([]);
    });

    test('a message that starts with "-" travels as the value of --message=, never as an option of its own', async () => {
      const { box, harness, spec } = await proved();
      box.answerQueue({ exitCode: 0, stdout: queued });
      expect(await harness.inject?.(spec.ferret, '--resume please')).toBe('handed');
      expect(box.queueRuns[0]?.args).toEqual(['queue', '--thread', 'native-proved', '--message=--resume please']);
    });

    test('handed on Codex’s own "Queued message <id> for thread <thread>" line, whatever the exit; refused without it', async () => {
      const { box, harness, spec } = await proved();
      for (const answer of [
        { exitCode: 1, stdout: '' },
        { exitCode: 0, stdout: '' },
        { exitCode: 0, stdout: 'Queued message 0197-aa for thread some-other-thread\n' },
      ]) {
        box.answerQueue(answer);
        expect(await harness.inject?.(spec.ferret, 'hi')).toBe('unavailable');
      }
      // Codex said it queued it: a later non-zero exit or signal does not make it unsent (review #F4344).
      for (const answer of [
        { exitCode: 0, stdout: queued },
        { exitCode: 1, stdout: queued },
        { exitCode: null, signal: 'SIGTERM', stdout: queued },
      ]) {
        box.answerQueue(answer);
        expect(await harness.inject?.(spec.ferret, 'hi')).toBe('handed');
      }
    });

    test('cut off by a signal (the timeout) with no acknowledgement: uncertain — it may still land, so it is never typed', async () => {
      const { box, harness, spec } = await proved();
      box.answerQueue({ exitCode: null, signal: 'SIGTERM', stdout: '' });
      expect(await harness.inject?.(spec.ferret, 'hi')).toBe('uncertain');
    });

    test('a child that cannot start is unavailable, never a throw', async () => {
      const { box, harness, spec } = await proved();
      box.answerQueue({ exitCode: 0, stdout: queued, throws: true });
      expect(await harness.inject?.(spec.ferret, 'hi')).toBe('unavailable');
    });

    test('no proved conversation yet: unavailable, and no child is run', async () => {
      const box = registeredCodex();
      cleanups.push(box.cleanup);
      const harness = box.build();
      const spec = box.spec();
      await harness.start(spec, box.runner, ENV);
      box.answerQueue({ exitCode: 0, stdout: queued });
      expect(await harness.inject?.(spec.ferret, 'hi')).toBe('unavailable');
      expect(box.queueRuns).toEqual([]);
    });

    test('codex not located: unavailable, no child', async () => {
      const { box, harness, spec } = await proved();
      box.missingCodex();
      box.answerQueue({ exitCode: 0, stdout: queued });
      expect(await harness.inject?.(spec.ferret, 'hi')).toBe('unavailable');
      expect(box.queueRuns).toEqual([]);
    });

    test('text over 64 KiB is typed as before: unavailable, no child', async () => {
      const { box, harness, spec } = await proved();
      box.answerQueue({ exitCode: 0, stdout: queued });
      expect(await harness.inject?.(spec.ferret, 'x'.repeat(64 * 1024 + 1))).toBe('unavailable');
      expect(box.queueRuns).toEqual([]);
      expect(await harness.inject?.(spec.ferret, 'x'.repeat(64 * 1024))).toBe('handed');
    });

    test('the message text never appears in a log call, on success or failure', async () => {
      const { box, harness, spec } = await proved();
      box.answerQueue({ exitCode: 0, stdout: queued });
      await harness.inject?.(spec.ferret, 'FIXTURE_SECRET_TEXT');
      box.answerQueue({ exitCode: 1, stdout: '' });
      await harness.inject?.(spec.ferret, 'FIXTURE_SECRET_TEXT');
      box.answerQueue({ exitCode: 0, stdout: queued, throws: true });
      await harness.inject?.(spec.ferret, 'FIXTURE_SECRET_TEXT');
      expect(box.warnings.length).toBeGreaterThan(0);
      expect(JSON.stringify(box.warnings)).not.toContain('FIXTURE_SECRET_TEXT');
      expect(JSON.stringify(box.warningFields)).not.toContain('FIXTURE_SECRET_TEXT');
    });
  });
}
