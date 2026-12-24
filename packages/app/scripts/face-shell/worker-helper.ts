/** The first lines of the Worker a face runs in; the face's own code follows in the same file. */
import { installFace } from './helper.ts';

const scope = globalThis as unknown as {
  postMessage(message: unknown): void;
  addEventListener(kind: 'message', hear: (event: MessageEvent) => void): void;
};
const send = scope.postMessage.bind(scope);
installFace(send, hear => scope.addEventListener('message', event => hear(event.data)));
