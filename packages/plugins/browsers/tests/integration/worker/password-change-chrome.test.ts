import { afterAll, beforeAll, expect, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser, type Page } from 'playwright-core';
import { OriginFence, type FenceSession } from '../../../daemon/worker/origin-fence.ts';
import { inputLocatorOf } from '../../../daemon/worker/adapters/input-locator.ts';
import {
  InputFrameSessions,
  observeInputFields,
  typeInputFields,
  type InputCdpSession,
  type InputSubject,
} from '../../../daemon/target/lib/fields.ts';

/**
 * A machine password change in real Chrome: only what a unit test cannot see, because it is the browser that decides it.
 * The write and the submit are one synchronous isolated-world call (session-input.ts); the origin fence stops every request
 * to another origin. No test here lets a password into a request, a URL or a field of another account.
 */
let browser: Browser;
let site: ReturnType<typeof Bun.serve>;
let trap: ReturnType<typeof Bun.serve>;
let secure: ReturnType<typeof Bun.serve>;
let root = '';
let received = 0;
let offOrigin = '';
let approved = '';
/** Every request the page's own site received past its first page: method, path and query, then the body. */
const requests: string[] = [];
/** The same, without the body: where a value would show in a server log or a history entry. */
const addresses: string[] = [];

const form = (attributes = '', button = '<button>Save</button>') =>
  `<nav aria-label="Account"><p>Signed in as <span id="identity">octo</span></p><a href="/logout">Sign out</a></nav><form action="/change" ${attributes}><input id="next" name="next" type="password" autocomplete="new-password"><input id="other" name="other">${button}</form>`;
let fixture = form();

beforeAll(async () => {
  const chrome = Bun.which('google-chrome') ?? Bun.which('chromium');
  if (chrome === null) throw new Error('this proof needs real Chrome');
  root = await mkdtemp(join(tmpdir(), 'password-change-chrome-'));
  const key = join(root, 'key.pem');
  const cert = join(root, 'cert.pem');
  const generated = Bun.spawn(
    [
      'openssl',
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-subj',
      '/CN=localhost',
      '-days',
      '1',
      '-keyout',
      key,
      '-out',
      cert,
    ],
    { stdout: 'ignore', stderr: 'ignore' },
  );
  if ((await generated.exited) !== 0) throw new Error('could not create the throwaway test TLS certificate');
  browser = await chromium.launch({
    executablePath: chrome,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  site = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: async request => {
      const url = new URL(request.url);
      if (url.pathname !== '/' && url.pathname !== '/favicon.ico') {
        addresses.push(`${request.method} ${url.pathname}${url.search}`);
        requests.push(`${request.method} ${url.pathname}${url.search} ${await request.text()}`);
      }
      return new Response(fixture, { headers: { 'content-type': 'text/html' } });
    },
  });
  trap = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: () => {
      received += 1;
      return new Response('must never receive a password-window request');
    },
  });
  offOrigin = `http://127.0.0.1:${String(trap.port)}/outside`;
  secure = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    tls: { key: Bun.file(key), cert: Bun.file(cert) },
    fetch: request => {
      const path = new URL(request.url).pathname;
      if (path === '/redirect' || path === '/hop') return Response.redirect(offOrigin, 302);
      if (path === '/chain') return Response.redirect(`${approved}/hop`, 302);
      return new Response(
        `<form ${path === '/popup' ? 'target="_blank"' : ''} method="post" action="${offOrigin}"><input name="password" type="password"><button>Save</button></form>`,
        { headers: { 'content-type': 'text/html' } },
      );
    },
  });
  approved = `https://127.0.0.1:${String(secure.port)}`;
});
afterAll(async () => {
  await browser?.close();
  site?.stop(true);
  trap?.stop(true);
  secure?.stop(true);
  if (root) await rm(root, { recursive: true, force: true });
});

/** The page's own handler, counted: the submit may only run through it. */
async function open(page: Page, options: { controlled?: boolean; handler?: boolean } = {}): Promise<void> {
  requests.length = 0;
  addresses.length = 0;
  await page.goto(`http://127.0.0.1:${String(site.port)}`);
  await page.evaluate(
    ([controlled, handler]) => {
      const input = document.querySelector<HTMLInputElement>('#next')!;
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      let state = '';
      if (controlled)
        Object.defineProperty(input, 'value', {
          get: () => state,
          set: value => {
            state = value;
            setter.call(input, value);
          },
        });
      input.addEventListener('input', () => {
        if (!controlled) return;
        state = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.get!.call(input);
        setter.call(input, state);
        document.body.dataset.state = state;
      });
      if (handler)
        document.querySelector('form')!.addEventListener('submit', event => {
          event.preventDefault();
          document.body.dataset.count = String(Number(document.body.dataset.count ?? 0) + 1);
          document.body.dataset.submitter = (event as SubmitEvent).submitter?.id ?? '';
        });
    },
    [options.controlled === true, options.handler !== false] as const,
  );
}

