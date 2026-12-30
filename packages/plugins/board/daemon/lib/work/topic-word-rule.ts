/**
 * A TOPIC'S OWN WORD, "Ask me first" or "Keep going", is the owner's to say on the topic's page or with `fy topic autonomy`: nobody asks them for it. What
 * it does for a plan is in `contract/work/approval.ts`. This holds the topic on which no word counts, and how a question of before ends.
 */

/** The owner of a topic an older build made for a project's approvals (`AskRef.ferret`): one word there would hold for every plan of the project. */
export const STANDING_TOPIC_FERRET = 'board';

/** Whether a topic is a project's topic for approvals. */
export const isStandingTopic = (topic: { readonly ferret: string }): boolean => topic.ferret === STANDING_TOPIC_FERRET;

/** What a question of before about a topic's word ends with when the owner said the word on the topic's page or with the command. */
export const WORD_SAID_NOTE = 'You said on the topic how it runs.';
