/**
 * WHEN THE TOPIC'S OWN WORD IS ASKED. "Keep going on its own / ask me every time" is a question about how a topic runs, so it makes
 * no sense before anything has run on the topic. The default is "ask me every time" and needs no question, so the first plan of a
 * topic comes to the owner as that one yes alone. The word is asked only when a SECOND plan of the same topic needs a yes (then as an
 * item of its own, after the first yes), and never once the topic has a word (an answer given is never asked for again).
 */

/** What the rule reads of a plan that is already on the topic. */
export interface PlanOnTopic {
  /** The task whose plan it is (its top task: the one that holds the topic). */
  readonly task: string;
  /** Whether a plan was written for it: a task that never reached a spec is no plan. */
  readonly hasPlan: boolean;
}

export interface TopicWordCase {
  /** The topic already has a word (`own` or `ask`): never asked again. */
  readonly wordKnown: boolean;
  /** The plan being raised now needs the owner's yes: a plan that runs on by itself asks nothing. */
  readonly needsYes: boolean;
  /** The task whose plan is being raised. */
  readonly task: string;
  /** Every other plan on the topic, any state. */
  readonly onTopic: readonly PlanOnTopic[];
}

/** Whether the topic's word is raised now. */
export const topicWordDue = (given: TopicWordCase): boolean =>
  !given.wordKnown && given.needsYes && given.onTopic.some(plan => plan.hasPlan && plan.task !== given.task);
