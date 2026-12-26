/** Journal events grouped by the ferret they belong to, in the order they were read. */
export function groupBySession<T extends { readonly sessionId: string }>(events: readonly T[]): Map<string, T[]> {
  const grouped = new Map<string, T[]>();
  for (const event of events) {
    const list = grouped.get(event.sessionId);
    if (list === undefined) grouped.set(event.sessionId, [event]);
    else list.push(event);
  }
  return grouped;
}
