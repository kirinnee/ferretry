/** The first lines of the Worker a face runs in; the face's own code follows in the same file. */
import { installFace } from './helper.ts';

const scope = globalThis as unknown as {
  postMessage(message: unknown): void;
  addEventListener(kind: 'message', hear: (event: MessageEvent) => void): void;
};
const send = scope.postMessage.bind(scope);
installFace(send, hear => scope.addEventListener('message', event => hear(event.data)));
// The first answer: the script was read and nothing stood in the way of its first lines. An error before it means no face.
send({ kind: 'pong' });
