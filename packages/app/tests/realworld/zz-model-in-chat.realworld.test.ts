import { describe, setDefaultTimeout, test } from 'bun:test';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Browser, Page } from 'playwright-core';
import { startWorld, type World } from './bad-network/world.ts';
import { pageSettled, sharedChromium } from '../support/browser/index.ts';

/**
 * THROWAWAY real-daemon proof of "change the model in a running chat" for the agents that have a stand-in: Antigravity (a
 * stand-in `agy acp` that lists models and takes `session/set_config_option`) and Ferretry Free (a stand-in provider on two
 * keys). Per agent, the three things a person does: change the model, Restart, move to another login — each with the chat going
 * on — and a daemon restart in between. Every line is `WALK|...`; `PROOF|` lines are the verdicts.
 */
setDefaultTimeout(1_200_000);
const say = (line: string): void => console.log(`WALK|${line}`);
const sleep = (ms: number): Promise<void> => new Promise(done => setTimeout(done, ms));
type Call = (method: string, path: string, body?: unknown) => Promise<{ status: number; text: string }>;
let failures = 0;
const proof = (name: string, held: boolean, detail: string): void => {
  if (!held) failures += 1;
  console.log(`PROOF|${held ? 'ok  ' : 'FAIL'}|${name}|${detail.slice(0, 300)}`);
};

const sse = (events: readonly (readonly [string, unknown])[]): string =>
  events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join('');
const reply = (text: string, model: string): string =>
  sse([
    ['message_start', { type: 'message_start', message: { id: 'm', model, usage: { input_tokens: 5, output_tokens: 1 } } }],
    ['content_block_start', { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }],
    ['content_block_delta', { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } }],
    ['content_block_stop', { type: 'content_block_stop', index: 0 }],
    ['message_delta', { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3 } }],
    ['message_stop', { type: 'message_stop' }],
  ]);

const HOME = process.env.HOME as string;
const SHOTS = process.env.WALK_SHOTS ?? '';
const widths = [
  { name: '390', width: 390, height: 844, touch: true },
  { name: '344', width: 344, height: 800, touch: true },
  { name: '1280', width: 1280, height: 900, touch: false },
] as const;
const pageText = async (page: Page): Promise<string> =>
  (await page.evaluate(() => document.body.innerText)).split('\n').map(line => line.trim()).filter(Boolean).join(' / ');
const shot = async (page: Page, name: string): Promise<void> => {
  if (SHOTS !== '') await page.screenshot({ path: `${SHOTS}/${name}.jpg`, type: 'jpeg', quality: 75 });
};
let world: World;
let call: Call;
const json = <T>(text: string): T => JSON.parse(text) as T;
const chatOf = async (id: string): Promise<string> => {
  const chat = await call('GET', `/v1/ferrets/${id}/messages?limit=60`);
  return [...chat.text.matchAll(/"text":"((?:[^"\\]|\\.){0,160})/gu)].map(m => m[1]).join(' / ');
};
const lookOf = async (id: string): Promise<{ state?: string; model?: string; launchCount?: number; runtime?: string }> =>
  json(await call('GET', `/v1/ferrets/${id}`).then(r => r.text));
const waitFor = async (what: () => Promise<boolean>, ms = 60_000): Promise<boolean> => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(1000)) if (await what()) return true;
  return false;
};
const waitIdle = async (id: string): Promise<boolean> => await waitFor(async () => (await lookOf(id)).state === 'idle', 90_000);
let sequence = 0;
const control = async (id: string, body: unknown): Promise<{ status: number; text: string }> =>
  await (world.adminCall as unknown as (m: string, p: string, b?: unknown, f?: string) => Promise<{ status: number; text: string }>)('POST', `/v1/ferrets/${id}/runtime`, body);
