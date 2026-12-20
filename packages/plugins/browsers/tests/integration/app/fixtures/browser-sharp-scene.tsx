/**
 * The browser entry for "a phone watches the page sharply": the REAL `RemoteBrowserPane` (its hook, its viewer and its chrome)
 * over a fake transport and a socket that hands it ONE frame of a fake page, drawn by this scene the way the daemon draws it at
 * `?scale=` (1 = 390x700 pixels, 2 = 780x1400, the same page at twice the pixels, in the daemon's own envelope: version 1 at
 * scale 1, version 2 above). Nothing reads a network; every word on the fake page is invented.
 *
 *   ?theme=<palette>-<mode>&scale=1|2
 *
 * `window.__sendSharp()` then hands it a second frame, the same page at scale 2: what the daemon sends once the page has stopped moving,
 * so a test can look at what the swap from the soft picture to the sharp one moves.
 */

import type { PluginClient } from '@ferretry/kernel/manifest';
import { createRoot } from 'react-dom/client';
import '../../../../app/features/browser/browser.css';
import { RemoteBrowserPane } from '../../../../app/features/browser/remote-browser-pane.tsx';
import type { RemoteBrowserSocket } from '../../../../app/features/browser/remote-browser-viewer.tsx';
import type { RemoteBrowserTransport } from '../../../../app/hooks/use-remote-browser.ts';
import { type BrowserDaemon, browserSessionScope } from '../../../../app/lib/scope.ts';
import type { BrowserStatus } from '../../../../contract/wire/browser.ts';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const scale = Number(params.get('scale') ?? '1');
const WIDTH = 390;
const HEIGHT = 700;
/** Where the fake page's 1 CSS px hairline sits, so the test can look at it. */
const HAIRLINE_TOP = 100;

const daemon: BrowserDaemon = { daemonId: 'daemon-sharp', client: {} as PluginClient };
const scope = browserSessionScope(daemon, 'sharp-session');

const status = {
  sessionId: 'sharp-session',
  state: 'running',
  url: 'https://example.invalid/claims',
  title: 'Claims',
  pages: [{ id: 'p1', url: 'https://example.invalid/claims', title: 'Claims' }],
  activePageId: 'p1',
  canGoBack: false,
  canGoForward: false,
  pageState: 'ready',
  viewport: { width: WIDTH, height: HEIGHT, ...(scale > 1 ? { scale } : {}) },
  viewers: 1,
  persistentProfile: true,
  idleTimeoutSeconds: 900,
  capacity: { running: 1, maximum: 3 },
} as unknown as BrowserStatus;

const transport: RemoteBrowserTransport = {
  readStatus: async () => status,
  runAction: async () => ({ status }),
};

/** The fake page, laid out in CSS pixels and drawn at `scale` device pixels each: a heading, lines of text, one hairline. */
async function fakePageFrame(scale: number): Promise<ArrayBuffer> {
  const canvas = document.createElement('canvas');
  canvas.width = WIDTH * scale;
  canvas.height = HEIGHT * scale;
  const ctx = canvas.getContext('2d');
  if (ctx === null) throw new Error('no canvas');
  ctx.scale(scale, scale);
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.fillStyle = '#111';
  ctx.font = 'bold 24px sans-serif';
  ctx.fillText('Claims', 20, 56);
  ctx.fillRect(20, HAIRLINE_TOP, 300, 1);
  ctx.font = '14px sans-serif';
  for (let line = 0; line < 12; line += 1)
    ctx.fillText(`Claim ${line + 1}: a small fake line of text, 0123456789`, 20, 140 + line * 22);
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.9));
  if (blob === null) throw new Error('no jpeg');
  const jpeg = new Uint8Array(await blob.arrayBuffer());
  const id = new TextEncoder().encode('p1');
  const header = scale > 1 ? 8 : 7;
  const bytes = new Uint8Array(header + id.length + jpeg.length);
  bytes.set([0x46, 0x59, 0x42, 0x46, scale > 1 ? 2 : 1]);
  new DataView(bytes.buffer).setUint16(5, id.length, false);
  if (scale > 1) bytes[7] = scale * 4;
  bytes.set(id, header);
  bytes.set(jpeg, header + id.length);
  return bytes.buffer;
}

/** The one display the pane opened, so the test can hand it the sharp picture later. */
let display: FakeDisplay | undefined;

/** A display that opens and shows the one fake frame. */
class FakeDisplay implements RemoteBrowserSocket {
  readyState = 0;
  binaryType: BinaryType = 'arraybuffer';
  readonly #listeners = new Map<string, ((event: Event) => void)[]>();

  constructor() {
    display = this;
    void fakePageFrame(scale).then(frame => {
      this.readyState = 1;
      for (const listener of this.#listeners.get('open') ?? []) listener(new Event('open'));
      this.deliver(frame);
    });
  }

  deliver(frame: ArrayBuffer): void {
    for (const listener of this.#listeners.get('message') ?? []) listener(new MessageEvent('message', { data: frame }));
  }

  addEventListener(type: 'open' | 'message' | 'close' | 'error', listener: (event: Event) => void): void {
    this.#listeners.set(type, [...(this.#listeners.get(type) ?? []), listener]);
  }

  send(): void {}

  close(): void {
    this.readyState = 3;
  }
}

(window as unknown as { __sendSharp: () => Promise<void> }).__sendSharp = async () => {
  display?.deliver(await fakePageFrame(2));
};

createRoot(document.getElementById('root') as HTMLElement).render(
  <div className="h-full">
    <RemoteBrowserPane
      daemon={daemon}
      scope={scope}
      transport={transport}
      schedule={() => () => undefined}
      socketFactory={() => new FakeDisplay()}
    />
  </div>,
);
