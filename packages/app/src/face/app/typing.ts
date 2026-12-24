/**
 * WHETHER A PERSON IS TYPING IN THE CHAT: the caret is in a box inside it, or a box holds words not yet sent. Read from the
 * chat's own boxes, so it needs nothing of Conversation: while it is true the chat does not move (item 5 of the brief).
 */
const EDITABLE =
  'textarea, input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]), [contenteditable=""], [contenteditable="true"]';

const hasWords = (box: Element): boolean => {
  if (box instanceof HTMLTextAreaElement || box instanceof HTMLInputElement) return box.value.trim() !== '';
  return (box.textContent ?? '').trim() !== '';
};

export function isTyping(container: Element | null, active: Element | null = document.activeElement): boolean {
  if (container === null) return false;
  if (active !== null && container.contains(active) && active.matches(EDITABLE)) return true;
  for (const box of container.querySelectorAll(EDITABLE)) {
    if (hasWords(box)) return true;
  }
  return false;
}
