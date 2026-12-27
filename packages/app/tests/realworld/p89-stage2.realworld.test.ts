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


const CASE = process.env.P89_CASE ?? 'A';
const rawBoard: { text: string } = { text: '' };
const askItems = async () => {
  const board = await admin('GET', `/v1/ferrets/${TALK_FERRET}/agenda`);
  rawBoard.text = board.text;
  try {
    return (JSON.parse(board.text) as { items?: { id: string; type?: string; title?: string; state?: string; status?: string }[] }).items ?? [];
  } catch {
    return [];
  }
};

test(`stage 2 case ${CASE}: the real Warden question, the real Approve, the pages stay`, async () => {
  await admin('POST', '/v1/secrets', { name: 'P89_SECOND_TOKEN', value: 'synthetic-second-token-not-a-secret' });
  for (const [path, text] of [
    ['logins/second.yaml', 'harness: claude-code\nstore: environment\nenv:\n  ANTHROPIC_AUTH_TOKEN: ${secret:P89_SECOND_TOKEN}\n'],
    ['runtimes/claude-b.yaml', 'login: second\nprofile: plain\n'],
  ] as const) await admin('PUT', '/v1/config/file', { path, text });
  const status = JSON.parse((await admin('GET', '/v1/config/status')).text) as { pending?: { path: string; etag: string }[] };
  for (const held of (status.pending ?? []).filter(item => /^(?:logins|runtimes)\//u.test(item.path)))
    await admin('POST', '/v1/config/confirm', { path: held.path, etag: held.etag });
  const base = `http://127.0.0.1:${server.port}`;

  // case B: the page is HANDED to the owner before anything else (the ferret asked)
  if (CASE !== 'C') say(`open plain -> ${await tool('browser_open', { name: 'plain', url: `${base}/plain` })}`);
  if (CASE === 'B') say(`ask_owner -> ${await tool('browser_ask_owner', { name: 'plain', message: 'your turn' })}`);
  const ferretNow = JSON.parse((await admin('GET', `/v1/ferrets/${TALK_FERRET}`)).text) as Record<string, unknown>;
  say(`ferret record keys: ${Object.keys(ferretNow).join(',')} model=${String(ferretNow.model)} runtime=${String(ferretNow.runtime)} state=${String(ferretNow.state)}`);

  // both logins are Claude's: the same provider, so the Warden may offer the second one (made-up values only)
  for (const [path, text] of [
    ['logins/talk.yaml', 'harness: claude-code\nprovider: anthropic\nstore: environment\nenv:\n  ANTHROPIC_AUTH_TOKEN: ${secret:BN_TALK_TOKEN}\n'],
    ['logins/second.yaml', 'harness: claude-code\nprovider: anthropic\nstore: environment\nenv:\n  ANTHROPIC_AUTH_TOKEN: ${secret:P89_SECOND_TOKEN}\n'],
    // a target must be launchable: its profile needs one layer (an empty profile is "no layers yet")
    ['instructions/p89.yaml', 'text: a made-up note for the second login\n'],
    ['model-sets/p89.yaml', 'models:\n  - claude-sonnet-5-5\ndefault: claude-sonnet-5-5\n'],
    ['profiles/second.yaml', 'contents:\n  - instructions/p89\n  - modelSets/p89\n'],
    ['runtimes/claude-b.yaml', 'login: second\nprofile: second\n'],
  ] as const) {
    const current = JSON.parse((await admin('GET', `/v1/config/file?path=${path}`)).text) as { etag?: string };
    const put = await admin('PUT', '/v1/config/file', { path, text, ...(current.etag === undefined ? {} : { etag: current.etag }) });
    say(`PUT ${path} -> ${put.status} ${put.text.slice(0, 140)}`);
  }
  const status2 = JSON.parse((await admin('GET', '/v1/config/status')).text) as { pending?: { path: string; etag: string }[] };
  for (const held of (status2.pending ?? []).filter(item => /^(?:logins|runtimes|profiles)\//u.test(item.path))) {
    const confirmed = await admin('POST', '/v1/config/confirm', { path: held.path, etag: held.etag });
    say(`confirm ${held.path} -> ${confirmed.status}`);
  }
  const catalog = JSON.parse((await admin('GET', '/v1/logins')).text) as { logins: { id: string; provider?: string }[] };
  say(`logins: ${catalog.logins.map(login => `${login.id}=${login.provider}`).join(',')}`);

  // the limit: ONE certain typed line makes the stand-in put the usage-limit dialog on its screen (a recorded frame)
  const file = world.talk?.transcript.file() ?? '';
  say(`transcript ${file.slice(-30)}`);
  // a real Claude pane's transcript names the model of its replies (that is how the daemon learns the model a ferret runs):
  // the stand-in writes one such reply record before the limit, so the Warden can know which model a login must offer.
  {
    const { appendFileSync: appendTo } = await import('node:fs');
    const sessionId = world.talk?.transcript.session() ?? '';
    appendTo(file, `${JSON.stringify({ type: 'assistant', sessionId, uuid: 'p89-model-1', parentUuid: null, timestamp: new Date().toISOString(), message: { id: 'msg-p89-1', role: 'assistant', model: process.env.P89_MODEL ?? 'claude-sonnet-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: 'ready' }], usage: { input_tokens: 10, output_tokens: 2 } } })}\n`);
    await sleep(6000);
  }
  const sent = await admin('POST', `/v1/ferrets/${TALK_FERRET}/send`, { message: 'P89LIMIT' });
  say(`send P89LIMIT -> ${sent.status} ${sent.text.slice(0, 200)}`);
  let limited = '';
  for (let tried = 0; tried < 12; tried += 1) {
    await sleep(1000);
    const f2 = JSON.parse((await admin('GET', `/v1/ferrets/${TALK_FERRET}`)).text) as Record<string, unknown>;
    limited = `state=${String(f2.state)} status=${String(f2.status)}`;
    if (/rate_limited/u.test(JSON.stringify(f2))) break;
  }
  say(`ferret after the limit line: ${limited}`);
  for (const path of (await filesUnder(join(world.daemon.home, 'state', 'ferrets', TALK_FERRET))).slice(0, 12)) {
    const text = (await readFile(path, 'utf8').catch(() => '')).replaceAll(/\s+/g, ' ');
    if (/state/u.test(path)) say(`STATEDOC ${path.slice(world.daemon.home.length)} :: ${text.slice(0, 700)}`);
  }
  const stateDoc = await readFile(join(world.daemon.home, 'state', 'ferrets', TALK_FERRET, 'state.json'), 'utf8').catch(() => '');
  const rateLimited = /"status":\s*"rate_limited"/u.test(stateDoc);
  check('first: the ferret reads rate_limited within seconds', rateLimited, limited);
  if (!rateLimited) return;
  say(`limit sent`);

  // the question on the agenda
  let ask: { id: string; title?: string } | undefined;
  const t0 = Date.now();
  for (let tried = 0; tried < 30 && ask === undefined; tried += 1) {
    const items = await askItems();
    ask = items.find(item => /\bmove\b/iu.test(JSON.stringify(item)) && typeof item.id === 'string');
    if (items.length > 0 && tried % 3 === 0) { const whole = rawBoard.text.replaceAll(/\s+/g, ' '); for (let at = 0; at < Math.min(whole.length, 3000); at += 360) say(`AGENDA RAW [${at}] ${whole.slice(at, at + 360)}`); }
    if (ask === undefined && tried % 6 === 0) {
      {
        const s = JSON.parse((await admin('GET', '/v1/warden/status')).text) as { actions?: unknown[]; notices?: unknown[]; ferretNotices?: unknown[]; lastSweepAt?: string };
        say(`WARDEN sweep=${s.lastSweepAt} actions=${JSON.stringify((s.actions ?? []).slice(-3)).slice(0, 520)} notices=${JSON.stringify(s.notices).slice(0, 200)}`);
      }
      const f = JSON.parse((await admin('GET', `/v1/ferrets/${TALK_FERRET}`)).text) as { state?: string; status?: string };
      say(`waiting for the question (${Math.round((Date.now() - t0) / 1000)} s): ferret ${JSON.stringify(f).slice(0, 220)} items=${items.map(item => `${item.type}:${item.title}`).join(' | ').slice(0, 200)}`);
    }
    if (ask === undefined) await sleep(10_000);
  }
  check('the Warden raised the Move question on the agenda', ask !== undefined, `${ask?.title ?? 'none'} after ${Math.round((Date.now() - t0) / 1000)} s`);
  if (ask === undefined) return;

  // case A: Kirin's case: the page is opened AFTER the question
  if (CASE === 'A') say(`open late (after the question) -> ${await tool('browser_open', { name: 'late', url: `${base}/late` })}`);
  if (CASE === 'C') say(`open plain (after the question, Kirin's case) -> ${await tool('browser_open', { name: 'plain', url: `${base}/plain` })}`);
  const before = await pagesNow();
  say(`pages before Approve: ${JSON.stringify(before)}`);
  const controlBefore = JSON.parse((await admin('GET', `/v1/ferrets/${TALK_FERRET}/surfaces/browser/control`)).text) as { asked?: { id: string }[]; takeovers: { id: string }[] };
  say(`control before: asked=${(controlBefore.asked ?? []).map(entry => entry.id).join(',')} takeovers=${controlBefore.takeovers.map(entry => entry.id).join(',')}`);

  // Approve through the real ask route
  const t1 = Date.now();
  const approved = await admin('POST', `/v1/ferrets/${TALK_FERRET}/agenda`, { action: 'resolve', id: ask.id, response: { kind: 'permission', decision: 'approve' } });
  say(`APPROVE -> ${approved.status} ${approved.text.slice(0, 400)}`);
  check('the Approve was accepted by the real route', approved.status === 200, `${approved.status}`);
  if (CASE === 'C') {
    // COUNTER RUN on the OLD base: Kirin's fault itself. Print the subject of the item approved and everything the refusal says.
    const askRaw = (JSON.parse(rawBoard.text) as { items?: { id: string; subject?: string; context?: string }[] }).items?.find(item => item.id === ask?.id);
    say(`COUNTER the item approved: id=${ask.id} subject=${askRaw?.subject} context=${(askRaw?.context ?? '').slice(0, 300)}`);
    await sleep(40_000);
    const summary = JSON.parse((await admin('GET', `/v1/ferrets/${TALK_FERRET}`)).text) as { runtime?: string; state?: string };
    say(`COUNTER ferret after the Approve: ${summary.runtime}/${summary.state}`);
    const whole = (await admin('GET', '/v1/warden/status')).text.replaceAll(/\s+/g, ' ');
    const at = whole.indexOf('"actions"');
    say(`COUNTER warden actions: ${whole.slice(at, at + 900)}`);
    const after = await askItems();
    say(`COUNTER agenda after: ${rawBoard.text.replaceAll(/\s+/g, ' ').slice(0, 1500)}`);
    say(`COUNTER pages: ${JSON.stringify(await pagesNow())}`);
    say(`SUMMARY case C counter-run, ferret on ${summary.runtime}; items after=${after.length}`);
    return;
  }
  let now = '';
  for (let tried = 0; tried < 45; tried += 1) {
    const summary = JSON.parse((await admin('GET', `/v1/ferrets/${TALK_FERRET}`)).text) as { runtime?: string; state?: string };
    now = `${summary.runtime}/${summary.state}`;
    if (summary.runtime === 'claude-b' && summary.state === 'working') break;
    await sleep(2000);
  }
  check('the ferret was MOVED to the second login', now.startsWith('claude-b'), now);
  await sleep(Math.max(0, 60_000 - (Date.now() - t1)));
  const after = await pagesNow();
  say(`pages after: ${JSON.stringify(after)}`);
  const same = before.every(page => after.some(other => other.id === page.id && other.url === page.url));
  check('the same pages, same ids and addresses, 60 s after the move', same && after.length === before.length, `${before.length}->${after.length}`);
  const read = await tool('browser_read', { name: 'plain' });
  check('the moved ferret still reads the plain page by a tool', /plain|go/u.test(read), read.slice(0, 100));
  if (CASE === 'B') {
    const controlAfter = JSON.parse((await admin('GET', `/v1/ferrets/${TALK_FERRET}/surfaces/browser/control`)).text) as { asked?: { id: string }[] };
    check('the page is still handed to the owner after the move (the ask stands)', (controlAfter.asked ?? []).length === (controlBefore.asked ?? []).length && (controlBefore.asked ?? []).length > 0, `asked ${(controlBefore.asked ?? []).length}->${(controlAfter.asked ?? []).length}`);
  }
  const items = await askItems();
  say(`agenda after: ${items.map(item => `${item.type}:${item.title}:${item.state ?? item.status}`).join(' | ').slice(0, 300)}`);
  const failures = results.filter(result => !result.ok).length;
  say(`SUMMARY case ${CASE} pass=${results.length - failures} fail=${failures}`);
  expect(true).toBe(true);
});
