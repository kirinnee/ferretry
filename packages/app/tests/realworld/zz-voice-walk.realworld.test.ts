/**
 * THROWAWAY WALK (never merged): Kirin's six voice points in real Chrome, over the built app, a real COMPILED daemon with the real
 * speech and reply models, a stand-in `claude`, and a microphone made in the page. Sound is measured where the page hands it to the
 * browser: every started AudioBufferSourceNode, less what was stopped or paused. Lines `WALK|<step>|<width>|...`.
 */
import { afterAll, beforeAll, describe, setDefaultTimeout, test } from 'bun:test';
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { type Browser, type BrowserContext, chromium, type Page } from 'playwright-core';
import { chatUrl } from './bad-network/chat.ts';
import { ANSWER_FERRET } from './bad-network/seed.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';
import { pageSettled } from '../support/browser/index.ts';

setDefaultTimeout(3_000_000);
const MODELS = process.env.FY_VOICE_E2E_MODELS ?? '';
const DAEMON = process.env.FY_VOICE_E2E_FYD ?? '';
const SHOTS = process.env.WALK_SHOTS ?? '';
const ONLY = (process.env.WALK_ONLY ?? '').split(',').filter(Boolean);
const TIMES = Number(process.env.WALK_TIMES ?? '8');
const CLIP = join(import.meta.dir, '../../../plugins/voice/tests/realworld/dev/speed-bench/clip-5s.wav');
const LONG =
  'First I looked at the garden gate and the lock was loose. Then I oiled the hinge and tried it ten times. After that I painted the left side green and the right side blue. The paint needs two hours to dry before anybody leans on it. I also moved the bench under the tree because the sun was too strong there. At the end I swept the path and put the tools back into the shed.';

const pcmB64 = async (): Promise<string> => {
  const wav = new Uint8Array(await readFile(CLIP));
  const at = Buffer.from(wav).indexOf('data') + 8;
  return Buffer.from(wav.slice(at)).toString('base64');
};

const script = (b64: string): string => `
(() => {
  const NativeContext = window.AudioContext;
  const ctx = new NativeContext({ sampleRate: 16000 });
  const dest = ctx.createMediaStreamDestination();
  const bin = atob(${JSON.stringify(b64)});
  const bytes = Uint8Array.from(bin, c => c.charCodeAt(0));
  const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1);
  if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = async () => dest.stream;
  window.__say = async (seconds) => {
    await ctx.resume();
    const n = seconds ? Math.min(pcm.length, Math.round(seconds * 16000)) : pcm.length;
    const buffer = ctx.createBuffer(1, n, 16000);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < n; i += 1) data[i] = pcm[i] / 32768;
    const source = ctx.createBufferSource();
    source.buffer = buffer; source.__mic = true; source.connect(dest); source.start();
  };
  // One long turn: the clip said many times with no gap (its quiet head and tail cut off).
  window.__sayLong = async (times) => {
    await ctx.resume();
    let a = 0, z = pcm.length - 1;
    while (a < z && Math.abs(pcm[a]) < 600) a += 1;
    while (z > a && Math.abs(pcm[z]) < 600) z -= 1;
    const one = z - a + 1, gap = 2400;
    const buffer = ctx.createBuffer(1, (one + gap) * times, 16000); const data = buffer.getChannelData(0);
    for (let t = 0; t < times; t += 1) for (let i = 0; i < one; i += 1) data[t * (one + gap) + i] = pcm[a + i] / 32768;
    const source = ctx.createBufferSource();
    source.buffer = buffer; source.__mic = true; source.connect(dest); source.start();
    return buffer.duration;
  };
  // A room with a TV: the clip BACKWARDS in a loop (the sound of speech, no words), under everything, at a gain.
  let tv;
  window.__tv = async (gain) => {
    await ctx.resume();
    if (tv) { tv.stop(); tv = undefined; }
    if (!gain) return;
    const buffer = ctx.createBuffer(1, pcm.length, 16000); const data = buffer.getChannelData(0);
    for (let i = 0; i < pcm.length; i += 1) data[i] = pcm[pcm.length - 1 - i] / 32768;
    tv = ctx.createBufferSource(); tv.buffer = buffer; tv.loop = true; tv.__mic = true;
    const g = ctx.createGain(); g.gain.value = gain; tv.connect(g); g.connect(dest); tv.start();
  };
  // What the page plays: [context, from, to] in that context's time.
  const live = new Set(); window.__log = []; window.__browserVoice = 0;
  const start = AudioBufferSourceNode.prototype.start, stop = AudioBufferSourceNode.prototype.stop;
  AudioBufferSourceNode.prototype.start = function (when = 0, offset, duration) {
    if (!this.__mic && this.buffer && this.buffer.duration > 0.004) {
      const from = Math.max(when, this.context.currentTime);
      live.add({ node: this, ctx: this.context, from, to: from + this.buffer.duration });
    }
    return offset === undefined ? start.call(this, when) : duration === undefined ? start.call(this, when, offset) : start.call(this, when, offset, duration);
  };
  AudioBufferSourceNode.prototype.stop = function (when = 0) {
    for (const each of live) if (each.node === this) { const at = Math.max(when, this.context.currentTime); if (at < each.to) each.to = at; }
    return stop.call(this, when);
  };
  if (window.speechSynthesis) { const speak = speechSynthesis.speak.bind(speechSynthesis); speechSynthesis.speak = u => { if (u && u.text && u.text.trim()) { window.__browserVoice += 1; window.__log.push([Date.now(), 'BROWSER-VOICE']); } return speak(u); }; }
  const now = () => { let on = false; for (const e of live) { if (e.ctx.state !== 'running') { continue; } const t = e.ctx.currentTime; if (t >= e.from && t < e.to) on = true; else if (t >= e.to) live.delete(e); } return on; };
  window.__sounding = now;
  window.__soundLog = []; let was = false;
  setInterval(() => { const on = now(); if (on !== was) { was = on; window.__soundLog.push([Date.now(), on]); } }, 10);
})();
`;

/** What the `call-level` step's tap kept of one text frame the page sealed for the machine (`TAP`): three fields of a start record, or a level frame. */
type Sent = {
  readonly kind: 'start' | 'level';
  readonly style?: string;
  readonly at: number;
  readonly speaker?: string;
  readonly speakerLevel?: string;
  readonly reply?: string;
  readonly level?: string;
};

/**
 * THE TAP of the `call-level` step: plain script, run before every load of that page.
 *
 *  (1) "Only my voice" ON at Normal, written ONCE: once a level is chosen the stored record says so for good and is left alone, so the
 *      page loaded anew finds the person's choice.
 *  (2) WHAT THE PAGE SEALS FOR THE MACHINE. A session seals its records one by one with the browser's own `crypto.subtle.encrypt`, and
 *      the wire carries the ciphertext only: that call is the one place where the plain text of a frame can be read without touching the
 *      app. Kept: a voice stream's start record (three of its fields) and its level frames, nothing else. The first 16 bytes name a
 *      stream's TEXT record; every other record (a request, the microphone's bytes) is never read past them, so no sound, no voiceprint
 *      and no request body is kept. The call itself is the browser's own and goes on unchanged.
 */
const TAP = `(() => {
  const w = window;
  w.__walkSent = [];
  w.__walkSealed = 0;
  try {
    const key = 'fy:voice:live-settings';
    const raw = localStorage.getItem(key);
    const parsed = raw === null ? {} : JSON.parse(raw);
    const record = typeof parsed === 'object' && parsed !== null ? parsed : {};
    if (false)
      localStorage.setItem(key, JSON.stringify(Object.assign({}, record, { format: 1, lockToMyVoice: true })));
  } catch (ignored) {}
  if (typeof SubtleCrypto === 'undefined' || !SubtleCrypto.prototype) return;
  const native = SubtleCrypto.prototype.encrypt;
  SubtleCrypto.prototype.encrypt = function (algorithm, key, data) {
    try {
      w.__walkSealed += 1;
      const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      if (bytes.length >= 16 && String.fromCharCode.apply(null, bytes.subarray(0, 16)) === '{"t":"data","tex') {
        const record = JSON.parse(new TextDecoder().decode(bytes));
        if (typeof record.text === 'string') {
          const frame = JSON.parse(record.text);
          if (frame.t === 'level') w.__walkSent.push({ kind: 'level', at: Date.now(), level: frame.level });
          else if (frame.t === 'start' && frame.purpose === 'chat')
            w.__walkSent.push({
              kind: 'start',
              at: Date.now(),
              speaker: frame.speaker,
              speakerLevel: 'speakerLevel' in frame ? frame.speakerLevel : '(absent)',
              reply: frame.reply,
              style: frame.style,
            });
        }
      }
    } catch (ignored) {}
    return native.call(this, algorithm, key, data);
  };
})();
`;

let world: World;
let browser: Browser;
let agendaId = '';
let otherId = '';
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const say = (line: string): void => console.log(`WALK|${line}`);
const widths = [
  { name: '390', width: 390, height: 844, touch: true },
  { name: '1280', width: 1280, height: 900, touch: false },
] as const;
type Size = (typeof widths)[number];
type Call = (method: string, path: string, body: unknown, ferret: string) => Promise<{ status: number; text: string }>;

const transcript = async (): Promise<string> => await readFile(world.talk?.transcript.file() as string, 'utf8');
const personLines = async (): Promise<string[]> =>
  (await transcript())
    .split('\n')
    .filter(line => line.includes('"type":"user"'))
    .map(line => {
      try {
        const content = (JSON.parse(line) as { message?: { content?: unknown } }).message?.content;
        return typeof content === 'string' ? content : JSON.stringify(content);
      } catch {
        return line.slice(0, 200);
      }
    });
const reply = (words: string): void => world.talk?.transcript.append([`<voice>${words}</voice>`]);
/** What the busy ferret's pane shows, and what the queue wrote. */
const paneLook = (name: string): void => {
  const home = (world as unknown as { daemon: { home: string } }).daemon.home;
  const out = Bun.spawnSync(['sh', '-c', `for s in $(find "${home}" "${home}/.." -maxdepth 6 -type s 2>/dev/null | sort -u); do echo "SOCK $s"; for p in $(tmux -S "$s" list-panes -a -F '#{pane_id}' 2>/dev/null); do echo "PANE $p"; tmux -S "$s" capture-pane -p -t "$p" 2>/dev/null | grep -v '^$' | tail -9; tmux -S "$s" display -p -t "$p" 'cursor #{cursor_x},#{cursor_y} size #{pane_width}x#{pane_height}'; done; done; ls -la "${home}/state/ferrets/${TALK_FERRET}/channel" 2>&1 | tail -4; ls -t "${home}"/state/log* "${home}"/logs/* 2>/dev/null | head -2`]).stdout.toString();
  for (const line of out.split('\n')) if (line.trim() !== '') say(`pane|${name}|${line.slice(0, 230)}`);
};
/** One message with four voice blocks. */
const replyBlocks = (): void =>
  world.talk?.transcript.append([
    [
      'First I looked at the garden gate and the lock was loose.',
      'Then I oiled the hinge and tried it ten times in a row.',
      'After that I painted the left side green and the right side blue.',
      'At the end I swept the path and put the tools back into the shed.',
    ]
      .map(words => `<voice>${words}</voice>`)
      .join('\n\n'),
  ]);

/** A record of the user's side that Kirin did not write: a reminder of Ferretry, or the pointer to another ferret's message. */
let machineRows = 0;
const machineRow = async (text: string): Promise<void> => {
  machineRows += 1;
  await appendFile(
    world.talk?.transcript.file() as string,
    `${JSON.stringify({ type: 'user', uuid: `walk-${Date.now()}-${machineRows}`, parentUuid: null, sessionId: world.talk?.transcript.session(), timestamp: new Date().toISOString(), message: { role: 'user', content: [{ type: 'text', text }] } })}\n`,
  );
};

const newPage = async (size: Size): Promise<{ context: BrowserContext; page: Page; problems: string[] }> => {
  const context = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    deviceScaleFactor: 1,
    isMobile: size.touch,
    hasTouch: size.touch,
    serviceWorkers: 'allow',
    permissions: ['microphone'],
  });
  await context.addInitScript({ content: script(await pcmB64()) });
  const page = await context.newPage();
  const problems: string[] = [];
  page.on('pageerror', error => problems.push(error.message));
  const target = await world.pairTarget();
  await page.goto(target.url);
  await page.evaluate(fragment => {
    window.location.hash = fragment;
  }, target.fragment);
  await pageSettled(page);
  await page.getByRole('button', { name: 'Connect' }).click();
  const offer = page.locator('[data-first-passkey-offer]');
  await offer.or(page.locator('[data-paired-toast]')).first().waitFor({ timeout: 60_000 });
  if (await offer.isVisible()) await page.getByRole('button', { name: 'Not now' }).click({ timeout: 10_000 });
  await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active != null, null, {
    timeout: 240_000,
    polling: 500,
  });
  return { context, page, problems };
};
const press = async (page: Page, size: Size, selector: string): Promise<void> => {
  const target = page.locator(selector).first();
  await target.waitFor({ state: 'visible', timeout: 30_000 });
  if (size.touch) await target.tap({ timeout: 10_000 });
  else await target.click({ timeout: 10_000 });
};
const startCall = async (page: Page, size: Size): Promise<void> => {
  await page.goto(chatUrl(world));
  await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 });
  await sleep(2500);
  await press(page, size, '[data-voice-mode-start]');
  await page.waitForFunction(
    () => (document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '').match(/Listening|Working/u) !== null,
    null,
    { timeout: 200_000, polling: 250 },
  );
  await sleep(1500);
};
const sounding = async (page: Page): Promise<boolean> =>
  await page.evaluate(() => (window as unknown as { __sounding: () => boolean }).__sounding());
const untilSound = async (page: Page, on: boolean, ms: number): Promise<number | undefined> => {
  const from = Date.now();
  while (Date.now() - from < ms) {
    if ((await sounding(page)) === on) return Date.now() - from;
    await sleep(20);
  }
  return undefined;
};
/** Waits until there was no sound for 1.5 s on end: the pause between two sentences is not the end. */
const untilQuiet = async (page: Page): Promise<void> => {
  let since = Date.now();
  const from = Date.now();
  while (Date.now() - since < 1500 && Date.now() - from < 40_000) {
    if (await sounding(page)) since = Date.now();
    await sleep(40);
  }
};
const soundLog = async (page: Page, since: number): Promise<string> => {
  const log = await page.evaluate(() => (window as unknown as { __soundLog: [number, boolean][] }).__soundLog);
  return log
    .filter(([at]) => at >= since)
    .map(([at, on]) => `${on ? '+' : '-'}${at - since}`)
    .join(' ');
};
const shot = async (page: Page, name: string, quality = 72): Promise<void> => {
  if (SHOTS !== '') await page.screenshot({ path: `${SHOTS}/${name}.jpg`, type: 'jpeg', quality }).catch(() => undefined);
};
/** Is the thing in sight AND the one a finger would hit at its middle. */
const pressable = async (page: Page, selector: string): Promise<string> =>
  await page.evaluate(sel => {
    const el = document.querySelector(sel);
    if (el === null) return 'absent';
    const r = el.getBoundingClientRect();
    if (r.width === 0) return 'no-size';
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return top !== null && (el === top || el.contains(top)) ? 'yes' : `covered by ${top?.className ?? 'nothing'}`;
  }, selector);

