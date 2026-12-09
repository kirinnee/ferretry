import { describe, expect, test } from 'bun:test';
import { err, ok } from '@ferretry/std';
import { BACKOFF_CAP_MS, BACKOFF_FIRST_MS, ActionOutbox, type OutboxPorts } from '../../../app/lib/outbox.ts';

const flush = async (): Promise<void> => {
  for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
};

const refusal = (status: number, message = 'no') => err({ status, code: undefined, message });

const outbox = (script: (n: number) => ReturnType<OutboxPorts['send']> | Awaited<ReturnType<OutboxPorts['send']>>) => {
  const sent: { readonly loopId: string; readonly act: string; readonly id: string }[] = [];
  const waits: number[] = [];
  let minted = 0;
  const box = new ActionOutbox({
    send: async (loopId, act, id) => {
      sent.push({ loopId, act, id });
      return await script(sent.length);
    },
    mint: () => `id-${String(++minted)}`,
    wait: async ms => {
      waits.push(ms);
    },
  });
  return { box, sent, waits };
};

describe('Run now is kept first and shown at once', () => {
  test('the entry says "sending" before anything has been answered', () => {
    const { box, sent } = outbox(() => new Promise(() => undefined));
    const entry = box.press('L1', 'run');
    expect(entry).toMatchObject({ state: 'sending', loopId: 'L1', act: 'run', id: 'id-1' });
    expect(box.entries()).toEqual([entry]);
    expect(sent).toHaveLength(1);
  });

  test('confirmed: sent; or sent but held for the owner', async () => {
    const { box } = outbox(() => ok({ held: false }));
    box.press('L1', 'run');
    await flush();
    expect(box.entries()[0]).toMatchObject({ state: 'sent', held: false });
    const held = outbox(() => ok({ held: true }));
    held.box.press('L1', 'resume');
    await flush();
    expect(held.box.entries()[0]).toMatchObject({ state: 'sent', held: true });
  });

  test('a refusal is over, in the daemon’s words (the runner is not built yet)', async () => {
    const { box, waits } = outbox(() => refusal(501, 'the runner is not built yet'));
    box.press('L1', 'run');
    await flush();
    expect(box.entries()[0]).toMatchObject({ state: 'refused', message: 'the runner is not built yet' });
    expect(waits).toEqual([]);
  });
});

describe('a double tap is not a second run', () => {
  test('pressing while one is in flight is that same entry, sent once', () => {
    const { box, sent } = outbox(() => new Promise(() => undefined));
    const first = box.press('L1', 'run');
    const second = box.press('L1', 'run');
    expect(second).toBe(first);
    expect(sent).toHaveLength(1);
  });

  test('other loops and other acts are their own entries; a finished one can be pressed again with a new id', async () => {
    const { box, sent } = outbox(() => ok({ held: false }));
    box.press('L1', 'run');
    box.press('L2', 'run');
    box.press('L1', 'pause');
    await flush();
    expect(box.entries()).toHaveLength(3);
    box.press('L1', 'run');
    await flush();
    expect(sent.map(each => each.id)).toEqual(['id-1', 'id-2', 'id-3', 'id-4']);
  });
});

describe('a bad link never loses the press and never makes it twice', () => {
  test('retries the SAME request id by backoff until the daemon answers', async () => {
    const { box, sent, waits } = outbox(n => (n < 4 ? refusal(0) : ok({ held: false })));
    box.press('L1', 'run');
    await flush();
    expect(box.entries()[0]?.state).toBe('sent');
    expect(new Set(sent.map(each => each.id))).toEqual(new Set(['id-1']));
    expect(sent).toHaveLength(4);
    expect(waits).toEqual([BACKOFF_FIRST_MS, BACKOFF_FIRST_MS * 2, BACKOFF_FIRST_MS * 4]);
  });

  test('the wait doubles and stops at the cap', async () => {
    const { box, waits } = outbox(n => (n < 9 ? refusal(503) : ok({ held: false })));
    box.press('L1', 'run');
    await flush();
    await flush();
    expect(Math.max(...waits)).toBe(BACKOFF_CAP_MS);
    expect(waits.slice(0, 3)).toEqual([1000, 2000, 4000]);
  });
});

describe('a screen can listen', () => {
  test('a subscriber hears every change until it leaves', async () => {
    const { box } = outbox(() => ok({ held: false }));
    let heard = 0;
    const leave = box.subscribe(() => {
      heard += 1;
    });
    box.press('L1', 'run');
    await flush();
    expect(heard).toBe(2);
    leave();
    box.press('L1', 'stop');
    expect(heard).toBe(2);
  });
});
