/**
 * THE BUILT APP IN REAL CHROME WITH THE REAL HEADERS (a manual script, not a test: nothing joins the browser-test cap).
 *
 *   bun packages/plugins/voice/tests/realworld/mic-worklet-built/run.ts
 *
 * It builds the page `probe.ts` with the app's own Vite configuration (so the worklet is the hashed file the app ships), serves `dist` with
 * the `/*` headers of `packages/app/public/_headers` exactly as written (Content-Security-Policy with `require-trusted-types-for 'script'`,
 * `worker-src 'self'`, Permissions-Policy), opens it in real Chrome with a fake microphone, and NO `bypassCSP`. It asks the page what it saw:
 * the console line that names the reader, units sent, every policy violation, and the refused forms of the Trusted Types allowance.
 */
import { mkdtemp, readFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { chromium } from 'playwright-core';

const here = import.meta.dir;
const app = resolve(here, '../../../../../app');

/** The headers of the `/*` rule, as written. */
async function realHeaders(): Promise<Record<string, string>> {
  const text = await readFile(join(app, 'public/_headers'), 'utf8');
  const headers: Record<string, string> = {};
  let inRule = false;
  for (const line of text.split('\n')) {
    if (/^\S/u.test(line) && !line.startsWith('#')) inRule = line.trim() === '/*';
    else if (inRule && /^\s+[A-Za-z-]+:/u.test(line)) {
      const at = line.indexOf(':');
      headers[line.slice(0, at).trim()] = line.slice(at + 1).trim();
    }
  }
  if (headers['Content-Security-Policy'] === undefined) throw new Error('no Content-Security-Policy in the /* rule');
  return headers;
}

export async function main(): Promise<void> {
  const out = await mkdtemp(join(tmpdir(), 'ferretry-mic-built-'));
  // Vite is the app package's own dependency: resolved from there, as its build does.
  const { build } = (await import(Bun.resolveSync('vite', app))) as {
    build(config: Record<string, unknown>): Promise<unknown>;
  };
  const config = (await import(join(app, 'vite.config.ts'))).default;
  await build({
    // The app's own build settings for what this page needs (worker format and plugins, aliases, define, target); not its page plugins:
    // one of them checks that the headers' script hashes belong to the pages the FULL build emits, which this one page is not.
    define: config.define,
    worker: config.worker,
    resolve: config.resolve,
    configFile: false,
    // `/@fy-zod-jitless` (first in index.html) is the app's own file, named here by its path so no test imports across packages.
    plugins: [
      {
        name: 'fy-zod-jitless',
        resolveId: (id: string) => (id === '/@fy-zod-jitless' ? join(app, 'src/security/zod-jitless.ts') : undefined),
      },
    ],
    root: here,
    publicDir: false,
    logLevel: 'warn',
    build: { ...config.build, outDir: out, emptyOutDir: true, rollupOptions: { input: join(here, 'index.html') } },
  });
  const assets = await readdir(join(out, 'assets'));
  const worklet = assets.find(name => /^mic-worklet-[A-Za-z0-9_-]+\.js$/u.test(name));
  console.log(`built: ${worklet === undefined ? 'NO mic-worklet-<hash>.js in dist/assets' : `/assets/${worklet}`}`);
  const headers = await realHeaders();
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async request => {
      const path = new URL(request.url).pathname;
      const file = Bun.file(join(out, path === '/' ? 'index.html' : path.slice(1)));
      if (!(await file.exists())) return new Response('not found', { status: 404 });
      return new Response(file, { headers });
    },
  });
  const executablePath = Bun.which('google-chrome') ?? Bun.which('chromium');
  if (executablePath === null) throw new Error('no Chrome on PATH');
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: [
      '--use-fake-device-for-media-stream',
      '--use-fake-ui-for-media-stream',
      '--autoplay-policy=no-user-gesture-required',
    ],
  });
  let failed = false;
  try {
    const context = await browser.newContext({ permissions: ['microphone'], bypassCSP: false });
    const page = await context.newPage();
    const pageConsole: string[] = [];
    page.on('console', message => pageConsole.push(`${message.type()}: ${message.text()}`));
    page.on('pageerror', error => pageConsole.push(`pageerror: ${error.message}`));
    await page.goto(`http://127.0.0.1:${String(server.port)}/`);
    await Bun.sleep(4_000);
    const probe = (await page.evaluate(() => (globalThis as unknown as { __probe: unknown }).__probe)) as {
      console: string[];
      units: number;
      loud: number;
      failed: string;
      refused: Record<string, string>;
      violations: string[];
      plain: string;
      plainViolations: string[];
    };
    console.log(
      `CSP header: ${(headers['Content-Security-Policy'] ?? '').slice(0, 60)}… (require-trusted-types-for: ${String(headers['Content-Security-Policy']?.includes("require-trusted-types-for 'script'"))})`,
    );
    console.log(
      `reader line(s): ${JSON.stringify(probe.console.filter(line => line.includes('voice microphone reader')))}`,
    );
    console.log(
      `units sent: ${String(probe.units)} (with sound: ${String(probe.loud)}), failure: ${probe.failed || 'none'}`,
    );
    console.log(`policy violations: ${JSON.stringify(probe.violations)}`);
    console.log(
      `the address as a plain string (no policy): ${probe.plain}; violations it raised: ${JSON.stringify(probe.plainViolations)}`,
    );
    console.log(`refused forms: ${JSON.stringify(probe.refused)}`);
    console.log(`page console (all): ${JSON.stringify(pageConsole.slice(0, 20))}`);
    const worked =
      probe.console.some(line => line.includes('voice microphone reader: worklet')) &&
      probe.units > 20 &&
      probe.violations.length === 0 &&
      probe.failed === '' &&
      Object.values(probe.refused).every(answer => answer === 'refused');
    failed = !worked;
    console.log(worked ? 'RESULT: green (worklet reader loaded under the real headers, no violation)' : 'RESULT: RED');
  } finally {
    await browser.close();
    server.stop(true);
  }
  if (failed) process.exitCode = 1;
}

if (import.meta.main) await main();
