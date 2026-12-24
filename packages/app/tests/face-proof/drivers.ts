/**
 * The three browsers behind one small surface: open, read a value, a real click, real typing. Chrome is started plainly and
 * spoken to over its own protocol, NOT through Playwright, which switches features off (prefetching among them) and so could
 * hide a door. Firefox and Safari are driven by their own WebDriver servers. Playwright's WebKit is not Safari.
 */
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface Driver {
  readonly name: string;
  open(url: string): Promise<void>;
  /** An expression whose value is a string. */
  read(expression: string): Promise<string>;
  click(x: number, y: number): Promise<void>;
  /** One real key press after the other; `gap` milliseconds between them. */
  type(keys: readonly string[], gap: number): Promise<void>;
  close(): Promise<void>;
}

const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));
/** `geckodriver` and `safaridriver` take a number and offer no way to read back one they chose. A taken one never answers. */
const driverPort = (): number => 49_152 + Math.floor(Math.random() * 16_000);

const until = async <T>(what: string, ask: () => Promise<T | null>, ms = 30_000): Promise<T> => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) {
    const value = await ask().catch(() => null);
    if (value !== null) return value;
  }
  throw new Error(`${what} was not ready in ${ms} ms`);
};

export const startChrome = async (extra: readonly string[] = []): Promise<Driver> => {
  const binary = Bun.which('google-chrome') ?? Bun.which('chromium');
  if (binary === null) throw new Error('no Chrome here');
  const profile = await mkdtemp(join(tmpdir(), 'face-chrome-'));
  const child = Bun.spawn(
    [
      binary,
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--no-first-run',
      '--window-size=1280,900',
      '--ignore-certificate-errors',
      ...extra,
      'about:blank',
    ],
    { stderr: 'ignore', stdout: 'ignore' },
  );
  const port = await until(
    'Chrome',
    async () => (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split('\n')[0] ?? null,
  );
  const base = `http://127.0.0.1:${port}`;
  const version = await until(
    'Chrome',
    async () => (await (await fetch(`${base}/json/version`)).json()).Browser as string,
  );
  const target = await until('a Chrome page', async () => {
    const pages = (await (await fetch(`${base}/json/list`)).json()) as { type: string; webSocketDebuggerUrl: string }[];
    return pages.find(page => page.type === 'page') ?? null;
  });
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((done, fail) => {
    socket.onopen = done;
    socket.onerror = fail;
  });
  let last = 0;
  let crashed = false;
  const asked = new Map<number, (message: { result?: unknown; error?: { message: string } }) => void>();
  socket.onmessage = event => {
    const message = JSON.parse(String(event.data));
    if (message.method === 'Inspector.targetCrashed') crashed = true;
    asked.get(message.id)?.(message);
  };
  const call = (method: string, params: object = {}): Promise<Record<string, unknown>> =>
    new Promise((done, fail) => {
      if (crashed) return fail(new Error('the page crashed'));
      last += 1;
      const id = last;
      const timer = setTimeout(() => fail(new Error(`${method}: no answer in 30 s`)), 30_000);
      asked.set(id, message => {
        clearTimeout(timer);
        asked.delete(id);
        if (message.error) fail(new Error(message.error.message));
        else done(message.result as Record<string, unknown>);
      });
      socket.send(JSON.stringify({ id, method, params }));
    });
  await call('Page.enable');
  await call('Inspector.enable');
  const codes: Record<string, [string, number]> = {
    ' ': ['Space', 32],
    ArrowUp: ['ArrowUp', 38],
    Enter: ['Enter', 13],
  };
  return {
    click: async (x, y) => {
      for (const type of ['mouseMoved', 'mousePressed', 'mouseReleased'])
        await call('Input.dispatchMouseEvent', {
          button: type === 'mouseMoved' ? 'none' : 'left',
          clickCount: 1,
          type,
          x,
          y,
        });
    },
    close: async () => {
      socket.close();
      child.kill();
      await child.exited;
      await rm(profile, { force: true, recursive: true }).catch(() => undefined);
    },
    name: version,
    open: async url => {
      crashed = false;
      await call('Page.navigate', { url });
      await sleep(300);
    },
    read: async expression => {
      const result = (await call('Runtime.evaluate', { expression, returnByValue: true })) as {
        result?: { value?: unknown };
        exceptionDetails?: { exception?: { description?: string } };
      };
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? 'the page threw');
      return String(result.result?.value);
    },
    type: async (keys, gap) => {
      for (const key of keys) {
        const [code, number] = codes[key] ?? [`Key${key.toUpperCase()}`, key.toUpperCase().charCodeAt(0)];
        const text = key.length === 1 ? key : key === 'Enter' ? '\r' : undefined;
        const press = { code, key, windowsVirtualKeyCode: number };
        await call('Input.dispatchKeyEvent', { ...press, text, type: text === undefined ? 'rawKeyDown' : 'keyDown' });
        await call('Input.dispatchKeyEvent', { ...press, type: 'keyUp' });
        await sleep(gap);
      }
    },
  };
};

