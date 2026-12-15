import type { Instant } from '@ferretry/std';
import { describe, it } from 'bun:test';
import should from 'should';
import { foldQueue, parseSessionId, type QueueEvent, type SessionQueueStore } from '../../../contract/index.ts';
import { SessionQueueService } from '../../../daemon/lib/queue/service.ts';
import { sendApi, SLOW_SEND_MS } from '../../../daemon/mailbox-api.ts';
import { buildSendHalf, type SendHalfDeps } from '../../../daemon/send-half.ts';

const ID = parseSessionId('session-1');
const OWNER = { kind: 'owner' } as never;
const SECRET_WORDS = 'the words of this very private message';

type Line = { event: string; fields: Record<string, string | number | boolean> | undefined };

/** The REAL send half and port over a fake ledger/transform whose steps can be made slow, and a log that is kept. */
function world(slow: { accept?: number; transform?: number; kept?: number } = {}) {
  const log: QueueEvent[] = [];
  const lines: Line[] = [];
  const wait = async (ms: number | undefined): Promise<void> => {
    if (ms !== undefined) await new Promise(resolve => setTimeout(resolve, ms));
  };
  const clock = { now: () => new Date().toISOString() as Instant };
  const store: SessionQueueStore = {
    messages: async () => foldQueue(log),
    append: async (_id, event) => {
      log.push(event);
    },
  };
  const queue = new SessionQueueService({
    store,
    clock,
    serial: { run: async (_key: string, work: () => Promise<never>) => await work() } as never,
  });
  const summary = () => ({ id: ID, name: 'one', state: 'working', mode: 'interactive', harness: 'claude-code' });
  const ferrets = {
    get: async () => summary(),
    list: async () => [summary()],
    resume: async () => ({ ok: false, error: { reason: 'relaunch refused' } }),
    harness: async () => ({
      observe: async () => ({ ok: true, value: { alive: true, dead: false, promptReady: true, activeWork: false } }),
      deliver: async () => ({ ok: true, value: { typed: true } }),
      queue: async () => ({ ok: true, value: undefined }),
    }),
  };
  const rows: { sendId: string; fate: string }[] = [];
  const ledger = {
    list: async () => {
      await wait(slow.kept);
      return rows;
    },
    accept: async (_ferret: string, row: { sendId: string }) => {
      await wait(slow.accept);
      rows.push({ sendId: row.sendId, fate: 'accepted' });
      return { created: true };
    },
    settle: async () => undefined,
    withdraw: async () => undefined,
    revise: async () => undefined,
  };
  let minted = 0;
  const kernel = {
    clock: { now: clock.now, nowMs: () => Date.now(), after: () => () => undefined },
    log: {
      info: (event: string, fields?: Line['fields']) => lines.push({ event, fields }),
      warn: () => undefined,
      error: () => undefined,
    },
    ids: { mint: () => `minted-${++minted}` },
    redaction: { read: (text: string) => text },
  };
  const send = buildSendHalf({
    kernel,
    ferrets,
    gate: { send: true, interrupt: true },
    transformMessage: async ({ text }: { text: string }) => {
      await wait(slow.transform);
      return { ok: true, value: { text } };
    },
    boundaries: { markInterrupted: () => undefined },
    evidence: {} as never,
    keepFrame: async () => '/tmp/frame',
    stamp: async () => 'absent',
    clock,
    queue,
    queueStore: store as never,
    ledger,
    channel: {},
    askedQuestion: async () => undefined,
  } as unknown as SendHalfDeps);
  const api = sendApi({ kernel: kernel as never, send, queue, ledger: ledger as never });
  const go = async (sendId: string) => await api.send(ID, OWNER, { sendId, message: SECRET_WORDS } as never);
  const timing = (): Line[] => lines.filter(line => line.event === 'send.timing');
  return { go, timing, lines };
}

describe('a slow send says where its time went', () => {
  it('should log nothing for a fast send', async () => {
    const { go, timing } = world();

    await go('fast-1');

    should(timing()).have.length(0);
  });

  it('should log each step in whole ms, with the ferret and send ids, when the ledger is slow', async () => {
    const { go, timing } = world({ accept: SLOW_SEND_MS + 50 });

    await go('slow-1');

    const [line] = timing();
    should(timing()).have.length(1);
    const fields = line!.fields!;
    should(fields.ferret).equal(ID);
    should(fields.sendId).equal('slow-1');
    for (const key of ['totalMs', 'keptSendMs', 'attachmentsMs', 'transformMs', 'bindMs', 'queueMs', 'acceptMs'])
      should(Number.isInteger(fields[key])).equal(true, key);
    should(fields.acceptMs as number).be.aboveOrEqual(SLOW_SEND_MS);
    should(fields.totalMs as number).be.aboveOrEqual(fields.acceptMs as number);
  });

  it('should name the slow transform and the slow kept-send read', async () => {
    const { go, timing } = world({ transform: SLOW_SEND_MS + 50, kept: 5 });

    await go('slow-2');

    const fields = timing()[0]!.fields!;
    should(fields.transformMs as number).be.aboveOrEqual(SLOW_SEND_MS);
    should(fields.keptSendMs as number).be.below(SLOW_SEND_MS);
  });

  it('should carry the lane wait of a send that typed', async () => {
    const { go, timing } = world({ accept: SLOW_SEND_MS + 50 });

    await go('lane-1');

    const fields = timing()[0]!.fields!;
    should(Number.isInteger(fields.laneWaitMs)).equal(true);
    // Nothing held the lane, so there is nobody to name.
    should(fields.laneBehind).equal(undefined);
  });

  it('should carry no message text in any log line', async () => {
    const { go, lines } = world({ accept: SLOW_SEND_MS + 50 });

    await go('slow-3');

    should(JSON.stringify(lines)).not.containEql('private message');
  });
});
