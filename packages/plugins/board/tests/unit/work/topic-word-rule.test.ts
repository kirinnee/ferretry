/**
 * WHEN THE TOPIC'S OWN WORD IS ASKED: only after the owner's yes to a second plan of a topic, once the topic has no word, and never on
 * the project's standing approvals topic. The rule is a pure function of what the board knows.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import { isStandingTopic, STANDING_TOPIC_FERRET, topicWordDue } from '../../../daemon/lib/work/topic-word-rule.ts';

const base = { wordKnown: false, standing: false, needsYes: true, task: 'F2' } as const;

describe('topicWordDue', () => {
  it('should not ask at the first plan: no other plan on the topic had the owner’s yes', () => {
    should(topicWordDue({ ...base, onTopic: [] })).be.false();
    should(topicWordDue({ ...base, onTopic: [{ task: 'F1', ownerSaidYes: false }] })).be.false();
  });

  it('should ask after the owner’s yes to a SECOND plan: another task’s plan had his yes', () => {
    should(topicWordDue({ ...base, onTopic: [{ task: 'F1', ownerSaidYes: true }] })).be.true();
  });

  it('should count a long finished first task, the plan is on its card whatever became of the task', () => {
    should(
      topicWordDue({
        ...base,
        onTopic: [
          { task: 'F1', ownerSaidYes: true },
          { task: 'F9', ownerSaidYes: false },
        ],
      }),
    ).be.true();
  });

  it('should not count a second VERSION of the same task’s plan as a second plan', () => {
    should(topicWordDue({ ...base, onTopic: [{ task: 'F2', ownerSaidYes: true }] })).be.false();
  });

  it('should never ask once the topic has a word, or when the plan needed no yes of the owner', () => {
    should(topicWordDue({ ...base, wordKnown: true, onTopic: [{ task: 'F1', ownerSaidYes: true }] })).be.false();
    should(topicWordDue({ ...base, needsYes: false, onTopic: [{ task: 'F1', ownerSaidYes: true }] })).be.false();
  });

  it('should never ask on the project’s standing approvals topic, a word there would hold for the whole project', () => {
    should(topicWordDue({ ...base, standing: true, onTopic: [{ task: 'F1', ownerSaidYes: true }] })).be.false();
    should(isStandingTopic({ ferret: STANDING_TOPIC_FERRET })).be.true();
    should(isStandingTopic({ ferret: 'lead' })).be.false();
  });
});
