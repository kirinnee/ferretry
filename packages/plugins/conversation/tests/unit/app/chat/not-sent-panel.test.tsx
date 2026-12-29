import { afterEach, describe, expect, test } from 'bun:test';
import { ensureDom, mount, type Mounted, runAsync } from '@ferretry/app/testing';
import { TranscriptRow } from '../../../../app/chat/transcript-row.tsx';
import { MemoryOutboxBackend, SendOutbox } from '../../../../app/composer/send-outbox.ts';
import { sendNotSentAgain } from '../../../../app/queue/not-sent.ts';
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
      onRetry={onRetry}
    />,
  );
  views.push(view);
  return view.container;
};
const buttons = (root: HTMLElement): HTMLButtonElement[] =>
  [...root.querySelectorAll('button')].filter(each => each.textContent === 'Send again');

describe('under a message that was never sent', () => {
  test('stand its words, one sentence and one button, which sends it with no warning before it', async () => {
    let pressed = 0;
    const root = await draw(record(), async () => {
      pressed += 1;
      return true;
    });
    expect(root.textContent).toContain('and run the tests');
    expect(root.textContent).toContain('not sent');
    expect(root.querySelector('[data-not-sent-message]')?.textContent).toContain('The ferret never got this message.');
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

  test('there is no such button on one that may have landed, nor where nothing can be sent', async () => {
    expect(buttons(await draw(record({ fate: 'unaccounted' }), async () => true))).toHaveLength(0);
    expect(buttons(await draw(record()))).toHaveLength(0);
  });
});
