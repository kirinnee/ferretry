/**
 * WHAT SEND DOES UNDER AN OPEN ITEM WHOSE FERRET IS NOT RUNNING. On the ferret's own page its state and Resume stand in the header; an item shows
 * neither, so one line over its open message box says it. The person's own words start the ferret again, once: as the answer of its own item
 * (Asks' delivery) and as a message (Mailbox: only the owner's own new send starts a stopped ferret). Nothing here starts anything itself.
 */

/** Where the ferret stands: it said its work was done, somebody stopped it, it could not start, or it is starting now. */
export type FerretRest = 'finished' | 'stopped' | 'not-started' | 'starting';

/** The machine's sentences are written to follow a colon; the stop at the end is this line's own. */
const bare = (why: string): string => why.replace(/[.\s]+$/u, '');

export function EndedUnderAsk({
  name,
  rest,
  why,
  sendStarts,
}: {
  /** What the ferret is called. */
  readonly name: string;
  readonly rest: FerretRest;
  /** Why it could not start, in the machine's own sentence, when it kept one. */
  readonly why?: string | undefined;
  /** What is sent from the box goes to this ferret. An answer that goes to a part of the program does not, and nothing is said of what that does. */
  readonly sendStarts: boolean;
}) {
  const said =
    rest === 'starting'
      ? `Starting ${name}.`
      : rest === 'not-started'
        ? `${name} could not start${why === undefined ? '' : `: ${bare(why)}`}.`
        : `${name} ${rest === 'finished' ? 'has finished' : 'is stopped'}.`;
  const then = !sendStarts
    ? ''
    : rest === 'starting'
      ? ' What you send goes to it once it runs.'
      : rest === 'not-started'
        ? ' What you send tries to start it again.'
        : ' What you send starts it again.';
  return (
    <p className="m-0 px-1 py-1 text-sm text-fg" data-ask-ferret-ended={rest} role="status">
      {said}
      {then}
    </p>
  );
}
