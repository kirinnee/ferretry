/** Which things a person approves on an item, and what of it the page may offer: from what the machine says, never from a ferret's words. */
import { describe, expect, it } from 'bun:test';
import type { AgendaRound } from '../../../../app/lib/agenda-round.ts';
import {
  actEnd,
  actName,
  actStands,
  actTabName,
  actsWait,
  itemActsOf,
  itemActTab,
} from '../../../../app/lib/item-acts.ts';

const act = (thing: string, over: Record<string, unknown> = {}) => ({
  id: `A${thing.slice(1)}0`,
  kind: 'spec',
  thing,
  version: 1,
  asked: 1,
  title: `Approve the spec: The work of ${thing}`,
  state: 'open',
  ...over,
});
const read = (tasks: readonly string[], hung: unknown, type = 'got-it'): AgendaRound =>
  ({
    id: 'A9',
    etag: 'A9.v1',
    state: 'open',
    action: { type },
    agenda: { premise: '', context: '', links: { tasks: [], artifacts: [] }, rounds: [{ action: { type } }] },
    page: {
      v: 1,
      type: 'got-it',
      leftOut: [],
      tabs: tasks.map(task => ({ id: task.toLowerCase(), fromWork: 'spec', task })),
      ticks: { round: 1, done: {} },
    },
    hung,
  }) as never;
const seen = { task: 'F1', version: 1, newest: 1, canApprove: true, whole: true };

describe('the acts of an item', () => {
  it('has none on an item without, on an older machine, and for a kind this app has no button for', () => {
    for (const hung of [undefined, [], 'x', [act('F1', { kind: 'merge' })]])
      expect(itemActsOf(read(['F1'], hung)).each).toEqual([]);
    expect(itemActsOf(undefined).several).toBe(false);
  });
  it('stands in the order the item shows them, one for each thing: its newest version', () => {
    const acts = itemActsOf(
      read(
        ['F2', 'F1'],
        [
          act('F1'),
          act('F2', { version: 2, id: 'A22' }),
          act('F2', { state: 'ended', ended: { said: 'other', words: '' } }),
        ],
      ),
    );
    expect(acts.each.map(each => [each.thing, each.version])).toEqual([
      ['F2', 2],
      ['F1', 1],
    ]);
  });
  it('the same version asked again counts by the one that waits', () => {
    const acts = itemActsOf(
      read(['F1'], [act('F1', { id: 'A7', state: 'ended', ended: { said: 'no', words: 'Not now' } }), act('F1')]),
    );
    expect(acts.each.map(each => String(each.id))).toEqual(['A10']);
  });
  it('the same version asked again and answered says that answer, not that the first question is over', () => {
    const over = (words: string, said: string) => ({ state: 'ended', ended: { said, words } });
    const acts = itemActsOf(
      read(['F1'], [act('F1', over('', 'other')), act('F1', { id: 'A17', ...over('Approve', 'yes') })]),
    );
    expect(acts.each.map(each => [String(each.id), actEnd(each)])).toEqual([['A17', 'Approved']]);
    // The one that waits stands first in what the machine sends.
    const waits = itemActsOf(read(['F1'], [act('F1', { id: 'A17' }), act('F1', over('', 'other'))]));
    expect(waits.each.map(each => String(each.id))).toEqual(['A17']);
  });
  it('one act has the bottom; several do not, by what the item HAS and not by how many wait', () => {
    const over = { state: 'ended', ended: { said: 'yes', words: 'Approve' } };
    expect(itemActsOf(read(['F1'], [act('F1')])).several).toBe(false);
    expect(itemActsOf(read(['F1', 'F2'], [act('F1', over), act('F2')])).several).toBe(true);
    // The second spec is not written yet: the first button is in its tab from the start and never moves.
    expect(itemActsOf(read(['F1', 'F2'], [act('F1')])).several).toBe(true);
    // The item asks something of its own: that has the bottom.
    expect(itemActsOf(read(['F1'], [act('F1')], 'choice')).several).toBe(true);
  });
  it('waits while one is open', () => {
    expect(actsWait(itemActsOf(read(['F1'], [act('F1')])))).toBe(true);
    expect(actsWait(itemActsOf(read(['F1'], [act('F1', { state: 'ended' })])))).toBe(false);
  });
  it('names the thing and its end in plain words', () => {
    expect(actName(act('F1') as never)).toBe('The work of F1');
    expect(actName({ title: 'Approve the spec: ', thing: 'F1' })).toBe('F1');
    const end = (said: string, words: string) => actEnd(act('F1', { ended: { said, words } }) as never);
    expect([end('yes', 'Approve'), end('no', 'Not now'), end('other', 'Change it: smaller'), end('other', '')]).toEqual(
      ['Approved', 'Not now', 'Change it: smaller', 'Not asked any more'],
    );
    expect(actEnd(act('F1') as never)).toBeUndefined();
  });
  it('a tab has the name, cut at a word', () => {
    const named = (name: string) => actTabName({ title: `Approve the spec: ${name}`, thing: 'F1' });
    expect([named('Load the map later'), named('Show a grey box while the map loads'), named('x'.repeat(40))]).toEqual([
      'Load the map later',
      'Show a grey box while…',
      `${'x'.repeat(24)}…`,
    ]);
  });
  it('the yes needs no text to be opened; it is off for another version, and where its owner takes none', () => {
    const one = act('F1') as never;
    expect(actStands(one, undefined)).toBe('press');
    expect(actStands(one, null)).toBe('press');
    expect(actStands(one, { ...seen, whole: false })).toBe('press');
    expect(actStands(one, { ...seen, newest: 2 })).toBe('changed');
    expect(actStands(one, { ...seen, version: 2, newest: 2 })).toBe('changed');
    expect(actStands(one, { ...seen, canApprove: false })).toBe('no');
    // The version he is asked about came while he read the one before.
    expect(actStands(act('F1', { version: 2 }) as never, { ...seen, newest: 2 })).toBe('newer');
    expect(actStands(one, seen)).toBe('press');
  });
  it('leads to the tab that shows it', () => {
    expect(itemActTab(read(['F1', 'F2'], []), act('F2') as never)).toBe('f2');
    expect(itemActTab(read(['F1'], []), act('F2') as never)).toBeUndefined();
  });
});
