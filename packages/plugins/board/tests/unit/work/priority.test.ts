import { describe, it } from 'bun:test';
import should from 'should';
import { effectivePriority, indexCards } from '../../../daemon/lib/work/index.ts';
import { card } from './support.ts';

const of = (id: string, cards: ReturnType<typeof card>[]) =>
  effectivePriority(cards.find(c => c.id === id)!, indexCards(cards));

describe('effectivePriority', () => {
  it('defaults to normal at the top of a tree', () => {
    should(of('a', [card('a')])).equal('normal');
  });

  it('uses the card’s own priority first', () => {
    should(of('b', [card('a', { priority: 'urgent' }), card('b', { parent: 'a', priority: 'low' })])).equal('low');
  });

  it('inherits from the nearest ancestor that sets one', () => {
    const cards = [
      card('root', { priority: 'low' }),
      card('mid', { parent: 'root', priority: 'high' }),
      card('leaf', { parent: 'mid' }),
      card('sibling', { parent: 'root' }),
    ];
    should(of('leaf', cards)).equal('high');
    should(of('sibling', cards)).equal('low');
  });

  it('puts emergency above urgent, on the card or on any ancestor', () => {
    const cards = [
      card('root', { emergency: true, priority: 'low' }),
      card('child', { parent: 'root', priority: 'urgent' }),
      card('own', { emergency: true, priority: 'urgent' }),
    ];
    should(of('child', cards)).equal('emergency');
    should(of('own', cards)).equal('emergency');
  });

  it('survives a missing parent and a parent loop by falling back', () => {
    should(of('a', [card('a', { parent: 'gone' })])).equal('normal');
    should(of('a', [card('a', { parent: 'b' }), card('b', { parent: 'a' })])).equal('normal');
    should(of('a', [card('a', { parent: 'b' }), card('b', { parent: 'a', priority: 'high' })])).equal('high');
  });
});
