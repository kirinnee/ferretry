/**
 * Moves a drawn message box to another place of the page as it is: the same elements, so its words, a file on its way up and a running dictation go on.
 * A browser that can move an element without taking it out (`moveBefore`) keeps the caret by itself; elsewhere it is put back where it was.
 */

type Movable = Element & { readonly moveBefore?: (node: Node, before: Node | null) => void };

interface Caret {
  readonly field: HTMLElement;
  readonly put: () => void;
}

const caretIn = (box: HTMLElement): Caret | undefined => {
  const field = document.activeElement;
  if (!(field instanceof HTMLElement) || !box.contains(field)) return undefined;
  if (field instanceof HTMLTextAreaElement) {
    const { selectionStart, selectionEnd } = field;
    return { field, put: () => field.setSelectionRange(selectionStart, selectionEnd) };
  }
  const selection = document.getSelection();
  const range = selection !== null && selection.rangeCount > 0 ? selection.getRangeAt(0) : undefined;
  const at =
    range === undefined
      ? undefined
      : ([range.startContainer, range.startOffset, range.endContainer, range.endOffset] as const);
  return { field, put: () => (at === undefined ? undefined : selection?.setBaseAndExtent(...at)) };
};

export const moveBox = (box: HTMLElement, place: Element): void => {
  if (box.parentElement === place) return;
  const caret = caretIn(box);
  const { moveBefore } = place as Movable;
  if (moveBefore !== undefined && box.isConnected && place.isConnected) moveBefore.call(place, box, null);
  else place.append(box);
  if (caret === undefined || document.activeElement === caret.field) return;
  caret.field.focus({ preventScroll: true });
  caret.put();
};
