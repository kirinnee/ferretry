import { afterEach, describe, expect, test } from 'bun:test';
import { ensureDom, mount, type Mounted, runAsync } from '@ferretry/app/testing';
import { firstBehindBox, HeldBoxContext, heldBoxOf } from '../../../../app/chat/held-box.tsx';
import type { LedgerSendRecord } from '../../../../app/chat/send-ledger.ts';
import { TranscriptRow } from '../../../../app/chat/transcript-row.tsx';

ensureDom();
const views: Mounted[] = [];
afterEach(async () => {
  for (const view of views.splice(0)) await view.unmount();
});

const waiting = (sendId: string, over: Partial<LedgerSendRecord> = {}): LedgerSendRecord => ({
  sendId,
  acceptedAt: '2026-12-29T10:00:00.000Z',
  message: `words of ${sendId}`,
  attachmentIds: [],
  fate: 'accepted',
  senderKind: 'human',
  queue: { state: 'queued', stateAt: '2026-12-29T10:00:01.000Z', revision: 1, waitReason: 'draft' },
  ...over,
});

/** A machine whose ferret has `box` in its message box, and the chat's rows for these messages. */
const world = async (records: readonly LedgerSendRecord[], box: { text?: string }, answer = 'submitted') => {
  const calls: { route: string; body?: unknown; quiet?: true }[] = [];
  let refreshed = 0;
  const gate: { wait?: Promise<void>; refuse?: string } = {};
  const client = {
    call: async (route: string, { params: _, ...options }: { params: unknown; body?: unknown; quiet?: true }) => {
      calls.push({ route, ...options });
      if (route.startsWith('GET')) return box.text === undefined ? {} : { text: box.text };
      await gate.wait;
      if (gate.refuse !== undefined) throw new Error(gate.refuse);
      if (answer === 'submitted' || answer === 'cleared') delete box.text;
      return { action: (options.body as { action: string }).action, outcome: answer };
    },
  };
  const held = heldBoxOf(client as never, 'f1', firstBehindBox(records), () => {
    refreshed += 1;
  });
  const view = await mount(
    <HeldBoxContext.Provider value={held}>
      {records.map(record => (
        <TranscriptRow
          entry={{ id: `send:${record.sendId}`, kind: 'ledger', text: record.message, ledger: record } as never}
          key={record.sendId}
        />
      ))}
    </HeldBoxContext.Provider>,
  );
  views.push(view);
  await runAsync(async () => undefined);
  const root = view.container;
  const panels = () => [...root.querySelectorAll('[data-held-box]')];
  const press = async (action: string) =>
    await runAsync(async () => root.querySelector<HTMLButtonElement>(`[data-occupied-action="${action}"]`)?.click());
  const acts = () => calls.filter(call => call.route.startsWith('POST'));
  return { root, panels, press, acts, calls, gate, refreshed: () => refreshed };
};

describe('a message that waits because the ferret’s box holds text', () => {
  test('shows that text once, under the oldest of the person’s messages, however many wait', async () => {
    const records = [
      waiting('ferret', { acceptedAt: '2026-12-29T09:00:00.000Z', senderKind: 'agent' }),
      waiting('second', { acceptedAt: '2026-12-29T10:02:00.000Z' }),
      waiting('first', { acceptedAt: '2026-12-29T10:01:00.000Z' }),
    ];
    const w = await world(records, { text: '(voice) stop that' });
    expect(w.panels()).toHaveLength(1);
    expect(w.panels()[0]?.closest('.fy-message')?.textContent).toContain('words of first');
    expect(w.panels()[0]?.textContent).toContain('(voice) stop that');
  });

  test.each([
    ['submit', 'submitted'],
    ['clear', 'cleared'],
  ])('%s names exactly the text that was shown, once for two taps, and the notice goes', async (action, outcome) => {
    const w = await world([waiting('one')], { text: 'half  a\nline' }, outcome);
    const gate = Promise.withResolvers<void>();
    w.gate.wait = gate.promise;
    await w.press(action);
    await w.press(action);
    gate.resolve();
    await runAsync(async () => undefined);
    expect(w.acts()).toEqual([
      { route: 'POST /v1/ferrets/:ferretId/composer', body: { action, draft: 'half  a\nline' } },
    ]);
    expect(w.panels()).toHaveLength(0);
    expect(w.refreshed()).toBe(1);
  });

  test('text somebody changed in the terminal is not touched: the new text is shown instead', async () => {
    const box = { text: 'half a line' };
    const w = await world([waiting('one')], box, 'changed');
    box.text = 'half a line and more';
    await w.press('clear');
    expect(w.panels()[0]?.textContent).toContain('half a line and more');
    expect(w.acts()).toHaveLength(1);
  });

  test('the box is read again by itself: text that went away in the terminal takes the notice along', async () => {
    const ticks: (() => void)[] = [];
    const real = globalThis.setInterval;
    globalThis.setInterval = ((tick: () => void) => {
      ticks.push(tick);
      return 0;
    }) as never;
    const box: { text?: string } = { text: 'half a line' };
    const w = await world([waiting('one')], box).finally(() => {
      globalThis.setInterval = real;
    });
    expect(w.panels()).toHaveLength(1);
    delete box.text;
    const beat = async () =>
      await runAsync(async () => {
        for (const tick of ticks) tick();
      });
    // A page nobody sees asks nothing.
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    try {
      await beat();
    } finally {
      Reflect.deleteProperty(document, 'hidden');
    }
    expect(w.panels()).toHaveLength(1);
    await beat();
    expect(w.panels()).toHaveLength(0);
    // Nobody pressed anything: each read is one that never opens the passkey window.
    const read = { route: 'GET /v1/ferrets/:ferretId/box', quiet: true };
    expect(w.calls).toEqual([read, read] as never);
  });

  test('a press that did not take, and one the machine refused, say so and leave both buttons', async () => {
    const stuck = await world([waiting('one')], { text: 'words' }, 'holding');
    await stuck.press('submit');
    expect(stuck.root.querySelector('[role="alert"]')?.textContent).toContain('didn’t take that Enter');
    const refused = await world([waiting('one')], { text: 'words' });
    refused.gate.refuse = 'this device may not use the terminal';
    await refused.press('submit');
    expect(refused.root.querySelector('[role="alert"]')?.textContent).toBe('this device may not use the terminal');
    expect(refused.root.querySelectorAll<HTMLButtonElement>('[data-occupied-action]:not([disabled])')).toHaveLength(2);
  });

  test('an empty box, and a message that waits for something else, show nothing', async () => {
    expect((await world([waiting('one')], {})).panels()).toHaveLength(0);
    const busy = waiting('one');
    const w = await world([{ ...busy, queue: { ...busy.queue!, waitReason: 'busy' } }], { text: 'words' });
    expect(w.panels()).toHaveLength(0);
    expect(w.calls).toEqual([]);
  });

  test('one taken back, delivered or typed already is not waiting any more', () => {
    const queue = waiting('x').queue!;
    expect(firstBehindBox([waiting('a', { withdrawn: true })])).toBeUndefined();
    expect(firstBehindBox([waiting('b', { fate: 'delivered' })])).toBeUndefined();
    expect(firstBehindBox([waiting('c', { queue: { ...queue, state: 'typing' } })])).toBeUndefined();
    expect(firstBehindBox([waiting('d', { senderKind: 'agent' })])).toBe('d');
    expect(heldBoxOf(null, 'f1', 'd', () => undefined)).toBeNull();
  });
});
