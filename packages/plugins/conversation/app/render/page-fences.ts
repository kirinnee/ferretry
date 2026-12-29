/**
 * THE DOOR A PAGE IS LENT: the same fence door as the chat's, narrower (owner, 2026-12-27: "Kirin wants to see things, not read
 * source"; version 4 drew diagrams in agenda tabs). A topic tab and an agenda tab draw an `fy-render` block, and a `mermaid` fence
 * (its slot goes through this door), by the same sandbox frame and the same `<img>` sink the chat uses: no second renderer, no
 * second cap.
 *
 * WHAT A PAGE DOES NOT DRAW, and shows as the plain code it is:
 *  - a picture, video, recording or PDF named by `src:` — an `https` one would tell that server who read the page, and a `media:` or
 *    `@path` one is read as a ferret, which a page does not have (a page that belongs to a ferret or a project may get `@file` later);
 *  - a `map`, which loads its tiles from another server for the same reason;
 *  - an `html` block that runs script: a page is stored text that other people and devices read later, so author JavaScript stays out;
 *  - a `task` or `board` pointer, which needs the chat's board host (this door has none).
 * What stays: `mermaid`, `chart`, `svg`, `lottie`, an inline `image` and a static `html` fragment, each carrying its data in the block.
 *
 * A block is still drawn only when it comes near the screen, and its height is remembered (`fy-render-block.tsx`,
 * `fy-render-height-memory.ts`), so ten blocks cost a page nothing at opening.
 */

import type { ReferenceFences } from '@ferretry/app';
import { fyRenderFences, fyRenderFenceBody } from './fences.tsx';
import {
  type FyRenderParsedBlock,
  fyRenderPresentation,
  isFyRenderEmbedBlock,
  isFyRenderMediaBlock,
  parseFyRender,
} from './fy-render.ts';

/** Whether a PAGE leaves this block as code. Pure: the whole rule of the narrower door. */
export function pageRefusesBlock(block: FyRenderParsedBlock): boolean {
  if (isFyRenderEmbedBlock(block)) return true;
  if (isFyRenderMediaBlock(block)) return true;
  if (block.type === 'map') return true;
  return fyRenderPresentation(block) === 'interactive';
}

const chatDoor = fyRenderFences();

const door = (refuses: (block: FyRenderParsedBlock) => boolean): ReferenceFences => ({
  draw: argument => {
    const body = fyRenderFenceBody(argument.node);
    const parsed = body === null ? null : parseFyRender(body);
    if (parsed?.ok !== true || refuses(parsed.block)) return null;
    return chatDoor.draw(argument);
  },
});

/** The door Conversation lends a page (`ProvidedProse`, when the surface asks for illustrations). Module-level: it must be stable. */
export const PAGE_FENCES: ReferenceFences = door(pageRefusesBlock);

/**
 * THE DOOR OF A TEXT THAT ANYBODY MAY HAVE WRITTEN (a file of a project, a pull request's text): a diagram and a chart, and nothing else. Both are made
 * of words and numbers by our own renderers, in our own colours. No markup and no picture of the author's: one could look like a part of the app.
 */
export const DIAGRAM_FENCES: ReferenceFences = door(block => block.type !== 'mermaid' && block.type !== 'chart');
