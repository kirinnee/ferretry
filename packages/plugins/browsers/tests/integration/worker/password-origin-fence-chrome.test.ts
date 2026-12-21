import { afterAll, beforeAll, describe, it } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, type Browser } from 'playwright-core';
import should from 'should';
import { loginEvidenceSource, recogniseLogin } from '../../../daemon/challenges/recognise.ts';
import { OriginFence, type FenceSession } from '../../../daemon/worker/origin-fence.ts';
import { inputLocatorOf } from '../../../daemon/worker/adapters/input-locator.ts';
import {
  InputFrameSessions,
  observeInputFields,
  typeInputFields,
  type InputSubject,
} from '../../../daemon/target/lib/fields.ts';

let browser: Browser;
let trap: ReturnType<typeof Bun.serve>;
let site: ReturnType<typeof Bun.serve>;
let root = '';
let received = 0;
let offOrigin = '';
let approved = '';

beforeAll(async () => {
  const chrome = Bun.which('google-chrome') ?? Bun.which('chromium');
  if (chrome === null) throw new Error('this test needs real Chrome');
  root = await mkdtemp(join(tmpdir(), 'password-origin-test-'));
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
  trap = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: () => {
      received += 1;
      return new Response('must never receive a password-window request');
    },
  });
  offOrigin = `http://127.0.0.1:${String(trap.port)}/outside`;
  site = Bun.serve({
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
  approved = `https://127.0.0.1:${String(site.port)}`;
});
afterAll(async () => {
  await browser?.close();
  trap?.stop(true);
  site?.stop(true);
  if (root) await rm(root, { recursive: true, force: true });
});

describe('password origin fence in real Chrome', () => {
  it('reads only the active session identity in its fresh context, not public account content', async () => {
    const context = await browser.newContext({ serviceWorkers: 'block', ignoreHTTPSErrors: true });
    try {
      const page = await context.newPage();
      await page.goto(approved);
      const session = (name: string) =>
        `<nav aria-label="Account"><p>Signed in as <span>${name}</span></p><a href="/logout">Sign out</a></nav>`;
      for (const [markup, expected] of [
        [session('octo'), [0]],
        [`<main><p>octo</p><p>Signed in as <span>octo</span></p></main>${session('other-person')}`, []],
        [`${session('octo')}${session('other-person')}`, []],
        [`${session('octo')}<nav aria-label="Session"><p>Signed in as other-person</p></nav>`, []],
        ['<p>octo</p><a href="/logout">Sign out</a>', []],
      ] as const) {
        await page.setContent(markup);
        const answer = await page.evaluate(`(${loginEvidenceSource(['octo'])})()`);
        should(recogniseLogin(answer)?.accounts).eql(expected);
      }
    } finally {
      await context.close();
    }
  });

  it('rechecks the approved identity in the worker write after the same document changes accounts', async () => {
    const context = await browser.newContext({ serviceWorkers: 'block', ignoreHTTPSErrors: true });
    try {
      const page = await context.newPage();
      await page.goto(approved);
      const cdp = await context.newCDPSession(page);
      for (const identity of ['octo', 'other-person', 'ambiguous']) {
        await page.setContent(
          '<nav aria-label="Account"><p>Signed in as <span id="identity">octo</span></p><a href="/logout">Sign out</a></nav><form onsubmit="event.preventDefault(); document.body.dataset.submitted = \'yes\'"><input id="next" type="password" autocomplete="new-password"><button>Save</button></form>',
        );
        const subject: InputSubject = {
          pageId: 'change',
          page: {
            locator: selector => inputLocatorOf(page.locator(selector)),
            isClosed: () => page.isClosed(),
            url: () => page.url(),
            title: () => page.title(),
            mainFrame: () => page.mainFrame(),
            frames: () => page.frames(),
          },
          cdp: {
            page: async () => cdp as never,
            frame: async () => {
              throw new Error('no child frames');
            },
          },
          sessions: new InputFrameSessions(),
          wait: async ms => await Bun.sleep(ms),
        };
        const seen = await observeInputFields(subject, [
          { id: 'next', target: { kind: 'selector', selector: '#next' } },
        ]);
        if (!seen.ok) throw new Error('the fixture field was not observed');
        // Keep the document, field node and destination unchanged; only the account evidence changes while the write queues.
        if (identity === 'other-person')
          await page.locator('#identity').evaluate(node => {
            node.textContent = 'other-person';
          });
        if (identity === 'ambiguous')
          await page.locator('body').evaluate(node => {
            node.insertAdjacentHTML('beforeend', '<nav aria-label="Session"><p>Signed in as other-person</p></nav>');
          });
        const expected = { ...seen.facts, sessionAccount: 'octo' };
        const result = await typeInputFields(
          subject,
          expected,
          [{ field: 'next', text: 'throwaway-fixture-value' }],
          true,
        );
        should(result).equal(identity === 'octo' ? 'typed' : 'target_changed');
        should(await page.locator('#next').inputValue()).equal(identity === 'octo' ? 'throwaway-fixture-value' : '');
        should(await page.locator('body').getAttribute('data-submitted')).equal(identity === 'octo' ? 'yes' : null);
      }
    } finally {
      await context.close();
    }
  });

  for (const journey of ['initial', 'redirect', 'redirect-chain', 'form', 'popup'] as const)
    it(`blocks ${journey} before any off-origin request reaches the server`, async () => {
      const context = await browser.newContext({ serviceWorkers: 'block', ignoreHTTPSErrors: true });
      try {
        const page = await context.newPage();
        const fence = new OriginFence(approved);
        await fence.install((await context.newCDPSession(page)) as unknown as FenceSession, page);
        const before = received;
        const url =
          journey === 'initial' ? offOrigin : `${approved}/${journey === 'redirect-chain' ? 'chain' : journey}`;
        await page.goto(url, { timeout: 10_000 }).catch(() => undefined);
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
        should(() => fence.check()).throw();
        should(received).equal(before);
      } finally {
        await context.close();
      }
    }, 30_000);
});
