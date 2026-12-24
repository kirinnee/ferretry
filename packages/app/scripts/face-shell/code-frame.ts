/**
 * THE FALLBACK'S HIDDEN FRAME: runs the face's code in a page nobody sees. It is as open as today's `html` frame: the code can
 * send this frame to another address, prerender, and use WebRTC. That is why it is only the fallback, and only ever holds
 * what level 1 holds.
 */
import { installFace } from './helper.ts';

const announce = setInterval(() => window.parent.postMessage({ kind: 'shell-ready' }, '*'), 50);
const begin = (event: MessageEvent): void => {
  const [port] = event.ports;
  if (event.source !== window.parent || event.data?.kind !== 'init' || port === undefined) return;
  window.removeEventListener('message', begin);
  clearInterval(announce);
  installFace(
    message => port.postMessage(message),
    hear => {
      port.onmessage = ({ data }) => hear(data);
    },
  );
  const script = document.createElement('script');
  script.textContent = event.data.source;
  document.body.appendChild(script);
};
window.addEventListener('message', begin);
