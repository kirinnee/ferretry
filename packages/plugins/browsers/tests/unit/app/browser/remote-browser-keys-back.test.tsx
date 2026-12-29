import { afterEach, describe, expect, it } from 'bun:test';
import type { BrowserStatus } from '../../../../contract/wire/browser.ts';
import type { ReactElement } from 'react';
import { interact, mount, must, pressKey } from '@ferretry/app/testing';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import {
  type RemoteBrowserSocket,
  RemoteBrowserViewer,
} from '../../../../app/features/browser/remote-browser-viewer.tsx';
import type { BrowserDaemon } from '../../../../app/lib/scope.ts';
import { daemonConnection } from '../../../support/app/client.ts';
import { daemonSessionScope } from '../../../support/app/scope.ts';

class Wire implements RemoteBrowserSocket {
  readyState = 1;
  binaryType: BinaryType = 'blob';
  readonly #heard = new Map<string, ((event: Event) => void)[]>();
  addEventListener(type: string, listener: (event: Event) => void): void {
    this.#heard.set(type, [...(this.#heard.get(type) ?? []), listener]);
  }
  readonly sent: string[] = [];
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {
    this.readyState = 3;
  }
  say(data: ArrayBuffer | string): void {
    for (const listener of this.#heard.get('message') ?? []) listener(new MessageEvent('message', { data }));
  }
}

const status = (pageId = 'page-a'): BrowserStatus => ({
  sessionId: 'session-a',
  state: 'running',
  pages: [{ id: pageId, url: 'https://example.test', title: 'Example' }],
  activePageId: pageId,
  url: 'https://example.test',
  title: 'Example',
  canGoBack: false,
  canGoForward: false,
  pageState: 'ready',
  viewport: { width: 640, height: 480 },
  viewers: 1,
  persistentProfile: true,
  idleTimeoutSeconds: 60,
  capacity: { running: 1, maximum: 3 },
});
const picture = (pageId = 'page-a'): ArrayBuffer => {
  const id = new TextEncoder().encode(pageId);
  return new Uint8Array([0x46, 0x59, 0x42, 0x46, 1, 0, id.length, ...id, 1, 2]).buffer;
};
const STOPPED = (pageId = 'page-a'): string => JSON.stringify({ pictureStopped: pageId });

const daemonA = daemonConnection({ daemonId: 'daemon-a', grant: 'a' });
const daemonB = daemonConnection({ daemonId: 'daemon-b', grant: 'b' });
let left: (() => Promise<void>) | undefined;
afterEach(async () => {
  await left?.();
  left = undefined;
});

/** A person writes into the page: the picture is there, and the field for the keys has the focus. */
const writing = async () => {
  const wires: Wire[] = [];
  let at = 1_000;
  let pictures = 0;
  let keyboards = 0;
  const drawn = (now: BrowserStatus | null, daemon: BrowserDaemon = daemonA): ReactElement => (
    <div>
      <RemoteBrowserViewer
        daemon={daemon}
        scope={daemonSessionScope(daemon, 'session-a')}
        status={now}
        interactive
        socketFactory={() => {
          const wire = new Wire();
          wires.push(wire);
          return wire;
        }}
        createObjectUrl={() => {
          pictures += 1;
          return `blob:${pictures}`;
        }}
        revokeObjectUrl={() => undefined}
        now={() => at}
        onTouchInputFocus={() => {
          keyboards += 1;
        }}
      />
      <p id="beside">words beside the page</p>
      <input id="other" />
    </div>
  );
  const page = await mount(drawn(status()));
  left = page.unmount;
  const field = (): HTMLTextAreaElement | null => page.container.querySelector('textarea');
  const say = (data: ArrayBuffer | string) => interact(() => must(wires.at(-1), 'the wire').say(data));
  await say(picture());
  await interact(() => must(field(), 'the field').focus());
  expect(document.activeElement).toBe(field());
  return {
    ...page,
    field,
    say,
    show: (now: BrowserStatus | null, daemon?: BrowserDaemon) => page.render(drawn(now, daemon)),
    keyboards: () => keyboards,
    sent: () => must(wires.at(-1), 'the wire').sent,
    later: (ms: number) => {
      at += ms;
    },
    hasKeys: () => field() !== null && document.activeElement === field(),
  };
};

describe('who was writing into the remote page goes on writing when its picture comes back', () => {
  it('after the picture stopped', async () => {
    const { say, field, hasKeys } = await writing();
    await say(STOPPED());
    expect(field()).toBeNull();
    await say(picture());
    expect(hasKeys()).toBe(true);
  });

  it('after a moment in which no page was named', async () => {
    const { show, say, field, hasKeys } = await writing();
    await show(null);
    expect(field()).toBeNull();
    await show(status());
    await say(picture());
    expect(hasKeys()).toBe(true);
  });

  it('also when the letters went on meanwhile, but not a key that was held down all the time', async () => {
    const { say, field, hasKeys, sent, container } = await writing();
    await interact(() => pressKey(must(field(), 'the field'), 'a', { code: 'KeyA' }));
    await say(STOPPED());
    await interact(() => pressKey(document.body, 'b', { code: 'KeyB' }));
    await say(picture());
    expect(hasKeys()).toBe(true);
    await interact(() => must(container.querySelector('img'), 'the picture').dispatchEvent(new Event('load')));
    const before = sent().length;
    await interact(() => pressKey(must(field(), 'the field'), 'a', { code: 'KeyA', repeat: true }));
    expect(sent()).toHaveLength(before);
    await interact(() => pressKey(must(field(), 'the field'), 'c', { code: 'KeyC' }));
    expect(sent().at(-1)).toContain('"KeyC"');
  });

  it('never after another page stood there in between', async () => {
    const { show, say, field, hasKeys } = await writing();
    await show(status('page-b'));
    await say(picture('page-b'));
    expect(hasKeys()).toBe(false);
    await show(status());
    await say(picture());
    expect([field() !== null, hasKeys()]).toEqual([true, false]);
  });

  it('never when the picture comes back late, or the window itself is not the one in front', async () => {
    const own = rememberOwn(document, 'hasFocus');
    try {
      for (const [waits, isFront, has] of [
        [9_999, true, true],
        [10_001, true, false],
        [1, false, false],
      ] as const) {
        const { say, hasKeys, later, unmount } = await writing();
        await say(STOPPED());
        later(waits);
        document.hasFocus = () => isFront;
        await say(picture());
        expect([waits, isFront, hasKeys()]).toEqual([waits, isFront, has]);
        document.hasFocus = () => true;
        await unmount();
      }
    } finally {
      own();
    }
  });

  it('never for another page, nor for the same name on another computer', async () => {
    for (const [pageId, daemon] of [
      ['page-b', daemonA],
      ['page-a', daemonB],
    ] as const) {
      const { show, say, field, hasKeys, unmount } = await writing();
      await show(status(pageId), daemon);
      await say(picture(pageId));
      expect([field() !== null, hasKeys()]).toEqual([true, false]);
      await unmount();
    }
  });

  it('never when the person has gone elsewhere meanwhile, by a press, by a key that leads away, or into another field (the chat, the address)', async () => {
    const press = (container: HTMLElement): void => {
      must(container.querySelector('#beside'), 'the words').dispatchEvent(new Event('pointerdown', { bubbles: true }));
    };
    const focus = (container: HTMLElement): void =>
      must(container.querySelector<HTMLElement>('#other'), 'the input').focus();
    const tab = (): void => pressKey(document.body, 'Tab');
    for (const goes of [press, focus, tab]) {
      const { say, container, field, hasKeys, unmount } = await writing();
      await say(STOPPED());
      await interact(() => goes(container));
      await say(picture());
      expect([field() !== null, hasKeys()]).toEqual([true, false]);
      await unmount();
    }
  });

  it('never for one who was not writing', async () => {
    const { say, field, hasKeys } = await writing();
    await interact(() => must(field(), 'the field').blur());
    await say(STOPPED());
    await say(picture());
    expect([field() !== null, hasKeys()]).toEqual([true, false]);
  });
});

describe('a press over a picture that has come and is not painted yet', () => {
  const kinds = (sent: readonly string[]) => sent.map(line => (JSON.parse(line) as { type: string }).type);
  /** What a browser does with a press nobody took away: the thing under it gets the focus. */
  const press = (container: HTMLElement, pointerType: 'mouse' | 'touch') =>
    interact(() => {
      const surface = must(container.querySelector('canvas'), 'the picture');
      surface.setPointerCapture = () => undefined;
      surface.hasPointerCapture = () => false;
      const event = (type: string) =>
        new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 1, pointerType });
      if (surface.dispatchEvent(event('pointerdown'))) surface.focus();
      surface.dispatchEvent(event('pointerup'));
    });
  const paints = (container: HTMLElement) =>
    interact(() => must(container.querySelector('img'), 'the picture').dispatchEvent(new Event('load')));