function subjectOf(page: Page, cdp: InputCdpSession): InputSubject {
  return {
    pageId: 'change',
    page: {
      locator: selector => inputLocatorOf(page.locator(selector)),
      isClosed: () => page.isClosed(),
      url: () => page.url(),
      title: () => page.title(),
      mainFrame: () => page.mainFrame(),
      frames: () => page.frames(),
    },
    cdp: { page: async () => cdp, frame: async frame => (await page.context().newCDPSession(frame as never)) as never },
    sessions: new InputFrameSessions(),
    wait: async ms => await Bun.sleep(ms),
  };
}

/** Types into `#next` (or the one the selector names) and submits, counting the native input the browser was sent. */
async function change(
  page: Page,
  selector = '#next',
  around?: (method: string, params?: Record<string, unknown>) => Promise<void>,
) {
  const raw = await page.context().newCDPSession(page);
  let nativeActions = 0;
  const cdp: InputCdpSession = {
    send: async (method, params) => {
      if (method.startsWith('Input.')) nativeActions += 1;
      await around?.(method, params);
      return await raw.send(method as never, params as never);
    },
  };
  const subject = subjectOf(page, cdp);
  const seen = await observeInputFields(subject, [{ id: 'next', target: { kind: 'selector', selector } }]);
  if (!seen.ok) throw new Error('fixture field not observed');
  const result = await typeInputFields(
    subject,
    { ...seen.facts, sessionAccount: 'octo' },
    [{ field: 'next', text: 'fixture-value' }],
    true,
  );
  await Bun.sleep(150);
  return { result, nativeActions };
}

it('types and submits through the page handler exactly once, for a plain, a controlled and an image-button form', async () => {
  for (const scenario of ['plain', 'controlled', 'image-button'] as const) {
    fixture = form('', scenario === 'image-button' ? '<input type="image" id="image-submit">' : undefined);
    const page = await browser.newPage();
    try {
      await open(page, { controlled: scenario === 'controlled' });
      const { result, nativeActions } = await change(page);
      expect(result).toBe('typed');
      expect(nativeActions).toBe(0);
      expect(await page.locator('#next').inputValue()).toBe('fixture-value');
      expect(await page.locator('body').getAttribute('data-count')).toBe('1');
      expect(requests).toEqual([]);
      if (scenario === 'controlled')
        expect(await page.locator('body').getAttribute('data-state')).toBe('fixture-value');
      if (scenario === 'image-button')
        expect(await page.locator('body').getAttribute('data-submitter')).toBe('image-submit');
    } finally {
      await page.close();
    }
  }
});

// The browser's own Enter does nothing here, so nothing may submit: a native GET would carry the passwords in the URL.
const unsubmittable = {
  'only-button-type': (page: Page) => page.locator('button').evaluate(node => node.setAttribute('type', 'button')),
  'disabled-submit': (page: Page) => page.locator('button').evaluate(node => node.setAttribute('disabled', '')),
  'disabled-fieldset': (page: Page) =>
    page.locator('form').evaluate(form => {
      const set = document.createElement('fieldset');
      set.disabled = true;
      set.append(...form.childNodes);
      form.append(set);
    }),
  'no-button': (page: Page) => page.locator('button').evaluate(node => node.remove()),
  'formmethod-get': (page: Page) =>
    page.locator('button').evaluate(node => {
      node.setAttribute('formmethod', 'get');
      node.closest('form')!.setAttribute('method', 'post');
    }),
  'method-get': (page: Page) => page.locator('form').evaluate(form => form.setAttribute('method', 'get')),
  'no-form': (page: Page) => page.locator('form').evaluate(form => form.replaceWith(...form.childNodes)),
  readonly: (page: Page) => page.locator('#next').evaluate(node => node.setAttribute('readonly', '')),
} as const;

it('refuses before typing anything where Enter would do nothing or the method is stated GET, and no request carries a password', async () => {
  fixture = form();
  for (const [name, mutate] of Object.entries(unsubmittable)) {
    const page = await browser.newPage();
    try {
      await open(page, { handler: false });
      await mutate(page);
      const { result, nativeActions } = await change(page);
      expect([name, result]).toEqual([name, 'target_changed']);
      expect(nativeActions).toBe(0);
      expect(await page.locator('#next').inputValue()).toBe('');
      expect(requests).toEqual([]);
    } finally {
      await page.close();
    }
  }
});

