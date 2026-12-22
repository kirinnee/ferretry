/**
 * ONE TURN OF THE EVENT LOOP, shared by every voice test that lets queued work run.
 *
 * A turn is a `setImmediate` task boundary: every promise already queued runs before it resolves, and it costs
 * ~0.0015 ms where a zero-delay `setTimeout` costs ~1 ms in bun (a timer tick). The clocks these tests use are
 * fakes, so no test needs real time to pass here — only queued work to run.
 */
export const nextTurn = (): Promise<void> => new Promise(resolve => setImmediate(resolve));

/** `count` turns, one after the other. */
export const turns = async (count: number): Promise<void> => {
  for (let round = 0; round < count; round += 1) await nextTurn();
};
