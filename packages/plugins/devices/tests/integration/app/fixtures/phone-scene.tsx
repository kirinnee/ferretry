/**
 * The browser entry for the phone tab over fake data: the REAL `PhonesPanel` inside a side pane, with no instance store (the tab row is the shell's) and a client that lists one
 * phone, opens it, and streams pictures it draws itself on a canvas (no real phone, no real worker).
 *
 *   ?theme=<family>-<mode>
 *   ?kind=android|ios|watchos
 *   ?holder=free|person
 *   ?ended=1   (the stream ends with a sentence after its first picture)
 *   ?refused=1 (the daemon refuses the list: no device grant)
 *   ?empty=1   (the list is empty: no phone is running on any worker)
 */
import type { PluginClient } from '@ferretry/kernel/manifest';
import { createRoot } from 'react-dom/client';
import { encodePictureChunks, type PhoneView } from '../../../../contract/index.ts';
import { PhonesPanel } from '../../../../app/features/phones-panel.tsx';

const params = new URLSearchParams(window.location.search);
document.documentElement.dataset.theme = params.get('theme') ?? 'studio-light';
const kind = (params.get('kind') ?? 'android') as PhoneView['kind'];
const SHAPES = { android: [360, 720], ios: [390, 844], ipados: [410, 570], watchos: [184, 224] } as const;
const [width, height] = SHAPES[kind];

const phone: PhoneView = {
  id: 'emu-1',
  kind,
  name: kind === 'android' ? 'Pixel 8 (emulator)' : kind === 'ios' ? 'iPhone 15 simulator' : 'Watch Series 9',
  width,
  height,
  worker: 'w1',
  workerName: kind === 'android' ? 'Android VM 1' : 'Mac mini',
  open: true,
  holder: params.get('holder') === 'person' ? 'person' : 'free',
  heldByYou: params.get('holder') === 'person',
};

/** A made-up app screen, drawn here: a status bar, a title and a few cards. Never a real screen. */
async function fakeScreen(): Promise<Uint8Array> {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
  ctx.fillStyle = '#f4f1ea';
  ctx.fillRect(0, 0, width, height);
  ctx.fillStyle = '#1f2a37';
  ctx.fillRect(0, 0, width, Math.round(height * 0.06));
  ctx.fillStyle = '#1f2a37';
  ctx.font = `bold ${Math.round(width * 0.07)}px sans-serif`;
  ctx.fillText('Test app', width * 0.06, height * 0.13);
  for (let row = 0; row < 4; row += 1) {
    ctx.fillStyle = row % 2 === 0 ? '#ffffff' : '#e3ecf7';
    ctx.fillRect(width * 0.06, height * (0.18 + row * 0.17), width * 0.88, height * 0.14);
  }
  const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.8));
  return new Uint8Array(await (blob as Blob).arrayBuffer());
}

const holder = { current: phone.holder };
const client: PluginClient = {
  call: (async (route: string) => {
    if (params.get('refused') === '1') {
      throw Object.assign(new Error('refused'), { status: 403, code: 'grant_required' });
    }
    if (route === 'GET /v1/devices' && params.get('empty') === '1') return { phones: [] };
    if (route === 'GET /v1/devices')
      return { phones: [{ ...phone, holder: holder.current, heldByYou: holder.current === 'person' }] };
    if (route.endsWith('/control')) {
      holder.current = holder.current === 'person' ? 'free' : 'person';
      return { holder: holder.current };
    }
    return { closed: true };
  }) as PluginClient['call'],
  subscribe: () => () => undefined,
  socket: (_key, _params, listeners) => {
    queueMicrotask(async () => {
      listeners.onOpen?.();
      for (const chunk of encodePictureChunks(1, width, height, await fakeScreen())) listeners.onFrame(chunk);
      if (params.get('ended') === '1') listeners.onClose('The worker disconnected.', 1000);
    });
    return { send: () => undefined, close: () => undefined };
  },
};

createRoot(document.getElementById('root') as HTMLElement).render(
  <div className="mx-auto flex h-[100dvh] max-w-[1280px] flex-col" data-case="phone-tab">
    <PhonesPanel client={client} pollMs={3_600_000} />
  </div>,
);
