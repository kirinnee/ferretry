/** THROWAWAY RIG (never merged): short spoken words while a REAL Claude Code turn runs a long tool call. The model is a loopback stand-in. */
import { afterAll, beforeAll, describe, setDefaultTimeout, test } from 'bun:test';
import { readFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { chatUrl } from './bad-network/chat.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';
import { pageSettled } from '../support/browser/index.ts';

setDefaultTimeout(6_000_000);
const MODELS = process.env.FY_VOICE_E2E_MODELS ?? '';
const DAEMON = process.env.FY_VOICE_E2E_FYD ?? '';
const CLIP = join(import.meta.dir, '../../../../words/word-okay.wav');
const N = Number(process.env.RIG_N ?? '3');
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const out = (line: string): void => console.log(`WORK|${line}`);

// ── the model stand-in ──
type Block = { type: string; text?: string; content?: unknown };
type Msg = { role: string; content: string | Block[] };
let seenMessages: Msg[] = [];
let calls = 0;
const textOf = (m: Msg): string => (typeof m.content === 'string' ? m.content : m.content.map(b => (b.type === 'text' ? (b.text ?? '') : '')).join('\n')).replaceAll(/<system-reminder>[\s\S]*?<\/system-reminder>/gu, '');
const hasResult = (m: Msg | undefined): boolean => m !== undefined && Array.isArray(m.content) && m.content.some(b => b.type === 'tool_result');
type Say = { text?: string; bash?: string };
const decide = (messages: Msg[]): Say => {
  const at = messages.findLastIndex(m => m.role === 'user' && /(LONGTOOL|ASKTOOL|MANYTOOLS)-\d/u.test(textOf(m)));
  const last = messages.findLast(m => m.role === 'user');
  if (at < 0) return { text: 'Ready.' };
  const task = textOf(messages[at] as Msg).match(/(LONGTOOL|ASKTOOL|MANYTOOLS)-\d/u)?.[1];
  const results = messages.slice(at).filter(hasResult).length;
  if (task === 'MANYTOOLS' && results < 30) return { bash: results < 29 ? 'echo step' : 'sh /tmp/fy-work-slow.sh 60' };
  if (results > 0) return { text: hasResult(last) ? 'The tests pass.' : 'Noted.' };
  return task === 'ASKTOOL' ? { text: 'I am running the tests now. Shall I also fix the other failing test?', bash: 'sh /tmp/fy-work-slow.sh 60' } : { bash: 'sh /tmp/fy-work-slow.sh 60' };
};
const sse = (event: string, data: unknown): string => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const server = Bun.serve({
  hostname: '127.0.0.1', port: Number(process.env.RIG_PORT ?? '7493'), idleTimeout: 120,
  fetch: async request => {
    const raw = await request.text();
    const path = new URL(request.url).pathname;
    if (path.endsWith('/count_tokens')) return Response.json({ input_tokens: 100 });
    if (!path.endsWith('/messages')) return Response.json({});
    const body = JSON.parse(raw || '{}') as { stream?: boolean; tools?: { name: string }[]; messages: Msg[] };
    const main = (body.tools ?? []).some(t => t.name === 'Bash');
    calls += 1;
    if (main) seenMessages = body.messages;
    const say: Say = main ? decide(body.messages) : { text: 'OK' };
    const blocks = [...(say.text === undefined ? [] : [{ type: 'text', text: say.text }]), ...(say.bash === undefined ? [] : [{ type: 'tool_use', id: `toolu_${crypto.randomUUID().replaceAll('-', '').slice(0, 20)}`, name: 'Bash', input: { command: say.bash, description: 'Run the tests', timeout: 300000 } }])];
    const stop = say.bash === undefined ? 'end_turn' : 'tool_use';
    const message = { id: `msg_${crypto.randomUUID().slice(0, 12)}`, type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [] as unknown[], stop_reason: null as string | null, stop_sequence: null, usage: { input_tokens: 100, output_tokens: 1 } };
    if (body.stream !== true) return Response.json({ ...message, content: blocks, stop_reason: stop });
    let text = sse('message_start', { type: 'message_start', message });
    blocks.forEach((b, index) => {
      const block = b as { type: string; text?: string; id?: string; name?: string; input?: unknown };
      text += block.type === 'text'
        ? sse('content_block_start', { type: 'content_block_start', index, content_block: { type: 'text', text: '' } }) + sse('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'text_delta', text: block.text } })
        : sse('content_block_start', { type: 'content_block_start', index, content_block: { type: 'tool_use', id: block.id, name: block.name, input: {} } }) + sse('content_block_delta', { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } });
      text += sse('content_block_stop', { type: 'content_block_stop', index });
    });
    text += sse('message_delta', { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 20 } }) + sse('message_stop', { type: 'message_stop' });
    return new Response(text, { headers: { 'content-type': 'text/event-stream' } });
  },
});