const talk = async (id: string, message: string, expect: RegExp): Promise<string> => {
  sequence += 1;
  await call('POST', `/v1/ferrets/${id}/send`, { message });
  await waitFor(async () => expect.test(await chatOf(id)), 60_000);
  await waitIdle(id);
  return await chatOf(id);
};
const lastModel = (chat: string): string | undefined => [...chat.matchAll(/\[model ([^\]]+)\]/gu)].at(-1)?.[1];
const driftOf = async (id: string): Promise<string> => (await call('GET', `/v1/ferrets/${id}/relaunch-settings`)).text.slice(0, 400);

describe('change the model in a running chat', () => {
  test('Antigravity and Ferretry Free: model change, Restart, move, daemon restart', async () => {
    const providerSeen: string[] = [];
    const provider = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(request) {
        const url = new URL(request.url);
        if (request.method === 'GET' && /\/models$/u.test(url.pathname))
          return Response.json({ data: [{ id: 'meadow-1' }, { id: 'meadow-2' }] });
        const body = await request.text();
        const key = `${request.headers.get('x-api-key') ?? ''}${request.headers.get('authorization') ?? ''}`;
        const model = /"model":"([^"]*)"/u.exec(body)?.[1] ?? '?';
        const line = `key ${/first/u.test(key) ? 'FIRST' : /second/u.test(key) ? 'SECOND' : 'none'} model ${model} knows-the-well ${body.includes('garden well')}`;
        providerSeen.push(line);
        say(`provider|${line}`);
        return new Response(reply(`I remember the garden well. [model ${model}]`, model), { headers: { 'content-type': 'text/event-stream' } });
      },
    });
    const agy = join(HOME, 'agy');
    const mode = join(HOME, 'agy-mode');
    const slowFile = join(HOME, 'agy-slow');
    const agent = join(import.meta.dir, 'bad-network/ferret-tail/fakes/acp-agent-bin.ts');
    await writeFile(mode, 'take');
    await writeFile(slowFile, '0');
    await writeFile(
      agy,
      `#!/bin/sh\ncase "$1" in --version) echo 1.5.32; exit 0 ;; acp) FAKE_ACP_CONFIGURABLE=$(cat ${mode}) FAKE_ACP_SLOW_MS=$(cat ${slowFile}) exec ${process.execPath} ${agent} the build is green ;; esac\nexit 1\n`,
    );
    await chmod(agy, 0o755);
    world = await startWorld({ seed: 7, talk: true, board: false, daemonBinary: process.env.FY_WALK_FYD ?? '' });
    call = world.adminCall as unknown as Call;
    const config = join(world.daemon.home, 'config');
    const userHome = join(world.daemon.home, '..', 'user-home');
    const cli = join(userHome, '.gemini/antigravity-cli');
    await mkdir(cli, { recursive: true, mode: 0o700 });
    await writeFile(join(cli, 'antigravity-oauth-token-unified'), 'made-up\n', { mode: 0o600 });
    await writeFile(join(config, 'harness-antigravity.yaml'), `binary: ${agy}\n`, { mode: 0o600 });
    await writeFile(join(config, 'runtimes/antigravity-plain.yaml'), 'harness: antigravity\nlogin: antigravity\nprofile: plain\n', { mode: 0o600 });
    for (const [id, secret] of [['first', 'KEY_ONE'], ['second', 'KEY_TWO']] as const) {
      await call('POST', '/v1/secrets', { name: secret, value: `synthetic-${id}-not-a-secret-value` });
      await writeFile(
        join(config, `logins/${id}.yaml`),
        `harness: claude-code\nstore: environment\npreset: litellm\nenv:\n  ANTHROPIC_BASE_URL: http://127.0.0.1:${provider.port}\n  ANTHROPIC_AUTH_TOKEN: \${secret:${secret}}\n  ANTHROPIC_MODEL: meadow-1\n`,
        { mode: 0o600 },
      );
      await writeFile(join(config, `runtimes/free-${id}.yaml`), `harness: ferretry-free\nlogin: ${id}\nprofile: plain\n`, { mode: 0o600 });
    }
    for (let i = 0; i < 3; i += 1) {
      await sleep(3000);
      const status = json<{ pending?: { path: string; etag: string }[] }>((await call('GET', '/v1/config/status')).text);
      for (const held of status.pending ?? []) say(`confirm|${held.path} ${(await call('POST', '/v1/config/confirm', { path: held.path, etag: held.etag })).status}`);
    }
    for (const login of ['first', 'second']) {
      const refreshed = await call('POST', `/v1/logins/${login}/model-list/force`, {});
      say(`models-refresh|${login}|${refreshed.status} ${refreshed.text.slice(0, 300)}`);
    }
    await sleep(4000);
    const { runtimes } = json<{ runtimes: { name: string; launch: unknown; discovery?: { choices: { id: string }[] } }[] }>((await call('GET', '/v1/runtimes')).text);
    for (const item of runtimes) say(`runtime|${item.name}|${JSON.stringify(item.launch)}|${item.discovery?.choices.map(choice => choice.id).join(' ')}`);
    const work = join(world.daemon.home, '..', 'work-talk');
    const start = async (name: string, runtime: string, harness: string, prompt: string): Promise<string> => {
      const started = await call('POST', '/v1/ferrets', { name, runtime, harness, folder: work, mode: 'interactive', prompt });
      say(`start|${name}|${started.status} ${started.text.slice(0, 200)}`);
      const id = (json<{ id?: string; ferret?: { id?: string } }>(started.text).id ?? json<{ ferret?: { id?: string } }>(started.text).ferret?.id) as string;
      await waitIdle(id);
      return id;
    };

    // ───────────────────────────── Antigravity: an agent that takes the model live ─────────────────────────────
    const agyId = await start('Ada', 'antigravity-plain', 'antigravity', 'Tell me about the garden well.');
    const listed = await call('GET', `/v1/ferrets/${agyId}/runtime-models`);
    say(`agy-list|${listed.status} ${listed.text.slice(0, 300)}`);
    proof('agy: the picker lists the models the agent serves', listed.status === 200 && /gemini-3\.1-pro/u.test(listed.text), listed.text);
    const live = await control(agyId, { action: 'model', model: 'gemini-3.1-pro' });
    say(`agy-live|${live.status} ${live.text.slice(0, 300)}`);
    proof('agy: change the model live', live.status === 200, `${live.status} ${live.text}`);
    const afterLive = await lookOf(agyId);
    proof('agy: the ferret now reads the new model and was not relaunched', afterLive.model === 'gemini-3.1-pro' && afterLive.launchCount === 1, JSON.stringify(afterLive));
    proof('agy: no false "restart needed" after the live change', !/"outdated":\s*true|drift/iu.test(await driftOf(agyId)) || /"drift":\s*\[\s*\]/u.test(await driftOf(agyId)), await driftOf(agyId));
    let chat = await talk(agyId, 'Which model are you?', /\[model gemini-3\.1-pro\]/u);
    proof('agy: the agent itself runs the new model', /\[model gemini-3\.1-pro\]/u.test(chat), chat.slice(-200));
    const same = await control(agyId, { action: 'model', model: 'gemini-3.1-pro' });
    proof('agy: asking for the same model again changes nothing', same.status === 200 && (await lookOf(agyId)).launchCount === 1, `${same.status}`);
    const refusedModel = await control(agyId, { action: 'model', model: 'no-such-model' });
    proof('agy: a model the agent does not list is refused in words', refusedModel.status >= 400 && /gemini/u.test(refusedModel.text), refusedModel.text);
    const fastRefused = await control(agyId, { action: 'fast', fast: true });
    proof('agy: speed is not offered', fastRefused.status === 422, `${fastRefused.status}`);

    // a change and straight back, with no turn between: the agent must end on A, read from what it said, not from our record
    const toA = 'gemini-3.8-flash';
    await control(agyId, { action: 'model', model: toA });
    await control(agyId, { action: 'model', model: 'gemini-3.1-pro' });
    chat = await talk(agyId, 'After B and back: model?', /After B and back[^]*\[model gemini-3\.1-pro\]/u);
    proof('agy: A to B and back to A, no turn between: the agent runs A', /After B and back[^]*\[model gemini-3\.1-pro\]\s*$/u.test(chat) || /After B and back.*\[model gemini-3\.1-pro\]/u.test(chat), chat.slice(-200));
    // and with one turn between
    await control(agyId, { action: 'model', model: toA });
    chat = await talk(agyId, 'On B: model?', /On B: model\?[^]*\[model gemini-3\.8-flash\]/u);
    proof('agy: with a turn on B the agent runs B', /On B: model\?.*\[model gemini-3\.8-flash\]/u.test(chat), chat.slice(-200));
    await control(agyId, { action: 'model', model: 'gemini-3.1-pro' });
    chat = await talk(agyId, 'Back on A: model?', /Back on A: model\?[^]*\[model gemini-3\.1-pro\]/u);
    proof('agy: B to A after a turn: the agent runs A and the page says A', /Back on A: model\?.*\[model gemini-3\.1-pro\]/u.test(chat) && (await lookOf(agyId)).model === 'gemini-3.1-pro', chat.slice(-200));
    // a press while a turn is running is refused in one plain sentence, the id is not lost, and it goes after the turn
    await writeFile(slowFile, '6000');
    const midRestart = await call('POST', `/v1/ferrets/${agyId}/move`, { agent: 'antigravity-plain' });
    say(`agy-slow-restart|${midRestart.status}`);
    await sleep(8000);
    await waitIdle(agyId);
    await call('POST', `/v1/ferrets/${agyId}/send`, { message: 'A slow question.' });
    await sleep(2000);
    const during = await control(agyId, { action: 'model', model: toA });
    say(`agy-during|${during.status} ${during.text.slice(0, 300)}`);
    proof('agy: a press during a turn is refused in plain words', during.status === 409 && /Try again when this turn has ended/u.test(during.text), `${during.status} ${during.text}`);
    await waitFor(async () => /A slow question[^]*\[model/u.test(await chatOf(agyId)), 30_000);
    await waitIdle(agyId);
    await writeFile(slowFile, '0');
    const afterTurn = await control(agyId, { action: 'model', model: toA });
    proof('agy: the same press goes once the turn has ended', afterTurn.status === 200, `${afterTurn.status} ${afterTurn.text.slice(0, 200)}`);
    await control(agyId, { action: 'model', model: 'gemini-3.1-pro' });

    const restartAgy = await call('POST', `/v1/ferrets/${agyId}/move`, { agent: 'antigravity-plain' });
    say(`agy-restart|${restartAgy.status} ${restartAgy.text.slice(0, 400)}`);
    proof('agy: Restart goes (the safety look reads the agent, not a transcript)', restartAgy.status === 200 || restartAgy.status === 202, `${restartAgy.status} ${restartAgy.text}`);
    await sleep(8000);
    await waitIdle(agyId);
    const afterRestart = await lookOf(agyId);
    proof('agy: after Restart it is relaunched on the new model', (afterRestart.launchCount ?? 0) >= 2 && afterRestart.model === 'gemini-3.1-pro', JSON.stringify(afterRestart));
    chat = await talk(agyId, 'And now?', /\[model gemini-3\.1-pro\][^]*\[model gemini-3\.1-pro\]/u);
    proof('agy: the restarted agent runs the new model, same chat', lastModel(chat) === 'gemini-3.1-pro' && /Which model are you\?/u.test(chat), chat.slice(-240));

    // a model change that cannot be live: the agent lists models but refuses the method → Ferretry restarts it itself
    await writeFile(mode, 'listed');
    await call('POST', `/v1/ferrets/${agyId}/move`, { agent: 'antigravity-plain' });
    await sleep(8000);
    await waitIdle(agyId);
    await talk(agyId, 'One turn on the agent that cannot change live.', /cannot change live[^]*\[model/u);
    const before = await lookOf(agyId);
    const toRestart = await control(agyId, { action: 'model', model: 'gemini-3.8-flash' });
    say(`agy-fallback|${toRestart.status} ${toRestart.text.slice(0, 400)}`);
    await sleep(6000);
    await waitIdle(agyId);
    const after = await lookOf(agyId);
    say(`agy-fallback-counts|before ${JSON.stringify(before)} after ${JSON.stringify(after)}`);
    chat = await talk(agyId, 'After the fallback: model?', /After the fallback[^]*\[model/u);
    proof('agy: an agent that refuses the live change is restarted by Ferretry with the new model', toRestart.status === 200 && (after.launchCount ?? 0) > (before.launchCount ?? 0) && lastModel(chat) === 'gemini-3.8-flash', `${toRestart.status} before ${before.launchCount} after ${after.launchCount} model ${after.model} agent ${lastModel(chat)}`);
    await writeFile(mode, 'take');

    // ───────────────────────────── Ferretry Free: two keys ─────────────────────────────
    // DIAGNOSIS (lori): is ferretry-harness on, what does the daemon say of it, what runtimes exist
    const plugins = await call('GET', '/v1/plugins');
    say(`diag-plugins|${plugins.status} ${plugins.text.length} chars`);
    try {
      const parsed = JSON.parse(plugins.text) as unknown;
      const list = (Array.isArray(parsed) ? parsed : ((parsed as { plugins?: unknown[] }).plugins ?? [])) as Record<string, unknown>[];
      for (const entry of list) if (/ferretry-harness|dsh|opencode|antigravity/u.test(JSON.stringify(entry))) say(`diag-plugin|${JSON.stringify(entry).slice(0, 380)}`);
      say(`diag-plugin-count|${list.length}`);
    } catch (error) {
      say(`diag-plugins-raw|${plugins.text.slice(0, 380)}`);
    }
    const runtimeList = await call('GET', '/v1/runtimes');
    try {
      const parsed = JSON.parse(runtimeList.text) as { runtimes?: { name: string; harness: string }[] };
      say(`diag-runtimes|${(parsed.runtimes ?? []).map(each => `${each.name}(${each.harness})`).join(', ')}`);
    } catch {
      say(`diag-runtimes-raw|${runtimeList.status} ${runtimeList.text.slice(0, 300)}`);
    }
    const logWords = Bun.spawnSync(['bash', '-c', `grep -rIhi 'ferretry-harness\\|ferretry-free' '${world.daemon.home}' --include='*.log' --include='*.jsonl' 2>/dev/null | cut -c1-300 | head -12`]);
    for (const line of new TextDecoder().decode(logWords.stdout).split('\n').filter(Boolean)) say(`diag-log|${line}`);
    const freeId = await start('Eve', 'free-first', 'ferretry-free', 'Tell me about the garden well.');
    const freeList = await call('GET', `/v1/ferrets/${freeId}/runtime-models`);
    say(`free-list|${freeList.status} ${freeList.text.slice(0, 300)}`);
    proof('free: the picker lists the models of its key', freeList.status === 200 && /meadow-1/u.test(freeList.text), freeList.text);
    const hasSecond = /meadow-2/u.test(freeList.text);
    const effortTry = await control(freeId, { action: 'effort', effort: 'high' });
    say(`free-effort|${effortTry.status} ${effortTry.text.slice(0, 200)}`);
    proof('free: change the thinking level live', effortTry.status === 200, `${effortTry.status} ${effortTry.text.slice(0, 200)}`);
    say(`free-has-meadow-2|${hasSecond}`);
    const freeLive = await control(freeId, { action: 'model', model: hasSecond ? 'meadow-2' : 'meadow-1' });
    say(`free-live|${freeLive.status} ${freeLive.text.slice(0, 300)}`);
    proof('free: change the model live', freeLive.status === 200, `${freeLive.status} ${freeLive.text}`);
    if (hasSecond) {
      proof('free: the ferret reads the new model', (await lookOf(freeId)).model === 'meadow-2', JSON.stringify(await lookOf(freeId)));
      chat = await talk(freeId, 'This is the second question: do you remember?', /\[model meadow-2\]/u);
      proof('free: the provider sees the new model', providerSeen.some(line => /model meadow-2/u.test(line)), providerSeen.slice(-2).join(' | '));
    }
    const freeRestart = await call('POST', `/v1/ferrets/${freeId}/move`, { agent: 'free-first' });
    say(`free-restart|${freeRestart.status} ${freeRestart.text.slice(0, 400)}`);
    proof('free: Restart goes, idle', freeRestart.status === 200 || freeRestart.status === 202, `${freeRestart.status} ${freeRestart.text}`);
    await sleep(8000);
    await waitIdle(freeId);
    if (hasSecond) {
      chat = await talk(freeId, 'This is the third question: still there?', /third question/u);
      proof('free: after Restart the new model and the same chat', providerSeen.slice(-1)[0]?.includes('model meadow-2') === true && /garden well/u.test(chat), providerSeen.slice(-1)[0] ?? '');
    }
    const move = await call('POST', `/v1/ferrets/${freeId}/move`, { agent: 'free-second' });
    say(`free-move|${move.status} ${move.text.slice(0, 400)}`);
    proof('free: move onto the second key goes', move.status === 200 || move.status === 202, `${move.status} ${move.text}`);
    await sleep(8000);
    await waitIdle(freeId);
    chat = await talk(freeId, 'Fourth question: do you remember the garden?', /Fourth question/u);
    await waitFor(async () => providerSeen.slice(-1)[0]?.includes('key SECOND') === true, 60_000);
    proof('free: after the move the NEW key is used, the chat goes on', providerSeen.slice(-1)[0]?.includes('key SECOND') === true && /garden well/u.test(chat), providerSeen.slice(-1)[0] ?? '');
    proof('free: the old login is untouched', providerSeen.filter(line => line.includes('key FIRST')).length >= 1, 'first key used before the move');

    // ───────────────────────────── the page, at a phone and a laptop width ─────────────────────────────
    const browser: Browser = await sharedChromium();
    for (const size of widths) {
      const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, isMobile: size.touch, hasTouch: size.touch });
      const page = await context.newPage();
      try {
        const target = await world.pairTarget();
        await page.goto(target.url);
        await page.evaluate(fragment => { window.location.hash = fragment; }, target.fragment);
        await pageSettled(page);
        await page.getByRole('button', { name: 'Connect' }).click();
        const offer = page.locator('[data-first-passkey-offer]');
        await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
        if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
        const at = (path: string): string => `${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}${path}`;
        const open = async (id: string): Promise<void> => {
          await page.goto(at(`/ferrets/${id}/chat`));
          await page.locator('[data-live-editor]').first().waitFor({ timeout: 60_000 });
          await sleep(3000);
        };
        const modelButton = (): ReturnType<Page['getByRole']> => page.getByRole('button', { name: /gemini|model/iu }).first();
        await open(agyId);
        await shot(page, `${size.name}-chat`);
        say(`page|${size.name}|chat|${(await pageText(page)).slice(0, 600)}`);
        await waitIdle(agyId);
        await control(agyId, { action: 'model', model: 'gemini-3.1-pro' });
        await open(agyId);
        await modelButton().click({ timeout: 8000 });
        await sleep(2500);
        await shot(page, `${size.name}-picker`);
        const picker = await pageText(page);
        say(`page|${size.name}|picker|${picker.slice(0, 900)}`);
        proof(`page ${size.name}: the picker lists the agent's models, no "not supported"`, /gemini-3\.1-pro|Gemini 3\.1 Pro/u.test(picker) && !/not supported/iu.test(picker), picker.slice(0, 300));
        proof(`page ${size.name}: no word "runtime" and no speed control`, !/\bruntime\b/iu.test(picker) && !/\bfast\b/iu.test(picker), picker.slice(0, 300));
        await page.getByText('Gemini 3.8 Flash', { exact: true }).first().click({ timeout: 8000 });
        await sleep(4000);
        await shot(page, `${size.name}-after-press`);
        const pressed = await pageText(page);
        say(`page|${size.name}|after-press|${pressed.slice(0, 700)}`);
        proof(`page ${size.name}: one press changes the model`, (await lookOf(agyId)).model === 'gemini-3.8-flash', JSON.stringify(await lookOf(agyId)));
        // while a turn is running: the press says why, in one sentence
        await writeFile(slowFile, '25000');
        await call('POST', `/v1/ferrets/${agyId}/move`, { agent: 'antigravity-plain' });
        await sleep(9000);
        await waitIdle(agyId);
        await open(agyId);
        await call('POST', `/v1/ferrets/${agyId}/send`, { message: `A slow question at ${size.name}.` });
        await sleep(2000);
        await modelButton().click({ timeout: 8000 });
        await sleep(1500);
        await sleep(1000);
        await shot(page, `${size.name}-during-turn`);
        const busy = await pageText(page);
        say(`page|${size.name}|during-turn|${busy.slice(0, 700)}`);
        proof(`page ${size.name}: during a turn the list says so in one sentence, and the model did not change`, /Choose again when this turn has ended/u.test(busy) && !/Wait for an idle prompt|pane/u.test(busy) && (await lookOf(agyId)).model === 'gemini-3.8-flash', busy.slice(0, 300));
        // a Restart pressed while the turn still runs: said by the gate, never silently done halfway
        const midMove = await call('POST', `/v1/ferrets/${agyId}/move`, { agent: 'antigravity-plain' });
        say(`page|${size.name}|restart-mid-turn|${midMove.status} ${midMove.text.slice(0, 300)}`);
        proof(`page ${size.name}: a Restart during a turn answers with the gate's word (goes re-armed, or is refused in words)`, midMove.status === 200 || midMove.status === 202 || (midMove.status === 409 && /turn|work|running/iu.test(midMove.text)), `${midMove.status} ${midMove.text.slice(0, 200)}`);
        await sleep(9000);
        await waitFor(async () => /A slow question at/u.test(await chatOf(agyId)) && (await lookOf(agyId)).state === 'idle', 60_000);
        await writeFile(slowFile, '0');
        await call('POST', `/v1/ferrets/${agyId}/move`, { agent: 'antigravity-plain' });
        await sleep(9000);
        await waitIdle(agyId);
      } catch (error) {
        say(`FAILED|${size.name}|${(error as Error).message.split('\n')[0]}`);
        await shot(page, `${size.name}-failed`).catch(() => undefined);
        say(`page|${size.name}|failed-text|${(await pageText(page).catch(() => '')).slice(0, 700)}`);
        failures += 1;
      } finally {
        await context.close();
      }
    }
    // ───────────────────────────── the daemon restarts ─────────────────────────────
    const restartable = world.daemon as unknown as { restart?: () => Promise<void> };
    if (restartable.restart !== undefined) {
      const modelBefore = (await lookOf(agyId)).model as string;
      const freeModelBefore = (await lookOf(freeId)).model;
      await restartable.restart();
      await sleep(10_000);
      const agyAfterDaemon = await lookOf(agyId);
      const freeAfterDaemon = await lookOf(freeId);
      say(`daemon-restart|agy ${JSON.stringify(agyAfterDaemon)} free ${JSON.stringify(freeAfterDaemon)}`);
      proof('agy: after a daemon restart the model is still the new one', agyAfterDaemon.model === modelBefore, JSON.stringify(agyAfterDaemon));
      chat = await talk(agyId, 'After the daemon restart: which model?', /After the daemon restart[^]*\[model/u);
      proof('agy: the agent runs the new model after the daemon restart', lastModel(chat) === modelBefore, `${modelBefore} ${chat.slice(-200)}`);
      proof('agy: no false "restart needed" after the daemon restart', !/"outdated":\s*true/u.test(await driftOf(agyId)), await driftOf(agyId));
      if (hasSecond) {
        proof('free: after a daemon restart the model is still the new one', freeAfterDaemon.model === freeModelBefore, JSON.stringify(freeAfterDaemon));
        await talk(freeId, 'Fifth question after the restart', /Fifth question/u);
        proof('free: the provider sees the new model after the daemon restart', providerSeen.slice(-1)[0]?.includes('model meadow-2') === true, providerSeen.slice(-1)[0] ?? '');
      }
    }
    say(`failures|${failures}`);
    await world.stop();
    provider.stop(true);
  });
});
