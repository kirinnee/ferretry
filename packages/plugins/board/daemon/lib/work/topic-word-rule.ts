/**
 * THE TOPIC'S OWN WORD. "Keep going on its own / ask me every time" is how a topic runs, and "ask me every time" is the rule until the owner
 * says otherwise on the topic (`fy topic autonomy`, at a terminal): the Board asks nobody for it. What is left here is the project's STANDING
 * approvals topic, which a word never holds for (it would hold for every plan of the whole project).
 */

/** The owner of a topic the board makes for a project's approvals (`AskRef.ferret`): the one standing topic, never a topic of a wish. */
export const STANDING_TOPIC_FERRET = 'board';

/** Whether a topic is the project's standing approvals topic: recognised from its ref, never by making one. */
export const isStandingTopic = (topic: { readonly ferret: string }): boolean => topic.ferret === STANDING_TOPIC_FERRET;
