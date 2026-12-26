/**
 * THE OWNER'S REPLY ON AN ITEM, DRAWN AS A CARD (Conversation's `conversation.row-body` slot). The panel gives back the chat's own words
 * for anything it does not read in full, draws one card per reply otherwise, takes the plain form's titles ONLY from the list the chat
 * already holds (it starts no read of its own), and keeps what the ferret was sent one tap away. Every text is made by the writer of it,
 * with invented words.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { agendaAnswerMessage } from '@ferretry/core-asks/contract';
import { deliveryText, readOwnerReply } from '@ferretry/core-asks/contract/v2';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import type { PanelProps } from '@ferretry/kernel/manifest';
import { ferretQuery } from '../../../app/lib/ask-find.ts';
import { OwnerReplyCards } from '../../../app/components/agenda-message.tsx';
import { createAgendaMessagePanel } from '../../../app/views/agenda-message-panel.tsx';
import { askWorld, page, row } from '../../support/app/ask-world.ts';
import { AGENDA_SCREENS, click, goTo, listRequests, mountShell, tableOf } from '../../support/app/agenda-mount.tsx';

ensureDom();

const DAEMON = 'fy_daemon_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const PLAIN = 'the chat’s own words';
let mounted: Mounted | null = null;
beforeEach(() => goTo('/'));
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

/** The panel as the chat mounts it: the ferret as subject, the row's text, the plain words as fallback. */
const draw = async (text: string, held: readonly ReturnType<typeof row>[] = []) => {
  const table = tableOf(askWorld({ '': page([...held]) }), DAEMON);
  if (held.length > 0)
    await table.runtime.store.read(table.runtime.connection.daemonId, table.runtime.client, ferretQuery('ferret-1'));
  const asked = listRequests(table);
  const Panel = createAgendaMessagePanel(table.runtime);
  const props = {
    subject: 'ferret-1',
    entry: { id: 'row-1', kind: 'user', text },
    fallback: <p data-plain>{PLAIN}</p>,
  };
  mounted = await mountShell(<Panel {...(props as unknown as PanelProps)} />, AGENDA_SCREENS as never);
  return { root: mounted.container, table, readsBefore: asked };
};
const textOf = (root: ParentNode, find: string): string | undefined =>
  root.querySelector(find)?.textContent ?? undefined;

