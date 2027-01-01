import { scrollerOf } from '@ferretry/app/ui';

/**
 * THE BOX A WHOLE TEXT IS SCROLLED IN: the chat's, an item's page, a full screen; `null`, the window, when none is. How far a part is from what is read is
 * measured around it. Around the window the distance is lost in the chat, whose soft edge (a mask) cuts off all that lies outside. Around a box INSIDE the
 * text, a grid that scrolls sideways, every part in it would count as near however far away the grid is.
 */
export const readingBox = (part: Element): HTMLElement | null => scrollerOf(part.closest('.fy-hm') ?? part);
