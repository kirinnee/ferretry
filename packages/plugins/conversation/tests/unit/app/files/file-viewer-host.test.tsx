/**
 * The panel that shows a stored file beside the chat, in a DOM: the question above 100 MB, a break and Try again (which goes on from
 * what is loaded), a file that is gone, closing in the middle (no address is made for a panel that is gone), a kind that is only
 * offered for Download, a PDF that opens in a new tab, and Escape.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { interact, type Mounted, mount } from '@ferretry/app/testing';
import type { StoredFile } from '../../../../contract/index.ts';
import { DaemonCallError } from '../../../../app/composer/seam.ts';
import { FileViewerHost, plainText } from '../../../../app/files/file-viewer-host.tsx';
import { closeFileViewer, openFileViewer } from '../../../../app/files/file-viewer-store.ts';
import { READ_PIECE_BYTES } from '../../../../app/files/file-reader.ts';
import { fakeClient } from '../../../support/app/fake-client.ts';

const file = (over: Partial<StoredFile> = {}): StoredFile => ({
  id: `att_${'ab'.repeat(32)}`,
  filename: 'clip.mov',
  mime: 'video/quicktime',
  size: 1000,
  createdAt: '2026-12-26T00:00:00.000Z' as StoredFile['createdAt'],
  large: true,
  present: true,
  ...over,
});

const ROUTE = 'GET /v1/ferrets/:ferretId/attachments/:attachmentId/bytes';
const rangeOf = (headers: Record<string, string>): [number, number] =>
  (headers.range ?? '').replace('bytes=', '').split('-').map(Number) as [number, number];
const bytesFor = (headers: Record<string, string>, fill = 7): Uint8Array => {
  const [from, to] = rangeOf(headers);
  return new Uint8Array(to - from + 1).fill(fill);
};

const created: string[] = [];
const revoked: string[] = [];
const real = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
beforeEach(() => {
  created.length = 0;
  revoked.length = 0;
  URL.createObjectURL = () => {
    const url = `blob:test/${created.length}`;
    created.push(url);
    return url;
  };
  URL.revokeObjectURL = url => void revoked.push(url);
});

let view: Mounted | null = null;
afterEach(async () => {
  closeFileViewer();
  await view?.unmount();
  view = null;
  URL.createObjectURL = real.create;
  URL.revokeObjectURL = real.revoke;
});

const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 30; turn += 1) await interact(async () => await Promise.resolve());
};
const panel = (): HTMLElement | null => document.querySelector('[data-file-viewer]');
const textOfPanel = (): string => panel()?.textContent ?? '';
const open = async (client: ReturnType<typeof fakeClient>, target: StoredFile): Promise<void> => {
  view = await mount(<FileViewerHost client={client as never} daemon="d1" />);
  await interact(() => openFileViewer({ daemon: 'd1', ferret: 'F1', file: target }));
  await settle();
};
const press = async (label: string): Promise<void> => {
  const button = [...(panel()?.querySelectorAll('button') ?? [])].find(item => item.textContent?.includes(label));
  if (button === undefined) throw new Error(`no button "${label}" in: ${textOfPanel()}`);
  await interact(() => button.click());
  await settle();
};

describe('the file panel', () => {
  test('above 100 MB it asks first and loads nothing; the sentence says "then shown" for a clip and "then you can save it" for bytes', async () => {
    const client = fakeClient({ [ROUTE]: ({ headers }) => bytesFor(headers) });
    await open(client, file({ size: 150_000_000 }));
    expect(textOfPanel()).toContain('It is loaded first, then shown.');
    expect(client.calls).toEqual([]);
    closeFileViewer();
    await settle();
    await interact(() =>
      openFileViewer({
        daemon: 'd1',
        ferret: 'F1',
        file: file({ size: 150_000_000, mime: 'application/octet-stream', filename: 'disk.img' }),
      }),
    );
    await settle();
    expect(textOfPanel()).toContain('then you can save it.');
    expect(client.calls).toEqual([]);
  });

  test('a break stops the load with its sentence and a button; Try again goes on from what is loaded', async () => {
    const size = READ_PIECE_BYTES + 500;
    let second = 0;
    const client = fakeClient({
      [ROUTE]: ({ headers }) => {
        const [from] = rangeOf(headers);
        if (from > 0) second += 1;
        if (from > 0 && second === 1) throw new DaemonCallError(400, 'bad', 'The computer could not read that.');
        return bytesFor(headers);
      },
    });
    await open(client, file({ size, mime: 'video/mp4' }));
    expect(textOfPanel()).toContain('The computer could not read that.');
    expect(textOfPanel()).toContain('Try again');
    await press('Try again');
    const ranges = client.calls.map(call => call.headers.range);
    // The first 4 MiB were not asked for again.
    expect(ranges).toEqual([
      `bytes=0-${READ_PIECE_BYTES - 1}`,
      `bytes=${READ_PIECE_BYTES}-${size - 1}`,
      `bytes=${READ_PIECE_BYTES}-${size - 1}`,
    ]);
    expect(panel()?.querySelector('video')).not.toBeNull();
  });

  test('a file that is not on this computer says so', async () => {
    const client = fakeClient({
      [ROUTE]: () => {
        throw new DaemonCallError(404, 'attachment_not_found', 'gone');
      },
    });
    await open(client, file());
    expect(textOfPanel()).toContain('This file is not on this computer any more.');
  });

  test('closing in the middle stops the load and makes no address for a panel that is gone', async () => {
    let release: () => void = () => undefined;
    const client = fakeClient({
      [ROUTE]: async ({ headers }) => {
        await new Promise<void>(done => {
          release = done;
        });
        return bytesFor(headers);
      },
    });
    await open(client, file({ mime: 'text/plain', filename: 'a.txt' }));
    expect(textOfPanel()).toContain('of');
    closeFileViewer();
    await settle();
    release();
    await settle();
    expect(created).toEqual([]);
    expect(panel()).toBeNull();
  });

  test('a kind nobody knows is offered for Download only, and never drawn', async () => {
    const client = fakeClient({
      [ROUTE]: ({ headers }) => new Uint8Array(rangeOf(headers)[1] - rangeOf(headers)[0] + 1).fill(0),
    });
    await open(client, file({ mime: 'application/octet-stream', filename: 'blob.bin' }));
    expect(panel()?.querySelector('a[download]')).not.toBeNull();
    expect(panel()?.querySelector('iframe, video, audio, img, object, embed')).toBeNull();
    expect(panel()?.querySelector('pre')).toBeNull();
  });

  test('a small file of no known kind that is plainly text is shown as text, which cannot run', async () => {
    const text = 'name = "x"\n# fn main() {}\n<script>alert(1)</script>';
    const client = fakeClient({ [ROUTE]: () => new TextEncoder().encode(text) });
    await open(client, file({ mime: 'application/octet-stream', filename: 'a.toml', size: text.length }));
    expect(panel()?.querySelector('pre')?.textContent).toBe(text);
    expect(panel()?.querySelector('script')).toBeNull();
  });

  test('plainText: valid UTF-8 without a zero byte is text; anything else is not', async () => {
    expect(await plainText(new Blob([new TextEncoder().encode('héllo')]))).toBe('héllo');
    expect(await plainText(new Blob([new Uint8Array([0x68, 0x00, 0x69])]))).toBeUndefined();
    expect(await plainText(new Blob([new Uint8Array([0xff, 0xfe, 0xfd])]))).toBeUndefined();
  });

  test('a PDF is not put in a frame: it opens in a new tab or downloads', async () => {
    const client = fakeClient({ [ROUTE]: ({ headers }) => bytesFor(headers) });
    await open(client, file({ mime: 'application/pdf', filename: 'doc.pdf' }));
    expect(panel()?.querySelector('iframe')).toBeNull();
    expect(textOfPanel()).toContain('Open in a new tab');
    expect(textOfPanel()).toContain('Download');
  });

  test('a clip the browser cannot play says so and offers Download, never a black box', async () => {
    const client = fakeClient({ [ROUTE]: ({ headers }) => bytesFor(headers) });
    await open(client, file({ mime: 'video/mp4', filename: 'iphone.mov' }));
    const video = panel()?.querySelector('video');
    expect(video).not.toBeNull();
    await interact(() => {
      video?.dispatchEvent(new Event('error'));
    });
    await settle();
    expect(panel()?.querySelector('video')).toBeNull();
    expect(textOfPanel()).toContain('This browser cannot show this file.');
    expect(panel()?.querySelector('a[download]')).not.toBeNull();
  });

  test('Escape closes it, and the X is clear of the phone’s status bar', async () => {
    const client = fakeClient({ [ROUTE]: ({ headers }) => bytesFor(headers) });
    await open(client, file({ mime: 'image/png', filename: 'a.png' }));
    expect(panel()?.querySelector('header')?.className).toContain('pt-[env(safe-area-inset-top)]');
    expect(panel()?.className).toContain('pb-[env(safe-area-inset-bottom)]');
    await interact(() => {
      panel()?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    await settle();
    expect(panel()).toBeNull();
  });
});
