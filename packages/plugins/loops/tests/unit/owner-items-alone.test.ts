import { describe, expect, test } from 'bun:test';
import { watchClosedWords } from '../../daemon/lib/items/texts.ts';
import { itemsRig, watchFacts } from '../support/items-rig.ts';

describe('a watch its ferret started for itself', () => {
  test('nothing is raised for it: it stands on its task, with Stop', async () => {
    const r = itemsRig();
    r.world.watches.set('F1', watchFacts({ task: 'F1', alone: true, approval: 'approved' }));
    r.world.watches.set('F2', watchFacts({ task: 'F2', approval: 'approved' }));
    await r.items.reconcile();
    expect(r.raised).toEqual([]);
  });

  test('an older waiting watch is left alone: its question is raised as it was, and nothing about it starts by itself', async () => {
    const r = itemsRig();
    r.world.watches.set('F12', watchFacts({ approval: 'pending' }));
    await r.items.reconcile();
    expect(r.raised.map(item => item.key.split(':')[0])).toEqual(['loops.watch']);
  });

  test('what an older program raised for one, or for a lead that had ended, is closed; the other items stay', async () => {
    const r = itemsRig();
    const open = async (raiseKey: string) =>
      await r.port.raise(
        { kind: 'notice', title: 'Something waits', why: 'It waits.' } as never,
        { raiseKey } as never,
      );
    await open('loops.alone:F12:g1');
    await open('loops.lead-ended:fy-lead:1000:1');
    await open('board.other:F12');
    await r.items.reconcile();
    expect(r.itemsList().map(({ key, state, closed }) => [key, state, closed?.reason])).toEqual([
      ['loops.alone:F12:g1', 'answered', 'superseded'],
      ['loops.lead-ended:fy-lead:1000:1', 'answered', 'superseded'],
      ['board.other:F12', 'open', undefined],
    ]);
  });

  test('a store that cannot be read, or that takes no source, is a warning, and the next look goes on', async () => {
    const r = itemsRig();
    r.world.watches.set('F1', watchFacts({ task: 'F1' }));
    const { find, registerSource } = r.port;
    const down = () => {
      throw new Error('the store was down');
    };
    r.port.registerSource = down;
    await r.items.reconcile();
    expect(r.warnings).toEqual(['the owner items could not be reconciled']);
    r.port.registerSource = registerSource;
    r.port.find = down;
    await r.items.reconcile();
    expect(r.raised).toEqual([]);
    expect(r.warnings).toContain('old items could not be closed');
    expect(r.warnings).toContain('the watch items could not be looked at');
    r.port.find = find;
    await r.items.reconcile();
    expect(r.raised).toHaveLength(1);
  });

  test('a watch that reads GitHub says so in the question for a yes, and one that runs a command says that', async () => {
    const r = itemsRig();
    r.world.watches.set('F1', watchFacts({ task: 'F1', github: true }));
    r.world.watches.set('F2', watchFacts({ task: 'F2' }));
    await r.items.reconcile();
    expect(r.raised.map(item => item.input.why)).toEqual([
      'A ferret asks to read a pull request on GitHub through your account. Nothing is read until you approve it.',
      'A ferret asks to run a check on this machine. Nothing runs until you approve it.',
    ]);
  });

  test('the note to a lead whose watch began on its own says nobody was asked; a person’s yes still says the owner approved', () => {
    const own = watchClosedWords('F12', 'approved', true);
    expect(own).toContain('runs on its own');
    expect(own).toContain('nobody was asked');
    expect(own).not.toContain('approved by the owner');
    expect(watchClosedWords('F12', 'approved')).toContain('approved by the owner');
  });
});
