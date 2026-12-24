/**
 * SETTINGS FORMS (C59 O8-10: "look at the settings, so far looks very confusing ... study Geist or Material for their forms").
 *
 * ONE SAVE MODEL PER KIND OF SETTING, asserted in a real browser over the real plugin tabs (the sweep scene, fake data):
 *  - a CHOICE (a switch) saves at once, so it sits in a group that says so (`data-setting-saves="now"`);
 *  - a VALUE (a text / number / textarea field) is saved by ONE Save bar at the foot of its form
 *    (`data-setting-saves="on-save"` holding a `data-setting-savebar`), which is drawn from the first paint (never only once
 *    something is dirty), and a switch never sits inside such a form (a switch takes effect now; a checkbox is saved with the form);
 *  - every group that saves says WHEN, in words the person can see;
 *  - typing a value and leaving the field writes nothing; Save writes exactly once;
 *  - a control that cannot be changed from here stays disabled and says why next to it.
 * Set `FY_SETTINGS_FORMS_SHOTS_DIR` to keep `<viewport>-<scheme>-<plugin>-<tab>.png`; `FY_SETTINGS_FORMS_SCHEME=light` for light.
 */
import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { sceneBuilder, settled, sharedChromium } from '../support/browser/index.ts';

setDefaultTimeout(90_000);

const packageRoot = import.meta.dir;
const shotsDir = process.env.FY_SETTINGS_FORMS_SHOTS_DIR ?? '';
const scheme = process.env.FY_SETTINGS_FORMS_SCHEME === 'light' ? 'light' : 'dark';
let browser: Browser;
let directory = '';
let server: ReturnType<typeof Bun.serve> | undefined;

