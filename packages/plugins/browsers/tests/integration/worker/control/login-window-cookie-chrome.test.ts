import { it } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import should from 'should';
import { NodeBrowserLoginRuntime } from '../../../../daemon/worker/control/adapters/login-runtime.ts';
import { unprovenListenerProver } from '../../../support/listener-prover.ts';
import { loginProcesses } from '../../../support/process-workers.ts';

const CHROME_FLAGS = ['--no-first-run', '--no-default-browser-check', '--no-sandbox', '--disable-gpu'];

/** The names of the cookies a profile holds, read by a second Chrome that DOES have a debugging port (the window under test has none). */
async function cookiesOf(chrome: string, profile: string): Promise<string[]> {
  const probe = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response() });
  const port = probe.port as number;
  probe.stop(true);
  const reader = Bun.spawn(
    [
      chrome,
      ...CHROME_FLAGS,
      '--headless=new',
      `--user-data-dir=${profile}`,
      `--remote-debugging-port=${port}`,
      'about:blank',
    ],
    { stdout: 'ignore', stderr: 'ignore' },
  );
  try {
    let endpoint = '';
    for (let tries = 0; tries < 100 && endpoint === ''; tries += 1) {
      endpoint = await fetch(`http://127.0.0.1:${port}/json/version`)
        .then(async response => ((await response.json()) as { webSocketDebuggerUrl: string }).webSocketDebuggerUrl)
        .catch(async () => {
          await Bun.sleep(100);
          return '';
        });
    }
    return await new Promise<string[]>((resolve, reject) => {
      const socket = new WebSocket(endpoint);
      socket.onopen = () => socket.send(JSON.stringify({ id: 1, method: 'Storage.getCookies', params: {} }));
      socket.onerror = () => reject(new Error('Chrome inspection failed'));
      socket.onmessage = event => {
        const reply = JSON.parse(String(event.data)) as { id?: number; result?: { cookies: { name: string }[] } };
        if (reply.id !== 1) return;
        socket.close();
        resolve((reply.result?.cookies ?? []).map(cookie => cookie.name));
      };
    });
  } finally {
    reader.kill('SIGKILL');
    await reader.exited;
  }
}

/**
 * THE SIGN-IN WINDOW HAS NO DEBUGGING PORT, ON PURPOSE, so it is ended by a signal alone. SIGTERM makes Chrome exit without writing what is
 * younger than its last write (a sign-in cookie of a day among it); SIGINT is its orderly shutdown. A person signs in by hand and presses
 * done: the window closes at once, and the cookie must be there when the next browser starts on the profile.
 */
it('should keep a cookie a site set when the sign-in window, headed on a private display, is closed at once', async () => {
  const chrome = Bun.which('google-chrome') ?? Bun.which('chromium');
  if (chrome === null) throw new Error('this test needs a real Chrome on PATH');
  const xvfb = Bun.which('Xvfb');
  if (xvfb === null) throw new Error('this test needs Xvfb on PATH');
  const root = await mkdtemp(join(tmpdir(), 'ferretry-login-cookie-'));
  const profile = join(root, 'profile');
  const number = 200 + Math.floor(Math.random() * 700);
  const screen = Bun.spawn([xvfb, `:${number}`, '-screen', '0', '1024x768x24', '-nolisten', 'tcp'], {
    stdout: 'ignore',
    stderr: 'ignore',
  });
  const site = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: () =>
      new Response('<p>site</p>', {
        headers: { 'content-type': 'text/html', 'set-cookie': 'session=signed-in; Max-Age=86400; Path=/' },
      }),
  });
  const window = Bun.spawn([chrome, ...CHROME_FLAGS, `--user-data-dir=${profile}`, String(site.url)], {
    env: { ...process.env, DISPLAY: `:${number}` },
    stdout: 'ignore',
    stderr: 'ignore',
  });
  try {
    for (let tries = 0; tries < 100 && !existsSync(`/tmp/.X11-unix/X${number}`); tries += 1) await Bun.sleep(100);
    await Bun.sleep(2_500);
    const runtime = new NodeBrowserLoginRuntime({
      listenerProver: unprovenListenerProver(),
      processes: loginProcesses(),
      display: { display: async () => `:${number}`, authority: () => '', close: async () => undefined },
      secretsDirectory: root,
    });

    // Act — the window is closed the way the daemon closes it.
    await runtime.terminateChrome({
      pid: window.pid,
      exited: window.exited.then(code => code ?? -1),
      kill: signal => void window.kill(signal),
    });

    // Assert — the next browser on the profile has the cookie.
    should(await cookiesOf(chrome, profile)).containEql('session');
  } finally {
    window.kill('SIGKILL');
    screen.kill('SIGKILL');
    await Promise.all([window.exited, screen.exited]);
    site.stop(true);
    await rm(root, { recursive: true, force: true });
  }
}, 120_000);
