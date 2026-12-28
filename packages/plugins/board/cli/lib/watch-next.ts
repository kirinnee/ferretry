/** What a ferret does with a Watch once it is triaged. A Watch is never "finished": done would end it. PURE. */
export const watchNext = (
  id: string,
  binary: string,
  off: { readonly loops: boolean; readonly agenda: boolean },
): string =>
  off.loops
    ? `Watches need the plugin Loops, and it is off here. Ask the owner ${off.agenda ? 'in your last message' : 'on the agenda'} to switch it on: \`${binary} plugin on loops --with-needs\`, or Settings, Plugins, Loops.`
    : `Start it with \`${binary} watch start ${id} --probe command --target "<command>" --every 600 --rule exit-nonzero\`: it wakes the lead of its topic, and its first check waits for the owner's yes. A Watch goes on until \`${binary} watch stop ${id}\`; never mark it done before.`;
