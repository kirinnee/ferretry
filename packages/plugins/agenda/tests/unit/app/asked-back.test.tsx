/**
 * WHAT HE ASKED BACK, ON TOP OF THE ITEM: "You asked: …", what the ferret answered on the item (or the honest line when nothing came, with the ferret as a
 * link to its chat), and the read key that says it, taken by a small schema of this page's own.
 */

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';
import { ensureDom, type Mounted } from '@ferretry/app/testing';
import type { ReactNode } from 'react';
import { AskAskedBack } from '../../../app/features/agenda/ask-asked-back.tsx';
import { askedBackOf } from '../../../app/lib/asked-back.ts';
import type { FerretName } from '../../../app/lib/ferret-names.ts';
import { AGENDA_SCREENS, goTo, mountShell } from '../../support/app/agenda-mount.tsx';

ensureDom();

let mounted: Mounted | null = null;
beforeEach(() => goTo('/'));
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});
const draw = async (view: ReactNode): Promise<HTMLElement> => {
  mounted = await mountShell(view, AGENDA_SCREENS);
  return mounted.container;
};
const NAMES: ReadonlyMap<string, FerretName> = new Map([['f-wren', { callsign: 'Wren', handle: 'wren' }]]);
const ASKED = { words: 'What did we do last year?', at: '2026-12-30T08:00:00.000Z', count: 1 };

describe('the key of a read', () => {
  it('is read when it has its shape, and is nothing when it has not', () => {
    expect(askedBackOf({ asked: ASKED })).toEqual(ASKED);
    expect(askedBackOf({ asked: { ...ASKED, count: 0 } })).toBeUndefined();
    expect(askedBackOf({ asked: { words: '' } })).toBeUndefined();
    expect(askedBackOf({})).toBeUndefined();
    expect(askedBackOf(undefined)).toBeUndefined();
  });
});

describe('what he asked back', () => {
  it('says "You asked:" with his words, and that he can still choose while the ferret has not answered', async () => {
    const root = await draw(<AskAskedBack asked={ASKED} docKey="k" ferret="f-wren" names={NAMES} waits />);
    expect(root.querySelector('[data-ask-asked-you]')?.textContent).toBe('You asked: What did we do last year?');
    expect(root.querySelector('[data-ask-asked-waits]')?.textContent).toContain('Wren has your words');
    expect(root.querySelector('[data-ask-asked-waits]')?.textContent).toContain('still choose');
    expect(root.querySelector('[data-ask-asked-answer]')).toBeNull();
  });

  it('says "<name> answered:" with the ferret’s words, and nothing of waiting', async () => {
    const asked = {
      ...ASKED,
      answer: { by: 'f-wren', words: 'We went with the small one.', at: '2026-12-30T08:05:00.000Z' },
    };
    const root = await draw(<AskAskedBack asked={asked} docKey="k" ferret="f-wren" names={NAMES} waits={false} />);
    expect(root.querySelector('[data-ask-asked-answer]')?.textContent).toBe(
      'Wren answered: We went with the small one.',
    );
    expect(root.querySelector('[data-ask-asked-waits]')).toBeNull();
  });

  it('says the honest line when no answer came, naming the ferret', async () => {
    const asked = {
      ...ASKED,
      answer: { by: 'f-wren', words: 'x', at: '2026-12-30T09:00:00.000Z', lost: true as const },
    };
    const root = await draw(<AskAskedBack asked={asked} docKey="k" ferret="f-wren" names={NAMES} waits={false} />);
    const line = root.querySelector('[data-ask-asked-lost]')?.textContent ?? '';
    expect(line).toContain('No answer on the item; the last thing');
    expect(line).toContain('wrote is in the chat');
    expect(root.querySelector('[data-ask-asked-answer]')).toBeNull();
  });

  it('says the ferret is stopped and has not answered, and that he may choose or start it', async () => {
    const asked = {
      ...ASKED,
      answer: { by: 'f-wren', words: 'x', at: '2026-12-30T09:00:00.000Z', lost: true as const, stopped: true as const },
    };
    const root = await draw(<AskAskedBack asked={asked} docKey="k" ferret="f-wren" names={NAMES} waits={false} />);
    const line = root.querySelector('[data-ask-asked-stopped]')?.textContent ?? '';
    expect(line).toContain('Wren is stopped and has not answered');
    expect(line).toContain('choose');
    expect(root.querySelector('[data-ask-asked-lost]')).toBeNull();
  });

  it('keeps the newest three pairs open, in the order of time, and the rest in History', async () => {
    const answer = (words: string) => ({ by: 'f-wren', words, at: 'z' });
    const asked = {
      ...ASKED,
      words: 'five',
      count: 5,
      earlier: [
        { words: 'four', at: 'd', answer: answer('answer four') },
        { words: 'three', at: 'c', answer: answer('answer three') },
        { words: 'two', at: 'b', answer: answer('answer two') },
        { words: 'one', at: 'a', answer: answer('answer one') },
      ],
    };
    const root = await draw(<AskAskedBack asked={asked} docKey="k" ferret="f-wren" names={NAMES} waits />);
    expect(root.querySelector('[data-ask-asked-earlier]')?.textContent).toBe('2 earlier questions are in History');
    expect([...root.querySelectorAll('.fy-ask-asked__line')].map(each => each.textContent)).toEqual([
      'You asked: three',
      'Wren answered: answer three',
      'You asked: four',
      'Wren answered: answer four',
      'You asked: five',
    ]);
    expect(root.querySelector('[data-ask-asked]')?.getAttribute('data-ask-asked')).toBe('5');
  });

  it('says which question the ferret has when an answer to an earlier one stands: never an answer under a question written after it', async () => {
    const asked = {
      ...ASKED,
      words: 'Is it waterproof?',
      count: 2,
      earlier: [{ words: 'Is it warm?', at: 'a', answer: { by: 'f-wren', words: 'Very warm.', at: 'b' } }],
    };
    const root = await draw(<AskAskedBack asked={asked} docKey="k" ferret="f-wren" names={NAMES} waits />);
    expect([...root.querySelectorAll('.fy-ask-asked__line')].map(each => each.textContent)).toEqual([
      'You asked: Is it warm?',
      'Wren answered: Very warm.',
      'You asked: Is it waterproof?',
    ]);
    expect(root.querySelector('[data-ask-asked-waits]')?.textContent).toContain('Wren has your second question');
  });
});
