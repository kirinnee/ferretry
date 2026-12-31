/**
 * THE TIME CHARTS AND ANIMATIONS MAY TAKE OF THE PAGE. Durian lays both out on the page's own thread, every step of them at once: a few hundredths of
 * a second for what a ferret writes, up to a second for one that is built to be slow, and a text of strangers may hold many. So they are drawn ONE AT
 * A TIME, and the time that each really took is counted before the next is let in: {@link CAPACITY_MS} at once, filled again at a tenth of the time
 * that passes. One that finds no room left is a button, and a press draws it.
 */
const CAPACITY_MS = 1_500;
const REFILL = 0.1;

/** One drawing's place in the line. */
export interface DrawingTurn {
  /** It is drawn, and this is what it took: the next one's turn. */
  readonly took: (ms: number) => void;
  /** It is gone before it was drawn. */
  readonly leave: () => void;
}

export interface DrawingRoom {
  readonly now: () => number;
  /** Runs once the page has breathed: what a drawing does after it stands is over by then. */
  readonly later: (run: () => void) => void;
  /** Stands in line. `answer` is told once, when it is its turn: whether there is room to draw it. */
  readonly ask: (answer: (free: boolean) => void) => DrawingTurn;
  /** Counts a drawing that stood in no line: a press asked for it. */
  readonly took: (ms: number) => void;
}

export function drawingRoom(
  now: () => number = () => performance.now(),
  later: (run: () => void) => void = run => void setTimeout(run, 0),
): DrawingRoom {
  let left = CAPACITY_MS;
  let at = now();
  const line: ((free: boolean) => void)[] = [];
  let drawing: ((free: boolean) => void) | undefined;
  const fill = (): void => {
    const time = now();
    left = Math.min(CAPACITY_MS, left + (time - at) * REFILL);
    at = time;
  };
  const next = (): void => {
    while (drawing === undefined) {
      const answer = line.shift();
      if (answer === undefined) return;
      fill();
      const free = left > 0;
      if (free) drawing = answer;
      answer(free);
    }
  };
  const count = (ms: number): void => {
    fill();
    left -= ms;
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
        later(next);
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
