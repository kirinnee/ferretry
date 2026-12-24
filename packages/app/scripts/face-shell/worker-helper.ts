/** The first lines of the Worker a face runs in, after `TAKE_AWAY`; the face's own code follows in the same file. */
import type { FromFace } from '../../src/face/frame/port.ts';
import { FACE_LIMITS } from '../../src/fy-render/bounds.ts';
import { installFace } from './helper.ts';

const MOST = FACE_LIMITS.drawingBytes;

const scope = globalThis as unknown as Record<string, unknown> & {
  postMessage(message: unknown): void;
  addEventListener(kind: 'message', hear: (event: MessageEvent) => void): void;
};
const post = scope.postMessage.bind(scope);
/**
 * THE ONLY WAY OUT, and it is narrow: a few short words and numbers, and one drawing of the size the frame reads. The face's code cannot
 * reach `post`, and the browser's own `postMessage` is taken away below, so nothing large is ever copied into the frame.
 */
const send = (message: FromFace): void => {
  const { kind, html, id, place, words, line } = message as Readonly<Record<string, unknown>>;
  if (html !== undefined && !(typeof html === 'string' && html.length <= MOST)) {
    post({ kind: 'failed', words: 'the drawing is too large' });
    return;
  }
  const short = (value: unknown): unknown => {
    if (typeof value === 'string' && value.length > 2_000) return 'a very long message';
    return typeof value === 'string' || typeof value === 'number' ? value : undefined;
  };
  post({ html, id: short(id), kind: short(kind), line: short(line), place: short(place), words: short(words) });
};
/** Every browser writes the address, the line and the column of a place in a script this way, each with other words around it. */
const lineOf = (error: unknown): number | undefined => {
  const place = /blob:[^\s)]*:(\d+):\d+/u.exec(error instanceof Error ? String(error.stack) : '');
  return place === null ? undefined : Number(place[1]);
};
const hear = installFace(scope, send, lineOf);
scope.addEventListener('message', event => hear(event.data));
// The first answer: the script was read and nothing stood in the way of its first lines. An error before it means no face.
send({ kind: 'pong' });
