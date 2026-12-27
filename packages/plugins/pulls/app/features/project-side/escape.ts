/**
 * Whether an Escape that bubbled up to the Project panel's wrapper is the panel's to take: not one already used by something
 * inside it, and not one pressed in a text field or a menu, which keep Escape for themselves.
 */
export function escapeClosesPr(event: {
  readonly key: string;
  readonly defaultPrevented: boolean;
  readonly target: EventTarget | null;
}): boolean {
  if (event.key !== 'Escape' || event.defaultPrevented) return false;
  const target = event.target as HTMLElement | null;
  if (target === null || typeof target.closest !== 'function') return true;
  return target.closest('input, textarea, select, [contenteditable], [role="dialog"], [role="menu"]') === null;
}
