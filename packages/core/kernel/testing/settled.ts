/** A promise that has already settled; the box exists so `await` hands it over unchanged (see {@link settled}). */
export interface SettledPromise<T> {
  readonly promise: Promise<T>;
}

/**
 * Waits for `promise` to settle, either way, and hands it back already settled, boxed.
 *
 * WHY. Bun 1.4.4 runs `.rejects` / `.resolves` by re-entering the event loop inside the matcher. The nested wait
 * overwrites the ready list the outer loop is still walking, and a child's one-shot pipe HUP is lost: a child that
 * overlaps the matcher (another case of a `.concurrent` file spawning git) has exited, but its stdout read never
 * settles until a timeout (measured: 13 of 16 runs hung with the raw matcher, none of 8,000 when the promise settled first). A promise
 * that has already settled needs no nested wait. Bun 1.5.0 fixes it; until then every `.rejects` / `.resolves` in a
 * `.concurrent` file goes through here (`scripts/validate/settle-before-match.sh`).
 *
 *   await expect((await settled(startFerret(draft))).promise).rejects.toThrow('fetch failed');
 *
 * Pass a promise, not a function. The result is a box because an `async` function that returned the promise itself
 * would hand back its outcome (a rejection would throw at the `await`) instead of the settled promise.
 */
export async function settled<T>(promise: Promise<T>): Promise<SettledPromise<T>> {
  await Promise.allSettled([promise]);
  return { promise };
}
