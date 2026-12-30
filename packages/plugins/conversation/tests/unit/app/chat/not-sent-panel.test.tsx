import { afterEach, describe, expect, test } from 'bun:test';
import { ensureDom, mount, type Mounted, runAsync } from '@ferretry/app/testing';
import { TranscriptRow } from '../../../../app/chat/transcript-row.tsx';
import { MemoryOutboxBackend, SendOutbox } from '../../../../app/composer/send-outbox.ts';
import { sendNotSentAgain } from '../../../../app/queue/not-sent.ts';
import { QueueActionsContext } from '../../../../app/queue/queue-actions-context.tsx';
import { queueActions } from '../../../../app/queue/send-queue.ts';
import type { LedgerSendRecord } from '../../../../app/chat/send-ledger.ts';

ensureDom();
const views: Mounted[] = [];
afterEach(async () => {
  for (const view of views.splice(0)) await view.unmount();
});

const record = (overrides: Partial<LedgerSendRecord> = {}): LedgerSendRecord => ({
  sendId: 'panel-1',
  acceptedAt: '2026-10-30T10:00:00.000Z',
  message: 'and run the tests',
  attachmentIds: [],
  fate: 'timed_out',
  senderKind: 'human',
  queue: { state: 'failed', stateAt: '2026-10-30T10:00:01.000Z', revision: 1, failure: 'the ferret is stopped' },
  ...overrides,
});

const draw = async (sent: LedgerSendRecord, onRetry?: () => Promise<boolean>): Promise<HTMLElement> => {
  const view = await mount(
    <TranscriptRow
      entry={{ id: 'send:panel-1', kind: 'ledger', text: sent.message, ledger: sent, settled: 'fresh' } as never}
      onDismiss={() => undefined}
      onRetry={onRetry}
    />,
  );
  views.push(view);
  return view.container;
};
const buttons = (root: HTMLElement): HTMLButtonElement[] =>
  [...root.querySelectorAll('button')].filter(each => each.textContent === 'Send again');

describe('under a message this device keeps because it was refused', () => {
  const kept = (reason: string): LedgerSendRecord =>
    record({
      fate: 'accepted',
      queue: { state: 'queued', stateAt: '2026-10-30T10:00:01.000Z', revision: 0 },
      outbox: { reason, refused: true, position: 1, of: 1 },
    });

  test('stand why, Send again and Drop; each press asks this device, and nothing goes by itself', async () => {
    const asked: string[] = [];
    let refreshed = 0;
    const actions = queueActions(null, 's1', () => (refreshed += 1), {
      edit: async () => 'elsewhere',
      cancel: async id => {
        asked.push(`drop ${id}`);
        return 'cancelled';
      },
      sendAgain: async id => {
        asked.push(`again ${id}`);
        return true;
      },
    });
    const view = await mount(
      <QueueActionsContext.Provider value={actions}>
        <TranscriptRow
          entry={
            {
              id: 'send:panel-1',
              kind: 'ledger',
              text: 'x',
              ledger: kept('written Oct 29, 10:01. It stood behind.'),
              settled: 'fresh',
            } as never
          }
        />
      </QueueActionsContext.Provider>,
    );
    views.push(view);
    const panel = view.container.querySelector('[data-kept-here-message]');
    expect(panel?.textContent).toContain('Not sent: written Oct 29, 10:01. It stood behind.');
    const press = async (label: string) =>
      await runAsync(async () =>
        [...(panel?.querySelectorAll('button') ?? [])].find(each => each.textContent === label)?.click(),
      );
    expect(asked).toEqual([]);
    await press('Send again');
    await press('Drop');
    expect(asked).toEqual(['again panel-1', 'drop panel-1']);
    expect(refreshed).toBe(2);
  });

  test('without a way to send from here there are no buttons, and one that only waits has none either', async () => {
    expect((await draw(kept('no'))).querySelector('[data-kept-here-message]')).toBeNull();
  });
});

describe('under a message that was never sent', () => {
  test('stand its words, one sentence and one button, which sends it with no warning before it', async () => {
    let pressed = 0;
    const root = await draw(record(), async () => {
      pressed += 1;
      return true;
    });
    expect(root.textContent).toContain('and run the tests');
    expect(root.textContent).toContain('not sent');
    const said = (from: HTMLElement) => from.querySelector('[data-not-sent-message]')?.textContent;
    expect(said(root)).toContain('Not sent: the ferret was stopped. Press Send again, that also starts it.');
    const ended = { ...record().queue!, failure: 'the login codex-work has ended; sign it in again' };
    expect(said(await draw(record({ queue: ended }), async () => true))).toContain('the ferret never got it');
    expect(buttons(root)).toHaveLength(1);
    await runAsync(async () => buttons(root)[0]?.click());
    expect(pressed).toBe(1);
  });

  test('a refusal is said there, once, in the machine’s own words, and the next press takes it away', async () => {
    let refuse = 'this device may only read';
    const outbox = new SendOutbox({
      backend: new MemoryOutboxBackend(),
      mintId: () => 'minted',
      resolve: async () => ({
        send: async () => {
          if (refuse !== '') throw Object.assign(new Error(refuse), { status: 409 });
          return { disposition: 'queued' };
        },
        upload: async () => 'att',
      }),
      setTimer: () => undefined,
      clearTimer: () => undefined,
    });
    const sent = record();
    const press = async () => await sendNotSentAgain({ outbox, daemonId: 'd1', ferretId: 'f1' }, sent);
    const root = await draw(sent, press);
    const alerts = () => [...root.querySelectorAll('[role="alert"]')].map(each => each.textContent);
    await runAsync(async () => buttons(root)[0]?.click());
    expect(alerts()).toEqual(['this device may only read']);
    refuse = '';
    await runAsync(async () => buttons(root)[0]?.click());
    expect(alerts()).toEqual([]);
  });

  test('its words can be copied, to be changed in the box, and it can be put away', async () => {
    const root = await draw(record(), async () => true);
    await runAsync(async () => root.querySelector<HTMLButtonElement>('[aria-label="Message actions"]')?.click());
    const menu = document.querySelector('[role="menu"]')?.textContent ?? '';
    expect(menu).toContain('Copy text');
    expect(menu).toContain('Dismiss');
    expect(menu).not.toContain('Send again');
    expect(menu).not.toContain('Retry');
  });

  test('there is no such button on one that may have landed, nor where nothing can be sent', async () => {
    expect(buttons(await draw(record({ fate: 'unaccounted' }), async () => true))).toHaveLength(0);
    expect(buttons(await draw(record()))).toHaveLength(0);
  });
});
