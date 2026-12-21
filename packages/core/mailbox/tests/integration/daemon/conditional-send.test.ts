import { describe, expect, it } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { FerretsApi, RunnerDelivery } from '@ferretry/core-ferrets/contract';
import {
  foldQueue,
  KeyedSerialExecutor,
  parseSessionId,
  type LedgerRecord,
  type QueueEvent,
} from '../../../contract/index.ts';
import { SessionQueueService } from '../../../daemon/lib/queue/service.ts';
import { buildSendHalf, type SendHalfDeps } from '../../../daemon/send-half.ts';
import { sendApi, type MailboxParts } from '../../../daemon/mailbox-api.ts';

const ID = parseSessionId('cut-ferret');
const START = '2026-12-20T18:00:00.000Z';

/** The production Mailbox port, send lane, lifecycle queue, terminal seam and durable queue/ledger, over a runner fake. */
function world() {
  const clock = fixedClock(START);
  const ferrets: FakeFerrets & Pick<FerretsApi, 'harness'> = new FakeFerrets();
  ferrets.add({ id: ferretId(ID), mode: 'auto', state: 'idle', harness: 'claude-code' });
  ferrets.setPrompt(ferretId(ID), { turnState: 'your-turn', turnStateAt: START });
  ferrets.handle = async id => ferrets.launchOf(id) as never;
  const typed: string[] = [];
  const faults = {
    held: false,
    enabled: true,
    busy: false,
    typing: false,
    stranded: false,
    question: false,
    before: async () => {},
    questionRead: () => {},
    wait: false,
  };
  ferrets.harness = async () =>
    ({
      observe: async () => ({
        ok: true,
        value: { alive: true, dead: false, promptReady: true, activeWork: faults.busy, typing: faults.typing },
      }),
      deliver: async (delivery: RunnerDelivery) => {
        await faults.before();
        if (faults.busy) return { ok: false, error: { refused: 'not_ready', why: 'busy' } };
        await delivery.beforeWrite?.();
        typed.push(delivery.text);
        if (faults.stranded) return { ok: false, error: { unconfirmed: true, stranded: true } };
        return { ok: true, value: 'turn-started' };
      },
      queue: async () => {
        throw new Error('conditional send must never reach native queue');
      },
    }) as never;
  let rows: LedgerRecord[] = [];
  const log: QueueEvent[] = [];
  const store = {
    messages: async () => foldQueue(log),
    append: async (_id: unknown, event: QueueEvent) => {
      log.push(event);
    },
  };
  const queue = new SessionQueueService({ store, clock, serial: new KeyedSerialExecutor() });
  const ledger = {
    list: async () => rows,
    accept: async (_id: unknown, row: LedgerRecord) => {
      rows.push(row);
      return { created: true, record: row };
    },
    settle: async (_id: unknown, id: string, fields: object) => {
      rows = rows.map(row => (row.sendId === id ? { ...row, ...fields } : row));
      return rows.find(row => row.sendId === id);
    },
    withdraw: async (_id: unknown, id: string) => {
      rows = rows.filter(row => row.sendId !== id);
    },
  };
  const kernel = {
    clock,
    redaction: {
      read: async (work: (scope: { text(text: string): string }) => unknown) => await work({ text: text => text }),
    },
    log: { info: () => {}, warn: () => {}, error: () => {} },
  };
  const send = buildSendHalf({
    kernel,
    ferrets,
    gate: { send: true, interrupt: true },
    transformMessage: async ({ text }: { text: string }) => ({ ok: true, value: { text } }),
    boundaries: { markInterrupted: () => {} },
    evidence: { read: async () => ({ readable: true, inputs: [] }) },
    keepFrame: async () => '/fixture/frame',
    stamp: async () => 'absent',
    clock,
    queue,
    queueStore: store,
    ledger,
    channel: {},
    askedQuestion: async () => {
      faults.questionRead();
      return faults.question ? { toolUseId: 'question' } : undefined;
    },
  } as unknown as SendHalfDeps);
  const api = sendApi({ kernel, send, queue, ledger } as unknown as MailboxParts);
  const expiresAt = clock.nowMs() + 5_000;
  const only = {
    launch: String(ferrets.launchOf(ferretId(ID))),
    endedAt: Date.parse(START),
    expiresAt,
    confirm: async () => !faults.held && faults.enabled && !faults.wait,
  };
  return {
    clock,
    ferrets,
    faults,
    typed,
    send,
    api,
    only,
    rows: () => rows,
    queue: () => foldQueue(log),
    deliver: async () =>
      await api.send(ferretId(ID), { kind: 'warden', only }, { message: 'continue', sendId: 'pickup-id' }),
  };
}

