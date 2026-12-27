import { NoEffectError } from '@ferretry/kernel/contract';

/** Whether topics are on for a ferret (`topics.modes`); absent while the Topics plugin is not there to ask. */
export type TopicsOn = (ferret: string) => Promise<boolean>;

/** What a ferret reads when it makes a topic while its topics are off: the words must reach the owner in the chat, whole. */
export const TOPICS_OFF_REFUSAL =
  'Topics are off for you, so no topic was made. Say all of it in this chat now, the answer first: the owner reads it here. They turn it on again under Options, Topics. Your open topics stay: you may still rewrite and finish them.';

/** Refuses a ferret's own new topic while its topics are off. A switch that cannot be read counts as on: nothing is lost by a topic too many. */
export async function refuseTopicWhileOff(on: TopicsOn | undefined, ferret: string): Promise<void> {
  if (on === undefined || (await on(ferret).catch(() => true))) return;
  throw new NoEffectError(409, TOPICS_OFF_REFUSAL, 'topics_off');
}
