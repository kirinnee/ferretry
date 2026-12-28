/**
 * The explicit "type nothing" of a resume: an EMPTY message. It is not the same as no message. With NO message the resume
 * domain types its default "continue the assigned task" prompt, which is a paid turn; with this the ferret comes back with
 * its conversation resumed and nothing typed, so it stays at rest until somebody writes to it.
 *
 * A caller says it for a ferret whose turn was FINISHED when it ended (`FerretsApi.endedBetweenTurns`); any doubt about that
 * state keeps today's text.
 */
export const SAY_NOTHING = '';
