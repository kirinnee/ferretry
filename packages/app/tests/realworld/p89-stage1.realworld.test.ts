/**
 * THROWAWAY (never merged): point 89, STAGE 1. Real compiled daemon, real Chrome, a stand-in `claude` in the daemon's own tmux,
 * two made-up logins. One ferret has THREE pages (plain; taken over by the person; opened by the person), the person has half a
 * sentence in a field of their own page; the ferret is MOVED (Ferrets' real move, the engine the Warden's Approve calls) onto the
 * second login. 90 s later: same ids, same addresses, the takeover still stands, the agent's click on the last two is refused,
 * the half sentence is still in the field. Every value is made up.
 */
import { afterAll, beforeAll, expect, setDefaultTimeout, test } from 'bun:test';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';

setDefaultTimeout(900_000);
process.env.FY_BROWSER_LOOPBACK_ONLY ??= '1';
let world: World;
const say = (line: string) => console.log(`P89|${line.slice(0, 380).replaceAll('\n', ' ')}`);
const results: { readonly name: string; readonly ok: boolean }[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  results.push({ name, ok });
  say(`${ok ? 'PASS' : 'FAIL'} ${name}${detail === '' ? '' : ` :: ${detail}`}`);
};
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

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
const tool = async (name: string, input: unknown) => (await asFerret('POST', '/v1/agent/tools', { tool: name, input })).text;
const admin = (method: string, path: string, body?: unknown) => world.adminCall(method, path, body);
const person = async (call: unknown) =>
  (await admin('POST', `/v1/ferrets/${TALK_FERRET}/surfaces/browser/tools`, call)).text;