/** W3C WebDriver, in as little as this needs. `safaridriver` holds ONE session, so `close` must always run. */
const startWebDriver = async (command: readonly string[], port: number, capabilities: object): Promise<Driver> => {
  const child = Bun.spawn([...command], { stderr: 'ignore', stdout: 'ignore' });
  const base = `http://127.0.0.1:${port}`;
  const call = async (method: string, path: string, body?: object): Promise<unknown> => {
    const response = await fetch(`${base}${path}`, {
      headers: { 'content-type': 'application/json' },
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const parsed = (await response.json()) as { value?: { error?: string; message?: string } };
    if (!response.ok) throw new Error(`WebDriver ${path}: ${parsed.value?.error}: ${parsed.value?.message}`);
    return parsed.value;
  };
  try {
    await until('the driver', async () => ((await call('GET', '/status')) as { ready?: boolean }).ready || null);
    const made = (await call('POST', '/session', { capabilities: { alwaysMatch: capabilities } })) as {
      sessionId: string;
      capabilities: { browserName: string; browserVersion: string };
    };
    const session = `/session/${made.sessionId}`;
    // The app of the proof stands at fixed places: the window must hold them.
    await call('POST', `${session}/window/rect`, { height: 900, width: 1_280, x: 0, y: 0 });
    const act = (actions: object[]): Promise<unknown> => call('POST', `${session}/actions`, { actions });
    const named: Record<string, string> = { ArrowUp: '\uE013', Enter: '\uE007' };
    return {
      click: async (x, y) => {
        await act([
          {
            actions: [
              { duration: 0, type: 'pointerMove', x, y },
              { button: 0, type: 'pointerDown' },
              { button: 0, type: 'pointerUp' },
            ],
            id: 'mouse',
            parameters: { pointerType: 'mouse' },
            type: 'pointer',
          },
        ]);
      },
      close: async () => {
        await call('DELETE', session).catch(() => undefined);
        child.kill();
        await child.exited;
      },
      name: `${made.capabilities.browserName} ${made.capabilities.browserVersion}`,
      open: async url => {
        await call('POST', `${session}/url`, { url });
      },
      read: async expression =>
        String(await call('POST', `${session}/execute/sync`, { args: [], script: `return ${expression};` })),
      type: async (keys, gap) => {
        await act([
          {
            actions: keys.flatMap(key => [
              { type: 'keyDown', value: named[key] ?? key },
              { type: 'keyUp', value: named[key] ?? key },
              { duration: gap, type: 'pause' },
            ]),
            id: 'keys',
            type: 'key',
          },
        ]);
      },
    };
  } catch (error) {
    child.kill();
    throw error;
  }
};

export const startFirefox = (): Promise<Driver> => {
  const port = driverPort();
  return startWebDriver(['geckodriver', '--port', String(port)], port, {
    acceptInsecureCerts: true,
    browserName: 'firefox',
    'moz:firefoxOptions': {
      args: ['-headless', '--width=1280', '--height=900'],
      prefs: {
        // Marionette's own profile switches prefetching off, which would hide doors: put a person's defaults back.
        'network.dns.disablePrefetch': false,
        'network.http.speculative-parallel-limit': 20,
        'network.prefetch-next': true,
        'network.trr.mode': 5,
        'remote.prefs.recommended': false,
      },
      ...(process.env.FACE_FIREFOX === undefined ? {} : { binary: process.env.FACE_FIREFOX }),
    },
  });
};

export const startSafari = (): Promise<Driver> => {
  const port = driverPort();
  return startWebDriver(['/usr/bin/safaridriver', '-p', String(port)], port, { browserName: 'safari' });
};
