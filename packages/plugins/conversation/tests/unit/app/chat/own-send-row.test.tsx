import { pageClock } from '../../../support/app/page-clock.ts';
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import {
  type HandoffDocument,
  parseHandoffPointer,
  queuedMessageInstruction,
  turnFileInstruction,
} from '@ferretry/core-mailbox/contract';
import { AttachmentGalleryProvider } from '../../../../app/composer/attachment-gallery.tsx';
import { type HandoffSource, HandoffSourceProvider, HandoffView } from '../../../../app/chat/handoff-message.tsx';
import { OPEN_SEND_SETTLE_MS } from '../../../../app/chat/ledger-message.tsx';
import { QueueActionsContext } from '../../../../app/queue/queue-actions-context.tsx';
import type { QueueActions } from '../../../../app/queue/send-queue.ts';
import { Transcript } from '../../../../app/chat/transcript.tsx';
import { TranscriptRow } from '../../../../app/chat/transcript-row.tsx';
import { daemonConnection } from '../../../../app/composer/seam.ts';
import { placeLedgerRows } from '../../../../app/chat/ledger-placement.ts';
import { clockOfInstant } from '@ferretry/app';
import type { LedgerSendRecord } from '../../../../app/chat/send-ledger.ts';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
import { interact, type Mounted, mount, must } from '@ferretry/app/testing';
import { inProcessReader, withDurianReader } from '../../../support/durian-reader.tsx';

/** One reader for the file: a row that lands keeps what was read of its words. */
const READER = inProcessReader();
/** The words are read by a worker: a few turns, and they are drawn. */
const read = async (): Promise<void> => {
  for (let turn = 0; turn < 6; turn += 1) await interact(() => Promise.resolve());
};

const daemon = daemonConnection('own-daemon');
const PATH = '/home/owner/.ferretry/state/sessions/s1/turns/turn-009.md';
const POINTER = turnFileInstruction(PATH);
const SENT = '2026-10-21T09:00:00.000Z';
const LONG = 'The **Continue** button is hidden';
const ATTACHED = `${LONG}\n\nAttached files — open them from these paths:\n- /s/attachments/att_1/onboarding.png (image/png)`;

const record = (overrides: Partial<LedgerSendRecord> = {}): LedgerSendRecord => ({
  sendId: 'send-1',
  acceptedAt: SENT,
  message: 'ship it',
  attachmentIds: [],
  fate: 'accepted',
  path: 'direct',
  ...overrides,
});
const travelling = (send: LedgerSendRecord): TranscriptEntry => ({
  id: `send:${send.sendId}`,
  kind: 'ledger',
  text: send.message,
  ledger: send,
  placement: 'chronological',
});
const landed = (send: LedgerSendRecord, overrides: Partial<TranscriptEntry> = {}): TranscriptEntry => ({
  id: `send:${send.sendId}`,
  kind: 'user',
  text: 'ship it',
  at: Date.parse(SENT) + 61_000,
  send,
  ...overrides,
});
const handoff = { kind: 'turn', name: 'turn-009', turn: 9, path: PATH } as const;

/** A source whose reads a test settles by hand. */
const source = () => {
  const pending: { resolve: (value: HandoffDocument) => void; reject: (error: Error) => void }[] = [];
  const value: HandoffSource = {
    daemon,
    sessionId: 's1',
    read: () => new Promise((resolve, reject) => pending.push({ resolve, reject })),
  };
  return { value, pending };
};

let restoreObserver: () => void = () => undefined;
beforeEach(() => {
  const original = globalThis.IntersectionObserver;
  class Blind {
    observe(): void {}
    disconnect(): void {}
  }
  globalThis.IntersectionObserver = Blind as unknown as typeof IntersectionObserver;
  restoreObserver = () => {
    globalThis.IntersectionObserver = original;
  };
});
afterEach(() => restoreObserver());

