/**
 * THE BOARD'S OWN MESSAGE IS OFFERED FIRST TO THE SLOT THAT DRAWS WHAT THE OWNER SAID, SAYING WHO WROTE IT. Three places draw a Board message
 * (a send still on its way, one that landed, one handed over through a file); each offers the text to `conversation.row-body` with
 * `by: 'board'` and the chat's own grey line as the fallback, so a panel that reads it in full (Agenda: the "Commit it" press) draws it on the
 * owner's side through `frame`, and every other Board line stays the grey line with no bubble round it. The decision is the send's own record,
 * never the words; the owner's own message is offered with no `by`.
 */
import { describe, expect, it } from 'bun:test';
import { PanelReplace } from '@ferretry/app';
import { ensureDom, render, runAsync } from '@ferretry/app/testing';
import { turnFileInstruction } from '@ferretry/core-mailbox/contract';
import { CONVERSATION_ROW_BODY_SLOT } from '../../../../contract/index.ts';
import { type HandoffSource, HandoffSourceProvider } from '../../../../app/chat/handoff-message.tsx';
import { RowSlotProvider } from '../../../../app/chat/row-slots.tsx';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
import { TranscriptRow } from '../../../../app/chat/transcript-row.tsx';
import { daemonConnection } from '../../../../app/composer/seam.ts';

ensureDom();

const PRESS = 'The owner pressed "Commit it" on the result of &F2. Then tell the owner here what you committed.';
const SENT = {
  sendId: 'send-9',
  acceptedAt: '2026-10-18T02:45:00.000Z',
  message: 'x',
  attachmentIds: [],
  fate: 'delivered',
  turn: 9,
};
const FROM_BOARD = { ...SENT, by: { kind: 'ferretry', feature: 'Board' } };

const userRow = (text: string, send?: Record<string, unknown>): TranscriptEntry =>
  ({
    id: 'u1',
    kind: 'user',
    text,
    label: 'You',
    at: Date.UTC(2026, 9, 18, 2, 45, 0),
    ...(send === undefined ? {} : { send }),
  }) as TranscriptEntry;

const offeredTo = (view: ReturnType<typeof render>) =>
  view.root.findAllByType(PanelReplace).filter(each => each.props.slot === CONVERSATION_ROW_BODY_SLOT);

const inChat = (row: TranscriptEntry, source?: HandoffSource) => (
  <RowSlotProvider daemon="slot-daemon" ferret="s1">
    {source === undefined ? (
      <TranscriptRow answered entry={row} />
    ) : (
      <HandoffSourceProvider source={source}>
        <TranscriptRow answered entry={row} />
      </HandoffSourceProvider>
    )}
  </RowSlotProvider>
);

describe('a message the Board wrote', () => {
  it('landed: offered with by "board" and the grey line as fallback; with no panel the grey line is all there is', async () => {
    const view = render(inChat(userRow(PRESS, FROM_BOARD)));
    const slots = offeredTo(view);
    expect(slots).toHaveLength(1);
    expect(slots[0]?.props.props).toMatchObject({ by: 'board', entry: { text: PRESS } });
    expect(typeof slots[0]?.props.props.frame).toBe('function');
    expect(view.root.findAll(node => node.props['data-board-nudge'] !== undefined)).not.toHaveLength(0);
    expect(view.root.findAll(node => node.props['data-board-press'] !== undefined)).toHaveLength(0);
    await runAsync(async () => view.unmount());
  });

  it('on its way (a send in the ledger): offered the same way, as a send still on its way', async () => {
    const view = render(
      inChat({
        id: 'l1',
        kind: 'ledger',
        text: '',
        label: 'You',
        at: Date.UTC(2026, 9, 18, 2, 45, 0),
        ledger: { ...FROM_BOARD, message: PRESS, fate: 'queued' },
      } as unknown as TranscriptEntry),
    );
    const slots = offeredTo(view);
    expect(slots).toHaveLength(1);
    expect(slots[0]?.props.props).toMatchObject({ by: 'board', onItsWay: true });
    await runAsync(async () => view.unmount());
  });

  it('handed over through a file: the file’s words are offered, by "board"', async () => {
    const source: HandoffSource = {
      daemon: daemonConnection('slot-daemon'),
      sessionId: 's1',
      read: async () => ({ name: 'turn-009', message: PRESS, attachments: [] }),
    };
    const pointer = turnFileInstruction('/home/kirin/.ferretry/state/sessions/s1/turns/turn-009.md');
    const row = {
      ...userRow(pointer, FROM_BOARD),
      handoff: {
        kind: 'turn',
        name: 'turn-009',
        turn: 9,
        path: '/home/kirin/.ferretry/state/sessions/s1/turns/turn-009.md',
      },
    } as TranscriptEntry;
    const view = render(inChat(row, source));
    for (let turn = 0; turn < 5; turn += 1) await runAsync(async () => void (await Promise.resolve()));
    const slots = offeredTo(view);
    expect(slots).toHaveLength(1);
    expect(slots[0]?.props.props).toMatchObject({ by: 'board', entry: { text: PRESS } });
    await runAsync(async () => view.unmount());
  });

  it('the frame the chat gives draws the owner’s side of the chat around a body: an article of the owner, the body in it', async () => {
    const view = render(inChat(userRow(PRESS, FROM_BOARD)));
    const frame = offeredTo(view)[0]?.props.props.frame as (body: unknown) => unknown;
    const framed = render(<>{frame(<b data-body="">card</b>) as never}</>);
    const article = framed.root.findAll(node => node.props['data-board-press'] !== undefined)[0];
    expect(article?.props.className).toContain('fy-message-user');
    expect(framed.root.findAll(node => node.props['data-body'] !== undefined)).not.toHaveLength(0);
    // the time stands on the owner's side, like the neighbours' (with no send record it draws only the clock)
    expect(framed.root.findAll(node => node.props['data-message-footer'] !== undefined)[0]?.props['data-side']).toBe(
      'own',
    );
    await runAsync(async () => framed.unmount());
    await runAsync(async () => view.unmount());
  });

  it('the owner’s own message that says the same words is offered with no "by": never read as the Board’s', async () => {
    const view = render(inChat(userRow(PRESS)));
    const slots = offeredTo(view);
    expect(slots).toHaveLength(1);
    expect(slots[0]?.props.props.by).toBeUndefined();
    await runAsync(async () => view.unmount());
  });
});
