/**
 * THE gated act: the one wrapper every outward Warden act goes through, AT the call that touches a ferret (a send, a resume, a stop,
 * a key, a move, a start), never at a caller that asks once and acts later.
 *
 * It asks the network (a test at most 30 s old, else one test), then reads the shared in-memory verdict ONCE MORE, synchronously, and
 * calls the act in that same step with nothing awaited between: a link lost while the answer was on its way, or during a wave gap, a
 * fleet read or a launch check that came before, is seen. A refused act is NOT done and is NOT a failure: it throws
 * {@link OfflineRefusedError}, which every service answers by charging nothing, marking nothing used and keeping its work open for
 * the next online sweep. An unreadable gate, or none, never refuses (the Warden then acts as it did before this rule).
 */
export interface ActGate {
  /** Both hosts definitely failing, by a test at most 30 s old. Anything else is no. */
  offlineNow(): Promise<boolean>;
  /** The same verdict read WITHOUT a test, synchronously. */
  offlineKnown(): boolean;
}

/** The internet is down, so the act was not made. Not a failure of the act, its login or its ferret. */
export class OfflineRefusedError extends Error {
  constructor() {
    super('the internet is down; nothing was started, stopped or sent');
    this.name = 'OfflineRefusedError';
  }
}

/** Run `act` unless the internet is definitely down; the check is the last statement before the call. */
export async function gated<R>(gate: ActGate | undefined, act: () => Promise<R>): Promise<R> {
  const down = gate === undefined ? false : await gate.offlineNow().catch(() => false);
  if (down || gate?.offlineKnown() === true) throw new OfflineRefusedError();
  return await act();
}