const micScript = (b64: string): string => `
(() => {
  const ctx = new AudioContext({ sampleRate: 16000 });
  const dest = ctx.createMediaStreamDestination();
  const bytes = Uint8Array.from(atob(${JSON.stringify(b64)}), c => c.charCodeAt(0));
  const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1);
  navigator.mediaDevices.getUserMedia = async () => dest.stream;
  window.__say = async () => {
    await ctx.resume();
    const buffer = ctx.createBuffer(1, pcm.length, 16000);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < pcm.length; i += 1) data[i] = pcm[i] / 32768;
    const source = ctx.createBufferSource();
    source.buffer = buffer; source.connect(dest); source.start();
  };
})();`;

let world: World;
let browser: Browser;
type Line = { at: string; message: string; fields?: Record<string, unknown> };
const voiceLines = async (since: number): Promise<Line[]> =>
  (await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8').catch(() => '')).split('\n').flatMap(l => { try { const j = JSON.parse(l) as Line; return /^voice\.stream\.(lone|held|dropped|sent|speaker)$/u.test(j.message) && Date.parse(j.at) >= since ? [j] : []; } catch { return []; } });
const short = (lines: Line[]): string => lines.filter(l => !l.message.endsWith('speaker')).map(l => `${l.message.slice(13)}(${['kind', 'did', 'ferret', 'code', 'lock'].filter(k => l.fields?.[k] !== undefined).map(k => `${k}=${String(l.fields?.[k])}`).join(' ')})`).join(' + ') || '(nothing logged)';
/** What the DAEMON says about the ferret's turn now: the same read the rule uses. */
const turn = async (): Promise<string> => { const r = await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}/prompt`); try { const j = JSON.parse(r.text) as { turnState?: string }; return j.turnState ?? `none(${r.text.slice(0, 80)})`; } catch { return `?${r.status}`; } };
/** Rows of Claude's own transcript that carry the word as something a PERSON said, by record type. */
const inTranscript = async (): Promise<{ n: number; kinds: string }> => {
  const raw = await readFile(world.talk?.transcript.file() as string, 'utf8').catch(() => '');
  const rows = raw.split('\n').flatMap(l => { try { const j = JSON.parse(l) as { type?: string; operation?: string; isMeta?: boolean; attachment?: { type?: string } }; return /okay/iu.test(l) && (j.type === 'user' || (j.type === 'attachment' && j.attachment?.type === 'queued_command')) ? [`${j.type}${j.attachment?.type === undefined ? '' : `:${j.attachment.type}`}`] : []; } catch { return []; } });
  return { n: rows.length, kinds: rows.join(',') };
};
/** How often the MODEL was handed the word, counted over the whole conversation in its last request. */
const toModel = (): number => seenMessages.filter(m => m.role === 'user').reduce((n, m) => n + (JSON.stringify(m.content).match(/okay/giu) ?? []).length, 0);
const queue = async (): Promise<string> => { const r = await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}/queue`); try { const j = JSON.parse(r.text) as { messages?: { state?: string; fate?: string; text?: string }[] }; const m = j.messages ?? []; return `${m.length}[${m.map(x => x.state ?? x.fate ?? '?').join(',')}]`; } catch { return r.text.slice(0, 80); } };
const until = async (limit: number, ok: () => Promise<boolean>): Promise<number> => { const t = Date.now(); while (Date.now() - t < limit) { if (await ok()) return Date.now() - t; await sleep(200); } return -1; };

