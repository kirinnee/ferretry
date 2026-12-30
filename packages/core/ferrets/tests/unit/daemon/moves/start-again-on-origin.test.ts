import { describe, expect, test } from 'bun:test';
import { ResumeRefused } from '../../../../daemon/lib/session/resume/index.ts';
import {
  relaunchInPlace,
  type RelaunchShape,
  type RestartRelaunch,
} from '../../../../daemon/modules/restart-in-place.ts';

/**
 * A launch that fails AFTER the live pane was let go is started ONCE more on the login the ferret came from, on the conversation
 * it was bound to and the effort it ran on, with the same hand-over. It does that only when THIS move reached its commit and
 * nobody asked for a stop meanwhile: a refusal before the commit never let the pane go, so a ferret that is gone then was stopped
 * by somebody else, and a stop somebody asked for is theirs to undo.
 */

const ID = 'ferret-a' as never;
const request = {
  agent: 'two',
  allowContextDowngrade: false,
  forceInflight: false,
  origin: { kind: 'person' },
  movedBy: 'owner',
} as never;
const config = { runtimeGeneration: 0, mode: 'auto', model: 'model-main', launchReasoningEffort: 'high' } as never;

const shapeOf = (onto: RelaunchShape['onto'], back?: RelaunchShape['back']): RelaunchShape => ({
  from: 'main',
  to: 'two',
  model: 'model-two',
  handle: 'pane-1',
  conversation: { kind: 'resume' },
  onto,
  ...(back === undefined ? {} : { back }),
  restamp: retained => retained,
});

/** What a relaunch is run from, with the old pane GONE after the first look (and no handle in the registry). */
function world(options: { readonly commits: boolean; readonly stopped?: boolean }) {
  const calls: RestartRelaunch[] = [];
  const settled: string[] = [];
  /** Every line written into the ferret's own journal, by its type. */
  const journal: string[] = [];
  const reports: string[] = [];
  let looks = 0;
  const ctx = {
    storage: {
      append: async (_id: string, type: string, fields: Record<string, unknown>) => {
        journal.push(type);
        if (type === 'session.move_failed') settled.push(String(fields['detail'] ?? ''));
      },
      updateConfig: async () => undefined,
      readState: async () => undefined,
    },
    clock: { now: () => '2026-12-25T00:00:00.000Z' },
    reports: {
      write: async (_id: string, document: string) => {
        reports.push(document);
        return '/state/move-inflight.md';
      },
      append: async () => undefined,
    },
    preflight: {
      gate: () => ({ proceed: true, forced: false }),
      document: () => '',
      describe: () => ({ items: [] }),
      handoff: () => 'the hand-over',
      settle: () => '',
      summarize: () => '',
    },
    restart: {
      record: () => ({ runtime: 'two', harness: 'claude', handle: undefined, stopped: options.stopped === true }),
      relaunch: async (call: RestartRelaunch) => {
        calls.push(call);
        if (calls.length === 1) {
          if (options.commits) await call.committed();
          throw new ResumeRefused('the first launch refused');
        }
        return { disposition: 'revived' };
      },
    },
    jobs: { keeper: () => undefined, sleep: async () => undefined, nowMs: () => 0, log: { warn: () => undefined } },
    paneIdentity: async () => (++looks === 1 ? 'pane-1' : undefined),
    inspect: async () => ({ worstVerdict: 'clear' }),
    refused: async () => undefined,
    view: async () => ({}),
    observed: async () => undefined,
  };
  return { ctx: ctx as never, calls, settled, journal, reports };
}

const run = async (w: ReturnType<typeof world>, shape: RelaunchShape): Promise<string> =>
  await relaunchInPlace(w.ctx, ID, request, config, shape).then(
    () => 'moved',
    (error: unknown) => (error instanceof Error ? error.message : String(error)),
  );

describe('a launch that fails after the stop is started again on the login it came from', () => {
  test('it is, on the conversation it was bound to and the effort it ran on, with the same hand-over', async () => {
    const w = world({ commits: true });

    const said = await run(w, shapeOf({ runtime: 'two', model: 'model-two', conversation: 'conv-1' }));

    expect(w.calls).toHaveLength(2);
    expect(w.calls[1]?.onto).toEqual({ runtime: 'main', model: 'model-main', effort: 'high', conversation: 'conv-1' });
    expect(w.calls[1]?.message).toBe(w.calls[0]?.message);
    expect(said).toContain('started again on main');
  });

  test('a move that refused BEFORE its commit does not: the ferret that is gone then was stopped by somebody else', async () => {
    const w = world({ commits: false });

    const said = await run(w, shapeOf({ runtime: 'two', model: 'model-two', conversation: 'conv-1' }));

    expect(w.calls).toHaveLength(1);
    expect(said).not.toContain('started again');
  });

  test('nor behind a stop somebody asked for', async () => {
    const w = world({ commits: true, stopped: true });

    const said = await run(w, shapeOf({ runtime: 'two', model: 'model-two', conversation: 'conv-1' }));

    expect(w.calls).toHaveLength(1);
    expect(said).not.toContain('started again');
  });

  test('a Start-fresh move goes back to the conversation it was bound to, not to a new one', async () => {
    const w = world({ commits: true });

    await run(w, shapeOf({ runtime: 'two', model: 'model-two' }, { conversation: 'conv-0' }));

    expect(w.calls).toHaveLength(2);
    expect(w.calls[0]?.onto?.conversation).toBeUndefined();
    expect(w.calls[1]?.onto?.conversation).toBe('conv-0');
  });

  test('a ferret whose earlier conversation is not known is not started again, and the answer says so', async () => {
    const w = world({ commits: true });

    const said = await run(w, shapeOf({ runtime: 'two', model: 'model-two' }));

    expect(w.calls).toHaveLength(1);
    expect(said).toContain('not known');
  });
});

