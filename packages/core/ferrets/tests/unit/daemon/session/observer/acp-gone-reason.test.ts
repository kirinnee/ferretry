import { afterEach, describe, expect, it } from 'bun:test';
import type { FerretId, FerretRecord } from '../../../../../contract/index.ts';
import { FakeRunner, T0 as RECORD_T0 } from '../../../../../contract/testing/index.ts';
import { turnPaneEvidenceOfLook } from '../../../../../daemon/adapters/session/observer/runner-look.ts';
import { parseSessionId } from '../../../../../daemon/lib/session-id.ts';
import { buildTurnWatch } from '../../../../../daemon/modules/turn-watch.ts';
import { memoryStorage, RecordingLog, sessionConfig } from '../../../../support/daemon/storage.ts';

/**
 * A ferret on the ACP runner: the turn watch reaches its runner BY THE FERRET (the record's `runner`), and when that runner
 * proves a daemon restart cut a turn off, its sentence is the reason the journal records — never the generic one.
 */
const AT = '2026-11-08T10:00:00.000Z';
const CUT = 'the daemon restarted while this turn was running; it was not finished';
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

class AcpFake extends FakeRunner {
  cut: string | undefined;
  async interruption(): Promise<string | undefined> {
    return this.cut;
  }
}

async function watched(cut: string | undefined) {
  const made = await memoryStorage({ clock: { now: () => AT } });
  cleanups.push(async () => await made.storage.close());
  const id = parseSessionId('acp-1');
  await made.storage.writeConfig(id, sessionConfig(id));
  await made.storage.writeState(id, { id, status: 'running', turn: 1, turnState: 'working', turnStateAt: AT });
  const runner = Object.assign(new AcpFake(), { requireFerret: true, cut });
  const record = {
    format: 1,
    id: id as unknown as FerretId,
    name: id,
    role: 'lead',
    harness: 'fake-acp',
    runner: 'acp',
    folder: '/work/acp-1',
    state: 'working',
    handle: runner.adoptable(id as unknown as FerretId),
    createdAt: RECORD_T0,
    stateAt: RECORD_T0,
  } as FerretRecord;
  const asked: Array<FerretId | undefined> = [];
  const settled: Array<{ from: string; reason: string; explained?: string }> = [];
  let timer: (() => void) | undefined;
  const { host } = buildTurnWatch({
    storage: made.storage,
    tail: { tail: async () => ({ kind: 'unresolved' }) },
    record: () => record,
    live: () => [record],
    // The runner of THIS ferret, by the ferret named: a call that names none gets nothing.
    runner: ferret => {
      asked.push(ferret);
      return ferret === record.id ? runner : undefined;
    },
    turnObserved: async () => undefined,
    settleGone: async (_ferret, _handle, exited) => {
      settled.push(exited);
      return true;
    },
    settleExited: async () => true,
    clock: { now: () => AT },
    every: (_intervalMs, tick) => {
      timer = tick;
      return () => undefined;
    },
    yieldToLoop: async () => undefined,
    log: new RecordingLog(),
  });
  host.arm();
  return {
    runner,
    asked,
    settled,
    id: record.id,
    tick: async () => {
      timer?.();
      await new Promise(resolve => setTimeout(resolve, 50));
    },
  };
}

describe('the turn watch on an acp ferret', () => {
  it("asks for the runner by the ferret, and settles a restart-cut turn with the runner's sentence", async () => {
    const fleet = await watched(CUT);
    fleet.runner.reboot();
    await fleet.tick();
    expect(fleet.asked.length).toBeGreaterThan(0);
    expect(new Set(fleet.asked)).toEqual(new Set([fleet.id]));
    expect(fleet.settled).toEqual([{ from: 'running', reason: CUT, explained: CUT }]);
  });

  it('keeps the generic reason when the runner proves nothing was cut off', async () => {
    const fleet = await watched(undefined);
    fleet.runner.reboot();
    await fleet.tick();
    expect(fleet.settled).toEqual([
      {
        from: 'running',
        reason: 'the agent is no longer running: its terminal is gone, so how it exited was not recorded',
      },
    ]);
  });
});

describe('what a look from an agent that is not claude or codex carries', () => {
  it('keeps its permission request, whatever harness key it names', () => {
    // The shape the ACP runner holds (its own tests build it with the real mapping): a request of a harness this build has no family for.
    const request = {
      id: '0123456789abcdef',
      harness: 'fake-acp',
      tool: 'Run ls',
      action: 'run',
      what: '{"command":"ls"}',
      question: 'Allow Run ls?',
      options: [
        { number: 1, label: 'Allow once', kind: 'allow' },
        { number: 2, label: 'Reject once', kind: 'deny' },
      ],
      selected: 1,
    };
    const evidence = turnPaneEvidenceOfLook({ frame: 'f', working: false, atPrompt: false, permission: true, request });
    expect(evidence.request).toEqual(request as never);
  });
});
