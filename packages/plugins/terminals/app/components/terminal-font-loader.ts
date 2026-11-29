/**
 * Registers and loads the bundled terminal face BEFORE an emulator measures its cells.
 *
 * ORDER IS THE WHOLE POINT. xterm measures a cell once, when it opens, and again only when its font
 * options change. A face that finishes loading after that measurement is drawn into cells sized for
 * the fallback — the same spaced-out text as no face at all — so the deck awaits this before it
 * constructs the emulator rather than adding the face and hoping.
 *
 * Loading never fails the terminal and never holds it hostage: a face that cannot be fetched, or that never
 * answers (a blocked or dropped font request), leaves the theme's own stack after `FONT_WAIT_MS`, which is
 * what every terminal had before this existed. Nothing waits on a font to show text.
 */

import { CODE_FACE_URLS } from '@ferretry/app';
import { TERMINAL_FONT_FACE } from '../lib/terminal-font.ts';

const { regular: regularFace, bold: boldFace } = CODE_FACE_URLS;

/** How long a terminal waits for its face before it opens with the theme's own stack (the browser's own font block period). */
export const FONT_WAIT_MS = 3000;

/** The two browser facilities this needs, injected so a test can stand in for both. */
export interface TerminalFontEnvironment {
  readonly fonts: Pick<FontFaceSet, 'add'> | undefined;
  readonly createFace: ((family: string, source: string, weight: string) => Pick<FontFace, 'load'>) | undefined;
}

const browserEnvironment = (): TerminalFontEnvironment => ({
  fonts: typeof document === 'undefined' ? undefined : document.fonts,
  createFace:
    typeof FontFace === 'undefined'
      ? undefined
      : (family, source, weight) => new FontFace(family, `url("${source}")`, { weight, style: 'normal' }),
});

/** One load per page, however many terminals open: the faces are added to the document once. */
export function terminalFontLoader(
  environment: () => TerminalFontEnvironment,
  waitMs: number = FONT_WAIT_MS,
): () => Promise<void> {
  let loading: Promise<void> | undefined;
  return () => {
    loading ??= (async () => {
      const { fonts, createFace } = environment();
      if (fonts === undefined || createFace === undefined) return;
      const faces = [
        createFace(TERMINAL_FONT_FACE, regularFace, '400'),
        createFace(TERMINAL_FONT_FACE, boldFace, '700'),
      ];
      const loaded = Promise.all(
        faces.map(async face => {
          const loadedFace = await face.load();
          fonts.add(loadedFace);
        }),
      ).catch(() => undefined);
      let giveUp: ReturnType<typeof setTimeout> | undefined;
      const patience = new Promise<void>(resolve => {
        giveUp = setTimeout(resolve, waitMs);
      });
      await Promise.race([loaded, patience]);
      clearTimeout(giveUp);
    })();
    return loading;
  };
}

export const loadTerminalFont = terminalFontLoader(browserEnvironment);
