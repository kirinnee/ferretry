/**
 * THE OWNER'S REPLY ON AN ITEM, DRAWN AS A CARD (Conversation's `conversation.row-body` slot). The panel gives back the chat's own words
 * for anything it does not read in full, draws one card per reply otherwise, takes the plain form's titles ONLY from the list the chat
 * already holds (it starts no read of its own), and keeps what the ferret was sent one tap away. Every text is made by the writer of it,
 * with invented words.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { agendaAnswerMessage } from '@ferretry/core-asks/contract';
import {
  aboutItemText,
  COMMIT_ORDER,
  deliveryText,
  readOwnerReply,
  type ReplyItem,
} from '@ferretry/core-asks/contract/v2';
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
const draw = async (
  text: string,
  held: readonly ReturnType<typeof row>[] = [],
  extra: Record<string, unknown> = {},
) => {
  const table = tableOf(askWorld({ '': page([...held]) }), DAEMON);
  if (held.length > 0)
    await table.runtime.store.read(table.runtime.connection.daemonId, table.runtime.client, ferretQuery('ferret-1'));
  const asked = listRequests(table);
  const Panel = createAgendaMessagePanel(table.runtime);
  const props = {
    subject: 'ferret-1',
    entry: { id: 'row-1', kind: 'user', text },
    fallback: <p data-plain>{PLAIN}</p>,
    ...extra,
  };
  mounted = await mountShell(<Panel {...(props as unknown as PanelProps)} />, AGENDA_SCREENS as never);
  return { root: mounted.container, table, readsBefore: asked };
};
const textOf = (root: ParentNode, find: string): string | undefined =>
  root.querySelector(find)?.textContent ?? undefined;

/** The row the chat gives for a Board message: a function that wraps the body a panel drew in the owner's side of the chat. */
const FRAME = { by: 'board', frame: (body: unknown) => <article data-framed="">{body as never}</article> };
const PRESS = `The owner pressed "Commit it" on the result of &F2 and wrote: Only the outside, please.. ${COMMIT_ORDER} Then tell the owner here what you committed.`;

