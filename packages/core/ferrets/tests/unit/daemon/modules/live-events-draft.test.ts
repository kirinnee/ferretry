import { describe, expect, it } from 'bun:test';
import type { FerretRecord, Harness, ReplyDraftSource, Runner } from '../../../../contract/index.ts';
import { HarnessTranscript } from '../../../../daemon/adapters/session/live/harness-transcript.ts';
import { buildLiveEvents } from '../../../../daemon/modules/live-events.ts';

/** `?draft=1`: the draft source is built from the ferret's own harness and the Live replies plugin's source, and is off without it. */
const AT = '2026-12-17T10:00:00.000Z';
const working = { id: 'f1', status: 'running', turn: 1, turnState: 'working', turnStateAt: AT };

const build = (
  harnessFor: (ferret: string) => Pick<Harness, 'replyDraft'> | undefined,
  drafts: () => ReplyDraftSource | undefined,
  state: unknown = working,
  tailHead?: () => { readonly epoch: number; readonly seq: number },
) => {
  const transcriptHarness = {
    transcriptStamp: async () => undefined,
    transcriptTail: async () => ({ kind: 'unresolved' as const }),
  } as unknown as Harness;
  return buildLiveEvents({
    readState: async () => state,
    record: () => ({ state: 'running' }) as unknown as FerretRecord,
    runner: () => ({}) as unknown as Runner,
    transcript: new HarnessTranscript(
      () => transcriptHarness,
      () => 'fake' as never,
    ),
    clock: { now: () => AT },
    every: () => () => undefined,
    redaction: { read: async (run: (scope: object) => unknown) => run({}) } as never,
    harness: ferret => harnessFor(ferret),
    drafts,
    history: () => undefined,
    ...(tailHead === undefined ? {} : { tailHead }),
  }).draft;
};

describe('the reply draft source of the live events', () => {
  it('keeps an active ferret boundary while another ferret writes more than 512 drafts', async () => {
    let seq = 4;
    let other = 0;
    const draft = build(
      ferret => ({
        replyDraft: async () => ({ id: ferret === 'f1' ? 'held' : `other-${other++}`, text: 'Invented words' }),
      }),
      () => ({ draft: async (_ferret, signal, read) => await read(signal) }),
      working,
      () => ({ epoch: 1, seq }),
    );
    const signal = new AbortController().signal;
    await draft.draft('f1', signal);
    seq = 900;
    for (let index = 0; index < 513; index++) await draft.draft('f2', signal);
    expect((await draft.draft('f1', signal)).draft?.after).toEqual({ epoch: 1, seq: 4 });
  });

  it('serializes two readers of one ferret so a later sample cannot claim its first boundary', async () => {
    let seq = 4;
    let calls = 0;
    let entered!: () => void;
    const started = new Promise<void>(resolve => {
      entered = resolve;
    });
    let release!: () => void;
    const held = new Promise<void>(resolve => {
      release = resolve;
    });
    const draft = build(
      () => ({
        replyDraft: async () => {
          calls++;
          if (calls === 1) {
            entered();
            await held;
          }
          return { id: 'same-block', text: 'Invented growing words' };
        },
      }),
      () => ({ draft: async (_ferret, signal, read) => await read(signal) }),
      working,
      () => ({ epoch: 1, seq }),
    );
    const signal = new AbortController().signal;
    const first = draft.draft('f1', signal);
    await started;
    seq = 9;
    const second = draft.draft('f1', signal);
    try {
      await Promise.resolve();
      await Promise.resolve();
      expect(calls).toBe(1);
    } finally {
      release();
    }
    expect((await first).draft?.after).toEqual({ epoch: 1, seq: 4 });
    expect((await second).draft?.after).toEqual({ epoch: 1, seq: 4 });
  });

  it('captures the log head before sampling and keeps the boundary on the same draft after reconnect', async () => {
    let seq = 4;
    let id = 'r1';
    const draft = build(
      () => ({
        replyDraft: async () => {
          seq += 1;
          return { id, text: 'Invented growing reply' };
        },
      }),
      () => ({ draft: async (_ferret, signal, read) => await read(signal) }),
      working,
      () => ({ epoch: 1, seq }),
    );
    expect((await draft.draft('f1', new AbortController().signal)).draft).toMatchObject({
      after: { epoch: 1, seq: 4 },
    });
    seq = 20;
    expect((await draft.draft('f1', new AbortController().signal)).draft).toMatchObject({
      after: { epoch: 1, seq: 4 },
    });
    id = 'r2';
    expect((await draft.draft('f1', new AbortController().signal)).draft).toMatchObject({
      after: { epoch: 1, seq: 21 },
    });
  });
  it("hands the provider the harness read for that ferret and answers the provider's draft", async () => {
    const asked: string[] = [];
    const draft = build(
      ferret => ({ replyDraft: async id => (asked.push(`${ferret}:${id}`), { id: 'r1', text: 'raw' }) }),
      () => ({
        draft: async (_ferret, _signal, read) => {
          const got = await read(new AbortController().signal);
          return got === undefined ? undefined : { id: got.id, text: `masked ${got.text}` };
        },
      }),
    );
    const answer = await draft.draft('f1', new AbortController().signal);
    expect(draft.available()).toBe(true);
    expect(answer.draft).toEqual({ id: 'r1', text: 'masked raw' });
    expect(asked).toEqual(['f1:f1']);
  });

  it('is unavailable and never touches a harness while the plugin is off', async () => {
    let touched = 0;
    const draft = build(
      () => (touched++, { replyDraft: async () => ({ id: 'r1', text: 'x' }) }),
      () => undefined,
    );
    const answer = await draft.draft('f1', new AbortController().signal);
    expect(draft.available()).toBe(false);
    expect(answer.draft).toBeUndefined();
    expect(touched).toBe(0);
  });
});