describe('the reply card', () => {
  it('draws the plain form (“^A6 words”) as a Reply card: the item chip and the words, no raw reference', async () => {
    const { root } = await draw('^A6 Go with the blue one, please.');
    expect(root.querySelector('[data-plain]')).toBeNull();
    expect(textOf(root, '.fy-agenda-msg-kind')).toBe('Reply');
    expect(textOf(root, '.fy-agenda-msg-chip')).toContain('A6');
    expect(textOf(root, '.fy-agenda-msg-text')).toBe('Go with the blue one, please.');
  });

  it('takes the plain form’s title from the list the chat HOLDS, and reads nothing itself', async () => {
    const { root, table, readsBefore } = await draw('^A6 Blue, please.', [
      row(6, { title: 'Which colour for the teapot lid?' }),
    ]);
    expect(textOf(root, '.fy-agenda-msg-title')).toBe('Which colour for the teapot lid?');
    expect(listRequests(table)).toBe(readsBefore);
  });

  it('with the item not held, still shows the owner’s words whole and no title', async () => {
    const { root, table } = await draw('^A9 Blue, please.');
    expect(root.querySelector('.fy-agenda-msg-title')).toBeNull();
    expect(textOf(root, '.fy-agenda-msg-text')).toBe('Blue, please.');
    expect(listRequests(table)).toBe(0);
  });

  it('draws the ask’s own delivery: the item’s title, the picked option as a pill, the typed words under it', async () => {
    const text = deliveryText(
      '^A2',
      'Which colour for the teapot lid?',
      { effect: 'choose', choice: 'Blue', text: 'Matches the spout.' },
      'host',
    );
    const { root } = await draw(text);
    expect(textOf(root, '.fy-agenda-msg-kind')).toBe('Answered');
    expect(textOf(root, '.fy-agenda-msg-title')).toBe('Which colour for the teapot lid?');
    expect(textOf(root, '.fy-agenda-msg-option')).toBe('Blue');
    expect(textOf(root, '.fy-agenda-msg-text')).toBe('Matches the spout.');
  });

  it('says “Approved” for an approval and “Commit it” for that press, not the order the ferret was told', async () => {
    const approved = await draw(deliveryText('^A2', 'Ship it?', { effect: 'approve', text: 'Fine.' }, 'host'));
    expect(textOf(approved.root, '.fy-agenda-msg-kind')).toBe('Approved');
    await mounted?.unmount();
    const commit = await draw(deliveryText('^A2', 'Ship it?', { effect: 'choose', choice: 'commit-it' }, 'host'));
    expect(textOf(commit.root, '.fy-agenda-msg-option')).toBe('Commit it');
    expect(commit.root.textContent).not.toContain('nothing else there');
  });

  it('a pick with its label is a filled pill of the label; an old pick with no label is said plainly, never as a pill', async () => {
    const labelled = await draw(
      deliveryText(
        '^A2',
        'Which budget?',
        { effect: 'choose', choice: 'option-1' },
        'host',
        undefined,
        undefined,
        '500 dollars',
      ),
    );
    expect(textOf(labelled.root, '.fy-agenda-msg-option')).toBe('500 dollars');
    await mounted?.unmount();
    const old = await draw(deliveryText('^A2', 'Which budget?', { effect: 'choose', choice: 'option-1' }, 'host'));
    expect(old.root.querySelector('.fy-agenda-msg-option')).toBeNull();
    expect(textOf(old.root, '.fy-agenda-msg-note')).toBe('Picked option 1');
  });

  it('draws a board answer with its note on its own line', async () => {
    const { root } = await draw(agendaAnswerMessage({ id: 'A5', quote: 'Pick a size' }, 'Large', 'By Friday.'));
    expect(textOf(root, '.fy-agenda-msg-text')).toBe('Large');
    expect(textOf(root, '.fy-agenda-msg-note')).toBe('Note: By Friday.');
  });

  it('draws a burst as one card each, a hairline apart', async () => {
    const first = deliveryText('^A2', 'Pick a size', { effect: 'choose', choice: 'Large' }, 'host');
    const second = deliveryText('^A3', 'Ship it?', { effect: 'choose', choice: 'Yes' }, 'host');
    const { root } = await draw(`${first}\n\n${second}`);
    expect(root.querySelector('[data-agenda-message="batch"]')).not.toBeNull();
    expect([...root.querySelectorAll('.fy-agenda-msg-option')].map(each => each.textContent)).toEqual(['Large', 'Yes']);
  });

  it('keeps exactly what the ferret was sent one tap away', async () => {
    const text = '^A6 Go with the blue one.';
    const { root } = await draw(text);
    expect(root.querySelector('.fy-agenda-msg-raw')).toBeNull();
    await click(root, { text: 'Show sent text' });
    expect(textOf(root, '.fy-agenda-msg-raw')).toBe(text);
    await click(root, { text: 'Hide sent text' });
    expect(root.querySelector('.fy-agenda-msg-raw')).toBeNull();
  });

  it('copies exactly what the ferret was sent', async () => {
    const wrote: string[] = [];
    const text = '^A6 Go with the blue one.';
    const reply = readOwnerReply(text);
    if (reply === undefined) throw new Error('the reader did not read its own plain form');
    mounted = await mountShell(
      <OwnerReplyCards
        reply={reply}
        text={text}
        titleOf={() => undefined}
        write={async value => void wrote.push(value)}
      />,
      AGENDA_SCREENS as never,
    );
    await click(mounted.container, '[data-onboarding-copy="Copy the sent text"]');
    expect(wrote).toEqual([text]);
  });
});

describe('what stays the chat’s own words', () => {
  it.each([
    ['plain words', 'Thanks, that works.'],
    ['a reference in the middle', 'I think ^A6 was fine'],
    [
      'a lead’s act, never the owner’s',
      deliveryText('^A2', 'Pick a size', { effect: 'choose', choice: 'Large' }, 'lead-1'),
    ],
    ['a spoken turn', '(voice) ^A6 blue please'],
  ])('%s', async (_name, text) => {
    const { root } = await draw(text);
    expect(textOf(root, '[data-plain]')).toBe(PLAIN);
    expect(root.querySelector('.fy-agenda-msg')).toBeNull();
  });

  it('draws nothing of its own when the chat hands it no fallback', async () => {
    const table = tableOf(askWorld({ '': page([]) }), DAEMON);
    const Panel = createAgendaMessagePanel(table.runtime);
    const props = { subject: 'ferret-1', entry: { id: 'row-1', kind: 'user', text: '^A6 hi' } };
    mounted = await mountShell(<Panel {...(props as unknown as PanelProps)} />, AGENDA_SCREENS as never);
    expect(mounted.container.innerHTML).toBe('');
  });
});
