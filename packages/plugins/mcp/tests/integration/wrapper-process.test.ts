import { afterEach, describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { MCP_WRAPPER_URL } from '../../daemon/adapters/wrapper-process.ts';
import { credentialDigest } from '../../daemon/lib/wrapper/digest.ts';
import { type McpWrapperCommand, type McpWrapperEvent, mcpWrapperUrl } from '../../contract/index.ts';

/**
 * THE REAL WRAPPER PROCESS, against a real (fake) server on loopback: it adds the token to each call, keeps it out of its
 * own argument list and environment, renews on a 401 through the control channel, and leaves when its stdin closes.
 * Fake tokens built at run time; the server is this test's own.
 */
const credential = 'q'.repeat(43);
const tokenOf = (n: number): string => `fake-token-${n}-${crypto.randomUUID()}`;

const cleanup: (() => void)[] = [];
if (!process.env.RIG_FYD) throw new Error('no compiled fyd');
afterEach(() => {
  for (const undo of cleanup.splice(0)) undo();
});

/** A server that accepts exactly one bearer token and records what it was sent. */
function upstream(accepted: () => string) {
  const seen: { authorization: string | null; body: string; session: string | null }[] = [];
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: async request => {
      const authorization = request.headers.get('authorization');
      seen.push({ authorization, body: await request.text().then(b => (console.log('SERVER GOT ' + (authorization === `Bearer ${accepted()}` ? 'right token ' : 'other ') + b), b)), session: request.headers.get('mcp-session-id') });
      return authorization === `Bearer ${accepted()}`
        ? new Response(JSON.stringify({ ok: true }), { headers: { 'content-type': 'application/json' } })
        : new Response('no', { status: 401, headers: { 'www-authenticate': 'Bearer' } });
    },
  });
  cleanup.push(() => void server.stop(true));
  return { url: `http://127.0.0.1:${server.port}/mcp`, seen };
}

async function startWrapper(upstreamUrl: string, listenOn = 0, waitReady = true, replayComplete = true) {
  const child = Bun.spawn([process.env.RIG_FYD!, '--plugin-child', 'mcp-wrapper'], {
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'pipe',
    env: {},
  });
  console.log('CHILD ' + (await Bun.file('/proc/' + child.pid + '/cmdline').text()).replaceAll('\0', ' '));
  cleanup.push(() => child.kill());
  const events: McpWrapperEvent[] = [];
  const waiting: (() => void)[] = [];
  void (async () => {
    const decoder = new TextDecoder();
    let pending = '';
    for await (const chunk of child.stdout) {
      pending += decoder.decode(chunk, { stream: true });
      for (let end = pending.indexOf('\n'); end >= 0; end = pending.indexOf('\n')) {
        events.push(JSON.parse(pending.slice(0, end)) as McpWrapperEvent);
        pending = pending.slice(end + 1);
        for (const wake of waiting.splice(0)) wake();
      }
    }
  })();
  const send = (command: McpWrapperCommand): void => {
    child.stdin.write(`${JSON.stringify(command)}\n`);
    child.stdin.flush();
  };
  const event = async <T extends McpWrapperEvent['type']>(type: T): Promise<Extract<McpWrapperEvent, { type: T }>> => {
    for (;;) {
      const found = events.find(
        (candidate): candidate is Extract<McpWrapperEvent, { type: T }> => candidate.type === type,
      );
      if (found !== undefined) return found;
      await new Promise<void>(resolve => waiting.push(resolve));
    }
  };
  send({ type: 'configure', upstream: upstreamUrl, host: '127.0.0.1', port: listenOn });
  const { port } = waitReady ? await event('ready') : { port: 0 };
  if (waitReady && replayComplete) send({ type: 'granted' });
  return { child, send, event, events, port, address: mcpWrapperUrl('127.0.0.1', port, credential) };
}

const call = async (address: string, body = '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"echo","arguments":{"word":"hello"}}}'): Promise<Response> =>
  await fetch(address, {
    method: 'POST',
    body,
    headers: { 'content-type': 'application/json', 'mcp-session-id': 'session-1' },
  });

