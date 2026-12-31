/**
 * A LETTER IS DRAWN BY THE SAME READER AS AN ANSWER. A message another ferret sent, one this ferret sent, and a long one that came through a
 * file are Durian Markdown: their parts are drawn, never shown as the code they are written with. The shell's plain Markdown drew them before.
 */
import { describe, expect, it } from 'bun:test';
import { interact, mount, must, settleUntil } from '@ferretry/app/testing';
import { type HandoffDocument, turnFileInstruction } from '@ferretry/core-mailbox/contract';
import type { ReactNode } from 'react';
import { type HandoffSource, HandoffSourceProvider } from '../../../../app/chat/handoff-message.tsx';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
import { TranscriptRow } from '../../../../app/chat/transcript-row.tsx';
import { daemonConnection } from '../../../../app/composer/seam.ts';
import { withDurianReader } from '../../../support/durian-reader.tsx';

const FENCE = '`'.repeat(3);
const LETTER = [
  'The beds are **wet**.',
  [`${FENCE}terminal`, '$ water roses', 'done', FENCE].join('\n'),
  [`${FENCE}filetree`, 'shed/', '  hose.ts', FENCE].join('\n'),
].join('\n\n');
const AT = Date.UTC(2026, 9, 18, 2, 45, 0);

const RECEIVED: TranscriptEntry = {
  id: 'p1',
  kind: 'user',
  text: LETTER,
  at: AT,
  peer: { name: 'torrey', kind: 'message' },
} as TranscriptEntry;

const SENT: TranscriptEntry = {
  id: 'sent:k1',
  kind: 'tool',
  text: 'sent to tanna',
  at: AT,
  tools: [{ key: 'k1', use: { name: 'Bash', input: { command: 'fy send tanna' } }, result: { text: 'delivered' } }],
  sent: { to: 'tanna', body: LETTER, ask: false, state: 'delivered' },
} as TranscriptEntry;

const PATH = '/home/me/.ferretry/state/sessions/s1/turns/turn-008.md';
const BY_FILE: TranscriptEntry = {
  id: 'u1',
  kind: 'user',
  text: turnFileInstruction(PATH),
  label: 'You',
  at: AT,
  handoff: { kind: 'turn', name: 'turn-008', turn: 8, path: PATH },
} as TranscriptEntry;

const FILE: HandoffDocument = { name: 'turn-008', message: LETTER, attachments: [] };
const source: HandoffSource = { daemon: daemonConnection('letters'), sessionId: 's1', read: async () => FILE };

const drawn = async (row: ReactNode): Promise<{ readonly box: HTMLElement; readonly end: () => Promise<void> }> => {
  const view = await mount(withDurianReader(<HandoffSourceProvider source={source}>{row}</HandoffSourceProvider>));
  for (let turn = 0; turn < 6; turn += 1) await interact(() => Promise.resolve());
  return { box: view.container, end: () => view.unmount() };
};

describe('a letter in the chat', () => {
  for (const [name, entry, words] of [
    ['another ferret sent', RECEIVED, '.fy-peer-body'],
    ['this ferret sent', SENT, '.fy-sent-body'],
    ['that came through a file', BY_FILE, '.fy-handoff-text'],
  ] as const)
    it(`${name} is drawn with its parts`, async () => {
      const { box, end } = await drawn(<TranscriptRow entry={entry} />);
      await settleUntil(() => box.querySelector('.dh-doc .term') !== null, 'the terminal', interact);
      const letter = must(box.querySelector<HTMLElement>(words), 'the words');
      expect(letter.querySelectorAll('.dh-doc .term')).toHaveLength(1);
      expect(letter.querySelectorAll('.dh-doc .ft, .dh-doc .filetree, .dh-doc [role="tree"]').length).toBeGreaterThan(
        0,
      );
      expect(letter.querySelector('strong')?.textContent).toBe('wet');
      expect(letter.textContent).not.toContain(FENCE);
      await end();
    });

  for (const [name, entry, words] of [
    ['received', RECEIVED, '.fy-peer-text'],
    ['sent', SENT, '.fy-sent-text'],
  ] as const)
    it(`${name}: a press on something in it that answers for itself leaves the open letter open`, async () => {
      const text = ['**One.**', '', ':::accordion', '#### Why', 'Because.', ':::'].join('\n');
      const row = entry.sent === undefined ? { ...entry, text } : { ...entry, sent: { ...entry.sent, body: text } };
      const { box, end } = await drawn(<TranscriptRow entry={row as TranscriptEntry} />);
      await settleUntil(() => box.querySelector('.dh-doc summary') !== null, 'the row', interact);
      const letter = must(box.querySelector<HTMLElement>(words), 'the letter');
      const open = (): boolean => letter.hasAttribute('data-open');
      const press = (on: Element | null) => interact(() => must(on as HTMLElement, 'what is pressed').click());
      await press(letter.querySelector('strong'));
      expect(open()).toBe(true);
      await press(letter.querySelector('summary'));
      expect(open()).toBe(true);
      expect(letter.querySelector('details')?.open).toBe(true);
      await press(letter.querySelector('details p'));
      expect(open()).toBe(true);
      await press(letter.querySelector('strong'));
      expect(open()).toBe(false);
      await end();
    });

  it('is not lent the chat’s own door: a picture by its address stays the text it is', async () => {
    const picture = [`${FENCE}fy-render`, 'type: image', 'src: https://example.com/bed.png', FENCE].join('\n');
    const { box, end } = await drawn(<TranscriptRow entry={{ ...RECEIVED, text: picture }} />);
    expect(must(box.querySelector('.fy-peer-body .dh-doc'), 'the letter').textContent).toContain('example.com/bed.png');
    expect(box.querySelector('.fy-peer-body img')).toBeNull();
    await end();
  });
});