describe('the Board’s press, drawn through the row the chat gave', () => {
  it('draws the "Commit it" press as a card in that frame: the task chip, the press as a pill, the owner’s own words', async () => {
    const { root } = await draw(PRESS, [], FRAME);
    expect(root.querySelector('[data-plain]')).toBeNull();
    expect(root.querySelector('[data-framed] .fy-agenda-msg')).not.toBeNull();
    expect(textOf(root, '.fy-agenda-msg-chip')).toContain('F2');
    expect(textOf(root, '.fy-agenda-msg-option')).toBe('Commit it');
    expect(textOf(root, '.fy-agenda-msg-text')).toBe('Only the outside, please.');
    // the standing order the ferret was told is not the owner's: it is one tap away, never in the card's words
    expect(root.querySelector('.fy-agenda-msg-text')?.textContent).not.toContain('Then tell');
  });

  it('every other Board line stays the chat’s grey line: a takeover, a changed commit, one that begins like an item reply', async () => {
    for (const text of [
      'The owner asked you to take over &F2 and keep going.',
      'The owner wanted to accept &F2, but its commits changed. Look again.',
      '^A12 Go with the blue one, please.',
      `The owner answered ^A2 (Which colour?): approve`,
    ]) {
      const { root } = await draw(text, [], FRAME);
      expect([text, root.querySelector('[data-plain]') !== null, root.querySelector('[data-framed]') === null]).toEqual(
        [text, true, true],
      );
      await mounted?.unmount();
    }
  });

  it('the press without its standing order behind it is not the Board’s press: the grey line', async () => {
    const { root } = await draw('The owner pressed "Commit it" on the result of &F2. Then commit.', [], FRAME);
    expect(root.querySelector('[data-plain]')).not.toBeNull();
  });

  it('without the frame the chat gave, nothing is drawn: the grey line', async () => {
    const { root } = await draw(PRESS, [], { by: 'board' });
    expect(root.querySelector('[data-plain]')).not.toBeNull();
    expect(root.querySelector('.fy-agenda-msg')).toBeNull();
  });

  it('the owner’s own message that says the same words is the words it is: only a Board message is read as the press', async () => {
    const { root } = await draw(PRESS);
    expect(root.querySelector('[data-plain]')).not.toBeNull();
    expect(root.querySelector('.fy-agenda-msg')).toBeNull();
  });
});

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

  it('is ONE row: what, the title and the number, with no sent-text bar or copy key at rest', async () => {
    const { root } = await draw(
      deliveryText(
        '^A2',
        'Which colour for the teapot lid?',
        { effect: 'choose', choice: 'Blue', text: 'Matches the spout.' },
        'host',
      ),
    );
    const row = root.querySelector('.fy-agenda-msg-row');
    expect(row).not.toBeNull();
    expect(row?.querySelector('.fy-agenda-msg-option')?.textContent).toBe('Blue');
    expect(row?.querySelector('.fy-agenda-msg-title')?.textContent).toBe('Which colour for the teapot lid?');
    expect(row?.querySelector('.fy-agenda-msg-chip')?.textContent).toContain('A2');
    expect(root.querySelector('.fy-agenda-msg-raw-bar')).toBeNull();
    expect(root.querySelector('[data-onboarding-copy="Copy the sent text"]')).toBeNull();
    expect(textOf(root, '.fy-agenda-msg-text')).toBe('Matches the spout.');
  });

  it('a press on the card opens what was sent with its copy key; a second press closes it', async () => {
    const text = '^A6 Go with the blue one.';
    const { root } = await draw(text);
    await click(root, '.fy-agenda-msg-row');
    expect(textOf(root, '.fy-agenda-msg-raw')).toBe(text);
    expect(root.querySelector('[data-onboarding-copy="Copy the sent text"]')).not.toBeNull();
    await click(root, '.fy-agenda-msg-row');
    expect(root.querySelector('.fy-agenda-msg-raw')).toBeNull();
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
    await click(mounted.container, { text: 'Show sent text' });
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

/** The ids a daemon makes of a list of labels (the label's slug cut at 36, `-2` after a collision, `option-N` with no letters): the reader only drops a bracket that is such an id. */
const idsOf = (labels: readonly string[]): string[] => {
  const taken = new Set<string>();
  return labels.map((label, index) => {
    let base = label
      .toLowerCase()
      .normalize('NFKD')
      .replaceAll(/[^a-z0-9]+/gu, '-')
      .replaceAll(/^-+|-+$/gu, '')
      .slice(0, 36);
    if (!/^[a-z]/u.test(base)) base = `option-${index + 1}`;
    let id = base;
    for (let n = 2; taken.has(id); n += 1) id = `${base}-${n}`;
    taken.add(id);
    return id;
  });
};

/** An item as the person read it: one question with these labels (their ids are the ones a daemon makes). */
const itemOf = (labels: readonly string[], question = 'Which bed shall I water first?'): ReplyItem => ({
  id: 'A5',
  title: 'Which bed first',
  questions: [{ question, choices: labels.map((label, at) => ({ id: idsOf(labels)[at] as string, label })) }],
});
/** The id an item gave one of its choices. */
const idOf = (item: ReplyItem, label: string): string =>
  item.questions[0]?.choices.find(choice => choice.label === label)?.id ?? label;
const BEDS = ['Roses', 'Ferns', 'Both, half a can each', 'Neither'] as const;
const NINE = ['Roses', 'Ferns', 'Tulips', 'Herbs', 'Front row', 'Back row', 'Both beds', 'Neither', 'Later'] as const;
const picked = (item: ReplyItem, choice: string, words?: string): string =>
  deliveryText(
    '^A5',
    'Which bed first',
    { effect: 'choose', choice: idOf(item, choice), ...(words === undefined ? {} : { text: words }) },
    'host',
    undefined,
    undefined,
    choice,
    item,
  );
const lines = (root: ParentNode): string[] =>
  [...root.querySelectorAll('.fy-agenda-msg-choices > li')].map(
    each => each.textContent?.replace(/\s+/gu, ' ').trim() ?? '',
  );

describe('the reply card holds the item: the question, the choices and what was pressed', () => {
  it('a pick with words: the words are the loudest, the question small, every choice a plain line, the pressed one named in words', async () => {
    const { root } = await draw(picked(itemOf(BEDS), 'Ferns', 'but only the front row'));
    expect(textOf(root, '.fy-agenda-msg-option')).toBe('Ferns');
    expect(textOf(root, '.fy-agenda-msg-text')).toBe('but only the front row');
    expect(textOf(root, '.fy-agenda-msg-question')).toBe('Which bed shall I water first?');
    expect(lines(root)).toEqual(['Roses', 'Ferns Picked', 'Both, half a can each', 'Neither']);
    expect(root.querySelector('li[data-picked] .fy-agenda-msg-picked')?.textContent).toContain('Picked');
    // no choice is a control: nothing to press among them, and no fold on four short ones
    expect(root.querySelector('.fy-agenda-msg-choices button, .fy-agenda-msg-choices [role]')).toBeNull();
    expect(root.querySelector('.fy-agenda-msg-more')).toBeNull();
    expect(root.querySelector('.fy-agenda-msg-nothing')).toBeNull();
  });

  it('words alone: the question and the choices are shown, none is marked picked, and nothing is said as answered', async () => {
    const { root } = await draw(
      deliveryText(
        '^A5',
        'Which bed first',
        { effect: 'clarify', text: 'Only the front row.' },
        'host',
        undefined,
        undefined,
        undefined,
        itemOf(BEDS),
      ),
    );
    expect(textOf(root, '.fy-agenda-msg-text')).toBe('Only the front row.');
    expect(lines(root)).toEqual([...BEDS]);
    expect(root.querySelector('[data-picked]')).toBeNull();
    expect(root.textContent).not.toContain('Picked');
  });

  it('words that answer nothing say "Wrote about" on top, never "Answered"; words that answered keep their own label', async () => {
    const wrote = await draw(aboutItemText(itemOf(BEDS), 'Only the front row.'));
    expect(textOf(wrote.root, '.fy-agenda-msg-kind')).toBe('Wrote about');
    await mounted?.unmount();
    const answered = await draw(picked(itemOf(BEDS), 'Ferns'));
    expect(textOf(answered.root, '.fy-agenda-msg-kind')).toBe('Answered');
    expect(answered.root.textContent).not.toContain('Wrote about');
  });

  it('the second half of the line ("only a press on the item counts") is said only when the reader kept needsPress', async () => {
    const part = {
      kind: 're',
      items: [{ id: 'A5', title: 'Which bed first' }],
      words: 'Only the front row.',
      nothingAnswered: true,
    } as const;
    const show = async (reply: unknown) => {
      mounted = await mountShell(
        <OwnerReplyCards reply={reply as never} text="sent text" titleOf={() => undefined} />,
        AGENDA_SCREENS as never,
      );
      return mounted.container;
    };
    const without = await show({ parts: [part] });
    expect(textOf(without, '.fy-agenda-msg-nothing')).toBe('Nothing was answered.');
    await mounted?.unmount();
    const withPress = await show({ parts: [{ ...part, needsPress: true }] });
    expect(textOf(withPress, '.fy-agenda-msg-nothing')).toBe('Nothing was answered: only a press on the item counts.');
  });

  it('words about something only a press can allow: one small line says that nothing was answered', async () => {
    const text = aboutItemText(itemOf(['Allow', 'Not now'], 'May I run the script?'), 'Yes, the front row.', {
      needsPress: true,
    });
    const { root } = await draw(text);
    expect(textOf(root, '.fy-agenda-msg-text')).toBe('Yes, the front row.');
    expect(textOf(root, '.fy-agenda-msg-nothing')).toBe('Nothing was answered: only a press on the item counts.');
    expect(lines(root)).toEqual(['Allow', 'Not now']);
  });

  it('over six choices the card holds the pressed one and says "and 8 more"; one press shows all, a second folds them again', async () => {
    const { root } = await draw(picked(itemOf(NINE), 'Herbs'));
    expect(lines(root)).toEqual(['Herbs Picked']);
    const more = root.querySelector<HTMLButtonElement>('.fy-agenda-msg-more') as HTMLButtonElement;
    expect(more.textContent).toBe('and 8 more');
    expect(more.getAttribute('aria-expanded')).toBe('false');
    await click(root, { text: 'and 8 more' });
    expect(lines(root)).toEqual(NINE.map(label => (label === 'Herbs' ? 'Herbs Picked' : label)));
    expect(root.querySelector('.fy-agenda-msg-more')?.textContent).toBe('Show fewer');
    expect(root.querySelector('.fy-agenda-msg-more')?.getAttribute('aria-expanded')).toBe('true');
    await click(root, { text: 'Show fewer' });
    expect(lines(root)).toEqual(['Herbs Picked']);
  });

  it('over six choices with nothing pressed: the first ones and "and 6 more"', async () => {
    const { root } = await draw(
      deliveryText(
        '^A5',
        'Which bed first',
        { effect: 'clarify', text: 'Whichever is driest.' },
        'host',
        undefined,
        undefined,
        undefined,
        itemOf(NINE),
      ),
    );
    expect(lines(root)).toEqual(['Roses', 'Ferns', 'Tulips']);
    expect(textOf(root, '.fy-agenda-msg-more')).toBe('and 6 more');
  });

  it('six short choices are not folded; one long choice among few is', async () => {
    const six = await draw(picked(itemOf(NINE.slice(0, 6)), 'Ferns'));
    expect(lines(six.root)).toHaveLength(6);
    expect(six.root.querySelector('.fy-agenda-msg-more')).toBeNull();
    await mounted?.unmount();
    const long = 'Water the ferns first, then the roses, at dusk';
    const folded = await draw(picked(itemOf([long, 'Leave it', 'Not today']), 'Leave it'));
    expect(lines(folded.root)).toEqual(['Leave it Picked']);
    expect(textOf(folded.root, '.fy-agenda-msg-more')).toBe('and 2 more');
  });

  it('the fold is a real button, so the keyboard reaches it, and pressing it does not open the sent text', async () => {
    const { root } = await draw(picked(itemOf(NINE), 'Ferns'));
    const more = root.querySelector('.fy-agenda-msg-more') as HTMLElement;
    expect(more.tagName).toBe('BUTTON');
    expect(more.getAttribute('type')).toBe('button');
    await click(root, '.fy-agenda-msg-more');
    expect(root.querySelector('.fy-agenda-msg-raw')).toBeNull();
  });

  it('the press keeps the focus on the SAME button, and a second press folds the list again', async () => {
    const { root } = await draw(picked(itemOf(NINE), 'Ferns'));
    const before = root.querySelector('.fy-agenda-msg-more') as HTMLButtonElement;
    before.focus();
    expect(document.activeElement).toBe(before);
    await click(root, '.fy-agenda-msg-more');
    const after = root.querySelector('.fy-agenda-msg-more') as HTMLButtonElement;
    expect(after).toBe(before);
    expect(document.activeElement).toBe(before);
    expect(after.textContent).toBe('Show fewer');
    await click(root, '.fy-agenda-msg-more');
    expect(root.querySelector('.fy-agenda-msg-more')).toBe(before);
    expect(before.textContent).toBe('and 8 more');
    expect(before.getAttribute('aria-expanded')).toBe('false');
  });

  it('one long choice that is the only one has nothing to fold: no "and 0 more"', async () => {
    const long = 'Water the ferns first, then the roses, at dusk';
    const { root } = await draw(picked(itemOf([long]), long));
    expect(lines(root)).toEqual([`${long} Picked`]);
    expect(root.querySelector('.fy-agenda-msg-more')).toBeNull();
  });

  it('a list the text itself cut off ("and 3 more") says so, folded or shown', async () => {
    const many = Array.from({ length: 15 }, (_, at) => `Bed number ${at + 1}`);
    const { root } = await draw(picked(itemOf(many), 'Bed number 2'));
    const folded = textOf(root, '.fy-agenda-msg-more') ?? '';
    expect(folded).toMatch(/^and \d+ more$/u);
    await click(root, '.fy-agenda-msg-more');
    expect(lines(root).length).toBeLessThan(15);
    expect(textOf(root, '.fy-agenda-msg-more-note')).toMatch(/^and \d+ more$/u);
  });

  it('a form with several questions draws each question with its own choices', async () => {
    const item: ReplyItem = {
      id: 'A7',
      title: 'Plan the planting',
      questions: [
        {
          question: 'Which bed?',
          choices: [
            { id: 'roses', label: 'Roses' },
            { id: 'ferns', label: 'Ferns' },
          ],
        },
        {
          question: 'When shall I start?',
          choices: [
            { id: 'today', label: 'Today' },
            { id: 'frost', label: 'After the frost' },
          ],
        },
      ],
    };
    const text = deliveryText(
      '^A7',
      'Plan the planting',
      { effect: 'done', values: { bed: 'Ferns', when: 'After the frost' } },
      'host',
      [
        { id: 'bed', type: 'one', label: 'Which bed?', name: 'Bed', options: [{ label: 'Roses' }, { label: 'Ferns' }] },
        {
          id: 'when',
          type: 'one',
          label: 'When shall I start?',
          name: 'When',
          options: [{ label: 'Today' }, { label: 'After the frost' }],
        },
      ] as never,
      undefined,
      undefined,
      item,
    );
    const { root } = await draw(text);
    expect([...root.querySelectorAll('.fy-agenda-msg-question')].map(each => each.textContent)).toEqual([
      'Which bed?',
      'When shall I start?',
    ]);
    expect(root.querySelectorAll('[data-asked]')).toHaveLength(2);
  });

  it('a burst of replies draws the question and choices of each one under its own reply', async () => {
    const second: ReplyItem = {
      id: 'A8',
      title: 'Path colour',
      questions: [
        {
          question: 'Which colour?',
          choices: [
            { id: 'grey', label: 'Grey' },
            { id: 'sand', label: 'Sand' },
          ],
        },
      ],
    };
    const text = [
      picked(itemOf(BEDS), 'Ferns'),
      deliveryText(
        '^A8',
        'Path colour',
        { effect: 'choose', choice: 'grey' },
        'host',
        undefined,
        undefined,
        'Grey',
        second,
      ),
    ].join('\n\n');
    const { root } = await draw(text);
    const parts = [...root.querySelectorAll('.fy-agenda-msg-part')];
    expect(parts).toHaveLength(2);
    expect(parts.map(part => part.querySelector('.fy-agenda-msg-question')?.textContent)).toEqual([
      'Which bed shall I water first?',
      'Which colour?',
    ]);
    expect(parts[1]?.querySelector('li[data-picked]')?.textContent).toContain('Grey');
  });

  it('a message with no question and no choices is drawn exactly as before', async () => {
    const { root } = await draw(
      deliveryText(
        '^A5',
        'Which bed first',
        { effect: 'choose', choice: 'ferns', text: 'but only the front row' },
        'host',
        undefined,
        undefined,
        'Ferns',
      ),
    );
    expect(textOf(root, '.fy-agenda-msg-option')).toBe('Ferns');
    expect(root.querySelector('[data-asked], .fy-agenda-msg-nothing, .fy-agenda-msg-more')).toBeNull();
  });

  it('a pressed choice puts the title on a line of its own: the row says so; a reply with no pick keeps one line', async () => {
    const pressed = await draw(picked(itemOf(BEDS), 'Ferns'));
    expect(pressed.root.querySelector('.fy-agenda-msg-row')?.getAttribute('data-pill')).toBe('');
    await mounted?.unmount();
    const words = await draw(aboutItemText(itemOf(BEDS), 'Only the front row.'));
    expect(words.root.querySelector('.fy-agenda-msg-row')?.hasAttribute('data-pill')).toBe(false);
  });

  it('a long pressed label is held to two lines in the header only when the list below names it whole', async () => {
    const long = 'Water the ferns first, then the roses, at dusk';
    const named = await draw(picked(itemOf([long, 'Leave it']), long));
    expect(named.root.querySelector('.fy-agenda-msg-option')?.getAttribute('data-clamp')).toBe('');
    await mounted?.unmount();
    const alone = await draw(
      deliveryText('^A5', 'Which bed first', { effect: 'choose', choice: 'x' }, 'host', undefined, undefined, long),
    );
    expect(alone.root.querySelector('.fy-agenda-msg-option')?.hasAttribute('data-clamp')).toBe(false);
  });
});
