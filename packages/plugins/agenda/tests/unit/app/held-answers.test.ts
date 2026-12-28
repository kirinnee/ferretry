/**
 * AN ANSWER THAT WAITS FOR AN UNDO (Not needed): it is on this device at once and sent some seconds later; until then it can be taken back
 * and the machine never hears of it. It is never lost: a page that is hidden or left sends it at once, the next page sends what an ended one kept.
 */
import { describe, expect, it } from 'bun:test';
import {
  MemoryAgendaOutboxBackend,
  SETTLED_ELSEWHERE,
  TAKEN_BACK,
} from '../../../app/features/outbox/agenda-outbox.ts';
import { watchLeaving } from '../../../app/features/outbox/agenda-outbox-triggers.ts';
import { answer, flush, outboxHarness, stored } from '../../support/app/outbox-harness.ts';

const HOLD = 9_000;
const held = (over: Parameters<typeof answer>[0] = {}) => answer({ leaves: true, holdMs: HOLD, ...over });

describe('an answer that waits', () => {
  it('is kept at once, says that it waits, and goes when its time has come', async () => {
    const h = outboxHarness();
    const sub = await h.outbox.submit(held());
    expect(sub.kept).toBe(true);
    expect(h.outbox.snapshot().map(each => each.held)).toEqual([true]);
    expect((await h.backend.all()).map(each => each.notBefore)).toEqual(['1970-01-01T00:00:10.000Z']);
    await h.outbox.drainAll();
    expect(h.tries).toEqual([]);
    expect(h.live()).toEqual([HOLD]);
    h.fire(HOLD);
    expect(await sub.settled).toEqual({ ok: true });
    expect(h.tries).toHaveLength(1);
    expect(await h.backend.all()).toEqual([]);
  });

  it('holds up no other answer to the same ferret', async () => {
    const h = outboxHarness();
    await h.outbox.submit(held());
    const next = await h.outbox.submit(answer({ itemId: 'A2' }));
    expect(await next.settled).toEqual({ ok: true });
    expect(h.tries.map(each => each.id)).toEqual(['req-2']);
  });

  it('is taken back: its row leaves this device, whoever waits hears so, and nothing is ever sent', async () => {
    const back: string[] = [];
    const h = outboxHarness({ onTakenBack: entry => void back.push(entry.id) });
    const sub = await h.outbox.submit(held());
    expect(await h.outbox.takeBack(sub.id)).toBe(true);
    expect(await sub.settled).toBe(TAKEN_BACK);
    expect(back).toEqual(['req-1']);
    expect(await h.backend.all()).toEqual([]);
    expect(h.live()).toEqual([]);
    await h.outbox.drainAll();
    expect(h.tries).toEqual([]);
    expect(await h.outbox.takeBack(sub.id)).toBe(false);
  });

  it('is not taken back once it went, nor when another tab has sent it', async () => {
    const h = outboxHarness();
    const gone = await h.outbox.submit(held());
    h.outbox.sendHeld();
    expect(await h.outbox.takeBack(gone.id)).toBe(false);
    await gone.settled;
    const other = await h.outbox.submit(held());
    await h.backend.delete(other.id);
    expect(await h.outbox.takeBack(other.id)).toBe(false);
    expect(await other.settled).toBe(SETTLED_ELSEWHERE);
  });

  it('stays an answer when its row cannot be taken off this device, and says so', async () => {
    const backend = new MemoryAgendaOutboxBackend();
    const h = outboxHarness({ backend });
    const sub = await h.outbox.submit(held());
    const { delete: real } = backend;
    backend.delete = async () => {
      throw new Error('The storage is busy.');
    };
    await expect(h.outbox.takeBack(sub.id)).rejects.toThrow('The storage is busy.');
    backend.delete = real;
    expect(h.outbox.snapshot().map(each => each.held)).toEqual([true]);
    h.outbox.sendHeld();
    expect(await sub.settled).toEqual({ ok: true });
    expect(h.tries).toHaveLength(1);
  });

  it('does not wait where nothing outlives the page: it would be lost with it', async () => {
    const h = outboxHarness({ backend: new MemoryAgendaOutboxBackend(false) });
    const none = await h.outbox.submit(held());
    expect(await none.settled).toEqual({ ok: true });
    const backend = new MemoryAgendaOutboxBackend();
    backend.put = async () => {
      throw new Error('full');
    };
    const full = outboxHarness({ backend });
    const sub = await full.outbox.submit(held());
    expect(sub.kept).toBe(false);
    expect(await sub.settled).toEqual({ ok: true });
  });

  it('left behind by an ended page it goes: at its instant, or at once when that is over or makes no sense', async () => {
    const backend = new MemoryAgendaOutboxBackend();
    await backend.put(stored('soon', { notBefore: new Date(1_000 + 4_000).toISOString() }));
    await backend.put(stored('over', { notBefore: new Date(500).toISOString(), ferretId: 'ferret-2' }));
    // The clock of the device was set back by a day.
    await backend.put(stored('far', { notBefore: new Date(86_400_000).toISOString(), ferretId: 'ferret-3' }));
    const h = outboxHarness({ backend });
    await h.outbox.drainAll();
    expect(h.tries.map(each => each.id).sort()).toEqual(['far', 'over']);
    h.fire(4_000);
    await flush();
    expect(h.tries.map(each => each.id)).toContain('soon');
  });

  it('goes at once when the page is hidden, left or closed before its time', async () => {
    const page = new EventTarget() as EventTarget & { visibilityState: string };
    const frame = new EventTarget();
    page.visibilityState = 'visible';
    for (const leave of [
      () => {
        page.visibilityState = 'hidden';
        page.dispatchEvent(new Event('visibilitychange'));
      },
      () => frame.dispatchEvent(new Event('pagehide')),
    ]) {
      const h = outboxHarness();
      page.visibilityState = 'visible';
      const stop = watchLeaving(h.outbox, page, frame);
      const sub = await h.outbox.submit(held());
      page.dispatchEvent(new Event('visibilitychange'));
      await flush();
      expect(h.tries).toEqual([]);
      leave();
      expect(await sub.settled).toEqual({ ok: true });
      expect(h.tries).toHaveLength(1);
      expect(h.live()).toEqual([]);
      stop();
      const after = await h.outbox.submit(held());
      leave();
      await flush();
      expect(h.tries).toHaveLength(1);
      h.outbox.stop();
      expect(h.live()).toEqual([]);
      expect(after.kept).toBe(true);
    }
  });
});
