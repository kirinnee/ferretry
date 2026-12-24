/**
 * WHICH SETTING CARD OF A CHAT IS THE NEWEST for each setting. A row knows only itself, so every card that is drawn says
 * its settings and its time here, and an older one folds to a line. A time once said is not taken back when its row leaves
 * the screen: the older card would open and close as the reader scrolls.
 */
const newest = new Map<string, number>();
const listeners = new Set<() => void>();

const keyOf = (ferret: string, name: string): string => `${ferret}\u0000${name}`;

/** A card for these settings, asked for at `at` (epoch ms), is drawn in the chat of `ferret`. */
export function noteCard(ferret: string, names: readonly string[], at: number): void {
  const later = names.filter(name => (newest.get(keyOf(ferret, name)) ?? Number.NEGATIVE_INFINITY) < at);
  if (later.length === 0) return;
  for (const name of later) newest.set(keyOf(ferret, name), at);
  for (const listener of [...listeners]) listener();
}

/** Whether every one of these settings has a newer card in this chat. */
export const isSuperseded = (ferret: string, names: readonly string[], at: number): boolean =>
  names.length > 0 && names.every(name => (newest.get(keyOf(ferret, name)) ?? at) > at);

export const subscribeToCards = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
