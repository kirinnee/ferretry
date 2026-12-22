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

export const blockButton = (type: 'accept' | 'reject', action: (event: MouseEvent) => void): HTMLElement => {
  const button = document.createElement('button');
  button.type = 'button';
  button.name = type;
  button.tabIndex = 0;
  button.textContent = type === 'accept' ? 'Keep mine' : 'Use theirs';
  let lastRun = Number.NEGATIVE_INFINITY;
  // The library's action only ever calls `preventDefault` on what it is handed, so a key's event serves.
  const run = (event: Event): void => {
    lastRun = event.timeStamp;
    action(event as MouseEvent);
  };
  button.onmousedown = run;
  button.onkeydown = event => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    if (!event.repeat) run(event);
  };
  // Space clicks on release in some browsers: its release does nothing of its own either.
  button.onkeyup = event => {
    if (event.key === ' ' || event.key === 'Enter') event.preventDefault();
  };
  button.onclick = event => {
    event.preventDefault();
    if (event.detail === 0 && event.timeStamp - lastRun > PRESS_SETTLES_MS) run(event);
  };
  return button;
};
