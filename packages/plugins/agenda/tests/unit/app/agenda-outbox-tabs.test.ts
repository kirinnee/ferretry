/**
 * THE AGENDA OUTBOX ACROSS TABS AND UNPAIRS: one drain per machine and ferret (a lock another tab may hold), the shared store
 * as the truth between tabs, wake-ups that arrive while a drain runs, and a machine unpaired with answers still on their way.
 */
import { describe, expect, it } from 'bun:test';
import {
  AgendaOutbox,
  type AgendaOutboxEntry,
  type AgendaOutboxLocks,
  MemoryAgendaOutboxBackend,
  SETTLED_ELSEWHERE,
} from '../../../app/features/outbox/agenda-outbox.ts';
import { answer, flush, outboxHarness, refusal, stored } from '../../support/app/outbox-harness.ts';

const gate = () => {
  let open!: () => void;
  const opened = new Promise<void>(resolve => {
    open = resolve;
  });
  return { opened, open };
};

describe('another tab holds the lock', () => {
  it('counts answers as queued while it waits, then sends them in its turn', async () => {
    const release = gate();
    const log: string[] = [];
    const locks: AgendaOutboxLocks = {
      run: async (name, task, onBusy) => {
        log.push(`lock ${name}`);
        onBusy?.();
        await release.opened;
        return task();
      },
    };
    const h = outboxHarness({ locks });
    const first = await h.outbox.submit(answer());
    await first.queued;
    // A second answer given while the other tab still sends is queued at once, and does not hold a board read.
    const second = await h.outbox.submit(answer({ itemId: 'A2' }));
    await second.queued;
    expect(h.tries).toEqual([]);
    expect(h.outbox.snapshot().map(each => each.phase)).toEqual(['queued', 'queued']);
    release.open();
    expect(await first.settled).toEqual({ ok: true });
    expect(await second.settled).toEqual({ ok: true });
    expect(h.tries.map(each => each.id)).toEqual(['req-1', 'req-2']);
    expect(log[0]).toBe('lock fy-agenda-outbox:daemon-a\u0000ferret-1');
  });

  it('hears that another tab was refused with its answer: it is refused here too, once, and not sent again', async () => {
    const refused: string[] = [];
    const h = outboxHarness({ onRefused: entry => void refused.push(entry.id) });
    h.reachable = false;
    const sub = await h.outbox.submit(answer({ leaves: true }));
    await sub.queued;
    const [mine] = await h.backend.all();
    await h.backend.put({ ...(mine as AgendaOutboxEntry), format: 2, refused: 'It changed.' });
    h.reachable = true;
    await h.outbox.drainAll();
    await expect(sub.settled).rejects.toThrow('It changed.');
    await h.outbox.drainAll();
    expect(h.tries).toEqual([]);
    expect(refused).toEqual(['req-1']);
    expect(h.outbox.refusals().map(each => each.message)).toEqual(['It changed.']);
  });

  it('settles an answer another tab sent first as settled elsewhere, with nothing to apply', async () => {
    const h = outboxHarness();
    h.reachable = false;
    const sub = await h.outbox.submit(answer());
    await sub.queued;
    // The other tab sent it and deleted the shared row.
    await h.backend.delete('req-1');
    h.reachable = true;
    await h.outbox.drainAll();
    expect(await sub.settled).toBe(SETTLED_ELSEWHERE);
    expect(h.tries).toEqual([]);
    expect(h.outbox.snapshot()).toEqual([]);
  });

  it('tells the fleet about a row another tab sent when nobody here was waiting on it', async () => {
    const backend = new MemoryAgendaOutboxBackend();
    await backend.put(stored('old-1'));
    const h = outboxHarness({ backend });
    h.reachable = false;
    await h.outbox.load();
    await backend.delete('old-1');
    await h.outbox.drainAll();
    expect(h.acknowledged.map(each => [each.entry.id, each.answer])).toEqual([['old-1', undefined]]);
  });

  it('sends a row another tab saved and closed, oldest first, after the ones it holds', async () => {
    const h = outboxHarness();
    h.reachable = false;
    await h.outbox.submit(answer({ itemId: 'A2' }));
    await flush();
    await h.backend.put(stored('tab-2', { createdAt: '1970-01-01T00:00:00.000Z', seq: 9 }));
    h.reachable = true;
    await h.outbox.drainAll();
    await flush();
    expect(h.tries.map(each => each.id)).toEqual(['tab-2', 'req-1']);
  });
});

