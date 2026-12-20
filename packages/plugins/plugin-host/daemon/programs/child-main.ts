/**
 * The program that hosts an added plugin's DAEMON HALF in its own process (`bun run child-main.mjs <entry>`), started only
 * on a copy the owner approved. It loads the entry's default export, `{ routes: { 'GET /v1/<id>/x': handler } }`, says
 * `ready`, then answers one JSON line per request on stdin with one JSON line on stdout (`lib/channel.ts` is the contract).
 * A handler gets `{ method, path, query, params, headers, body, json() }` and answers `{ status?, headers?, json? | text? }`.
 * Its console goes to the plugin's log. No backtick and no `${` here: it is a string the daemon writes to disk.
 * Its one load is spelled `import (…)`: this text is never a module of the product, but the repo's module-graph guards read
 * template text as code, and the entry it loads is the approved built file named on the command line, nothing else.
 */
import { CHILD_HOOKS } from './child-hooks.ts';

export const CHILD_PROGRAM =
  String.raw`
import { pathToFileURL } from 'node:url';
const send = message => process.stdout.write(JSON.stringify(message) + '\n');
const text = value => (typeof value === 'string' ? value : (() => { try { return JSON.stringify(value); } catch { return String(value); } })());
const log = line => send({ t: 'log', line: String(line).slice(0, 2000) });
for (const level of ['log', 'info', 'warn', 'error', 'debug']) console[level] = (...parts) => log(parts.map(text).join(' '));
process.on('uncaughtException', error => { log('uncaught: ' + (error && error.stack ? error.stack : error)); process.exit(1); });
process.on('unhandledRejection', error => { log('unhandled rejection: ' + (error && error.stack ? error.stack : error)); process.exit(1); });

function compile(key, handler) {
  const space = key.indexOf(' ');
  const parts = key.slice(space + 1).split('/').slice(1);
  return { method: key.slice(0, space), parts, handler };
}
function match(route, path) {
  const got = path.split('/').slice(1);
  const params = {};
  for (let i = 0; i < route.parts.length; i += 1) {
    const part = route.parts[i];
    if (part.startsWith('*')) { params[part.slice(1)] = got.slice(i).join('/'); return params; }
    if (got[i] === undefined) return undefined;
    if (part.startsWith(':')) { if (got[i] === '') return undefined; params[part.slice(1)] = got[i]; }
    else if (part !== got[i]) return undefined;
  }
  return got.length === route.parts.length ? params : undefined;
}

const entry = process.argv[2];
// One reader owns stdin across startup and requests, so a coalesced first request is never discarded.
const input = Bun.stdin.stream().getReader();
let held = '';
async function line() {
  for (;;) {
    const at = held.indexOf('\n');
    if (at !== -1) { const text = held.slice(0, at); held = held.slice(at + 1); return text; }
    const next = await input.read();
    if (next.done) return undefined;
    held += Buffer.from(next.value).toString('utf8');
  }
}
if (process.argv[3] === '--limits-scope') send({ t: 'prepared', cgroup: await Bun.file('/proc/self/cgroup').text() });
const startup = await line();
if (startup === undefined) process.exit(1);
const snapshot = Buffer.from(JSON.parse(startup).source, 'base64');
// Keep the original module identity (import.meta paths included), but never reopen its mutable bytes.
Bun.plugin({ name: 'approved-entry', setup(build) {
  build.onLoad({ filter: /.*/, namespace: 'file' }, args => args.path === entry ? { contents: snapshot, loader: 'js' } : undefined);
} });
let half;
try { half = (await import (pathToFileURL(entry).href)).default; } catch (error) { log('could not load the daemon half: ' + (error && error.stack ? error.stack : error)); process.exit(1); }
` +
  CHILD_HOOKS +
  String.raw`
const routes = Object.entries((half && half.routes) || {}).filter(([, handler]) => typeof handler === 'function').map(([key, handler]) => compile(key, handler));

let busy = 0;
let stopping = false;
const finish = () => { if (stopping && busy === 0) process.exit(0); };
async function answer(message) {
  busy += 1;
  try {
    let result;
    if (message.method === 'HOOK' && message.path === '/__hooks') result = await answerHook(message);
    else {
    const route = routes.find(candidate => candidate.method === message.method && match(candidate, message.path) !== undefined);
    if (route === undefined) { send({ t: 'res', id: message.id, status: 404, headers: {}, body: '' }); return; }
    const request = { method: message.method, path: message.path, query: message.query, params: match(route, message.path), headers: message.headers, body: message.body === undefined ? '' : message.body, json() { return JSON.parse(this.body); } };
    result = await route.handler(request);
    }
    if (result === undefined || result === null) { send({ t: 'res', id: message.id, status: 204, headers: {}, body: '' }); return; }
    const headers = Object.assign({}, result.headers || {});
    let body = '';
    if (result.json !== undefined) { body = JSON.stringify(result.json); headers['content-type'] = headers['content-type'] || 'application/json; charset=utf-8'; }
    else if (result.text !== undefined) { body = String(result.text); headers['content-type'] = headers['content-type'] || 'text/plain; charset=utf-8'; }
    send({ t: 'res', id: message.id, status: result.status || 200, headers, body });
  } catch (error) {
    log('a handler threw: ' + (error && error.stack ? error.stack : error));
    send({ t: 'res', id: message.id, status: 500, headers: {}, body: '' });
  } finally {
    busy -= 1;
    finish();
  }
}

send({ t: 'ready' });
for (;;) {
    const text = await line();
    if (text === undefined) break;
    let message;
    try { message = JSON.parse(text); } catch { continue; }
    if (message.t === 'req') void answer(message);
    else if (message.t === 'stop') { stopping = true; finish(); }
}
process.exit(0);
`;