describe.skipIf(MODELS === '' || DAEMON === '')('short words while the ferret works', () => {
  let page: Page;
  const title = async (): Promise<string> => page.evaluate(() => document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '').catch(() => '?');
  const chips = async (): Promise<number> => page.getByRole('button', { name: /that was me/iu }).count();
  const send = async (message: string): Promise<void> => { const r = await world.adminCall('POST', `/v1/ferrets/${TALK_FERRET}/send`, { message }); if (r.status > 299) out(`send answered ${r.status} ${r.text.slice(0, 200)}`); };
  const pane = async (): Promise<string> => (await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}/snapshot`)).text.slice(-600);
  beforeAll(async () => {
    world = await startWorld({ seed: 13, talk: true, board: false, voiceModels: MODELS, daemonBinary: DAEMON });
    browser = await chromium.launch({
      executablePath: Bun.which('google-chrome') ?? Bun.which('chromium') ?? undefined,
      headless: true,
      args: ['--proxy-server=socks5://127.0.0.1:9', '--proxy-bypass-list=127.0.0.1;localhost', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
    });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'allow', permissions: ['microphone'] });
    const wav = new Uint8Array(await readFile(CLIP));
    const from = Buffer.from(wav).indexOf('data') + 8;
    await context.addInitScript({ content: micScript(Buffer.from(wav.slice(from, wav.length - ((wav.length - from) % 2))).toString('base64')) });
    page = await context.newPage();
    const target = await world.pairTarget();
    await page.goto(target.url);
    await page.evaluate(f => { window.location.hash = f; }, target.fragment);
    await pageSettled(page);
    await page.getByRole('button', { name: 'Connect' }).click();
    const offer = page.locator('[data-first-passkey-offer]');
    await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
    if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
    await page.locator('[data-paired-toast]').waitFor({ timeout: 60_000 });
    await page.goto(chatUrl(world));
    await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 });
    out(`host=${hostname()} engine=${(await world.adminCall('GET', '/v1/voice/engine')).text.slice(0, 160)}`);
  });
  afterAll(async () => {
    await browser?.close();
    await world?.stop();
    await server.stop(true);
  });

  /** Says "Okay." once the page listens, and waits for what the daemon does with it. */
  const okay = async (): Promise<{ since: number; before: string; lines: Line[] }> => {
    await until(20_000, async () => /^listening/iu.test(await title()));
    const before = await turn();
    const since = Date.now();
    await page.evaluate(() => (window as unknown as { __say: () => Promise<void> }).__say());
    await until(15_000, async () => (await voiceLines(since)).some(l => /sent|dropped/u.test(l.message)));
    await sleep(400);
    return { since, before, lines: await voiceLines(since) };
  };
  const idle = async (): Promise<void> => { await until(100_000, async () => (await turn()) === 'your-turn'); await sleep(3000); };

  /** How the tool call of a task ended: when, and the end of what it gave back. */
  const toolEnd = async (tag: string): Promise<string> => {
    const rows = (await readFile(world.talk?.transcript.file() as string, 'utf8')).split('\n').flatMap(l => { try { return [JSON.parse(l) as { type?: string; timestamp?: string; message?: { content?: unknown }; attachment?: unknown }]; } catch { return []; } });
    const at = rows.findIndex(x => x.type === 'user' && JSON.stringify(x.message?.content).includes(tag));
    const t0 = Date.parse(rows[at]?.timestamp ?? '');
    return rows.slice(at).filter(x => /tool_use|tool_result|okay|finished|end_turn|notification/iu.test(JSON.stringify(x.message ?? x.attachment ?? {}))).map(x => `+${((Date.parse(x.timestamp ?? '') - t0) / 1000).toFixed(1)}s ${x.type} ${JSON.stringify(x.message?.content ?? x.attachment).slice(-230)}`).join(' ~~ ').slice(0, 1500);
  };
  test('how the tool ends', async () => {
    await send('Hello, are you there?'); await sleep(6000); await idle();
    await page.locator('[data-voice-mode-start]').first().click();
    await until(30_000, async () => /^listening/iu.test(await title()));
    for (const press of [false, true, 'typed'] as const) {
      await idle();
      const k = press === false ? 7 : press === true ? 8 : 9;
      const t0 = Date.now();
      await send(`LONGTOOL-${k} run the tests`);
      await until(30_000, async () => (await turn()) === 'working');
      await sleep(6000);
      if (press === 'typed') await send('Okay, typed.');
      else { const r = await okay(); out(`E #${k} press=${press}|daemon turn=${r.before}|${short(r.lines)}`); if (press) await page.getByRole('button', { name: /that was me/iu }).last().click({ timeout: 5000 }); }
      await sleep(3000);
      await until(90_000, async () => (await turn()) === 'your-turn');
      out(`E #${k} press=${press}|turn over ${Math.round((Date.now() - t0) / 1000)} s after the task`);
      await sleep(30_000); await idle();
      out(`E #${k} press=${press}|${await toolEnd(`LONGTOOL-${k}`)}`);
    }
  });
  if (process.env.RIG_GRID === '1') test('grid', async () => {
    await send('Hello, are you there?');
    out(`first message: daemon turn after 6 s: ${(await sleep(6000), await turn())} calls=${calls} transcript bytes=${(await readFile(world.talk?.transcript.file() as string, 'utf8').catch(() => '')).length}`);
    if (calls === 0) out(`PANE ${await pane()}`);
    await idle();
    await page.locator('[data-voice-mode-start]').first().click();
    await until(30_000, async () => /^listening/iu.test(await title()));
    // A: the ferret waits: "Okay." goes at once.
    for (let k = 1; k <= N; k += 1) {
      await idle();
      const t0 = (await inTranscript()).n;
      const r = await okay();
      await until(20_000, async () => (await inTranscript()).n > t0);
      out(`A idle #${k}|daemon turn=${r.before}|${short(r.lines)}|new rows in Claude's transcript=${(await inTranscript()).n - t0}|turn now=${await turn()}`);
    }
    // B: a 60 s tool call, no question: held, not sent; "That was me" sends it once.
    for (let k = 1; k <= N; k += 1) {
      await idle();
      const t0 = (await inTranscript()).n; const m0 = toModel();
      const samples: string[] = []; let on = true;
      const sampler = (async () => { while (on) { samples.push(await turn()); await sleep(1000); } })();
      const sentAt = Date.now();
      await send(`LONGTOOL-${k} run the tests`);
      const tookMs = await until(30_000, async () => (await turn()) === 'working');
      await sleep(6000);
      if (k === 1) out(`PANE while working: ${JSON.stringify(await pane()).slice(0, 700)}`);
      const r = await okay();
      const held = (await inTranscript()).n - t0;
      const chip = await chips();
      out(`B works #${k}|"working" seen ${tookMs} ms after the send|daemon turn=${r.before}|${short(r.lines)}|rows=${held}|chips=${chip}|turn now=${await turn()}`);
      const pressAt = Date.now();
      let pressed = 'no button';
      if (chip > 0) { await page.getByRole('button', { name: /that was me/iu }).last().click({ timeout: 5000 }).then(() => { pressed = 'pressed'; }, e => { pressed = `click failed ${String(e).slice(0, 80)}`; }); }
      const arrive = await until(15_000, async () => (await inTranscript()).n - t0 > 0);
      const mid = await inTranscript();
      out(`B works #${k}|That was me: ${pressed}|daemon turn=${await turn()}|${short(await voiceLines(pressAt))}|in transcript after ${arrive} ms (-1 = not in 15 s): ${mid.n - t0} [${mid.kinds.split(',').slice(-2).join(',')}]|queue=${await queue()}|tool still running=${Date.now() - sentAt < 60_000}`);
      await until(90_000, async () => (await turn()) === 'your-turn');
      on = false; await sampler;
      const endAt = Date.now() - sentAt;
      await sleep(12_000); await idle();
      const end = await inTranscript();
      out(`B works #${k}|after the tool ended (${Math.round(endAt / 1000)} s after the task)|daemon turn=${await turn()}|TOTAL in transcript=${end.n - t0}|handed to the model=${toModel() - m0}|queue=${await queue()}|turn read once a second: ${Object.entries(Object.groupBy(samples, s => s)).map(([s, l]) => `${s} ${l?.length}`).join(', ')}`);
    }
    // C: the same, but its last message asks: "Okay." goes at once.
    for (let k = 1; k <= N; k += 1) {
      await idle();
      const t0 = (await inTranscript()).n; const m0 = toModel();
      await send(`ASKTOOL-${k} run the tests`);
      await until(30_000, async () => (await turn()) === 'working');
      await sleep(6000);
      const r = await okay();
      out(`C asks while working #${k}|daemon turn=${r.before}|${short(r.lines)}|chips=${await chips()}|turn now=${await turn()}`);
      await until(90_000, async () => (await turn()) === 'your-turn');
      await sleep(12_000); await idle();
      const end = await inTranscript();
      out(`C asks while working #${k}|after the tool ended|daemon turn=${await turn()}|TOTAL in transcript=${end.n - t0}|handed to the model=${toModel() - m0}|queue=${await queue()}`);
    }
    // D: 29 quick tool calls and then a long one, not a word between: is the last thing said still found?
    await idle();
    const t0 = (await inTranscript()).n;
    await send('MANYTOOLS-1 run the tests');
    await until(120_000, async () => seenMessages.filter(hasResult).length > 0 && decide(seenMessages).bash?.startsWith('sh') === true);
    await sleep(5000);
    const r = await okay();
    out(`D after 29 tool calls with no word|daemon turn=${r.before}|${short(r.lines)}|chips=${await chips()}`);
    await until(90_000, async () => (await turn()) === 'your-turn'); await sleep(8000);
    out(`D end|TOTAL in transcript=${(await inTranscript()).n - t0}`);
  });
});
