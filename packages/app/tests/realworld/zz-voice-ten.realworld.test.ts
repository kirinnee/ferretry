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
const out = (line: string): void => console.log(`FIRST|${LABEL}|${line}`);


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
    await context.addInitScript({ content: `localStorage.setItem('fy:voice:live-settings', JSON.stringify({ format: ${LIVE_FORMAT}, lockToMyVoice: true }))` });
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

  const button = () => page.locator('[data-voice-mode-start]').first();
  const lines = async (since: number, what: RegExp): Promise<string[]> =>
    (await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8')).split('\n').flatMap(l => { try { const j = JSON.parse(l) as { at: string; message: string; fields?: unknown }; return Date.parse(j.at) >= since && what.test(j.message) ? [`+${((Date.parse(j.at) - since) / 1000).toFixed(1)}s ${j.message}`] : []; } catch { return []; } });
  const hostMb = async (): Promise<string> => { const t = await Bun.$`ps -eo rss,args`.nothrow().text(); const rows = t.split('\n').filter(l => /voice-host|voice host|__voice/u.test(l) && !/ps -eo|bun test|grep/u.test(l)).map(l => Math.round(Number(l.trim().split(/\s+/u)[0]) / 1024)); return rows.length === 0 ? 'no host' : rows.join('+') + ' MB'; };
  const loaded = async (): Promise<string> => { const v = async (p: string) => (JSON.parse((await world.adminCall('GET', p)).text) as { loaded?: boolean }).loaded; return `hearing ${await v('/v1/voice/engine')} speaking ${await v('/v1/voice/reply-voice')} host ${await hostMb()}`; };
  const sent = async (): Promise<number> => usersIn(await transcript()).length;
  const open = async (): Promise<number> => { const t = Date.now(); await page.evaluate(() => { const w = window as unknown as { __t: { listening?: number }; __arm: (x: number) => void }; delete w.__t.listening; w.__arm(0); }); await button().click(); return t; };
  const listening = async (): Promise<void> => { await page.waitForFunction(() => (document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '').includes('Listening'), null, { timeout: 90_000 }); };
  const say = async (which: 'short' | 'long'): Promise<string> => { const n = await sent(); const t = Date.now(); await page.evaluate(w => (window as unknown as { __say: (x: string) => void }).__say(w), which); while (Date.now() - t < 40_000 && (await sent()) === n) await sleep(100); const all = usersIn(await transcript()); return all.length === n ? 'NOTHING ARRIVED' : `after ${Date.now() - t} ms: ${JSON.stringify(all.at(-1)).slice(0, 120)}`; };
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
    const line: number[] = []; let from = 0; let top = 0, busy = false; const marks: string[] = []; let was = ''; const zero = Date.now();
    const sampler = setInterval(() => { if (busy) return; busy = true; void mem().then(m => { top = Math.max(top, m?.anon ?? 0); if (from > 0) { const s = Math.floor((Date.now() - from) / 1000); line[s] = Math.max(line[s] ?? 0, m?.anon ?? 0); } const now = m === undefined ? 'none' : String(m.pid); if (now !== was) { marks.push('+' + ((Date.now() - zero) / 1000).toFixed(1) + 's ' + (m === undefined ? 'no program' : 'program ' + m.pid + ' with ' + m.anon)); was = now; } }).finally(() => { busy = false; }); }, 200);
    const both = process.env.RIG_BOTH === '1';
    await page.goto(chatUrl(world)); await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 }); await sleep(2500);
    if (process.env.RIG_ENGINE !== undefined) {
      if (process.env.RIG_NATIVE_FIRST === '1') {
        // The fast engine first, with the lock's and the stop words' models, as on a computer where Google was picked later.
        await world.adminCall('POST', '/v1/voice/engine/install', {});
        for (const t0 = Date.now(); Date.now() - t0 < 300_000; await sleep(500)) if ((JSON.parse((await world.adminCall('GET', '/v1/voice/engine')).text) as { state: string }).state === 'ready') break;
        await sleep(25_000); out('FAST ONE FIRST ' + (await world.adminCall('GET', '/v1/voice/engine')).text.slice(0, 200));
      }
      const file = join(world.daemon.home, 'config', 'voice.yaml'); const was = await readFile(file, 'utf8').catch(() => '');
      await writeFile(file, was + (was === '' || was.endsWith('\n') ? '' : '\n') + 'machineEngine: ' + process.env.RIG_ENGINE + '\n'); await sleep(3000);
      out('ENGINE PICK ' + (await world.adminCall('GET', '/v1/voice/engine')).text.slice(0, 500));
    }
    if (both) {
      // What a person does in Settings: both installs pressed, and the call begun the moment speech is ready.
      await world.adminCall('POST', '/v1/voice/engine/install', {}); const one = process.env.RIG_ORDER === '1'; if (!one && process.env.RIG_NO_REPLY !== '1') await world.adminCall('POST', '/v1/voice/reply-voice/install', {});
      const state = async (p: string): Promise<string> => (JSON.parse((await world.adminCall('GET', p)).text) as { state: string }).state;
      if (one) { for (const t = Date.now(); Date.now() - t < 300_000 && (await state('/v1/voice/engine')) !== 'ready'; await sleep(100)); await world.adminCall('POST', '/v1/voice/reply-voice/install', {}); }
      for (const t = Date.now(); Date.now() - t < 300_000; await sleep(100)) if ((await state('/v1/voice/engine')) === 'ready' && (process.env.RIG_WAIT_REPLY !== '1' || process.env.RIG_NO_REPLY === '1' || (await state('/v1/voice/reply-voice')) === 'ready')) break;
      out('at the press: speech ' + (await state('/v1/voice/engine')) + ', reply ' + (await state('/v1/voice/reply-voice')));
    }
    // Spoken by the machine up to now, by its own log; the JavaScript of each thread; the native memory by kind of mapping.
    const spoken = async (): Promise<number> => (await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8')).split('\n').reduce((sum, l) => { try { const j = JSON.parse(l) as { message: string; fields?: { audioMs?: number } }; return j.message === 'voice.stream.spoke' ? sum + (j.fields?.audioMs ?? 0) : sum; } catch { return sum; } }, 0) / 1000;
    const script = async (pid: number): Promise<string> => { const last = new Map<string, { total: number; used: number; external: number; buffers: number }>(); for (const l of (await readFile('/tmp/ranee-js.' + pid, 'utf8').catch(() => '')).split('\n')) { try { const j = JSON.parse(l); last.set(j.who, j); } catch {} } const m = (n: number) => Math.round(n / 1048576); let all = 0; const parts = [...last].map(([who, j]) => { all += j.total; return who.replace('.worker', '') + ' ' + m(j.total) + '/' + m(j.used) + '/' + m(j.external) + '/' + m(j.buffers); }); return 'JS heaps ' + m(all) + ' (total/used/external/buffers: ' + parts.join(', ') + ')'; };
    const kinds = async (pid: number): Promise<string> => { let kind = 'other'; const kb: Record<string, number> = {}; for (const l of (await readFile('/proc/' + pid + '/smaps', 'utf8').catch(() => '')).split('\n')) { const h = /^([0-9a-f]+)-([0-9a-f]+) \S+ \S+ \S+ \S+\s*(.*)$/u.exec(l); if (h !== null) { const from = BigInt('0x' + h[1]), name = h[3] ?? ''; const size = Number(BigInt('0x' + h[2]) - from) / 1048576; kind = name === '[heap]' ? 'heap' : name.startsWith('/') ? 'file' : name.startsWith('[anon:') ? name.slice(6, -1).replace(/[0-9]+/gu, '') : from % 67108864n === 0n && size <= 64 ? 'arena' : size >= 32 ? 'big' : 'small'; } const a = /^Anonymous:\s+(\d+)/u.exec(l); if (a !== null) kb[kind] = (kb[kind] ?? 0) + Number(a[1]); } return 'KINDS ' + Object.entries(kb).filter(([, v]) => v > 2048).sort((a, b) => b[1] - a[1]).map(([k, v]) => k + ' ' + Math.round(v / 1024)).join(' '); };
    const before = await mem(); const during = top; top = 0;
    out('AT THE PRESS ' + show(before) + ' | ' + (before === undefined ? '' : await kinds(before.pid)));
    const pressed = Date.now(); from = pressed;
    if (process.env.RIG_ORDER === '1') setTimeout(() => void Bun.$`rm -f /tmp/fy-hold`.nothrow(), 4_000);
    await page.evaluate(() => { const w = window as unknown as { __arm: (x: number) => void }; w.__arm(0); }); await button().click();
    await page.waitForFunction(() => (document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '').includes('Listening'), null, { timeout: 300_000 });
    { const v = JSON.parse((await world.adminCall('GET', '/v1/voice/engine')).text) as { label?: string; loaded?: boolean; runtime?: unknown; choice?: { selected?: string } }; out('ENGINE RUNNING ' + JSON.stringify({ picked: v.choice?.selected, loaded: v.loaded, runtime: v.runtime, label: v.label }).slice(0, 700)); }
    const took = Date.now() - pressed; await sleep(2500); { const m = await mem(); if (m !== undefined) out('LOADED ' + show(m) + ' | ' + (await kinds(m.pid))); } const long = await say('long');
    world.talk?.transcript.append(['<voice>Okay, I look at the login redirect now, and then I run all the tests again for you.</voice>']); await sleep(8000);
    const short = await say('short'); must('the first call hears both sentences', !long.startsWith('NOTHING') && !short.startsWith('NOTHING'), JSON.stringify(usersIn(await transcript())).slice(0, 700));
    out('ROW first call' + (both ? ' (both installed in Settings)' : ' (Talk pressed on a computer without speech)') + ' | process at the press: ' + (before === undefined ? 'none' : 'anon ' + before.anon) + ' | highest anon before the press ' + during + ' | Listening after ' + took + ' ms | highest anon from the press on ' + top + ' MB | ' + (await loaded()));
    const minutes = Number(process.env.RIG_MINUTES ?? '0');
    if (minutes > 0) {
      const began = Date.now(), all: number[] = []; let turns = 0, lost = 0, row = Date.now();
      top = 0;
      while (Date.now() - began < minutes * 60_000) {
        const heard = await say(turns % 2 === 0 ? 'long' : 'short'); turns += 1; if (heard.startsWith('NOTHING')) lost += 1; out('TURN ' + turns + ' ' + heard + ' | ' + JSON.stringify(usersIn(await transcript()).at(-1)).slice(0, 260));
        world.talk?.transcript.append(['<voice>Okay, number ' + turns + '. I look at the login redirect now, and then I run all the tests again for you, and I tell you what I found.</voice>']);
        await sleep(9000);
        if (Date.now() - row >= 60_000) { const m = await mem(); all.push(top); out('MINUTE ' + Math.round((Date.now() - began) / 60_000) + ' | turns ' + turns + ' lost ' + lost + ' | highest anon in it ' + top + ' | ' + show(m) + ' | spoken ' + Math.round(await spoken()) + ' s'); if (m !== undefined) { out('MINUTE  ' + (await script(m.pid)) + ' | ' + (await kinds(m.pid))); } top = m?.anon ?? 0; row = Date.now(); if (m !== undefined) await writeFile('/proc/' + m.pid + '/clear_refs', '5').catch(e => out('NO RESET ' + String(e))); }
      }
      must('every sentence of the long call was heard', lost === 0, turns + ' turns, ' + lost + ' lost');
      out('LONG highest anon by minute ' + all.join(' '));
    }
    { const m = await mem(); if (m !== undefined) out('THREADS ' + (/^Threads:\s+(\d+)/mu.exec(await readFile('/proc/' + m.pid + '/status', 'utf8'))?.[1] ?? '?') + ' | allowed processors ' + (/^Cpus_allowed_list:\s+(\S+)/mu.exec(await readFile('/proc/' + m.pid + '/status', 'utf8'))?.[1] ?? '?') + ' | ' + show(m)); }
    out('LINE by second from the press ' + line.map(x => x ?? '-').join(' ').slice(0, 700));
    out('PROGRAMS ' + marks.join(' > '));
    out('LETGO ' + (await lines(zero, /^voice\.host\.|\.ready$|\.loaded$/u)).join(' ; ').slice(0, 1500));
    { const raw = (await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8')).split('\n'); for (const l of raw) { try { const j = JSON.parse(l) as { at: string; message: string; fields?: unknown }; if (/^voice\.(speaker|keywords|host|lock|gate|stream)\b|^voice\.(engine|reply)\.(ready|loaded)/u.test(j.message)) out('LOG +' + ((Date.parse(j.at) - zero) / 1000).toFixed(2) + ' ' + j.message + ' ' + JSON.stringify(j.fields ?? {}).slice(0, 150)); } catch {} } out('PRESSED +' + ((pressed - zero) / 1000).toFixed(2)); }
    if (process.env.RIG_SHORT === '1') await close(); else { const end = await close(); await sleep(66_000); must('and the program is gone after a minute', (await mem()) === undefined, 'closed at ' + ((end - zero) / 1000).toFixed(0) + ' s'); }
    if (process.env.RIG_QUEUE === '1') for (const l of (await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8')).split('\n')) { try { const j = JSON.parse(l) as { at: string; message: string; fields?: unknown }; if (Date.parse(j.at) > pressed && /mailbox|queue|deliver|interrupt|typed|send|composer|turn|stop/iu.test(j.message) && !/^voice\.(reply|engine)/u.test(j.message)) out('Q +' + ((Date.parse(j.at) - zero) / 1000).toFixed(2) + ' ' + j.message + ' ' + JSON.stringify(j.fields ?? {}).slice(0, 300)); } catch {} }
    clearInterval(sampler); out('END bad=' + bad);
  });
});
