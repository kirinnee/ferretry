/**
 * THE AGENDA ANSWER OUTBOX: one request id minted per answer, kept before it is sent, resent under the SAME id, and over
 * only when the daemon has answered (or refused, or said it may have applied it). Time is hand-driven (tests/support/app/outbox-harness).
 */
import { NOT_SURE } from '../../../app/lib/answer-words.ts';
import { describe, expect, it } from 'bun:test';
import {
  AgendaOutbox,
  MAY_HAVE_APPLIED,
  MemoryAgendaOutboxBackend,
  backoffDelay,
  browserAgendaOutboxLocks,
  isWaitingFailure,
} from '../../../app/features/outbox/agenda-outbox.ts';
import { answer, flush, outboxHarness, refusal, stored } from '../../support/app/outbox-harness.ts';

describe('an answer given', () => {
  it('is kept under a request id, sent once under it, and gone when the daemon has it', async () => {
    const h = outboxHarness();
    const seen: unknown[] = [];
    h.script.push(async () => {
      seen.push(h.outbox.snapshot().map(each => [each.id, each.phase, each.kept]));
      return { replayed: false };
    });
    const sub = await h.outbox.submit(answer());
    expect(sub.id).toBe('req-1');
    expect(await sub.settled).toEqual({ replayed: false });
    expect(h.tries.map(each => each.id)).toEqual(['req-1']);
    expect(h.tries[0]?.body).toEqual({ action: 'dismiss', id: 'A1' });
    expect(seen).toEqual([[['req-1', 'sending', true]]]);
    expect(h.outbox.snapshot()).toEqual([]);
    expect(await h.backend.all()).toEqual([]);
    expect(h.live()).toEqual([]);
  });

  it('is told to subscribers as it changes, until they leave', async () => {
    const h = outboxHarness();
    let heard = 0;
    const stop = h.outbox.subscribe(() => (heard += 1));
    await (await h.outbox.submit(answer())).settled;
    expect(heard).toBeGreaterThan(0);
    stop();
    const before = heard;
    await (await h.outbox.submit(answer())).settled;
    expect(heard).toBe(before);
  });

  it('is stored with its item, and one with no item stores none', async () => {
    const h = outboxHarness();
    h.reachable = false;
    await h.outbox.submit(answer({ itemId: undefined }));
    await h.outbox.submit(answer());
    const rows = await h.backend.all();
    expect(rows.map(row => [row.id, row.itemId, row.seq])).toEqual([
      ['req-1', undefined, 1],
      ['req-2', 'A1', 2],
    ]);
    expect('itemId' in (rows[0] ?? {})).toBe(false);
  });
});

describe('a failure that says nothing about the answer', () => {
  it('keeps it queued, backs off by full jitter and resends under the SAME id', async () => {
    const h = outboxHarness();
    h.script.push(
      async () => {
        throw new Error('no carrier');
      },
      async () => {
        throw refusal(503);
      },
    );
    const sub = await h.outbox.submit(answer());
    await sub.queued;
    expect(h.outbox.snapshot().map(each => [each.id, each.phase])).toEqual([['req-1', 'queued']]);
    expect(h.live()).toEqual([1_000]);
    expect(h.fire()).toBe(true);
    await flush();
    expect(h.live()).toEqual([2_000]);
    h.fire();
    expect(await sub.settled).toEqual({ ok: true });
    expect(h.tries.map(each => each.id)).toEqual(['req-1', 'req-1', 'req-1']);
    expect(h.live()).toEqual([]);
  });

  for (const [name, failure] of [
    ['in_flight', refusal(409, 'in_flight')],
    ['401', refusal(401)],
    ['429', refusal(429)],
  ] as const)
    it(`waits on ${name} and sends again`, async () => {
      const h = outboxHarness();
      h.script.push(async () => {
        throw failure;
      });
      const sub = await h.outbox.submit(answer());
      await sub.queued;
      expect(h.outbox.refusals()).toEqual([]);
      h.fire();
      expect(await sub.settled).toEqual({ ok: true });
    });

  it('waits when no machine can be dialled, and sends the moment the signal is back (backoff forgotten)', async () => {
    const h = outboxHarness();
    h.reachable = false;
    const sub = await h.outbox.submit(answer());
    await sub.queued;
    expect(h.tries).toEqual([]);
    expect(h.live()).toEqual([1_000]);
    h.reachable = true;
    await h.outbox.drainAll();
    expect(await sub.settled).toEqual({ ok: true });
    expect(h.live()).toEqual([]);
  });

  it('abandons a try that waited past its deadline: aborted, tried again under the same id', async () => {
    const h = outboxHarness({ sendTimeoutMs: 30_000 });
    h.script.push(
      (_entry, signal) =>
        new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(signal.reason))),
    );
    const sub = await h.outbox.submit(answer());
    await flush();
    expect(h.live()).toEqual([30_000]);
    h.fire(30_000);
    await sub.queued;
    expect(h.tries[0]?.signal?.aborted).toBe(true);
    expect(h.outbox.snapshot().map(each => each.phase)).toEqual(['queued']);
    h.fire();
    expect(await sub.settled).toEqual({ ok: true });
    expect(h.tries.map(each => each.id)).toEqual(['req-1', 'req-1']);
  });
});

