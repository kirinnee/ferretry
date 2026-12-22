/**
 * THE PHONE MERGE'S PER-BLOCK BUTTONS, as plain DOM: no CodeMirror here, so a test can press them without a merge view.
 */
/**
 * The per-block buttons of the phone's merge, worded as the rest of the screen is. In `unifiedMergeView` the library's "accept" keeps the
 * person's lines as they are and its "reject" puts the file's lines back, so: accept = Keep mine, reject = Use theirs.
 *
 * The library listens to a mouse press and nothing else, so a keyboard could never use them. Each button now runs its action
 * exactly ONCE per press, whichever way it came: the mouse (or a finger: `mousedown`), Enter or Space (`keydown`, whose default is
 * stopped so the browser does not also click), or an assistive technology's own click (`detail` 0). A click that follows a press
 * this button just ran is ignored, so a mouse press never runs it twice. A real button is in the Tab order.
 */
const PRESS_SETTLES_MS = 500;

/**
 * A press removes the block's buttons, and the focus that was on one falls to the page. So the focus is put back: on the button of the
 * same kind that took the pressed one's place (the next block's), or, when none is left, in the editor, where typing goes on. The editor
 * is focused only for a key (or an assistive technology's click): a finger's press must not raise the phone's keyboard.
 */
const keepFocus = (
  editor: Element | null,
  type: string,
  index: number,
  pressed: HTMLElement,
  toEditor: boolean,
): void => {
  if (editor === null) return;
  const place = (): boolean => {
    const buttons = editor.querySelectorAll<HTMLElement>(`.cm-chunkButtons button[name="${type}"]`);
    const next = buttons[index];
    // The pressed one still being there means the view has not drawn the result yet.
    if (next === pressed && pressed.isConnected) return false;
    if (next !== undefined) next.focus();
    else if (toEditor) editor.querySelector<HTMLElement>('.cm-content')?.focus();
    return true;
  };
  if (place()) return;
  const later =
    typeof requestAnimationFrame === 'function' ? requestAnimationFrame : (run: () => void) => setTimeout(run, 0);
  later(() => void place());
};

/**
 * A key held down repeats: the first press ran the action and moved the focus (on the last block, into the text), so the repeats would
 * land in the editor and type lines. They are swallowed until the key comes up (or the page loses focus), then the guard removes itself.
 */
const swallowRepeats = (key: string): void => {
  const stop = (event: KeyboardEvent): void => {
    if (event.key === key && event.repeat) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  const release = (): void => {
    document.removeEventListener('keydown', stop, true);
    document.removeEventListener('keyup', onUp, true);
    window.removeEventListener('blur', release);
  };
  const onUp = (event: KeyboardEvent): void => {
    if (event.key === key) release();
  };
  document.addEventListener('keydown', stop, true);
  document.addEventListener('keyup', onUp, true);
  window.addEventListener('blur', release);
};

export const blockButton = (type: 'accept' | 'reject', action: (event: MouseEvent) => void): HTMLElement => {
  const button = document.createElement('button');
  button.type = 'button';
  button.name = type;
  button.tabIndex = 0;
  button.textContent = type === 'accept' ? 'Keep mine' : 'Use theirs';
  let lastRun = Number.NEGATIVE_INFINITY;
  // The library's action only ever calls `preventDefault` on what it is handed, so a key's event serves.
  const run = (event: Event, byKey: boolean): void => {
    lastRun = event.timeStamp;
    const editor = button.closest('.cm-editor');
    const index =
      editor === null ? -1 : [...editor.querySelectorAll(`.cm-chunkButtons button[name="${type}"]`)].indexOf(button);
    action(event as MouseEvent);
    keepFocus(editor, type, index, button, byKey);
  };
  button.onmousedown = event => run(event, false);
  button.onkeydown = event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    if (event.repeat) return;
    swallowRepeats(event.key);
    run(event, true);
  };
  // Space clicks on release in some browsers: its release does nothing of its own either.
  button.onkeyup = event => {
    if (event.key === ' ' || event.key === 'Enter') event.preventDefault();
  };
  button.onclick = event => {
    event.preventDefault();
    if (event.detail === 0 && event.timeStamp - lastRun > PRESS_SETTLES_MS) run(event, true);
  };
  return button;
};
