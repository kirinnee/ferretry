import { describe, expect, it } from 'bun:test';
import type { FerretRecord, Harness, Runner } from '../../../../contract/index.ts';
import { HarnessTranscript } from '../../../../daemon/adapters/session/live/harness-transcript.ts';
import { buildLiveEvents } from '../../../../daemon/modules/live-events.ts';

/** A ferret stopped because a daemon restart cut its turn off says so in its live readout; any other stopped ferret says nothing. */
const AT = '2026-11-08T10:00:00.000Z';
const CUT = 'the daemon restarted while this turn was running; it was not finished';
const state = { id: 'f1', status: 'running', turn: 1, turnState: 'your-turn', turnStateAt: AT };

const sampleOf = async (
  record: Partial<FerretRecord> | undefined,
  mask: (value: string) => string = value => value,
  runner: Partial<Runner> = {},
) => {
  const harness = {
    transcriptStamp: async () => undefined,
    transcriptTail: async () => ({ kind: 'unresolved' as const }),
  } as unknown as Harness;
  const { live } = buildLiveEvents({
    readState: async () => state,
    record: () => record as FerretRecord | undefined,
    runner: () => runner as unknown as Runner,
    transcript: new HarnessTranscript(
      () => harness,
      () => 'fake-acp' as never,
    ),
    clock: { now: () => AT },
    every: () => () => undefined,
    redaction: {
      read: async (run: (scope: { text: (value: string) => string }) => unknown) => run({ text: mask }),
    } as never,
    harness: () => undefined,
    drafts: () => undefined,
    history: () => undefined,
  });
  return await live.sample('f1', new AbortController().signal);
};

describe('the live readout of a ferret a daemon restart cut off', () => {
  it("carries the runner's sentence as the frame's text while the ferret is stopped by it", async () => {
    const sampled = await sampleOf({ state: 'stopped', cause: { kind: 'terminal_gone', explained: CUT } });
    expect(sampled?.verb).toBe(CUT);
  });

  it('masks that sentence like any other readout text', async () => {
    const sampled = await sampleOf({ state: 'stopped', cause: { kind: 'terminal_gone', explained: CUT } }, v =>
      v.replace('daemon', '[x]'),
    );
    expect(sampled?.verb).toContain('[x]');
    expect(sampled?.verb).not.toContain('daemon');
  });

  it('says nothing for an ordinary vanished terminal, a live ferret, or an unknown one', async () => {
    expect((await sampleOf({ state: 'stopped', cause: { kind: 'terminal_gone' } }))?.verb).toBeUndefined();
    expect((await sampleOf({ state: 'working' }))?.verb).toBeUndefined();
    expect((await sampleOf(undefined))?.verb).toBeUndefined();
  });

  it('marks the frame interrupted, so the page draws it where no turn is working', async () => {
    const sampled = await sampleOf({ state: 'stopped', cause: { kind: 'terminal_gone', explained: CUT } });
    expect(sampled).toMatchObject({ verb: CUT, interrupted: true });
  });

  /** The resume clears the cause the journal held; the runner's own record is what keeps the readout saying it. */
  it("still says it after the ferret was resumed, from the runner's durable record, until that record is gone", async () => {
    const resumed = { state: 'idle' } as Partial<FerretRecord>;
    const said = await sampleOf(resumed, undefined, { interrupted: async () => CUT });
    expect(said).toMatchObject({ verb: CUT, interrupted: true });
    expect((await sampleOf(resumed, undefined, { interrupted: async () => undefined }))?.verb).toBeUndefined();
    expect((await sampleOf(resumed, undefined, { interrupted: async () => undefined }))?.interrupted).toBeUndefined();
  });

  it('a runner that cannot answer says nothing, and a ferret nobody holds is never asked', async () => {
    const failing = await sampleOf({ state: 'idle' }, undefined, {
      interrupted: async () => {
        throw new Error('unreadable');
      },
    });
    expect(failing?.verb).toBeUndefined();
    let asked = 0;
    await sampleOf(undefined, undefined, {
      interrupted: async () => {
        asked += 1;
        return CUT;
      },
    });
    expect(asked).toBe(0);
  });
});
