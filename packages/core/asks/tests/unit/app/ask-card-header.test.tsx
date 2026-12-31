/**
 * The ask card's header says WHAT the card is in plain words, then when it began waiting — never a bare id. The words
 * and the time forms are pure (`headlineOf`, `sinceLabel`); the cards in a ferret's chat and the list across ferrets
 * both draw them.
 */
import { afterEach, describe, expect, it } from 'bun:test';
import { WithAppHooks, type Mounted, mount, must, noteClientDaemon, interact } from '@ferretry/app/testing';
import { FerretAsksPanel } from '../../../app/features/asks/ferret-asks-panel.tsx';
import { WaitingScreen } from '../../../app/features/asks/waiting-screen.tsx';
import { headlineOf, sinceLabel, untilLabel } from '../../../app/features/asks/asks-model.ts';
import { CHOICE, PERMISSION, REPLY, world } from './support.ts';

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 40; turn += 1) await new Promise(resolve => setTimeout(resolve, 5));
  });
};

/** Local calendar time, so the expectations hold in any timezone. */
const at = (year: number, month: number, day: number, hour: number, minute: number): Date =>
  new Date(year, month - 1, day, hour, minute);

describe('the header words', () => {
  it('names each kind of control in plain words', () => {
    // Arrange
    const kinds = [
      [headlineOf({ kind: 'choice', options: [] }), 'Question for you'],
      [headlineOf({ kind: 'permission' }), 'Needs your OK'],
      [headlineOf({ kind: 'reply' }), 'Waiting for your answer'],
      [headlineOf({ kind: 'cancel' }), 'Needs your attention'],
      [headlineOf({ kind: 'answered' }), 'You answered this'],
      [headlineOf({ kind: 'elsewhere' }), 'Answer it another way'],
    ] as const;

    // Act + Assert
    for (const [words, expected] of kinds) expect(words).toBe(expected);
  });
});

describe('the header time', () => {
  const now = at(2026, 12, 11, 9, 5);

  it('shows only the clock for today', () => {
    expect(sinceLabel(at(2026, 12, 11, 0, 7).toISOString(), now)).toBe('12:07 AM');
    expect(sinceLabel(at(2026, 12, 11, 19, 39).toISOString(), now)).toBe('7:39 PM');
  });

  it('says Yesterday for the day before, even a few hours ago', () => {
    expect(sinceLabel(at(2026, 12, 10, 19, 39).toISOString(), now)).toBe('Yesterday, 7:39 PM');
    expect(sinceLabel(at(2026, 12, 10, 12, 0).toISOString(), now)).toBe('Yesterday, 12:00 PM');
  });

  it('shows day, month and clock for older days this year', () => {
    expect(sinceLabel(at(2026, 12, 9, 19, 39).toISOString(), now)).toBe('9 Dec, 7:39 PM');
    expect(sinceLabel(at(2026, 1, 2, 8, 0).toISOString(), now)).toBe('2 Jan, 8:00 AM');
  });

  it('says when a parked Request comes back in the same words: today, tomorrow, or the date', () => {
    expect(untilLabel(at(2026, 12, 11, 15, 0).toISOString(), now)).toBe('Today, 3:00 PM');
    expect(untilLabel(at(2026, 12, 12, 9, 0).toISOString(), now)).toBe('Tomorrow, 9:00 AM');
    expect(untilLabel(at(2026, 12, 28, 0, 5).toISOString(), now)).toBe('28 Dec, 12:05 AM');
    expect(untilLabel('not a time', now)).toBe('');
  });

  it('shows day, month and year for another year', () => {
    expect(sinceLabel(at(2025, 12, 10, 19, 39).toISOString(), now)).toBe('10 Dec 2025');
  });

  it('shows nothing for an unreadable instant', () => {
    expect(sinceLabel('not a date', now)).toBe('');
  });
});

describe('the cards', () => {
  it("in a ferret's chat lead with the plain words and carry no bare id", async () => {
    // Arrange
    const w = await world();
    await w.raise('f1', CHOICE);
    await w.raise('f1', REPLY);
    await w.raise('f1', PERMISSION);

    // Act
    mounted = await mount(
      <WithAppHooks provided={{}}>
        <FerretAsksPanel client={w.client} daemon="alpha" ferret="f1" />
      </WithAppHooks>,
    );
    await settle();

    // Assert
    const headers = new Map(
      [...mounted.container.querySelectorAll('[data-ask]')].map(card => [
        card.getAttribute('data-ask-kind'),
        must(card.querySelector('header'), 'the card header').textContent ?? '',
      ]),
    );
    expect(must(headers.get('choice'), 'choice').startsWith('Question for you · ')).toBe(true);
    expect(must(headers.get('reply'), 'reply').startsWith('Waiting for your answer · ')).toBe(true);
    expect(must(headers.get('permission'), 'permission').startsWith('Needs your OK · ')).toBe(true);
    for (const header of headers.values()) expect(header).not.toMatch(/\bA\d+\b/);
    const time = must(mounted.container.querySelector('[data-ask] header time'), 'the time');
    expect(time.getAttribute('title')).not.toBe('');
    expect(time.getAttribute('datetime')).not.toBeNull();
  });

  it('in the list across ferrets keep the ferret link first, then the plain words', async () => {
    // Arrange
    const w = await world();
    await w.raise('f2', PERMISSION);
    noteClientDaemon(w.client, 'alpha');

    // Act
    mounted = await mount(
      <WithAppHooks provided={{}}>
        <WaitingScreen client={w.client} daemon="alpha" />
      </WithAppHooks>,
    );
    await settle();

    // Assert
    const header = must(mounted.container.querySelector('[data-ask] header'), 'the card header');
    expect(header.firstElementChild?.matches('a[data-ask-ferret]')).toBe(true);
    expect(header.textContent).toContain('Needs your OK · ');
    expect(header.textContent).not.toMatch(/\bA\d+\b/);
  });

  it('stand letter by letter for what somebody says yes to, and are drawn for every other question', async () => {
    // Arrange: marks a branch, a path or a command can hold
    const WORDS = { title: 'Delete **all** of __old__', subject: 'May I run rm `*.log`?', why: 'It takes _40 GB_.' };
    const w = await world();
    await w.raise('f1', { ...PERMISSION, ...WORDS });
    await w.raise('f1', { ...REPLY, ...WORDS });

    // Act
    mounted = await mount(
      <WithAppHooks provided={{}}>
        <FerretAsksPanel client={w.client} daemon="alpha" ferret="f1" />
      </WithAppHooks>,
    );
    await settle();

    // Assert
    const card = (kind: string) =>
      must(mounted?.container.querySelector(`[data-ask-kind='${kind}']`), `the ${kind} card`);
    expect(card('permission').querySelector('h3')?.textContent).toBe(WORDS.title);
    for (const words of [WORDS.subject, WORDS.why]) expect(card('permission').textContent).toContain(words);
    expect(card('reply').querySelector('h3')?.textContent).toBe('Delete all of old');
  });
});
