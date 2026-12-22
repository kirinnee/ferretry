import type { InputCdpSession } from '../target/lib/fields.ts';

/** What the page-input seam may ask of a DevTools session. */
type Send = (method: string, params?: Readonly<Record<string, unknown>>) => Promise<unknown>;

/**
 * A page drawn at scale 2 or 3 (a phone is watching it sharply) has twice or three times the device pixels, and a CLIPPED
 * `Page.captureScreenshot` asks for its picture in DEVICE pixels: an agent would get a bigger picture of the same box
 * because someone else is looking. This session hands the clip back at CSS size by dividing the clip's own scale by the page's,
 * so what an agent's tool receives is the same at every scale. Every other call passes through untouched; at scale 1 so does this one.
 */
export function cssPixelSession(session: { readonly send: Send }, scale: number): InputCdpSession {
  if (scale === 1) return session as InputCdpSession;
  return {
    send: async (method, params) => {
      const clip = params?.clip;
      if (method !== 'Page.captureScreenshot' || typeof clip !== 'object' || clip === null)
        return await session.send(method, params);
      const own = (clip as { readonly scale?: unknown }).scale;
      return await session.send(method, {
        ...params,
        clip: { ...clip, scale: (typeof own === 'number' ? own : 1) / scale },
      });
    },
  };
}