describe('drainDaemon', () => {
  it('sends what waits for ONE machine, including rows only the shared store knows, and no other machine’s', async () => {
    const h = outboxHarness();
    h.reachable = false;
    await h.outbox.submit(answer({ daemonId: 'daemon-b' }));
    await h.backend.put(stored('tab-2', { ferretId: 'ferret-9' }));
    h.reachable = true;
    h.only = 'daemon-a';
    await h.outbox.drainDaemon('daemon-a');
    expect(h.tries.map(each => each.id)).toEqual(['tab-2']);
    expect(h.outbox.snapshot().map(each => each.daemonId)).toEqual(['daemon-b']);
  });

  it('skips a row this page has already finished, and reads a store it cannot read as empty', async () => {
    const h = outboxHarness();
    await (await h.outbox.submit(answer())).settled;
    await h.backend.put(stored('req-1'));
    await h.outbox.drainAll();
    expect(h.tries).toHaveLength(1);
    h.backend.all = async () => {
      throw new Error('unreadable');
    };
    await h.outbox.drainDaemon('daemon-a');
    expect(h.tries).toHaveLength(1);
  });
});

describe('a wake-up while a drain runs', () => {
  it('starts a fresh drain after it, so an answer given meanwhile is not left behind', async () => {
    const hold = gate();
    const h = outboxHarness();
    h.script.push(async () => {
      await hold.opened;
      return { n: 1 };
    });
    const first = await h.outbox.submit(answer());
    await flush();
    const second = await h.outbox.submit(answer({ itemId: 'A2' }));
    hold.open();
    expect(await first.settled).toEqual({ n: 1 });
    expect(await second.settled).toEqual({ ok: true });
    expect(h.tries.map(each => each.id)).toEqual(['req-1', 'req-2']);
  });

  it('takes the signal into account: a drain that fails, told the signal came back meanwhile, sends again at once', async () => {
    const hold = gate();
    const h = outboxHarness();
    h.script.push(async () => {
      await hold.opened;
      throw new Error('no carrier');
    });
    const sub = await h.outbox.submit(answer());
    await flush();
    void h.outbox.drain('daemon-a', 'ferret-1', true);
    hold.open();
    expect(await sub.settled).toEqual({ ok: true });
    expect(h.tries).toHaveLength(2);
    expect(h.live()).toEqual([]);
  });

  it('adds nothing for a plain wake that finds its retry already set', async () => {
    const hold = gate();
    const h = outboxHarness();
    h.script.push(async () => {
      await hold.opened;
      throw new Error('no carrier');
    });
    const sub = await h.outbox.submit(answer());
    await flush();
    void h.outbox.drain('daemon-a', 'ferret-1');
    hold.open();
    await sub.queued;
    await flush();
    expect(h.tries).toHaveLength(1);
    expect(h.live()).toEqual([1_000]);
  });

  it('does not send the head while its row is still being written, then sends it once the write lands', async () => {
    const write = gate();
    const backend = new MemoryAgendaOutboxBackend();
    const put = backend.put.bind(backend);
    backend.put = async entry => {
      await write.opened;
      await put(entry);
    };
    const h = outboxHarness({ backend });
    const pending = h.outbox.submit(answer());
    await flush();
    await h.outbox.drainAll();
    expect(h.tries).toEqual([]);
    write.open();
    const sub = await pending;
    expect(await sub.settled).toEqual({ ok: true });
    expect(h.tries.map(each => each.id)).toEqual(['req-1']);
  });
});

