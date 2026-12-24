/** The first lines of the Worker a face runs in, after `TAKE_AWAY`; the face's own code follows in the same file. */
import type { FromFace } from '../../src/face/frame/port.ts';
import { FACE_LIMITS } from '../../src/fy-render/bounds.ts';
import { installFace } from './helper.ts';

const MOST = FACE_LIMITS.drawingBytes;

const scope = globalThis as unknown as Record<string, unknown> & {
  addEventListener(kind: 'message' | 'securitypolicyviolation', hear: (event: MessageEvent) => void): void;
};
/** The browser's own, handed in by `aroundPost` (`take-away.ts`) and gone from the Worker before this file runs. */
declare const FY_POST: (message: unknown) => void;
/**
 * THE ONLY WAY OUT, and it is narrow: a few short words and numbers, and one drawing of the size the frame reads. The face's code cannot
 * reach `FY_POST`, so nothing large is ever copied into the frame.
 */
const send = (message: FromFace): void => {
  const { kind, html, id, place, words, line } = message as Readonly<Record<string, unknown>>;
  if (html !== undefined && !(typeof html === 'string' && html.length <= MOST)) {
    FY_POST({ kind: 'failed', words: 'the drawing is too large' });
    return;
  }
  const short = (value: unknown): unknown => {
    if (typeof value === 'string' && value.length > 2_000) return 'a very long message';
    return typeof value === 'string' || typeof value === 'number' ? value : undefined;
  };
  FY_POST({ html, id: short(id), kind: short(kind), line: short(line), place: short(place), words: short(words) });
};
/** Every browser writes the address, the line and the column of a place in a script this way, each with other words around it. */
const lineOf = (error: unknown): number | undefined => {
  const place = /blob:[^\s)]*:(\d+):\d+/u.exec(error instanceof Error ? String(error.stack) : '');
  return place === null ? undefined : Number(place[1]);
};
/**
 * What the policy refuses (`new Function`, `import()`) writes a line on the page's own thread each time. This hears of it before the face can,
 * and each one counts as a message: too many in a second end the face.
 */
scope.addEventListener('securitypolicyviolation', () => FY_POST({ kind: 'pong' }));
const nothing = (): void => undefined;
/** The browser's own is gone (`take-away.ts`); a line that was left in the code must not end the face. */
scope.console = { debug: nothing, error: nothing, info: nothing, log: nothing, warn: nothing };
const hear = installFace(scope, send, lineOf);
scope.addEventListener('message', event => hear(event.data));
// The first answer: the script was read and nothing stood in the way of its first lines. An error before it means no face.
send({ kind: 'pong' });
