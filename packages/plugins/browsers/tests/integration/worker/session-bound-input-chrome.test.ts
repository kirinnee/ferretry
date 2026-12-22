import { afterAll, beforeAll, expect, it } from 'bun:test';
import { chromium, type Browser, type Page } from 'playwright-core';
import { inputLocatorOf } from '../../../daemon/worker/adapters/input-locator.ts';
import {
  InputFrameSessions,
  observeInputFields,
  typeInputFields,
  type InputCdpSession,
  type InputSubject,
} from '../../../daemon/target/lib/fields.ts';

let browser: Browser;
let site: ReturnType<typeof Bun.serve>;
const fixture =
  '<nav aria-label="Account"><p>Signed in as <span id="identity">octo</span></p><a href="/logout">Sign out</a></nav><form action="/change"><input id="next" name="next" type="password" autocomplete="new-password"><input id="other" name="other"><button>Save</button></form>';
const requests: string[] = [];
/** Method and URL only (no body): where a value would show in a server log or a history entry. */
const addresses: string[] = [];

beforeAll(async () => {
  const executablePath = Bun.which('google-chrome') ?? Bun.which('chromium');
  if (!executablePath) throw new Error('this proof needs real Chrome');
  browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  site = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: async request => {
      const url = new URL(request.url);
      if (url.pathname !== '/' && url.pathname !== '/favicon.ico')
        addresses.push(`${request.method} ${url.pathname}${url.search}`);
      if (url.pathname !== '/' && url.pathname !== '/favicon.ico')
        requests.push(`${request.method} ${url.pathname}${url.search} ${await request.text()}`);
      return new Response(fixture, { headers: { 'content-type': 'text/html' } });
    },
  });
});
afterAll(async () => {
  await browser?.close();
  site?.stop(true);
});

async function prepare(page: Page, controlled = false, handler = true): Promise<void> {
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
        document.body.dataset.inputSeen = 'yes';
        if (controlled) {
          state = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.get!.call(input);
          setter.call(input, state);
          document.body.dataset.state = state;
        }
      });
      if (handler)
        document.querySelector('form')!.addEventListener('submit', event => {
          event.preventDefault();
          document.body.dataset.submitted = 'yes';
          document.body.dataset.count = String(Number(document.body.dataset.count ?? 0) + 1);
          document.body.dataset.submitter = (event as SubmitEvent).submitter?.id ?? '';
        });
    },
    [controlled, handler] as const,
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

