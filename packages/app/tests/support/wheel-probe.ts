/**
 * THE WHEEL PROBE, without a browser: what a wheel check needs of a page (a wheel, its position, a pause and a clock) so a unit test can
 * give it a pretend page and a pretend clock. `support/browser/wheel-to-end.ts` hands it a real tab.
 */

/** What the wheel probe needs of a page: a wheel, the page's position, a pause and a clock (a pretend page in a unit test has all four). */
export interface WheelIo {
  readonly wheel: (step: number) => Promise<void>;
  readonly position: () => Promise<number>;
  readonly pause: (ms: number) => Promise<void>;
  readonly now: () => number;
  /** Puts the page back where it stood before the wheel and says where that is (a late answer is then watched without a wheel). */
  readonly putBack?: () => Promise<number>;
}

/** How long each way of the wheel gets before the other way is tried. */
const FIRST_LOOK_MS = 200;

/** The page's position once it has moved off `from`, or `from` itself after `limit` ms of looking every 40 ms. */
export const waitForMove = async (
  io: Pick<WheelIo, 'position' | 'pause'>,
  from: number,
  limit: number,
): Promise<number> => {
  let at = from;
  for (let waited = 0; waited < limit && at === from; waited += 40) {
    await io.pause(40);
    at = await io.position();
  }
  return at;
};

/**
 * ONE WHEEL POINT: wheel down, then up if down did nothing, and WAIT FOR THE EFFECT, not for a clock: the page moves some frames later,
 * which on a loaded machine is more than any fixed wait. A page that never moves waits the whole patience and stays where it was
 * (`tookMs` null); one that answers late has moved, and says how late.
 */
export const probeWheel = async (
  io: WheelIo,
  from: number,
  patience: number,
): Promise<{ readonly at: number; readonly tookMs: number | null; readonly movedAgain?: true }> => {
  const sentAt: number[] = [];
  let at = from;
  // Both ways are tried after a short look each (a page at its end has nothing to give downwards and must not make the up wheel wait for the
  // patience); only when neither has moved it does the probe go on looking for a late answer to either, up to the patience.
  for (const step of [120, -120]) {
    if (at !== from) break;
    sentAt.push(io.now());
    await io.wheel(step);
    at = await waitForMove(io, from, FIRST_LOOK_MS);
  }
  if (at === from) at = await waitForMove(io, from, patience);
  // How long it took is counted from the wheel the page answered: a move down answers the wheel down, a move up the wheel up (a page at its
  // end has nothing to give downwards, and the time spent finding that out is not its slowness).
  const answered = at > from ? sentAt[0] : (sentAt[sentAt.length - 1] ?? sentAt[0]);
  const tookMs = at === from || answered === undefined ? null : Math.round(io.now() - answered);
  // A page that answered LATE may not have answered at all: one that moves by itself (a row added each second) swallows the wheel and still moves.
  // Let every wheel sent land, put the page back, and watch it as long again WITHOUT a wheel: if it moves then too, the wheel did nothing.
  if (tookMs !== null && tookMs > FIRST_LOOK_MS && io.putBack !== undefined) {
    const landed = (sentAt[sentAt.length - 1] ?? 0) + tookMs + 40;
    while (io.now() < landed) await io.pause(40);
    const back = await io.putBack();
    if ((await waitForMove(io, back, tookMs)) !== back) return { at: from, tookMs: null, movedAgain: true };
  }
  return { at, tookMs };
};

/** The first share of the window where `stuck` says the page is stuck, and no share after it is tried: a stuck page waits its patience once. */
export const firstStuckShare = async (
  shares: readonly number[],
  stuck: (share: number) => Promise<boolean>,
): Promise<number | null> => {
  for (const share of shares) if (await stuck(share)) return share;
  return null;
};