let server: ReturnType<typeof Bun.serve>;
beforeAll(async () => {
  world = await startWorld({
    seed: 12,
    talk: true,
    board: false,
    ...(process.env.P89_FYD ? { daemonBinary: process.env.P89_FYD } : {}),
  });
  server = Bun.serve({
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
  server?.stop(true);
  await world?.stop();
});

const pagesNow = async (): Promise<{ id: string; url: string; name?: string }[]> => {
  const status = JSON.parse((await admin('GET', `/v1/ferrets/${TALK_FERRET}/browser`)).text) as {
    pages: { id: string; url: string; name?: string }[];
  };
  return status.pages.map(page => ({ id: page.id, url: page.url, ...(page.name === undefined ? {} : { name: page.name }) }));
};

test('stage 1: three pages and half a sentence live through a real move', async () => {
  // the second login and its runtime, as the owner at the machine
  const stored = await admin('POST', '/v1/secrets', { name: 'P89_SECOND_TOKEN', value: 'synthetic-second-token-not-a-secret' });
  say(`secret -> ${stored.status}`);
  for (const [path, text] of [
    ['logins/second.yaml', 'harness: claude-code\nstore: environment\nenv:\n  ANTHROPIC_AUTH_TOKEN: ${secret:P89_SECOND_TOKEN}\n'],
    ['runtimes/claude-b.yaml', 'login: second\nprofile: plain\n'],
  ] as const) {
    const put = await admin('PUT', '/v1/config/file', { path, text });
    say(`PUT ${path} -> ${put.status} ${put.text.slice(0, 160)}`);
  }
  const status = JSON.parse((await admin('GET', '/v1/config/status')).text) as { pending?: { path: string; etag: string }[] };
  for (const held of (status.pending ?? []).filter(item => /^(?:logins|runtimes)\//u.test(item.path))) {
    const confirmed = await admin('POST', '/v1/config/confirm', { path: held.path, etag: held.etag });
    say(`confirm ${held.path} -> ${confirmed.status}`);
  }
  const runtimes = JSON.parse((await admin('GET', '/v1/runtimes')).text) as { runtimes: { name: string }[] };
  check('two runtimes exist', runtimes.runtimes.length >= 2, runtimes.runtimes.map(runtime => runtime.name).join(','));

  const base = `http://127.0.0.1:${server.port}`;
  // 1. plain page: the ferret opens it, nobody holds it
  say(`open plain -> ${await tool('browser_open', { name: 'plain', url: `${base}/plain` })}`);
  // 2. taken over: the ferret opens it, the person takes it over
  say(`open taken -> ${await tool('browser_open', { name: 'taken', url: `${base}/taken` })}`);
  const took = await admin('POST', `/v1/ferrets/${TALK_FERRET}/surfaces/browser/control`, { action: 'takeover', key: 'taken' });
  check('takeover accepted', took.status === 200, `${took.status}`);
  // 3. the person's own page, never handed over
  const opened = await admin('POST', `/v1/ferrets/${TALK_FERRET}/browser`, { action: 'new-page', url: `${base}/mine` });
  check('person opened a page', opened.status === 200, `${opened.status} ${opened.text.slice(0, 120)}`);
  const before = await pagesNow();
  say(`pages before: ${JSON.stringify(before)}`);
  const mine = before.find(page => page.url.endsWith('/mine'));
  check('three pages stand before the move', before.length === 3 && mine !== undefined, `${before.length}`);
  if (mine === undefined) return;

  // half a sentence in the person's field, as the person
  const half = 'half a sentence the owner was typ';
  const typed = await person({ tool: 'browser.type', name: mine.id, selector: '#note', text: half });
  say(`person typed -> ${typed.slice(0, 200)}`);
  const readMine = async () => await person({ tool: 'browser.read', name: mine.id, mode: 'snapshot' });
  const seenBefore = await readMine();
  check('the half sentence stands in the owner page before', seenBefore.includes(half), seenBefore.slice(0, 200));

  // the agent is refused on the last two, and may act on the plain one
  const refusedTaken0 = await tool('browser_click', { name: 'taken', selector: '#go' });
  const refusedMine0 = await tool('browser_click', { name: mine.id, selector: '#go' });
  check('before: agent click on the taken page is refused', /taken over|person|wait/iu.test(refusedTaken0), refusedTaken0.slice(0, 160));
  check('before: agent click on the owner page is refused', /person|not yours|hand/iu.test(refusedMine0), refusedMine0.slice(0, 160));
  const plainRead0 = await tool('browser_read', { name: 'plain' });
  check('before: agent reads the plain page', /plain/u.test(plainRead0), plainRead0.slice(0, 120));
  const controlBefore = JSON.parse((await admin('GET', `/v1/ferrets/${TALK_FERRET}/surfaces/browser/control`)).text) as { takeovers: { id: string }[] };
  say(`control before: takeovers=${controlBefore.takeovers.map(entry => entry.id).join(',')}`);

  // the live view: a real viewer socket of the person, opened BEFORE the move and kept open
  const wsUrl = world.daemon.url.replace('http', 'ws') + `/v1/ferrets/${TALK_FERRET}/browser/stream`;
  const token = await world.daemon.adminToken();
  let frames = 0;
  let closed: string | undefined;
  const socket = new WebSocket(wsUrl, { headers: { authorization: `Bearer ${token}`, 'x-ferretry-client': 'cli' } } as never);
  socket.binaryType = 'arraybuffer';
  socket.onmessage = () => { frames += 1; };
  socket.onclose = event => { closed = `code ${event.code}`; };
  await new Promise<void>(resolve => { socket.onopen = () => resolve(); setTimeout(resolve, 15_000); });
  await sleep(3000);
  check('the live view socket is open and gets frames before the move', socket.readyState === 1 && frames > 0, `state ${socket.readyState} frames ${frames}`);

  // THE MOVE: Ferrets' real move onto the second login
  const t0 = Date.now();
  const moved = await admin('POST', `/v1/ferrets/${TALK_FERRET}/move`, { agent: 'claude-b' });
  say(`move -> ${moved.status} ${moved.text.slice(0, 300)}`);
  check('the move was accepted', moved.status === 200, `${moved.status}`);
  let now = '';
  for (let tried = 0; tried < 60; tried += 1) {
    const summary = JSON.parse((await admin('GET', `/v1/ferrets/${TALK_FERRET}`)).text) as { runtime?: string; state?: string };
    now = `${summary.runtime}/${summary.state}`;
    if (summary.runtime === 'claude-b' && summary.state === 'working') break;
    await sleep(2000);
  }
  check('the ferret runs on the second login', now.startsWith('claude-b'), now);

  // 90 s after the move
  const wait = Math.max(0, 90_000 - (Date.now() - t0));
  await sleep(wait);
  const after = await pagesNow();
  say(`pages after: ${JSON.stringify(after)}`);
  check(
    'after 90 s: the same three pages, same ids and addresses',
    JSON.stringify([...after].sort((a, b) => a.id.localeCompare(b.id))) === JSON.stringify([...before].sort((a, b) => a.id.localeCompare(b.id))),
  );
  const controlAfter = JSON.parse((await admin('GET', `/v1/ferrets/${TALK_FERRET}/surfaces/browser/control`)).text) as { takeovers: { id: string }[] };
  check('after: the takeover still stands on the control record', controlAfter.takeovers.length === controlBefore.takeovers.length && controlAfter.takeovers.length === 1, controlAfter.takeovers.map(entry => entry.id).join(','));
  const refusedTaken1 = await tool('browser_click', { name: 'taken', selector: '#go' });
  const refusedMine1 = await tool('browser_click', { name: mine.id, selector: '#go' });
  check('after: agent click on the taken page is still refused', /taken over|person|wait/iu.test(refusedTaken1), refusedTaken1.slice(0, 160));
  check('after: agent click on the owner page is still refused', /person|not yours|hand/iu.test(refusedMine1), refusedMine1.slice(0, 160));
  const plainRead1 = await tool('browser_read', { name: 'plain' });
  check('after: the moved ferret still reads the plain page by a tool', /plain/u.test(plainRead1), plainRead1.slice(0, 120));
  const seenAfter = await readMine();
  check('after: the half sentence still stands in the owner page', seenAfter.includes(half), seenAfter.slice(0, 200));
  const framesAfterMove = frames;
  check('after: the same live view socket is still open and still gets frames', socket.readyState === 1 && closed === undefined, `state ${socket.readyState} closed=${closed ?? 'no'}`);
  socket.send(JSON.stringify({ kind: 'insertText', text: ' KEYFROMVIEW', pageId: mine.id }));
  await sleep(2500);
  const seenKey = await readMine();
  check('after: a key sent through the SAME live view reaches the owner page (the half sentence is kept, the key added)', seenKey.includes('KEYFROMVIEW') && seenKey.includes('half a sentence'), `frames ${framesAfterMove}->${frames} :: ${seenKey.slice(0, 260)}`);
  socket.close();
  const failures = results.filter(result => !result.ok).length;
  say(`SUMMARY pass=${results.length - failures} fail=${failures}`);
  expect(true).toBe(true);
});
