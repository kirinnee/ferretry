import { fixedClock } from '@ferretry/kernel/testing';
import { describe, expect, test } from 'bun:test';
import { SendLineSchema } from '@ferretry/core-mailbox/contract';
import { SENDS_STATE } from '../../../../contract/index.ts';
import { StateSendLedger } from '../../../../daemon/delivery/adapters/state-send-ledger.ts';
import { defaultSendTrackerSettings, defaultSessionSendSettings } from '@ferretry/core-mailbox/contract';
import { SendTracker, SessionSendService } from '../../../../../../core/mailbox/daemon/lib/delivery/index.ts';
import type { ObservedHumanInput } from '../../../../daemon/seams/transcript-types.ts';
import { memoryStatePort } from '../../../support/state.ts';

const F1 = 'f1' as never;
const MESSAGE = 'repeat this exact Codex message';
/** Inside the five seconds of clock-skew slack an ordinary send's window allows. */
const OLD_INPUT_AT = '2026-11-11T01:00:26.000Z';
const PENDING_AT = '2026-11-11T01:00:28.000Z';
const RETRY_AT = '2026-11-11T01:00:30.000Z';
const ENTER_AT = '2026-11-11T01:00:32.000Z';

const input = (proofKey: string, observedAt: string): ObservedHumanInput => ({
  harness: 'codex',
  text: MESSAGE,
  proof: 'normal-user-record',
  observedAt,
  proofKey,
  shapeVersion: 1,
});

interface Shape {
  readonly fate?: 'accepted' | 'unaccounted';
  readonly attempt?: number;
  readonly acceptedAt?: string;
  readonly attemptAt?: string;
  readonly inputs?: readonly ObservedHumanInput[];
  /** A durable floor, as a repair of taken-back text writes it. */
  readonly evidenceNotBefore?: string;
}

async function world(shape: Shape = {}) {
  const ledger = new StateSendLedger(memoryStatePort([SENDS_STATE]), { now: () => OLD_INPUT_AT as never });
  const base = {
    acceptedTurn: 0,
    path: 'direct' as const,
    message: MESSAGE,
    matchText: MESSAGE,
    senderKind: 'human' as const,
  };
  await ledger.accept(F1, {
    ...base,
    sendId: 'send-1',
    acceptedAt: shape.acceptedAt ?? PENDING_AT,
    attempt: shape.attempt ?? 1,
    attemptAt: shape.attemptAt ?? shape.acceptedAt ?? PENDING_AT,
    fate: shape.fate ?? 'accepted',
    ...(shape.evidenceNotBefore === undefined ? {} : { evidenceNotBefore: shape.evidenceNotBefore }),
  } as never);

  let now = RETRY_AT;
  const inputs: readonly ObservedHumanInput[] = shape.inputs ?? [input('native-a:2:0:message', OLD_INPUT_AT)];
  const serial = { run: async (_id: unknown, work: () => Promise<unknown>) => await work() };
  const clock = { now: () => now };
  const retyped: string[] = [];
  const tracker = new SendTracker(
    {
      after: fixedClock().after,
      ledger,
      evidence: { read: async () => ({ readable: true, inputs }) },
      terminal: {
        observe: async () => ({ alive: true, dead: false, promptReady: true, activeWork: false }),
        heldAt: async () => undefined,
      },
      repository: {
        read: async () => ({ id: 'f1', status: 'running', mode: 'auto', turn: 4 }),
        journal: async () => {},
      },
      attempts: {
        reattempt: async (_id: unknown, sendId: string) => {
          retyped.push(sendId);
          return (await ledger.list(F1)).find(row => row.sendId === sendId)!;
        },
        resubmit: async () => (await ledger.list(F1)).find(row => row.sendId === 'send-1')!,
      },
      notifier: { notify: async () => {}, arrived: async () => {} },
      alarm: { stuck: async () => {} },
      scheduler: { schedule: () => {}, cancelAll: () => {} },
      roster: { sessions: () => [] },
      serial,
      clock,
    } as never,
    defaultSendTrackerSettings,
  );
  return {
    ledger,
    retyped,
    row: async () => (await ledger.list(F1)).find(r => r.sendId === 'send-1')!,
    /** One tracker look, `afterMs` after the Retry. */
    look: async (afterMs: number) => {
      now = new Date(Date.parse(RETRY_AT) + afterMs).toISOString();
      await tracker.check(F1);
    },
  };
}

