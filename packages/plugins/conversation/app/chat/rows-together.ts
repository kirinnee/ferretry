import type { ObjectView } from '@ferretry/app';

/** How long after a draw the rows that follow wait for each other. Short enough that nobody sees it, longer than a slow phone draws. */
export const TOGETHER_MS = 100;

/** `next` only adds to what is drawn: the same live log. Anything else (another log, gone, a lost link) is said at once. */
const goesOn = (drawn: ObjectView | undefined, next: ObjectView): boolean =>
  drawn !== undefined &&
  drawn.status === 'live' &&
  next.status === 'live' &&
  drawn.value !== undefined &&
  next.value !== undefined &&
  drawn.generation === next.generation &&
  drawn.version?.epoch === next.version?.epoch;

/**
 * ROWS THAT COME CLOSE TOGETHER ARE DRAWN TOGETHER. A chat opened again gets what it missed row by row, and a draw for each held the last words
 * back until all the others had been drawn one after the other. The first row is drawn at once, as always; those within {@link TOGETHER_MS}
 * after it are one more draw, of the log as it is then. Nothing is dropped: the log holds every row.
 */
export function rowsTogether(
  read: () => ObjectView | undefined,
  draw: (object: ObjectView) => void,
): { readonly heard: () => void; readonly stop: () => void } {
  let drawn: ObjectView | undefined;
  let drawnAt = Number.NEGATIVE_INFINITY;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = (): void => {
    clearTimeout(timer);
    timer = undefined;
  };
  const now = (object: ObjectView): void => {
    stop();
    drawn = object;
    drawnAt = performance.now();
    draw(object);
    // The chat draws at the end of this turn. Counted from there, a phone whose draw takes longer than the wait still draws them together.
    queueMicrotask(() => {
      if (drawn === object) drawnAt = performance.now();
    });
  };
  return {
    heard: () => {
      const object = read();
      if (object === undefined || object === drawn) return;
      const left = drawnAt + TOGETHER_MS - performance.now();
      if (left <= 0 || !goesOn(drawn, object)) return now(object);
      timer ??= setTimeout(() => {
        const last = read();
        timer = undefined;
        if (last !== undefined) now(last);
      }, left);
    },
    stop,
  };
}
