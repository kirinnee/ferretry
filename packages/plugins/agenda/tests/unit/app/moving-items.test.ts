/** The words, the place and the end of a move the owner picked. Made-up names only. */
import { describe, expect, it } from 'bun:test';
import { resolve } from 'node:path';
import type { AgendaOutboxStanding } from '../../../app/features/outbox/agenda-outbox.ts';
import {
  inPlace,
  LEAVE_HERE,
  MOVED_MS,
  type MovingItem,
  MovingItems,
  movingWords,
  pickedBefore,
  pickedMove,
} from '../../../app/lib/moving-items.ts';
import { row } from '../../support/app/ask-world.ts';

const card = row(4, {
  title: 'Where should Fern go?',
  type: 'choice',
  raisedBy: 'daemon',
  raiser: 'warden',
  urgency: 2,
});
const act = (choice: string) =>
  ({
    route: 'act',
    body: { action: 'resolve', id: 'A4', response: { kind: 'multiple-choice', choice } },
  }) as const;
const moving = (over: Partial<MovingItem> = {}): MovingItem => ({
  daemonId: 'd',
  row: card,
  pick: 'spare-login',
  done: false,
  ...over,
});

describe('a move the owner picked', () => {
  it('is only the pick of a login in the Warden’s own question', () => {
    expect(pickedMove(card, act('spare-login'))).toBe('spare-login');
    expect(pickedMove(card, act(LEAVE_HERE))).toBeUndefined();
    expect(pickedMove({ ...card, raiser: 'f1', raisedBy: 'agent' }, act('spare-login'))).toBeUndefined();
    expect(pickedMove({ ...card, type: 'notice' }, act('spare-login'))).toBeUndefined();
  });

  it('knows the pick that moves nothing by the Warden’s own word', async () => {
    const source = await Bun.file(resolve(import.meta.dir, '../../../../warden/daemon/lib/move-proposal.ts')).text();
    expect(/export const LEAVE_HERE = '([^']+)'/u.exec(source)?.[1]).toBe(LEAVE_HERE);
    expect(/const OTHERS_TOO = '([^']+)'/u.exec(source)?.[1]).toBe(' and the other ');
    // the label for one other ferret has no number: the page reads both forms
    expect(source).toContain("others === 1 ? 'ferret' : `${String(others)} ferrets`");
  });

  it('says who goes where, that the pick is taken, and what has not been sent', () => {
    expect(movingWords(moving(), 'Fern', true)).toBe('Moving Fern to spare-login…');
    expect(movingWords(moving(), 'Fern', false)).toBe('Not sent yet: move Fern to spare-login.');
    expect(movingWords(moving(), undefined, true)).toBe('Moving this ferret to spare-login…');
    expect(movingWords(moving({ pick: 'spare-login and the other 3 ferrets' }), 'Fern', true)).toBe(
      'Moving Fern and the other 3 ferrets to spare-login…',
    );
    // ONE other ferret is written without a number, as the Warden writes it
    expect(movingWords(moving({ pick: 'spare-login and the other ferret' }), 'Fern', true)).toBe(
      'Moving Fern and the other ferret to spare-login…',
    );
    const all = { ...card, title: 'Move old-login ferrets to spare-login?' };
    expect(movingWords(moving({ row: all, pick: 'third-login' }), 'Fern', true)).toBe(
      'Moving old-login ferrets to third-login…',
    );
  });

  it('says of a yes only what is true in every case: a ferret may end its jobs first, and the others follow later', () => {
    const said = (over: Partial<MovingItem> = {}) => movingWords(moving({ done: true, ...over }), 'Fern', true);
    expect(said()).toBe('Your pick is taken: Fern goes to spare-login.');
    expect(said({ pick: 'spare-login and the other 3 ferrets' })).toBe(
      'Your pick is taken: Fern and the other 3 ferrets go to spare-login.',
    );
    expect(said({ pick: 'spare-login and the other ferret' })).toBe(
      'Your pick is taken: Fern and the other ferret go to spare-login.',
    );
    expect(said({ row: { ...card, title: 'Move old-login ferrets to spare-login?' } })).toBe(
      'Your pick is taken: old-login ferrets go to spare-login.',
    );
  });

  it('says what counted when another device was faster, and nothing of its own when the item does not say a pick', () => {
    const closed = (choice: string, answeredBy = 'device:phone') =>
      ({ state: 'answered', answer: { effect: 'choose', choice }, answeredBy }) as const;
    const said = (...at: Parameters<typeof closed>) => pickedBefore('Where should Fern go?', closed(...at));
    expect(said('third-login')).toBe('Fern goes to third-login, picked on another device.');
    expect(said('third-login and the other 3 ferrets')).toBe(
      'Fern and the other 3 ferrets go to third-login, picked on another device.',
    );
    expect(said(LEAVE_HERE)).toBe('Fern stays where it is, picked on another device.');
    expect(said('third-login', 'host')).toBe('Fern goes to third-login, picked already.');
    // The same pick as its own may be its own first try, whose answer was lost.
    expect(pickedBefore('Where should Fern go?', closed('third-login'), 'third-login')).toBe(
      'Fern goes to third-login, picked already.',
    );
    expect(pickedBefore('Move old-login ferrets to spare-login?', closed('third-login'))).toBe(
      'old-login ferrets go to third-login, picked on another device.',
    );
    expect(pickedBefore('Another title', closed('third-login'))).toBe(
      'This ferret goes to third-login, picked on another device.',
    );
    expect(pickedBefore('Where should Fern go?', { state: 'open' })).toBeUndefined();
    expect(
      pickedBefore('Where should Fern go?', { state: 'dismissed', answer: { effect: 'dismiss' } }),
    ).toBeUndefined();
  });

  it('stands where the computer’s own order puts it', () => {
    const ids = (rows: readonly { readonly id: string }[]) => rows.map(each => each.id);
    const list = [row(9, { urgency: 3 }), row(6, { urgency: 2 }), row(2, { urgency: 2 }), row(8)];
    expect(ids(inPlace(list, card))).toEqual(['A9', 'A6', 'A4', 'A2', 'A8']);
    expect(ids(inPlace([row(9, { urgency: 3 })], card))).toEqual(['A9', 'A4']);
    expect(ids(inPlace([row(9, { urgency: 3 }), card], card))).toEqual(['A9', 'A4']);
  });

  it('is told while it is on its way and ten seconds after a yes; a refusal leaves nothing', () => {
    let out: readonly AgendaOutboxStanding[] = [];
    let changed: () => void = () => undefined;
    const timers: { run: () => void; ms: number }[] = [];
    const cards = new MovingItems(
      {
        snapshot: () => out,
        subscribe: listener => {
          changed = listener;
          return () => undefined;
        },
      },
      (run, ms) => timers.push({ run, ms }),
    );
    const entry = {
      id: 'one',
      daemonId: 'd',
      request: act('spare-login'),
      stays: card,
    } as unknown as AgendaOutboxStanding;
    const now = () => cards.snapshot().map(each => each.done);
    const goes = (next: readonly AgendaOutboxStanding[]) => {
      out = next;
      changed();
    };
    goes([entry]);
    expect(now()).toEqual([false]);
    cards.over(entry, true);
    goes([]);
    expect(now()).toEqual([true]);
    expect(timers.map(each => each.ms)).toEqual([MOVED_MS]);
    timers[0]?.run();
    expect(now()).toEqual([]);
    goes([entry]);
    cards.over(entry, false);
    goes([]);
    expect(now()).toEqual([]);
  });
});