const inSession = (handoffs: HandoffSource | null, entries: readonly TranscriptEntry[]) => {
  const transcript = (
    <Transcript
      daemonId="own-daemon"
      entries={entries}
      onCancel={async () => true}
      onRetry={async () => true}
      onSubmit={async () => true}
      sessionId="s1"
    />
  );
  return withDurianReader(
    <AttachmentGalleryProvider load={async () => new Blob()}>
      {handoffs === null ? transcript : <HandoffSourceProvider source={handoffs}>{transcript}</HandoffSourceProvider>}
    </AttachmentGalleryProvider>,
    READER,
  );
};

const bubbleOf = (view: Mounted): HTMLElement =>
  must(view.container.querySelector<HTMLElement>('[data-send-id="send-1"]'), 'the send’s bubble');

const clock = pageClock();

describe('the reader’s own send', () => {
  /** The owner's message as the last of a turn that went through a file, behind a ferret's. */
  const cutFromFile = (attachmentIds: readonly string[]) => {
    const banner =
      '[message · action from ferret bea (session mv-2) — not from the owner] To reply: fy send bea "<reply>"';
    const pointer = queuedMessageInstruction('/s/channel/queued-lead.md');
    const queue = { state: 'delivered', stateAt: SENT, revision: 1 } as const;
    const lead = record({
      sendId: 'lead',
      message: `${banner}\nhelper is done\n\n${ATTACHED}`,
      from: 'mv-2',
      fate: 'delivered',
      path: 'native-file',
      queue,
    });
    const own = record({
      message: ATTACHED,
      attachmentIds,
      senderKind: 'human',
      fate: 'delivered',
      path: undefined,
      queue: { ...queue, deliveredAs: 'lead' },
    });
    const at = Date.parse(SENT) + 1_000;
    const row = {
      id: 'u',
      kind: 'user',
      text: pointer,
      at,
      handoff: parseHandoffPointer(pointer) ?? undefined,
    } as const;
    return placeLedgerRows([row], [own, lead], at + 1_000);
  };

  it('cut out of a turn that went through a file, shows its own words and its own picture', async () => {
    const handoffs = source();
    const view = await mount(inSession(handoffs.value, cutFromFile(['att_1'])));
    await read();
    const bubble = bubbleOf(view);
    expect(must(bubble.querySelector('.fy-handoff-text strong'), 'the bold word').textContent).toBe('Continue');
    expect(bubble.textContent).not.toContain('Attached files');
    expect(bubble.querySelector('.fy-handoff-files, [data-tap-to-load]')).not.toBeNull();
    expect(bubble.querySelector('.fy-handoff-chip')).toBeNull();
    // Nothing is read for it: the words and the files are its own.
    expect(handoffs.pending).toHaveLength(0);
    expect(must(view.container.querySelector('[data-peer="bea"]'), 'the ferret’s card').textContent).not.toContain(
      LONG,
    );
    await view.unmount();
  });

  it('cut out of a turn that went through a file, keeps a file list it only quotes as words', async () => {
    const view = await mount(inSession(source().value, cutFromFile([])));
    expect(bubbleOf(view).textContent).toContain('onboarding.png (image/png)');
    expect(bubbleOf(view).querySelector('.fy-handoff-chip, .fy-handoff-files, [data-tap-to-load]')).toBeNull();
    await view.unmount();
  });

  it('is ONE element from the moment it is sent until it is answered: only its mark moves', async () => {
    const view = await mount(inSession(null, [travelling(record())]));
    const bubble = bubbleOf(view);
    expect(bubble.tagName).toBe('ARTICLE');
    expect(bubble.dataset['sendRow']).toBe('travelling');
    expect(bubble.dataset['transcriptKind']).toBe('user');
    const words = must(bubble.querySelector('p'), 'its words');
    expect(words.textContent).toBe('ship it');
    expect(bubble.querySelector('time')?.textContent).toBe(clockOfInstant(SENT, { now: Date.now() })?.short ?? '');

    await view.render(inSession(null, [landed(record())]));
    expect(bubbleOf(view)).toBe(bubble);
    expect(bubble.querySelector('p')).toBe(words);
    expect(bubble.dataset['sendRow']).toBe('landed');
    // Its time is when it was SENT, so it does not change as it lands a minute later.
    expect(bubble.querySelector('time')?.textContent).toBe(clockOfInstant(SENT, { now: Date.now() })?.short ?? '');
    expect(bubble.querySelector('[data-ledger-more]')).toBeNull();

    await view.render(
      inSession(null, [landed(record({ fate: 'delivered' })), { id: 'r', kind: 'assistant', text: 'on it' }]),
    );
    expect(bubbleOf(view)).toBe(bubble);
    expect(bubble.querySelector('[data-send-receipt]')?.getAttribute('data-send-receipt')).toBe('answered');
    expect(view.container.querySelectorAll('[data-transcript-kind="user"]')).toHaveLength(1);
    await view.unmount();
  });

  it('keeps its way out hidden while it settles, and shows it once a send is slow', async () => {
    const view = await mount(
      inSession(null, [
        travelling(record({ acceptedAt: new Date(Date.now() - OPEN_SEND_SETTLE_MS + 60).toISOString() })),
      ]),
    );
    expect(view.container.querySelector('[data-ledger-more]')).toBeNull();
    await clock.wait(120);
    const more = must(view.container.querySelector<HTMLElement>('[data-ledger-more]'), 'the actions button');
    await interact(() => more.click());
    expect(
      [...view.container.querySelectorAll('[role="menuitem"]')].map(node => node.getAttribute('data-menu-key')),
    ).toEqual(['send-again', 'cancel', 'copy']);
    // The button sits inside the same bubble, on the status line.
    expect(bubbleOf(view).contains(more)).toBe(true);
    expect(more.closest('.fy-receipt-line')).not.toBeNull();
    await view.unmount();
  });

  it('offers Press Enter at once when the message sits typed in the agent’s composer', async () => {
    const view = await mount(
      inSession(null, [travelling(record({ acceptedAt: new Date().toISOString(), typedNotSent: true }))]),
    );
    const more = must(view.container.querySelector<HTMLElement>('[data-ledger-more]'), 'the actions button');
    await interact(() => more.click());
    expect(view.container.querySelector('[data-menu-key="enter"]')).not.toBeNull();
    await view.unmount();
  });

  it('lands while its editor stands open: the new words go to the message box at once, and the row it became says so', async () => {
    const back: string[] = [];
    const own: QueueActions = {
      edit: async () => true,
      cancel: async () => true,
      wordsBack: words => void back.push(words),
    };
    const waiting = record({
      acceptedAt: new Date(Date.now() - OPEN_SEND_SETTLE_MS - 1_000).toISOString(),
      queue: { state: 'queued', stateAt: SENT, revision: 1, waitReason: 'busy' },
    });
    const drawn = (entry: TranscriptEntry) => (
      <QueueActionsContext.Provider value={own}>{inSession(null, [entry])}</QueueActionsContext.Provider>
    );
    const view = await mount(drawn(travelling(waiting)));
    await interact(() => must(view.container.querySelector<HTMLElement>('[data-ledger-more]'), 'the actions').click());
    await interact(() => must(view.container.querySelector<HTMLElement>('[data-menu-key="edit"]'), 'Edit').click());
    const box = must(view.container.querySelector<HTMLTextAreaElement>('[data-ledger-edit] textarea'), 'the editor');
    await interact(() => {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(box, 'ship it tomorrow');
      box.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(back).toEqual([]);

    // In the conversation before the ledger has the last proof of it, then with it.
    await view.render(drawn(landed(waiting)));
    expect(back).toEqual(['ship it tomorrow']);
    expect(view.container.querySelector('[data-ledger-edit]')).toBeNull();
    expect(bubbleOf(view).textContent).toContain('Your new words are in the message box.');
    await view.render(drawn(landed(record({ acceptedAt: waiting.acceptedAt, fate: 'delivered' }))));
    expect(back).toHaveLength(1);
    expect(bubbleOf(view).textContent).toContain('Your new words are in the message box.');
    await view.unmount();
  });

  it('lands through a queued file before the ledger said so: its own words stand in the very frame it lands', async () => {
    const handoffs = source();
    const pointer = queuedMessageInstruction('/s/channel/queued-send-1.md');
    const lands = (send: LedgerSendRecord) =>
      landed(send, { text: pointer, handoff: parseHandoffPointer(pointer) ?? undefined });
    const send = record({ path: undefined, message: ATTACHED, attachmentIds: ['att_1'] });
    const view = await mount(inSession(handoffs.value, [travelling(send)]));
    const bubble = bubbleOf(view);
    expect(bubble.textContent).toContain('Continue');

    await view.render(inSession(handoffs.value, [lands(send)]));
    expect(bubbleOf(view)).toBe(bubble);
    expect(bubble.textContent).toContain('Continue');
    expect(bubble.textContent).not.toContain('Opening the message');
    expect(bubble.textContent).not.toContain('Read the queued message');
    await view.unmount();

    // A file that is another send's holds other words: they are not guessed.
    const other = await mount(inSession(handoffs.value, [lands(record({ sendId: 'send-2', path: undefined }))]));
    expect(other.container.textContent).toContain('Opening the message');
    await other.unmount();
  });

  it('reads the same through a turn file: its own copy while it travels and while the file is read', async () => {
    const handoffs = source();
    const send = record({ path: 'turn-file', turn: 9, message: ATTACHED, attachmentIds: ['att_1'] });
    const view = await mount(inSession(handoffs.value, [travelling(send)]));
    const bubble = bubbleOf(view);
    const draft = (): string =>
      must(bubble.querySelector('.fy-handoff-text strong'), 'the bold word').textContent ?? '';
    await read();
    expect(draft()).toBe('Continue');
    expect(bubble.textContent).not.toContain('Attached files');
    expect(must(bubble.querySelector('.fy-handoff-chip'), 'the file').textContent).toBe('onboarding.png');
    expect(bubble.querySelector('.fy-handoff-via-button')).not.toBeNull();
    expect(handoffs.pending).toHaveLength(0);

    await view.render(inSession(handoffs.value, [landed(send, { text: POINTER, handoff })]));
    expect(bubbleOf(view)).toBe(bubble);
    // Reading the document, never "Opening the message…" and never a frame of the faded pointer.
    expect(must(bubble.querySelector<HTMLElement>('.fy-handoff'), 'the hand-off').dataset['handoffState']).toBe(
      'reading',
    );
    expect(bubble.textContent).not.toContain('Opening the message');
    expect(bubble.textContent).not.toContain('Read the file');
    expect(draft()).toBe('Continue');

    await interact(() =>
      handoffs.pending[0]?.resolve({
        name: 'turn-009',
        message: LONG,
        attachments: [{ filename: 'onboarding.png', mime: 'image/png' }],
      }),
    );
    expect(must(bubble.querySelector<HTMLElement>('.fy-handoff'), 'the hand-off').dataset['handoffState']).toBe('read');
    expect(draft()).toBe('Continue');
    await view.unmount();
  });

  it('shows the faded pointer, without the "via turn file" line, when the landed file cannot be read', async () => {
    const handoffs = source();
    const send = record({ path: 'turn-file', turn: 9, message: LONG, fate: 'delivered' });
    const view = await mount(inSession(handoffs.value, [landed(send, { text: POINTER, handoff })]));
    await interact(() => handoffs.pending[0]?.reject(new Error('gone')));
    expect(bubbleOf(view).querySelector('.fy-handoff-pointer')?.textContent).toBe(POINTER);
    expect(bubbleOf(view).querySelector('.fy-handoff-via-button')).toBeNull();
    await view.unmount();
  });

  it('opens a landed file of a send that did not say how it travelled the way it always did', async () => {
    const view = await mount(
      inSession(null, [landed(record({ path: undefined, turn: 9, fate: 'delivered' }), { text: POINTER, handoff })]),
    );
    expect(bubbleOf(view).querySelector('.fy-handoff-pointer')?.textContent).toBe(POINTER);
    await view.unmount();
  });

  it('says out loud when its bubble is only at the history boundary', async () => {
    const view = await mount(inSession(null, [{ ...travelling(record()), placement: 'after-loaded' }]));
    expect(must(view.container.querySelector('[data-ledger-boundary]'), 'the boundary').textContent).toContain(
      'newer than the loaded transcript',
    );
    await view.unmount();
  });
});

describe('a send that is not the reader’s own', () => {
  it('keeps its own bubble shape on the way, and its own row once it lands', async () => {
    const peer = record({ fromName: 'torrey', from: 'mv-1', message: 'the rail landed' });
    const view = await mount(inSession(null, [travelling(peer)]));
    expect(view.container.querySelector('.kt-bubble-row')).not.toBeNull();
    expect(view.container.querySelector('[data-send-row]')).toBeNull();
    await view.render(
      inSession(null, [
        landed(peer, {
          text: 'the rail landed',
          peer: { name: 'torrey', sessionId: 'mv-1', kind: 'message', replyExpected: false, note: '' },
        }),
      ]),
    );
    expect(view.container.querySelector('[data-peer="torrey"]')).not.toBeNull();
    await view.unmount();
  });

  it('a teammate’s landed hand-off is still read for whose it is', async () => {
    const view = await mount(
      <TranscriptRow entry={landed(record({ from: 'mv-1', turn: 9 }), { text: POINTER, handoff })} />,
    );
    expect(view.container.querySelector('[data-send-row]')).toBeNull();
    await view.unmount();
  });
});

describe('HandoffView', () => {
  it('names a file by its path when the path has no name in it, and draws no words it was not given', async () => {
    const view = await mount(
      <HandoffView
        draft={{ message: '  ', files: [{ path: '/', mime: 'text/plain' }] }}
        pointerText=""
        reading={{ state: 'reading' }}
        source={null}
      />,
    );
    expect(view.container.querySelector('.fy-handoff-text')).toBeNull();
    expect(view.container.querySelector('.fy-handoff-chip')?.textContent).toBe('/');
    expect(view.container.querySelector('.fy-handoff')?.hasAttribute('data-handoff')).toBe(false);
    await view.unmount();
  });
});

describe('the transcript the page draws', () => {
  it('never shows a message twice while it lands, and keeps the bubble where it was', async () => {
    const sent = record();
    const prior: TranscriptEntry[] = [{ id: 'a', kind: 'assistant', text: 'ready', at: Date.parse(SENT) - 60_000 }];
    const view = await mount(inSession(null, placeLedgerRows(prior, [sent], Date.parse(SENT) + 1_000)));
    const bubble = bubbleOf(view);
    const row: TranscriptEntry = { id: 'log:1', kind: 'user', text: 'ship it', at: Date.parse(SENT) + 1_000 };
    await view.render(inSession(null, placeLedgerRows([...prior, row], [sent], Date.parse(SENT) + 2_000)));
    expect(view.container.querySelectorAll('[data-transcript-kind="user"]')).toHaveLength(1);
    expect(bubbleOf(view)).toBe(bubble);
    await view.unmount();
  });
});

describe('a Ferretry notice is never the owner’s bubble', () => {
  const NOTICE = '[ferretry] [board] The staging deploy is queued behind mine.';
  const labelOf = (view: Mounted): string[] =>
    [...view.container.querySelectorAll('.fy-system-label')].map(node => node.textContent ?? '');

  it('draws a daemon send that is still travelling under the Ferretry label, not as the reader’s bubble', async () => {
    for (const send of [record({ senderKind: 'daemon', message: 'plain words' }), record({ message: NOTICE })]) {
      const view = await mount(<TranscriptRow entry={travelling(send)} />);
      expect(labelOf(view)).toEqual(['Ferretry']);
      expect(view.container.querySelector('[data-transcript-kind="user"]')).toBeNull();
      await view.unmount();
    }
  });

  it('draws a landed daemon send, or one whose text reads as a notice, as a Ferretry notice', async () => {
    for (const send of [record({ senderKind: 'daemon' }), record({ message: NOTICE })]) {
      const view = await mount(<TranscriptRow entry={landed(send, { text: NOTICE })} />);
      expect(labelOf(view)).toEqual(['Ferretry · Board']);
      expect(view.container.querySelector('[data-transcript-kind="system"]')).not.toBeNull();
      expect(view.container.textContent).toContain('The staging deploy is queued behind mine.');
      expect(view.container.textContent).not.toContain('[ferretry]');
      await view.unmount();
    }
  });

  it('keeps the reader’s own words as their bubble', async () => {
    const view = await mount(<TranscriptRow entry={travelling(record())} />);
    expect(labelOf(view)).toEqual([]);
    await view.unmount();
  });
});

describe('what the owner decided on a plan', () => {
  const YES = `The owner approved the spec of &F1 (version 1): go on with it. When it is built and checked, finish it with \`fy task stage F1 built\`.`;
  const told = (overrides: Partial<LedgerSendRecord> = {}) =>
    record({ sendId: 'tell:board:spec-answer-7', message: YES, senderKind: 'human', ...overrides });
  const own = (view: Mounted): HTMLElement | null =>
    view.container.querySelector('[data-send-id="tell:board:spec-answer-7"]');

  it('stands on their side in their words, on its way, landed and handed over through a file: no command, no version', async () => {
    const pointer = { text: POINTER, handoff } as const;
    for (const entry of [
      travelling(told()),
      landed(told({ fate: 'delivered' }), { text: YES }),
      landed(told({ fate: 'delivered', path: 'turn-file' }), pointer),
    ]) {
      const view = await mount(<TranscriptRow entry={entry} />);
      const bubble = must(own(view), 'the owner’s bubble');
      expect(bubble.dataset.transcriptKind).toBe('user');
      expect(bubble.textContent).toContain('You approved the plan of &F1');
      for (const never of ['The owner', 'fy task', 'version', 'turn-009'])
        expect(bubble.textContent).not.toContain(never);
      await view.unmount();
    }
  });

  it('what held the task back after the yes stands under their words, and is none of them', async () => {
    const message = `The owner approved the design of &F1 (version 2), but &F1 could not go on by itself: one question is open. Settle that, then go on.`;
    const view = await mount(<TranscriptRow entry={landed(told({ message }), { text: message })} />);
    const quiet = must(own(view)?.querySelector('[data-held-back]'), 'the quiet line');
    expect(quiet.textContent).toBe('&F1 could not go on by itself: one question is open.');
    expect(own(view)?.textContent).toContain('You approved the design of &F1');
    expect(own(view)?.textContent).not.toContain('Settle that');
    await view.unmount();
  });

  it('any other line Ferretry worded for them is Ferretry’s: a quiet line, no bubble', async () => {
    const send = told({ message: 'The task &F1 waits for its merge.' });
    for (const entry of [travelling(send), landed(send, { text: send.message })]) {
      const view = await mount(<TranscriptRow entry={entry} />);
      expect(own(view)).toBeNull();
      expect(view.container.querySelector('[data-ferretry-message="Agenda"]')?.textContent).toContain(send.message);
      await view.unmount();
    }
  });

  it('the same sentence typed by the person stays as they typed it', async () => {
    const view = await mount(<TranscriptRow entry={landed(record({ message: YES }), { text: YES })} />);
    expect(bubbleOf(view).textContent).toContain('The owner approved the spec of');
    await view.unmount();
  });
});