it('refuses a field inside a child document and inside another origin, writing nothing', async () => {
  fixture = form();
  for (const crossOrigin of [false, true]) {
    const page = await browser.newPage();
    try {
      await open(page);
      await page.locator('form').evaluate(form => form.remove());
      await page.locator('body').evaluate(
        (body, url) => {
          const frame = document.createElement('iframe');
          if (url) frame.src = url;
          else frame.srcdoc = '<form><input id="next" type="password"><button>Save</button></form>';
          body.append(frame);
        },
        crossOrigin ? `http://localhost:${String(site.port)}` : '',
      );
      await page.frameLocator('iframe').locator('#next').waitFor();
      const { result, nativeActions } = await change(page, 'iframe >> internal:control=enter-frame >> #next');
      expect(result).toBe('target_changed');
      expect(nativeActions).toBe(0);
      expect(await page.frameLocator('iframe').locator('#next').inputValue()).toBe('');
    } finally {
      await page.close();
    }
  }
});

// A form with NO method is a page form whose script should handle the submit. When the script did not (it failed to load, or it
// stopped the event), the browser's own submission would be a GET carrying the passwords in the URL: it must not happen.
it('a method-less form with no handler sends nothing, and one whose handler only stops propagation puts no password in any URL', async () => {
  fixture = form();
  for (const stop of [false, true]) {
    const page = await browser.newPage();
    try {
      await open(page, { handler: false });
      if (stop)
        await page.evaluate(() =>
          document.querySelector('form')!.addEventListener('submit', event => event.stopPropagation()),
        );
      const { result } = await change(page);
      expect(addresses.filter(address => address.includes('fixture-value') || address.includes('?'))).toEqual([]);
      if (!stop) {
        expect(requests).toEqual([]);
        expect(result).toBe('uncertain');
      }
    } finally {
      await page.close();
    }
  }
});

it('refuses to write or to submit when a page microtask changes the account or the focus at the final browser action', async () => {
  fixture = form();
  for (const action of ['insert', 'submit'] as const)
    for (const changed of ['account', 'focus'] as const) {
      const page = await browser.newPage();
      try {
        await open(page);
        let raced = false;
        const { result } = await change(page, '#next', async (method, params) => {
          const declaration = String(params?.functionDeclaration ?? '');
          const insertion =
            method === 'Input.insertText' ||
            (method === 'Runtime.callFunctionOn' && declaration.includes('session-bound insert'));
          const submission =
            (method === 'Input.dispatchKeyEvent' && params?.type === 'keyDown') ||
            (method === 'Runtime.callFunctionOn' && declaration.includes('session-bound submit'));
          if (raced || !(action === 'insert' ? insertion : submission)) return;
          raced = true;
          await page.evaluate(which => {
            queueMicrotask(() => {
              if (which === 'account') document.querySelector('#identity')!.textContent = 'other-person';
              else document.querySelector<HTMLInputElement>('#other')!.focus();
            });
          }, changed);
        });
        expect(raced).toBe(true);
        expect(result).toBe(action === 'insert' ? 'target_changed' : 'uncertain');
        expect(await page.locator('#other').inputValue()).toBe('');
        expect(await page.locator('#next').inputValue()).toBe(action === 'insert' ? '' : 'fixture-value');
        expect(await page.locator('body').getAttribute('data-count')).toBeNull();
      } finally {
        await page.close();
      }
    }
});

for (const journey of ['initial', 'redirect-chain', 'form', 'popup'] as const)
  it(`the origin fence blocks ${journey} before any off-origin request reaches the server`, async () => {
    const context = await browser.newContext({ serviceWorkers: 'block', ignoreHTTPSErrors: true });
    try {
      const page = await context.newPage();
      const fence = new OriginFence(approved);
      await fence.install((await context.newCDPSession(page)) as unknown as FenceSession, page);
      const before = received;
      await page
        .goto(journey === 'initial' ? offOrigin : `${approved}/${journey === 'redirect-chain' ? 'chain' : journey}`, {
          timeout: 10_000,
        })
        .catch(() => undefined);
      if (journey === 'form' || journey === 'popup') {
        fence.check();
        await page.locator('input').fill('throwaway-test-value');
        await page
          .locator('button')
          .click({ timeout: 10_000 })
          .catch(() => undefined);
      }
      for (let attempt = 0; attempt < 100; attempt += 1) {
        try {
          fence.check();
        } catch {
          break;
        }
        await Bun.sleep(10);
      }
      expect(() => fence.check()).toThrow();
      expect(received).toBe(before);
    } finally {
      await context.close();
    }
  }, 30_000);
