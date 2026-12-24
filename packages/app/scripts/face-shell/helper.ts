/**
 * What a face's code finds beside the plain language: `face(view, { css, tap, key })`. It runs in the FACE'S realm, so
 * nothing it does is a wall: the face may replace it. The walls are the frame's policy, the drawer's list and the
 * limits in `frame.ts`.
 */
import type { FromFace, ToFace } from './protocol.ts';

interface Acts {
  open(ferret: number): void;
  go(place: string): void;
  redraw(): void;
}

interface FaceOptions {
  readonly css?: string;
  tap?(name: string, acts: Acts): void;
  key?(key: string, acts: Acts): void;
}

export const installFace = (
  send: (message: FromFace) => void,
  listen: (hear: (message: ToFace) => void) => void,
): void => {
  let view: ((facts: unknown) => string) | null = null;
  let options: FaceOptions = {};
  let facts: unknown = null;
  const redraw = (): void => {
    if (view !== null && facts !== null) send({ css: options.css ?? '', html: String(view(facts)), kind: 'draw' });
  };
  const acts: Acts = {
    go: place => send({ kind: 'go', place }),
    open: ferret => send({ ferret, kind: 'open' }),
    redraw,
  };
  listen(message => {
    if (message.kind === 'ping') return send({ kind: 'pong' });
    if (message.kind === 'facts') facts = message.facts;
    if (message.kind === 'tap') options.tap?.(message.name, acts);
    if (message.kind === 'key') options.key?.(message.key, acts);
    redraw();
  });
  (globalThis as Record<string, unknown>).face = (next: (facts: unknown) => string, given: FaceOptions = {}): Acts => {
    view = next;
    options = given;
    redraw();
    return acts;
  };
};