  it('goes nowhere and takes no focus, also when it is painted afterwards; the next one arrives and brings the focus', async () => {
    const { field, sent, container, hasKeys } = await writing();
    await interact(() => must(field(), 'the field').blur());
    await press(container, 'mouse');
    expect([kinds(sent()), hasKeys()]).toEqual([[], false]);
    await paints(container);
    expect([kinds(sent()), hasKeys()]).toEqual([[], false]);
    await press(container, 'mouse');
    expect([kinds(sent()), hasKeys()]).toEqual([['mousePressed', 'mouseReleased'], true]);
  });

  it('a finger opens no keyboard with it either', async () => {
    const { field, sent, container, hasKeys, keyboards } = await writing();
    await interact(() => must(field(), 'the field').blur());
    await press(container, 'touch');
    expect([kinds(sent()), hasKeys(), keyboards()]).toEqual([[], false, 0]);
    await paints(container);
    await press(container, 'touch');
    expect([kinds(sent()), keyboards()]).toEqual([['mousePressed', 'mouseReleased'], 1]);
  });

  it('leaves the keys to who was writing already: the field they write into is still the chosen one', async () => {
    const { say, sent, container, hasKeys } = await writing();
    await say(STOPPED());
    await say(picture());
    await press(container, 'mouse');
    expect([kinds(sent()), hasKeys()]).toEqual([[], true]);
  });
});
