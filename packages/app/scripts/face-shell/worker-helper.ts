/** The first lines of the Worker a face runs in, after `TAKE_AWAY`; the face's own code follows in the same file. */
import { installFace } from './helper.ts';

const scope = globalThis as unknown as Record<string, unknown> & {
  postMessage(message: unknown): void;
  addEventListener(kind: 'message', hear: (event: MessageEvent) => void): void;
};
const send = scope.postMessage.bind(scope);
/** Every browser writes the address, the line and the column of a place in a script this way, each with other words around it. */
const lineOf = (error: unknown): number | undefined => {
  const place = /blob:[^\s)]*:(\d+):\d+/u.exec(error instanceof Error ? String(error.stack) : '');
  return place === null ? undefined : Number(place[1]);
};
const hear = installFace(scope, send, lineOf);
scope.addEventListener('message', event => hear(event.data));
// The first answer: the script was read and nothing stood in the way of its first lines. An error before it means no face.
send({ kind: 'pong' });
