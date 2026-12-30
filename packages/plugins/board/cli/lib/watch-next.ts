const DAY_MS = 24 * 60 * 60 * 1000;
/** 30 days from now, to the hour before: the longest a ferret's own watch runs with no question (Loops' `SELF_START_DAYS`; a row over the real daemon types the command). */
const longest = (nowMs: number): string => `${new Date(nowMs + 30 * DAY_MS).toISOString().slice(0, 13)}:00:00Z`;

/**
 * What a ferret does with a Watch once it is triaged. The command STARTS as it stands: it names an end, and the ferret itself as the one it wakes, for
 * without those two it waited for a yes and its ferret believed that it watched. A Watch is never "finished": done would end it. PURE.
 */
export const watchNext = (
  id: string,
  binary: string,
  off: { readonly watches: boolean; readonly agenda: boolean },
  at: { readonly nowMs: number | undefined; readonly ferret: string | undefined },
): string =>
  off.watches
    ? `Watches are off here. Ask the owner ${off.agenda ? 'in your last message' : 'on the agenda'} to switch them on: \`${binary} plugin on watches --with-needs\`, or Settings, Plugins, Watches.`
    : `Start it with \`${binary} watch start ${id} --probe command --target "<command>" --every 600 --rule exit-nonzero${at.nowMs === undefined ? '' : ` --until ${longest(at.nowMs)}`} --wake ${at.ferret ?? '<ferret>'}\`. Read its last line: WATCHING, or NOT WATCHING YET; then nothing is looked at, so never say that you watch. It goes on until its end or \`${binary} watch stop ${id}\`; never mark it done before.`;