describe('the wrapper process', () => {
  test('an incomplete replay exits after ten seconds even with stdin open; completed replay cancels that deadline', async () => {
    const server = upstream(() => 'unused');
    const stalled = await startWrapper(server.url, 0, true, false);
    const completed = await startWrapper(server.url);
    const completedAt = Date.now();
    expect((await call(stalled.address)).status).toBe(503);
    const result = await Promise.race([stalled.child.exited, Bun.sleep(11_000).then(() => 'still running')]);
    expect(result).toBe(1);
    await Bun.sleep(Math.max(0, 10_100 - (Date.now() - completedAt)));
    expect(completed.child.exitCode).toBeNull();
    expect((await call(completed.address)).status).toBe(401);
  }, 15_000);

  test('a replacement answers 503 until restored grants are replayed, then accepts the same credential and rejects unknown ones', async () => {
    const token = tokenOf(5);
    const server = upstream(() => token);
    const old = await startWrapper(server.url);
    old.send({ type: 'grant', digest: credentialDigest(credential) });
    old.send({ type: 'token', token });
    expect((await call(old.address)).status).toBe(200);
    old.child.kill();
    await old.child.exited;

    // Hold the replacement's replay open deliberately: a known-valid address must never start harness OAuth.
    const replacement = await startWrapper(server.url, old.port, true, false);
    const unknown = mcpWrapperUrl('127.0.0.1', replacement.port, 'r'.repeat(43));
    const waiting = await call(old.address);
    expect(waiting.status).toBe(503);
    expect(waiting.headers.get('www-authenticate')).toBeNull();
    expect(await waiting.json()).toMatchObject({ jsonrpc: '2.0', error: { code: -32_000 } });
    expect((await call(unknown)).status).toBe(503);
    replacement.send({ type: 'token', token });
    replacement.send({ type: 'grant', digest: credentialDigest(credential) });
    expect((await call(old.address)).status).toBe(503);
    expect(server.seen).toHaveLength(1);
    replacement.send({ type: 'granted' });
    let answer = await call(old.address);
    for (let tries = 0; tries < 50 && answer.status === 503; tries++) {
      await Bun.sleep(20);
      answer = await call(old.address);
    }
    expect(answer.status).toBe(200);
    expect((await call(unknown)).status).toBe(401);
    expect(server.seen).toHaveLength(2);
  });

  test('adds the token to each call, and never holds it in its argument list or environment', async () => {
    const token = tokenOf(1);
    const server = upstream(() => token);
    const wrapper = await startWrapper(server.url);
    wrapper.send({ type: 'grant', digest: credentialDigest(credential) });
    wrapper.send({ type: 'token', token });

    const answer = await call(wrapper.address);
    expect(answer.status).toBe(200);
    expect(await answer.json()).toEqual({ ok: true });
    expect(server.seen).toEqual([
      { authorization: `Bearer ${token}`, body: '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"echo","arguments":{"word":"hello"}}}', session: 'session-1' },
    ]);

    // The token went over stdin and nowhere else: not argv, not the environment.
    if (process.platform === 'linux') {
      const cmdline = readFileSync(`/proc/${wrapper.child.pid}/cmdline`, 'utf8');
      const environ = readFileSync(`/proc/${wrapper.child.pid}/environ`, 'utf8');
      expect(cmdline).not.toContain(token);
      expect(environ).not.toContain(token);
      expect(cmdline).not.toContain(server.url);
    }
  });

  test('refuses a call that has no credential the daemon granted, and one that was revoked', async () => {
    const token = tokenOf(2);
    const server = upstream(() => token);
    const wrapper = await startWrapper(server.url);
    wrapper.send({ type: 'grant', digest: credentialDigest(credential) });
    wrapper.send({ type: 'token', token });
    expect((await call(mcpWrapperUrl('127.0.0.1', wrapper.port, 'r'.repeat(43)))).status).toBe(401);
    expect((await call(`http://127.0.0.1:${wrapper.port}/mcp`)).status).toBe(401);
    expect((await call(wrapper.address)).status).toBe(200);
    wrapper.send({ type: 'revoke', digest: credentialDigest(credential) });
    // A command is handled in order, so the next call meets the revocation.
    for (let tries = 0; tries < 50 && (await call(wrapper.address)).status !== 401; tries++) await Bun.sleep(20);
    expect((await call(wrapper.address)).status).toBe(401);
    expect(server.seen.every(seen => seen.authorization === `Bearer ${token}`)).toBe(true);
  });

  test('a 401 asks the daemon for a new token over the control channel, and the call is retried once with it', async () => {
    const fresh = tokenOf(4);
    const server = upstream(() => fresh);
    const wrapper = await startWrapper(server.url);
    wrapper.send({ type: 'grant', digest: credentialDigest(credential) });
    wrapper.send({ type: 'token', token: tokenOf(3) });

    const pending = call(wrapper.address);
    expect(await wrapper.event('renew')).toEqual({ type: 'renew', reason: 'unauthorized' });
    wrapper.send({ type: 'token', token: fresh });
    const answer = await pending;
    expect(answer.status).toBe(200);
    expect(server.seen.map(seen => seen.authorization?.endsWith(fresh))).toEqual([false, true]);
  });

  test('a sign-in the daemon says is gone answers in words and never reaches the server again', async () => {
    const server = upstream(() => 'unused');
    const wrapper = await startWrapper(server.url);
    wrapper.send({ type: 'grant', digest: credentialDigest(credential) });
    wrapper.send({ type: 'unavailable', reason: 'Sign in to this server again in Ferretry.' });
    let answer = await call(wrapper.address);
    for (let tries = 0; tries < 50 && answer.status === 502; tries++) answer = await call(wrapper.address);
    expect(answer.status).toBe(503);
    expect(await answer.text()).toContain('Sign in to this server again');
    expect(server.seen).toHaveLength(0);
  });

  test('leaves when the daemon’s end of the channel closes, so it can never outlive the daemon', async () => {
    const wrapper = await startWrapper(upstream(() => 'unused').url);
    wrapper.child.stdin.end();
    expect(await wrapper.child.exited).toBe(0);
  });

  test('a port another process holds: it says so, listens nowhere, and leaves', async () => {
    const { url } = upstream(() => 'unused');
    const taken = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('mine') });
    cleanup.push(() => void taken.stop(true));
    const wrapper = await startWrapper(url, taken.port as number, false);
    expect(await wrapper.event('port-taken')).toEqual({ type: 'port-taken' });
    expect(await wrapper.child.exited).toBe(1);
    expect(wrapper.events.map(event => event.type)).toEqual(['port-taken']);
  });
});
