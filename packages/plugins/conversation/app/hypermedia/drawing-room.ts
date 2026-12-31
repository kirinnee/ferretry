/**
 * THE TIME CHARTS AND ANIMATIONS MAY TAKE OF THE PAGE. Durian lays both out on the page's own thread, every step of them at once: a few hundredths of
 * a second for what a ferret writes, up to a second for one that is built to be slow, and a text of strangers may hold many. So they are drawn ONE AT
 * A TIME, and the time that each really took is counted before the next is let in: {@link CAPACITY_MS} at once, filled again at a tenth of the time
 * that passes. ONE THAT FINDS NO ROOM LEFT WAITS, and is drawn by itself when there is room again; where that is more than a moment it is told
 * so, and a press draws it at once.
 */
const CAPACITY_MS = 1_500;
const REFILL = 0.1;
/** A wait shorter than this is told to nobody: a button that is gone again at once is only a flicker. */
const MOMENT_MS = 1_000;

/** One drawing's place in the line. */
export interface DrawingTurn {
  /** It is drawn, and this is what it took: the next one's turn. */
  readonly took: (ms: number) => void;
  /** It is gone before it was drawn. */
  readonly leave: () => void;
}

export interface DrawingRoom {
  readonly now: () => number;
  /** Runs once `ms` have passed. After none the page has breathed: what a drawing does after it stands is over by then. */
  readonly later: (run: () => void, ms: number) => void;
  /** Stands in line. `answer` is told `true` when it is its turn to be drawn, and `false` before that, each time it has to wait for more than a moment. */
  readonly ask: (answer: (free: boolean) => void) => DrawingTurn;
  /** Counts a drawing that stood in no line: a press asked for it. */
  readonly took: (ms: number) => void;
}

export function drawingRoom(
  now: () => number = () => performance.now(),
  later: (run: () => void, ms: number) => void = (run, ms) => void setTimeout(run, ms),
): DrawingRoom {
  let left = CAPACITY_MS;
  let at = now();
  const line: ((free: boolean) => void)[] = [];
  let drawing: ((free: boolean) => void) | undefined;
  let waits = false;
  const fill = (): void => {
    const time = now();
    left = Math.min(CAPACITY_MS, left + (time - at) * REFILL);
    at = time;
  };
  const next = (): void => {
    if (drawing !== undefined || line.length === 0) return;
    fill();
    if (left > 0) {
      drawing = line.shift();
      drawing?.(true);
      return;
    }
    const wait = Math.ceil(-left / REFILL) + 1;
    if (wait > MOMENT_MS) for (const answer of [...line]) answer(false);
    if (waits) return;
    waits = true;
    later(() => {
      waits = false;
      next();
    }, wait);
  };
  /** A phone put away in the middle of a drawing comes back with minutes on its clock, so what is owed has an end: 15 seconds until the next. */
  const count = (ms: number): void => {
    fill();
    left = Math.max(-CAPACITY_MS, left - ms);
  };
  return {
    now,
    later,
    took: count,
    ask: answer => {
      line.push(answer);
      next();
      const end = (): void => {
        if (drawing !== answer) return;
        drawing = undefined;
        later(next, 0);
      };
      return {
        took: ms => {
          count(ms);
          end();
        },
        leave: () => {
          const place = line.indexOf(answer);
          if (place >= 0) line.splice(place, 1);
          end();
        },
      };
    },
  };
}

/** The page has one room, for every chart and animation on it. */
export const pageRoom = drawingRoom();
