/**
 * THE BROWSER'S TOP LAYER, for what must stand above everything the page draws: a manual popover, shown by hand. It is never
 * dismissed by the browser and never moves the focus; an older browser without it draws the layer in the page.
 */

/** Whether this browser has the top layer for a popover: the layer is shown by hand (`showPopover`) and never dismisses itself. */
export const hasTopLayer = (): boolean =>
  typeof HTMLElement !== 'undefined' && typeof HTMLElement.prototype.showPopover === 'function';

/** Whether the browser has this layer in its top layer now (a browser that cannot say has it not). */
function inTopLayer(node: HTMLElement): boolean {
  try {
    return node.matches(':popover-open');
  } catch {
    return false;
  }
}

/**
 * Put a layer (an open menu, the Quote button) into the top layer; a layer that is shown already is left alone. A browser that refuses loses the
 * popover mark: a holder with the mark that is not shown is hidden by the browser, without it the layer is drawn in the page.
 */
export function showInTopLayer(node: HTMLElement | null): void {
  if (node === null || !hasTopLayer() || !node.hasAttribute('popover') || inTopLayer(node)) return;
  try {
    node.showPopover();
  } catch {
    node.removeAttribute('popover');
  }
}
