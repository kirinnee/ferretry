/**
 * THE TOPIC'S OWN WORD: the Board asks nobody for it (`ask me every time` is the rule until the owner says otherwise), so only the project's
 * standing approvals topic is still told apart. The rows of `topicWordDue` (when the question was raised) are gone with the question.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { isStandingTopic, STANDING_TOPIC_FERRET } from '../../../daemon/lib/work/topic-word-rule.ts';

describe('the standing approvals topic', () => {
  it('should be told apart from a topic of a wish, by its ref alone', () => {
    should(isStandingTopic({ ferret: STANDING_TOPIC_FERRET })).be.true();
    should(isStandingTopic({ ferret: 'lead' })).be.false();
  });
});
