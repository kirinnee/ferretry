import { tolerateAuthoringNoise } from '../render/authoring-noise.ts';
import { FACE_FILE_START, parseFyRender } from '../render/fy-render.ts';
import type { FyRenderHostData } from './fy-render-data.ts';

/**
 * The body of a fence already decided to be a closed, exactly-`fy-render` one, read by the grammar. Its own file because
 * the grammar is the weight: only the parser (a worker) imports it, so the transcript does not.
 */
export function readBody(body: string, generated: string | null): FyRenderHostData {
  const parsed = parseFyRender(tolerateAuthoringNoise(body));
  return parsed.ok
    ? {
        ok: true,
        body,
        reason: null,
        alt: parsed.block.alt,
        generated,
        face: parsed.block.type === 'html' && FACE_FILE_START.test(parsed.block.payload),
      }
    : { ok: false, body, reason: parsed.reason, alt: null, generated };
}
