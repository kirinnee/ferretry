/** The app of the proof: mounts frames as the app would, and notes what they do. Read as one JSON value by the driver. */

interface Mount {
  readonly kind: 'face' | 'fallback' | 'raw' | 'today';
  readonly shell: string;
  readonly codeShell?: string;
  readonly source?: string;
  readonly html?: string;
  readonly css?: string;
  readonly box?: readonly [number, number, number, number];
}

interface Mounted {
  readonly frames: HTMLIFrameElement[];
  readonly events: Record<string, number>;
  readonly last: Record<string, unknown>;
  loads: number;
  probed: unknown;
  port: MessagePort | null;
  beat: number | null;
  endedAfter: number | null;
  readonly began: number;
}

const mounted = new Map<string, Mounted>();
const heardByApp: string[] = [];
let slowest = 0;
let slowestPicture = 0;
let picture = performance.now();
const eachPicture = (): void => {
  const now = performance.now();
  slowestPicture = Math.max(slowestPicture, now - picture);
  picture = now;
  requestAnimationFrame(eachPicture);
};
requestAnimationFrame(eachPicture);
let since = performance.now();
const pauses: string[] = [];
let before = performance.now();
setInterval(() => {
  const now = performance.now();
  slowest = Math.max(slowest, now - before);
  if (now - before > 100) pauses.push(`${Math.round(now - before)} ms at ${Math.round(now - since)}`);
  before = now;
}, 10);

/** The frame itself may die (a Worker that ate all memory takes its process along): then no word comes, and that is the word. */
setInterval(() => {
  for (const record of mounted.values())
    if (record.endedAfter === null && record.beat !== null && performance.now() - record.beat > 5_000) {
      record.endedAfter = performance.now() - record.began;
      record.last.ended = { why: 'the frame itself went silent' };
    }
}, 500);

const text = document.createElement('textarea');
text.id = 'ours';
text.style.cssText = 'position:fixed;left:700px;top:20px;width:400px;height:200px';
document.body.append(text);

const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('face-meeting') : null;
if (channel !== null) {
  channel.onmessage = event => heardByApp.push(`broadcast ${event.data}`);
  setInterval(() => channel.postMessage('app'), 200);
}
if (typeof caches === 'object') {
  const listen = async (): Promise<void> => {
    const meeting = await caches.open('face-meeting');
    await meeting.put('https://meeting.test/app', new Response('x'));
    setInterval(async () => {
      for (const { url } of await meeting.keys()) if (!url.endsWith('/app')) heardByApp.push(`cache ${url}`);
    }, 300);
  };
  void listen();
}

const frameOf = (box: readonly [number, number, number, number], hidden = false): HTMLIFrameElement => {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts');
  frame.referrerPolicy = 'no-referrer';
  const [x, y, w, h] = box;
  frame.style.cssText = hidden
    ? 'display:none'
    : `position:fixed;left:${x}px;top:${y}px;width:${w}px;height:${h}px;border:0`;
  if (hidden) {
    frame.inert = true;
    frame.tabIndex = -1;
    frame.setAttribute('aria-hidden', 'true');
  }
  return frame;
};

/** Resolves when the shell has said it is there: identity by `source`, never by origin. */
const shellReady = (frame: HTMLIFrameElement): Promise<void> =>
  new Promise(done => {
    const listen = (event: MessageEvent): void => {
      if (event.source !== frame.contentWindow || event.data?.kind !== 'shell-ready') return;
      window.removeEventListener('message', listen);
      done();
    };
    window.addEventListener('message', listen);
  });

const load = (frame: HTMLIFrameElement, url: string, record: Mounted): void => {
  document.body.append(frame);
  frame.addEventListener('load', () => {
    record.loads += 1;
  });
  frame.src = url;
};

const mount = async (id: string, what: Mount): Promise<void> => {
  const frame = frameOf(what.box ?? [0, 0, 600, 400]);
  const record: Mounted = {
    beat: null,
    began: performance.now(),
    endedAfter: null,
    events: {},
    frames: [frame],
    last: {},
    loads: 0,
    port: null,
    probed: null,
  };
  mounted.set(id, record);
  const ready = shellReady(frame);
  const channelToFrame = new MessageChannel();
  record.port = channelToFrame.port1;
  channelToFrame.port1.onmessage = ({ data }) => {
    record.events[data.kind] = (record.events[data.kind] ?? 0) + 1;
    if (data.kind === 'beat') record.beat = performance.now();
    record.last[data.kind] = data;
    if (data.kind === 'ended') record.endedAfter = performance.now() - record.began;
  };
  if (what.kind === 'fallback') {
    const hidden = frameOf([0, 0, 0, 0], true);
    record.frames.push(hidden);
    const both = new MessageChannel();
    const hiddenReady = shellReady(hidden);
    load(frame, what.shell, record);
    load(hidden, what.codeShell ?? '', record);
    await Promise.all([ready, hiddenReady]);
    frame.contentWindow?.postMessage({ kind: 'init' }, '*', [channelToFrame.port2, both.port1]);
    record.port.postMessage({ facts: { ferrets: [] }, kind: 'start' });
    hidden.contentWindow?.postMessage({ kind: 'init', source: what.source }, '*', [both.port2]);
    return;
  }
  load(frame, what.shell, record);
  await ready;
  if (what.kind === 'raw')
    return void frame.contentWindow?.postMessage({ css: what.css, html: what.html, kind: 'write' }, '*');
  frame.contentWindow?.postMessage({ kind: 'init' }, '*', [channelToFrame.port2]);
  if (what.kind === 'today')
    record.port.postMessage({ kind: 'render-html', paint: null, source: what.source, theme: 'dark' });
  else record.port.postMessage({ facts: { ferrets: [] }, kind: 'start', source: what.source });
};

let probes = 0;
const probe = (id: string, ask: object): void => {
  const record = mounted.get(id);
  const frame = record?.frames[0];
  if (record === undefined || frame === undefined) return;
  record.probed = null;
  probes += 1;
  const mine = probes;
  const listen = (event: MessageEvent): void => {
    if (event.source !== frame.contentWindow || event.data?.kind !== 'probed' || event.data.id !== mine) return;
    window.removeEventListener('message', listen);
    record.probed = event.data.value;
  };
  window.addEventListener('message', listen);
  frame.contentWindow?.postMessage({ ...ask, id: mine, kind: 'probe' }, '*');
};

const api = {
  forget: (): string => {
    slowest = 0;
    slowestPicture = 0;
    picture = performance.now();
    pauses.length = 0;
    before = performance.now();
    since = before;
    return 'forgotten';
  },
  mount: (id: string, what: Mount): string => {
    void mount(id, what);
    return 'mounting';
  },
  probe: (id: string, ask: object): string => {
    probe(id, ask);
    return 'asked';
  },
  read: (id: string): string => {
    const record = mounted.get(id);
    return JSON.stringify(
      record === undefined
        ? null
        : {
            endedAfter: record.endedAfter,
            events: record.events,
            last: record.last,
            loads: record.loads,
            probed: record.probed,
          },
    );
  },
  state: (): string =>
    JSON.stringify({
      focus: document.activeElement?.id ?? '',
      heardByApp: [...new Set(heardByApp)],
      secure: isSecureContext,
      pauses,
      slowest,
      slowestPicture,
      typed: text.value,
      url: location.pathname,
    }),
  unmount: (id: string): string => {
    for (const frame of mounted.get(id)?.frames ?? []) frame.remove();
    mounted.delete(id);
    return 'gone';
  },
};

export type ProofPage = typeof api;
(window as unknown as { proof: ProofPage }).proof = api;
