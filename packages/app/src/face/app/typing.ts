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

/**
 * Speaking, an attachment waiting and a chosen answer: ONLY the marks a part of the chat sets on purpose when a person is in the middle of
 * something. `aria-pressed` and `:checked` are NOT read: a chart's legend or a chip or a default radio is pressed from the start.
 */
const OURS = ['form.fy-composer', '.fy-question-form', '[data-voice-mode-controls]'];
/** Only inside parts of OURS (a message a ferret wrote cannot hold the chat open with an attribute of its own). */
const BUSY = [
  ...OURS.flatMap(part => [`${part}[data-fy-busy]`, `${part} [data-fy-busy]`]),
  '[data-voice-mode-controls] [data-voice-phase]:not([data-voice-phase="idle"])',
].join(', ');

export function isTyping(container: Element | null, active: Element | null = document.activeElement): boolean {
  if (container === null) return false;
  if (container.querySelector(BUSY) !== null) return true;
  if (active !== null && container.contains(active) && active.matches(EDITABLE)) return true;
  for (const box of container.querySelectorAll(EDITABLE)) {
    if (hasWords(box)) return true;
  }
  return false;
}
