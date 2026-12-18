import { describe, expect, test } from 'bun:test';
import { StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import type { JobSpec } from '@ferretry/kernel/contract';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import { HoldsFile, InputAnswersCursorFile, InputRequestFiles } from '../../../../contract/index.ts';
import { buildInputs, type InputsContext } from '../../../../daemon/inputs.ts';
import { EphemeralValues } from '../../../../daemon/lib/inputs/ephemeral-values.ts';
import { QuarantineRegistry } from '../../../../daemon/lib/inputs/quarantine.ts';

/**
 * The owner's dismissals of an input card are read once the requests they end are back. One failed sweep (a full disk, a read that
 * threw) after the restore must not stop that for the rest of the process: a later successful `inputs-sweep` reads them. A restore
 * that never brought the requests back keeps the feed shut, because a dismissal read before its request exists would be lost.
 */
const clock = { now: () => 1_000_000, nowMs: () => 1_000_000, sleep: async () => undefined };

function world(options: { failRestore?: boolean } = {}) {
  const folder = new MemoryStateFolder();
  const real = folder.port([HoldsFile, InputRequestFiles, InputAnswersCursorFile]);
  const store = new StubAsksV2Store();
  const view = store.view('vault');
  const reads = { answers: 0 };
  const asks = {
    ...view,
    registerSource: view.registerSource.bind(view),
    find: view.find.bind(view),
    show: view.show.bind(view),
    raise: view.raise.bind(view),
    close: view.close.bind(view),
    answers: async (...args: Parameters<NonNullable<typeof view.answers>>) => {
      reads.answers += 1;
      return await (view.answers as NonNullable<typeof view.answers>)(...args);
    },
  };
  const jobs = new Map<string, JobSpec>();
  const failing = { sweep: false };
  const values = new (class extends EphemeralValues {
    override purge(): void {
      if (failing.sweep) throw new Error('the sweep could not run');
      super.purge();
    }
  })(clock);
  const port = {
    ...real,
    lines: ((...args: Parameters<typeof real.lines>) => {
      if (options.failRestore === true) throw new Error('the hold log is unreadable');
      return real.lines(...args);
    }) as typeof real.lines,
  };
  const ctx = {
    kernel: {
      clock,
      state: port,
      jobs: { add: (spec: JobSpec) => void jobs.set(spec.id, spec) },
      identity: { daemonName: 'test-host' },
      log: { warn: () => undefined },
    },
    needs: { asks, gate: { audit: async () => undefined } },
    hooks: { provider: () => 'unavailable' },
  } as unknown as InputsContext;
  const inputs = buildInputs(ctx, {
    values,
    quarantine: new QuarantineRegistry(clock),
    redact: async text => text,
  });
  const run = async (id: string) => await (jobs.get(id) as JobSpec).run(new AbortController().signal);
  return { inputs, run, reads, failing };
}

describe('the answers feed opens once the requests are back', () => {
  test('a restore that finished opens it', async () => {
    const w = world();
    await w.inputs.drainAnswers();
    expect(w.reads.answers).toBe(0);
    await w.run('inputs-restore');
    expect(w.reads.answers).toBe(1);
  });

  test('one failed sweep after the restore does not keep it shut: the next good sweep opens it', async () => {
    const w = world();
    w.failing.sweep = true;
    await expect(w.run('inputs-restore')).rejects.toThrow('the sweep could not run');
    await w.inputs.drainAnswers();
    expect(w.reads.answers).toBe(0);
    await expect(w.run('inputs-sweep')).rejects.toThrow('the sweep could not run');
    expect(w.reads.answers).toBe(0);
    w.failing.sweep = false;
    await w.run('inputs-sweep');
    expect(w.reads.answers).toBe(1);
  });

  test('a restore that never brought the requests back keeps it shut, whatever the sweeps do', async () => {
    const w = world({ failRestore: true });
    await expect(w.run('inputs-restore')).rejects.toThrow('the hold log is unreadable');
    await w.run('inputs-sweep');
    await w.inputs.drainAnswers();
    expect(w.reads.answers).toBe(0);
  });
});
