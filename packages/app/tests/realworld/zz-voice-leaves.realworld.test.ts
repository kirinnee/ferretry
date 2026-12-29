/** THROWAWAY RIG (never merged): when does the page say "Listening", when does the microphone really deliver sound, and what arrives of a clip said N s after "Listening". */
import { afterAll, beforeAll, describe, setDefaultTimeout, test } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { chatUrl } from './bad-network/chat.ts';
import { startWorld, type World } from './bad-network/world.ts';
import { LIVE_VOICE_SETTINGS_FORMAT } from '../../../plugins/voice/app/lib/voice-chat/live-settings.ts';
import { pageSettled } from '../support/browser/index.ts';

setDefaultTimeout(6_000_000);
const DAEMON = process.env.FY_VOICE_E2E_FYD ?? '';
const IDLE_FILE = process.env.RIG_IDLE_FILE ?? '';
const REPEATS = Number(process.env.RIG_REPEATS ?? '3');
const LIVE_FORMAT = LIVE_VOICE_SETTINGS_FORMAT;
const LABEL = process.env.RIG_LABEL ?? '?';
const CLIP = join(import.meta.dir, '../../../plugins/voice/tests/realworld/dev/speed-bench/clip-5s.wav');
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
const out = (line: string): void => console.log(`LEAVES|${LABEL}|${line}`);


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
    return dest.stream;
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

  test('one minute after the last call', async () => {
    await writeFile(IDLE_FILE, '');
    await until('/v1/voice/engine');
    await until('/v1/voice/reply-voice');
    const models = async (): Promise<string> => (await Bun.$`find ${world.daemon.home} -type f "(" -path "*kws-zipformer*" -o -path "*speaker-titanet*" ")" -printf "%s %P\n"`.nothrow().text()).split('\n').filter(Boolean).map(l => l.replace(/^(\d+) .*?((?:kws-zipformer|speaker-titanet).*)$/u, '$2=$1')).sort().join(' ');
    const wait = Date.now(); let had = '', same = 0;
    while (Date.now() - wait < 240_000 && same < 8) { await sleep(1000); const now = await models(); same = now === had && /kws-zipformer.*encoder/u.test(now) && /speaker-titanet/u.test(now) ? same + 1 : 0; had = now; }
    must('both models are on the disk', same >= 8, Math.round((Date.now() - wait) / 1000) + ' s');
    out('models after ' + Math.round((Date.now() - wait) / 1000) + ' s: ' + had);
    const told = async (since: number): Promise<string[]> => (await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8')).split('\n').flatMap(l => { try { const j = JSON.parse(l) as { at: string; message: string; fields?: Record<string, unknown> }; if (Date.parse(j.at) < since || !/^voice\.(engine|reply|speaker|keywords|detector|host)\.|^voice\.stream\.(lone|held|dropped|sent|speaker)/u.test(j.message)) return []; const f = j.fields ?? {}; return ['+' + ((Date.parse(j.at) - since) / 1000).toFixed(1) + 's ' + j.message.slice(6) + (f.engine === undefined ? '' : '(' + String(f.engine) + ', ' + String(f.reason) + ')') + (f.code === undefined ? '' : '(' + String(f.code) + ')')]; } catch { return []; } });
    // This daemon's own voice process: it runs from this run's own program, so its path names it.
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
    let top = 0, busy = false;
    const sampler = setInterval(() => { if (busy) return; busy = true; void mem().then(m => { top = Math.max(top, m?.anon ?? 0); }).finally(() => { busy = false; }); }, 500);
    const look = async (what: string): Promise<void> => { out('MEM ' + what + ': ' + show(await mem()) + ' | highest anon since the last look ' + top + ' MB'); top = 0; };
    await look('installed, no call yet');
    await page.goto(chatUrl(world));
    await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 });
    await sleep(2500);
    let t = await open(); const first = t;
    await listening();
    out('call 1 listens after ' + (Date.now() - t) + ' ms');
    const long = await say('long'); must('call 1 hears the long sentence', !long.startsWith('NOTHING'), long);
    const warm = await say('short'); must('call 1, all loaded, hears the short sentence (control)', !warm.startsWith('NOTHING'), warm);
    world.talk?.transcript.append(['<voice>Okay, I look at it now.</voice>']);
    await sleep(6000);
    const came = await told(first);
    must('the lock and the stop words are loaded in call 1', ['speaker.loaded', 'keywords.loaded'].every(e => came.some(l => l.includes(e))), (await loaded()) + ' | ' + came.join(' '));
    await look('in call 1, all loaded');
    const end = await close();
    await sleep(45_000);
    must('45 s after the call nothing has left', !(await told(end)).some(l => l.includes('idle_unload')), (await loaded()) + ' | ' + (await told(end)).join(' '));
    await sleep(27_000);
    const gone = await told(end);
    must('72 s after the call all four have left', ['engine', 'reply', 'speaker', 'keywords'].every(e => gone.some(l => l.includes(e + '.idle_unload'))) && /hearing false speaking false/u.test(await loaded()), (await loaded()) + ' | ' + gone.join(' '));
    await look('72 s after call 1, all left');
    t = await open(); const second = t;
    await listening();
    const took = Date.now() - t;
    const word = await say('short'); must('a call after that loads again and hears the short sentence', !word.startsWith('NOTHING'), 'listens after ' + took + ' ms, ' + word);
    await sleep(3000);
    const back = await told(second);
    must('and the lock and the stop words are loaded again', ['speaker.loaded', 'keywords.loaded'].every(e => back.some(l => l.includes(e))), (await loaded()) + ' | ' + back.join(' '));
    await look('in call 2, loaded a second time');
    const last = await close(); await sleep(72_000); const left = await told(last);
    must('and all four leave again', ['engine', 'reply', 'speaker', 'keywords'].every(e => left.some(l => l.includes(e + '.idle_unload'))), (await loaded()) + ' | ' + left.join(' '));
    await look('72 s after call 2');
    t = await open(); await listening(); out('call 3 listens after ' + (Date.now() - t) + ' ms (the voice process was there)');
    const again = await say('short'); must('call 3 hears the short sentence', !again.startsWith('NOTHING'), again);
    await look('in call 3, loaded a third time');
    const third = await close(); await sleep(72_000); await look('72 s after call 3'); await sleep(33_000);
    const none = await mem(); must('105 s after the call the voice process is gone', none === undefined, show(none) + ' | ' + (await told(third)).slice(-8).join(' ')); top = 0;
    t = await open(); await listening(); out('call 4 listens after ' + (Date.now() - t) + ' ms (the voice process was NOT there)');
    const fresh = await say('short'); must('call 4, from a new process, hears the short sentence', !fresh.startsWith('NOTHING'), fresh);
    await look('in call 4, a new process'); clearInterval(sampler);
    const full = await mem(); const stopAt = Date.now(); await world.daemon.stop();
    let after = await mem(); while (after !== undefined && Date.now() - stopAt < 15_000) { await sleep(200); after = await mem(); }
    must('Ferretry stopped in a call, all loaded: the voice process is gone', full !== undefined && after === undefined, 'before ' + show(full) + '; ' + (Date.now() - stopAt) + ' ms after the stop began: ' + show(after));
    out('END bad=' + bad);
  });
});
