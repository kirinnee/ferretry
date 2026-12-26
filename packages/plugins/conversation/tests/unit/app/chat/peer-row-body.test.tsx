/**
 * A FERRET'S WORDS ARE NEVER OFFERED TO THE SLOT THAT DRAWS WHAT THE OWNER SAID. `conversation.row-body` stands in for the words of the owner's
 * own message (Agenda draws a pick or a reply on an item as a card there), so a long message of ANOTHER ferret, which reaches the chat through a
 * file, must stay plain Markdown, whatever it begins with. Three places draw a ferret's file message (several in one file, one by its banner,
 * one known only from the send record); the owner's own file message goes to the slot.
 */
import { describe, expect, it } from 'bun:test';
import { PanelReplace } from '@ferretry/app';
import { ensureDom, render, runAsync } from '@ferretry/app/testing';
import { combinedDelivery, type HandoffDocument, turnFileInstruction } from '@ferretry/core-mailbox/contract';
import { CONVERSATION_ROW_BODY_SLOT } from '../../../../contract/index.ts';
import { type HandoffSource, HandoffSourceProvider } from '../../../../app/chat/handoff-message.tsx';
import { RowSlotProvider } from '../../../../app/chat/row-slots.tsx';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
import { TranscriptRow } from '../../../../app/chat/transcript-row.tsx';
import { daemonConnection } from '../../../../app/composer/seam.ts';

ensureDom();

const POINTER = turnFileInstruction('/home/kirin/.ferretry/state/sessions/s1/turns/turn-008.md');
/** The two openings that would read as the owner's own: the ask's delivery text and the plain "^A6" form. */
const OPENINGS = ['The owner answered ^A2 (Pick a size): approve\nFine.', '^A6 Go with the blue one.'];

const entry = (send?: Record<string, unknown>): TranscriptEntry =>
  ({
    id: 'u1',
    kind: 'user',
    text: POINTER,
    label: 'You',
    at: Date.UTC(2026, 9, 18, 2, 45, 0),
    handoff: {
      kind: 'turn',
      name: 'turn-008',
      turn: 8,
      path: '/home/kirin/.ferretry/state/sessions/s1/turns/turn-008.md',
    },
    ...(send === undefined ? {} : { send }),
  }) as TranscriptEntry;

const SENT = {
  sendId: 'send-8',
  acceptedAt: '2026-10-18T02:45:00.000Z',
  message: 'x',
  attachmentIds: [],
  fate: 'delivered',
  turn: 8,
};

/** How many times the row offered words to the owner's-words slot, once the file has been read. */
const offered = async (message: string, row: TranscriptEntry): Promise<number> => {
  const document: HandoffDocument = { name: 'turn-008', message, attachments: [] };
  const source: HandoffSource = {
    daemon: daemonConnection('slot-daemon'),
    sessionId: 's1',
    read: async () => document,
  };
  const view = render(
    <RowSlotProvider daemon="slot-daemon" ferret="s1">
      <HandoffSourceProvider source={source}>
        <TranscriptRow answered entry={row} />
      </HandoffSourceProvider>
    </RowSlotProvider>,
  );
  for (let turn = 0; turn < 5; turn += 1) await runAsync(async () => void (await Promise.resolve()));
  const count = view.root
    .findAllByType(PanelReplace)
    .filter(each => each.props.slot === CONVERSATION_ROW_BODY_SLOT).length;
  await runAsync(async () => view.unmount());
  return count;
};

const banner = (name: string): string =>
  `[message from ferret ${name} (session mveq0r0r-ddd75d7b) — not from the owner]\nNo reply is required.\n\n`;

describe.each(OPENINGS)("a ferret's file message that begins %j", opening => {
  it('in a file with several ferrets, is plain Markdown: nothing is offered to the slot', async () => {
    const message = combinedDelivery(
      [
        { sender: { name: 'rhett', sessionId: 's-rhett', kind: 'message', label: 'action' }, body: opening },
        { sender: { name: 'sada', sessionId: 's-sada', kind: 'message', label: 'action' }, body: 'second' },
      ],
      'fy',
    );
    expect(await offered(message, entry())).toBe(0);
  });

  it('with its banner, is plain Markdown', async () => {
    expect(await offered(`${banner('tomi')}${opening}`, entry())).toBe(0);
  });

  it('known only from the send record, is plain Markdown', async () => {
    const send = { ...SENT, from: 'mveq0r0r-ddd75d7b', fromName: 'tomi' };
    expect(await offered(opening, entry(send))).toBe(0);
  });

  it('the same words in a file of the OWNER are offered to the slot', async () => {
    expect(await offered(opening, entry(SENT))).toBe(1);
  });
});
