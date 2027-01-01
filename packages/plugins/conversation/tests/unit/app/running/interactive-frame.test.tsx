/**
 * WHAT THE PAGE DOES WITH THE FRAME: whose words it believes, what it hands over, and when it ends one. That the frame itself is closed is the browser's,
 * and is measured in one (`tests/integration/app/interactive-frame.security.test.ts`).
 */
import { afterEach, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, must, settleUntil } from '@ferretry/app/testing';
import { rememberOwn } from '@ferretry/std/testing/own-property';
import {
  type FrameEnd,
  InteractiveFrame,
  type InteractiveFrameProps,
} from '../../../../app/running/interactive-frame.tsx';

ensureDom();
const views: Mounted[] = [];
afterEach(async () => {
  for (const view of views.splice(0)) await view.unmount();
});

const PAGE = '<button>count</button><script>let n = 0;</script>';
const DARK = { scheme: 'dark', tokens: { fg: 'rgb(1, 2, 3)' } } as const;
const LIGHT = { scheme: 'light', tokens: { fg: 'rgb(9, 9, 9)' } } as const;
const LONG = { readyMs: 60_000, lifeMs: 60_000, stallMs: 60_000 };

/** The name a page's own `load` goes by in these rows: happy-dom sends loads of its own, and a row says itself when a page has loaded. */
const ROW_LOAD = 'row-load';

const show = async (more: Partial<InteractiveFrameProps> = {}) => {
  const seen = { ends: [] as FrameEnd[], heights: [] as number[], ready: 0 };
  const given: string[] = [];
  const listening: boolean[] = [];
  let hears = false;
  const putAddressBack = rememberOwn(HTMLIFrameElement.prototype, 'src');
  const putListenBack = rememberOwn(HTMLIFrameElement.prototype, 'addEventListener');
  const listen = HTMLIFrameElement.prototype.addEventListener;
  // The address is only written down, with whether anybody was listening by then: happy-dom would try to load it.
  Object.defineProperty(HTMLIFrameElement.prototype, 'src', {
    configurable: true,
    set: (value: string) => {
      given.push(value);
      listening.push(hears);
    },
  });
  HTMLIFrameElement.prototype.addEventListener = function (
    this: HTMLIFrameElement,
    ...args: Parameters<typeof listen>
  ) {
    if (args[0] === 'load') {
      hears = true;
      return listen.call(this, ROW_LOAD, args[1], args[2]);
    }
    return listen.apply(this, args);
  } as typeof listen;
  const element = (props: Partial<InteractiveFrameProps> = {}) => (
    <InteractiveFrame
      height={null}
      onEnd={why => void seen.ends.push(why)}
      onHeight={height => void seen.heights.push(height)}
      onReady={() => {
        seen.ready += 1;
      }}
      page={PAGE}
      paint={DARK}
      ready={false}
      times={LONG}
      title="A counter"
      {...more}
      {...props}
    />
  );
  const view = await mount(element() as never);
  views.push(view);
  putAddressBack();
  putListenBack();
  const frame = must(view.container.querySelector('iframe'), 'the frame');
  const ports: MessagePort[] = [];
  const got: unknown[] = [];
  const inside = {
    postMessage: (_said: unknown, _to: string, moved: readonly MessagePort[]) => {
      for (const port of moved) {
        port.onmessage = event => void got.push(event.data);
        ports.push(port);
      }
    },
  };
  Object.defineProperty(frame, 'contentWindow', { configurable: true, value: inside });
  const say = (data: unknown, source: unknown = inside) =>
    interact(() => void window.dispatchEvent(Object.assign(new MessageEvent('message', { data }), { source })));
  const tell = async (data: unknown) => {
    ports[0]?.postMessage(data);
    await interact(() => Bun.sleep(5));
  };
  const load = () => interact(() => void frame.dispatchEvent(new Event(ROW_LOAD)));
  return { view, frame, seen, given, listening, ports, got, say, tell, load, element };
};

it('is an opaque frame that a key can enter, pointed at its shell only when somebody listens', async () => {
  const { frame, given, listening } = await show();
  expect(frame.getAttribute('sandbox')).toBe('allow-scripts');
  expect(frame.getAttribute('referrerpolicy')).toBe('no-referrer');
  expect(frame.title).toBe('A counter');
  expect(given).toEqual(['/fy-render-html.html']);
  expect(listening).toEqual([true]);
});

it('hands its page over once, to its own window only, as data and with the paint', async () => {
  const { say, ports, got } = await show();
  await say({ kind: 'shell-ready' }, { postMessage: () => {} });
  await say({ kind: 'shell-ready' }, null);
  await say({ kind: 'rendered', width: 1, height: 1 });
  expect(ports).toHaveLength(0);
  await say({ kind: 'shell-ready' });
  await say({ kind: 'shell-ready' });
  expect(ports).toHaveLength(1);
  await settleUntil(() => got.length > 0, 'the page', interact);
  expect(got).toEqual([
    { kind: 'render-html', layout: { fullscreen: false }, paint: DARK, source: PAGE, theme: 'dark' },
  ]);
});

it('a new theme paints the running page, and does not start it again', async () => {
  const { say, view, element, got, ports, given } = await show();
  await say({ kind: 'shell-ready' });
  await view.render(element({ paint: LIGHT }) as never);
  await settleUntil(() => got.length > 1, 'the paint', interact);
  expect(got.at(-1)).toEqual({ kind: 'paint', paint: LIGHT });
  expect([ports.length, given.length]).toEqual([1, 1]);
});

it('believes a height and a first drawing, holds the height to its most, and passes over the rest', async () => {
  const { say, tell, seen } = await show();
  await say({ kind: 'shell-ready' });
  await tell({ kind: 'height', height: 120 });
  await tell({ kind: 'height', height: 16_000 });
  await tell({ kind: 'height', height: -1 });
  await tell({ kind: 'rendered', width: 300, height: 120 });
  expect(seen.heights[0]).toBe(120);
  expect(seen.heights).toHaveLength(2);
  expect(seen.heights[1]).toBeLessThan(16_000);
  expect(seen.ready).toBe(1);
  expect(seen.ends).toEqual([]);
});

it('ends when it opens another page: the shell is the first load, any other is not ours', async () => {
  const { load, seen } = await show();
  await load();
  expect(seen.ends).toEqual([]);
  await load();
  await load();
  expect(seen.ends).toEqual(['navigation']);
});

it('ends when the page fails, once', async () => {
  const { say, tell, seen } = await show();
  await say({ kind: 'shell-ready' });
  await tell({ kind: 'error', message: 'no', class: 'render' });
  await tell({ kind: 'error', message: 'no', class: 'render' });
  expect(seen.ends).toEqual(['failed']);
});

it('ends when its shell never comes, when its time is over, and when it gives no sign of life', async () => {
  const none = await show({ times: { ...LONG, readyMs: 10 } });
  await settleUntil(() => none.seen.ends.length > 0, 'no shell', interact);
  expect(none.seen.ends).toEqual(['startup']);
  const old = await show({ times: { ...LONG, lifeMs: 10 } });
  await settleUntil(() => old.seen.ends.length > 0, 'its time', interact);
  expect(old.seen.ends).toEqual(['lifetime']);
  const hung = await show({ times: { ...LONG, stallMs: 20 } });
  await hung.say({ kind: 'shell-ready' });
  await hung.tell({ kind: 'rendered', width: 300, height: 120 });
  await settleUntil(() => hung.seen.ends.length > 0, 'no sign', interact);
  expect(hung.seen.ends).toEqual(['unresponsive']);
});
