/**
 * The state word under a plugin's name on Settings › General › Plugins: said only when it is NOT the ordinary one (on and running
 * says nothing). "Off" for a plugin that is off and nothing is on its way; the restart words for one that is on its way; "Stopped:
 * <reason>" for one that is on but does not run (the machine's own reason); "Screen not shown: <reason>" for one the machine runs
 * whose screen this app cannot show (the machine calls it running, so only the app can say this).
 */
export interface StateFacts {
  /** The machine's own state for it, from the list this app verified; absent when the list names none. */
  readonly state?: 'running' | 'pending-approval' | 'parked' | 'stopped';
  readonly reason?: string;
  readonly screenProblem?: string;
}

export function stateWord(input: {
  /** What the machine runs now; `undefined` when it did not report this plugin. */
  readonly on: boolean | undefined;
  /** What the switch shows (the restart's target when one is waiting). */
  readonly target: boolean | undefined;
  /** The "on its way" sentence (`wayWords`), when something waits for a restart. */
  readonly way: string | undefined;
  readonly facts: StateFacts | undefined;
}): string | undefined {
  if (input.way !== undefined) return `Restart to apply. ${input.way}`;
  if (input.target === false) return 'Off';
  const { facts } = input;
  if (input.on === true && facts !== undefined && (facts.state === 'stopped' || facts.state === 'parked'))
    return facts.reason === undefined ? 'Stopped' : `Stopped: ${facts.reason}`;
  if (facts?.screenProblem !== undefined) return `Screen not shown: ${facts.screenProblem}`;
  return undefined;
}