type Step = { readonly name: string; readonly run: (page: Page, size: Size) => Promise<string> };
const steps: readonly Step[] = [
  {
    // A spoken message stopped before its answer: taken back into the box, sent again by Ferretry, and a second one said meanwhile (case B with a real Claude, 26 Dec).
    name: 'taken-back',
    run: async (page, size) => {
      const sock = `${world.daemon.home}/state/terminals/tmux.sock`;
      const tmux = (...a: string[]): string => Bun.spawnSync(['tmux', '-S', sock, ...a]).stdout.toString();
      const call = world.adminCall as unknown as (method: string, path: string, body?: unknown) => Promise<{ status: number; text: string }>;
      const words = `WALK-TAKE water the ferns ${size.name}`;
      const next = `and the moss ${size.name}`;
      await page.goto(chatUrl(world));
      await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 });
      tmux('set-option', '-w', '-t', '%0', 'window-size', 'manual');
      tmux('resize-window', '-t', '%0', '-x', '120', '-y', '50');
      await sleep(3000);
      const before = (await personLines()).length;
      await page.evaluate(([a, b]) => {
        const w = window as unknown as { __frames: { n: number; changes: string[]; at: number }; __rec: boolean };
        w.__frames = { n: 0, changes: [], at: performance.now() };
        w.__rec = true;
        let last = '';
        const step = (): void => {
          if (!w.__rec) return;
          const said = [...document.querySelectorAll<HTMLElement>('article')]
            .filter(e => e.offsetParent !== null)
            .map(e => ({ y: e.getBoundingClientRect().top, e }))
            .toSorted((x, y) => x.y - y.y)
            .flatMap(({ e }) => {
              const t = e.textContent ?? '';
              const name = t.includes(a as string) ? 'A' : t.includes(b as string) ? 'B' : undefined;
              return name === undefined ? [] : [`${name}[${e.dataset.sendRow ?? 'transcript'} ${e.querySelector<HTMLElement>('[data-send-receipt]')?.dataset.sendReceipt ?? '-'}]`];
            })
            .join(' > ');
          w.__frames.n += 1;
          if (said !== last) w.__frames.changes.push(`+${Math.round(performance.now() - w.__frames.at)} ${said}`);
          last = said;
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      }, [words, next]);
      const send = async (message: string): Promise<string> => {
        const answer = await call('POST', `/v1/ferrets/${TALK_FERRET}/send`, { message: `(voice) ${message}` });
        return `${answer.status} ${answer.text.slice(0, 160)}`;
      };
      say(`take|${size.name}|A ${await send(words)}`);
      for (let i = 0; i < 200 && !(await transcript()).includes(words); i += 1) await sleep(25);
      await sleep(1000);
      const stop = await call('POST', `/v1/ferrets/${TALK_FERRET}/interrupt`, { cause: 'speech-wins' });
      say(`take|${size.name}|stop ${stop.status} ${stop.text.slice(0, 120)}`);
      await sleep(1000);
      paneLook(`after-stop-${size.name}`);
      await sleep(900);
      say(`take|${size.name}|B ${await send(next)}`);
      await sleep(12_000);
      paneLook(`after-b-${size.name}`);
      const frames = await page.evaluate(() => {
        const w = window as unknown as { __frames: { n: number; changes: string[] }; __rec: boolean };
        w.__rec = false;
        return w.__frames;
      });
      for (const change of frames.changes) say(`take|${size.name}|${change}`);
      await shot(page, `take-live-${size.name}`);
      const count = async (text: string): Promise<number> => await page.locator('article:visible').filter({ hasText: text }).count();
      const live = [await count(words), await count(next)];
      await page.reload();
      await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 });
      await sleep(5000);
      const loaded = [await count(words), await count(next)];
      await shot(page, `take-reload-${size.name}`);
      const rows = (await personLines()).slice(before);
      reply(`The ferns and the moss are done, ${size.name}.`);
      await sleep(3000);
      const answered = [await count(words), await count(next)];
      Bun.spawnSync(['sh', '-c', 'echo 1 >"$0"', `${(world.talk?.transcript.file() as string).replace(/\/[^/]*$/u, '')}/walk-free`]);
      await sleep(3000);
      return `rows in the file: A ${rows.filter(r => r.includes(words)).length}, B ${rows.filter(r => r.includes(next)).length}; lines in the chat A,B: live ${live}, after a reload ${loaded}, after the answer ${answered}; ${frames.n} frames`;
    },
  },
  {
    // Point 4: text written to first sound, a warm call.
    name: 'first-sound',
    run: async (page, size) => {
      await startCall(page, size);
      const took: number[] = [];
      for (let n = 0; n < TIMES; n += 1) {
        const at = Date.now();
        reply(`Number ${n + 1} is done, and the kitchen light works again. I also changed the bulb in the hall.`);
        const first = await untilSound(page, true, 30_000);
        took.push(first === undefined ? -1 : Date.now() - at);
        await untilQuiet(page);
        await sleep(1000);
      }
      const sorted = [...took].sort((a, b) => a - b);
      return `ms ${took.join(' ')} | median ${sorted[Math.floor(sorted.length / 2)]}`;
    },
  },
  {
    // Points 2 and 3: a newer message stops the older one; its rest never comes.
    name: 'newest-only',
    run: async (page, size) => {
      await startCall(page, size);
      reply(LONG);
      if ((await untilSound(page, true, 30_000)) === undefined) return 'NO SOUND of the first message';
      await sleep(2500);
      const at = Date.now();
      reply('Stop, new plan, the gate stays red.');
      await sleep(14_000);
      return `after the newer message (ms, + sound on, - off): ${await soundLog(page, at)}`;
    },
  },
  {
    // Point 2 the other way: the person speaks over it; the old answer never comes back; the ferret gets ONE message.
    name: 'person-speaks',
    run: async (page, size) => {
      await startCall(page, size);
      reply(LONG);
      if ((await untilSound(page, true, 30_000)) === undefined) return 'NO SOUND';
      await sleep(2000);
      const before = (await personLines()).length;
      const at = Date.now();
      await page.evaluate(() => (window as unknown as { __say: () => Promise<void> }).__say());
      await sleep(22_000);
      const got = (await personLines()).slice(before);
      return `${await soundLog(page, at)} | messages to the ferret ${got.length}: ${JSON.stringify(got).slice(0, 500)}`;
    },
  },
  {
    // A message that is not Kirin's must not stop the answer.
    name: 'not-his-message',
    run: async (page, size) => {
      const out: string[] = [];
      for (const text of [
        '[attention check] Your last turn answered in the chat only. Is something waiting for the owner?',
        'Read the queued message file at /tmp/made-up/channel/queued-1.md completely now, then follow every instruction inside it.',
      ]) {
        await page.goto('about:blank');
        await startCall(page, size);
        reply(LONG);
        if ((await untilSound(page, true, 30_000)) === undefined) return 'NO SOUND';
        await sleep(2000);
        const at = Date.now();
        await machineRow(text);
        await untilQuiet(page);
        out.push(`${text.slice(0, 18)}: ${await soundLog(page, at)}`);
      }
      return `the whole answer is about 20 s | ${out.join(' || ')}`;
    },
  },
  {
    // One word over the answer: it stops, and the ferret gets that word once, not a second message.
    name: 'one-word',
    run: async (page, size) => {
      await startCall(page, size);
      reply(LONG);
      if ((await untilSound(page, true, 30_000)) === undefined) return 'NO SOUND';
      await sleep(2000);
      const before = (await personLines()).length;
      const at = Date.now();
      await page.evaluate(() => (window as unknown as { __say: (s: number) => Promise<void> }).__say(0.75));
      await sleep(15_000);
      const got = (await personLines()).slice(before);
      return `${await soundLog(page, at)} | messages ${got.length}: ${JSON.stringify(got).slice(0, 500)}`;
    },
  },
  {
    // In a call with A, an item of ferret B over A's chat: the call goes on.
    name: 'item-of-other',
    run: async (page, size) => {
      await startCall(page, size);
      const href = `/d/${encodeURIComponent(world.daemonId)}/agenda/${ANSWER_FERRET}/${otherId}`;
      await page.evaluate(
        ([to]) => {
          const a = document.createElement('a');
          a.href = to as string;
          a.id = 'walk-link';
          a.textContent = 'x';
          a.style.cssText = 'position:fixed;top:90px;left:10px;z-index:99999;padding:14px;background:#fff';
          document.body.appendChild(a);
        },
        [href],
      );
      await press(page, size, '#walk-link');
      await sleep(2000);
      await page.evaluate(() => document.querySelector('#walk-link')?.remove());
      const over = await page.evaluate(() => document.querySelector('[data-overlay-screen]') !== null);
      const bar = await pressable(page, '[data-call-bar]');
      const end = await pressable(page, '[data-call-bar-end]');
      const at = Date.now();
      reply('The kitchen light works again.');
      const heard = await untilSound(page, true, 20_000);
      const ended = await page.evaluate(() => /Voice mode ended/u.test(document.body.innerText));
      await shot(page, `item-of-other-${size.name}`);
      return `overlay ${over} bar ${bar} end ${end} | the call's ferret still speaks after ${heard === undefined ? 'NEVER' : Date.now() - at} ms | page says ended: ${ended}`;
    },
  },
  {
    // Kirin stops an answer, then his long message arrives as a pointer to a file: the answer to it IS spoken.
    name: 'stop-then-long',
    run: async (page, size) => {
      await startCall(page, size);
      reply(LONG);
      if ((await untilSound(page, true, 30_000)) === undefined) return 'NO SOUND';
      await sleep(1500);
      await page.evaluate(() => (window as unknown as { __say: () => Promise<void> }).__say());
      await sleep(9000);
      // The words are with the ferret; a long one of his comes by file, and the ferret answers it.
      await machineRow('Read the queued message file at /tmp/made-up/channel/queued-2.md completely now, then follow every instruction inside it.');
      await sleep(1500);
      const at = Date.now();
      reply('The long list is done, all nine points of it.');
      const heard = await untilSound(page, true, 15_000);
      return `the answer after the stop and the long message sounds after ${heard === undefined ? 'NEVER' : Date.now() - at} ms`;
    },
  },
  {
    // No call: Auto-read is on, an item lies over the chat, a reply is read: a Stop is in view and stops the one reading.
    name: 'stop-in-item',
    run: async (page, size) => {
      await page.addInitScript(() => {
        localStorage.setItem('fy:voice:live-settings', JSON.stringify({ format: 1, autoRead: true }));
        const w = window as unknown as { __speaks: number; __cancels: number };
        w.__speaks = 0;
        w.__cancels = 0;
        const voice = { voiceURI: 'walk', name: 'Walk', lang: 'en-US', default: true, localService: true };
        const synth = {
          speaking: false, pending: false, paused: false,
          getVoices: () => [voice],
          speak: (u: { onstart?: (e: unknown) => void; dispatchEvent?: (e: Event) => void }) => {
            w.__speaks += 1;
            synth.speaking = true;
            setTimeout(() => (u.dispatchEvent === undefined ? u.onstart?.({}) : u.dispatchEvent(new Event('start'))), 20);
          },
          cancel: () => { if (synth.speaking) w.__cancels += 1; synth.speaking = false; },
          pause: () => undefined, resume: () => undefined, addEventListener: () => undefined, removeEventListener: () => undefined,
        };
        Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: synth });
      });
      await page.goto(chatUrl(world));
      await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 });
      await sleep(2500);
      const href = `/d/${encodeURIComponent(world.daemonId)}/agenda/${TALK_FERRET}/${agendaId}`;
      await page.evaluate(
        ([to]) => {
          const link = document.createElement('a');
          link.href = to as string;
          link.id = 'walk-link';
          link.textContent = 'x';
          link.style.cssText = 'position:fixed;top:90px;left:10px;z-index:99999;padding:14px;background:#fff';
          document.body.appendChild(link);
        },
        [href],
      );
      await press(page, size, '#walk-link');
      await sleep(1500);
      await page.evaluate(() => document.querySelector('#walk-link')?.remove());
      const box = page.locator('[data-overlay-screen] [data-live-editor], [data-overlay-screen] textarea').first();
      await box.click({ timeout: 5000 });
      await page.keyboard.type('What did you do today?');
      await page.locator('[data-overlay-screen] button[aria-label*="Send"]').first().click({ timeout: 5000 });
      await sleep(2500);
      reply(LONG);
      const chips = (): Promise<string> =>
        page.evaluate(() => {
          const w = window as unknown as { __speaks: number; __cancels: number };
          const all = [...document.querySelectorAll('[data-auto-read] button')].map(button => {
            const r = button.getBoundingClientRect();
            const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            const inItem = button.closest('[data-overlay-screen]') !== null;
            const free = top !== null && (button === top || button.contains(top));
            return `${inItem ? 'item' : 'chat'} ${free ? 'IN VIEW' : 'covered'} ${Math.round(r.top)}-${Math.round(r.bottom)} of ${innerHeight}`;
          });
          return `[${all.join('; ')}] speaks ${w.__speaks} cancels ${w.__cancels}`;
        });
      let seen = '';
      for (let i = 0; i < 40; i += 1) {
        await sleep(500);
        seen = await chips();
        if (!seen.startsWith('[]')) break;
      }
      await shot(page, `stop-in-item-${size.name}`);
      if (seen.startsWith('[]')) return `NO READING ${seen}`;
      let pressed = 'yes';
      try {
        await press(page, size, '[data-overlay-screen] [data-auto-read] button');
      } catch (error) {
        pressed = `NO: ${String(error).slice(0, 160).replace(/\n/gu, ' ')}`;
      }
      await sleep(1500);
      return `reading: ${seen} | Stop pressed: ${pressed} | after: ${await chips()}`;
    },
  },
  {
    // Kirin really says more than 500 characters over an answer: it goes as one message, and the answer to it is spoken.
    name: 'really-long',
    run: async (page, size) => {
      await startCall(page, size);
      reply(LONG);
      if ((await untilSound(page, true, 30_000)) === undefined) return 'NO SOUND';
      await sleep(1000);
      const before = (await personLines()).length;
      const said = Date.now();
      const seconds = await page.evaluate(() => (window as unknown as { __sayLong: (n: number) => Promise<number> }).__sayLong(12));
      let got: string[] = [];
      for (let i = 0; i < 100; i += 1) {
        await sleep(1000);
        got = (await personLines()).slice(before);
        if (got.length > 0) break;
      }
      const old = await soundLog(page, said);
      await sleep(1500);
      const at = Date.now();
      reply('The long list is done, all nine points of it.');
      const heard = await untilSound(page, true, 20_000);
      const all = (await personLines()).slice(before);
      return `said ${Math.round(seconds)} s | old answer: ${old} | messages ${all.length}, characters ${all.map(line => line.length).join(', ')}, first words ${JSON.stringify(all.map(line => line.slice(0, 130)))} | the answer to it sounds after ${heard === undefined ? 'NEVER' : Date.now() - at} ms`;
    },
  },
  {
    // THE SECOND OF THE DELIVERY, every painted frame: he waited past two refusals, the ferret wrote four rows meanwhile.
    name: 'wait-frames',
    run: async (page, size) => {
      const file = world.talk?.transcript.file() as string;
      const sock = `${world.daemon.home}/state/terminals/tmux.sock`;
      const tmux = (...a: string[]): string => Bun.spawnSync(['tmux', '-S', sock, ...a]).stdout.toString();
      await page.goto(chatUrl(world));
      await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 });
      tmux('set-option', '-w', '-t', '%0', 'window-size', 'manual');
      tmux('resize-window', '-t', '%0', '-x', '420', '-y', '50');
      await sleep(2000);
      await page.locator('[data-live-editor]').first().click({ timeout: 5000 });
      await page.keyboard.insertText(process.env.WALK_HOLD === 'permission' ? 'Please look at the well' : 'WALK-BUSY please look at the well');
      await sleep(500);
      await page.locator('button[aria-label*="Send"]').first().click({ timeout: 5000 });
      await sleep(6000);
      await startCall(page, size);
      if (process.env.WALK_HOLD === 'permission') Bun.spawnSync(['sh', '-c', 'echo 1 >"$0"', `${file.replace(/\/[^/]*$/u, '')}/walk-ask`]);
      const before = (await personLines()).length;
      const from = Date.now();
      const seconds = await page.evaluate(() => (window as unknown as { __sayLong: (n: number) => Promise<number> }).__sayLong(12));
      await sleep(Math.max(0, seconds * 1000 - (Date.now() - from)) + 6000);
      await page.evaluate(() => {
        const w = window as unknown as { __frames: { n: number; changes: string[]; max: number; at: number }; __rec: boolean };
        w.__frames = { n: 0, changes: [], max: 0, at: performance.now() };
        w.__rec = true;
        let last = '';
        let previous = performance.now();
        const step = (): void => {
          if (!w.__rec) return;
          const all = [...document.querySelectorAll<HTMLElement>('article, [data-live-draft]')].filter(e => e.offsetParent !== null);
          const said = all.map(e => ({ y: e.getBoundingClientRect().top, t: e.textContent ?? '', e })).toSorted((a, b) => a.y - b.y).map(({ y, t, e }) => {
            if (e.matches('[data-live-draft]')) return 'grey';
            const times = (t.match(/fix the login redirect/giu) ?? []).length;
            if (times >= 1 && e.matches('.fy-message-user'))
              return `${times >= 6 ? 'LONG' : 'SHORT'}[${/waiting for its turn|waiting:[^\n]*/u.exec((e as HTMLElement).innerText)?.[0] ?? ''} ${e.dataset.sendRow ?? 'transcript'} ${e.querySelector<HTMLElement>('[data-send-receipt]')?.dataset.sendReceipt ?? '-'} opacity ${Number(getComputedStyle(e).opacity).toFixed(1)} y ${Math.round(y / 5) * 5}]`;
            const row = /Work row (\d)/u.exec(t)?.[1];
            return row === undefined ? (/look at the well/u.test(t) ? 'first' : undefined) : `w${row}`;
          }).filter(Boolean).slice(-8).join(' > ');
          const now = performance.now();
          w.__frames.n += 1;
          w.__frames.max = Math.max(w.__frames.max, now - previous);
          previous = now;
          if (said !== last) w.__frames.changes.push(`+${Math.round(now - w.__frames.at)} ${said}`);
          last = said;
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
      for (const n of [1, 2, 3, 4]) {
        world.talk?.transcript.append([`Work row ${n}: I looked at the rope of the well and wrote it down.`]);
        await sleep(5000);
      }
      if (process.env.WALK_TWO === '1') {
        await page.evaluate(() => (window as unknown as { __say: () => Promise<void> }).__say());
        await sleep(12_000);
        await shot(page, `frames-two-wait-${size.name}`);
        for (const n of [5, 6]) {
          world.talk?.transcript.append([`Work row ${n}: I looked at the rope of the well and wrote it down.`]);
          await sleep(4000);
        }
      }
      await shot(page, `frames-waits-${size.name}`);
      await sleep(60_000);
      const held = (await personLines()).length - before;
      const at = await page.evaluate(() => Math.round(performance.now() - (window as unknown as { __frames: { at: number } }).__frames.at));
      Bun.spawnSync(['sh', '-c', 'echo 1 >"$0"', `${file.replace(/\/[^/]*$/u, '')}/walk-free`]);
      await sleep(process.env.WALK_TWO === '1' ? 25_000 : 12_000);
      const frames = await page.evaluate(() => {
        const w = window as unknown as { __frames: { n: number; changes: string[]; max: number }; __rec: boolean };
        w.__rec = false;
        return w.__frames;
      });
      await shot(page, `frames-after-${size.name}`);
      for (const change of frames.changes) say(`frame|${size.name}|${change}`);
      const ledger = Bun.spawnSync(['sh', '-c', `grep -c '"fate":"withdrawn"' "${world.daemon.home}"/state/conversation/*/sends.jsonl`]).stdout.toString().trim();
      reply('The well is done.');
      await sleep(4000);
      await shot(page, `frames-answer-${size.name}`);
      say(`frame|${size.name}|the ferret got: ${JSON.stringify((await personLines()).slice(before).map(r => `${r.length > 500 ? 'LONG' : 'SHORT'} ${r.slice(26, 90)}`))}`);
      return `${frames.n} frames, the longest gap ${Math.round(frames.max)} ms, the ferret became free at +${at} ms; at the ferret before ${held}, after ${(await personLines()).length - before}; refusals in the ledger so far ${ledger}`;
    },
  },
  {
    name: 'wait-grow',
    run: async (page, size) => {
      const file = world.talk?.transcript.file() as string;
      const sock = `${world.daemon.home}/state/terminals/tmux.sock`;
      const tmux = (...a: string[]): string => Bun.spawnSync(['tmux', '-S', sock, ...a]).stdout.toString();
      await page.goto(chatUrl(world));
      await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 });
      tmux('set-option', '-w', '-t', '%0', 'window-size', 'manual');
      tmux('resize-window', '-t', '%0', '-x', '420', '-y', '50');
      await sleep(2000);
      await page.locator('[data-live-editor]').first().click({ timeout: 5000 });
      await page.keyboard.insertText('WALK-BUSY please look at the well');
      await sleep(500);
      await page.locator('button[aria-label*="Send"]').first().click({ timeout: 5000 });
      await sleep(6000);
      await startCall(page, size);
      const before = (await personLines()).length;
      const from = Date.now();
      const seconds = await page.evaluate(() => (window as unknown as { __sayLong: (n: number) => Promise<number> }).__sayLong(12));
      await sleep(Math.max(0, seconds * 1000 - (Date.now() - from)) - 10_000);
      Bun.spawnSync(['sh', '-c', 'echo 1 >"$0"', `${file.replace(/\/[^/]*$/u, '')}/walk-grow`]);
      await page.evaluate(() => {
        const w = window as unknown as { __frames: { n: number; changes: string[]; max: number; at: number }; __rec: boolean };
        w.__frames = { n: 0, changes: [], max: 0, at: performance.now() };
        w.__rec = true;
        let last = '';
        let previous = performance.now();
        const step = (): void => {
          if (!w.__rec) return;
          const all = [...document.querySelectorAll<HTMLElement>('article, [data-live-draft]')].filter(e => e.offsetParent !== null);
          const said = all.map(e => ({ y: e.getBoundingClientRect().top, t: e.textContent ?? '', e })).toSorted((a, b) => a.y - b.y).map(({ y, t, e }) => {
            if (e.matches('[data-live-draft]')) return 'grey';
            const times = (t.match(/fix the login redirect/giu) ?? []).length;
            if (times >= 1 && e.matches('.fy-message-user'))
              return `${times >= 6 ? 'LONG' : 'SHORT'}[${/waiting for its turn|waiting:[^\n]*/u.exec((e as HTMLElement).innerText)?.[0] ?? ''} ${e.dataset.sendRow ?? 'transcript'} ${e.querySelector<HTMLElement>('[data-send-receipt]')?.dataset.sendReceipt ?? '-'} opacity ${Number(getComputedStyle(e).opacity).toFixed(1)}]`;
            if (/growing answer about/u.test(t)) return 'GROWS';
            const row = /Work row (\d)/u.exec(t)?.[1];
            return row === undefined ? (/look at the well/u.test(t) ? 'first' : undefined) : `w${row}`;
          }).filter(Boolean).slice(-8).join(' > ');
          const now = performance.now();
          w.__frames.n += 1;
          w.__frames.max = Math.max(w.__frames.max, now - previous);
          previous = now;
          if (said !== last) w.__frames.changes.push(`+${Math.round(now - w.__frames.at)} ${said}`);
          last = said;
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
      await sleep(30_000);
      say(`frame|${size.name}|the answer on the screen has ${await page.evaluate(() => [...document.querySelectorAll('article')].find(e => /growing answer about/u.test(e.textContent ?? ''))?.textContent?.length ?? 0)} letters`);
      await shot(page, `grow-waits-${size.name}`);
      await sleep(60_000);
      const held = (await personLines()).length - before;
      const at = await page.evaluate(() => Math.round(performance.now() - (window as unknown as { __frames: { at: number } }).__frames.at));
      world.talk?.transcript.append([`The growing answer about the well begins here. ${Array.from({ length: 300 }, (_, k) => `stone${k + 1}`).join(' ')}`]);
      await sleep(400);
      Bun.spawnSync(['sh', '-c', 'echo 1 >"$0"', `${file.replace(/\/[^/]*$/u, '')}/walk-free`]);
      await sleep(process.env.WALK_TWO === '1' ? 25_000 : 12_000);
      const frames = await page.evaluate(() => {
        const w = window as unknown as { __frames: { n: number; changes: string[]; max: number }; __rec: boolean };
        w.__rec = false;
        return w.__frames;
      });
      await shot(page, `grow-after-${size.name}`);
      for (const change of frames.changes) say(`frame|${size.name}|${change}`);
      const ledger = Bun.spawnSync(['sh', '-c', `grep -c '"fate":"withdrawn"' "${world.daemon.home}"/state/conversation/*/sends.jsonl`]).stdout.toString().trim();
      reply('The well is done.');
      await sleep(4000);
      await shot(page, `grow-answer-${size.name}`);
      say(`frame|${size.name}|the ferret got: ${JSON.stringify((await personLines()).slice(before).map(r => `${r.length > 500 ? 'LONG' : 'SHORT'} ${r.slice(26, 90)}`))}`);
      return `${frames.n} frames, the longest gap ${Math.round(frames.max)} ms, the ferret became free at +${at} ms; at the ferret before ${held}, after ${(await personLines()).length - before}; refusals in the ledger so far ${ledger}`;
    },
  },
  {
    name: 'ten-short',
    run: async (page, size) => {
      const file = world.talk?.transcript.file() as string;
      const sock = `${world.daemon.home}/state/terminals/tmux.sock`;
      const tmux = (...a: string[]): string => Bun.spawnSync(['tmux', '-S', sock, ...a]).stdout.toString();
      await page.goto(chatUrl(world));
      await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 });
      tmux('set-option', '-w', '-t', '%0', 'window-size', 'manual');
      tmux('resize-window', '-t', '%0', '-x', '420', '-y', '50');
      void file;
      await sleep(2000);
      await startCall(page, size);
      await page.evaluate(() => {
        const w = window as unknown as { __ten: { n: number; moves: string[]; twice: number; gone: number; last: string[] }; __tenOn: boolean };
        w.__ten = { n: 0, moves: [], twice: 0, gone: 0, last: [] };
        w.__tenOn = true;
        const step = (): void => {
          if (!w.__tenOn) return;
          const seen = [...document.querySelectorAll<HTMLElement>('article')].filter(e => e.offsetParent !== null).map(e => ({ y: e.getBoundingClientRect().top, t: e.textContent ?? '', his: e.matches('.fy-message-user') })).toSorted((a, b) => a.y - b.y)
            .map(({ t, his }) => (his && /login redirect/iu.test(t) ? 'S' : /Answer number (\d+)/u.test(t) ? `A${/Answer number (\d+)/u.exec(t)?.[1]}` : undefined)).filter((x): x is string => x !== undefined);
          const was = w.__ten.last;
          const kept = was.every((x, i) => seen[i] === x);
          if (!kept) w.__ten.moves.push(`${was.slice(-5).join(' ')}  ->  ${seen.slice(-5).join(' ')}`);
          if (seen.length < was.length) w.__ten.gone += 1;
          if (seen.join(' ').includes('S S')) w.__ten.twice += 1;
          w.__ten.n += 1;
          w.__ten.last = seen;
          requestAnimationFrame(step);
        };
        requestAnimationFrame(step);
      });
      const start = (await personLines()).length;
      for (let k = 1; k <= 10; k += 1) {
        await page.evaluate(() => (window as unknown as { __say: () => Promise<void> }).__say());
        const until = Date.now() + 25_000;
        while ((await personLines()).length < start + k && Date.now() < until) await sleep(30);
        const arrived = (await personLines()).length - start;
        reply(`Answer number ${k} to you.`);
        if (arrived !== k) say(`ten|${size.name}|after line ${k}: ${arrived} at the ferret`);
        await sleep(6000);
      }
      const ten = await page.evaluate(() => {
        const w = window as unknown as { __ten: { n: number; moves: string[]; twice: number; gone: number; last: string[] }; __tenOn: boolean };
        w.__tenOn = false;
        return w.__ten;
      });
      await shot(page, `ten-${size.name}`);
      for (const m of ten.moves.slice(0, 20)) say(`ten|${size.name}|MOVE|${m}`);
      return `${ten.n} frames, moves ${ten.moves.length}, frames with a row less ${ten.gone}, frames with two of his lines together ${ten.twice}, at the ferret ${(await personLines()).length - start} of 10, the chat at the end: ${ten.last.join(' ')}`;
    },
  },
  {
    // THE PLACE AND THE WORD of a spoken message that waits, while the ferret goes on writing. WALK_HOLD: busy (it works), permission (Claude's own question is open), draft (somebody's
    // unsent words stand in its box, so a message with any id waits).
    name: 'wait-place',
    run: async (page, size) => {
      const hold = process.env.WALK_HOLD ?? 'busy';
      const file = world.talk?.transcript.file() as string;
      const sock = `${world.daemon.home}/state/terminals/tmux.sock`;
      const tmux = (...a: string[]): string => Bun.spawnSync(['tmux', '-S', sock, ...a]).stdout.toString();
      await page.goto(chatUrl(world));
      await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 });
      tmux('set-option', '-w', '-t', '%0', 'window-size', 'manual');
      tmux('resize-window', '-t', '%0', '-x', '420', '-y', '50');
      await sleep(2000);
      const first = hold === 'busy' ? 'WALK-BUSY please look at the well' : 'Please look at the well';
      await page.locator('[data-live-editor]').first().click({ timeout: 5000 });
      await page.keyboard.insertText(first);
      await sleep(500);
      await page.locator('button[aria-label*="Send"]').first().click({ timeout: 5000 });
      await sleep(6000);
      await startCall(page, size);
      if (hold === 'permission') Bun.spawnSync(['sh', '-c', 'echo 1 >"$0"', `${file.replace(/\/[^/]*$/u, '')}/walk-ask`]);
      await sleep(1500);
      const before = (await personLines()).length;
      /** The last rows of the chat from top to bottom, his line with its receipt, the words beside it and its height on the screen. */
      const look = async (): Promise<string> =>
        await page.evaluate(() => {
          const all = [...document.querySelectorAll<HTMLElement>('article, [data-live-draft]')].toSorted(
            (a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top,
          );
          return all
            .map(e => {
              const t = e.innerText.replace(/\s+/gu, ' ');
              if (e.matches('[data-live-draft]')) return 'grey';
              if ((t.match(/fix the login redirect/giu) ?? []).length >= 6) {
                const foot = [...e.querySelectorAll<HTMLElement>('.fy-receipt-line, .fy-receipt, .fy-receipt-chip, .fy-receipt-detail')].filter(x => x.offsetParent !== null).map(x => x.innerText.trim()).filter(Boolean);
                return `HIS(${e.dataset.sendRow ?? 'transcript'}, shown beside it: "${[...new Set(foot)].join(' | ').replace(/\d+:\d+/gu, 'time').replace(/\s+/gu, ' ')}")`;
              }
              const row = /Work row \d/u.exec(t)?.[0];
              return row ?? (/look at the well/u.test(t) ? 'first' : /well is done/u.test(t) ? 'ANSWER' : undefined);
            })
            .filter(Boolean)
            .slice(-9)
            .join(' > ');
        });
      const watch = async (name: string, ms: number): Promise<void> => {
        const seen: string[] = [];
        let last = '';
        const from = Date.now();
        while (Date.now() - from < ms) {
          const now = await look().catch(() => 'page loading');
          if (now !== last) seen.push(`+${((Date.now() - from) / 1000).toFixed(2)} ${now}`);
          last = now;
          await sleep(40);
        }
        say(`place|${size.name}|${hold}|${name}|${seen.join(' ; ')}`);
      };
      const records = (name: string): void => {
        const out = Bun.spawnSync(['sh', '-c', `cd "${world.daemon.home}"/state/conversation/ && for f in */queue.jsonl */sends.jsonl; do echo "## $f"; tail -n 7 "$f" | cut -c1-420; done; echo "## lines"; grep '"type":"user"' "${file}" | tail -n 4 | sed -E 's/.*"timestamp":"([^"]*)".*"text":"(.{0,60}).*/\\1 \\2/'; ls "${file.replace(/\/[^/]*$/u, '')}"`]).stdout.toString();
        for (const l of out.split('\n').filter(l => l.trim() !== '')) say(`rec|${size.name}|${name}|${l}`);
        for (const l of tmux('capture-pane', '-p', '-t', '%0').split('\n').filter(l => l.trim() !== '').slice(-9)) say(`rec|${size.name}|${name}|pane|${l.slice(0, 110)}`);
      };
      if (hold === 'draft') {
        reply('I have seen the well.');
        await sleep(6000);
      }
      records('before he speaks');
      const from = Date.now();
      const seconds = await page.evaluate(() => (window as unknown as { __sayLong: (n: number) => Promise<number> }).__sayLong(12));
      await sleep(20_000);
      if (hold === 'draft') {
        tmux('send-keys', '-t', '%0', '-l', 'half a thought of somebody');
        say(`rec|${size.name}|the half thought stands in the box since ${new Date().toISOString()}`);
      }
      await sleep(Math.max(0, seconds * 1000 - (Date.now() - from)));
      records('he has spoken');
      await watch('waits', 9000);
      await shot(page, `place-${hold}-waits-${size.name}`);
      for (const n of [1, 2, 3, 4]) {
        world.talk?.transcript.append([`Work row ${n}: I looked at the rope of the well and wrote it down.`]);
        await watch(`the ferret wrote row ${n}`, 3000);
      }
      await shot(page, `place-${hold}-after-rows-${size.name}`);
      await watch('waits on', 12_000);
      records('it waited');
      say(`rec|${size.name}|notes folded in the chat|${await page.evaluate(() => [...document.querySelectorAll<HTMLElement>('.fy-settled-note')].map(e => e.innerText.replace(/\s+/gu, ' ').slice(0, 120)).join(' || '))}`);
      const early = (await personLines()).slice(before).length;
      if (hold === 'draft') tmux('send-keys', '-t', '%0', 'Enter');
      else Bun.spawnSync(['sh', '-c', 'echo 1 >"$0"', `${file.replace(/\/[^/]*$/u, '')}/walk-free`]);
      await watch('it may go', 75_000);
      await shot(page, `place-${hold}-delivered-${size.name}`);
      reply('The well is done.');
      await watch('the answer', 5000);
      records('the end');
      const rows = (await personLines()).slice(before);
      return `${hold}: at the ferret while it waited ${early}, at the end ${rows.length}: ${JSON.stringify(rows.map(r => r.slice(26, 130)))}`;
    },
  },
  {
    // THE WAITING SPOKEN MESSAGE STAYS IN THE CHAT (selene's cure): A waits, is tried again, is delivered; B waits, the page is loaded anew,
    // he takes it back, it never returns and never arrives; C is typed.
    name: 'wait-chat',
    run: async (page, size) => {
      const file = world.talk?.transcript.file() as string;
      const sock = `${world.daemon.home}/state/terminals/tmux.sock`;
      const tmux = (...a: string[]): string => Bun.spawnSync(['tmux', '-S', sock, ...a]).stdout.toString();
      const free = (): void => void Bun.spawnSync(['sh', '-c', 'echo 1 >"$0"', `${file.replace(/\/[^/]*$/u, '')}/walk-free`]);
      const send = async (text: string): Promise<void> => {
        await page.locator('[data-live-editor]').first().click({ timeout: 5000 });
        await page.keyboard.insertText(text);
        await sleep(500);
        await page.locator('button[aria-label*="Send"]').first().click({ timeout: 5000 });
      };
      /** The long rows of his in the chat, each with its place, its receipt and the words beside it; the grey line; the pointer. */
      const look = async (): Promise<string> =>
        await page.evaluate(() => {
          const rows = [...document.querySelectorAll<HTMLElement>('article.fy-message-user')].filter(
            e => ((e.textContent ?? '').match(/fix the login redirect|water the plants/giu) ?? []).length >= 6,
          );
          const said = rows.map(e => {
            const word = /waiting for its turn|waiting:[^\n]*/u.exec(e.innerText)?.[0] ?? '';
            const seen = getComputedStyle(e).opacity !== '0' && e.offsetParent !== null;
            return `[${e.dataset.sendRow ?? 'transcript'} ${e.querySelector<HTMLElement>('[data-send-receipt]')?.dataset.sendReceipt ?? '-'}${word === '' ? '' : ` "${word}"`}${seen ? '' : ' UNSEEN'}]`;
          });
          const grey = document.querySelectorAll('[data-live-draft]').length;
          return `${rows.length} row(s) ${said.join('')}${grey > 0 ? ` grey ${grey}` : ''}${/queued message file/iu.test(document.body.innerText) ? ' POINTER' : ''}`;
        });
      /** Every change of that within the time, looked at about every 60 ms. */
      const watch = async (name: string, ms: number, stop?: () => Promise<boolean>): Promise<void> => {
        const seen: string[] = [];
        let last = '';
        let looks = 0;
        const from = Date.now();
        while (Date.now() - from < ms) {
          const now = await look().catch(() => 'page loading');
          looks += 1;
          if (now !== last) seen.push(`+${((Date.now() - from) / 1000).toFixed(2)} ${now}`);
          last = now;
          if (stop !== undefined && (await stop())) break;
          await sleep(40);
        }
        say(`wait|${size.name}|${name}|${looks} looks in ${((Date.now() - from) / 1000).toFixed(1)} s|${seen.join(' ; ')}`);
      };
      const long = async (): Promise<void> => {
        const from = Date.now();
        const seconds = await page.evaluate(() => (window as unknown as { __sayLong: (n: number) => Promise<number> }).__sayLong(12));
        await sleep(Math.max(0, seconds * 1000 - (Date.now() - from)));
      };
      const arrived = async (before: number): Promise<number> =>
        (await personLines()).slice(before).filter(row => /fix the login redirect.*fix the login redirect|queued message file/iu.test(row)).length;
      await page.goto(chatUrl(world));
      await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 });
      tmux('set-option', '-w', '-t', '%0', 'window-size', 'manual');
      tmux('resize-window', '-t', '%0', '-x', '420', '-y', '50');
      await sleep(2000);
      const part = process.env.WALK_PART ?? 'AB';
      const stand = (name: string): void => {
        const dir = file.replace(/\/[^/]*$/u, '');
        const files = Bun.spawnSync(['ls', dir]).stdout.toString().replace(/\s+/gu, ' ');
        say(`stand|${size.name}|${name}|${files}|${tmux('capture-pane', '-p', '-t', '%0').split('\n').filter(l => l.trim() !== '').slice(-8).map(l => l.slice(0, 70)).join(' / ')}`);
      };
      let before = 0;
      if (part.includes('A')) {
      // A
      await send('WALK-BUSY please look at the shed');
      await sleep(6000);
      await startCall(page, size);
      before = (await personLines()).length;
      await watch('A before', 300);
      await long();
      await watch('A waits, tried again after about 61 s', 80_000);
      say(`wait|${size.name}|A at the ferret while it is busy: ${await arrived(before)}`);
      await shot(page, `wait-A-waits-${size.name}`);
      free();
      await watch('A the ferret is free', 12_000);
      say(`wait|${size.name}|A at the ferret: ${await arrived(before)}`);
      reply('The shed is done and the door is painted.');
      await sleep(5000);
      const order = await page.evaluate(() => {
        const all = [...document.querySelectorAll<HTMLElement>('article')].map(e => ({ y: e.getBoundingClientRect().top, t: e.innerText.replace(/\s+/gu, ' ') }));
        return all.toSorted((a, b) => a.y - b.y).map(e => (/WALK-BUSY/u.test(e.t) ? 'busy' : /login redirect/iu.test(e.t) ? 'HIS' : /shed is done/u.test(e.t) ? 'answer' : 'other')).join(' > ');
      });
      say(`wait|${size.name}|A order in the chat|${order}`);
      await shot(page, `wait-A-delivered-${size.name}`);
      stand('A over');
      }
      // B
      if (part.includes('B')) {
      await send('WALK-BUSY please look at the roof');
      await sleep(6000);
      stand('B busy');
      if (!part.includes('A')) await startCall(page, size);
      before = (await personLines()).length;
      await watch('B before', 300);
      await long();
      stand('B said');
      await watch('B waits', 12_000);
      await page.reload();
      await watch('B the page loaded anew', 15_000);
      await shot(page, `wait-B-reloaded-${size.name}`);
      const row = page.locator('article.fy-message-user[data-send-row="travelling"]').last();
      let took = 'yes';
      try {
        await row.locator('button[aria-label="Message actions"]').click({ timeout: 8000 });
        await sleep(600);
        await shot(page, `wait-B-menu-${size.name}`);
        const boxes = async (): Promise<string> =>
          await page.evaluate(() => {
            const menu = document.querySelector<HTMLElement>('[role="menu"]');
            if (menu === null) return 'no menu';
            const m = menu.getBoundingClientRect();
            const items = [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(e => {
              const r = e.getBoundingClientRect();
              const on = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
              return `${(e.innerText.split('\n')[0] ?? '').trim()} ${Math.round(r.top)}-${Math.round(r.bottom)} ${on !== null && e.contains(on) ? 'can be pressed' : `covered by ${on?.tagName ?? 'nothing'}.${String(on?.className ?? '').slice(0, 50)}`}`;
            });
            const up: string[] = [];
            for (let p = menu.parentElement; p !== null; p = p.parentElement) {
              const c = getComputedStyle(p);
              if (c.overflowY !== 'visible' || c.transform !== 'none' || c.maskImage !== 'none' || c.contain !== 'none') up.push(`${p.className.toString().slice(0, 40)}(${c.overflowY} ${c.transform === 'none' ? '' : 'transform'} ${c.maskImage === 'none' ? '' : 'mask'} ${c.contain} ${Math.round(p.getBoundingClientRect().top)}-${Math.round(p.getBoundingClientRect().bottom)})`);
            }
            return `window ${innerHeight}, menu ${Math.round(m.top)}-${Math.round(m.bottom)} position ${getComputedStyle(menu).position}: ${items.join(' ; ')} | around it: ${up.join(' < ')}`;
          });
        say(`menu|${size.name}|open|${await boxes()}`);
        const cancel = page.getByRole('menuitem', { name: /Cancel/u }).first();
        const pressed = await cancel.click({ timeout: 4000 }).then(() => true, () => false);
        if (!pressed) {
          await page.mouse.move(200, 400);
          await page.mouse.wheel(0, 300);
          await sleep(800);
          say(`menu|${size.name}|after scrolling down|${await boxes()}`);
          await shot(page, `wait-B-menu-scrolled-${size.name}`);
          const second = await cancel.click({ timeout: 4000 }).then(() => true, () => false);
          if (!second) await cancel.evaluate(e => (e as HTMLElement).click());
          took = second ? 'only after scrolling' : 'NOT by a finger; pressed by the script';
        }
      } catch (error) {
        took = `NO: ${String(error).slice(0, 200).replace(/\n/gu, ' ')}`;
      }
      say(`wait|${size.name}|B taken back: ${took}`);
      await watch('B after he took it back', 130_000);
      await shot(page, `wait-B-taken-back-${size.name}`);
      free();
      await watch('B taken back, the ferret is free', 10_000);
      say(`wait|${size.name}|B at the ferret: ${await arrived(before)}`);
      }
      // D: a TYPED message waits behind an open permission question and is taken back (the same on every version), then C
      if (part.includes('D')) {
        await send('Please look at the gate');
        await sleep(6000);
        Bun.spawnSync(['sh', '-c', 'echo 1 >"$0"', `${file.replace(/\/[^/]*$/u, '')}/walk-ask`]);
        await sleep(2000);
        await send(`Typed: ${'please water the plants in the yard and close the door, '.repeat(13)}thank you.`);
        await watch('D typed, waits behind the question', 8000);
        const row = page.locator('article.fy-message-user[data-send-row="travelling"]').last();
        const took = await (async () => {
          await row.locator('button[aria-label="Message actions"]').click({ timeout: 8000 });
          await sleep(600);
          const cancel = page.getByRole('menuitem', { name: /Cancel/u }).first();
          const over = await cancel.evaluate(e => {
            const r = e.getBoundingClientRect();
            const on = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            const list = document.querySelector('.fy-transcript')?.getBoundingClientRect();
            return `Cancel at ${Math.round(r.top)}-${Math.round(r.bottom)}, the chat ends at ${Math.round(list?.bottom ?? 0)}, on top: ${on !== null && e.contains(on) ? 'itself' : `${on?.tagName}.${String(on?.className ?? '').slice(0, 60)}`}`;
          });
          await shot(page, `wait-D-menu-${size.name}`);
          const pressed = await cancel.click({ timeout: 4000 }).then(() => true, () => false);
          if (!pressed) await cancel.evaluate(e => (e as HTMLElement).click());
          return `${pressed ? 'yes' : 'NOT by the mouse, pressed by the script'} (${over})`;
        })().catch(error => `NO: ${String(error).slice(0, 160).replace(/\n/gu, ' ')}`);
        say(`wait|${size.name}|D taken back: ${took}`);
        await watch('D after he took it back', 8000);
        free();
        await sleep(8000);
        say(`wait|${size.name}|D at the ferret: ${JSON.stringify((await personLines()).slice(-2).map(r => `${r.length} ${r.slice(26, 70)}`))}`);
      }
      // C
      await send('WALK-BUSY please look at the fence');
      await sleep(6000);
      await watch('C before', 300);
      await send(`Typed: ${'please water the plants in the garden and close the gate, '.repeat(13)}thank you.`);
      await watch('C typed long, busy', 12_000);
      await shot(page, `wait-C-typed-${size.name}`);
      say(`typed|${size.name}|${await page.evaluate(() => {
        const rows = [...document.querySelectorAll<HTMLElement>('article')].slice(-4).map(e => `[${e.className.toString().slice(0, 40)} ${e.dataset.sendRow ?? '-'} ${e.offsetParent === null ? 'UNSEEN' : 'seen'} ${(e.innerText ?? '').replace(/\s+/gu, ' ').slice(0, 70)}]`);
        const box = document.querySelector<HTMLElement>('[data-live-editor]');
        return `last rows ${rows.join(' ')} | in the box: ${(box?.innerText ?? '').slice(0, 80)} | asked: ${[...document.querySelectorAll<HTMLElement>('[role="dialog"], [role="alert"], [role="status"]')].filter(e => e.offsetParent !== null).map(e => e.innerText.replace(/\s+/gu, ' ').slice(0, 90)).join(' || ')}`;
      })}`);
      say(`typed|${size.name}|at the ferret: ${JSON.stringify((await personLines()).slice(-3).map(r => `${r.length} ${r.slice(26, 80)}`))}`);
      await page.reload();
      await watch('C the page loaded anew', 12_000);
      free();
      await sleep(2000);
      return 'done';
    },
  },
  {
    // Two spoken messages right after each other to a ferret that stays busy, short then long, then long then short: each once, in order.
    name: 'busy-pair',
    run: async (page, size) => {
      const sock = `${world.daemon.home}/state/terminals/tmux.sock`;
      const tmux = (...a: string[]): string => Bun.spawnSync(['tmux', '-S', sock, ...a]).stdout.toString();
      await page.goto(chatUrl(world));
      await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 });
      tmux('set-option', '-w', '-t', '%0', 'window-size', 'manual');
      tmux('resize-window', '-t', '%0', '-x', '420', '-y', '50');
      await sleep(2000);
      await page.locator('[data-live-editor]').first().click({ timeout: 5000 });
      await page.keyboard.insertText('WALK-BUSY please look at the pond');
      await sleep(500);
      await page.locator('button[aria-label*="Send"]').first().click({ timeout: 5000 });
      await sleep(6000);
      await startCall(page, size);
      const short = async (): Promise<void> => {
        await page.evaluate(() => (window as unknown as { __say: () => Promise<void> }).__say());
        await sleep(5000);
      };
      const long = async (): Promise<void> => {
        const from = Date.now();
        const seconds = await page.evaluate(() => (window as unknown as { __sayLong: (n: number) => Promise<number> }).__sayLong(12));
        await sleep(Math.max(0, seconds * 1000 - (Date.now() - from)));
      };
      const kind = (row: string): string =>
        row.includes('Read the queued message file') ? `LONG by file ${/queued-[\w-]+/u.exec(row)?.[0]}` : `${row.length > 500 ? 'LONG inline' : 'SHORT'} ${row.slice(26, 110)}`;
      const out: string[] = [];
      for (const [name, first, second] of [['short then long', short, long], ['long then short', long, short]] as const) {
        const before = (await personLines()).length;
        await first();
        await sleep(1500);
        await second();
        const end = Date.now();
        while (Date.now() - end < 40_000 && (await personLines()).length < before + 2) await sleep(200);
        const took = ((Date.now() - end) / 1000).toFixed(1);
        await sleep(12_000);
        const rows = (await personLines()).slice(before);
        const chat = await page.evaluate(() => {
          const text = document.body.innerText;
          return `${/queued message file/iu.test(text) ? 'POINTER SHOWN' : 'no pointer shown'}, grey lines ${document.querySelectorAll('[data-live-draft]').length}`;
        });
        await shot(page, `busy-pair-${name.replace(/ /gu, '-')}-${size.name}`);
        out.push(`${name}: ${rows.length} rows, both there ${took} s after the last word: ${rows.map(kind).join(' >> ')} ; chat: ${chat}`);
      }
      return out.join(' || ');
    },
  },
  {
    // THE CAUSE, told apart. The ferret is busy and goes on working after Escape. (a) typed long after a stop (Escape), (b) spoken short,
    // (c) spoken long; then the ferret becomes free and what was held must arrive, once.
    name: 'busy-cause',
    run: async (page, size) => {
      const home = world.daemon.home;
      const sock = `${home}/state/terminals/tmux.sock`;
      const tmux = (...a: string[]): string => Bun.spawnSync(['tmux', '-S', sock, ...a]).stdout.toString();
      /** The ferret becomes free with no key typed into its pane. */
      const free = (): void => void Bun.spawnSync(['sh', '-c', 'echo 1 >"$0"', `${(world.talk?.transcript.file() as string).replace(/\/[^/]*$/u, '')}/walk-free`]);
      /** What the queue and the send ledger wrote since the last look, every row of the transcript, and the pane. */
      const seenLines: Record<string, number> = {};
      const records = async (name: string): Promise<void> => {
        for (const file of ['queue.jsonl', 'sends.jsonl']) {
          const path = Bun.spawnSync(['sh', '-c', `find "${home}/state/conversation" -name ${file} | head -1`]).stdout.toString().trim();
          const lines = path === '' ? [] : (await readFile(path, 'utf8')).split('\n').filter(Boolean);
          for (const line of lines.slice(seenLines[file] ?? 0)) {
            const r = JSON.parse(line) as Record<string, unknown> & { message?: unknown };
            const m = (typeof r.message === 'object' && r.message !== null ? r.message : r) as Record<string, unknown>;
            say(`rec|${name}|${file.slice(0, 5)}|${String(r.at).slice(11, 23)}|${String(m.id ?? m.sendId ?? r.id)}|${[r.kind, r.state ?? m.state, r.path, r.fate, r.reason, r.untyped === true ? 'UNTYPED' : '', r.waitReason].filter(Boolean).join(' ')}|${String(m.text ?? r.message ?? '').slice(0, 60)}`);
          }
          seenLines[file] = lines.length;
        }
        const log = (await readFile(join(home, 'logs', 'fyd.log'), 'utf8')).split('\n').filter(line => /voice\.stream\.|control\.|"scope":"(mailbox|terminals)/u.test(line) && !/purge cleanup/u.test(line));
        for (const line of log.slice(seenLines.log ?? 0)) say(`rec|${name}|log|${line.slice(0, 420)}`);
        seenLines.log = log.length;
        const rows = await personLines();
        for (const row of rows.slice(seenLines.rows ?? 0)) say(`rec|${name}|row|${row.slice(0, 200)} … ${row.slice(-60)}`);
        seenLines.rows = rows.length;
        for (const line of tmux('capture-pane', '-p', '-t', '%0').split('\n').filter(l => l.trim() !== '').slice(-7)) say(`rec|${name}|pane|${line.slice(0, 330)}`);
      };
      const words = (line: string): string => line.replace(/^\[\{"type":"text","text":"/u, '').slice(0, 150);
      const mine = async (): Promise<string[]> => (await personLines()).filter(line => !line.includes('WALK-FREE'));
      const send = async (text: string): Promise<void> => {
        await page.locator('[data-live-editor]').first().click({ timeout: 5000 });
        await page.keyboard.insertText(text);
        await sleep(500);
        await page.locator('button[aria-label*="Send"]').first().click({ timeout: 5000 });
      };
      const until = async (before: number, ms: number): Promise<string> => {
        const from = Date.now();
        while (Date.now() - from < ms) {
          const now = (await mine()).slice(before);
          if (now.length > 0) return `after ${((Date.now() - from) / 1000).toFixed(1)} s: ${words(now[0] as string)}`;
          await sleep(200);
        }
        return `NOT within ${Math.round(ms / 1000)} s`;
      };
      /** Whether the chat says that a message of ours waits, looked at in the whole page. */
      const waits = async (): Promise<string> =>
        await page.evaluate(() => {
          const text = document.body.innerText;
          const many = (t: string): boolean => (t.match(/fix the login redirect/giu) ?? []).length >= 6;
          const rows = [...document.querySelectorAll<HTMLElement>('body *')].filter(
            e => e.offsetParent !== null && many(e.textContent ?? '') && ![...e.children].some(c => many(c.textContent ?? '')),
          );
          const grey = rows.filter(e => e.closest('[data-live-draft]') !== null).length;
          const word = /waiting for its turn|waiting:[^\n]*/u.exec(text)?.[0] ?? 'no word of waiting';
          const pointer = /queued message file|Read the file \S*turn-/iu.test(text) ? 'POINTER SHOWN' : 'no pointer shown';
          return `his words ${rows.length - grey}x, grey line ${grey}x, ${word}, ${pointer}`;
        });
      const files = (): string => Bun.spawnSync(['sh', '-c', `cd "${home}/state/ferrets/sessions" && find . -name 'queued-*' -o -name 'turn-0*' | sort | tr '\\n' ' '`]).stdout.toString();
      await page.goto(chatUrl(world));
      await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 });
      await sleep(2000);
      // A window so wide that no message wraps: the stand-in cannot grow its box as Claude does, a second row runs over the frame.
      tmux('set-option', '-w', '-t', '%0', 'window-size', 'manual');
      tmux('resize-window', '-t', '%0', '-x', '420', '-y', '50');
      await sleep(1000);
      await send('WALK-BUSY please look at the garden');
      await sleep(6000);
      // (a)
      let before = (await mine()).length;
      const interrupt = async (): Promise<string> => {
        const answer = await (world.adminCall as unknown as Call)('POST', `/v1/ferrets/${TALK_FERRET}/interrupt`, {}, TALK_FERRET);
        return `the app's stop, ${answer.status} ${answer.text.slice(0, 80)}`;
      };
      // (t) a typed SHORT one after the same stop the voice makes.
      const stopT = await interrupt();
      await sleep(1500);
      await send('Typed short after a stop, please fix the login redirect.');
      say(`cause|t typed SHORT after "${stopT}"|${await until(before, 30_000)}`);
      await records('t');
      before = (await mine()).length;
      const stopped = await interrupt();
      await sleep(2500);
      const escaped = tmux('capture-pane', '-p', '-t', '%0').split('Pontificating').length - 1;
      await send(`Typed after a stop: ${'please water the plants in the garden and close the gate, '.repeat(13)}thank you.`);
      say(`cause|a typed long after "${stopped}" (${escaped} frames of work in the pane)|${await until(before, 30_000)}`);
      await records('a');
      // (b)
      await startCall(page, size);
      reply(LONG);
      await untilSound(page, true, 30_000);
      await sleep(1000);
      before = (await mine()).length;
      await page.evaluate(() => (window as unknown as { __say: () => Promise<void> }).__say());
      say(`cause|b spoken short over the answer|${await until(before, 30_000)}`);
      await records('b waited');
      const held = (await mine()).length === before;
      if (held) {
        free();
        await sleep(300);
        say(`cause|b the ferret is free, the short one arrives|${await until(before, 100_000)}`);
        await records('b freed');
        await sleep(3000);
        await send('WALK-BUSY please look at the garden again');
        await sleep(6000);
      }
      // (c)
      reply(LONG);
      await untilSound(page, true, 30_000);
      await sleep(1000);
      before = (await mine()).length;
      await page.evaluate(() => (window as unknown as { __sayLong: (n: number) => Promise<number> }).__sayLong(12));
      await sleep(500);
      const chat: string[] = [];
      const from = Date.now();
      let first = '';
      while (Date.now() - from < 75_000 && first === '') {
        const now = `+${Math.round((Date.now() - from) / 1000)} ${await waits()}`;
        if (chat.at(-1)?.replace(/^\S+ /u, '') !== now.replace(/^\S+ /u, '')) chat.push(now);
        const got = (await mine()).slice(before);
        if (got.length > 0) first = `after ${((Date.now() - from) / 1000).toFixed(1)} s: ${got[0]?.replace(/^\[\{"type":"text","text":"/u, '').replace(/at \S*\/(?=channel|turns)/u, 'at …/').slice(0, 200)}`;
        await sleep(300);
      }
      say(`cause|c spoken long, ferret busy|${first || 'NOT within 75 s'}|the chat: ${chat.join(' ; ')}|files ${files()}`);
      await records('c waited');
      await shot(page, `busy-cause-${size.name}`);
      if (first === '') {
        free();
        await sleep(300);
        say(`cause|c the ferret is free, the long one arrives|${await until(before, 130_000)}|files ${files()}`);
      }
      const later: string[] = [];
      for (let k = 0; k < 25; k += 1) {
        const now = await waits();
        if (later.at(-1)?.replace(/^\S+ /u, '') !== now) later.push(`+${k} ${now}`);
        await sleep(1000);
      }
      say(`cause|c the chat after it arrived|${later.join(' ; ')}`);
      await page.evaluate(() => {
        const many = (t: string): boolean => (t.match(/fix the login redirect/giu) ?? []).length >= 6;
        [...document.querySelectorAll<HTMLElement>('body *')].findLast(e => e.offsetParent !== null && many(e.textContent ?? '') && ![...e.children].some(c => many(c.textContent ?? '')))?.scrollIntoView({ block: 'center' });
      });
      await sleep(800);
      await shot(page, `busy-cause-after-${size.name}`);
      const at = Date.now();
      reply('The long list is done, all nine points of it.');
      const heard = await untilSound(page, true, 20_000);
      const after = heard === undefined ? 'NEVER' : `after ${Date.now() - at} ms`;
      await sleep(70_000);
      await records('end');
      say(`cause|the pane is ${tmux('display', '-p', '-t', '%0', '#{pane_width}x#{pane_height}').trim()}`);
      return `arrived ${(await mine()).slice(before).length} time(s) 70 s later | its answer sounds ${after}`;
    },
  },
  {
    // No voice at all: more than 500 characters TYPED to the busy ferret.
    name: 'typed-to-busy',
    run: async (page, size) => {
      await page.goto(chatUrl(world));
      await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 });
      await sleep(2000);
      const send = async (text: string): Promise<void> => {
        await page.locator('[data-live-editor]').first().click({ timeout: 5000 });
        await page.keyboard.insertText(text);
        await sleep(500);
        await page.locator('button[aria-label*="Send"]').first().click({ timeout: 5000 });
      };
      await send('WALK-BUSY please look at the fence');
      await sleep(6000);
      const before = (await personLines()).length;
      await send(`Typed long: ${'please fix the login redirect, and run the tests again, '.repeat(13)}thank you.`);
      const from = Date.now();
      let last = '';
      for (let i = 0; i < 60; i += 1) {
        await sleep(1000);
        const now = (await page.evaluate(() => document.body.innerText)).slice(-300).replace(/\n/gu, ' / ');
        const same = now.replace(/[0-9]+/gu, '#');
        if (same !== last) say(`time|typed +${Math.round((Date.now() - from) / 1000)}|${now}`);
        last = same;
        if ((await personLines()).length > before) break;
      }
      const all = (await personLines()).slice(before);
      paneLook('typed');
      await shot(page, `typed-to-busy-${size.name}`);
      return `rows ${all.length} after ${Math.round((Date.now() - from) / 1000)} s: ${JSON.stringify(all.map(line => line.slice(0, 260)))}`;
    },
  },
  {
    // The ferret is BUSY (its pane says so) and Kirin says more than 500 characters over its answer: the message goes BY FILE, its row
    // is a pointer, and the answer to it is spoken.
    name: 'long-to-busy',
    run: async (page, size) => {
      await page.goto(chatUrl(world));
      await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 });
      await sleep(2000);
      await page.locator('[data-live-editor]').first().click({ timeout: 5000 });
      await page.keyboard.type('WALK-BUSY please look at the garden');
      await page.locator('button[aria-label*="Send"]').first().click({ timeout: 5000 });
      await sleep(5000);
      const asked = (await personLines()).slice(-1).join(' ').slice(0, 160);
      await startCall(page, size);
      reply(LONG);
      if ((await untilSound(page, true, 30_000)) === undefined) return `NO SOUND, last row ${asked}`;
      await sleep(1000);
      const before = (await personLines()).length;
      const said = Date.now();
      // What the page and the ferret's window show, second by second, only when it changes.
      let last = '';
      const watch = setInterval(() => {
        void page
          .evaluate(() => document.body.innerText)
          .then(text => {
            const now = text.slice(-420).replace(/\n/gu, ' / ');
            const same = now.replace(/[0-9]+/gu, '#');
            if (same === last) return;
            last = same;
            say(`time|+${((Date.now() - said) / 1000).toFixed(1)}|${now}`);
          })
          .catch(() => undefined);
      }, 1000);
      const seconds = await page.evaluate(() => (window as unknown as { __sayLong: (n: number) => Promise<number> }).__sayLong(12));
      let got: string[] = [];
      for (let i = 0; i < 280; i += 1) {
        await sleep(500);
        got = (await personLines()).slice(before);
        if (got.length > 0) break;
      }
      clearInterval(watch);
      paneLook('after the wait');
      await shot(page, `long-to-busy-wait-${size.name}`);
      const old = await soundLog(page, said);
      await sleep(1500);
      const at = Date.now();
      reply('The long list is done, all nine points of it.');
      const heard = await untilSound(page, true, 20_000);
      await sleep(3000);
      await shot(page, `long-to-busy-${size.name}`);
      const all = (await personLines()).slice(before);
      const screen = (await page.evaluate(() => document.body.innerText)).slice(-500).replace(/\n/gu, ' / ');
      say(`screen|${size.name}|${screen}`);
      paneLook('at the end');
      const home = world.daemon.home;
      Bun.spawnSync(['sh', '-c', `mkdir -p "${SHOTS}/evidence" && cp "${home}/logs/fyd.log" "${SHOTS}/evidence/" ; cp -r "${home}/state/ferrets" "${SHOTS}/evidence/"; cp -r "${home}/state/conversation" "${home}/state/mailbox" "${SHOTS}/evidence/" 2>/dev/null; find "${home}" -name "queued-*" -o -name "turn-0*" > "${SHOTS}/evidence/written.txt"; find "${home}/state" -maxdepth 3 > "${SHOTS}/evidence/files.txt"; cp "${home}"/state/*.db* "${home}"/state/*/*.db* "${SHOTS}/evidence/" 2>/dev/null`]);
      return `busy asked by ${asked} | said ${Math.round(seconds)} s | old answer: ${old} | rows ${all.length}: ${JSON.stringify(all.map(line => line.slice(0, 260)))} | the answer to it sounds after ${heard === undefined ? 'NEVER' : Date.now() - at - 3000} ms`;
    },
  },
  {
    // One short word over ONE message of four voice blocks: none of the blocks after it is spoken.
    name: 'yes-over-blocks',
    run: async (page, size) => {
      await startCall(page, size);
      replyBlocks();
      if ((await untilSound(page, true, 30_000)) === undefined) return 'NO SOUND';
      await sleep(1000);
      const before = (await personLines()).length;
      const at = Date.now();
      await page.evaluate(() => (window as unknown as { __say: (s: number) => Promise<void> }).__say(0.75));
      await sleep(15_000);
      const got = (await personLines()).slice(before);
      return `${await soundLog(page, at)} | messages ${got.length}: ${JSON.stringify(got).slice(0, 300)}`;
    },
  },
  {
    // One short word BEFORE the first sound of the answer: the answer is never spoken, and the answer to the word is.
    name: 'yes-before-sound',
    run: async (page, size) => {
      await startCall(page, size);
      const before = (await personLines()).length;
      const at = Date.now();
      await page.evaluate(() => (window as unknown as { __say: (s: number) => Promise<void> }).__say(0.75));
      replyBlocks();
      await sleep(15_000);
      const old = await soundLog(page, at);
      const got = (await personLines()).slice(before);
      const next = Date.now();
      reply('The kitchen light works again.');
      const heard = await untilSound(page, true, 15_000);
      return `word and answer at once: ${old} | messages ${got.length}: ${JSON.stringify(got).slice(0, 300)} | the next answer sounds after ${heard === undefined ? 'NEVER' : Date.now() - next} ms`;
    },
  },
  {
    // Words said just before the switch: the new page says that they were not sent (or they were sent).
    name: 'last-words',
    run: async (page, size) => {
      await startCall(page, size);
      const before = (await personLines()).length;
      await page.evaluate(
        ([href]) => {
          const a = document.createElement('a');
          a.href = href as string;
          a.id = 'walk-link';
          a.textContent = 'x';
          a.style.cssText = 'position:fixed;top:90px;left:10px;z-index:99999;padding:14px;background:#fff';
          document.body.appendChild(a);
        },
        [chatUrl(world).replace(world.siteOrigin, '').replace(TALK_FERRET, ANSWER_FERRET)],
      );
      await page.evaluate(() => (window as unknown as { __say: () => Promise<void> }).__say());
      await sleep(3500);
      const draft = await page.evaluate(() => document.querySelector('[data-live-draft]')?.textContent ?? 'no draft');
      await press(page, size, '#walk-link');
      await sleep(4000);
      const words = await page.evaluate(() => /Voice mode ended[^\n]*/u.exec(document.body.innerText)?.[0] ?? 'NO SENTENCE');
      return `draft before the tap: ${draft.slice(0, 80)} | ${words} | sent ${(await personLines()).length - before}`;
    },
  },
  {
    // Point 1's other half: a TV under the reply. How long was the voice silent, was it stopped, did words get through.
    name: 'tv-noise',
    run: async (page, size) => {
      const out: string[] = [];
      for (const gain of [0, 0.05, 0.15, 0.4]) {
        await page.goto('about:blank');
        await startCall(page, size);
        reply(LONG);
        if ((await untilSound(page, true, 30_000)) === undefined) return 'NO SOUND';
        await sleep(1000);
        const before = (await personLines()).length;
        const at = Date.now();
        await page.evaluate(g => (window as unknown as { __tv: (g: number) => Promise<void> }).__tv(g), gain);
        await sleep(15_000);
        const log = await soundLog(page, at);
        let sent = '';
        if (gain > 0) {
          // Kirin speaks over the TV: is he still heard?
          await page.evaluate(() => (window as unknown as { __say: () => Promise<void> }).__say());
          await sleep(12_000);
          sent = ` then he spoke: messages ${JSON.stringify((await personLines()).slice(before)).slice(0, 400)}`;
        }
        await page.evaluate(() => (window as unknown as { __tv: (g: number) => Promise<void> }).__tv(0));
        out.push(`gain ${gain}: ${log === '' ? 'never silent' : log}${sent}`);
      }
      return out.join(' || ');
    },
  },
  {
    // Point 5: opening another ferret ends voice mode there and then, and going back starts nothing.
    name: 'other-ferret',
    run: async (page, size) => {
      await startCall(page, size);
      reply(LONG);
      await untilSound(page, true, 30_000);
      await sleep(1500);
      const at = Date.now();
      await page.evaluate(
        ([href]) => {
          const a = document.createElement('a');
          a.href = href as string;
          a.id = 'walk-link';
          a.textContent = 'x';
          a.style.cssText = 'position:fixed;top:90px;left:10px;z-index:99999;padding:14px;background:#fff';
          document.body.appendChild(a);
        },
        [chatUrl(world).replace(world.siteOrigin, '').replace(TALK_FERRET, ANSWER_FERRET)],
      );
      await press(page, size, '#walk-link');
      await sleep(3000);
      await page.evaluate(() => document.querySelector('#walk-link')?.remove());
      const there = await page.evaluate(() => ({
        path: location.pathname.split('/').slice(3).join('/'),
        bar: document.querySelector('[data-call-bar]') !== null,
        controls: document.querySelector('[data-voice-mode-controls]') !== null,
        words: /Voice mode ended[^\n]*/u.exec(document.body.innerText)?.[0] ?? 'NO SENTENCE',
      }));
      await shot(page, `other-ferret-${size.name}`);
      const sound = await soundLog(page, at);
      await page.goBack();
      await sleep(3000);
      const back = await page.evaluate(() => document.querySelector('[data-voice-mode-controls]') !== null);
      return `${JSON.stringify(there)} sound ${sound} | voice mode on after going back: ${back}`;
    },
  },
  {
    // The overlay: an agenda item over the chat in a call: the bar is in sight, End works, the sound stops at once.
    name: 'item-over-call',
    run: async (page, size) => {
      await startCall(page, size);
      reply(LONG);
      if ((await untilSound(page, true, 30_000)) === undefined) return 'NO SOUND';
      const href = `/d/${encodeURIComponent(world.daemonId)}/agenda/${TALK_FERRET}/${agendaId}`;
      await page.evaluate(
        ([to]) => {
          const a = document.createElement('a');
          a.href = to as string;
          a.id = 'walk-link';
          a.textContent = 'x';
          a.style.cssText = 'position:fixed;top:90px;left:10px;z-index:99999;padding:14px;background:#fff';
          document.body.appendChild(a);
        },
        [href],
      );
      await press(page, size, '#walk-link');
      await sleep(1500);
      await page.evaluate(() => document.querySelector('#walk-link')?.remove());
      const over = await page.evaluate(() => document.querySelector('[data-overlay-screen]')?.getAttribute('data-overlay-screen') ?? 'NO OVERLAY');
      const state = `overlay=${over} bar=${await pressable(page, '[data-call-bar]')} mute=${await pressable(page, '[data-call-bar-mute]')} end=${await pressable(page, '[data-call-bar-end]')} sounding=${await sounding(page)}`;
      await shot(page, `item-over-call-${size.name}`);
      // The long item, scrolled to its middle: its X and its message box stay in sight and are what a finger hits.
      const middle = await page.evaluate(() => {
        const root = document.querySelector('[data-overlay-screen]');
        if (root === null) return 'no overlay';
        const scrollers = [...root.querySelectorAll('*')].filter(e => e.scrollHeight > e.clientHeight + 40 && /auto|scroll/u.test(getComputedStyle(e).overflowY));
        for (const e of scrollers) e.scrollTop = (e.scrollHeight - e.clientHeight) / 2;
        const hit = (el: Element | null | undefined): string => {
          if (el === null || el === undefined) return 'absent';
          const r = el.getBoundingClientRect();
          const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
          return top !== null && (el === top || el.contains(top)) && r.bottom <= innerHeight ? 'yes' : `no (top ${Math.round(r.top)}, bottom ${Math.round(r.bottom)} of ${innerHeight})`;
        };
        const x = [...root.querySelectorAll('button')].filter(b => /close/iu.test(b.getAttribute('aria-label') ?? '') && b.getBoundingClientRect().width > 0 && !b.className.includes('scrim'));
        const box = root.querySelector('[data-live-editor], textarea');
        return `scrolled ${scrollers.map(e => Math.round(e.scrollTop)).join(',')} X count ${x.length} ${x.map(hit).join('/')} box ${hit(box)} naming card ${/Name this machine/u.test(document.body.innerText)}`;
      });
      await shot(page, `item-long-middle-${size.name}`);
      if (!(await sounding(page))) reply(LONG);
      await untilSound(page, true, 30_000);
      const at = Date.now();
      let pressed = 'yes';
      try {
        await press(page, size, '[data-call-bar-end]');
      } catch (error) {
        pressed = `NO: ${String(error).slice(0, 160).replace(/\n/gu, ' ')}`;
      }
      await sleep(4000);
      const sound = await soundLog(page, at);
      await shot(page, `item-after-end-${size.name}`);
      // The bar's name goes back to the chat, with words in the item's box.
      await startCall(page, size);
      await page.evaluate(
        ([to]) => {
          const a = document.createElement('a');
          a.href = to as string;
          a.id = 'walk-link';
          a.textContent = 'x';
          a.style.cssText = 'position:fixed;top:90px;left:10px;z-index:99999;padding:14px;background:#fff';
          document.body.appendChild(a);
        },
        [href],
      );
      await press(page, size, '#walk-link');
      await sleep(1500);
      await page.evaluate(() => document.querySelector('#walk-link')?.remove());
      const box = page.locator('[data-overlay-screen] [data-live-editor], [data-overlay-screen] textarea').first();
      const typed = await box
        .click({ timeout: 5000 })
        .then(async () => {
          await page.keyboard.type('a few words');
          return 'typed';
        })
        .catch(() => 'no box');
      let back = 'pressed';
      try {
        await press(page, size, '[data-call-bar-back]');
      } catch (error) {
        back = `NO: ${String(error).slice(0, 120).replace(/\n/gu, ' ')}`;
      }
      await sleep(2000);
      const after = await page.evaluate(() => ({
        overlay: document.querySelector('[data-overlay-screen]') !== null,
        controls: document.querySelector('[data-voice-mode-controls]') !== null,
        bar: document.querySelector('[data-call-bar]') !== null,
        path: location.pathname.split('/').slice(3).join('/'),
      }));
      await shot(page, `item-back-${size.name}`);
      return `${state} | middle: ${middle} | End pressed: ${pressed}; sound after End ${sound === '' ? '(none changed)' : sound}, sounding now ${await sounding(page)} | Back: ${typed}, ${back} ${JSON.stringify(after)}`;
    },
  },
  {
    // HOW STRICT "ONLY MY VOICE" IS (Loose, Normal, Strict), in a real call on the branch that adds it: the lock is ON at Normal, the clip
    // enrolls as the caller, Strict is chosen from the lock's own menu DURING the call, the clip is said again, the page is loaded anew
    // and the second call's start record carries the choice. One fact per line, PASS or FAIL. NOT PROVEN is what the machine cannot tell
    // on this sha: its log names no level (`SpeakerGate.setLevel` says nothing, and a turn's `voice.stream.speaker` line carries no word
    // of it), so which bars judged a turn is left to the code and said so here.
    //
    // WHAT ONE VOICE CAN SHOW. The clip is ONE voice: this step shows that the level ARRIVES at the machine and that the lock goes on
    // judging with it, never that Strict tells people apart better (that was replayed on recordings, not measured here). Two honest
    // signals stand in for the missing line: (a) what the page SEALED for the machine (`TAP`: the start record and the level frame);
    // (b) the machine's own stream, from its log: a text frame it does not know ends the stream with 4400 the moment it arrives, so a
    // stream that took the level frame and went on judging has taken it as one it knows. The same for a start record: one the machine
    // refuses ends the stream with 4400 BEFORE `voice.stream.start`, so a second stream that began has accepted the record the page sealed.
    name: 'call-level',
    run: async (page, size) => {
      const home = world.daemon.home;
      const KEY = 'fy:voice:live-settings';
      /** The facts as they are known, each said on its own line; the return sums them. */
      const verdicts: string[] = [];
      const fact = (ok: boolean | undefined, text: string): void => {
        const verdict = ok === undefined ? 'NOT PROVEN' : ok ? 'PASS' : 'FAIL';
        verdicts.push(verdict);
        say(`level|${size.name}|${verdict}|${verdicts.length} ${text}`);
      };
      try {
        type Fields = Record<string, string | number | boolean>;
        type Line = { readonly message?: string; readonly fields?: Fields };
        type Mark = {
          readonly kind: string;
          readonly name: string;
          readonly level: string | null;
          readonly wordShown: boolean;
          readonly free: string;
        };
        /** The machine's voice lines since the step began, oldest first. */
        const machine = async (): Promise<Line[]> =>
          (await readFile(join(home, 'logs', 'fyd.log'), 'utf8').catch(() => ''))
            .split('\n')
            .flatMap(line => {
              try {
                const parsed = JSON.parse(line) as Line;
                return /^voice\./u.test(parsed.message ?? '') ? [parsed] : [];
              } catch {
                return [];
              }
            });
        const logFrom = (await machine()).length;
        const since = async (): Promise<Line[]> => (await machine()).slice(logFrom);
        const streams = (lines: Line[]): string[] =>
          lines.flatMap(line => (line.message === 'voice.stream.start' ? [String(line.fields?.stream)] : []));
        const codes = (lines: Line[], ids: readonly string[]): number[] =>
          lines.flatMap(line =>
            line.message === 'voice.stream.end' && ids.includes(String(line.fields?.stream))
              ? [Number(line.fields?.code)]
              : [],
          );
        /** The lock's own lines of these streams as the machine wrote them (numbers and fixed words: it logs no word said). */
        const lockSaid = (lines: Line[], ids: readonly string[]): string[] =>
          lines.flatMap(line => {
            const { stream: owner, ...rest } = line.fields ?? {};
            return line.message === 'voice.stream.speaker' && ids.includes(String(owner))
              ? [Object.entries(rest)
                  .map(([key, value]) => `${key} ${String(value)}`)
                  .join(' ')]
              : [];
          });
        /** The machine's lines that name a level (there are none on a sha whose log does not say it). */
        const named = (lines: Line[]): string[] =>
          lines.flatMap(line =>
            Object.entries(line.fields ?? {})
              .filter(([, value]) => ['loose', 'normal', 'strict'].includes(String(value)))
              .map(([key, value]) => `${(line.message ?? '').replace(/^voice\.stream\./u, '')}: ${key} ${String(value)}`),
          );
        /** The lock's mark: its kind, its name (what the lock button reads), the level it shows, and whether a finger reaches it. */
        const markNow = (): Promise<Mark | undefined> =>
          page.evaluate(() => {
            const button = document.querySelector<HTMLButtonElement>('.fy-speaker-mark__button');
            if (button === null) return undefined;
            const box = button.getBoundingClientRect();
            const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
            const word = button.querySelector<HTMLElement>('.fy-speaker-mark__word');
            return {
              kind: button.closest('[data-speaker-mark]')?.getAttribute('data-speaker-mark') ?? '?',
              name: button.getAttribute('aria-label') ?? '(no name)',
              level: button.getAttribute('data-speaker-level'),
              wordShown: word !== null && word.getBoundingClientRect().width > 0,
              free:
                top !== null && (button === top || button.contains(top))
                  ? 'yes'
                  : `covered by ${String(top?.className).slice(0, 40)}`,
            };
          });
        const waitMark = async (ms: number): Promise<Mark | undefined> => {
          const until = Date.now() + ms;
          let mark: Mark | undefined;
          while (Date.now() < until && mark === undefined) {
            mark = await markNow().catch(() => undefined);
            if (mark === undefined) await sleep(500);
          }
          return mark;
        };
        /** Says the clip until the lock is locked: its first seconds are learned, and with one voice the clip IS the caller. */
        const sayUntilLocked = async (most: number): Promise<{ readonly said: number; readonly mark: Mark | undefined }> => {
          let said = 0;
          let mark = await markNow().catch(() => undefined);
          while (said < most && !(mark?.name.startsWith('Voice lock:') ?? false)) {
            await page.evaluate(() => (window as unknown as { __say: () => Promise<void> }).__say());
            const at = Date.now();
            said += 1;
            const until = at + 20_000;
            while (Date.now() < until && !(mark?.name.startsWith('Voice lock:') ?? false)) {
              await sleep(500);
              mark = await markNow().catch(() => undefined);
            }
            say(
              `level|${size.name}|enrol|clip ${said}: ${((Date.now() - at) / 1000).toFixed(1)} s later the mark is ${mark?.kind ?? 'not drawn'} "${mark?.name ?? ''}"`,
            );
          }
          return { said, mark };
        };
        const tap = async (): Promise<{ readonly items: Sent[]; readonly sealed: number }> =>
          await page.evaluate(() => {
            const w = window as unknown as { __walkSent?: Sent[]; __walkSealed?: number };
            return { items: w.__walkSent ?? [], sealed: w.__walkSealed ?? 0 };
          });
        const stored = (): Promise<{ lockToMyVoice?: unknown; lockLevel?: unknown }> =>
          page.evaluate(key => {
            try {
              return JSON.parse(localStorage.getItem(key) ?? 'null') as { lockToMyVoice?: unknown; lockLevel?: unknown };
            } catch {
              return {};
            }
          }, KEY);
        const startText = (one: Sent): string =>
          `speaker ${String(one.speaker)}, speakerLevel ${String(one.speakerLevel)}, reply ${String(one.reply)}`;
        const how = size.touch ? 'a tap' : 'a click';
        const short = (error: unknown): string => String(error).slice(0, 120).replace(/\n/gu, ' ');
        /** Ends the call as the person does (Stop), and waits for the machine to log how these streams ended. */
        const hangUp = async (ids: readonly string[]): Promise<string> => {
          try {
            await press(page, size, '[data-voice-mode-start]');
          } catch (error) {
            return `Stop NOT pressed: ${short(error)}`;
          }
          const button = page.locator('[data-voice-mode-start]').first();
          for (let i = 0; i < 30 && (await button.getAttribute('aria-label').catch(() => null)) !== 'Start voice mode'; i += 1)
            await sleep(500);
          const until = Date.now() + 10_000;
          while (Date.now() < until && (await codes(await since(), ids)).length === 0) await sleep(500);
          return 'Stop pressed';
        };

        // ── 1. THE FIRST CALL: the lock on, at Normal. ──
        await page.addInitScript({ content: TAP });
        // "Only my voice" ON through the real Settings switch (Settings › Voice mode), as a person does; the call then starts from the chat.
        await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/settings/voice/voice-mode`);
        const lockSwitch = page.locator('[data-setting-id="voice-mode-speaker-lock"] [role="switch"]').first();
        await lockSwitch.waitFor({ timeout: 90_000 });
        if ((await lockSwitch.getAttribute('aria-checked')) !== 'true') await press(page, size, '[data-setting-id="voice-mode-speaker-lock"] [role="switch"]');
        await sleep(800);
        say(`level|${size.name}|debug|settings switch now ${String(await lockSwitch.getAttribute('aria-checked'))}; stored ${JSON.stringify(await stored())}`);
        await startCall(page, size);
        let seen = await tap();
        say(`level|${size.name}|debug|stored ${JSON.stringify(await stored())} keys ${await page.evaluate(() => JSON.stringify(Object.keys(localStorage)))} url ${page.url()} sealed ${seen.sealed} sent ${JSON.stringify(seen.items).slice(0, 300)}`);
        const starts1 = seen.items.filter(one => one.kind === 'start');
        const atNormal = (one: Sent): boolean => one.speaker === 'on' && one.speakerLevel === '(absent)';
        fact(
          seen.sealed === 0 ? undefined : starts1.length > 0 && starts1.every(atNormal),
          `call 1's start record, as the page sealed it for the machine: ${starts1.map(startText).join(' ; ') || `none read (${seen.sealed} record(s) sealed in the page in all)`}`,
        );
        const call1 = streams(await since());
        const stream1 = call1.join(',') || '(no stream)';
        const learning = await waitMark(60_000);
        fact(
          learning !== undefined,
          `the lock runs in call 1 (stream ${stream1}): its mark says "${learning?.name ?? 'no mark in 60 s'}"${learning === undefined ? '' : `; a finger reaches it: ${learning.free}`}`,
        );
        if (learning === undefined)
          throw new Error(`the lock drew no mark in call 1; the machine's lines: ${lockSaid(await since(), call1).slice(0, 2).join(' | ') || 'none'}`);
        await sleep(1500);
        const rowsBefore = (await personLines()).length;
        const enrol = await sayUntilLocked(4);
        fact(
          enrol.mark?.name === 'Voice lock: Normal',
          `one voice, the clip: it enrolled as the caller, and the lock is locked after the clip was said ${enrol.said === 1 ? 'once' : `${enrol.said} times`}; the mark reads "${enrol.mark?.name ?? enrol.mark?.kind ?? 'no mark'}"; the machine: ${lockSaid(await since(), call1).slice(-2).join(' | ').slice(0, 200) || 'no line'}`,
        );
        // The words of those clips are with the ferret, and the chat is quiet, before the menu opens.
        for (let i = 0; i < 60 && (await personLines()).length < rowsBefore + enrol.said; i += 1) await sleep(500);
        await sleep(3000);

        // ── 2. THE LOCK'S OWN MENU, during the call. ──
        const MENU = '[role="menu"][aria-label="How strict"]';
        const ROW = `${MENU} [role="menuitemcheckbox"]`;
        const strictRow = `${ROW}[data-menu-key="strict"]`;
        let opened = 'yes';
        try {
          await press(page, size, '.fy-speaker-mark__button');
        } catch (error) {
          opened = `NO: ${short(error)}`;
        }
        await page.locator(MENU).first().waitFor({ state: 'visible', timeout: 10_000 }).catch(() => undefined);
        const rows = await page
          .locator(ROW)
          .evaluateAll(all => all.map(row => `${String(row.getAttribute('data-menu-key'))}=${String(row.getAttribute('aria-checked'))}`))
          .catch(() => [] as string[]);
        const heading = ((await page.locator(`${MENU} [data-menu-heading]`).first().textContent().catch(() => '')) ?? '').trim();
        await shot(page, `level-menu-${size.name}`, 78);
        fact(
          opened === 'yes' && rows.join(' ') === 'loose=false normal=true strict=false',
          `the lock's menu opens from the mark by ${how} (${opened}): ${rows.length} rows, ${rows.join(' ')}, heading "${heading}"; the Strict row can be pressed: ${await pressable(page, strictRow)}`,
        );
        let chose = 'yes';
        try {
          await press(page, size, strictRow);
        } catch (error) {
          chose = `NO: ${short(error)}`;
        }
        fact(chose === 'yes', `Strict chosen from the menu DURING the call by ${how} on its row: ${chose}`);
        if (chose !== 'yes')
          // Read on all the same, with the page's own press made by a script (said in the fact above).
          await page.locator(strictRow).first().evaluate(element => (element as HTMLElement).click()).catch(() => undefined);
        await sleep(1500);
        await shot(page, `level-strict-${size.name}`, 78);
        const strict = await markNow().catch(() => undefined);
        const record1 = await stored();
        fact(
          strict?.name === 'Voice lock: Strict' && strict?.level === 'strict' && (await page.locator(MENU).count()) === 0,
          `after the choice: the menu is closed, the mark reads "${strict?.name ?? 'no mark'}" (data-speaker-level ${strict?.level ?? '-'}); the word beside the icon is ${strict?.wordShown === true ? 'shown' : 'hidden (under 440 px the lock is the icon alone)'}; stored: lockToMyVoice ${String(record1.lockToMyVoice)}, lockLevel ${String(record1.lockLevel)}`,
        );
        seen = await tap();
        const frames1 = seen.items.filter(one => one.kind === 'level');
        const judgedBefore = lockSaid(await since(), call1).length;
        // A page that sealed no record at all is a build where the tap sees nothing: the wire is not read on it.
        const blind = seen.sealed === 0;
        fact(
          blind ? undefined : frames1.length === 1 && frames1[0]?.level === 'strict',
          `the page sealed ${frames1.length} level frame(s) for the machine, during the call${blind ? ` (${seen.sealed} record(s) sealed in all)` : ''}: ${frames1.map(one => JSON.stringify({ t: 'level', level: one.level })).join(' ') || 'none'}`,
        );

        // ── 3. THE CLIP AGAIN, now at Strict: what the machine did with it. ──
        const before = (await personLines()).length;
        const saidAt = Date.now();
        await page.evaluate(() => (window as unknown as { __say: () => Promise<void> }).__say());
        let got: string[] = [];
        let arrived = 'not in 60 s';
        for (let i = 0; i < 60 && got.length === 0; i += 1) {
          await sleep(1000);
          got = (await personLines()).slice(before);
          if (got.length > 0) arrived = `after ${Math.round((Date.now() - saidAt) / 1000)} s`;
        }
        await sleep(3000);
        const afterFrame = lockSaid(await since(), call1).slice(judgedBefore);
        fact(
          got.length > 0 && afterFrame.some(line => / lock locked /u.test(line)),
          `the clip (still the caller's own voice) said once at Strict: ${got.length} message(s) reached the ferret, ${arrived}; the machine's lock lines after the frame: ${afterFrame.join(' | ').slice(0, 220) || 'none'}`,
        );
        const stop1 = await hangUp(call1);
        const codes1 = codes(await since(), call1);
        fact(
          blind ? undefined : codes1.length > 0 && !codes1.includes(4400) && afterFrame.length > 0,
          `the machine TOOK the level frame: call 1's stream(s) ${stream1} ended with ${stop1}, code ${codes1.join(',') || 'none logged'} (not 4400, the end a text frame it does not know brings), and judged ${afterFrame.length} line(s) after the frame (what came after it on the same stream reached the machine, so the frame did)`,
        );

        // ── 4. THE PAGE LOADED ANEW: the choice is kept, and the next call's start record carries it. ──
        await page.reload();
        await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 });
        await sleep(2500);
        const kept = await stored();
        fact(
          kept.lockToMyVoice === true && kept.lockLevel === 'strict',
          `after the page is loaded anew the stored choice is kept: lockToMyVoice ${String(kept.lockToMyVoice)}, lockLevel ${String(kept.lockLevel)}`,
        );
        await startCall(page, size);
        const second = await tap();
        const starts2 = second.items.filter(one => one.kind === 'start');
        const frames2 = second.items.filter(one => one.kind === 'level');
        const atStrict = (one: Sent): boolean => one.speaker === 'on' && one.speakerLevel === 'strict';
        fact(
          second.sealed === 0 ? undefined : starts2.length > 0 && starts2.every(atStrict) && frames2.length === 0,
          `call 2's start record, as the page sealed it: ${starts2.map(startText).join(' ; ') || `none read (${second.sealed} record(s) sealed in the page in all)`}; level frames at the start of call 2: ${frames2.length} (the record itself carries the level)`,
        );
        const call2 = streams(await since()).slice(call1.length);
        fact(
          second.sealed === 0 ? undefined : call2.length > 0 && !codes(await since(), call2).includes(4400) && (await page.locator('[data-voice-mode-controls]').count()) === 1,
          `the machine ACCEPTED that record: call 2 began as stream(s) ${call2.join(',') || 'no stream'} (voice.stream.start is written only after the start record is taken; one refused ends the stream with 4400 first) and it was not ended by 4400`,
        );
        await waitMark(60_000);
        const again = await sayUntilLocked(4);
        await shot(page, `level-call2-${size.name}`, 78);
        fact(
          again.mark?.name === 'Voice lock: Strict',
          `call 2's lock reads "${again.mark?.name ?? again.mark?.kind ?? 'no mark'}" once locked (the clip was said ${again.said === 1 ? 'once' : `${again.said} times`}); the machine: ${lockSaid(await since(), call2).slice(-2).join(' | ').slice(0, 200) || 'no line'}`,
        );
        const stop2 = await hangUp(call2);

        // ── 5. WHAT THE MACHINE SAYS OF THE LEVEL ITSELF (both calls), and the evidence. ──
        const names = named(await since());
        fact(
          names.length === 0
            ? undefined
            : lockSaid(await since(), [...call1, ...call2]).some(line => /^turn \d+ .*level strict/u.test(line)) && names.some(line => /level strict/u.test(line)),
          names.length === 0
            ? 'judged AT STRICT is not in this sha\'s machine log: no voice line names the level, so the lines above would read the same at Normal; by the code the frame sets the lock\'s bars (SpeakerGate.setLevel) and the next turn is judged with them'
            : `the machine's log names the level: ${names.slice(-3).join(' | ')}`,
        );
        say(`level|${size.name}|log|${stop2}; streams ${stream1} then ${call2.join(',')}; codes so far ${JSON.stringify(codes(await since(), [...call1, ...call2]))}`);
        if (SHOTS !== '') {
          Bun.spawnSync(['sh', '-c', `mkdir -p "${SHOTS}/evidence" && cp "${home}/logs/fyd.log" "${SHOTS}/evidence/fyd.log"`]);
          await Bun.write(
            `${SHOTS}/evidence/level-sent.json`,
            JSON.stringify({ size: size.name, sealed: [seen.sealed, second.sealed], call1: [...starts1, ...frames1], call2: second.items }, null, 2),
          ).catch(() => undefined);
        }
      } catch (failure) {
        fact(false, `the step stopped: ${String(failure).slice(0, 220).replace(/\n/gu, ' ')}`);
      }
      const count = (verdict: string): number => verdicts.filter(each => each === verdict).length;
      const failed = verdicts.flatMap((verdict, at) => (verdict === 'FAIL' ? [at + 1] : []));
      return `${verdicts.length} facts: ${count('PASS')} PASS, ${count('FAIL')} FAIL${failed.length > 0 ? ` (fact ${failed.join(', ')})` : ''}${count('NOT PROVEN') > 0 ? `, ${count('NOT PROVEN')} not proven from the machine` : ''}`;
    },
  },
  {
    // A CALL WITH NOTHING STORED (the person never touched "Only my voice" or any voice choice): it starts as it always did.
    name: 'call-default',
    run: async (page, size) => {
      const lines: string[] = [];
      const fact = (ok: boolean, text: string): void => {
        lines.push(ok ? 'PASS' : 'FAIL');
        say(`default|${size.name}|${ok ? 'PASS' : 'FAIL'}|${lines.length} ${text}`);
      };
      await page.addInitScript({ content: TAP });
      await startCall(page, size);
      await sleep(3000);
      const seen = await page.evaluate(() => {
        const w = window as unknown as { __walkSent?: Sent[]; __walkSealed?: number };
        return { items: w.__walkSent ?? [], sealed: w.__walkSealed ?? 0 };
      });
      const stored = await page.evaluate(() => localStorage.getItem('fy:voice:live-settings'));
      const starts = seen.items.filter(one => one.kind === 'start');
      fact(stored === null, `nothing is stored for the voice settings before the call (seen ${String(stored)})`);
      fact(
        starts.length > 0 && starts.every(one => one.speaker === 'off' && one.speakerLevel === '(absent)' && one.style === 'quick'),
        `the start record as the page sealed it: ${starts.map(one => `speaker ${String(one.speaker)}, speakerLevel ${String(one.speakerLevel)}, style ${String(one.style)}, reply ${String(one.reply)}`).join(' ; ') || `none read (${seen.sealed} sealed)`}`,
      );
      fact((await page.locator('[data-speaker-mark]').count()) === 0, 'no lock mark is drawn (the lock is off)');
      const title = (await page.locator('[data-voice-mode-start]').first().getAttribute('title')) ?? '';
      fact(/Listening|Working/u.test(title), `the call is on (key title "${title}")`);
      await press(page, size, '[data-voice-mode-start]').catch(() => undefined);
      say(`default|${size.name}|summary|${lines.filter(v => v === 'PASS').length} PASS, ${lines.filter(v => v === 'FAIL').length} FAIL`);
      return `default ${lines.join(',')}`;
    },
  },
  {
    // A CALL FROM AN AGENDA ITEM'S OWN BOX (nella's case), as designed (samantha): the key is in an item's box ONLY when the item lies over ITS OWN
    // ferret's chat, so the chat is loaded first and the item is opened INSIDE the app (a link press), never by its address. One sentence said
    // in the call is a message in the CHAT; the item's own box is not sent; words typed in it before the call still stand there after it.
    name: 'item-call',
    run: async (page, size) => {
      const results: string[] = [];
      const fact = (ok: boolean | undefined, text: string): void => {
        const verdict = ok === undefined ? 'NOT PROVEN' : ok ? 'PASS' : 'FAIL';
        results.push(verdict);
        say(`item|${size.name}|${verdict}|${results.length} ${text}`);
      };
      const log = async (): Promise<string[]> =>
        (await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8').catch(() => ''))
          .split('\n')
          .flatMap(line => {
            try {
              const parsed = JSON.parse(line) as { message?: string; fields?: Record<string, unknown> };
              return parsed.message === 'voice.stream.start' || parsed.message === 'voice.stream.end'
                ? [`${parsed.message} ${String(parsed.fields?.stream)} ${String(parsed.fields?.code ?? '')}`]
                : [];
            } catch {
              return [];
            }
          });
      const from = (await log()).length;
      const starts = async (since = from): Promise<string[]> => (await log()).slice(since).filter(line => line.startsWith('voice.stream.start'));
      const ends = async (since = from): Promise<string[]> => (await log()).slice(since).filter(line => line.startsWith('voice.stream.end'));
      const href = `/d/${encodeURIComponent(world.daemonId)}/agenda/${TALK_FERRET}/${agendaId}`;
      const itemKey = '[data-overlay-screen] [data-voice-mode-start]';
      const itemBox = '[data-overlay-screen] [data-live-editor], [data-overlay-screen] textarea';
      const titleOf = async (selector: string): Promise<string> => (await page.locator(selector).first().getAttribute('title').catch(() => null)) ?? '';
      /** Opens the item INSIDE the app: a link pressed on the page, so the chat stays under it. */
      const openInApp = async (): Promise<void> => {
        await page.evaluate(
          ([to]) => {
            const a = document.createElement('a');
            a.href = to as string;
            a.id = 'walk-link';
            a.textContent = 'x';
            a.style.cssText = 'position:fixed;top:90px;left:10px;z-index:99999;padding:14px;background:#fff';
            document.body.appendChild(a);
          },
          [href],
        );
        await press(page, size, '#walk-link');
        await sleep(2500);
        await page.evaluate(() => document.querySelector('#walk-link')?.remove());
      };
      const closeItem = async (): Promise<string> => {
        try {
          const probe = await page.evaluate(() => {
            const x = document.querySelector('[data-overlay-screen] [data-ask-close]');
            if (x === null) return 'no [data-ask-close] in the overlay';
            const r = x.getBoundingClientRect();
            const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            const buttons = [...document.querySelectorAll('[data-overlay-screen] button')].map(b => `${b.getAttribute('aria-label') ?? b.textContent?.slice(0, 12) ?? '?'}`).slice(0, 12).join('|');
            return `X box ${Math.round(r.left)},${Math.round(r.top)} ${Math.round(r.width)}x${Math.round(r.height)}; at its middle: ${top === null ? 'nothing' : `${top.tagName} ${top === x || x.contains(top) ? '(the X itself)' : `NOT the X: ${top.className}`}`}; overlay buttons: ${buttons}`;
          });
          say(`item|${size.name}|debug|${probe}`);
          await press(page, size, '[data-overlay-screen] [data-ask-close]');
          await sleep(2000);
          return 'pressed';
        } catch (error) {
          return `NO: ${String(error).slice(0, 120).replace(/\n/gu, ' ')}`;
        }
      };
      const hangUp = async (): Promise<string> => {
        try {
          if ((await page.locator('[data-call-bar-end]').count()) > 0) await press(page, size, '[data-call-bar-end]');
          else await press(page, size, '[data-voice-mode-start]');
          await sleep(5000);
          return 'Stop pressed';
        } catch (error) {
          return `Stop NOT pressed: ${String(error).slice(0, 120).replace(/\n/gu, ' ')}`;
        }
      };
      try {
        // ── 0. BY ITS ADDRESS: no chat under the item, so no call key (right so). ──
        await page.goto(`${world.siteOrigin}${href}`);
        await page.locator('[data-overlay-screen]').first().waitFor({ timeout: 90_000 });
        await sleep(2000);
        fact((await page.locator(itemKey).count()) === 0, `the item opened by its address has no call key (by design: no chat of its own ferret under it; seen ${await page.locator(itemKey).count()})`);

        // ── 1. IN THE APP: the ferret's chat first, then the item over it. ──
        await page.goto(chatUrl(world));
        await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 });
        await sleep(2500);
        await openInApp();
        const key = await page.locator(itemKey).count();
        fact(key === 1, `the item opened inside the app over its own ferret's chat has the call key in its box (seen ${key}; key title "${await titleOf(itemKey)}")`);
        await shot(page, `item-call-open-${size.name}`);
        if (key !== 1) return 'no call key in the item over its chat';
        // Two words in the item's own box, before the call; they must stand there after it, unsent.
        await page.locator(itemBox).first().click({ timeout: 5000 });
        await page.keyboard.type('two words');
        const before = (await personLines()).length;
        await press(page, size, itemKey);
        await page.waitForFunction(
          () => /Listening|Working/u.test(document.querySelector('[data-call-bar]')?.textContent ?? document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '') || document.querySelector('[data-call-bar-end]') !== null,
          null,
          { timeout: 200_000, polling: 250 },
        );
        await sleep(2500);
        const afterPress = {
          keyInBox: await page.locator(itemKey).count(),
          mute: await page.locator('[data-call-bar-mute]').count(),
          end: await page.locator('[data-call-bar-end]').count(),
        };
        fact(
          afterPress.keyInBox === 0 && afterPress.end === 1,
          `after the press: ONE call, the key leaves the item's box (${afterPress.keyInBox}), Mute (${afterPress.mute}) and End (${afterPress.end}) stand in the call bar over the item; streams started ${(await starts()).length}`,
        );
        await shot(page, `item-call-on-${size.name}`);
        await page.evaluate(() => (window as unknown as { __say: () => Promise<void> }).__say());
        let got = 0;
        for (let i = 0; i < 60 && got === 0; i += 1) {
          await sleep(1000);
          got = (await personLines()).length - before;
        }
        const lines = (await personLines()).slice(before);
        fact(got === 1, `one sentence said in the call is ONE message in the chat (${got}); it is not the two typed words: ${String(lines.some(line => /two words/u.test(line)))}`);

        // ── 2. CLOSE THE ITEM: the call goes on, still ONE stream; the sentence is in the chat. ──
        const closed = await closeItem();
        const overlayGone = (await page.locator('[data-overlay-screen]').count()) === 0;
        await shot(page, `item-call-closed-${size.name}`);
        const s1 = await starts();
        const e1 = await ends();
        fact(closed === 'pressed' && overlayGone && s1.length === 1 && e1.length === 0, `the item closed (${closed}; overlay gone ${String(overlayGone)}); the call goes on: streams started ${s1.length}, ended ${e1.length}`);

        // ── 3. HANG UP, then the item again: the two typed words still stand there, unsent. ──
        const hung = await hangUp();
        fact(hung === 'Stop pressed' && (await ends()).length >= 1, `hang up: ${hung}; streams ended ${(await ends()).length}`);
        const afterLines = (await personLines()).slice(before);
        await openInApp();
        const standing = await page.locator(itemBox).first().evaluate(el => (el as HTMLTextAreaElement).value ?? el.textContent ?? '').catch(() => '(no box)');
        fact(/two words/u.test(String(standing)) && !afterLines.some(line => /two words/u.test(line)), `the two typed words still stand in the item's box after the call (box says "${String(standing).slice(0, 60)}") and were never sent (${afterLines.length} message(s) since)`);
        await shot(page, `item-call-after-${size.name}`);
        await closeItem();

        // ── 4. THE REVERSE: call on in the chat, open the item over it INSIDE the app, still ONE stream. ──
        const mark = (await log()).length;
        await startCall(page, size);
        await sleep(1500);
        await openInApp();
        const overItem = (await page.locator('[data-overlay-screen]').count()) > 0;
        const s2 = await starts(mark);
        const e2 = await ends(mark);
        await shot(page, `item-call-reverse-${size.name}`);
        fact(
          overItem && s2.length === 1 && e2.length === 0,
          `the call was on in the chat and the item opened over it inside the app (overlay ${String(overItem)}): streams started ${s2.length}, ended ${e2.length}; the item's call key (${await page.locator(itemKey).count()}); call bar End (${await page.locator('[data-call-bar-end]').count()})`,
        );
        await hangUp();
      } catch (error) {
        fact(false, `the step stopped: ${String(error).slice(0, 200).replace(/\n/gu, ' ')}`);
        await shot(page, `item-call-stopped-${size.name}`).catch(() => undefined);
      }
      say(`item|${size.name}|summary|${results.filter(v => v === 'PASS').length} PASS, ${results.filter(v => v === 'FAIL').length} FAIL`);
      return `item-call ${results.join(',')}`;
    },
  },
];

