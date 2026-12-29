/**
 * HOW URGENT AN ENDED LOGIN IS, one fact for both halves: the daemon raises "<login> needs signing in again" at this urgency when a ferret
 * waits for the login, and the app's Requests window draws only an ended login at or above it. A login that ended while NO ferret waits is
 * quiet (below it): it stands in the lists and on the login's own page, and no window comes up over the screen for it.
 */
export const ENDED_BLOCKING_URGENCY = 2;
export const ENDED_QUIET_URGENCY = 1;
