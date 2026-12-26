import { describe, setDefaultTimeout, test } from 'bun:test';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { startWorld } from './bad-network/world.ts';

setDefaultTimeout(1_200_000);
const say = (line: string): void => console.log(`WALK|${line}`);
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));
type Call = (method: string, path: string, body?: unknown) => Promise<{ status: number; text: string }>;
const sse = (events: readonly (readonly [string, unknown])[]): string => events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('');
const reply = (text: string): string =>
  sse([
    ['message_start', { type: 'message_start', message: { id: 'm', model: 'meadow-1', usage: { input_tokens: 5, output_tokens: 1 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } }],
    ['message_stop', { type: 'message_stop' }],
  ]);

describe('move a ferret of Ferretry Free from one key to another', () => {
  test('the chat goes along', async () => {
    const seen: string[] = [];
    const server = Bun.serve({
      port: 0, hostname: '127.0.0.1',
      async fetch(request) {
        const body = await request.text();
        const key = `${request.headers.get('x-api-key') ?? ''}${request.headers.get('authorization') ?? ''}`;
        const line = `${new URL(request.url).pathname} key ${/first/u.test(key) ? 'FIRST' : /second/u.test(key) ? 'SECOND' : 'none'} model ${/"model":"([^"]*)"/u.exec(body)?.[1]} knows-the-well ${body.includes('garden well')} knows-the-answer ${body.includes('The well is deep')}`;
        seen.push(line);
        say(`provider|${line}`);
        return new Response(reply(body.includes('second question') ? 'I remember the garden well.' : 'The well is deep.'), { headers: { 'content-type': 'text/event-stream' } });
      },
    });
    const world = await startWorld({ seed: 7, talk: true, board: false, daemonBinary: process.env.FY_WALK_FYD ?? '' });
    const call = world.adminCall as unknown as Call;
    const config = join(world.daemon.home, 'config');
    for (const [id, secret] of [['first', 'KEY_ONE'], ['second', 'KEY_TWO']] as const) {
      await call('POST', '/v1/secrets', { name: secret, value: `synthetic-${id}-not-a-secret-value` });
      await writeFile(join(config, `logins/${id}.yaml`), `harness: claude-code\nstore: environment\npreset: qwen-coding-plan\nenv:\n  ANTHROPIC_BASE_URL: http://127.0.0.1:${server.port}\n  ANTHROPIC_AUTH_TOKEN: \${secret:${secret}}\n  ANTHROPIC_MODEL: meadow-1\n`, { mode: 0o600 });
      await writeFile(join(config, `runtimes/free-${id}.yaml`), `harness: ferretry-free\nlogin: ${id}\nprofile: plain\n`, { mode: 0o600 });
    }
    for (let i = 0; i < 3; i += 1) {
      await sleep(3000);
      const status = JSON.parse((await call('GET', '/v1/config/status')).text) as { pending?: { path: string; etag: string }[] };
      for (const held of status.pending ?? []) say(`confirm|${held.path} ${(await call('POST', '/v1/config/confirm', { path: held.path, etag: held.etag })).status}`);
    }
    const { runtimes } = JSON.parse((await call('GET', '/v1/runtimes')).text) as { runtimes: { name: string; launch: unknown; discovery?: { choices: { id: string }[] } }[] };
    for (const item of runtimes) say(`runtime|${item.name}|${JSON.stringify(item.launch)}|${item.discovery?.choices.map(choice => choice.id).join(' ')}`);
    const started = await call('POST', '/v1/ferrets', { name: 'Ada', runtime: 'free-first', harness: 'ferretry-free', folder: join(world.daemon.home, '..', 'work-talk'), mode: 'interactive', prompt: 'Tell me about the garden well.' });
    say(`start|${started.status} ${started.text.slice(0, 300)}`);
    const { id } = JSON.parse(started.text) as { id: string };
    const look = async (name: string): Promise<void> => {
      const record = JSON.parse((await call('GET', `/v1/ferrets/${id}`)).text) as Record<string, unknown>;
      say(`${name}|state ${record.state} runtime ${record.runtime} model ${record.model} conversation ${record.harnessConversation} launches ${record.launchCount}`);
      const chat = await call('GET', `/v1/ferrets/${id}/messages?limit=20`);
      say(`${name}-chat|${chat.status} ${[...chat.text.matchAll(/"text":"([^"]{0,60})/gu)].map(m => m[1]).join(' / ')}`);
    };
    await sleep(15_000);
    await look('before');
    const models = await call('GET', `/v1/ferrets/${id}/runtime-models`);
    say(`runtime-models|${models.status} ${models.text.slice(0, 200)}`);
    const moved = await call('POST', `/v1/ferrets/${id}/move`, { agent: 'free-second' });
    say(`move|${moved.status} ${moved.text.slice(0, 400)}`);
    await sleep(10_000);
    await look('after');
    const sent = await call('POST', `/v1/ferrets/${id}/send`, { message: 'This is the second question: do you remember?' });
    say(`send|${sent.status} ${sent.text.slice(0, 200)}`);
    await sleep(15_000);
    await look('end');
    await world.stop();
    server.stop(true);
  });
});
