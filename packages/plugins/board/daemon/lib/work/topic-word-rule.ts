/**
 * WHEN THE TOPIC'S OWN WORD IS ASKED. "Keep going on its own / ask me every time" is a question about how a topic runs, so it makes
 * no sense before anything has run on the topic. The default is "ask me every time" and needs no question, so the first plan of a
 * topic comes to the owner as that one yes alone. The word is asked only after the owner's yes to a SECOND plan of the same topic (one
 * the owner already said yes to exists), as an item of its own, and never once the topic has a word (an answer given is never asked again).
 * Never on the project's STANDING approvals topic: the question says "this topic", and a word given there would hold for every plan of the
 * whole project.
 */

/** The owner of a topic the board makes for a project's approvals (`AskRef.ferret`): the one standing topic, never a topic of a wish. */
export const STANDING_TOPIC_FERRET = 'board';

/** Why a question about how a topic runs is closed on the standing topic: said on the item, so it does not just disappear, and no yes. */
/** What the owner reads on a question about how a topic runs when that topic was joined into another: he is asked about the topic it stands on now. */
export const JOINED_TOPIC_NOTE =
  'This topic was joined into another one: you are asked about the topic it stands on now.';

export const STANDING_TOPIC_NOTE =
  'No longer asked here: this topic holds the approvals of the whole project, so one word for it would hold for every plan. Each plan still comes to you.';

/** Whether a topic is the project's standing approvals topic: recognised from its ref, never by making one. */
export const isStandingTopic = (topic: { readonly ferret: string }): boolean => topic.ferret === STANDING_TOPIC_FERRET;

/** What the rule reads of a plan that is already on the topic. */
interface PlanOnTopic {
  /** The task whose plan it is (its top task: the one that holds the topic). */
  readonly task: string;
  /** Whether the owner already said yes to its plan: a plan written and not yet answered is not an earlier plan of the topic. */
  readonly ownerSaidYes: boolean;
}

interface TopicWordCase {
  /** The topic already has a word (`own` or `ask`): never asked again. */
  readonly wordKnown: boolean;
  /** The topic is the project's standing approvals topic: the word is never asked there. */
  readonly standing: boolean;
  /** The plan being raised now needs the owner's yes: a plan that runs on by itself asks nothing. */
  readonly needsYes: boolean;
  /** The task whose plan is being raised. */
  readonly task: string;
  /** Every other plan on the topic, any state. */
  readonly onTopic: readonly PlanOnTopic[];
}

/** What the question about a topic's word ends with when the owner said the word on the topic's page or with the command. */
export const WORD_SAID_NOTE = 'You said on the topic how it runs.';

/** Whether the topic's word is raised now. */
export const topicWordDue = (given: TopicWordCase): boolean =>
  !given.wordKnown &&
  !given.standing &&
  given.needsYes &&
  given.onTopic.some(plan => plan.ownerSaidYes && plan.task !== given.task);