describe('the daemon said it may have applied the answer', () => {
  it('ends it with no new id and no refusal; the caller reads the board', async () => {
    const h = outboxHarness();
    h.script.push(async () => {
      throw refusal(409, 'outcome_unknown');
    });
    const sub = await h.outbox.submit(answer());
    expect(await sub.settled).toBe(MAY_HAVE_APPLIED);
    expect(h.tries).toHaveLength(1);
    expect(h.outbox.refusals()).toEqual([]);
    expect(await h.backend.all()).toEqual([]);
  });

  it('stays with the owner’s words, as not sure, when its screen had gone on; it is not sent again', async () => {
    const h = outboxHarness();
    h.script.push(async () => {
      throw refusal(409, 'outcome_unknown');
    });
    const sub = await h.outbox.submit(answer({ leaves: true, drafts: { words: 'the roof first' } }));
    expect(await sub.settled).toBe(MAY_HAVE_APPLIED);
    await h.outbox.drainAll();
    expect(h.tries).toHaveLength(1);
    expect(h.acknowledged).toEqual([]);
    expect(h.outbox.refusals().map(each => each.message)).toEqual([NOT_SURE]);
    expect(await h.backend.all()).toMatchObject([{ refused: NOT_SURE, drafts: { words: 'the roof first' } }]);
  });

  it('says it is not sure when nobody was waiting (it was queued before a reload)', async () => {
    const backend = new MemoryAgendaOutboxBackend();
    await backend.put(stored('old-1'));
    const h = outboxHarness({ backend });
    h.script.push(async () => {
      throw refusal(409, 'outcome_unknown');
    });
    await h.outbox.start();
    await flush();
    expect(h.acknowledged).toEqual([]);
    expect(h.outbox.refusals().map(each => [each.id, each.message])).toEqual([['old-1', NOT_SURE]]);
  });
});

describe('an answer the daemon refused', () => {
  it('rejects the waiting caller with the daemon’s own refusal, once, and leaves no row', async () => {
    const h = outboxHarness();
    const failure = refusal(409, 'ask_changed', 'The ask changed.');
    h.script.push(async () => {
      throw failure;
    });
    const sub = await h.outbox.submit(answer());
    await expect(sub.settled).rejects.toBe(failure);
    expect(h.tries).toHaveLength(1);
    expect(await h.backend.all()).toEqual([]);
    expect(h.outbox.refusals()).toEqual([]);
  });

  it('says it in the refusal list when nobody waits, until dismissed; words fall back to a sentence', async () => {
    const backend = new MemoryAgendaOutboxBackend();
    await backend.put(stored('old-1', { seq: 1 }));
    await backend.put(stored('old-2', { seq: 2, itemId: undefined, ferretId: 'ferret-2' }));
    const h = outboxHarness({ backend });
    h.script.push(
      async () => {
        throw refusal(403, 'forbidden', 'This device may not answer.');
      },
      async () => {
        throw 'plain text';
      },
    );
    await h.outbox.start();
    await flush();
    // `plain text` has no status: that is no answer, so it waits; the second row is held behind nothing else.
    expect(h.outbox.refusals()).toEqual([
      {
        id: 'old-1',
        daemonId: 'daemon-a',
        ferretId: 'ferret-1',
        itemId: 'A1',
        createdAt: expect.any(String),
        message: 'This device may not answer.',
      },
    ]);
    h.script.push(async () => {
      throw refusal(400, 'bad', '');
    });
    h.fire();
    await flush();
    expect(h.outbox.refusals().map(each => [each.id, each.message, 'itemId' in each])).toEqual([
      ['old-1', 'This device may not answer.', true],
      ['old-2', 'The machine did not accept this answer.', false],
    ]);
    let heard = 0;
    h.outbox.subscribe(() => (heard += 1));
    h.outbox.dismissRefusal('old-1');
    expect(h.outbox.refusals().map(each => each.id)).toEqual(['old-2']);
    expect(heard).toBe(1);
  });
});