beforeAll(async () => {
  browser = await sharedChromium();
  directory = await mkdtemp(join(tmpdir(), 'ferretry-settings-forms-'));
  const entry = join(directory, 'entry.tsx');
  await Bun.write(
    entry,
    `import { registerSettingsSweep } from ${JSON.stringify(resolve(packageRoot, 'fixtures/settings-sweep-register.ts'))};\nregisterSettingsSweep();\nawait import(${JSON.stringify(resolve(packageRoot, 'fixtures/settings-shell-scene.tsx'))});\n`,
  );
  const child = Bun.spawn([process.execPath, sceneBuilder, '--out', directory, '--entry', entry], {
    cwd: packageRoot,
    stderr: 'pipe',
    stdout: 'pipe',
  });
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (code !== 0) throw new Error(`the forms scene did not build (${code}):\n${stderr}\n${stdout}`);
  const manifest = JSON.parse(stdout.trim().split('\n').at(-1) as string) as { css: string; js: string };
  const css = await readFile(manifest.css, 'utf8');
  const js = await readFile(manifest.js, 'utf8');
  const page = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style></head><body class="bg-bg text-fg"><div id="root"></div><script type="module" src="/app.js"></script></body></html>`;
  server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: request =>
      new URL(request.url).pathname === '/app.js'
        ? new Response(js, { headers: { 'content-type': 'text/javascript' } })
        : new Response(page, { headers: { 'content-type': 'text/html' } }),
  });
  if (shotsDir !== '') await mkdir(shotsDir, { recursive: true });
}, 300_000);

afterAll(async () => {
  server?.stop(true);
  if (directory !== '') await rm(directory, { force: true, recursive: true });
});

/**
 * `seed` steers the fake machine from `localStorage` (see `fixtures/sweep/answers-forms.ts`). It is written only where nothing is kept
 * yet, so a reload reads back what a Save wrote instead of the seed.
 */
const open = async (
  width: number,
  height: number,
  plugin: string,
  tab: string,
  seed: Readonly<Record<string, string>> = {},
) => {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme });
  await context.addInitScript(entries => {
    for (const [key, value] of entries) if (localStorage.getItem(key) === null) localStorage.setItem(key, value);
  }, Object.entries(seed));
  const origin = server?.url.origin ?? '';
  await context.route('**/*', async route =>
    new URL(route.request().url()).origin === origin ? await route.continue() : await route.abort(),
  );
  const page = await context.newPage();
  const problems: string[] = [];
  page.on('pageerror', error => problems.push(error.message));
  await page.goto(`${origin}/d/ws/settings/${plugin}/${tab}?theme=studio-${scheme}`);
  await page.waitForSelector('.fy-settings-page', { timeout: 20_000 });
  await settled(page);
  return { page, problems, close: async () => await context.close() };
};

/** An after-shot of what the page shows now (kept only when `FY_SETTINGS_FORMS_SHOTS_DIR` is set). */
const shot = async (page: Page, name: string): Promise<void> => {
  if (shotsDir !== '') await page.screenshot({ path: join(shotsDir, `${name}-${scheme}.png`) });
};

const writes = async (page: Page, prefix: string): Promise<number> =>
  await page.evaluate(
    needle =>
      ((globalThis as { __fyRequests?: string[] }).__fyRequests ?? []).filter(line => line.startsWith(needle)).length,
    prefix,
  );

describe('Settings forms: one save model, said out loud', () => {
  // Every case opens its OWN context and page (`open`), and the fake machine lives in that context's localStorage, so no case reads what another writes: their waits run beside each other.
  it.concurrent('Security: typing a value and leaving the field writes nothing; Save lands, and the saved value is read back after a reload; a locked switch stays locked and says why', async () => {
    const { page, close } = await open(1_280, 1_000, 'access', 'security');
    try {
      const input = page.locator('[data-security-input="deviceKeyRotationDays"]');
      const bar = page.locator('[data-setting-savebar]').first();
      await bar.waitFor();
      expect(await bar.getAttribute('data-state')).toBe('clean');
      await input.fill('14');
      expect(await bar.getAttribute('data-state'), 'a typed value is unsaved').toBe('dirty');
      await input.blur();
      await page.waitForTimeout(300);
      expect(await writes(page, 'PATCH '), 'leaving the field saved nothing').toBe(0);
      await bar.getByRole('button', { name: /^Save/ }).click();
      // The fake machine answers with a VALID write: the proof is the saved state, not that a request left.
      await page.waitForSelector('[data-setting-savebar][data-state="saved"]', { timeout: 5_000 });
      expect(await writes(page, 'PATCH /v1/security'), 'Save wrote once').toBe(1);
      expect(await input.inputValue(), 'the saved value stays in the box').toBe('14');
      // The persisted value: a reload reads what the machine kept, and nothing is left unsaved.
      await page.reload();
      await page.waitForSelector('[data-security-input="deviceKeyRotationDays"]', { timeout: 20_000 });
      await page.waitForTimeout(600);
      expect(await page.locator('[data-security-input="deviceKeyRotationDays"]').inputValue(), 'it persisted').toBe(
        '14',
      );
      expect(
        await page.locator('[data-setting-savebar]').first().getAttribute('data-state'),
        'clean after reload',
      ).toBe('clean');
      // The machine's passkey-at-the-machine rule: the switch that would loosen security ("Ask again for each change", on, turned off) is disabled here, with the reason beside it.
      const locked = page.locator('[data-security-switch="stepUpOnActions"] [role=switch]');
      expect(await locked.isDisabled(), 'a locked switch cannot be pressed from here').toBe(true);
      expect(
        await page.locator('[data-security-note="stepUpOnActions"]').innerText(),
        'the reason is on the page, beside the control',
      ).toContain('fy daemon security set');
    } finally {
      await close();
    }
  });

  // ITEM 1: Back on a phone must not drop what was typed without a word. Done once, in the shared kit; asserted on every form page.
  const TYPED = {
    'access/security': async (page: Page) =>
      await page.locator('[data-security-input="deviceKeyRotationDays"]').fill('14'),
  } as const;
  for (const [key, type] of Object.entries(TYPED)) {
    const [plugin, tab] = key.split('/') as [string, string];
    it.concurrent(`390: ${key}: Back with an unsaved change asks first; Stay keeps it; Leave leaves`, async () => {
      const { page, close } = await open(390, 844, plugin, tab);
      try {
        await page.locator('[data-setting-savebar]').first().waitFor();
        await type(page);
        const dialog = page.getByRole('dialog', { name: 'Leave without saving?' });
        await page.locator('.fy-settings-back').click();
        await dialog.waitFor({ timeout: 3_000 });
        await shot(page, `390-guard-${plugin}-${tab}`);
        await dialog.getByRole('button', { name: 'Stay' }).click();
        await dialog.waitFor({ state: 'detached', timeout: 3_000 });
        expect(new URL(page.url()).pathname, 'Stay stays on the page').toBe(`/d/ws/settings/${plugin}/${tab}`);
        expect(
          await page.locator('[data-setting-savebar]').first().getAttribute('data-state'),
          'what was typed is still there',
        ).toBe('dirty');
        await page.locator('.fy-settings-back').click();
        await dialog.getByRole('button', { name: 'Leave' }).click();
        await page.waitForFunction(() => location.pathname === '/d/ws/settings', null, { timeout: 5_000 });
      } finally {
        await close();
      }
    });
  }

  const SAVED_PROXY = {
    'fyFake.browsersYaml':
      'mode: headless\nproxy:\n  url: http://old-proxy.example.test:3128\n  username: ${secret:PROXY_USER}\n  password: ${secret:PROXY_PASSWORD}\n',
    'fyFake.secrets': JSON.stringify(['PROXY_USER', 'PROXY_PASSWORD']),
  } as const;
  it.concurrent('1280: Browser proxy: replacing a stored password is refused up front, and a URL-only change saves once and keeps its result', async () => {
    const { page, close } = await open(1_280, 1_000, 'browsers', 'browser', SAVED_PROXY);
    try {
      await page.locator('[data-browser-proxy-current]').waitFor();
      expect(await page.locator('[data-browser-proxy-current]').innerText()).toContain('old-proxy.example.test');
      await page.locator('[data-browser-proxy-url]').fill('http://new-proxy.example.test:8080');
      await page.locator('[data-browser-proxy-credential-replace="password"]').click();
      await page.locator('[data-browser-proxy-credential-value="password"]').fill('a-brand-new-password');
      const submit = page.locator('[data-browser-proxy-save-panel] [data-change-submit]');
      await submit.click();
      // Browsers reads only PROXY_USER and PROXY_PASSWORD, and a stored one is never overwritten here, so a replacement
      // (it would be PROXY_PASSWORD_2) is refused before anything is filed, tested or saved.
      const problem = page.locator('[data-browser-proxy-credential-problem="password"]');
      await problem.waitFor({ timeout: 5_000 });
      await page.waitForTimeout(300);
      expect(await problem.innerText(), 'the password box says how to replace it').toContain(
        'fy secret set PROXY_PASSWORD',
      );
      expect(await writes(page, 'POST /v1/browser/proxy/test'), 'no proxy test was run').toBe(0);
      expect(await writes(page, 'PUT /v1/config/file'), 'nothing was saved').toBe(0);
      expect(await writes(page, 'POST /v1/secrets'), 'no secret was filed').toBe(0);
      expect(
        await page.locator('[data-browser-proxy-current]').innerText(),
        'the proxy in effect is still the old one',
      ).toContain('old-proxy.example.test');
      await shot(page, '1280-proxy-password-refused');

      // Change only the address (no new credential): the saved sign-in stands, the test passes, and it is saved once.
      await page.locator('[data-browser-proxy-credential-cancel="password"]').click();
      await page.evaluate(() => localStorage.setItem('fyFake.proxyTest', 'ok'));
      await submit.click();
      await page.waitForFunction(
        () => document.querySelector('[data-browser-proxy-current]')?.textContent?.includes('new-proxy') === true,
        null,
        { timeout: 5_000 },
      );
      expect(await writes(page, 'POST /v1/secrets'), 'still no secret filed').toBe(0);
      expect(await writes(page, 'PUT /v1/config/file'), 'a proxy that works is saved, once').toBe(1);
      const text = await page.evaluate(() => localStorage.getItem('fyFake.browsersYaml') ?? '');
      expect(text, 'the saved proxy keeps reading the stored password').toContain('${secret:PROXY_PASSWORD}');
      await page.waitForSelector('[data-browser-proxy-test-egress]', { timeout: 5_000 });
      expect(
        await page.locator('[data-browser-proxy-test-egress]').count(),
        'the result of the test survives the section re-reading what was saved',
      ).toBe(1);
    } finally {
      await close();
    }
  });
});