describe('a machine unpaired', () => {
  it('refuses the callers waiting on its answers, empties it from memory and the shared store, and spares other machines', async () => {
    const h = outboxHarness();
    h.reachable = false;
    const mine = await h.outbox.submit(answer());
    const theirs = await h.outbox.submit(answer({ daemonId: 'daemon-b' }));
    await h.backend.put(stored('tab-2', { ferretId: 'ferret-9' }));
    await mine.queued;
    expect(h.live()).toHaveLength(2);
    await h.outbox.wipe('daemon-a');
    await expect(mine.settled).rejects.toThrow('no longer paired');
    expect((await h.backend.all()).map(each => each.id)).toEqual([theirs.id]);
    expect(h.outbox.snapshot().map(each => each.daemonId)).toEqual(['daemon-b']);
    // Only the unpaired machine's retry timer goes.
    expect(h.timers.filter(each => each.cleared)).toHaveLength(1);
    h.reachable = true;
    await h.outbox.drainAll();
    expect(h.tries.map(each => each.id)).toEqual([theirs.id]);
  });

  it('forgets its refusals, and a store that cannot be read or deleted from does not stop it', async () => {
    const backend = new MemoryAgendaOutboxBackend();
    await backend.put(stored('old-1'));
    const h = outboxHarness({ backend });
    h.script.push(async () => {
      throw refusal(403, 'forbidden');
    });
    await h.outbox.start();
    await flush();
    expect(h.outbox.refusals()).toHaveLength(1);
    backend.all = async () => {
      throw new Error('unreadable');
    };
    backend.delete = async () => {
      throw new Error('locked');
    };
    await h.outbox.wipe('daemon-a');
    expect(h.outbox.refusals()).toEqual([]);
  });

  it('lets nothing in flight land: its answer is dropped, and so is its failure', async () => {
    for (const outcome of ['answered', 'failed'] as const) {
      const hold = gate();
      const h = outboxHarness();
      h.script.push(async () => {
        await hold.opened;
        if (outcome === 'failed') throw new Error('no carrier');
        return { ok: true };
      });
      const sub = await h.outbox.submit(answer());
      await flush();
      await h.outbox.wipe('daemon-a');
      hold.open();
      await expect(sub.settled).rejects.toThrow('no longer paired');
      await flush();
      expect(h.outbox.snapshot()).toEqual([]);
      expect(h.live()).toEqual([]);
      expect(h.tries).toHaveLength(1);
      expect(await h.backend.all()).toEqual([]);
    }
  });

  it('deletes the row an answer wrote after it was unpaired while the write was still open', async () => {
    const write = gate();
    const backend = new MemoryAgendaOutboxBackend();
    const put = backend.put.bind(backend);
    backend.put = async entry => {
      await write.opened;
      await put(entry);
    };
    const h = outboxHarness({ backend });
    const pending = h.outbox.submit(answer());
    await flush();
    await h.outbox.wipe('daemon-a');
    write.open();
    const sub = await pending;
    await expect(sub.settled).rejects.toThrow('no longer paired');
    expect(await backend.all()).toEqual([]);
    expect(h.tries).toEqual([]);
  });
});

describe('stopping', () => {
  it('stops the timers and sends nothing more, and says nothing to its listeners', async () => {
    const h = outboxHarness();
    h.script.push(async () => {
      throw new Error('no carrier');
    });
    let heard = 0;
    h.outbox.subscribe(() => (heard += 1));
    const sub = await h.outbox.submit(answer());
    await sub.queued;
    expect(h.live()).toEqual([1_000]);
    h.outbox.stop();
    expect(h.live()).toEqual([]);
    const before = heard;
    await h.outbox.drainAll();
    await flush();
    expect(h.tries).toHaveLength(1);
    expect(heard).toBe(before);
    h.reachable = false;
    await h.outbox.drain('daemon-a', 'ferret-1');
    expect(h.live()).toEqual([]);
  });
});

describe('stores that fail to delete', () => {
  it('lets an unpair finish when a row of the machine cannot be deleted', async () => {
    const backend = new MemoryAgendaOutboxBackend();
    await backend.put(stored('tab-2'));
    backend.delete = async () => {
      throw new Error('locked');
    };
    const h = outboxHarness({ backend });
    await h.outbox.wipe('daemon-a');
    expect((await backend.all()).map(each => each.id)).toEqual(['tab-2']);
  });

  it('lets a late write be dropped when it cannot be deleted either', async () => {
    const write = gate();
    const backend = new MemoryAgendaOutboxBackend();
    const put = backend.put.bind(backend);
    backend.put = async entry => {
      await write.opened;
      await put(entry);
    };
    backend.delete = async () => {
      throw new Error('locked');
    };
    const h = outboxHarness({ backend });
    const pending = h.outbox.submit(answer());
    await flush();
    await h.outbox.wipe('daemon-a');
    write.open();
    await expect((await pending).settled).rejects.toThrow('no longer paired');
  });
});

describe('an outbox with only its defaults', () => {
  it('mints a real request id, times its tries and backs off on the real clock, and resends under the same id', async () => {
    let tries = 0;
    const ids: string[] = [];
    const outbox = new AgendaOutbox({
      backend: new MemoryAgendaOutboxBackend(),
      locks: null,
      baseMs: 1,
      capMs: 1,
      resolve: () => ({
        send: async entry => {
          ids.push(entry.id);
          tries += 1;
          if (tries === 1) throw new Error('no carrier');
          return { tries };
        },
      }),
    });
    const sub = await outbox.submit(answer());
    expect(await sub.settled).toEqual({ tries: 2 });
    expect(ids[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(ids[1]).toBe(ids[0] as string);
    outbox.stop();
  });
});