describe('an answer whose screen went on at once', () => {
  const round = (itemId: string) =>
    answer({
      itemId,
      title: `Title of ${itemId}`,
      leaves: true,
      drafts: { [`daemon-a/${itemId}/words`]: 'not yet, the roof first' },
      request: { route: 'round', body: { etag: `${itemId}.v1`, reply: { type: 'got-it' } } },
    });

  it('is on this device before anything is sent, as a row an app from before the rounds leaves alone', async () => {
    const h = outboxHarness();
    h.reachable = false;
    const sub = await h.outbox.submit(round('A1'));
    expect(sub.kept).toBe(true);
    expect(h.tries).toEqual([]);
    expect(await h.backend.all()).toMatchObject([
      { id: 'req-1', format: 2, title: 'Title of A1', request: { route: 'round' } },
    ]);
    // An ordinary act keeps the format every app reads.
    await h.outbox.submit(answer());
    expect((await h.backend.all())[1]?.format).toBe(1);
  });

  it('is refused: its row stays with the machine’s words and the owner’s, over a reload, and is never sent again', async () => {
    const refused: string[] = [];
    const h = outboxHarness({ onRefused: entry => void refused.push(entry.id) });
    h.script.push(async () => {
      throw refusal(409, 'ask_changed', 'It changed.');
    });
    const sub = await h.outbox.submit(round('A1'));
    await expect(sub.settled).rejects.toMatchObject({ code: 'ask_changed' });
    expect(refused).toEqual(['req-1']);
    expect(h.outbox.snapshot()).toEqual([]);

    const after = outboxHarness({ backend: h.backend });
    await after.outbox.start();
    await after.outbox.drainDaemon('daemon-a');
    await flush();
    expect(after.tries).toEqual([]);
    expect(after.outbox.snapshot()).toEqual([]);
    expect(after.outbox.refusals()).toEqual([
      {
        id: 'req-1',
        daemonId: 'daemon-a',
        ferretId: 'ferret-1',
        itemId: 'A1',
        title: 'Title of A1',
        createdAt: expect.any(String),
        message: 'It changed.',
      },
    ]);
    expect((await h.backend.all())[0]).toMatchObject({
      format: 2,
      drafts: { 'daemon-a/A1/words': 'not yet, the roof first' },
    });

    after.outbox.dismissRefusal('req-1');
    after.outbox.dismissRefusal('req-1');
    await flush();
    expect(after.outbox.refusals()).toEqual([]);
    expect(await h.backend.all()).toEqual([]);
  });

  it('two in a row, the first refused: the second still goes, once', async () => {
    const h = outboxHarness();
    h.script.push(async () => {
      throw refusal(409, 'closed', 'Closed.');
    });
    const [first, second] = [await h.outbox.submit(round('A1')), await h.outbox.submit(round('A2'))];
    await expect(first.settled).rejects.toMatchObject({ code: 'closed' });
    expect(await second.settled).toEqual({ ok: true });
    expect(h.tries.map(each => each.id)).toEqual(['req-1', 'req-2']);
    expect(h.outbox.refusals().map(each => each.itemId)).toEqual(['A1']);
    expect((await h.backend.all()).map(each => each.id)).toEqual(['req-1']);
  });

  it('is not sent for ever when its refusal cannot be written, and what is behind it still goes', async () => {
    const backend = new MemoryAgendaOutboxBackend();
    const h = outboxHarness({ backend });
    h.script.push(async () => {
      backend.put = async () => {
        throw new Error('full');
      };
      throw refusal(409, 'closed', 'Closed.');
    });
    const [first, second] = [await h.outbox.submit(round('A1')), await h.outbox.submit(round('A2'))];
    await expect(first.settled).rejects.toMatchObject({ code: 'closed' });
    expect(await second.settled).toEqual({ ok: true });
    await h.outbox.drainAll();
    expect(h.tries.map(each => each.id)).toEqual(['req-1', 'req-2']);
    expect(h.outbox.refusals().map(each => each.itemId)).toEqual(['A1']);
  });

  it('is put back before anybody hears of it: a page that marks it seen at once hides nothing', async () => {
    const back: string[] = [];
    const h = outboxHarness({ onRefused: entry => void back.push(entry.id) });
    h.outbox.subscribe(() => {
      for (const each of h.outbox.refusals()) h.outbox.dismissRefusal(each.id);
    });
    h.script.push(async () => {
      throw refusal(409, 'closed', 'Closed.');
    });
    const sub = await h.outbox.submit(round('A1'));
    await expect(sub.settled).rejects.toMatchObject({ code: 'closed' });
    expect(back).toEqual(['req-1']);
    expect(await h.backend.all()).toEqual([]);
  });

  it('is seen, or its machine unpaired, while the refusal is being written: the row does not come back', async () => {
    const backend = new MemoryAgendaOutboxBackend();
    const h = outboxHarness({ backend });
    const put = backend.put.bind(backend);
    h.script.push(async () => {
      backend.put = async entry => {
        h.outbox.dismissRefusal(entry.id);
        await put(entry);
      };
      throw refusal(403, 'forbidden', 'No.');
    });
    const sub = await h.outbox.submit(round('A1'));
    await expect(sub.settled).rejects.toMatchObject({ status: 403 });
    expect(await backend.all()).toEqual([]);
    expect(h.outbox.refusals()).toEqual([]);
  });

  it('says that nothing is kept where the store does not outlive the page, or cannot be written', async () => {
    const memory = outboxHarness({ backend: new MemoryAgendaOutboxBackend(false) });
    expect((await memory.outbox.submit(round('A1'))).kept).toBe(false);
    const broken = new MemoryAgendaOutboxBackend();
    broken.put = async () => {
      throw new Error('full');
    };
    expect((await outboxHarness({ backend: broken }).outbox.submit(round('A1'))).kept).toBe(false);
  });
});

