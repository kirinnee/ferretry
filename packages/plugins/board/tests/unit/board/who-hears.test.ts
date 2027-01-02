/** WHO HEARS NEWS: the ONE ferret the hearing rule names, read from what the Board's directory knows of the ferrets. */
import { describe, it } from 'bun:test';
import type { HearerFacts } from '@ferretry/core-ferrets/contract/who-hears';
import should from 'should';
import { factsOf, type HelperDirectory, hearerOf, nudgeTarget } from '../../../daemon/lib/board/index.ts';

/**
 * Ada and Bo are interactive, each a person's own. Cy and Di are automatic helpers started by Ada, and Ed is an automatic helper started by Cy.
 */
const FACTS: Readonly<Record<string, HearerFacts>> = {
  ada: { mode: 'interactive' },
  bo: { mode: 'interactive' },
  cy: { mode: 'auto', parent: 'ada' },
  di: { mode: 'auto', parent: 'ada' },
  ed: { mode: 'auto', parent: 'cy' },
};

const directory = (facts: Readonly<Record<string, HearerFacts>> = FACTS): HelperDirectory => ({
  leadOf: async ferret => facts[ferret]?.parent,
  facts: async ferret => facts[ferret],
  addressOf: async ferret => ferret,
});
/** A directory that knows no modes: only who started whom. */
const withoutFacts = (facts: Readonly<Record<string, HearerFacts>> = FACTS): HelperDirectory => ({
  leadOf: async ferret => facts[ferret]?.parent,
  addressOf: async ferret => ferret,
});

const hearers = async (
  dir: HelperDirectory,
  ferrets: readonly string[],
  options?: { readonly beyond?: boolean },
): Promise<Readonly<Record<string, string | undefined>>> =>
  Object.fromEntries(await Promise.all(ferrets.map(async each => [each, await hearerOf(dir, each, options)] as const)));

const ALL = ['ada', 'bo', 'cy', 'di', 'ed'] as const;

describe('what the hearing rule reads of a ferret', () => {
  it('should be what the directory says of it, when it has facts', async () => {
    should(await factsOf(directory(), 'cy')).eql({ mode: 'auto', parent: 'ada' });
    should(await factsOf(directory(), 'bo')).eql({ mode: 'interactive' });
    should(await factsOf(directory(), 'nobody')).be.undefined();
  });

  it('should read a ferret without a lead as interactive and one with a lead as automatic, when the directory has no facts', async () => {
    const dir = withoutFacts();
    should(await factsOf(dir, 'ada')).eql({ mode: 'interactive' });
    should(await factsOf(dir, 'ed')).eql({ mode: 'auto', parent: 'cy' });
  });

  it('should not hide a directory that cannot be read: the send is tried again, never dropped', async () => {
    const broken: HelperDirectory = {
      ...withoutFacts(),
      leadOf: async () => await Promise.reject(new Error('unread')),
    };
    await should(factsOf(broken, 'cy')).rejectedWith('unread');
    await should(hearerOf(broken, 'cy')).rejectedWith('unread');
    await should(hearerOf(broken, 'cy', { beyond: true })).rejectedWith('unread');
  });
});

describe('who hears news of what belongs to a ferret', () => {
  it('should be the ferret itself when it is interactive, and the first interactive one above it for a helper', async () => {
    should(await hearers(directory(), ALL)).eql({ ada: 'ada', bo: 'bo', cy: 'ada', di: 'ada', ed: 'ada' });
  });

  it('should be read the same from a directory that knows no modes', async () => {
    should(await hearers(withoutFacts(), ALL)).eql({ ada: 'ada', bo: 'bo', cy: 'ada', di: 'ada', ed: 'ada' });
  });

  it('should never be a ferret that is not above it: Bo hears nothing of Ada’s helpers', async () => {
    const heard = Object.values(await hearers(directory(), ['cy', 'di', 'ed']));
    should(heard.filter(each => each === 'bo')).have.length(0);
  });

  it('should be the nearest lead that is still there when no ferret above is interactive', async () => {
    const facts = { ...FACTS, ada: { mode: 'auto' as const }, cy: { mode: 'auto' as const, parent: 'ada' } };
    should(await hearers(directory(facts), ['cy', 'ed'])).eql({ cy: 'ada', ed: 'cy' });
  });

  it('should be nobody for an automatic ferret with no lead, and for one that does not exist', async () => {
    const facts = { ...FACTS, ada: { mode: 'auto' as const } };
    should(await hearers(directory(facts), ['ada', 'ghost'])).eql({ ada: undefined, ghost: undefined });
  });

  it('should pass over a ferret that has ended for good: its lead hears instead, and nobody when none is left', async () => {
    const endedCy = { ...FACTS, cy: { mode: 'auto' as const, parent: 'ada', ended: true } };
    should(await hearers(directory(endedCy), ['cy', 'ed'])).eql({ cy: 'ada', ed: 'ada' });
    const endedAda = { ...FACTS, ada: { mode: 'interactive' as const, ended: true } };
    should(await hearers(directory(endedAda), ['ada', 'cy', 'ed'])).eql({ ada: undefined, cy: undefined, ed: 'cy' });
  });

  it('should begin at the lead when the ferret itself is not to be told', async () => {
    should(await hearers(directory(), ALL, { beyond: true })).eql({
      ada: undefined,
      bo: undefined,
      cy: 'ada',
      di: 'ada',
      ed: 'ada',
    });
    // Without modes, the lead of a helper is read the same.
    should(await hearers(withoutFacts(), ALL, { beyond: true })).eql({
      ada: undefined,
      bo: undefined,
      cy: 'ada',
      di: 'ada',
      ed: 'ada',
    });
  });

  it('should stay what an order for the work of a ferret is typed to: its own lead, not the rule', async () => {
    const dir = directory();
    should(await nudgeTarget(dir, 'ed')).equal('cy');
    should(await hearerOf(dir, 'ed')).equal('ada');
  });
});
