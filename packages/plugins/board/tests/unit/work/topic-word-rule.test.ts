import { describe, it } from 'bun:test';
import should from 'should';
import { isStandingTopic, STANDING_TOPIC_FERRET } from '../../../daemon/lib/work/topic-word-rule.ts';

describe('isStandingTopic', () => {
  it('should know the topic for approvals of an older build: a word there would hold for every plan of a project', () => {
    should(isStandingTopic({ ferret: STANDING_TOPIC_FERRET })).be.true();
    should(isStandingTopic({ ferret: 'lead' })).be.false();
  });
});
