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
      isFrameListWhole: async () => true,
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

/** Types into the one password box and submits, as the daemon does, and says what the browser answered. */
async function race(action: 'insert' | 'submit') {
  const page = await browser.newPage();
  try {
    fixture = form();
    await open(page);
    let raced = false;
    const { result } = await change(page, '#next', async (method, params) => {
      const declaration = String(params?.functionDeclaration ?? '');
      const here =
        action === 'insert'
          ? method === 'Input.insertText' ||
            (method === 'Runtime.callFunctionOn' && declaration.includes('session-bound insert'))
          : (method === 'Input.dispatchKeyEvent' && params?.type === 'keyDown') ||
            (method === 'Runtime.callFunctionOn' && declaration.includes('session-bound submit'));
      if (raced || !here) return;
      raced = true;
      await page.evaluate(() =>
        queueMicrotask(() => (document.querySelector('#identity')!.textContent = 'other-person')),
      );
    });
    return {
      raced,
      result,
      typed: await page.locator('#next').inputValue(),
      handlerRan: await page.locator('body').getAttribute('data-count'),
      requests: [...requests],
    };
  } finally {
    await page.close();
  }
}

it('types nothing when the account changes in the page at the last moment of the write', async () => {
  const seen = await race('insert');
  expect(seen.raced).toBe(true);
  expect(seen.result).toBe('target_changed');
  expect(seen.typed).toBe('');
  expect(seen.requests).toEqual([]);
});

// The field is asked after the write whether it arrived. One page in a page: the outer one moves the focus, or the inner one does, in the
// moment between the last look and the write; then pages that take the text and do something of their own with it.
it('answers typed only for a field that got the text, in the page, in a frame of its site and in one of another', async () => {
  const inner = '<input id="next" type="password"><input id="after"><p id="said"></p>';
  const page = await browser.newPage();
  try {
    const run = async (where: string, prepare: string, moment: string, from: 'page' | 'frame') => {
      const own = `http://127.0.0.1:${String(site.port)}`;
      fixture = inner;
      if (where === 'page') await page.goto(own);
      else {
        await page.goto(own);
        await page.evaluate(
          async src =>
            await new Promise(done => {
              document.body.innerHTML = '<input id="outer"><iframe></iframe>';
              const frame = document.querySelector('iframe')!;
              frame.onload = done;
              frame.src = src;
            }),
          where === 'same site' ? `${own}/` : `http://localhost:${String(site.port)}/`,
        );
      }
      const target = where === 'page' ? page.mainFrame() : page.frames()[1]!;
      await target.evaluate(prepare);
      const raced = <T extends object>(session: T): InputCdpSession => ({
        send: async (method, params) => {
          if (method === 'Input.insertText' && moment !== '')
            await (from === 'page' ? page.mainFrame() : target).evaluate(moment);
          return await (session as unknown as InputCdpSession).send(method, params);
        },
      });
      const base = subjectOf(page, raced(await page.context().newCDPSession(page)));
      const subject: InputSubject = {
        ...base,
        page: { ...base.page, locator: selector => inputLocatorOf(target.locator(selector)) },
        cdp: { ...base.cdp, frame: async frame => raced(await page.context().newCDPSession(frame as never)) },
      };
      const seen = await observeInputFields(subject, [{ id: 'next', target: { kind: 'selector', selector: '#next' } }]);
      if (!seen.ok) throw new Error('fixture field not observed');
      const answer = await typeInputFields(subject, seen.facts, [{ field: 'next', text: 'fixture-value' }], false);
      return [answer, (await target.locator('#next').inputValue()).length];
    };
    const outer = 'document.querySelector("#outer").focus()';
    const after = 'document.querySelector("#after").focus()';
    for (const where of ['page', 'same site', 'other site']) {
      expect([where, 'plain', ...(await run(where, '', '', 'frame'))]).toEqual([where, 'plain', 'typed', 13]);
      expect([where, 'next box', ...(await run(where, '', after, 'frame'))]).toEqual([
        where,
        'next box',
        'uncertain',
        0,
      ]);
      if (where !== 'page')
        expect([where, 'outer box', ...(await run(where, '', outer, 'page'))]).toEqual([
          where,
          'outer box',
          'uncertain',
          0,
        ]);
    }
    const next = 'document.querySelector("#next")';
    // The page empties the box as it reads it, refuses the text and keeps it itself, stops the events on their way, or had the same text there.
    expect(await run('page', `${next}.addEventListener("input", () => { ${next}.value = "" })`, '', 'page')).toEqual([
      'typed',
      0,
    ]);
    expect(
      await run('page', `${next}.addEventListener("beforeinput", event => event.preventDefault())`, '', 'page'),
    ).toEqual(['typed', 0]);
    expect(
      await run(
        'page',
        'for (const name of ["beforeinput", "input"]) addEventListener(name, event => event.stopImmediatePropagation(), true)',
        '',
        'page',
      ),
    ).toEqual(['typed', 13]);
    expect(await run('page', `${next}.value = "fixture-value"`, '', 'page')).toEqual(['typed', 13]);
    // It groups what it gets, cuts it at its longest, or spreads it over boxes and moves on.
    const setTo = (value: string) => `${next}.addEventListener("input", () => { ${next}.value = ${value} })`;
    expect(await run('page', setTo(`${next}.value.replace(/(.{4})/g, "$1 ")`), '', 'page')).toEqual(['typed', 16]);
    expect(await run('page', `${next}.maxLength = 4`, '', 'page')).toEqual(['typed', 4]);
    const spread = `${next}.addEventListener("input", () => { const all = ${next}.value; ${next}.value = all[0]; const more = document.querySelector("#after"); more.value = all.slice(1); more.focus(); })`;
    expect(await run('page', spread, '', 'page')).toEqual(['typed', 1]);
    // The page leaves with the last figure, as a page with a code does.
    expect((await run('page', `${next}.addEventListener("input", () => location.reload())`, '', 'page'))[0]).toBe(
      'typed',
    );
  } finally {
    await page.close();
  }
}, 30_000);

