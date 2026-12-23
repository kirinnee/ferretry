/**
 * WHETHER A READ WAS REFUSED, as against FAILED. A line on a computer's first page answers "none" when this device may not
 * read what it would show (the machine said no: `401` / `403`, a `grant_*` or an unlock it wants), because there is nothing for
 * the person to look into; it answers "could not check" when the read itself failed (the machine did not answer, or said
 * something unreadable), because "nothing needs you" would then be a guess.
 */
export function isRefusedRead(cause: unknown): boolean {
  const { status, code } = (cause ?? {}) as { readonly status?: unknown; readonly code?: unknown };
  if (status === 401 || status === 403) return true;
  return typeof code === 'string' && (code.startsWith('grant_') || code === 'unlock_required');
}
