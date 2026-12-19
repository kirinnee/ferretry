import { expect, it } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { AGENT_ORIGIN, type RunnerDelivery, type FerretsApi } from '@ferretry/core-ferrets/contract';
import {
  foldQueue,
  KeyedSerialExecutor,
  parseSessionId,
  type LedgerRecord,
  type QueueEvent,
} from '../../../contract/index.ts';
import { SessionQueueService } from '../../../daemon/lib/queue/service.ts';
import { buildSendHalf, type SendHalfDeps } from '../../../daemon/send-half.ts';

const ID = parseSessionId('lead');

/** Real Mailbox delivery, with durable-store failure seams and no terminal process. */
function world() {
  const clock = fixedClock('2026-12-18T18:00:20Z');
  const ferrets: FakeFerrets & Pick<FerretsApi, 'harness'> = new FakeFerrets();
  ferrets.add({ id: ferretId('lead'), mode: 'auto', state: 'working', harness: 'claude-code' });
  const typed: string[] = [];
  ferrets.harness = async () =>
    ({
      observe: async () => ({ ok: true, value: { alive: true, dead: false, promptReady: true, activeWork: false } }),
      deliver: async (delivery: RunnerDelivery) => {
        typed.push(delivery.text);
        return { ok: true, value: 'turn-started' };
      },
    }) as never;
  let rows: LedgerRecord[] = [];
  const log: QueueEvent[] = [];
  const faults = { competingAccept: false, invisibleQueue: false, legacyAccept: false, channel: false };
  const pushed: string[] = [];
  const store = {
    messages: async () => (faults.invisibleQueue ? [] : foldQueue(log)),
    append: async (_id: unknown, event: QueueEvent) => {
      log.push(event);
    },
  };
  const queue = new SessionQueueService({ store, clock, serial: new KeyedSerialExecutor() });
  const warnings: { message: string; fields: unknown }[] = [];
  const ledger = {
    list: async () => rows,
    accept: async (_id: unknown, row: LedgerRecord) => {
      rows.push(row);
      return { created: !faults.competingAccept, record: faults.legacyAccept ? { ...row, passive: undefined } : row };
    },
    // A missing row at the settlement boundary must leave a channel message untyped and say why.
    settle: async () => undefined,
    withdraw: async () => undefined,
  };
  const send = buildSendHalf({
    kernel: {
      clock,
      redaction: {
        read: async (work: (scope: { text(text: string): string }) => unknown) => await work({ text: text => text }),
      },
      log: { info: () => undefined, warn: (message: string, fields: unknown) => warnings.push({ message, fields }) },
    },
    ferrets,
    gate: { send: true, interrupt: true },
    transformMessage: async ({ text }: { text: string }) => ({ ok: true, value: { text } }),
    boundaries: { markInterrupted: () => undefined },
    evidence: { read: async () => ({ readable: true, inputs: [] }) },
    keepFrame: async () => '/fixture/frame',
    stamp: async () => 'absent',
    clock,
    queue,
    queueStore: store,
    ledger,
    channel: {},
    askedQuestion: async () => undefined,
    claude: {
      connected: () => faults.channel,
      senderName: () => undefined,
      push: (_id: string, message: { text: string }) => pushed.push(message.text),
      claimedAt: () => undefined,
      withdraw: () => 'withdrawn',
      broken: () => true,
      bootedAt: 0,
      writeBudgetMs: 0,
    },
  } as unknown as SendHalfDeps);
  return {
    send,
    typed,
    faults,
    warnings,
    pushed,
    seed: (records: LedgerRecord[]) => {
      rows = records;
    },
  };
}

it('refuses a racing legacy acceptance rather than claiming a passive delivery', async () => {
  const w = world();
  w.faults.legacyAccept = true;
  await expect(
    w.send.submit(ID, { sendId: 'legacy-race', message: 'notice', origin: AGENT_ORIGIN, warden: true, liveLead: true }),
  ).rejects.toThrow('uncertain');
  expect(w.typed).toEqual([]);
});

it('does not even schedule tracker work that could submit an unrelated stranded send', async () => {
  const w = world();
  let tracks = 0;
  w.send.tracker.track = () => {
    tracks++;
  };
  await w.send.submit(ID, { sendId: 'passive', message: 'notice', origin: AGENT_ORIGIN, warden: true, liveLead: true });
  expect(tracks).toBe(0);
  expect(w.typed).toEqual([]);
});

it('carries passive inbox notices on an independently requested Claude channel delivery', async () => {
  const w = world();
  await w.send.submit(ID, {
    sendId: 'passive',
    message: 'the passive report',
    origin: AGENT_ORIGIN,
    warden: true,
    liveLead: true,
  });
  w.faults.channel = true;
  await w.send.submit(ID, { sendId: 'next', message: 'next work', origin: AGENT_ORIGIN, agenda: true });
  await w.send.deliverer.enqueued(ID);
  expect(w.pushed.join('\n')).toContain('the passive report');
  expect(w.typed).toEqual([]);
});

it('never types a channel message whose ledger row could not be moved to typing', async () => {
  const w = world();
  w.seed([
    {
      sendId: 'missing-settlement',
      acceptedAt: '2026-12-18T18:00:00Z',
      attemptAt: '2026-12-18T18:00:00Z',
      path: 'channel',
      fate: 'accepted',
      message: 'kept',
      matchText: 'kept',
      senderKind: 'daemon',
    } as LedgerRecord,
  ]);
  await w.send.tracker.check(ID);
  expect(w.typed).toEqual([]);
  expect(w.warnings).toContainEqual({
    message: 'a channel send could not be moved to the typing path and will be tried again',
    fields: {
      ferret: ID,
      sendId: 'missing-settlement',
      error: 'the ledger row of send missing-settlement could not be moved to typing',
    },
  });
});

it('does not type a second copy when another writer accepted the incident during delivery', async () => {
  const w = world();
  w.faults.competingAccept = true;
  const sent = await w.send.submit(ID, {
    sendId: 'same-incident',
    message: 'notice',
    origin: AGENT_ORIGIN,
    warden: true,
    liveLead: true,
  });
  expect(sent.sendId).toBe('same-incident');
  expect(w.typed).toEqual([]);
});

it('keeps the original request identity if the queued acknowledgment is temporarily unavailable', async () => {
  const w = world();
  w.faults.invisibleQueue = true;
  const sent = await w.send.submit(ID, {
    sendId: 'same-request',
    message: 'notice',
    origin: AGENT_ORIGIN,
    warden: true,
  });
  expect(sent).toMatchObject({ sendId: 'same-request', disposition: 'queued', fate: 'accepted' });
  expect(w.typed).toEqual([]);
});

it('refuses an absent recipient with no queue instead of claiming there is an empty live mailbox', async () => {
  const w = world();
  await expect(w.send.queueMessages('missing-lead')).rejects.toThrow('session not found: missing-lead');
  expect(w.typed).toEqual([]);
});
