/**
 * SEND NOW IS TAKEN ONCE PER REQUEST ID. The id is recorded in the outbox with the transition it caused (a batch begun,
 * a composer hold, or an empty selection), so a resend after a lost response flushes nothing: a reply queued since
 * keeps its own settle window and the ferret's turn.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import {
  type AgendaComposerState,
  type AgendaOutbox,
  type AgendaOutboxRepository,
  AgendaReplyBatcher,
  type AgendaReplyTimers,
} from '../../../../daemon/lib/agenda/index.ts';
import { RequestIdReusedError } from '../../../../daemon/lib/agenda/request-receipts.ts';

const AT = '2026-12-03T10:00:00.000Z';
const SESSION = 'session-1';
const KEY = 'a'.repeat(64);
const stamp = (id: string, key = KEY) => ({ id, key });

class MemoryOutboxes implements AgendaOutboxRepository {
  readonly files = new Map<string, AgendaOutbox>();
  async read(sessionId: string): Promise<AgendaOutbox | null> {
    return structuredClone(this.files.get(sessionId) ?? null);
  }
  async write(outbox: AgendaOutbox): Promise<void> {
    this.files.set(outbox.sessionId, structuredClone(outbox));
  }
}

class HeldTimers implements AgendaReplyTimers {
  readonly tasks = new Map<string, { delayMs: number }>();
  schedule(key: string, delayMs: number): void {
    this.tasks.set(key, { delayMs });
  }
  cancel(key: string): void {
    this.tasks.delete(key);
  }
}

function world(composer: { state: AgendaComposerState } = { state: 'empty' }) {
  const outboxes = new MemoryOutboxes();
  const timers = new HeldTimers();
  const sent: string[] = [];
  const messenger = {
    send: async (_session: string, message: string) => {
      sent.push(message);
    },
  };
  const tails = new Map<string, Promise<unknown>>();
  const serial = {
    run: async <T>(key: string, task: () => Promise<T>): Promise<T> => {
      const result = (tails.get(key) ?? Promise.resolve()).then(task);
      tails.set(
        key,
        result.catch(() => undefined),
      );
      return await result;
    },
  };
  const batcher = new AgendaReplyBatcher(outboxes, messenger, timers, serial, { now: () => AT }, undefined, undefined, {
    composer: { state: async () => composer.state },
    receipts: { receipt: async () => ({ state: 'pending' }) },
    undelivered: { undelivered: async () => undefined },
  });
  return { outboxes, timers, sent, batcher };
}

const settled = async (): Promise<void> => await new Promise(resolve => setTimeout(resolve, 0));

describe('Send now with a request id', () => {
  it('should flush once: a reply queued after a lost response is not flushed by the resend', async () => {
    // Arrange — A1 is held; Send now flushes it; the response is lost; A2 is queued meanwhile
    const { batcher, outboxes, sent } = world();
    await batcher.add(SESSION, 'A1', '[answer to ^A1] one');
    const first = await batcher.sendNow(SESSION, stamp('send-1'));
    await settled();
    await batcher.add(SESSION, 'A2', '[answer to ^A2] two');

    // Act — the phone sends the same request again
    const resent = await batcher.sendNow(SESSION, stamp('send-1'));
    await settled();

    // Assert — one flush; A2 still waits in its own window
    should(first).be.undefined();
    should(resent).equal('replayed');
    should(sent).have.length(1);
    should(outboxes.files.get(SESSION)?.pending.map(each => each.id)).deepEqual(['A2']);
  });

  it('should keep the settle timer of what was queued since: a replay touches no timer', async () => {
    // Arrange
    const { batcher, timers } = world();
    await batcher.add(SESSION, 'A1', '[answer to ^A1] one');
    await batcher.sendNow(SESSION, stamp('send-1'));
    await settled();
    await batcher.add(SESSION, 'A2', '[answer to ^A2] two');
    const armed = timers.tasks.get(SESSION);

    // Act
    await batcher.sendNow(SESSION, stamp('send-1'));

    // Assert
    should(armed).not.be.undefined();
    should(timers.tasks.get(SESSION)).equal(armed);
  });

  it('should take an EMPTY selection too: a resend after something was queued flushes nothing', async () => {
    // Arrange — Send now with nothing held; then a reply arrives
    const { batcher, sent } = world();
    await batcher.sendNow(SESSION, stamp('send-2'));
    await batcher.add(SESSION, 'A1', '[answer to ^A1] one');

    // Act
    const resent = await batcher.sendNow(SESSION, stamp('send-2'));
    await settled();

    // Assert
    should(resent).equal('replayed');
    should(sent).be.empty();
  });

  it('should take a Send now the composer held, so its resend does not flush what came after', async () => {
    // Arrange — a draft in the composer holds the first Send now; the draft is then sent
    const composer = { state: 'occupied' as AgendaComposerState };
    const { batcher, sent } = world(composer);
    await batcher.add(SESSION, 'A1', '[answer to ^A1] one');
    await batcher.sendNow(SESSION, stamp('send-3'));
    composer.state = 'empty';
    await batcher.add(SESSION, 'A2', '[answer to ^A2] two');

    // Act
    const resent = await batcher.sendNow(SESSION, stamp('send-3'));
    await settled();

    // Assert
    should(resent).equal('replayed');
    should(sent).be.empty();
  });

  it('should refuse the id when another caller used it, and flush nothing', async () => {
    // Arrange
    const { batcher, sent } = world();
    await batcher.sendNow(SESSION, stamp('send-4'));
    await batcher.add(SESSION, 'A1', '[answer to ^A1] one');

    // Act
    const reused = batcher.sendNow(SESSION, stamp('send-4', 'b'.repeat(64)));

    // Assert
    await should(reused).be.rejectedWith(RequestIdReusedError);
    should(sent).be.empty();
  });

  it('should flush at every request that has a new id, as before', async () => {
    // Arrange
    const { batcher, sent } = world();
    await batcher.add(SESSION, 'A1', '[answer to ^A1] one');
    await batcher.sendNow(SESSION, stamp('send-5'));
    await settled();
    await batcher.add(SESSION, 'A2', '[answer to ^A2] two');

    // Act
    await batcher.sendNow(SESSION, stamp('send-6'));
    await settled();

    // Assert
    should(sent).have.length(2);
  });
});

describe('Send now with a request id, arriving twice at once', () => {
  it('should flush once and tell the twin it was a replay, leaving the settle timer of a later reply armed', async () => {
    // Arrange
    const { batcher, sent, timers } = world();
    await batcher.add(SESSION, 'A1', '[answer to ^A1] one');

    // Act — both pass the first look before either has written its receipt
    const both = await Promise.all([
      batcher.sendNow(SESSION, stamp('send-7')),
      batcher.sendNow(SESSION, stamp('send-7')),
    ]);
    await settled();
    await batcher.add(SESSION, 'A2', '[answer to ^A2] two');

    // Assert
    should(both.filter(each => each === 'replayed')).have.length(1);
    should(sent).have.length(1);
    should(timers.tasks.has(SESSION)).be.true();
  });

  it('should take the composer-held request once and tell the twin it was a replay', async () => {
    // Arrange
    const { batcher, sent, outboxes } = world({ state: 'occupied' });
    await batcher.add(SESSION, 'A1', '[answer to ^A1] one');

    // Act
    const both = await Promise.all([
      batcher.sendNow(SESSION, stamp('send-8')),
      batcher.sendNow(SESSION, stamp('send-8')),
    ]);

    // Assert
    should(both.filter(each => each === 'replayed')).have.length(1);
    should(sent).be.empty();
    should(outboxes.files.get(SESSION)?.sends).have.length(1);
  });
});
