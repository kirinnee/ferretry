/** The exact-session matcher: JSON quoting keeps any id whole, and `==` (the literal operator) keeps `*` and `?` from widening it into a fleet glob. */
export const analyticsIdQuery = (sessionId: string): string =>
  `{id${/[*?]/.test(sessionId) ? '==' : '='}${JSON.stringify(sessionId)}}`;
