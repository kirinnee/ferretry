import { describe, expect, test } from 'bun:test';
import { automaticMessage, turnFileInstruction } from '@ferretry/core-mailbox/contract';
import { type Mounted, mount, must } from '@ferretry/app/testing';
import { automaticLabel } from '../../../../app/chat/automatic-source.ts';
import { type HandoffSource, HandoffSourceProvider } from '../../../../app/chat/handoff-message.tsx';
import { isOwnSend } from '../../../../app/chat/ledger-placement.ts';
import { messageEntries } from '../../../../app/chat/message-entries.ts';
import { sendBadge } from '../../../../app/chat/send-badge.ts';
import type { LedgerSendRecord } from '../../../../app/chat/send-ledger.ts';
import { TranscriptRow } from '../../../../app/chat/transcript-row.tsx';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
import { rowSlotEntry } from '../../../../app/chat/row-slots.tsx';
import { daemonConnection } from '../../../../app/composer/seam.ts';
import { inProcessReader, untilDrawn, withDurianReader } from '../../../support/durian-reader.tsx';

const READER = inProcessReader();
const WORDS = 'The **build** is green.';
const READ = 'The build is green.';
const TYPED = automaticMessage({ kind: 'script', ferret: 'nova' }, WORDS);
const AT = '2026-10-21T09:00:00.000Z';
const PATH = '/srv/sessions/s1/turns/turn-009.md';

const user = (text: string, extra: Partial<TranscriptEntry> = {}): TranscriptEntry => ({
  id: 'r1',
  kind: 'user',
  text,
  at: Date.parse(AT),
  ...extra,
});
const record = (extra: Partial<LedgerSendRecord> = {}): LedgerSendRecord => ({
  sendId: 'send-1',
  acceptedAt: AT,
  message: WORDS,
  attachmentIds: [],
  fate: 'queued',
  path: 'direct',
  senderKind: 'human',
  by: { kind: 'owner', feature: 'Script', name: 'nova' },
  ...extra,
});

/** What the row says: its head, its words, and whether it is the person's own. */
const said = (view: Mounted) => {
  const row = must(view.container.querySelector<HTMLElement>('.fy-message'), 'a row');
  return {
    from: row.querySelector('[data-sender-chip]')?.textContent ?? null,
    own: row.classList.contains('fy-message-user') || row.textContent?.includes('You said') === true,
    line: row.textContent?.includes('automatic message') === true,
    words: row.textContent?.includes(READ) === true,
  };
};
const NOVA = { from: 'Automatic · script of Nova', own: false, line: false, words: true };

const draw = async (entry: TranscriptEntry, source?: HandoffSource) => {
  const row = <TranscriptRow entry={entry} onCancel={async () => true} previous={undefined} />;
  const view = await mount(
    withDurianReader(
      source === undefined ? row : <HandoffSourceProvider source={source}>{row}</HandoffSourceProvider>,
      READER,
    ),
  );
  await untilDrawn(view.container, 'strong');
  return view;
};

describe('a message nobody typed', () => {
  test('stands as the script’s in the conversation, never in the person’s bubble, and its line is not shown', async () => {
    const [entry] = messageEntries(user(TYPED));
    const view = await draw(must(entry, 'the row'));
    expect(said(view)).toEqual(NOVA);
    expect(rowSlotEntry(must(entry, 'the row'))?.peer).toBe(true);
    await view.unmount();
  });

  test('reads the same while it is on its way, by its record alone, and can be called back', async () => {
    const view = await draw({
      id: 'send:send-1',
      kind: 'ledger',
      text: WORDS,
      ledger: record(),
      placement: 'chronological',
    });
    expect(said(view)).toEqual(NOVA);
    expect(isOwnSend(record())).toBe(false);
    expect(isOwnSend(record({ by: { kind: 'owner' } }))).toBe(true);
    await view.unmount();
  });

  test('reads the same when it travelled as a file', async () => {
    const source: HandoffSource = {
      daemon: daemonConnection('automatic-daemon'),
      sessionId: 's1',
      read: async () => ({ message: TYPED, attachments: [] }) as never,
    };
    const [entry] = messageEntries(user(turnFileInstruction(PATH)));
    const view = await draw(must(entry, 'the row'), source);
    expect(said(view)).toEqual(NOVA);
    await view.unmount();
  });

  test('a message with no record and no such line stays the person’s', async () => {
    const [entry] = messageEntries(user(WORDS));
    const view = await draw(must(entry, 'the row'));
    expect(said(view)).toMatchObject({ from: null, own: true });
    await view.unmount();
  });
});

test('once read, only the person’s own message is called a message from them', () => {
  const read = (extra: Partial<LedgerSendRecord>): string =>
    sendBadge(record({ fate: 'delivered', queue: { state: 'read', stateAt: AT, revision: 1 }, ...extra })).detail;
  expect(read({ by: { kind: 'owner' } })).toContain('a message from you');
  expect(read({})).not.toContain('from you');
  expect(read({ by: { kind: 'ferret' }, from: 'wren-1', senderKind: 'agent' })).not.toContain('from you');
});

test('each source has its own plain name', () => {
  expect(automaticLabel({ kind: 'computer' })).toBe('Automatic · script on this computer');
  expect(automaticLabel({ kind: 'ferretry' })).toBe('Automatic · Ferretry');
  expect(automaticLabel({ kind: 'ferretry', part: 'Board' })).toBe('Automatic · Ferretry (Board)');
});