describe('EVIDENCE FLOOR: sends without a floor keep the normal clock-skew slack', () => {
  for (const attempt of [1, 2]) {
    test(`RV7 SHAPE: an ordinary row at attempt ${attempt} with equal times (no mark, no Retry) delivers from a near-boundary input`, async () => {
      const w = await world({
        attempt,
        acceptedAt: RETRY_AT,
        attemptAt: RETRY_AT,
        // Written four seconds before the send was accepted: within `matchSlackMs`, so it still proves delivery.
        inputs: [input('ordinary-native', OLD_INPUT_AT)],
      });
      expect((await w.row()).evidenceNotBefore).toBeUndefined();
      await w.look(1_000);
      const saved = await w.row();
      expect(saved.fate).toBe('delivered');
      expect(saved.evidence?.key).toBe('ordinary-native');
    });
  }

  test('an ordinary unconfirmed send keeps its acceptance across a person’s Retry and writes no floor', async () => {
    const w = await world({ fate: 'unaccounted' });
    const ledgerRow = await w.row();
    const plain = new StateSendLedger(memoryStatePort([SENDS_STATE]), { now: () => OLD_INPUT_AT as never });
    await plain.accept(F1, { ...ledgerRow, unaccountedReason: 'timeout' } as never);
    const service = new SessionSendService(
      {
        ledger: plain,
        repository: {
          read: async () => ({ id: 'f1', status: 'running', mode: 'auto', turn: 4 }),
          journal: async () => {},
        },
        terminal: {
          observe: async () => ({ alive: true, dead: false, promptReady: true, activeWork: false }),
          heldAt: async () => undefined,
          deliver: async () => {},
        },
        serial: { run: async (_id: unknown, work: () => Promise<unknown>) => await work() },
        clock: { now: () => RETRY_AT },
        tracking: { track: () => {} },
      } as never,
      defaultSessionSendSettings,
    );
    const retried = await service.reattempt(F1, 'send-1', { by: 'person', force: true });
    expect(retried.acceptedAt).toBe(PENDING_AT);
    expect(retried.attemptAt).toBe(RETRY_AT);
    expect(retried.evidenceNotBefore).toBeUndefined();
  });
});

describe('EVIDENCE FLOOR: the ledger line', () => {
  const line = {
    sendId: 'send-1',
    acceptedAt: RETRY_AT,
    acceptedTurn: 0,
    path: 'direct',
    message: MESSAGE,
    fate: 'accepted',
    at: RETRY_AT,
  } as const;

  test('carries the floor as an instant, and a line written before it existed parses unchanged', () => {
    const parse = (value: unknown) => SendLineSchema.safeParse(value);
    expect(parse(line).data).toEqual(line as never);
    expect(parse({ ...line, evidenceNotBefore: RETRY_AT }).data?.evidenceNotBefore).toBe(RETRY_AT as never);
    expect(parse({ ...line, evidenceNotBefore: 'yesterday' }).success).toBe(false);
  });

  test('is durable: a ledger read back from its lines still holds the floor', async () => {
    const state = memoryStatePort([SENDS_STATE]);
    const ledger = new StateSendLedger(state, { now: () => RETRY_AT as never });
    await ledger.accept(F1, { ...line, evidenceNotBefore: RETRY_AT } as never);
    const reopened = new StateSendLedger(state, { now: () => ENTER_AT as never });
    expect((await reopened.list(F1))[0]?.evidenceNotBefore).toBe(RETRY_AT);
  });
});

describe('EVIDENCE FLOOR: a floor (a repair of taken-back text) has no slack', () => {
  test('an input written before the floor, even inside the ordinary slack, does not prove the send', async () => {
    const w = await world({
      acceptedAt: RETRY_AT,
      attemptAt: RETRY_AT,
      evidenceNotBefore: ENTER_AT,
      inputs: [input('rewound', OLD_INPUT_AT)],
    });
    expect((await w.row()).evidenceNotBefore).toBe(ENTER_AT);
    await w.look(1_000);
    const saved = await w.row();
    expect(saved.fate).not.toBe('delivered');
    expect(saved.evidence).toBeUndefined();
  });

  test('an input written at or after the floor proves it', async () => {
    const after = '2026-11-11T01:00:33.000Z';
    const w = await world({
      acceptedAt: RETRY_AT,
      attemptAt: RETRY_AT,
      evidenceNotBefore: ENTER_AT,
      inputs: [input('after-enter', after)],
    });
    await w.look(4_000);
    const saved = await w.row();
    expect(saved.fate).toBe('delivered');
    expect(saved.evidence?.key).toBe('after-enter');
  });
});
