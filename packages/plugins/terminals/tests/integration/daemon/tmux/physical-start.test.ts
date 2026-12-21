import { expect, test } from 'bun:test';
import { fillComposerLanding } from '../../../../daemon/adapters/tmux/composer-fill.ts';
import { TmuxPaneDelivery } from '../../../../daemon/adapters/tmux/pane-delivery.ts';
import { TmuxController } from '../../../../daemon/lib/tmux/controller.ts';
import type { PaneState, TmuxController as Controller } from '../../../../daemon/lib/tmux/index.ts';
import { FakeTmuxServer } from '../support/fake-tmux-server.ts';

const session = 'fy-invented';
const settings = { composerAttempts: 2, pollMs: 10, windowMs: 300, stalledWindowMs: 300, settleMs: 0 };

test('a draft that arrives after readiness leaves no physical-start mark', async () => {
  const pane = new FakeTmuxServer();
  const subject = new TmuxPaneDelivery(new TmuxController(pane), async ms => pane.advance(ms));
  subject.waitReady = async () => {
    pane.composer = 'Invented unsent draft.';
  };
  let starts = 0;
  await expect(
    subject.deliver(session, 'Invented message.', {}, async () => {
      starts += 1;
    }),
  ).rejects.toThrow('already holds');
  expect(starts).toBe(0);
  expect(pane.submitted).toEqual([]);
  expect(pane.calls.some(call => call[0] === 'send-keys' || call[0] === 'paste-buffer')).toBe(false);
});

for (const text of ['Invented message.', 'Invented first line.\nInvented second line.'])
  test(`the start hook precedes the first message byte: ${text.includes('\n') ? 'paste' : 'literal'}`, async () => {
    const pane = new FakeTmuxServer();
    let starts = 0;
    const subject = new TmuxPaneDelivery(new TmuxController(pane), async ms => pane.advance(ms));
    await subject.deliver(session, text, {}, async () => {
      expect(pane.calls.some(call => call[0] === 'send-keys' || call[0] === 'paste-buffer')).toBe(false);
      starts += 1;
    });
    expect(starts).toBe(1);
    expect(pane.submitted).toEqual([text]);
  });

test('a rejected start writes no literal, buffer or key', async () => {
  const pane = new FakeTmuxServer();
  const subject = new TmuxPaneDelivery(new TmuxController(pane), async ms => pane.advance(ms));
  await expect(
    subject.deliver(session, 'Invented words.', {}, async () => {
      throw new Error('invented claim failure');
    }),
  ).rejects.toThrow('invented claim failure');
  expect(pane.calls.some(call => ['send-keys', 'load-buffer', 'paste-buffer'].includes(call[0]!))).toBe(false);
});

test('a fill that retries dropped keys consumes its start permission only once', async () => {
  let typings = 0;
  let starts = 0;
  const controller = {
    state: async (): Promise<PaneState> => ({
      alive: true,
      dead: false,
      promptReady: true,
      history: '',
      visible: `Invented frame ${typings}\n> `,
    }),
    rows: async () => undefined,
    sendLiteral: async () => {
      typings += 1;
    },
  } as unknown as Controller;
  await expect(
    fillComposerLanding(
      controller,
      async () => undefined,
      settings,
      session,
      'Invented words.',
      async () => {
        starts += 1;
      },
    ),
  ).rejects.toThrow('2 times');
  expect(typings).toBe(2);
  expect(starts).toBe(1);
});
