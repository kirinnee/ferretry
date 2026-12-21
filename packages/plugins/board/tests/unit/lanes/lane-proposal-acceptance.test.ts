import { describe, it } from 'bun:test';
import type { ApplyingAnswer } from '@ferretry/core-asks/contract/v2';
import should from 'should';
import { LaneProposalAcceptance, laneProposalReference } from '../../../daemon/lib/lanes/index.ts';
import { FERRETRY_ID } from './support.ts';

const entry = laneProposalReference(FERRETRY_ID as never, 1);
const answerOf = (over: Record<string, unknown> = {}): ApplyingAnswer =>
  ({
    answerId: 'answer-1',
    by: 'host',
    answer: { effect: 'choose', choice: 'Accept' },
    ...over,
  }) as unknown as ApplyingAnswer;

describe('LaneProposalAcceptance.applyAnswer', () => {
  it('should write the accepted lane set once, however often the same answer is delivered', async () => {
    const accepted: unknown[] = [];
    const acceptance = new LaneProposalAcceptance({
      acceptProposal: async (...args: unknown[]) => void accepted.push(args),
    } as never);

    should(await acceptance.applyAnswer(entry, answerOf())).equal('applied');
    should(await acceptance.applyAnswer(entry, answerOf())).equal('applied');

    should(accepted).have.length(1);
  });

  it('should refuse a question that is not a lane proposal, and an answer that is not the owner’s', async () => {
    const acceptance = new LaneProposalAcceptance({ acceptProposal: async () => {} } as never);

    should(await acceptance.applyAnswer('spec:F1:v1', answerOf())).containEql({ kind: 'final' });
    should(await acceptance.applyAnswer(entry, answerOf({ by: 'some-ferret' }))).containEql({
      refused: 'only the owner accepts a lane change',
      kind: 'final',
    });
  });

  it('should call a write that failed transient, and apply the answer when it is tried again', async () => {
    let fail = true;
    const acceptance = new LaneProposalAcceptance({
      acceptProposal: async () => {
        if (fail) throw new Error('disk');
      },
    } as never);

    should(await acceptance.applyAnswer(entry, answerOf())).containEql({ kind: 'transient' });
    fail = false;
    should(await acceptance.applyAnswer(entry, answerOf())).equal('applied');
  });
});
