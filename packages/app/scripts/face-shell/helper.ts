/**
 * THE LANGUAGE OF A FACE (`face.d.ts` in Conversation's contract), as it runs beside the ferret's code in the Worker. It runs in the FACE'S
 * realm, so nothing it does is a wall: the face may replace it. The walls are the frame's policy, the drawer's list and the
 * limits in `frame.ts`.
 *
 * ONE DRAWING AT A TIME: the frame says `next` when it has dealt with one, so a slow phone gets fewer drawings and never a queue of them.
 */
import type { FromFace, ToFace } from '../../src/face/frame/port.ts';
import type { FaceKey, FacePlace, FaceWorld } from '../../src/fy-render/bounds.ts';

interface Glide {
  from: number;
  to: number;
  began: number;
  seconds: number;
  seen: boolean;
}
type Tapped = (at: { readonly x: number; readonly y: number; readonly value: string }) => void;

/** `lineOf`: the line of the Worker's file an error came from; the frame knows where the face's own lines begin in it. */
export const installFace = (
  scope: Record<string, unknown>,
  send: (message: FromFace) => void,
  lineOf: (error: unknown) => number | undefined,
): ((message: ToFace) => void) => {
  let draw: ((world: FaceWorld) => unknown) | null = null;
  let world: FaceWorld | null = null;
  let shown = true;
  let drawing = false;
  let waiting = false;
  let changed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const values = new Map<string, unknown>();
  const taps = new Map<string, Tapped>();
  const glides = new Map<string, Glide>();
  let pressed: ((key: FaceKey) => void) | null = null;

  const failed = (error: unknown): void => {
    const line = lineOf(error);
    const words = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    send({ kind: 'failed', words, ...(line === undefined ? {} : { line }) });
  };
  const attempt = (run: () => void): void => {
    try {
      run();
    } catch (error) {
      failed(error);
    }
  };

  const paint = (): void => {
    timer = null;
    if (draw === null || world === null || !shown || waiting) return;
    changed = false;
    let moving = false;
    for (const glide of glides.values()) glide.seen = false;
    drawing = true;
    try {
      const html = draw(world);
      if (typeof html !== 'string') throw new TypeError('face(...) must return HTML as text');
      waiting = true;
      send({ html, kind: 'draw' });
    } catch (error) {
      failed(error);
    }
    drawing = false;
    const now = Date.now();
    for (const [name, glide] of glides)
      if (!glide.seen) glides.delete(name);
      else if (now - glide.began < glide.seconds * 1_000) moving = true;
    if (moving) soon();
  };
  /** Not faster than sixty a second, and many changes at once are one drawing. */
  const soon = (): void => {
    changed = true;
    if (timer === null) timer = setTimeout(paint, 16);
  };

  const outside = (word: string): void => {
    if (drawing)
      throw new Error(`${word}(...) belongs outside face(...): here it would start again with every drawing`);
  };

  const words: Record<string, unknown> = {
    close: () => send({ kind: 'close' }),
    every: (seconds: number, run: () => void) => {
      outside('every');
      setInterval(() => (shown ? attempt(run) : undefined), Math.max(100, Number(seconds) * 1_000 || 1_000));
    },
    face: (next: (world: FaceWorld) => unknown) => {
      if (typeof next !== 'function') throw new TypeError('face(...) takes a function: face(world => html)');
      draw = next;
      soon();
    },
    glide: (name: string, target: number, seconds: number): number => {
      const now = Date.now();
      const known = glides.get(name);
      if (known === undefined || world?.still === true || !Number.isFinite(target)) {
        glides.set(name, { began: 0, from: target, seconds: 0, seen: true, to: target });
        return target;
      }
      const at = (glide: Glide): number => {
        const part = glide.seconds <= 0 ? 1 : Math.min(1, (now - glide.began) / (glide.seconds * 1_000));
        // Slow, fast, slow: what is moved this way looks alive.
        return glide.from + (glide.to - glide.from) * part * part * (3 - 2 * part);
      };
      if (known.to !== target)
        Object.assign(known, { began: now, from: at(known), seconds: Math.max(0, Number(seconds) || 0), to: target });
      known.seen = true;
      return at(known);
    },
    go: (place: FacePlace) => send({ kind: 'go', place }),
    key: (run: (key: FaceKey) => void) => {
      pressed = run;
    },
    open: (id: number) => send({ id, kind: 'open' }),
    state: (name: string, start: unknown) => {
      if (!values.has(name)) values.set(name, start);
      const change = (next: unknown): void => {
        const before = values.get(name);
        const after = typeof next === 'function' ? next(before) : next;
        if (Object.is(before, after)) return;
        values.set(name, after);
        soon();
      };
      return [values.get(name), change];
    },
    steady: (text: string): number => {
      let hash = 2_166_136_261;
      for (const letter of String(text)) hash = Math.imul(hash ^ (letter.codePointAt(0) ?? 0), 16_777_619);
      hash = Math.imul(hash ^ (hash >>> 15), 2_246_822_507);
      return ((hash ^ (hash >>> 13)) >>> 0) / 4_294_967_296;
    },
    tap: (name: string, run: Tapped) => {
      taps.set(String(name), run);
    },
  };
  // `close` and `open` have other meanings in a Worker or a page; in a face they are ours.
  for (const [word, does] of Object.entries(words))
    Object.defineProperty(scope, word, { configurable: true, value: does, writable: true });
  Object.defineProperty(scope, 'fyFaceFailed', { value: failed });

  return message => {
    if (message.kind === 'ping') {
      send({ kind: 'pong' });
      return;
    }
    if (message.kind === 'next') {
      waiting = false;
      // Something changed while the frame was busy: `paint` came and went without a drawing.
      if (changed) soon();
      return;
    }
    if (message.kind === 'world') {
      world = message.world;
      soon();
      return;
    }
    if (message.kind === 'shown') {
      shown = message.shown;
      if (changed) soon();
      return;
    }
    if (message.kind === 'key') {
      const { key } = message;
      attempt(() => pressed?.(key));
      return;
    }
    const { name, value, x, y } = message;
    const run = taps.get(name);
    if (run === undefined)
      send({ kind: 'failed', words: `nothing listens to data-tap="${name}": add tap('${name}', ...)` });
    else attempt(() => run({ value, x, y }));
  };
};