describe('the last look before the live pane is let go', () => {
  const asked = async (answer: string | undefined) => {
    const w = world({ commits: true });
    const said = await relaunchInPlace(
      w.ctx,
      ID,
      { ...(request as object), lastLook: async () => answer } as never,
      config,
      shapeOf({ runtime: 'two', model: 'model-two', conversation: 'conv-1' }),
    ).then(
      () => 'moved',
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    return { said, calls: w.calls.length };
  };

  test('a sentence refuses the move before its commit: nothing is written and nothing is started again', async () => {
    expect(await asked('it had begun its next step')).toEqual({ said: 'it had begun its next step', calls: 0 });
  });

  test('no sentence lets it go on as ever', async () => {
    expect((await asked(undefined)).calls).toBe(2);
  });

  test('a ferret asked five times while it was in a step has no line of it in its journal, and its last report stays', async () => {
    const lines: string[] = [];
    // The step had begun at the first look (nothing is written at all), or only at the last one (the report was made by then).
    for (const begun of ['first', 'first', 'first', 'last', 'last']) {
      const w = world({ commits: true });
      const looks: string[] = [];
      const lastLook = async (when: string) => {
        looks.push(when);
        return when === begun ? 'it had begun its next step' : undefined;
      };
      await relaunchInPlace(
        w.ctx,
        ID,
        { ...(request as object), lastLook } as never,
        config,
        shapeOf({ runtime: 'two', model: 'model-two', conversation: 'conv-1' }),
      ).catch(() => undefined);
      lines.push(...w.journal);
      expect(looks).toEqual(begun === 'first' ? ['first'] : ['first', 'last']);
      expect(w.reports).toHaveLength(begun === 'first' ? 0 : 1);
    }
    expect(lines).toEqual([]);
  });

  test('a move that fails otherwise has both its lines, whether the look was reached or not', async () => {
    for (const commits of [true, false]) {
      const w = world({ commits });
      await relaunchInPlace(
        w.ctx,
        ID,
        { ...(request as object), lastLook: async () => undefined } as never,
        config,
        shapeOf({ runtime: 'two', model: 'model-two', conversation: 'conv-1' }),
      ).catch(() => undefined);
      expect(w.journal).toEqual(['session.moving', 'session.move_failed']);
    }
  });

  test('the look once the pane is gone goes with the relaunch, and a second start on the old login is told the same', async () => {
    const w = world({ commits: true });
    const afterPane = async () => 'one call may have been cut';
    await relaunchInPlace(
      w.ctx,
      ID,
      { ...(request as object), afterPane } as never,
      config,
      shapeOf({ runtime: 'two', model: 'model-two', conversation: 'conv-1' }),
    ).catch(() => undefined);
    expect((w.calls[0] as { afterPane?: unknown }).afterPane).toBe(afterPane);
    expect(w.calls[1]?.message).toEndWith('one call may have been cut');
  });
});

describe('a change of model on the runtime the ferret is already on', () => {
  const sameRuntime = (retune: boolean): RelaunchShape => ({
    from: 'main',
    to: 'main',
    model: 'model-new',
    handle: 'pane-1',
    conversation: { kind: 'resume' },
    onto: { runtime: 'main', model: 'model-new', conversation: 'conv-1' },
    ...(retune ? { retune: true as const } : {}),
    restamp: retained => retained,
  });

  test('a model that does not come up leaves the ferret running again on the model it had, in the same conversation', async () => {
    const w = world({ commits: true });

    const said = await run(w, sameRuntime(true));

    expect(w.calls).toHaveLength(2);
    expect(w.calls[1]?.onto).toEqual({ runtime: 'main', model: 'model-main', effort: 'high', conversation: 'conv-1' });
    expect(said).toContain('started again on model-main');
    expect(said).not.toContain('the login it came from');
  });

  test('a plain Restart that failed is still not started a second time: the same start would fail again', async () => {
    const w = world({ commits: true });

    const said = await run(w, sameRuntime(false));

    expect(w.calls).toHaveLength(1);
    expect(said).not.toContain('started again');
  });
});