describe('an answer a previous page left behind', () => {
  it('is sent at start, and the fleet is told it reached the daemon', async () => {
    const backend = new MemoryAgendaOutboxBackend();
    await backend.put(stored('old-1'));
    const h = outboxHarness({ backend });
    await h.outbox.start();
    await flush();
    expect(h.tries.map(each => each.id)).toEqual(['old-1']);
    expect(h.acknowledged.map(each => [each.entry.id, each.answer])).toEqual([['old-1', { ok: true }]]);
    expect(await backend.all()).toEqual([]);
    // New ids never collide with the stored sequence.
    h.reachable = false;
    await h.outbox.submit(answer());
    expect((await backend.all()).map(row => row.seq)).toEqual([2]);
  });

  it('is an empty outbox when the store cannot be read, and a store that cannot delete still lets it finish', async () => {
    const broken = new MemoryAgendaOutboxBackend();
    broken.all = async () => {
      throw new Error('unreadable');
    };
    broken.delete = async () => {
      throw new Error('locked');
    };
    const h = outboxHarness({ backend: broken });
    await h.outbox.start();
    expect(h.outbox.snapshot()).toEqual([]);
    expect(await (await h.outbox.submit(answer())).settled).toEqual({ ok: true });
  });
});

describe('a store that keeps nothing', () => {
  it('still sends from this page, and the card is told it is not kept', async () => {
    for (const backend of [
      new MemoryAgendaOutboxBackend(false),
      Object.assign(new MemoryAgendaOutboxBackend(), {
        put: async () => {
          throw new Error('private window');
        },
      }),
    ]) {
      const h = outboxHarness({ backend });
      h.reachable = false;
      const sub = await h.outbox.submit(answer());
      await sub.queued;
      expect(h.outbox.snapshot().map(each => each.kept)).toEqual([false]);
      h.reachable = true;
      await h.outbox.drainAll();
      expect(await sub.settled).toEqual({ ok: true });
    }
  });
});