describe('conditional Warden delivery at the real Mailbox boundary', () => {
  it('withholds a send when a person takes the screen during Mailbox’s final question read', async () => {
    const w = world();
    w.faults.before = async () => {
      w.faults.questionRead = () => {
        w.faults.held = true;
      };
    };
    expect((await w.deliver()).ok).toBe(false);
    expect(w.faults.held).toBe(true);
    expect(w.typed).toEqual([]);
    expect(w.queue()).toEqual([]);
  });
  it('delivers once under the stable id, bypasses both queues, and persists its one-shot policy', async () => {
    const w = world();
    expect((await w.deliver()).ok).toBe(true);
    expect((await w.deliver()).ok).toBe(true);
    expect(w.typed).toEqual(['continue']);
    expect(w.queue()).toEqual([]);
    expect(w.rows()[0]).toMatchObject({ oneShot: true, senderKind: 'daemon' });
    await expect(w.send.sendActs.reattempt(ID, 'pickup-id', { by: 'daemon' })).rejects.toThrow('cannot be retried');
    await expect(w.send.sendActs.submit(ID, 'pickup-id')).rejects.toThrow('cannot be submitted later');
    expect(await w.send.sendActs.resubmitStuck(ID, 'pickup-id')).toBe('refused');
    expect(w.typed).toEqual(['continue']);
  });

  for (const change of [
    'held',
    'off',
    'working',
    'question',
    'interactive',
    'stopped',
    'launch',
    'turn',
    'expired',
    'busy',
    'typing',
    'waiting',
    'long-work',
  ] as const) {
    it(`refuses ${change} at the final runner write, retains no deferred work and never types after it clears`, async () => {
      const w = world();
      w.faults.before = async () => {
        if (change === 'held') w.faults.held = true;
        if (change === 'off') w.faults.enabled = false;
        if (change === 'working') w.ferrets.setState(ferretId(ID), 'working');
        if (change === 'question') w.faults.question = true;
        if (change === 'interactive') {
          const found = await w.ferrets.get(ferretId(ID));
          w.ferrets.add({ ...found!, mode: 'interactive' });
        }
        if (change === 'stopped') w.ferrets.setState(ferretId(ID), 'stopped');
        if (change === 'launch') w.only.launch = 'changed';
        if (change === 'turn')
          w.ferrets.setPrompt(ferretId(ID), { turnState: 'your-turn', turnStateAt: '2026-12-20T18:00:01.000Z' });
        if (change === 'expired') await w.clock.advance(5_001);
        if (change === 'busy') w.faults.busy = true;
        if (change === 'typing') w.faults.typing = true;
        if (change === 'waiting' || change === 'long-work') {
          const found = await w.ferrets.get(ferretId(ID));
          w.ferrets.add({
            ...found!,
            ...(change === 'waiting'
              ? { waiting: { since: START, condition: 'person' } }
              : { working: { until: '2026-12-20T18:30:00.000Z', reason: 'long work' } }),
          } as never);
        }
      };
      expect((await w.deliver()).ok).toBe(false);
      expect(w.typed).toEqual([]);
      expect(w.queue()).toEqual([]);
      expect(w.rows().filter(row => row.untyped === true)).toEqual([]);
      w.faults.held = false;
      w.faults.typing = false;
      w.faults.enabled = true;
      await w.clock.advance(60_000);
      await w.send.deliverer.look(ID);
      await w.send.tracker.check(ID);
      expect(w.typed).toEqual([]);
      expect(w.queue()).toEqual([]);
    });
  }

  it('bounds an unanswering final confirmation and never acts on its late answer', async () => {
    const w = world();
    let release!: (answer: boolean) => void;
    w.only.confirm = async () =>
      await new Promise<boolean>(resolve => {
        release = resolve;
      });
    const result = w.deliver();
    while (release === undefined) await Promise.resolve();
    await w.clock.advance(2_000);
    expect((await result).ok).toBe(false);
    release(true);
    await Promise.resolve();
    expect(w.typed).toEqual([]);
    expect(w.queue()).toEqual([]);
  });

  it('never retypes or presses a later Enter for an unconfirmed conditional send', async () => {
    const w = world();
    w.faults.stranded = true;
    expect((await w.deliver()).ok).toBe(false);
    expect((await w.deliver()).ok).toBe(false);
    expect(w.typed).toEqual(['continue']);
    expect(w.rows()[0]).toMatchObject({ oneShot: true, fate: 'unaccounted' });
    expect(await w.send.sendActs.resubmitStuck(ID, 'pickup-id')).toBe('refused');
    await w.clock.advance(60_000);
    await w.send.tracker.check(ID);
    expect(w.typed).toEqual(['continue']);
    expect(w.queue()).toEqual([]);
  });
});