it('sends nothing when the account changes in the page at the last moment of the submit', async () => {
  const seen = await race('submit');
  expect(seen.raced).toBe(true);
  expect(seen.result).toBe('uncertain');
  expect(seen.handlerRan).toBeNull();
  expect(seen.requests).toEqual([]);
});

// A form with NO method is a page form whose script should handle the submit. When the script did not (it failed to load, or it
// stopped the event), the browser's own submission would be a GET carrying the passwords in the URL. One page load, in this order,
// because the last case navigates the page away.
it('puts no password in any URL: a stated GET, a method-less form nobody handles, and one whose handler only stops propagation', async () => {
  fixture = form();
  const page = await browser.newPage();
  try {
    await open(page, { handler: false });
    await page.locator('form').evaluate(node => node.setAttribute('method', 'get'));
    const stated = await change(page);
    expect(['a stated GET is refused before typing', stated.result]).toEqual([
      'a stated GET is refused before typing',
      'target_changed',
    ]);
    expect(await page.locator('#next').inputValue()).toBe('');
    // The browser answers form.method from a control named "method" (or with that id): the stated GET must still be seen.
    for (const control of ['<input name="method" value="x">', '<input id="method" value="x">']) {
      await page.locator('form').evaluate((node, html) => node.insertAdjacentHTML('beforeend', html), control);
      const hidden = await change(page);
      expect([`a stated GET behind ${control}`, hidden.result]).toEqual([
        `a stated GET behind ${control}`,
        'target_changed',
      ]);
      expect(await page.locator('#next').inputValue()).toBe('');
      await page.locator('form [value="x"]').evaluate(node => node.remove());
    }
    await page.locator('form').evaluate(node => node.removeAttribute('method'));
    // A submit button disabled at the end of the typing (a fieldset disables it for Enter too, the case a DOM fake cannot tell):
    // the text is typed, then nothing is sent.
    await page.locator('form').evaluate(node => {
      const set = document.createElement('fieldset');
      set.disabled = true;
      set.id = 'frozen';
      // Only the button is frozen: a field inside a disabled fieldset could not be typed into at all.
      const button = node.querySelector('button')!;
      button.replaceWith(set);
      set.append(button);
    });
    const frozen = await change(page, '#next');
    expect(['a submit button still disabled after the typing sends nothing', frozen.result]).toEqual([
      'a submit button still disabled after the typing sends nothing',
      'uncertain',
    ]);
    expect(requests).toEqual([]);
    // A Save button the page enables once the box is filled must work: the disabled check is the submit call's, not the typing's.
    await page.evaluate(() => {
      const set = document.querySelector<HTMLFieldSetElement>('#frozen')!;
      const next = document.querySelector<HTMLInputElement>('#next')!;
      next.value = '';
      document.body.dataset.count = '0';
      const enable = () => (set.disabled = next.value === '');
      const handle = (event: Event) => {
        event.preventDefault();
        document.body.dataset.count = String(Number(document.body.dataset.count) + 1);
      };
      next.addEventListener('input', enable);
      document.querySelector('form')!.addEventListener('submit', handle);
      (window as unknown as { undo: () => void }).undo = () => {
        next.removeEventListener('input', enable);
        document.querySelector('form')!.removeEventListener('submit', handle);
        next.value = '';
        set.disabled = true;
      };
    });
    const enabled = await change(page, '#next');
    expect([
      'Save enabled by the page once the box is filled',
      enabled.result,
      await page.locator('body').getAttribute('data-count'),
    ]).toEqual(['Save enabled by the page once the box is filled', 'typed', '1']);
    await page.evaluate(() => (window as unknown as { undo: () => void }).undo());
    await page.locator('#frozen').evaluate(set => set.replaceWith(...set.childNodes));
    const unhandled = await change(page);
    expect(['a method-less form nobody handles sends nothing', unhandled.result]).toEqual([
      'a method-less form nobody handles sends nothing',
      'uncertain',
    ]);
    expect(requests).toEqual([]);
    await page.evaluate(() =>
      document.querySelector('form')!.addEventListener('submit', event => event.stopPropagation()),
    );
    await change(page);
    expect(addresses.filter(address => address.includes('fixture-value') || address.includes('?'))).toEqual([]);
  } finally {
    await page.close();
  }
});

it('the origin fence blocks a form that posts to another origin before any request reaches that server', async () => {
  const context = await browser.newContext({ serviceWorkers: 'block', ignoreHTTPSErrors: true });
  try {
    const page = await context.newPage();
    const fence = new OriginFence(approved);
    await fence.install((await context.newCDPSession(page)) as unknown as FenceSession, page);
    const before = received;
    await page.goto(`${approved}/form`, { timeout: 10_000 });
    fence.check();
    await page.locator('input').fill('throwaway-test-value');
    await page
      .locator('button')
      .click({ timeout: 10_000 })
      .catch(() => undefined);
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