describe('the helpers', () => {
  it('backs off by full jitter up to a cap', () => {
    expect(backoffDelay(1, () => 1)).toBe(1_000);
    expect(backoffDelay(3, () => 0.5)).toBe(2_000);
    expect(backoffDelay(0, () => 1)).toBe(1_000);
    expect(backoffDelay(20, () => 1)).toBe(60_000);
    expect(backoffDelay(2, () => 1, 10, 15)).toBe(15);
  });

  it('reads which failures wait', () => {
    expect(isWaitingFailure(new Error('dropped'))).toBe(true);
    expect(isWaitingFailure('text')).toBe(true);
    expect(isWaitingFailure({ cause: { cause: { status: 503 } } })).toBe(true);
    for (const status of [0, 401, 408, 425, 429, 500, 502]) expect(isWaitingFailure(refusal(status))).toBe(true);
    expect(isWaitingFailure(refusal(409, 'in_flight'))).toBe(true);
    for (const status of [400, 403, 404, 410]) expect(isWaitingFailure(refusal(status))).toBe(false);
    expect(isWaitingFailure(refusal(409, 'ask_changed'))).toBe(false);
    // A code may sit on a cause; a 409 with none is a refusal.
    expect(isWaitingFailure({ status: 409, cause: { code: 'in_flight' } })).toBe(true);
    expect(isWaitingFailure(refusal(409))).toBe(false);
    expect(isWaitingFailure({ status: 409, cause: 'text' })).toBe(false);
    expect(isWaitingFailure({ cause: { cause: { cause: { cause: { status: 403 } } } } })).toBe(true);
  });

  it('keeps and reads entries in memory by id', async () => {
    const backend = new MemoryAgendaOutboxBackend();
    expect(backend.durable).toBe(true);
    await backend.put(stored('a'));
    await backend.put(stored('b'));
    await backend.delete('a');
    expect((await backend.all()).map(each => each.id)).toEqual(['b']);
  });

  it('has the browser’s cross-tab lock only where there is one that can be asked', async () => {
    expect(browserAgendaOutboxLocks(undefined)).toBeNull();
    expect(browserAgendaOutboxLocks({})).toBeNull();
    expect(browserAgendaOutboxLocks({ locks: { request: 1 } })).toBeNull();
    expect(
      browserAgendaOutboxLocks({
        get locks(): unknown {
          throw new Error('denied');
        },
      }),
    ).toBeNull();

    const taken: string[] = [];
    let held = false;
    const locks = browserAgendaOutboxLocks({
      locks: {
        request: async (name: string, ...rest: unknown[]) => {
          taken.push(name);
          if (rest.length === 2) {
            const callback = rest[1] as (lock: unknown) => Promise<unknown>;
            return callback(held ? null : { name });
          }
          return (rest[0] as () => Promise<unknown>)();
        },
      },
    });
    let busy = 0;
    expect(
      await locks?.run(
        'lock-a',
        async () => 'sent',
        () => (busy += 1),
      ),
    ).toBe('sent');
    expect(busy).toBe(0);
    held = true;
    expect(
      await locks?.run(
        'lock-a',
        async () => 'later',
        () => (busy += 1),
      ),
    ).toBe('later');
    expect(busy).toBe(1);
    expect(await locks?.run('lock-a', async () => 'quiet')).toBe('quiet');
    expect(taken).toEqual(['lock-a', 'lock-a', 'lock-a', 'lock-a', 'lock-a']);
  });

  it('reads the real browser lock from the page when asked for none', () => {
    expect(() => new AgendaOutbox({ backend: new MemoryAgendaOutboxBackend(), resolve: () => null })).not.toThrow();
  });
});