for (const scenario of [
  'plain',
  'controlled',
  'image-button',
  'no-form',
  'readonly',
  'child-document',
  'cross-origin-frame',
] as const)
  it(`session-bound runtime handles ${scenario} without falling back to native input`, async () => {
    const page = await browser.newPage();
    try {
      await prepare(page, scenario === 'controlled');
      if (scenario === 'image-button')
        await page.locator('button').evaluate(node => {
          node.outerHTML = '<input type="image" id="image-submit">';
        });
      if (scenario === 'no-form') await page.locator('form').evaluate(form => form.replaceWith(...form.childNodes));
      if (scenario === 'readonly') await page.locator('#next').evaluate(node => node.setAttribute('readonly', ''));
      if (scenario === 'child-document' || scenario === 'cross-origin-frame') {
        await page.locator('form').evaluate(form => form.remove());
        await page.locator('body').evaluate(
          (body, crossOriginUrl) => {
            const frame = document.createElement('iframe');
            if (crossOriginUrl) frame.src = crossOriginUrl;
            else frame.srcdoc = '<form><input id="next" type="password"><button>Save</button></form>';
            body.append(frame);
          },
          scenario === 'cross-origin-frame' ? `http://localhost:${String(site.port)}` : '',
        );
        await page.frameLocator('iframe').locator('#next').waitFor();
      }
      const raw = await page.context().newCDPSession(page);
      let nativeActions = 0;
      const cdp: InputCdpSession = {
        send: async (method, params) => {
          if (method.startsWith('Input.')) nativeActions += 1;
          return await raw.send(method as never, params as never);
        },
      };
      const subject = subjectOf(page, cdp);
      const framed = scenario === 'child-document' || scenario === 'cross-origin-frame';
      const selector = framed ? 'iframe >> internal:control=enter-frame >> #next' : '#next';
      const seen = await observeInputFields(subject, [{ id: 'next', target: { kind: 'selector', selector } }]);
      if (!seen.ok) throw new Error('fixture field not observed');
      const result = await typeInputFields(
        subject,
        { ...seen.facts, sessionAccount: 'octo' },
        [{ field: 'next', text: 'fixture-value' }],
        true,
      );
      const accepted = ['plain', 'controlled', 'image-button'].includes(scenario);
      const input = framed ? page.frameLocator('iframe').locator('#next') : page.locator('#next');
      expect(await input.inputValue()).toBe(accepted ? 'fixture-value' : '');
      expect(result).toBe(accepted ? 'typed' : 'target_changed');
      expect(nativeActions).toBe(0);
      expect(await page.locator('body').getAttribute('data-submitted')).toBe(accepted ? 'yes' : null);
      // The page's own handler runs once, and nothing is sent where the browser itself would have sent it.
      expect(await page.locator('body').getAttribute('data-count')).toBe(accepted ? '1' : null);
      expect(requests).toEqual([]);
      if (scenario === 'controlled')
        expect(await page.locator('body').getAttribute('data-state')).toBe('fixture-value');
      if (scenario === 'image-button')
        expect(await page.locator('body').getAttribute('data-submitter')).toBe('image-submit');
    } finally {
      await page.close();
    }
  });

for (const controlled of [false, true])
  it(`isolated-world capability: ${controlled ? 'controlled' : 'plain'} input accepts insertText and requestSubmit`, async () => {
    const page = await browser.newPage();
    try {
      await prepare(page, controlled);
      const cdp = await page.context().newCDPSession(page);
      const { frameTree } = await cdp.send('Page.getFrameTree');
      const { executionContextId } = await cdp.send('Page.createIsolatedWorld', {
        frameId: frameTree.frame.id,
        worldName: 'session-input-measurement',
      });
      const { result } = await cdp.send('Runtime.evaluate', {
        expression: 'document.querySelector("#next")',
        contextId: executionContextId,
      });
      await page.locator('#next').focus();
      const reply = await cdp.send('Runtime.callFunctionOn', {
        objectId: result.objectId,
        functionDeclaration:
          'function (value) { if (this.ownerDocument !== document || !this.isConnected || document.activeElement !== this || !this.form || !document.queryCommandSupported("insertText")) return false; if (!document.execCommand("insertText", false, value)) return false; this.form.requestSubmit(this.form.querySelector("button")); return true; }',
        arguments: [{ value: 'fixture-value' }],
        returnByValue: true,
      });
      expect(reply.result.value).toBe(true);
      expect(await page.locator('#next').inputValue()).toBe('fixture-value');
      expect(await page.locator('body').getAttribute('data-input-seen')).toBe('yes');
      expect(await page.locator('body').getAttribute('data-submitted')).toBe('yes');
      if (controlled) expect(await page.locator('body').getAttribute('data-state')).toBe('fixture-value');
    } finally {
      await page.close();
    }
  });

