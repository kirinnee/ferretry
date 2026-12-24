import type { FY_RENDER_HTML_TOKENS } from '../../src/fy-render/html-kit.ts';

/**
 * WHAT A FACE LOOKS LIKE BEFORE ITS OWN CSS: the app's colours and type, buttons a finger can hit, and the whole window to draw in. In a layer,
 * so any rule of the face beats it.
 */
export const FACE_LOOK = `@layer fy {
  *, *::before, *::after { box-sizing: border-box }
  html, body, #face { height: 100%; margin: 0 }
  html {
    color: var(--fg, CanvasText); background: var(--bg, Canvas); accent-color: var(--accent);
    font: var(--text-base, 14px)/var(--leading-base, 1.5) var(--font-body, system-ui, sans-serif);
    -webkit-text-size-adjust: 100%; -webkit-tap-highlight-color: transparent; overflow-wrap: anywhere;
  }
  body { overflow: hidden }
  #face { overflow: auto; overscroll-behavior: contain }
  h1, h2, h3, h4 { margin: 0 0 .4em; line-height: 1.25 }
  p { margin: 0 0 .6em }
  img, svg, canvas { max-width: 100% }
  button {
    appearance: none; min-height: 44px; min-width: 44px; padding: 8px 14px; font: inherit; color: var(--fg, inherit);
    background: var(--surface-2, transparent); border: 1px solid var(--border-strong, currentColor);
    border-radius: var(--radius-control, 8px); cursor: pointer; touch-action: manipulation;
  }
  [data-open], [data-go], [data-tap] { cursor: pointer }
  :focus-visible { outline: 3px solid var(--accent, Highlight); outline-offset: 2px }
  fy-part { display: block; min-height: 120px }
  fy-ferret { display: inline-block }
}`;

export const faceTokenName = (name: (typeof FY_RENDER_HTML_TOKENS)[number]): string => `--${name}`;
