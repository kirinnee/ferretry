/**
 * "YOUR ANSWER", the first card of a closed item: the name and the time, the question, a program's facts word for word, then the answer; without an answer
 * "Closed without an answer". Made-up words only.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import { YourAnswer } from '../../../app/features/agenda/your-answer.tsx';
import { mountShell } from '../../support/app/agenda-mount.tsx';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const round = (action: unknown, reply?: unknown) =>
  ({
    id: 'A9',
    action,
    agenda: { rounds: [{ action, after: 'x', ...(reply === undefined ? {} : { reply }) }] },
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

describe('the card "Your answer"', () => {
  it('holds the question, the program’s facts word for word, and the answer by its label', async () => {
    mounted = await mountShell(
      <YourAnswer
        facts="Merge pull request 41 of kirinnee/garden into main"
        lead="You answered"
        question="Merge it?"
        round={round(CHOICE, {
          at: '2026-12-26T20:00:00.000Z',
          by: 'owner',
          answer: { effect: 'approved', choice: 'merge' },
        })}
      />,
    );
    const card = mounted.container.querySelector('[data-ask-part="yours"]');
    expect(card?.querySelector('h2')?.textContent).toBe('Your answer');
    expect(card?.querySelector('[data-ask-part="needed"]')?.textContent).toContain('Merge it?');
    expect(card?.querySelector('[data-ask-facts]')?.textContent).toContain(
      'pull request 41 of kirinnee/garden into main',
    );
    expect(card?.querySelector('[data-ask-given-line]')?.textContent).toBe('You answered: Merge it');
    expect(card?.querySelector('time')).not.toBeNull();
  });

  it('says "Closed without an answer" when nobody answered, and keeps the question', async () => {
    mounted = await mountShell(
      <YourAnswer facts={undefined} lead="You answered" question="Pick a day." round={round(CHOICE)} />,
    );
    const card = mounted.container.querySelector('[data-ask-part="yours"]');
    expect(card?.querySelector('h2')?.textContent).toBe('Closed without an answer');
    expect(card?.textContent).toContain('Pick a day.');
    expect(card?.querySelector('[data-ask-given-line]')).toBeNull();
  });

  it('says what was typed when the round was answered in words', async () => {
    mounted = await mountShell(
      <YourAnswer
        facts={undefined}
        lead="You answered"
        question="Which day?"
        round={round(
          { type: 'got-it' },
          { at: '2026-12-26T20:00:00.000Z', by: 'owner', answer: { effect: 'approved', text: 'Friday' } },
        )}
      />,
    );
    expect(mounted.container.querySelector('[data-ask-given-line]')?.textContent).toBe('You answered: Friday');
  });
});
