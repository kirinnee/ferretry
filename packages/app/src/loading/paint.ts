import { FY_RENDER_HTML_PAGE_TOKENS, FY_RENDER_HTML_TOKENS } from '../fy-render/html-kit.ts';
import type { FramePaint } from './wall-wire.ts';

/**
 * WHAT A WALLED PLUGIN FRAME PAINTS ITSELF WITH: the reader's mode and the app's theme tokens (the same listed set the
 * shell of an `interactive` part is sent, `html-kit.ts`) as computed where the frame sits, plus the column's ink and font.
 * Values only — data the shell admits one by one; never a stylesheet, never a resource, nothing of the app beyond what is
 * already on screen. Re-read on every theme switch.
 */
const PAGE = new Set<string>(FY_RENDER_HTML_PAGE_TOKENS);

export function framePaint(element: Element | null, scheme: FramePaint['scheme']): FramePaint {
  if (element === null) return { scheme, tokens: {} };
  try {
    const own = getComputedStyle(element);
    const tokens: Record<string, string> = { 'page-fg': own.color, 'page-font': own.fontFamily };
    for (const name of FY_RENDER_HTML_TOKENS) {
      if (PAGE.has(name)) continue;
      const value = own.getPropertyValue(`--${name}`).trim();
      if (value !== '') tokens[name] = value;
    }
    for (const name of Object.keys(tokens)) if (tokens[name] === '') delete tokens[name];
    return { scheme, tokens };
  } catch {
    return { scheme, tokens: {} };
  }
}
