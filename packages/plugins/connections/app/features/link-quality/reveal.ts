/**
 * "CHANGE" ON THE BANNER OPENS THE SWITCH IT MEANS. The address a banner can name is the settings page, which may redirect
 * into a machine's own section on the way (and a redirect drops anything added to the address), so the ask is carried
 * here instead: the banner says "show the Slow connection switch", and the switch, once it is on screen, scrolls itself
 * into view and takes focus. One ask, taken once, and forgotten after {@link ASK_LASTS_MS} if no switch ever drew.
 */

const ASK_LASTS_MS = 10_000;
let askedAt: number | undefined;
const listeners = new Set<() => void>();

/** The banner's Change: the next (or the already drawn) switch shows itself. */
export function askToRevealSlowConnection(now: number = Date.now()): void {
  askedAt = now;
  for (const listener of [...listeners]) listener();
}

/** The switch's side: `reveal` is called when asked, and at once if the ask came before the switch was drawn. */
export function onRevealSlowConnection(reveal: () => void, now: () => number = Date.now): () => void {
  const run = (): void => {
    if (askedAt === undefined) return;
    const fresh = now() - askedAt <= ASK_LASTS_MS;
    askedAt = undefined;
    if (fresh) reveal();
  };
  listeners.add(run);
  run();
  return () => {
    listeners.delete(run);
  };
}
