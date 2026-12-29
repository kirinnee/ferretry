/**
 * "YOUR ANSWER", the first card of a closed item: the name and the time, the question, a program's facts word for word, then the answer; whether it
 * was answered comes from the record, not from the number of words. Made-up words only.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { viewerMoment } from '@ferretry/app';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import { YourAnswer } from '../../../app/features/agenda/your-answer.tsx';
import { mountShell } from '../../support/app/agenda-mount.tsx';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const AT = '2026-12-26T20:00:00.000Z';
const round = (action: unknown, answer?: unknown, page?: unknown) =>
  ({
    id: 'A9',
    action,
    page,
    agenda: {
      rounds: [{ action, after: 'x', ...(answer === undefined ? {} : { reply: { at: AT, by: 'owner', answer } }) }],
    },
  }) as never;

const CHOICE = {
  type: 'choice',
  options: [
    { id: 'merge', label: 'Merge it' },
    { id: 'wait', label: 'Not now' },
  ],
  recommended: 'merge',
  why: 'Green.',
};

const draw = async (props: Partial<Parameters<typeof YourAnswer>[0]> & { round?: unknown }) => {
  mounted = await mountShell(
    <YourAnswer facts={undefined} lead="You answered" question="Which day?" round={undefined} {...(props as object)} />,
  );
  return mounted.container.querySelector('[data-ask-part="yours"]') as HTMLElement;
};
const lines = (card: HTMLElement): string[] =>
  [...card.querySelectorAll('[data-ask-given-line]')].map(each => each.textContent ?? '');

describe('the card "Your answer"', () => {
  it('holds the question, the program’s facts word for word, the answer by its label, and the time on the reader’s own clock', async () => {
    const card = await draw({
      facts: 'Merge pull request 41 of kirinnee/garden into main',
      question: 'Merge it?',
      round: round(CHOICE, { effect: 'choose', choice: 'merge' }),
    });
    expect(card.querySelector('h2')?.textContent).toBe('Your answer');
    expect(card.querySelector('[data-ask-part="needed"]')?.textContent).toContain('Merge it?');
    expect(card.querySelector('[data-ask-facts]')?.textContent).toContain(
      'pull request 41 of kirinnee/garden into main',
    );
    expect(lines(card)).toEqual(['Merge it']);
    expect(card.querySelector('time')?.textContent).toBe(viewerMoment(AT));
  });

  it('a pressed Got it with no words is an answer: "You answered: Got it", never "Closed without an answer"', async () => {
    const card = await draw({ round: round({ type: 'got-it' }, { effect: 'done' }) });
    expect(card.querySelector('h2')?.textContent).toBe('Your answer');
    expect(lines(card)).toEqual(['Got it']);
  });

  it('Got it with words says the words; a finished to-do says Done', async () => {
    const withWords = await draw({ round: round({ type: 'got-it' }, { effect: 'done', text: 'Seen, thanks' }) });
    expect(lines(withWords)).toEqual(['Seen, thanks']);
    await mounted?.unmount();
    const todo = await draw({ round: round({ type: 'got-it' }, { effect: 'done' }, { type: 'todo' }) });
    expect(lines(todo)).toEqual(['Done']);
  });

  it('a form answered with two fields and words keeps all three; words alone are the answer; the lead is said once', async () => {
    const form = {
      type: 'form',
      fields: [
        { id: 'colour', type: 'text', label: 'Which colour?' },
        { id: 'size', type: 'text', label: 'Which size?' },
      ],
    };
    const all = await draw({
      round: round(form, { effect: 'done', values: { colour: 'Plum', size: 'Large' }, text: 'Thanks for asking' }),
    });
    expect(lines(all)).toEqual(['Which colour?Plum', 'Which size?Large', 'Thanks for asking']);
    expect(all.textContent).not.toContain('You answered');
    expect(all.querySelector('[data-form-words]')?.textContent).toBe('Thanks for asking');
    await mounted?.unmount();
    const only = await draw({ round: round(form, { effect: 'done', text: 'Just words' }) });
    expect(only.querySelector('h2')?.textContent).toBe('Your answer');
    expect(lines(only)).toEqual(['Just words']);
  });

  it('is "Closed without an answer" with no reply, or put away as not needed, and keeps the question', async () => {
    const none = await draw({ question: 'Pick a day.', round: round(CHOICE) });
    expect(none.querySelector('h2')?.textContent).toBe('Closed without an answer');
    expect(none.textContent).toContain('Pick a day.');
    expect(lines(none)).toEqual([]);
    await mounted?.unmount();
    const away = await draw({ round: round(CHOICE, { effect: 'dismiss' }) });
    expect(away.querySelector('h2')?.textContent).toBe('Closed without an answer');
  });

  it('a plain item draws the same card from the whole ask: a permission says Yes, a merge says No', async () => {
    const yes = await draw({
      ask: { id: 'A1', answer: { effect: 'approve' }, closedAt: AT, answeredBy: 'host' } as never,
      facts: 'git push origin release/5.0 in /work/garden',
    });
    expect(lines(yes)).toEqual(['Yes']);
    expect(yes.querySelector('[data-ask-facts]')?.textContent).toContain('git push origin release/5.0');
    await mounted?.unmount();
    const no = await draw({ ask: { id: 'A2', answer: { effect: 'reject' }, closedAt: AT } as never });
    expect(lines(no)).toEqual(['No']);
  });

  it('where a lead answered for the owner the name is "The answer", with the lead line as it is', async () => {
    const card = await draw({ lead: 'Answered by Nova', round: round(CHOICE, { effect: 'choose', choice: 'wait' }) });
    expect(card.querySelector('h2')?.textContent).toBe('The answer');
    expect(lines(card)).toEqual(['Not now']);
    expect(card.querySelector('.fy-your-answer__who')?.textContent).toBe('Answered by Nova');
  });
});

describe('a verdict with a note', () => {
  it('says Yes or No first and the note under it, never only the note', async () => {
    const yes = await draw({
      ask: { id: 'A1', answer: { effect: 'approve', text: 'just this once' }, closedAt: AT } as never,
    });
    expect(lines(yes)).toEqual(['Yes', 'just this once']);
    await mounted?.unmount();
    const no = await draw({
      ask: { id: 'A2', answer: { effect: 'reject', text: 'not today' }, closedAt: AT } as never,
    });
    expect(lines(no)).toEqual(['No', 'not today']);
    await mounted?.unmount();
    const done = await draw({ ask: { id: 'A3', answer: { effect: 'done' }, closedAt: AT } as never });
    expect(lines(done)).toEqual(['Done']);
  });
});

describe('an outcome the owner caused elsewhere', () => {
  it('names the outcome (Approved, Changes asked, Not now, Refused), for a plain item and for a round, never "Closed without an answer"', async () => {
    for (const [reason, word] of [
      ['approved', 'Approved'],
      ['changes-asked', 'Changes asked'],
      ['not-now', 'Not now'],
      ['refused', 'Refused'],
    ] as const) {
      const plain = await draw({ ask: { id: 'A1', closeReason: reason } as never, closeReason: reason });
      expect(plain.querySelector('h2')?.textContent).toBe(word);
      await mounted?.unmount();
      const withRound = await draw({
        round: { ...(round(CHOICE) as object), closedAs: 'dismissed' } as never,
        closeReason: reason,
      });
      expect(withRound.querySelector('h2')?.textContent).toBe(word);
      await mounted?.unmount();
    }
    // Closed by the program with another reason (he may have answered in the ferret's own chat): only "Closed", never that he gave no answer.
    for (const reason of ['withdrawn', 'superseded']) {
      const other = await draw({ ask: { id: 'A2', closeReason: reason } as never, closeReason: reason });
      expect(other.querySelector('h2')?.textContent).toBe('Closed');
      await mounted?.unmount();
    }
    for (const reason of ['dismissed', 'expired']) {
      const away = await draw({ ask: { id: 'A3', closeReason: reason } as never, closeReason: reason });
      expect(away.querySelector('h2')?.textContent).toBe('Closed without an answer');
      await mounted?.unmount();
    }
  });
});

describe('an item put away as not needed', () => {
  it('says "Closed without an answer" even when the machine stored a reply for it', async () => {
    const away = { ...(round(CHOICE, { effect: 'choose', choice: 'merge' }) as object), closedAs: 'dismissed' };
    mounted = await mountShell(
      <YourAnswer facts={undefined} lead="You answered" question="Pick one." round={away as never} />,
    );
    expect(mounted.container.querySelector('h2')?.textContent).toBe('Closed without an answer');
    expect(mounted.container.querySelector('[data-ask-given-line]')).toBeNull();
  });
});