describe.skipIf(MODELS === '' || DAEMON === '')('voice walk', () => {
  beforeAll(async () => {
    if (SHOTS !== '') await mkdir(SHOTS, { recursive: true });
    world = await startWorld({ seed: 13, talk: true, board: false, voiceModels: MODELS, daemonBinary: DAEMON });
    const raised = await (world.adminCall as unknown as Call)(
      'POST',
      `/v1/ferrets/${TALK_FERRET}/agenda`,
      {
        action: 'add',
        title: 'Which day for the picnic',
        subject: 'Which day for the picnic',
        why: 'Made-up words for a picture.',
        premise: 'The family trip is almost planned.',
        context: Array.from({ length: 24 }, (_, n) => `Point ${n + 1}: the basket, the blanket and the lemonade are packed, and the train leaves at nine from the small station behind the park.`).join('\n\n'),
        howToResolve: 'Pick one.',
        ask: { kind: 'multiple-choice', options: [{ label: 'Saturday' }, { label: 'Sunday' }] },
      },
      TALK_FERRET,
    );
    agendaId = (JSON.parse(raised.text) as { items?: { id: string }[] }).items?.[0]?.id ?? '';
    const other = await (world.adminCall as unknown as Call)(
      'POST',
      `/v1/ferrets/${ANSWER_FERRET}/agenda`,
      {
        action: 'add',
        title: 'Colour for the garden door',
        subject: 'Colour for the garden door',
        why: 'Made-up words for a picture.',
        premise: 'The door is old.',
        context: 'Nothing else waits on it.',
        howToResolve: 'Pick one.',
        ask: { kind: 'multiple-choice', options: [{ label: 'Green' }, { label: 'Blue' }] },
      },
      ANSWER_FERRET,
    );
    otherId = (JSON.parse(other.text) as { items?: { id: string; subject?: string }[] }).items?.find(item => item.subject === 'Colour for the garden door')?.id ?? '';
    say(`setup|agenda ${raised.status} ${agendaId}, of another ferret ${other.status} ${otherId}`);
    browser = await chromium.launch({
      executablePath: Bun.which('google-chrome') ?? Bun.which('chromium') ?? undefined,
      headless: true,
      args: [
        '--proxy-server=socks5://127.0.0.1:9',
        '--proxy-bypass-list=127.0.0.1;localhost',
        '--host-resolver-rules=MAP *.workers.dev 127.0.0.1, MAP *.trycloudflare.com 127.0.0.1',
        '--use-fake-device-for-media-stream',
        '--use-fake-ui-for-media-stream',
        '--autoplay-policy=no-user-gesture-required',
      ],
    });
  });
  afterAll(async () => {
    const log = await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8').catch(() => '');
    for (const word of ['voice.reply.ready', 'voice.engine.ready', 'native_unavailable'])
      say(`log|${word}|${log.split('\n').filter(line => line.includes(word)).slice(0, 2).join(' ').slice(0, 600)}`);
    await browser?.close();
    await world?.stop();
  });
  for (const size of widths.filter(each => process.env.WALK_SIZE === undefined || each.name === process.env.WALK_SIZE))
    test(`steps at ${size.name}`, async () => {
      const { context, page, problems } = await newPage(size);
      for (const step of steps) {
        if (ONLY.length > 0 && !ONLY.includes(step.name)) continue;
        try {
          const result = await step.run(page, size);
          const second = await page.evaluate(() => (window as unknown as { __browserVoice: number }).__browserVoice);
          say(`${step.name}|${size.name}|${result} | browser voice used ${second}`);
        } catch (failure) {
          await shot(page, `ERROR-${step.name}-${size.name}`);
          const seen = await page.evaluate(() => document.body.innerText.slice(0, 300)).catch(() => '');
          say(`${step.name}|${size.name}|ERROR|${String(failure).slice(0, 250).replace(/\n/gu, ' ')}|ON SCREEN ${seen.replace(/\n/gu, ' / ')}`);
        }
      }
      if (problems.length > 0) say(`page-errors|${size.name}|${JSON.stringify(problems).slice(0, 600)}`);
      await context.close();
    });
});