for (const action of ['insert', 'submit'] as const)
  for (const change of ['account', 'focus'] as const)
    it(`refuses ${action} when a page microtask changes ${change} at the final browser action boundary`, async () => {
      const page = await browser.newPage();
      try {
        await prepare(page);
        const raw = await page.context().newCDPSession(page);
        let raced = false;
        const cdp: InputCdpSession = {
          send: async (method, params) => {
            const declaration = String(params?.functionDeclaration ?? '');
            const insertion =
              method === 'Input.insertText' ||
              (method === 'Runtime.callFunctionOn' && declaration.includes('session-bound insert'));
            const submission =
              (method === 'Input.dispatchKeyEvent' && params?.type === 'keyDown') ||
              (method === 'Runtime.callFunctionOn' && declaration.includes('session-bound submit'));
            if (!raced && (action === 'insert' ? insertion : submission)) {
              raced = true;
              await page.evaluate(change => {
                queueMicrotask(() => {
                  if (change === 'account') document.querySelector('#identity')!.textContent = 'other-person';
                  else document.querySelector<HTMLInputElement>('#other')!.focus();
                });
              }, change);
            }
            return await raw.send(method as never, params as never);
          },
        };
        const subject = subjectOf(page, cdp);
        const seen = await observeInputFields(subject, [
          { id: 'next', target: { kind: 'selector', selector: '#next' } },
        ]);
        if (!seen.ok) throw new Error('fixture not observed');
        const result = await typeInputFields(
          subject,
          { ...seen.facts, sessionAccount: 'octo' },
          [{ field: 'next', text: 'fixture-value' }],
          true,
        );
        expect(raced).toBe(true);
        expect(result).toBe(action === 'insert' ? 'target_changed' : 'uncertain');
        expect(await page.locator('#other').inputValue()).toBe('');
        expect(await page.locator('#next').inputValue()).toBe(action === 'insert' ? '' : 'fixture-value');
        expect(await page.locator('body').getAttribute('data-submitted')).toBeNull();
      } finally {
        await page.close();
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
} as const;

for (const [name, change] of Object.entries(unsubmittable))
  it(`refuses ${name} before typing, and no request carries a password`, async () => {
    const page = await browser.newPage();
    try {
      await prepare(page, false, false);
      await change(page);
      const raw = await page.context().newCDPSession(page);
      const cdp: InputCdpSession = { send: async (method, params) => await raw.send(method as never, params as never) };
      const subject = subjectOf(page, cdp);
      const seen = await observeInputFields(subject, [{ id: 'next', target: { kind: 'selector', selector: '#next' } }]);
      if (!seen.ok) throw new Error('fixture field not observed');
      const result = await typeInputFields(
        subject,
        { ...seen.facts, sessionAccount: 'octo' },
        [{ field: 'next', text: 'fixture-value' }],
        true,
      );
      await Bun.sleep(150);
      expect(result).toBe('target_changed');
      expect(await page.locator('#next').inputValue()).toBe('');
      expect(requests.filter(request => request.includes('fixture-value'))).toEqual([]);
      expect(requests).toEqual([]);
    } finally {
      await page.close();
    }
  });

// A form with NO method is a page form whose script should handle the submit. When the script did not (it failed to load, or
// it stopped the event), the browser's own submission would be a GET carrying the passwords in the URL: it must not happen.
for (const page of ['no-handler', 'stop-propagation'] as const)
  it(`a method-less form with ${page === 'no-handler' ? 'no script handler' : 'a handler that only stops propagation'} puts no password in any URL`, async () => {
    const tab = await browser.newPage();
    try {
      await prepare(tab, false, false);
      if (page === 'stop-propagation')
        await tab.evaluate(() =>
          document.querySelector('form')!.addEventListener('submit', event => event.stopPropagation()),
        );
      const raw = await tab.context().newCDPSession(tab);
      const cdp: InputCdpSession = { send: async (method, params) => await raw.send(method as never, params as never) };
      const subject = subjectOf(tab, cdp);
      const seen = await observeInputFields(subject, [{ id: 'next', target: { kind: 'selector', selector: '#next' } }]);
      if (!seen.ok) throw new Error('fixture field not observed');
      const result = await typeInputFields(
        subject,
        { ...seen.facts, sessionAccount: 'octo' },
        [{ field: 'next', text: 'fixture-value' }],
        true,
      );
      await Bun.sleep(150);
      expect(addresses.filter(address => address.includes('fixture-value') || address.includes('?'))).toEqual([]);
      // No handler: nothing is sent at all, and the answer says the submit may not have happened.
      if (page === 'no-handler') {
        expect(requests).toEqual([]);
        expect(result).toBe('uncertain');
      }
    } finally {
      await tab.close();
    }
  });
