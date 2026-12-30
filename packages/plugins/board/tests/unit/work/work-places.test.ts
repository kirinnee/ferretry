import { describe, it } from 'bun:test';
import type { PlaceSaid } from '@ferretry/core-asks/contract';
import should from 'should';
import { saysLines } from '../../../contract/index.ts';
import { withPlaces, type WorkSubsystem } from '../../../daemon/routes/work.ts';

/** The Board's verbs over a service that only records, and a made-up plugin that adds a sentence. */
const world = (stage: string, sentences: readonly string[]) => {
  const order: string[] = [];
  const said: PlaceSaid[] = [];
  const answer = { card: { id: 'F1', projectId: 'shop', work: { stage } }, made: [] };
  const did = (name: string) => async () => {
    order.push(name);
    return answer as never;
  };
  const work: WorkSubsystem = {
    triage: did('triage'),
    answer: did('answer'),
    unknown: did('unknown'),
    move: did('move'),
    onMerge: did('onMerge'),
    hold: did('hold'),
    writeSpec: did('writeSpec'),
    approve: did('approve'),
    supersede: did('supersede'),
    specState: did('specState'),
    openWork: did('openWork'),
  };
  const places = {
    says: async (one: PlaceSaid) => {
      order.push('says');
      said.push(one);
      return sentences;
    },
  };
  return { answer, order, said, verbs: withPlaces(work, places) };
};
const FERRET = { kind: 'ferret', ferret: 'nova' } as const;
const none = {} as never;

describe('what other plugins add to the answers of the verbs', () => {
  it('should ask once the write has landed, and join the sentences to the answer', async () => {
    const { answer, order, said, verbs } = world('work', ['Stays on Tea.', 'Green only.']);
    const triaged = await verbs.triage('F1', none, FERRET);
    const planned = await verbs.writeSpec('F1', none, { kind: 'owner' });
    should(order).eql(['triage', 'says', 'writeSpec', 'says']);
    should([triaged.says, planned.says]).eql([
      ['Stays on Tea.', 'Green only.'],
      ['Stays on Tea.', 'Green only.'],
    ]);
    should(said).eql([
      { verb: 'triage', stage: 'work', task: { kind: 'task', id: 'F1', project: 'shop' }, ferret: 'nova' },
      { verb: 'spec', stage: 'work', task: { kind: 'task', id: 'F1', project: 'shop' } },
    ]);
    // The service's own answer, which it keeps for a repeated call, is as it was.
    should(answer).not.have.property('says');
  });

  it('should ask at built and at done, and at no other stage', async () => {
    for (const stage of ['built', 'done'] as const) {
      const { said, verbs } = world(stage, ['Tea was not left.']);
      should((await verbs.move('F1', none, FERRET)).says).eql(['Tea was not left.']);
      should(said[0]?.verb).equal(stage);
    }
    const { said, verbs } = world('work', ['never read']);
    should(await verbs.move('F1', none, FERRET)).not.have.property('says');
    should(said).have.length(0);
  });

  it('should answer as without the places when no plugin says a word, and leave the other verbs alone', async () => {
    const { answer, order, verbs } = world('built', []);
    should(await verbs.triage('F1', none, FERRET)).equal(answer);
    should(await verbs.move('F1', none, FERRET)).equal(answer);
    order.length = 0;
    await verbs.approve('F1', none, FERRET);
    await verbs.hold('F1', none, FERRET);
    should(order).eql(['approve', 'hold']);
  });

  it('should print each sentence on a line of its own', () => {
    should(saysLines({})).equal('');
    should(saysLines({ says: ['One.', 'Two.'] })).equal('\nOne.\nTwo.');
  });
});
