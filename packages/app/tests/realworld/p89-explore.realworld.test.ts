/** THROWAWAY (never merged): what the sandbox world holds, and whether the ferret's own browser tool opens a page. Made-up values only. */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(600_000);
process.env.FY_BROWSER_LOOPBACK_ONLY ??= '1';
process.env.FY_CHROME_BIN ??= Bun.which('google-chrome') ?? Bun.which('chromium') ?? '';
let world: World;
const say = (line: string) => console.log(`P89|${line.slice(0, 320).replaceAll('\n', ' ')}`);

const filesUnder = async (dir: string): Promise<string[]> => {
  const found: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...(await filesUnder(path)));
    else if (entry.isFile()) found.push(path);
  }
  return found;
};
const ferretBearer = async (): Promise<string> => {
  for (const path of await filesUnder(world.daemon.home)) {
    if (!path.endsWith('talk-token')) continue;
    const found = /fys_[A-Za-z0-9_-]{43}/u.exec(await readFile(path, 'utf8').catch(() => ''));
    if (found !== null) return found[0];
  }
  throw new Error('no ferret credential');
};
const asFerret = async (method: string, path: string, body?: unknown) => {
  const response = await fetch(`${world.daemon.url}${path}`, {
    method,
    headers: {
      authorization: `Bearer ${await ferretBearer()}`,
      'content-type': 'application/json',
      'x-ferretry-client': 'cli',
      'x-fy-request-id': crypto.randomUUID(),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, text: await response.text() };
};
let pages: ReturnType<typeof Bun.serve>;
beforeAll(async () => {
  world = await startWorld({ seed: 12, talk: true, board: false, ...(process.env.P89_FYD ? { daemonBinary: process.env.P89_FYD } : {}) });
  pages = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: request =>
      new Response(
        `<!doctype html><title>${new URL(request.url).pathname}</title><input id="note" name="note"><button id="go" onclick="document.title='clicked'">go</button>`,
        { headers: { 'content-type': 'text/html' } },
      ),
  });
});
afterAll(async () => {
  pages?.stop(true);
  await world?.stop();
});

test('explore', async () => {
  say(`chrome=${process.env.FY_CHROME_BIN}`);
  for (const path of ['/v1/logins', '/v1/runtimes', `/v1/ferrets/${TALK_FERRET}`, '/v1/browser/state'])
    say(`${path} -> ${JSON.stringify((await world.adminCall('GET', path)).text).slice(0, 300)}`);
  for (const path of (await filesUnder(join(world.daemon.home, 'config'))).slice(0, 40)) {
    const text = (await readFile(path, 'utf8').catch(() => '')).replaceAll(/\s+/g, ' ');
    say(`FILE ${path.slice(world.daemon.home.length)} :: ${text.slice(0, 260)}`);
  }
  for (const path of (await filesUnder(join(world.daemon.home, 'state', 'logins'))).slice(0, 20)) say(`LOGINFILE ${path.slice(world.daemon.home.length)}`);
  const opened = await asFerret('POST', '/v1/agent/tools', {
    tool: 'browser_open',
    input: { name: 'plain', url: `http://127.0.0.1:${pages.port}/plain` },
  });
  say(`browser_open -> ${opened.status} ${opened.text}`);
  const list = await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}/browser`);
  say(`status -> ${list.status} ${list.text}`);
  expect(true).toBe(true);
});
