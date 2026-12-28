/** Which answers may stand on a message box: the one rule of the item's page and of the chat (`lib/plain-answers.ts`). */
import { describe, expect, it } from 'bun:test';
import type { AgendaRound } from '../../../app/lib/agenda-round.ts';
import {
  allowsSomething,
  answeredInParts,
  ownTabsDraw,
  plainAnswers,
  saysHeavy,
} from '../../../app/lib/plain-answers.ts';

const round = (over: Record<string, unknown> = {}): AgendaRound =>
  ({
    id: 'A1',
    etag: '"1"',
    state: 'open',
    action: {
      type: 'choice',
      options: [
        { id: 'tonight', label: 'Tonight' },
        { id: 'monday', label: 'Monday' },
      ],
    },
    agenda: { premise: '', context: '', whereWeAre: '', links: { tasks: [] }, rounds: [{}] },
    ...over,
  }) as unknown as AgendaRound;
const keys = (...all: string[]) => all.map(key => ({ key }));
const asked = (over: Partial<Parameters<typeof plainAnswers>[0]> = {}): boolean =>
  plainAnswers({
    subject: { raiser: 'ferret-1' },
    type: 'agenda',
    round: round(),
    choices: keys('tonight', 'monday'),
    wordy: false,
    ...over,
  });

describe('answers that may stand on a message box', () => {
  it('are one, two or three plain choices, of an agenda item and of an ordinary one', () => {
    expect(asked()).toBe(true);
    expect(asked({ choices: keys('a') })).toBe(true);
    expect(asked({ choices: keys('a', 'b', 'c') })).toBe(true);
    expect(asked({ type: 'yesno', round: undefined, choices: keys('yes', 'no') })).toBe(true);
  });

  it('are never four, and never none', () => {
    expect(asked({ choices: keys('a', 'b', 'c', 'd') })).toBe(false);
    expect(asked({ choices: [] })).toBe(false);
  });

  it('never allow something: a permission, a Request with a yes, a yes with a word to type', () => {
    expect(asked({ type: 'permission', round: undefined })).toBe(false);
    expect(asked({ round: round({ request: { yes: ['tonight'] } }) })).toBe(false);
    const match = round({ request: { yes: [], match: { yes: 'tonight', text: 'delete' } } });
    expect(asked({ round: match })).toBe(false);
    expect(allowsSomething('permission', undefined)).toBe(true);
    expect(allowsSomething('agenda', match)).toBe(true);
    // A Request that gives nothing by its yes is no right.
    expect(allowsSomething('agenda', round({ request: { yes: [] } }))).toBe(false);
    expect(allowsSomething('choice', undefined)).toBe(false);
  });

  it('are never a form, a Later, an answer in words, or the choice that asks for words first', () => {
    expect(asked({ round: round({ action: { type: 'form', fields: [] } }) })).toBe(false);
    expect(asked({ round: round({ action: { type: 'later' } }) })).toBe(false);
    expect(asked({ wordy: true })).toBe(false);
    expect(asked({ subject: { raiser: 'board' }, choices: keys('approve', 'change') })).toBe(false);
    expect(asked({ choices: keys('approve', 'change') }), 'only the Board’s change asks for words').toBe(true);
  });

  it('are never those of an item that is answered in its own parts', () => {
    const page = (type: string) => round({ action: { type: 'got-it' }, page: { type } });
    expect(answeredInParts(page('todo'))).toBe(true);
    expect(answeredInParts(page('long-form'))).toBe(true);
    expect(answeredInParts(page('got-it'))).toBe(false);
    expect(answeredInParts(undefined)).toBe(false);
    expect(asked({ round: page('todo'), choices: keys('got-it') })).toBe(false);
    expect(asked({ round: page('got-it'), choices: keys('got-it') })).toBe(true);
  });
});

describe('what is written about an answer', () => {
  it('says that it costs money, deletes something or goes public', () => {
    for (const detail of [
      'It costs a little more each month.',
      'About $5 a day.',
      '5 € once.',
      'The old folder is deleted.',
      'Removes the copy; this cannot be undone.',
      'The page goes public.',
      'Everybody sees it at once.',
      'Published tonight.',
    ])
      expect(saysHeavy([undefined, detail]), detail).toBe(true);
  });

  it('says nothing of the kind', () => {
    for (const detail of ['The old lamps burn one night longer.', 'Nobody waits for it.', 'Step 5 comes first.', ''])
      expect(saysHeavy([detail]), detail).toBe(false);
    expect(saysHeavy([])).toBe(false);
    expect(saysHeavy([undefined])).toBe(false);
  });
});

describe('which item draws illustrations in its own tabs', () => {
  const own = { raisedBy: 'agent', raiser: 'ferret-1', raiseKey: undefined, request: undefined } as const;

  it('a ferret’s own item does', () => {
    expect(ownTabsDraw(own as never, undefined)).toBe(true);
  });

  it('an item of the program does not: the plan the person approves, a right it gives, or a Request it carries', () => {
    expect(ownTabsDraw({ ...own, raisedBy: 'plugin', raiser: 'board' } as never, undefined)).toBe(false);
    expect(ownTabsDraw({ ...own, raiser: 'board', raiseKey: 'board.autonomy:F1' } as never, undefined)).toBe(false);
    expect(ownTabsDraw(own as never, { kind: 'login' })).toBe(false);
  });
});
