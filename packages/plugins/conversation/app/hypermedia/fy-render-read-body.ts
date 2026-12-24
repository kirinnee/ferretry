import { tolerateAuthoringNoise } from '../render/authoring-noise.ts';
import { parseFyRender } from '../render/fy-render.ts';
import type { FyRenderHostData } from './fy-render-data.ts';

/**
 * The body of a fence already decided to be a closed, exactly-`fy-render` one, read by the grammar. Its own file because
 * the grammar is the weight: the parser (a worker) imports it, and the page fetches it only for a quoted fence.
 */
export function readBody(body: string, generated: string | null): FyRenderHostData {
  const parsed = parseFyRender(tolerateAuthoringNoise(body));
  return parsed.ok
    ? { ok: true, body, reason: null, alt: parsed.block.alt, generated }
    : { ok: false, body, reason: parsed.reason, alt: null, generated };
}
