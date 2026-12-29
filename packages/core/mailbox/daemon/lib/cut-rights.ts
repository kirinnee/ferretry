/** What a send's askers say of a send, as the cut rules read it. */
export interface CutAsk {
  /** `--now`: somebody in this send asked for the step to be cut. */
  readonly now?: boolean | undefined;
  /** The sending ferret of a send of ONE message; absent or empty for the owner's own and the daemon's. */
  readonly senderSessionId?: string | undefined;
  /** The messages of a joined delivery (two or more): empty reference = the owner's own words; `interrupt` = this one asked for `--now`. */
  readonly parts?: readonly { readonly senderReference: string; readonly interrupt?: true | undefined }[] | undefined;
}

/** What the sender(s) of a send may do to the receiver's working turn. */
export interface CutRights {
  /** The message to a BUSY pane may go by the harness's send-now chord (on Claude Code it ends a turn that is only talking). */
  readonly chord: boolean;
  /** The stop key of a `--now` may be pressed. */
  readonly stop: boolean;
}

/** The owner's and the daemon's own sends: they may cut anything, as before. */
export const ALL_CUT_RIGHTS: CutRights = { chord: true, stop: true };

/**
 * WHO MAY CUT WHOM, only DOWNWARDS (the owner anybody; a lead its helpers, at any depth; nobody else). `leads` says whether a ferret
 * leads the receiver. A send of one message is judged by its sender. A JOINED delivery (the queue sends all that waits for a busy
 * Claude Code pane as one turn) is judged so that nobody borrows or loses a right by riding along:
 *  - the CHORD: a turn that holds the owner's own words may always cut, whatever rides with them; a turn of ferrets alone, when ONE
 *    of them may (the rest ride along);
 *  - the STOP KEY of a `--now`: by the message(s) that ASKED for it (`part.interrupt`), when ONE of them may: a helper's `--now` cannot
 *    borrow a lead's right from a letter beside it (it did not ask), a lead's is not lost by a peer's letter, and the owner's Send now
 *    is not lost because a helper asked for `--now` in the same turn.
 */
export async function cutRights(request: CutAsk, leads: (sender: string) => Promise<boolean>): Promise<CutRights> {
  const may = async (reference: string | undefined): Promise<boolean> =>
    reference === undefined || reference === '' || (await leads(reference));
  const parts = request.parts !== undefined && request.parts.length > 1 ? request.parts : undefined;
  if (parts === undefined) {
    const mayCut = await may(request.senderSessionId);
    return { chord: mayCut, stop: mayCut };
  }
  let chord = false;
  for (const part of parts) if (await may(part.senderReference)) chord = true;
  const askers = parts.filter(part => part.interrupt === true);
  let stop = false;
  for (const part of askers) if (await may(part.senderReference)) stop = true;
  // Nobody marked as asking (a joined delivery made before the mark existed): the turn is judged as a whole.
  return { chord, stop: askers.length === 0 ? chord : stop };
}
