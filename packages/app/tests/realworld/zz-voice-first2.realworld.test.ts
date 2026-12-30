/** THROWAWAY RIG (never merged): when does the page say "Listening", when does the microphone really deliver sound, and what arrives of a clip said N s after "Listening". */
import { afterAll, beforeAll, describe, setDefaultTimeout, test } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { chatUrl } from './bad-network/chat.ts';
import { startWorld, type World } from './bad-network/world.ts';
import { pageSettled } from '../support/browser/index.ts';

setDefaultTimeout(6_000_000);
const DAEMON = process.env.FY_VOICE_E2E_FYD ?? '';
const IDLE_FILE = process.env.RIG_IDLE_FILE ?? '';
const REPEATS = Number(process.env.RIG_REPEATS ?? '3');
const LIVE_FORMAT = 1;
const LABEL = process.env.RIG_LABEL ?? '?';
const CLIP = join(import.meta.dir, '../../../plugins/voice/tests/realworld/dev/speed-bench/clip-5s.wav');
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const say1 = (line: string): void => console.log(`FIRST|${LABEL}|${line}`);
const out = (line: string): void => { const m = /^SHOT (\S+) ([A-Za-z0-9+/=]+)$/u.exec(line); if (m === null) return say1(line); const parts = (m[2] ?? '').match(new RegExp('.{1,' + (process.env.RIG_CHUNK ?? '30000') + '}', 'gu')) ?? []; parts.forEach((p, i) => say1('SHOTP ' + m[1] + ' ' + (i + 1) + '/' + parts.length + ' ' + p)); };


const micScript = (b64: string): string => `
(() => {
  const ctx = new AudioContext({ sampleRate: 16000 });
  const dest = ctx.createMediaStreamDestination();
  const bytes = Uint8Array.from(atob(${JSON.stringify(b64)}), c => c.charCodeAt(0));
  const long = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1);
  const brief = long.slice(37600, 71680);
  const t = window.__t = { says: [] };
  const now = () => Math.round(performance.now());
  navigator.mediaDevices.getUserMedia = async () => {
    t.asked ??= now();
    // One question, answered once: every caller waits for the same answer, and after it the browser asks no more.
    await (window.__answer ??= new Promise(r => setTimeout(r, window.__micDelay ?? 0)).then(() => { window.__granted = true; }));
    t.granted ??= now();
    return dest.stream.clone();
  };
  const realQuery = navigator.permissions.query.bind(navigator.permissions);
  navigator.permissions.query = async d => d?.name === "microphone" ? { state: window.__granted || (window.__micDelay ?? 0) <= 200 ? "granted" : "prompt" } : realQuery(d);
  const real = BaseAudioContext.prototype.createScriptProcessor;
  BaseAudioContext.prototype.createScriptProcessor = function (...a) {
    const node = real.apply(this, a);
    node.addEventListener('audioprocess', () => { t.firstBlock ??= now(); });
    return node;
  };
  window.__say = pcm => {
    pcm = pcm === "short" ? brief : long;
    const buffer = ctx.createBuffer(1, pcm.length, 16000);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < pcm.length; i += 1) data[i] = pcm[i] / 32768;
    const source = ctx.createBufferSource();
    source.buffer = buffer; source.connect(dest); source.start();
    t.said = now();
  };
  window.__arm = after => { void ctx.resume(); window.__after = after; };
  const poll = setInterval(() => {
    const title = document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '';
    const last = t.says[t.says.length - 1];
    if (title !== '' && (!last || last[1] !== title)) t.says.push([now(), title]);
    if (window.__after !== undefined && t.listening === undefined && title.includes('Listening')) {
      t.listening = now();

    }
  }, 10);
})();`;

let world: World;
let browser: Browser;
const transcript = async (): Promise<string> => await readFile(world.talk?.transcript.file() as string, 'utf8').catch(() => '');
const usersIn = (raw: string): string[] =>
  raw.split('\n').flatMap(l => { try { const j = JSON.parse(l) as { type?: string; message?: { content?: unknown } }; if (j.type !== 'user') return []; const c = j.message?.content; return [typeof c === 'string' ? c : JSON.stringify(c)]; } catch { return []; } });
