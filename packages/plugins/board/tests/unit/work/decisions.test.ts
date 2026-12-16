import { describe, it } from 'bun:test';
import should from 'should';
import { rankOwnerDecisions } from '../../../daemon/lib/work/index.ts';
import { card, decision, waitsOn } from './support.ts';

describe('rankOwnerDecisions', () => {
  it('ranks by what a decision frees, transitively', () => {
    const cards = [
      card('small', { blocks: [decision()] }),
      card('big', { blocks: [decision()] }),
      card('b1', { blocks: [waitsOn('big')] }),
      card('b2', { blocks: [waitsOn('b1')] }),
    ];
    const ranked = rankOwnerDecisions(cards);
    should(ranked.map(r => r.blockedCards[0])).eql(['big', 'small']);
    should(ranked[0]!.frees).eql(['b1', 'b2', 'big']);
    should(ranked[0]!.weight).equal(6);
  });

  it('weights by priority: one urgent card outranks two normal ones', () => {
    const cards = [
      card('u', { priority: 'urgent', blocks: [decision()] }),
      card('n1', { blocks: [decision()] }),
      card('n1-child', { blocks: [waitsOn('n1')] }),
    ];
    const ranked = rankOwnerDecisions(cards);
    should(ranked[0]!.blockedCards).eql(['u']);
    should(ranked[0]!.weight).equal(8);
    should(ranked[1]!.weight).equal(4);
  });

  it('counts a child at the priority it inherits', () => {
    const cards = [
      card('top', { priority: 'high', leaf: false }),
      card('kid', { parent: 'top', blocks: [decision()] }),
    ];
    should(rankOwnerDecisions(cards)[0]!.weight).equal(4);
  });

  it('merges blocks that wait on the same decision card, counting each freed card once', () => {
    const cards = [
      card('q', { state: 'new', blocks: [] }),
      card('a', { blocks: [decision('q')] }),
      card('b', { blocks: [decision('q'), waitsOn('a')] }),
    ];
    const ranked = rankOwnerDecisions(cards);
    should(ranked).have.length(1);
    should(ranked[0]!.key).equal('q');
    should(ranked[0]!.blockedCards).eql(['a', 'b']);
    should(ranked[0]!.frees).eql(['a', 'b']);
  });

  it('includes approval blocks and ignores every other kind and any freed block', () => {
    const cards = [
      card('needs-ok', { blocks: [decision(null, 'approval')] }),
      card('someone', { blocks: [{ kind: 'someone-else', on: null, freedBy: 'reply', open: true }] }),
      card('freed', { blocks: [{ ...decision(), open: false }] }),
    ];
    should(rankOwnerDecisions(cards).map(r => r.kind)).eql(['approval']);
  });

  it('does not count finished cards as freed', () => {
    const cards = [
      card('x', { blocks: [decision()] }),
      card('gone', { state: 'dropped', blocks: [waitsOn('x')] }),
      card('done', { state: 'done', blocks: [decision()] }),
    ];
    const ranked = rankOwnerDecisions(cards);
    should(ranked).have.length(1);
    should(ranked[0]!.frees).eql(['x']);
  });

  it('breaks ties by more cards, then oldest, then key — the same every run', () => {
    const cards = [
      card('b', { age: 1, blocks: [decision()] }),
      card('a', { age: 5, blocks: [decision()] }),
      card('c', { age: 5, blocks: [decision()] }),
    ];
    const ranked = rankOwnerDecisions(cards);
    should(ranked.map(r => r.key)).eql(['a:decision', 'c:decision', 'b:decision']);
    should(rankOwnerDecisions([...cards].reverse())).eql(ranked);
  });

  it('terminates on a cycle of cards behind a decision', () => {
    const cards = [card('a', { blocks: [decision(), waitsOn('b')] }), card('b', { blocks: [waitsOn('a')] })];
    should(rankOwnerDecisions(cards)[0]!.frees).eql(['a', 'b']);
  });

  it('has nothing to rank when the owner owes nothing', () => {
    should(rankOwnerDecisions([card('a'), card('b', { blocks: [waitsOn('a')] })])).eql([]);
  });
});