const logSince = async (since: number): Promise<string> =>
  (await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8').catch(() => '')).split('\n')
    .flatMap(l => { try { const j = JSON.parse(l) as { at: string; message: string; fields?: Record<string, unknown> }; if (!/^voice\./u.test(j.message) || Date.parse(j.at) < since) return []; const f = { ...j.fields }; delete f.stream; return [`+${((Date.parse(j.at) - since) / 1000).toFixed(1)} ${j.message.slice(6)} ${JSON.stringify(f).replace(/"/gu, '').slice(0, 120)}`]; } catch { return []; } })
    .slice(-14).join(' ¦ ');

describe.skipIf(DAEMON === '')('listening against the microphone', () => {
  let page: Page;
  beforeAll(async () => {
    world = await startWorld({ seed: 13, talk: true, board: false, daemonBinary: DAEMON });
    browser = await chromium.launch({
      executablePath: Bun.which('google-chrome') ?? Bun.which('chromium') ?? undefined,
      headless: true,
      args: ['--proxy-server=socks5://127.0.0.1:9', '--proxy-bypass-list=127.0.0.1;localhost', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
    });
    const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, serviceWorkers: 'allow', permissions: ['microphone'] });
    const wav = new Uint8Array(await readFile(CLIP));
    await context.addInitScript({ content: micScript(Buffer.from(wav.slice(Buffer.from(wav).indexOf('data') + 8)).toString('base64')) });
    await context.addInitScript({ content: `localStorage.setItem('fy:voice:live-settings', JSON.stringify({ format: ${LIVE_FORMAT}, lockToMyVoice: ${process.env.RIG_LOCK !== 'off'} }))` });
    if (process.env.RIG_DICTATE === '1') await context.addInitScript({ content: `Object.defineProperty(navigator, 'deviceMemory', { get: () => 0.5 })` });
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
    await page.waitForFunction(async () => (await navigator.serviceWorker.getRegistration())?.active != null, null, { timeout: 240_000, polling: 500 });
    out(`host=${hostname()} engine=${(await world.adminCall('GET', '/v1/voice/engine')).text.slice(0, 420)}`);
  });
  afterAll(async () => {
    await browser?.close();
    await world?.stop();
  });

  const button = () => page.locator('[data-voice-mode-start]:visible').first();
  const lines = async (since: number, what: RegExp): Promise<string[]> =>
    (await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8')).split('\n').flatMap(l => { try { const j = JSON.parse(l) as { at: string; message: string; fields?: unknown }; return Date.parse(j.at) >= since && what.test(j.message) ? [`+${((Date.parse(j.at) - since) / 1000).toFixed(1)}s ${j.message}`] : []; } catch { return []; } });
  const hostMb = async (): Promise<string> => { const t = await Bun.$`ps -eo rss,args`.nothrow().text(); const rows = t.split('\n').filter(l => /voice-host|voice host|__voice/u.test(l) && !/ps -eo|bun test|grep/u.test(l)).map(l => Math.round(Number(l.trim().split(/\s+/u)[0]) / 1024)); return rows.length === 0 ? 'no host' : rows.join('+') + ' MB'; };
  const loaded = async (): Promise<string> => { const v = async (p: string) => (JSON.parse((await world.adminCall('GET', p)).text) as { loaded?: boolean }).loaded; return `hearing ${await v('/v1/voice/engine')} speaking ${await v('/v1/voice/reply-voice')} host ${await hostMb()}`; };
  const sent = async (): Promise<number> => usersIn(await transcript()).length;
  const open = async (): Promise<number> => { const t = Date.now(); await page.evaluate(() => { const w = window as unknown as { __t: { listening?: number }; __arm: (x: number) => void }; delete w.__t.listening; w.__arm(0); }); await button().click(); return t; };
  const listening = async (): Promise<void> => { await page.waitForFunction(() => (document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '').includes('Listening'), null, { timeout: 90_000 }); };
  const say = async (which: 'short' | 'long'): Promise<string> => { const n = await sent(); const t = Date.now(); await page.evaluate(w => (window as unknown as { __say: (x: string) => void }).__say(w), which); while (Date.now() - t < 100_000 && (await sent()) === n) await sleep(100); const all = usersIn(await transcript()); return all.length === n ? 'NOTHING ARRIVED' : `after ${Date.now() - t} ms: ${JSON.stringify(all.at(-1)).slice(0, 120)}`; };
  const close = async (): Promise<number> => { await button().click(); await sleep(1000); return Date.now() - 1000; };
  const ENGINES = /^voice\.(engine|reply|speaker|keywords)\.idle_unload$|^voice\.host\.let_go|^voice\.(speaker|keywords)\.loaded$/u;
  let bad = 0;
  const must = (name: string, ok: boolean, told: string): void => { if (!ok) bad += 1; out(`${ok ? 'OK' : 'WRONG'} ${name}: ${told}`); };
  const until = async (path: string): Promise<void> => { const t = Date.now(); await world.adminCall('POST', path + '/install', {}); for (;;) { await sleep(1000); const v = (await world.adminCall('GET', path)).text; if (!v.includes('"installing"') || Date.now() - t > 900_000) { out(path + ' ' + Math.round((Date.now() - t) / 1000) + ' s ' + v.slice(0, 160)); return; } } };

  test('the very first call', async () => {
    await writeFile(IDLE_FILE, '');
    type Mem = { pid: number; rss: number; anon: number; file: number; shmem: number; peak: number };
    const mem = async (): Promise<Mem | undefined> => {
      const rows = (await Bun.$`ps -eo pid,args`.nothrow().text()).split('\n').filter(l => l.includes(DAEMON) && l.includes('--plugin-child voice-host'));
      if (rows.length > 1) out('MORE THAN ONE VOICE PROCESS ' + rows.length);
      const pid = Number(rows[0]?.trim().split(/\s+/u)[0]); if (!(pid > 0)) return undefined;
      const text = await readFile('/proc/' + pid + '/status', 'utf8').catch(() => ''); if (text === '') return undefined;
      const mb = (key: string): number => Math.round(Number(new RegExp('^' + key + ':\\s+(\\d+)', 'mu').exec(text)?.[1] ?? 0) / 1024);
      return { pid, rss: mb('VmRSS'), anon: mb('RssAnon'), file: mb('RssFile'), shmem: mb('RssShmem'), peak: mb('VmHWM') };
    };
    const show = (m: Mem | undefined): string => m === undefined ? 'NO VOICE PROCESS' : 'pid ' + m.pid + ' rss ' + m.rss + ' = anon ' + m.anon + ' + file ' + m.file + ' + shmem ' + m.shmem + ', peak rss ' + m.peak + ' MB';
    let top = 0, busy = false; const marks: string[] = []; let was = ''; const zero = Date.now();
    const sampler = setInterval(() => { if (busy) return; busy = true; void mem().then(m => { top = Math.max(top, m?.anon ?? 0); const now = m === undefined ? 'none' : String(m.pid); if (now !== was) { marks.push('+' + ((Date.now() - zero) / 1000).toFixed(1) + 's ' + (m === undefined ? 'no program' : 'program ' + m.pid + ' with ' + m.anon)); was = now; } }).finally(() => { busy = false; }); }, 200);
    const both = process.env.RIG_BOTH === '1';
    await page.goto(chatUrl(world)); await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 }); await sleep(2500);
    if (process.env.RIG_NOVOICE === '1') {
      out('WITHOUT VOICE, begins'); await sleep(Number(process.env.RIG_NOVOICE_S ?? '120') * 1000);
      clearInterval(sampler); out('WITHOUT VOICE, ends: Ferretry ' + (await world.adminCall('GET', '/v1/voice/engine').then(() => 'answers', e => 'DOES NOT ANSWER ' + String(e)))); out('END bad=' + bad); return;
    }
    if (process.env.RIG_GROW !== undefined) {
      const pick = process.env.RIG_GROW, phase = async (p: string): Promise<void> => { await writeFile('/tmp/rig-phase', LABEL + ' ' + p); await sleep(150); };
      const get = async (p: string): Promise<string> => (JSON.parse((await world.adminCall('GET', p)).text) as { state: string }).state;
      const file = join(world.daemon.home, 'config', 'voice.yaml'); const old = await readFile(file, 'utf8').catch(() => '');
      if (pick !== 'fast') await writeFile(file, old.replace(/^machineEngine:.*\n?/mu, '').trimEnd() + (old.trim() === '' ? '' : '\n') + 'machineEngine: ' + pick + '\n'); await sleep(2_000);
      const ready = async (): Promise<void> => { for (const t = Date.now(); Date.now() - t < 240_000; ) { await sleep(500); if ((await get('/v1/voice/engine')) !== 'installing' && (await get('/v1/voice/reply-voice')) !== 'installing') return; } };
      // The lock runs on the fast engine's own library: it is there only where that one was installed once.
      await phase('install'); if (process.env.RIG_LOCK !== 'off' && pick !== 'fast') { await writeFile(file, old); await sleep(2_000); await world.adminCall('POST', '/v1/voice/engine/install', {}); await ready(); await writeFile(file, old.replace(/^machineEngine:.*\n?/mu, '').trimEnd() + (old.trim() === '' ? '' : '\n') + 'machineEngine: ' + pick + '\n'); await sleep(2_000); }
      await world.adminCall('POST', '/v1/voice/engine/install', {}); await world.adminCall('POST', '/v1/voice/reply-voice/install', {});
      for (const t = Date.now(); ; ) { await sleep(500); const a = await get('/v1/voice/engine'), b = await get('/v1/voice/reply-voice'); if ((a !== 'installing' && b !== 'installing') || Date.now() - t > 240_000) { out('INSTALLED speech ' + a + ', reply ' + b + ' in ' + Math.round((Date.now() - t) / 1000) + ' s'); break; } }
      await sleep(4_000); const from = Date.now(); const count = async (what: RegExp): Promise<number> => (await lines(from, what)).length;
      const spoken = async (since: number): Promise<{ n: number; audio: number; first: number; last: number }> => { let n = 0, audio = 0, first = 0, last = 0; for (const l of (await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8')).split('\n')) { try { const j = JSON.parse(l) as { at: string; message: string; fields?: { audioSeconds?: number } }; const t = Date.parse(j.at); if (t < since || j.message !== 'voice.reply.spoke') continue; n += 1; audio += j.fields?.audioSeconds ?? 0; first ||= t; last = t; } catch { /* half a line */ } } return { n, audio, first, last }; };
      const speaks = async (text: string): Promise<string> => { const t = Date.now(); let talked = 0; world.talk?.transcript.append(['<voice>' + text + '</voice>']); for (;;) { await sleep(400); const s = await spoken(t); const bar = await page.evaluate(() => [...document.querySelectorAll('[class*="fy-call"]')].map(e => (e as HTMLElement).innerText + ' ' + (e.getAttribute('aria-label') ?? '')).join(' ')); if (/Speaking/u.test(bar)) talked = Date.now(); if (s.n > 0 && Date.now() - s.last > 3_000 && Date.now() - talked > 2_500 && Date.now() > s.first + s.audio * 1000 + 1_500) return s.n + ' pieces, ' + s.audio.toFixed(0) + ' s' + (talked === 0 ? ', the page never said Speaking' : ''); if (Date.now() - t > 90_000 || (s.n === 0 && Date.now() - t > 20_000)) return s.n === 0 ? 'NOT SPOKEN' : 'NOT OVER IN 90 S'; } };
      const LONG = ['I looked at the login redirect first, because the test that failed yesterday stands there.', 'The address was built twice, once with the slash at the end and once without it, and the second one won.', 'So the page went back to the start, although the person had already been let in.', 'I took the second place out, and now there is one function that builds the address for everybody.', 'Then I ran the whole set again, on two computers, and all of the three hundred and twelve tests were green.', 'One of them was slow, it needs eleven seconds, and I wrote down why.', 'What is left is the small text under the button, which still says the old word.', 'I would change it now, and then open the request, so that you can look at it before lunch.'];
      await phase('load'); const t0 = Date.now(); await button().click(); let there = ''; while (Date.now() - t0 < 60_000) { there = await loaded(); if (/hearing true speaking true/u.test(there) && /Listening/u.test((await page.evaluate(() => document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '')))) break; await sleep(250); }
      await sleep(4_000); out('LOADED in ' + (Date.now() - t0 - 4_000) + ' ms: ' + there + ' | lock loaded ' + (await count(/^voice\.speaker\.loaded$/u)) + ' | refused ' + (await count(/^voice\.room\.refused$/u)) + ' | ' + (await page.evaluate(() => document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '')));
      await phase('first'); out('SAID ' + (await say('short')).slice(0, 60)); out('REPLY ' + (await speaks('Okay, I look at the login redirect now, and then I run all the tests again for you.')));
      await phase('talk'); let turns = 0, arrived = 0, quiet = 0; const talk = Date.now(); const minutes = Number(process.env.RIG_MINUTES ?? '5');
      for (; Date.now() - talk < minutes * 60_000; turns += 1) {
        // Every third turn is a long one: about twenty seconds without a pause.
        if (turns % 3 === 2) for (let n = 0; n < 3; n += 1) { await page.evaluate(() => (window as unknown as { __say: (x: string) => void }).__say('long')); await sleep(4_700); }
        const got = await Promise.race([say(turns % 2 === 0 ? 'long' : 'short'), sleep(25_000).then(() => 'NOTHING ARRIVED')]); if (!got.startsWith('NOTHING')) arrived += 1;
        const told = await speaks([...LONG.slice(turns % LONG.length), ...LONG.slice(0, turns % LONG.length)].join(' ')); if (told.startsWith('NOT SPOKEN')) quiet += 1; const m = await mem(); out('TURN ' + (turns + 1) + ' at ' + Math.round((Date.now() - talk) / 1000) + ' s: ' + got.slice(0, 16) + ' | ' + told + ' | ' + show(m));
        if (m === undefined) { out('VOICE IS GONE: ' + (await lines(talk, /^voice\.(host|room)\./u)).slice(-5).join(' ; ')); break; }
      }
      out('TALKED ' + Math.round((Date.now() - talk) / 1000) + ' s | turns ' + turns + ', arrived ' + arrived + ', not spoken ' + quiet + ' | lock loaded ' + (await count(/^voice\.speaker\.loaded$/u)) + ' | refused ' + (await count(/^voice\.room\.refused$/u)) + ' | made room ' + (await count(/^voice\.room\.made$/u)) + ' | host ended ' + (await count(/^voice\.host\.ended$/u)) + ' | ' + (await loaded()));
      await phase('closed'); await close(); await sleep(3_000); clearInterval(sampler); out('AT THE END Ferretry ' + (await world.adminCall('GET', '/v1/voice/engine').then(() => 'answers', e => 'DOES NOT ANSWER ' + String(e)))); await writeFile('/tmp/rig-phase', ''); out('END'); return;
    }
    if (process.env.RIG_FOUR === '1') {
      // 4 GB, the way of a person: pick, press both installs, talk; first the larger Google, then the smaller. Every step says how it went, none may hang.
      const step = async (name: string, ms: number, work: () => Promise<string>): Promise<void> => { out('STEP ' + name + ' begins'); const t = Date.now(); out('STEP ' + name + ' after ' + (await Promise.race([work(), sleep(ms).then(() => 'NOT OVER IN TIME')]).catch(e => 'BROKE: ' + String(e).slice(0, 200))) + ' (' + Math.round((Date.now() - t) / 1000) + ' s)'); };
      const state = async (p: string): Promise<string> => { const v = JSON.parse((await world.adminCall('GET', p)).text) as { state: string; error?: unknown; message?: unknown }; return v.state; };
      const said = async (): Promise<string> => (await page.evaluate(() => (document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '') + ' ¦ ' + document.body.innerText)).split(/[\n¦]/).map(l => l.trim()).filter((l, i) => i === 0 || /memory|GB|stay in the chat|every voice|Voice (is|needs|ran|stopped)/iu.test(l)).slice(0, 5).join(' | ').slice(0, 500);
      for (const token of (process.env.RIG_PICKS ?? 'google google-small').split(' ')) { const onlyHearIt = token.includes('#'), hearIt = onlyHearIt || token.includes('^'), rest = Number(/~(\d+)/u.exec(token)?.[1] ?? 0), atPress = token.includes('%'), noWarm = token.includes('_'), word = token.replace(/~\d+/u, '').replace(/[\^%_#]/gu, ''); const pick = word.replace(/[!?]/u, ''), unasked = word.endsWith('?'), onDisk = unasked || word.endsWith('!'); if (onDisk) out('ONLY PICKED IN THE FILE, NO INSTALL, TALK AT ONCE, ' + (unasked ? 'NOBODY ASKED THE ENGINE BETWEEN: ' : 'THE ENGINE ASKED BETWEEN, AS SETTINGS DOES: ') + pick);
        await step(pick + ' picked and installed', 180_000, async () => {
          const file = join(world.daemon.home, 'config', 'voice.yaml'); const old = await readFile(file, 'utf8').catch(() => '');
          await writeFile(file, old.replace(/^machineEngine:.*\n?/mu, '').trimEnd() + (old.trim() === '' ? '' : '\n') + (pick === 'fast' ? '' : 'machineEngine: ' + pick + '\n')); if (unasked) { await sleep(700); return 'picked, not asked'; } if (onDisk) { await sleep(700); return 'picked, speech ' + (await state('/v1/voice/engine')); } await sleep(2_000);
          await world.adminCall('POST', '/v1/voice/engine/install', {}); await world.adminCall('POST', '/v1/voice/reply-voice/install', {});
          let waited = ''; for (;;) { await sleep(500); const both = (await Promise.all(['/v1/voice/engine', '/v1/voice/reply-voice'].map(async p => (await world.adminCall('GET', p + '?detail=1&waiting=1')).text))); if (both.some(x => x.includes('"waiting":true'))) waited = ', ONE TEST WAITED FOR THE OTHER'; const a = await state('/v1/voice/engine'), b = await state('/v1/voice/reply-voice'); if (a !== 'installing' && b !== 'installing') return 'speech ' + a + ', reply ' + b + waited + ' ' + both.map(x => /"failure":\{[^}]*\}/u.exec(x)?.[0] ?? '').join(' '); }
        });
        if (process.env.RIG_REST !== undefined) { out('RESTS ' + process.env.RIG_REST + ' s'); await sleep(Number(process.env.RIG_REST) * 1000); }
        if (rest > 0) { out('RESTS ' + rest + ' s, then ' + (await loaded())); await sleep(rest * 1000); out('AFTER THE REST ' + (await loaded())); }
        if (hearIt) await step(pick + ' HEAR IT in Settings', 90_000, async () => {
          const from = Date.now(); await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/settings/voice/voice-mode`); const it = page.locator('[data-voice-hear-it]').first(); await it.waitFor({ timeout: 25_000 }).catch(async () => { out('NO BUTTON AT FIRST, THE PAGE IS LOADED ONCE MORE'); await page.reload(); await it.waitFor({ timeout: 25_000 }); }).catch(async () => { throw new Error('NO HEAR IT ON ' + page.url() + ': ' + (await page.evaluate(() => document.body.innerText)).replace(/\s+/gu, ' ').slice(0, 600)); }); out('THE BUTTON SAYS ' + (await it.innerText())); await it.scrollIntoViewIfNeeded(); await it.click();
          while ((await lines(from, /^voice\.reply\.spoke$/u)).length === 0 && Date.now() - from < 70_000) await sleep(300); await sleep(6_000); const spoke = await lines(from, /^voice\.reply\.(spoke|loaded)$/u);
          await page.goto(chatUrl(world)); await page.locator('[data-live-editor]').first().waitFor({ timeout: 60_000 }); await sleep(2_500); return spoke.join(', ') + ' | ' + (await loaded()); });
        if (onlyHearIt) continue;
        out('BEFORE THE PRESS ' + (await loaded()));
        if (noWarm) { await writeFile('/tmp/fy-no-warm', ''); out('PRESSED WITHOUT THE WARM REQUEST'); }
        if (atPress) {
          const zeroSent = await sent(), at = Date.now(); await page.evaluate(() => { const w = window as unknown as { __t: { listening?: number }; __arm: (x: number) => void }; delete w.__t.listening; w.__arm(0); });
          await button().click(); await sleep(700); await page.evaluate(() => (window as unknown as { __say: (x: string) => void }).__say('short'));
          const heardAt = listening().then(() => Date.now() - at); while (Date.now() - at < 60_000 && (await sent()) === zeroSent) await sleep(50); const ms = Date.now() - at;
          const heard = await heardAt; const words = JSON.stringify(usersIn(await transcript()).at(-1)).slice(-60);
          // The voice is ready long after the words: up to 20 s for it, or for its refusal.
          while (Date.now() - at < 20_000 && (await lines(at, /^voice\.reply\.(loaded|warm)$/u)).length === 0) await sleep(200); await sleep(700);
          const when = async (what: RegExp): Promise<string> => /\+([0-9.]+)s/u.exec((await lines(at, what))[0] ?? '')?.[1] ?? '-';
          const marks30 = (await readFile('/tmp/rig-times', 'utf8').catch(() => '')).trim().split('\n').map(l => l.split(' ')).filter(l => Number(l[0]) >= at).map(l => l[1] + ' ' + (Number(l[0]) - at)); const first = (w: string): string => marks30.find(m => m.startsWith(w + ' '))?.split(' ')[1] ?? '-';
          out('COLD ' + (process.env.RIG_BUILD ?? '') + ' ' + pick + (rest > 0 ? ' rested' : ' installed') + ' | listening ' + heard + ' | chat ' + ms + ' | hearing-answer ' + first('answer') + ' | host-number ' + first('number') + ' | codec-asks ' + first('codec-asks') + ' | codec-goes ' + first('codec-goes') + ' | hearing-ready ' + (await when(/^voice\.engine\.loaded$/u)) + ' | voice-ready ' + (await when(/^voice\.reply\.loaded$/u)) + ' | lock-ready ' + (await when(/^voice\.speaker\.loaded$/u)) + ' | late ' + (await lines(at, /^voice\.room\.hearing_late$/u)).length + ' | waited ' + (marks30.filter(x => x.startsWith('waited-')).map(x => x.split(' ')[0]!.slice(7)).join(',') || '-') + ' | refused ' + (await lines(at, /^voice\.room\.refused$/u)).length + ' | ' + words);
          await sleep(3_000); await close(); await Bun.$`rm -f /tmp/fy-no-warm`.nothrow(); continue;
        }
        const press30 = Date.now();
        await step(pick + ' pressed', 90_000, async () => { await button().click(); if (onDisk) await sleep(1_500); for (;;) { const s = await said(); if (/Listening/u.test(s) || (!/Loading|Connecting|Starting/u.test(s) && /GB|memory|ran out|stopped/u.test(s))) return s; await sleep(250); } });
        await Bun.$`rm -f /tmp/fy-no-warm`.nothrow();
        if (/Listening/u.test(await said().catch(() => ''))) {
          await step(pick + ' hears', 110_000, async () => { const from = Date.now(); const got = await say(process.env.RIG_SAY === 'short' ? 'short' : 'long'); await sleep(400); const all = usersIn(await transcript()); const raw = (await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8')).split('\n').flatMap(l => { try { const j = JSON.parse(l) as { at: string; message: string; fields?: unknown }; return Date.parse(j.at) >= from && /^voice\.stream\.(sent|turn|final|held)/u.test(j.message) ? ['+' + (Date.parse(j.at) - from) + ' ms ' + j.message + ' ' + JSON.stringify(j.fields)] : []; } catch { return []; } }); out('WORDS ' + JSON.stringify(all.at(-1)).slice(-170)); out('SENT ' + raw.join(' ; ').slice(0, 900)); return got.slice(0, 40); });
          await step(pick + ' speaks', 30_000, async () => { world.talk?.transcript.append(['<voice>Okay, I look at the login redirect now, and then I run all the tests again for you.</voice>']); await sleep(9_000); return (await said()) + ' | ' + (await loaded()); });
          await step(pick + ' closed', 30_000, async () => String(await close()));
        }
        out('TIMES ' + (process.env.RIG_BUILD ?? '') + ' ' + pick + ' | ' + (await readFile('/tmp/rig-times', 'utf8').catch(() => '')).trim().split('\n').map(l => l.split(' ')).filter(l => Number(l[0]) >= press30).slice(0, 12).map(l => l[1] + ' ' + (Number(l[0]) - press30)).join(' | '));
        out('MEMORY ' + pick + ' ' + show(await mem()) + ' | highest own ' + top); top = 0;
      }
      out('ROOM ' + (await lines(zero, /^voice\.(room\.|engine\.(ready|install)|reply\.ready|host\.(ended|unfenced))/u).catch(() => ['no log'])).join(' ; ').slice(0, 1500));
      out('AT THE END Ferretry ' + (await world.adminCall('GET', '/v1/voice/engine').then(() => 'answers', e => 'DOES NOT ANSWER ' + String(e)))); clearInterval(sampler); out('END bad=' + bad); return;
    }
    const GOOGLE = process.env.RIG_GOOGLE === '1';
    if (GOOGLE) {
      if (process.env.RIG_GLOCK === '1') {
        // The largest case: the fast engine first (it brings the lock), then Google picked.
        await world.adminCall('POST', '/v1/voice/engine/install', {});
        for (const t = Date.now(); Date.now() - t < 300_000; await sleep(500)) if ((JSON.parse((await world.adminCall('GET', '/v1/voice/engine')).text) as { state: string }).state === 'ready') break;
        out('FAST FIRST ' + (await world.adminCall('GET', '/v1/voice/engine')).text.slice(0, 300));
      }
      const file = join(world.daemon.home, 'config', 'voice.yaml'); const old = await readFile(file, 'utf8').catch(() => '');
      await writeFile(file, old.replace(/^machineEngine:.*\n?/mu, '').trimEnd() + (old.trim() === '' ? '' : '\n') + 'machineEngine: ' + (process.env.RIG_PICK ?? 'google') + '\n'); await sleep(2_000);
      out('PICKED ' + (await world.adminCall('GET', '/v1/voice/engine')).text.slice(0, 500));
    }
    if (both) {
      // What a person does in Settings: both installs pressed, and the call begun the moment speech is ready.
      await world.adminCall('POST', '/v1/voice/engine/install', {}); const one = process.env.RIG_ORDER === '1'; if (!one && process.env.RIG_ALONE !== '1') await world.adminCall('POST', '/v1/voice/reply-voice/install', {});
      const state = async (p: string): Promise<string> => (JSON.parse((await world.adminCall('GET', p)).text) as { state: string }).state;
      if (one) { for (const t = Date.now(); Date.now() - t < 300_000 && (await state('/v1/voice/engine')) !== 'ready'; await sleep(100)); await world.adminCall('POST', '/v1/voice/reply-voice/install', {}); }
      for (const t = Date.now(); Date.now() - t < 300_000; await sleep(100)) if ((await state('/v1/voice/engine')) === 'ready' && (process.env.RIG_WAIT_REPLY !== '1' || (await state('/v1/voice/reply-voice')) === 'ready')) break;
      out('at the press: speech ' + (await state('/v1/voice/engine')) + ', reply ' + (await state('/v1/voice/reply-voice')));
    }
    if (process.env.RIG_DICTATE === '1') {
      const shot = async (name: string): Promise<void> => out('SHOT ' + name + ' ' + (await page.screenshot({ type: 'jpeg', quality: 55 })).toString('base64'));
      const chat = async (): Promise<void> => { await page.goto(chatUrl(world)); await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 }); await sleep(3_000); };
      const panel = async (): Promise<string> => await page.evaluate(() => (document.querySelector('[data-dictation-panel]') as HTMLElement | null)?.innerText.trim().slice(0, 400) ?? '(no panel)');
      const mic = () => page.locator('button[aria-label="Dictate a message"]:visible').first();
      const wrong = /never leaves|on this device:|never sends/iu;
      for (const width of [390, 1280]) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        await page.goto(`${world.siteOrigin}/d/${encodeURIComponent(world.daemonId)}/settings/voice/voice`); await sleep(6_000);
        const note = page.locator('p[role="status"]').filter({ hasText: /device|computer/u }).first(); await note.scrollIntoViewIfNeeded({ timeout: 10_000 }).catch(() => undefined);
        const text = await page.evaluate(() => document.body.innerText); must(width + ' Settings says where it goes', /only, encrypted, and is never stored/u.test(text) && !/audio never leaves/u.test(text), (await note.innerText().catch(() => '(none)')).slice(0, 200)); await shot('where-settings-' + width);
        await chat(); out(width + ' TIP ' + (await mic().getAttribute('title')));
        if (width === 1280) await page.evaluate(() => { const k = 'fy:voice:stt-settings'; const v = JSON.parse(localStorage.getItem(k) ?? '{"format":1}'); delete v.dictateOnComputers; localStorage.setItem(k, JSON.stringify(v)); }).then(chat);
        const asked = Date.now(); await mic().click(); await sleep(900); const q = await panel();
        must(width + ' asks before the microphone opens', /Not now/u.test(q) && /only, encrypted, and is never stored/u.test(q) && !wrong.test(q) && (await lines(asked, /^voice\.stream\.start$/u)).length === 0, JSON.stringify(q)); await shot('where-asks-' + width);
        await page.getByRole('button', { name: 'Not now' }).click(); await sleep(400); must(width + ' Not now begins nothing', (await panel()) === '(no panel)' && (await lines(asked, /^voice\.stream\.start$/u)).length === 0, await panel());
        for (const which of ['short', 'long']) {
          const since = Date.now(); await Bun.$`touch /tmp/fy-mark`; await sleep(1_100);
          await mic().click(); const yes = page.getByRole('button', { name: /^Dictate on /u }); if (await yes.isVisible().catch(() => false)) await yes.click(); else await sleep(300);
          await page.locator('button[aria-label^="Stop recording"]').first().waitFor({ timeout: 60_000 }).catch(() => undefined); await sleep(1_500);
          if (which === 'short') { const p = await panel(); must(width + ' the line stands before the first word', /only, encrypted, and is never stored/u.test(p) && !wrong.test(p), JSON.stringify(p)); await shot('where-records-' + width); }
          await page.evaluate(w => (window as unknown as { __say: (x: string) => void }).__say(w), which); await sleep(which === 'short' ? 4_000 : 7_500);
          const p = await panel(); must(width + ' ' + which + ' the line stands while words arrive', /only, encrypted, and is never stored/u.test(p) && !wrong.test(p), JSON.stringify(p)); if (which === 'long') await shot('where-words-' + width);
          await page.locator('button[aria-label^="Stop recording"]').first().click({ timeout: 10_000 }).catch(() => undefined);
          const box = page.locator('textarea[aria-label^="Dictated text"]'); const got = await box.waitFor({ timeout: 25_000 }).then(async () => await box.inputValue(), () => '');
          must(width + ' dictation ' + which + ' arrives', got.trim() !== '', JSON.stringify(got.slice(0, 200)) + ' | daemon: ' + (await lines(since, /^voice\.stream\.(start|end|unclosed|failed)$/u)).join(' ; ').slice(0, 300));
          // Every file of the computer that changed during this take, by a program that is told its folders; the daemon's own log must be among them, else the look itself is blind.
          const roots = [...new Set([world.daemon.home, ...(process.env.RIG_ROOTS ?? '/tmp /var/tmp /dev/shm').split(' ')])];
          const found = Bun.spawnSync(['find', ...roots, '-xdev', '-type', 'f', '-newer', '/tmp/fy-mark', '-size', '+0', '-printf', '%s %p\n'], { stderr: 'ignore', timeout: 60_000 }).stdout.toString().split('\n').filter(l => l !== '');
          must(width + ' ' + which + ' the look at the files sees', found.some(l => l.endsWith('fyd.log')), found.length + ' files changed');
          const files = found.map(l => l.slice(l.indexOf(' ') + 1)); const browsers = files.filter(f => /playwright|chromium|org\.chrom|\/_diag\/|\/_temp\//iu.test(f));
          out('WRITTEN DURING ' + width + ' ' + which + ', besides ' + browsers.length + ' of the browser and the runner: ' + found.filter(l => !browsers.some(b => l.endsWith(b))).map(l => l.replace(world.daemon.home, '<home>')).join(' ; ').slice(0, 2500));
          const words = got.trim().split(' ').slice(0, 5).join(' '); const own = files.filter(f => f.startsWith(world.daemon.home) || !browsers.includes(f));
          const kept: string[] = []; for (const f of own) if (words !== '' && (await readFile(f).catch(() => Buffer.alloc(0))).includes(words)) kept.push(f);
          must(width + ' ' + which + ' the words stand in no file that changed', kept.length === 0, own.length + ' files read ' + kept.join(' ; ').slice(0, 300));
          await chat();
        }
      }
      // A long name, given the way the owner gives it: in the machine's own file.
      const hostFile = join(world.daemon.home, 'config', 'host.yaml'); const oldHost = await readFile(hostFile, 'utf8').catch(() => ''); const long = 'workstation-in-the-attic-behind-the-old-bookshelf';
      await writeFile(hostFile, oldHost.replace(/^name:.*\n?/mu, '').trimEnd() + (oldHost.trim() === '' ? '' : '\n') + 'name: ' + long + '\n'); await sleep(3_000);
      await page.evaluate(() => { const k = 'fy:voice:stt-settings'; const v = JSON.parse(localStorage.getItem(k) ?? '{"format":1}'); delete v.dictateOnComputers; localStorage.setItem(k, JSON.stringify(v)); });
      for (const width of [390, 1280]) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 }); await chat(); await chat();
        out(width + ' LONG TIP ' + (await mic().getAttribute('title'))); await mic().click(); await sleep(900); const q = await panel(); must(width + ' the long name stands in the question', q.includes(long), JSON.stringify(q));
        const over = await page.evaluate(() => { const box = document.querySelector('[data-dictation-panel]') as HTMLElement; const r = box.getBoundingClientRect(); return { page: document.documentElement.scrollWidth - window.innerWidth, box: box.scrollWidth - box.clientWidth, buttons: [...box.querySelectorAll('button')].map(b => { const x = b.getBoundingClientRect(); return { text: b.innerText, left: Math.round(x.left - r.left), right: Math.round(r.right - x.right), height: Math.round(x.height), cut: b.scrollWidth - b.clientWidth }; }) }; });
        must(width + ' nothing hangs out with a long name', over.page <= 0 && over.box <= 0 && over.buttons.every(b => b.left >= 0 && b.right >= 0 && b.cut <= 1), JSON.stringify(over)); await shot('where-long-' + width);
        await page.getByRole('button', { name: /^Dictate on / }).click(); await sleep(2_500); await shot('where-long-records-' + width); out(width + ' LONG RECORDS ' + JSON.stringify(await panel())); await page.keyboard.press('Escape'); await sleep(500);
        await page.evaluate(() => { const k = 'fy:voice:stt-settings'; const v = JSON.parse(localStorage.getItem(k) ?? '{"format":1}'); delete v.dictateOnComputers; localStorage.setItem(k, JSON.stringify(v)); });
      }
      clearInterval(sampler); out('END bad=' + bad); return;
    }
    const before = await mem(); const during = top; top = 0; const pressed = Date.now();
    await page.evaluate(() => { const w = window as unknown as { __arm: (x: number) => void }; w.__arm(0); }); await button().click();
    const WAITS = process.env.RIG_ORDER === '1';
    const let_go = async () => { await Bun.$`rm -f /tmp/fy-hold`.nothrow(); };
    if (WAITS && process.env.RIG_LONG !== '1') setTimeout(() => void let_go(), 4_000);
    let early: Promise<string> | undefined;
    if (process.env.RIG_EARLY === '1') { await sleep(3_000); out('SAID WHILE IT WAITS, the page says: ' + (await page.evaluate(() => document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? ''))); early = say('long'); }
    const first = await page.waitForFunction(() => (document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '').includes('Listening') ? 'listening' : /[^.\n]*(?:Voice is still downloading|Voice needs|Voice ran out|Voice stopped)[^\n]*/u.exec(document.body.innerText)?.[0], null, { timeout: 120_000 }).then(h => h.jsonValue());
    out('AFTER THE PRESS, ' + (Date.now() - pressed) + ' ms: ' + String(first));
    if (first !== 'listening') {
      if (!WAITS) must('the call opens', false, String(first));
      await let_go(); const t = Date.now(); while ((await mem()) !== undefined && Date.now() - t < 20_000) await sleep(100);
      out('the download let go, the old program gone after ' + (Date.now() - t) + ' ms'); await sleep(500);
      const again = Date.now(); await button().click();
      await page.waitForFunction(() => (document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '').includes('Listening'), null, { timeout: 120_000 });
      out('PRESSED AGAIN: listening after ' + (Date.now() - again) + ' ms');
    }
    setTimeout(() => void page.evaluate(() => document.body.innerText).then(all => out('ON THE PAGE: ' + all.split('\n').filter(l => /memory|GB|download|stays|every voice|Only my voice/iu.test(l)).join(' | ').slice(0, 500))), 9_000);
    if (early !== undefined) out('WHAT WAS SAID WHILE IT WAITED: ' + (await early) + ' ¦ the page over time: ' + JSON.stringify(await page.evaluate(() => (window as unknown as { __t: { says: [number, string][] } }).__t.says)).slice(0, 700));
    const took = Date.now() - pressed; const long = await say('long');
    world.talk?.transcript.append(['<voice>Okay, I look at the login redirect now, and then I run all the tests again for you.</voice>']); await sleep(8000);
    const short = await say('short'); must('the first call hears both sentences', !long.startsWith('NOTHING') && !short.startsWith('NOTHING'), long.slice(0, 16) + ' / ' + short.slice(0, 16));
    out('ROW first call' + (both ? ' (both installed in Settings)' : ' (Talk pressed on a computer without speech)') + ' | process at the press: ' + (before === undefined ? 'none' : 'anon ' + before.anon) + ' | highest anon before the press ' + during + ' | Listening after ' + took + ' ms | highest anon from the press on ' + top + ' MB | ' + (await loaded()));
    out('PROGRAMS ' + marks.join(' > '));
    out('LETGO ' + (await lines(zero, /^voice\.host\.|\.ready$|\.loaded$/u)).join(' ; ').slice(0, 1500));
    { const raw = (await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8')).split('\n'); for (const l of raw) { try { const j = JSON.parse(l) as { at: string; message: string; fields?: unknown }; if (/^voice\.(speaker|keywords|host|lock|gate|stream)\b|^voice\.(engine|reply)\.(ready|loaded)/u.test(j.message)) out('LOG +' + ((Date.parse(j.at) - zero) / 1000).toFixed(2) + ' ' + j.message + ' ' + JSON.stringify(j.fields ?? {}).slice(0, 150)); } catch {} } out('PRESSED +' + ((pressed - zero) / 1000).toFixed(2)); }
    if (GOOGLE) {
      const said = async (): Promise<string> => (await page.evaluate(() => (document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '') + ' ¦ ' + document.body.innerText)).split(/[\n¦]/).map(l => l.trim()).filter((l, i) => i === 0 || /memory|GB|stay in the chat|Nothing is spoken/iu.test(l)).slice(0, 6).join(' | ').slice(0, 700);
      const rooms = async (): Promise<string> => (await lines(zero, /^voice\.(room\.|speaker\.|engine\.ready|reply\.ready|reply\.warm|host\.unfenced)/u)).join(' ; ').slice(0, 1500);
      const shot = async (name: string): Promise<void> => out('SHOT ' + name + ' ' + (await page.screenshot({ type: 'jpeg', quality: 45 })).toString('base64'));
      out('ENGINE ' + (await world.adminCall('GET', '/v1/voice/engine')).text.slice(0, 700)); out('MEMORY ' + show(await mem()) + ' | ' + (await loaded()));
      const raw = (await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8')).split('\n').filter(l => /voice\.engine\.(loaded|google_|native_failed|load_error|install_failed)/u.test(l)); for (const l of raw) out('WHICH ' + l.slice(0, 420));
      const last = raw.filter(l => l.includes('voice.engine.loaded')).at(-1) ?? ''; must('GOOGLE RAN', /"engine":"google"/u.test(last), last.slice(-160)); if (!/"engine":"google"/u.test(last)) { out('NO NUMBER: the fast engine ran'); clearInterval(sampler); out('END bad=' + bad); return; }
      out('GOOGLE HEARS: ' + (await said())); await shot('google-hears-1280');
      if (process.env.RIG_REFUSE !== '1') { await button().click(); out('ROOM ' + (await rooms())); clearInterval(sampler); out('END bad=' + bad); return; }
      out('ROOM ' + (await rooms())); await button().click(); for (const t = Date.now(); (await mem()) !== undefined && Date.now() - t < 90_000; await sleep(300));
      // A ferret holds memory until its end: what is left is too little for Google's large model.
      const holder = Bun.spawn(['systemd-run', '--user', '--scope', '--quiet', '--collect', '--slice=ferretry_fleet-holder.slice', '--', 'perl', '-e', 'my $x="x" x (2600*1048576); sleep 90'], { stdout: 'ignore', stderr: 'inherit' }); await sleep(4_000);
      await button().click(); for (const t = Date.now(); Date.now() - t < 20_000; await sleep(250)) if (/needs [0-9.]+ GB/u.test(await said())) break;
      await shot('google-refused-1280'); await page.setViewportSize({ width: 390, height: 844 }); await page.goto(chatUrl(world)); await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 }); await sleep(2_000); await button().click(); for (const t = Date.now(); Date.now() - t < 20_000; await sleep(250)) if (/needs [0-9.]+ GB/u.test(await said())) break;
      const refused = await said(); must('Google large is refused with its numbers', /needs [0-9.]+ GB, [0-9.]+ GB is free/u.test(refused), refused);
      await shot('google-refused-390');
      must('the ferret that held it lives', holder.exitCode === null, ''); await holder.exited; out('ROOM ' + (await rooms())); clearInterval(sampler); out('END bad=' + bad); return;
    }
    if (process.env.RIG_ENDS === '1') {
      const daemonPid = async (): Promise<string> => (await Bun.$`ps -eo pid,args`.nothrow().text()).split('\n').filter(l => l.includes(DAEMON) && !l.includes('--plugin-child') && !/bun test|systemd-run|ps -eo/u.test(l)).map(l => l.trim().split(/\s+/u)[0]).join(',');
      const title = async (): Promise<string> => await page.evaluate(() => document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '(no button)');
      const codes = async (since: number): Promise<string> => (await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8')).split('\n').flatMap(l => { try { const j = JSON.parse(l) as { at: string; message: string; fields?: Record<string, unknown> }; return Date.parse(j.at) >= since && /^voice\.(stream\.(end|unsaid|unclosed|failed)|room\.(made|refused|stays_off))$/u.test(j.message) ? [j.message + ' ' + JSON.stringify({ code: j.fields?.code, over: j.fields?.over })] : []; } catch { return []; } }).join(' ; ');
      const notices = async (): Promise<string> => JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('[data-voice-mode-notice],[role="alert"],[role="status"]')].map(e => { const b = e.getBoundingClientRect(); return { text: (e as HTMLElement).innerText.trim().slice(0, 260), seen: b.width > 0 && b.height > 0 && b.top < innerHeight && b.bottom > 0, right: Math.round(b.right) }; }).filter(n => n.text !== '')));
      const pid0 = await daemonPid(); out('DAEMON before ' + pid0);
      const cases: [string, string, RegExp][] = [
        ['ferrets', 'over ferrets', /Voice stopped so that your ferrets can go on/u], ['own', 'over voice', /Voice needed more memory than it may use/u], ['kernel', 'kill', /Voice ran out of memory/u],
        ['nofit-fast', 'room google 2.3 1.4 fast', /press Remove, then Install/u], ['nofit-picked', 'room google 2.3 1.4 no', /choose “Google, small” in Settings, Voice/u], ['nofit-long', 'room google 99.9 99.8 fast', /press Remove, then Install/u],
      ];
      for (const width of [1280, 390]) {
        await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
        if (width === 390) { await page.goto(chatUrl(world)); await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 }); }
        await sleep(2_500); out('SHOT ' + width + '-before ' + (await page.screenshot({ type: 'jpeg', quality: 45 })).toString('base64')); out(width + ' buttons ' + (await page.locator('[data-voice-mode-start]').count()) + ', seen ' + (await page.locator('[data-voice-mode-start]:visible').count()));
        for (const [name, how, says] of cases) {
          const since = Date.now(); const room = how.startsWith('room ');
          if (room) { if ((await title()).includes('Tap to stop')) await button().click(); await Bun.$`rm -f /tmp/fy-over`.nothrow(); for (const t = Date.now(); (await mem()) !== undefined && Date.now() - t < 80_000; await sleep(300)); await writeFile('/tmp/fy-room', how.slice(5)); await button().click(); }
          else {
            if (!(await title()).includes('Listening')) { await button().click(); await page.waitForFunction(() => (document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '').includes('Listening'), null, { timeout: 60_000 }).catch(() => undefined); }
            await sleep(1_500); out(width + ' ' + name + ': in the call the page says ' + (await title()).slice(0, 60));
            if (how === 'kill') throw new Error('taken out: this rig ends no program it looked up'); else await writeFile('/tmp/fy-over', how.slice(5));
          }
          const seen: string[] = []; for (const t = Date.now(); Date.now() - t < 9_000; await sleep(250)) { const n = await notices(); if (seen.at(-1) !== n) seen.push(n); if (says.test(n)) break; }
          await sleep(700); const last = await notices();
          must(width + ' ' + name + ' is said on the page', says.test(last), last.slice(0, 420) + ' | button: ' + (await title()).slice(0, 60) + ' | daemon: ' + (await codes(since)));
          if (!says.test(last)) out('OVER TIME ' + seen.join(' >> ').slice(0, 1200));
          out('SHOT ' + width + '-' + name + ' ' + (await page.screenshot({ type: 'jpeg', quality: 45 })).toString('base64'));
          await Bun.$`rm -f /tmp/fy-over /tmp/fy-room`.nothrow(); await sleep(1_000);
        }
      }
      must('the daemon is the same process', (await daemonPid()) === pid0, pid0 + ' then ' + (await daemonPid()));
      clearInterval(sampler); out('END bad=' + bad); return;
    }
    if (process.env.RIG_PRESS === '1') {
      const alive = (p: Bun.Subprocess): boolean => p.exitCode === null && p.signalCode === null;
      const worker = (name: string, line: string): Bun.Subprocess => Bun.spawn(['systemd-run', '--user', '--scope', '--quiet', '--collect', '--slice=ferretry_fleet-' + name + '.slice', '--', 'perl', '-e', line], { stdout: 'ignore', stderr: 'inherit' });
      const fleet = async (): Promise<string> => { const dir = (await Bun.$`find /sys/fs/cgroup/user.slice -maxdepth 5 -type d -name ferretry_fleet.slice`.nothrow().text()).trim().split('\n')[0]; const v = async (n: string) => (await readFile(dir + '/' + n, 'utf8').catch(() => '?')).trim(); return 'together ' + Math.round(Number(await v('memory.current')) / 1048576) + ' MiB, soft ' + Math.round(Number(await v('memory.high')) / 1048576) + ' hard ' + Math.round(Number(await v('memory.max')) / 1048576) + ', ' + (await v('memory.events')).split('\n').join(' '); };
      const words = async (): Promise<string> => (await page.evaluate(() => (document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '') + ' ¦ ' + document.body.innerText)).split(/[\n¦]/).map(l => l.trim()).filter((l, i) => i === 0 || /memory|ferrets? (can|you)|GB|Voice stopped|Voice ran/iu.test(l)).slice(0, 6).join(' | ').slice(0, 500);
      await Bun.$`rm -f /tmp/ask-stop`; const asker = Bun.spawn(['bun', 'walk-first/ask.ts', world.daemon.url, await world.daemon.adminToken(), '280'], { stdout: 'pipe' });
      out('PRESS begins, ' + (await fleet()) + ', the voice process ' + String((await mem())?.pid));
      // Three that work and grow, 50 MB at a time, to 900 MB each; then they go on working.
      const work = (steps: number, rest: number): string => 'my $n=50*1048576; my @a; for (1..' + steps + ') { push @a, "x" x $n; my $s=0; $s+=$_*$_ for 1..2000000; select undef,undef,undef,0.3 } my $e=time+' + rest + '; while (time<$e) { my $s=0; $s+=$_*$_ for 1..500000; select undef,undef,undef,0.05 }';
      const three = [1, 2, 3].map(n => worker('work' + n, work(18, 35))); const began = Date.now();
      while ((await mem()) !== undefined && Date.now() - began < 60_000) await sleep(200);
      must('voice goes when they need the memory', (await mem()) === undefined, 'after ' + (Date.now() - began) + ' ms, ' + (await fleet()));
      await sleep(1_500); out('THE PAGE SAYS: ' + (await words()));
      await sleep(10_000); must('all three go on', three.every(alive), three.map(p => (alive(p) ? 'lives' : 'GONE ' + p.exitCode + ' ' + p.signalCode)).join(' ') + ', ' + (await fleet()));
      await button().click(); await sleep(6_000); out('PRESSED WHILE THEY WORK: ' + (await words()));
      await Promise.all(three.map(p => p.exited)); await sleep(1_000);
      if (!(await words()).includes('Listening')) await button().click();
      const back = await page.waitForFunction(() => (document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '').includes('Listening'), null, { timeout: 60_000 }).then(() => true, () => false);
      must('it comes back once they are done', back, await words());
      // One that takes 4.2 GB at once, over the hard edge together with voice, faster than the daemon looks.
      const one = worker('sudden', 'my $n=4200*1048576; my $x="x" x $n; sleep 20'); const at = Date.now();
      while ((await mem()) !== undefined && Date.now() - at < 30_000) await sleep(100);
      must('a sudden one: voice goes', (await mem()) === undefined, 'after ' + (Date.now() - at) + ' ms, ' + (await fleet()));
      await sleep(3_000); out('THE PAGE SAYS: ' + (await words())); must('the sudden one lives', alive(one), await fleet());
      await Bun.write('/tmp/ask-stop', ''); out(await new Response(asker.stdout).text());
      clearInterval(sampler); must('voice stood in its fence', !(await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8')).includes('voice.host.unfenced'), ''); out('END bad=' + bad); return;
    }
    if (process.env.RIG_SHORT === '1') await close(); else { const end = await close(); await sleep(66_000); must('and the program is gone after a minute', (await mem()) === undefined, 'closed at ' + ((end - zero) / 1000).toFixed(0) + ' s'); }
    clearInterval(sampler); must('voice stood in its fence', !(await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8')).includes('voice.host.unfenced'), ''); out('END bad=' + bad);
  });
});
