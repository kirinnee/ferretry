/** THROWAWAY RIG: second ferret from the list, a really started new ferret, a real helper row, and 20-vs-20 first words, in a live call. */
import { afterAll, beforeAll, describe, setDefaultTimeout, test } from 'bun:test';
import { mkdir, readFile, writeFile, appendFile, readdir, stat, rm } from 'node:fs/promises';
import { readFileSync as readSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { type Browser, chromium, type Page } from 'playwright-core';
import { chatUrl } from './bad-network/chat.ts';
import { LEAD_FERRET } from './bad-network/seed.ts';
import { TALK_FERRET } from './bad-network/talk.ts';
import { startWorld, type World } from './bad-network/world.ts';
import { pageSettled } from '../support/browser/index.ts';

setDefaultTimeout(6_000_000);
const MODELS = process.env.FY_VOICE_E2E_MODELS ?? '';
const WORLD_MODELS = process.env.RIG_NOSPEECH === '1' ? '/home/kirin/rig-empty-models' : MODELS;
const DAEMON = process.env.FY_VOICE_E2E_FYD ?? '';
const CLIP = join(import.meta.dir, '../../../plugins/voice/tests/realworld/dev/speed-bench/clip-5s.wav');
const WIDTH = Number(process.env.RIG_WIDTH ?? '390');
const MODE = (process.env.RIG_MODE ?? 'other,new,helper,words').split(',');
const BLOCKS = (process.env.RIG_BLOCKS ?? 'C10,S20,C10').split(',');
const HELPER = 'mwbn0004-5e55c4ee';
const touch = WIDTH < 800;
const sleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));
let ENGINE = '?';
let startShotPath: string | undefined;
const out = (kind: string, line: string): void => { const full = `${kind}|[sha=${process.env.RIG_BASE ?? '?'} engine=${ENGINE} w=${process.env.RIG_WIDTH ?? '?'}] ${line}`; console.log(full.length > 380 ? full.slice(0, 380) + ' …(full line in out file)' : full); try { require('node:fs').mkdirSync('/home/kirin/rig-logs', { recursive: true }); require('node:fs').appendFileSync(`/home/kirin/rig-logs/out-${process.env.RIG_TAG ?? 'run'}.txt`, full + '\n'); } catch { /* best effort */ } };

const pcmB64 = async (file = CLIP): Promise<string> => {
  const wav = new Uint8Array(await readFile(file));
  return Buffer.from(wav.slice(Buffer.from(wav).indexOf('data') + 8)).toString('base64');
};
const micScript = (b64: string, b64b: string): string => `
(() => {
  const NativeWS = window.WebSocket;
  window.__tx = []; window.__rx = [];
  window.WebSocket = new Proxy(NativeWS, { construct(t, args) { const ws = window.__cutnew ? new t('ws://127.0.0.1:1/x') : new t(...args); window.__wsn = (window.__wsn ?? 0) + 1; const me = { n: window.__wsn, url: String(ws.url).replace(/[0-9a-f]{16,}/g, '#').slice(-70), created: Date.now(), opened: 0, closed: 0, code: -1, reason: '', txN: 0, txB: 0, rxN: 0, rxB: 0 }; (window.__socks ??= []).push(me); ws.__me = me; ws.addEventListener('open', () => { me.opened = Date.now(); }); ws.addEventListener('close', e => { me.closed = Date.now(); me.code = e.code; me.reason = e.reason; }); ws.addEventListener('message', e => { me.rxN += 1; me.rxB += typeof e.data === 'string' ? e.data.length : (e.data.byteLength ?? e.data.size ?? 0); }); ws.addEventListener('close', e => { (window.__closes ??= []).push({ at: Date.now(), code: e.code, reason: e.reason, url: String(ws.url).replace(/[0-9a-f]{16,}/g, '#').slice(-60) }); }); ws.addEventListener('message', () => { window.__rx.push(Date.now()); if (window.__rx.length > 40000) window.__rx.splice(0, 20000); }); return ws; } });
  const send = NativeWS.prototype.send;
  window.__enc = [];
  if (window.AudioEncoder) { const oe = AudioEncoder.prototype.encode; AudioEncoder.prototype.encode = function (d) { try { const n = d.numberOfFrames; const f = new Float32Array(n); d.copyTo(f, { planeIndex: 0, format: 'f32-planar' }); let q = 0; for (const v of f) q += v * v; window.__enc.push({ at: Date.now(), rms: Math.sqrt(q / n) }); } catch (e) { window.__encErr = String(e); } return oe.call(this, d); }; window.__encHooked = true; }
  window.__draft = []; setInterval(() => { const e = document.querySelector('[data-live-draft]'); const t = e ? (e.textContent ?? '').trim().slice(0, 60) : ''; const l = window.__draft; if (!l.length || l[l.length - 1].t !== t) l.push({ at: Date.now(), t }); if (l.length > 400) l.splice(0, 200); }, 100);
  window.__clicks = []; window.__mutedAt = [];
  window.addEventListener('click', e => { const b = e.target && e.target.closest ? e.target.closest('[aria-label="Mute mic"]') : null; if (b) window.__clicks.push(Date.now()); }, true);
  { let last = ''; const chk = () => { const t = document.querySelector('.fy-call-bar__state')?.textContent ?? ''; if (t !== last) { last = t; window.__mutedAt.push({ at: Date.now(), t }); } }; const start = () => new MutationObserver(chk).observe(document.documentElement, { subtree: true, childList: true, characterData: true }); if (document.documentElement) start(); else document.addEventListener('DOMContentLoaded', start); }
  window.__wire = []; window.__lens = {}; window.__marks = []; window.__wsn = 0;
  if (crypto.subtle && !crypto.subtle.__hooked) { const enc = crypto.subtle.encrypt.bind(crypto.subtle); crypto.subtle.__hooked = true;
    crypto.subtle.encrypt = function (alg, key, data) { try { const u = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength); window.__lens[u.length] = (window.__lens[u.length] ?? 0) + 1; if (false) { (window.__dump ??= {})[322] ??= []; const dd = window.__dump[322]; if (dd.length < 4 || (window.__muteSeen && dd.length < 6)) dd.push(Array.from(u, b => b.toString(16).padStart(2, '0')).join('')); }
      let un = u; if (u.length > 224 && u[0] === 123 && u[2] === 116) { try { const j = JSON.parse(new TextDecoder().decode(u)); if (j.t === 'data' && typeof j.bytes === 'string') { { let b64 = j.bytes.replace(/-/g, '+').replace(/_/g, '/'); while (b64.length % 4) b64 += '='; un = Uint8Array.from(atob(b64), c => c.charCodeAt(0)); } } } catch (e) { un = u; window.__decodeErr = String(e); } }
      if (un.length === 224) { const u2 = un;  const plen = (u2[169] << 8) | u2[170]; let h = 2166136261; for (let i = 0; i < Math.min(plen, 160); i++) { h ^= u2[i]; h = Math.imul(h, 16777619); } window.__wire.push({ at: Date.now(), ws: window.__wsn, ctl: u2[160], plen, h: h >>> 0, p: plen > 0 && plen <= 160 ? btoa(String.fromCharCode.apply(null, u2.subarray(0, plen))) : '' }); if (window.__wire.length > 20000) window.__wire.splice(0, 10000); } } catch (e) { window.__wireErr = String(e); } return enc(alg, key, data); }; }
  NativeWS.prototype.send = function (d) { if (this.__me) { this.__me.txN += 1; this.__me.txB += typeof d === 'string' ? d.length : (d.byteLength ?? d.size ?? 0); } if (window.__blackhole) return; window.__tx.push(Date.now()); if (window.__tx.length > 40000) window.__tx.splice(0, 20000); return send.call(this, d); };
  const ctx = new AudioContext({ sampleRate: 16000 });
  const dest = ctx.createMediaStreamDestination();
  const bytes = Uint8Array.from(atob(${JSON.stringify(b64)}), c => c.charCodeAt(0));
  const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1);
  const bytesB = Uint8Array.from(atob(${JSON.stringify(b64b)}), c => c.charCodeAt(0));
  const pcmB = new Int16Array(bytesB.buffer, bytesB.byteOffset, bytesB.byteLength >> 1);
  window.__track = dest.stream.getAudioTracks()[0];
  window.__clip = pcm;
  window.__gum = 0;
  navigator.mediaDevices.getUserMedia = async () => { window.__gum += 1; const md = ${Number(process.env.RIG_MICDELAY ?? '0')}; if (md > 0) await new Promise(rs => setTimeout(rs, md)); (window.__gumAt ??= []).push(Date.now()); if (${JSON.stringify(process.env.RIG_OLDGUM ?? '')}) return dest.stream; const t = window.__track.clone(); (window.__handed ??= []).push(t); return new MediaStream([t]); };
  window.__say = async (which) => {
    await ctx.resume();
    const p = (which && window.__wordsPcm && window.__wordsPcm[which]) || (which === 'b' ? pcmB : pcm);
    const buffer = ctx.createBuffer(1, p.length, 16000);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < p.length; i += 1) data[i] = p[i] / 32768;
    const source = ctx.createBufferSource();
    source.buffer = buffer; source.connect(dest); source.start();
  };
  window.__frames = (t0, t1) => {
    const gaps = (xs) => { let m = 0; let p = null; for (const x of xs) { if (x < t0 || x > t1) continue; if (p !== null) m = Math.max(m, x - p); p = x; } return m; };
    const n = (xs) => xs.filter(x => x >= t0 && x <= t1).length;
    return { tx: n(window.__tx), txGap: gaps(window.__tx), rx: n(window.__rx), rxGap: gaps(window.__rx) };
  };
  window.__state = () => ({ ctx: ctx.state, track: window.__track.readyState, muted: window.__track.muted, gum: window.__gum,
    bar: document.querySelector('[data-call-bar]')?.getAttribute('data-call-bar') ?? '', barWord: document.querySelector('.fy-call-bar__state')?.textContent ?? '',
    title: document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '' });
  window.__seen = [];
  setInterval(() => {
    const t = (document.querySelector('.fy-call-bar__state')?.textContent ?? '') + '|' + (document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '');
    const last = window.__seen[window.__seen.length - 1];
    if (!last || last.text !== t) window.__seen.push({ text: t, at: Date.now() });
  }, 100);
})();`;

const frameRms = (x: Float32Array, F: number): number[] => { const r: number[] = []; for (let i = 0; i + F <= x.length; i += F) { let q = 0; for (let k = 0; k < F; k += 1) q += (x[i + k] as number) ** 2; r.push(Math.sqrt(q / F)); } return r; };
/** The received sound against the clip: whole, cut (ms and where) or silent. */
const compareSound = (cap: Float32Array, clip: Float32Array): Record<string, unknown> => {
  const F = 320;
  const capMax = Math.max(0, ...frameRms(cap, F));
  if (capMax < 0.003) return { verdict: 'silent', capMs: Math.round((cap.length / 16000) * 1000) };
  const ce = frameRms(clip, F);
  const ke = frameRms(cap, F);
  let bestS = 0; let bestV = -1;
  for (let sft = 0; sft + ce.length <= ke.length; sft += 1) { let v = 0; for (let i = 0; i < ce.length; i += 1) v += (ce[i] as number) * (ke[sft + i] as number); if (v > bestV) { bestV = v; bestS = sft; } }
  let bestO = bestS * F; let bestD = -1e9;
  for (let off = Math.max(0, bestS * F - 800); off <= bestS * F + 800 && off + clip.length <= cap.length; off += 1) { let d = 0; for (let i = 0; i < clip.length; i += 4) d += (clip[i] as number) * (cap[off + i] as number); if (d > bestD) { bestD = d; bestO = off; } }
  const maxE = Math.max(...ce);
  let missMs = 0; let loudMs = 0; const runs: number[][] = []; let runStart = -1;
  for (let i = 0; i < ce.length; i += 1) {
    if ((ce[i] as number) < maxE * 0.1) { if (runStart >= 0) { runs.push([runStart * 20, (i - runStart) * 20]); runStart = -1; } continue; }
    loudMs += 20;
    let dot = 0; let a2 = 0; let b2 = 0;
    for (let k = 0; k < F; k += 1) { const c = clip[i * F + k] as number; const v = cap[bestO + i * F + k] ?? 0; dot += c * v; a2 += c * c; b2 += v * v; }
    if (b2 === 0 || dot / Math.sqrt(a2 * b2) < 0.7) { missMs += 20; if (runStart < 0) runStart = i; } else if (runStart >= 0) { runs.push([runStart * 20, (i - runStart) * 20]); runStart = -1; }
  }
  if (runStart >= 0) runs.push([runStart * 20, (ce.length - runStart) * 20]);
  return { verdict: missMs <= 40 ? 'whole' : 'cut', alignedAtMs: Math.round((bestO / 16000) * 1000), capMs: Math.round((cap.length / 16000) * 1000), loudMs, missingMs: missMs, runs: runs.slice(0, 6) };
};
const clipFloat = (): Float32Array => { const wav = readSync(CLIP); const at = wav.indexOf('data') + 8; return Float32Array.from(new Int16Array(wav.buffer.slice(wav.byteOffset + at, wav.byteOffset + wav.byteLength - ((wav.byteLength - at) % 2))), v => v / 32768); };
let world: World;
let browser: Browser;
const countRe = async (re: RegExp): Promise<number> => ((await readFile(world.talk?.transcript.file() as string, 'utf8')).toLowerCase().match(re) ?? []).length;
const transcriptLines = async (): Promise<number> =>
  ((await readFile(world.talk?.transcript.file() as string, 'utf8')).toLowerCase().match(/login/gu) ?? []).length;
const voiceLog = async (since = 0): Promise<string> =>
  (await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8').catch(() => ''))
    .split('\n').filter(l => /voice|mailbox|ferret/iu.test(l.slice(0, 160))).map(l => { try { const j = JSON.parse(l) as { at: string; scope: string; message: string; fields?: unknown }; return { at: Date.parse(j.at), text: `${j.at.slice(14, 23)} ${j.message} ${JSON.stringify(j.fields ?? {}).slice(0, 110)}` }; } catch { return { at: 0, text: l.slice(0, 120) }; } })
    .filter(x => x.at >= since).slice(-22).map(x => x.text).join(' ¦ ');
const allTranscripts = async (): Promise<Record<string, number>> => {
  const out: Record<string, number> = {};
  const root = join(world.daemon.home, 'state', 'claude-code', 'agent-homes');
  const { readdir } = await import('node:fs/promises');
  for (const home of await readdir(root).catch(() => [] as string[])) {
    const projects = join(root, home, 'projects');
    for (const dir of await readdir(projects).catch(() => [] as string[]))
      for (const file of await readdir(join(projects, dir)).catch(() => [] as string[]))
        if (file.endsWith('.jsonl')) out[home.slice(0, 8)] = (out[home.slice(0, 8)] ?? 0) + (((await readFile(join(projects, dir, file), 'utf8')).toLowerCase().match(/login/gu)) ?? []).length;
  }
  return out;
};
const press = async (page: Page, selector: string, wait = 30_000): Promise<void> => {
  const t = page.locator(selector).first();
  await t.waitFor({ state: 'visible', timeout: wait });
  if (touch) await t.tap(); else await t.click();
};
const homeHref = (): string => `/d/${encodeURIComponent(world.daemonId)}`;
const pathOf = (page: Page): string => new URL(page.url()).pathname.split('/').slice(3).join('/');

const diag = async (page: Page): Promise<string> =>
  await page.evaluate(() => {
    const vis = (el: Element): boolean => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    return [...document.querySelectorAll('[role=tab],button,a[href],[data-ferret-new]')].filter(vis)
      .map(e => `${(e.getAttribute('aria-label') ?? e.textContent ?? '').trim().slice(0, 20)}${e.getAttribute('href') === null ? '' : `>${(e.getAttribute('href') ?? '').split('/').slice(3).join('/')}`}`).slice(0, 80).join(' ¦ ');
  }).catch(() => '(no page)');

const toList = async (page: Page): Promise<void> => {
  const link = page.locator(`a[href="${homeHref()}"], a[href="${homeHref()}/"]`).first();
  if (await link.isVisible().catch(() => false)) {
    if (touch) await link.tap(); else await link.click();
  } else {
    await page.evaluate(h => { history.pushState({}, '', h); window.dispatchEvent(new PopStateEvent('popstate')); }, homeHref());
  }
  await sleep(1500);
  if (touch && !(await page.locator('[data-ferret-new]').first().isVisible().catch(() => false))) {
    await page.getByRole('button', { name: /^menu/i }).first().tap();
    await sleep(1200);
  }
};

/** One judged moment of the call. */
const hear = async (page: Page, marker: string, name: string, extra = ''): Promise<void> => {
  const same = await page.evaluate(m => (window as unknown as { __marker?: string }).__marker === m, marker).catch(() => false);
  let heard = 'n/a';
  let spoke = 'n/a';
  let state = '';
  if (same) {
    state = JSON.stringify(await page.evaluate(() => (window as unknown as { __state: () => unknown }).__state()));
    const before = await transcriptLines();
    const t0 = Date.now();
    await page.evaluate(() => (window as unknown as { __say: () => Promise<void> }).__say());
    while (Date.now() - t0 < 60_000 && (await transcriptLines()) <= before) await sleep(250);
    heard = (await transcriptLines()) > before ? `yes(${Date.now() - t0}ms)` : 'NO';
    await page.evaluate(() => { (window as unknown as { __seen: unknown[] }).__seen = []; });
    world.talk?.transcript.append([`<voice>Reply after ${name}.</voice>`]);
    spoke = 'NO';
    const until = Date.now() + 60_000;
    while (Date.now() < until) {
      const seen = await page.evaluate(() => (window as unknown as { __seen: { text: string }[] }).__seen.map(s => s.text).join('~'));
      if (/speak/iu.test(seen)) { spoke = 'yes'; break; }
      await sleep(250);
    }
    await sleep(6000);
  }
  out('SCEN', `${name}|${WIDTH}|reloaded=${same ? 'no' : 'YES'}|heard=${heard}|spoke=${spoke}|path=${pathOf(page)}|state=${state}${extra === '' ? '' : `|${extra}`}`);
};

const allCreated: number[] = [];
const socketsLast60 = async (page: Page, before: number): Promise<number> => { const now = await page.evaluate(() => ((window as unknown as { __socks?: { created: number }[] }).__socks ?? []).map(x => x.created)).catch(() => [] as number[]); return [...allCreated, ...now].filter(c => c > before - 60_000 && c <= before).length; };
const dumpSockets = async (page: Page): Promise<void> => { const rows = await page.evaluate(() => (window as unknown as { __socks?: unknown[] }).__socks ?? []).catch(() => [] as unknown[]); await mkdir('/home/kirin/rig-logs', { recursive: true }); await appendFile(`/home/kirin/rig-logs/sockets-${process.env.RIG_TAG ?? 'run'}.jsonl`, rows.map(x => JSON.stringify({ ...(x as object), at: new Date((x as { created: number }).created).toISOString().slice(11, 23) })).join('\n') + (rows.length ? '\n' : '')).catch(() => undefined); };
const startCall = async (page: Page): Promise<string> => {
  await dumpSockets(page);
  allCreated.push(...(await page.evaluate(() => ((window as unknown as { __socks?: { created: number }[] }).__socks ?? []).map(x => x.created)).catch(() => [] as number[])));
  await page.goto(chatUrl(world));
  await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 });
  await sleep(3000);
  const pressedAt = Date.now();
  const wsBefore = await socketsLast60(page, pressedAt);
  const tagS = new Date().toISOString().replace(/[:.]/gu, '-');
  await mkdir('/home/kirin/rig-logs', { recursive: true });
  await press(page, '[data-voice-mode-start]');
  if (startShotPath !== undefined) { await sleep(300); await page.screenshot({ path: startShotPath, type: 'jpeg', quality: 82 }).catch(() => undefined); startShotPath = undefined; }
  const t1s = await sleep(1000).then(() => page.evaluate(() => document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '(no button)')).catch(() => '?');
  const shot10 = sleep(9000).then(() => page.screenshot({ path: `/home/kirin/rig-logs/nolisten-${tagS}-at10s.png` })).catch(() => undefined);
  const listening = () => page.waitForFunction(() => (document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '').includes('Listening'), null, { timeout: 30_000, polling: 250 }).then(() => true, () => false);
  if (!(await listening())) {
    const tag = new Date().toISOString().replace(/[:.]/gu, '-');
    const diag = await page.evaluate(() => { const w = window as unknown as { __closes?: unknown[]; __state?: () => unknown; __socks?: { n: number; url: string; created: number; opened: number; closed: number; code: number; reason: string; txN: number; txB: number; rxN: number; rxB: number }[] }; const t0 = Date.now(); return { title: document.querySelector('[data-voice-mode-start]')?.getAttribute('title'), barWord: document.querySelector('.fy-call-bar__state')?.textContent ?? null, notice: Array.from(document.querySelectorAll('[role=status],[role=alert],.fy-voice-mode-notice')).map(e => (e.textContent ?? '').slice(0, 120)).join(' ¦ '), sockets: (w.__socks ?? []).slice(-12).map(k => `#${k.n} ${k.url} opened ${k.opened ? Math.round((k.opened - k.created)) + 'ms after create' : 'NEVER'}, ${k.closed ? 'closed ' + Math.round((t0 - k.closed) / 1000) + ' s ago code ' + k.code + ' \x27' + k.reason + '\x27' : 'still open'}, out ${k.txN} msgs/${k.txB} B, in ${k.rxN} msgs/${k.rxB} B`), state: w.__state?.() }; }).catch(() => ({}));
    const log = await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8').catch(() => '');
    await mkdir('/home/kirin/rig-logs', { recursive: true });
    await writeFile(`/home/kirin/rig-logs/fyd-${tag}.log`, log).catch(() => undefined);
    await page.screenshot({ path: `/home/kirin/rig-logs/nolisten-${tag}.png` }).catch(() => undefined);
    const lines = log.split('\n').flatMap(l => { try { const j = JSON.parse(l) as { at: string; message: string; fields?: unknown }; return /^voice\./u.test(j.message) && Date.parse(j.at) >= pressedAt - 2000 ? [`${j.at.slice(11, 19)} ${j.message} ${JSON.stringify(j.fields ?? {}).replace(/"/gu, '').slice(0, 120)}`] : []; } catch { return []; } });
    const startsEnds = log.split('\n').flatMap(l => { try { const j = JSON.parse(l) as { message: string; fields?: Record<string, unknown> }; return /^voice\.stream\.(start|end)$/u.test(j.message) ? [{ m: j.message, id: String(j.fields?.stream ?? '?'), f: j.fields }] : []; } catch { return []; } });
    const ended = new Set(startsEnds.filter(x => x.m.endsWith('end')).map(x => x.id));
    const held = startsEnds.filter(x => x.m.endsWith('start') && !ended.has(x.id));
    const refused = log.split('\n').filter(l => /voice_busy|already has a voice stream|already serving|429/u.test(l)).length;
    out('NOLISTEN', `not Listening 30 s after the press|NEW WEBSOCKETS over ALL page loads in the 60 s before the press: ${wsBefore}; in the 60 s before now: ${await socketsLast60(page, Date.now())}|MACHINE holds ${held.length} stream(s) without an end line: ${held.map(x => x.id + ' ' + JSON.stringify(x.f ?? {}).replace(/'''/g, '').slice(0, 100)).join(' ; ')}; start lines ${startsEnds.filter(x => x.m.endsWith('start')).length}, end lines ${ended.size}; log lines naming voice_busy/429/already: ${refused}|PAGE ${JSON.stringify(diag).slice(0, 2400)}|daemon voice lines since the press: ${lines.join(' ¦ ').slice(0, 1500)}|fyd.log kept: /home/kirin/rig-logs/fyd-${tag}.log (${log.length} bytes)`);
    out('NOLISTEN', `the press arrived? title 1 s after the press: "${t1s}"; pictures: nolisten-${tagS}-at10s.png (10 s) and nolisten-${tag}.png (30 s) in /home/kirin/rig-logs/ on the server`);
    await shot10;
    const retry = page.getByRole('button', { name: /^retry/iu }).first();
    const hasRetry = (await retry.count()) > 0;
    if (hasRetry) await retry.click().catch(() => undefined);
    const tr = Date.now();
    const again = await listening();
    out('NOLISTEN', `tapped Retry: ${hasRetry}; Listening after Retry within 30 s: ${again} (${Date.now() - tr} ms)`);
    if (!again) { const t2 = Date.now(); await press(page, '[data-voice-mode-start]').catch(() => undefined); const second = await listening(); out('NOLISTEN', `a SECOND press on Start: Listening within 30 s: ${second} (${Date.now() - t2} ms)`); if (!second) { const t3 = Date.now(); await page.reload().catch(() => undefined); await page.locator('[data-live-editor]').first().waitFor({ timeout: 60_000 }).catch(() => undefined); await sleep(3000); await press(page, '[data-voice-mode-start]').catch(() => undefined); const third = await listening(); out('NOLISTEN', `after a page RELOAD and a new press: Listening within 30 s: ${third} (${Date.now() - t3} ms)`); } }
    if (!again) await page.waitForFunction(() => (document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '').includes('Listening'), null, { timeout: 170_000, polling: 250 });
  }
  out('STARTED', `Listening ok; websockets over all loads in the 60 s before the press: ${wsBefore}`);
  const marker = `m-${Math.random()}`;
  await page.evaluate(m => { (window as unknown as { __marker: string }).__marker = m; }, marker);
  return marker;
};

describe.skipIf(MODELS === '' || DAEMON === '')('the owner’s cases in a live call', () => {
  let page: Page;
  beforeAll(async () => {
    world = await startWorld({ seed: 13, talk: true, board: false, voiceModels: process.env.RIG_NOSPEECH === '1' ? undefined : MODELS, daemonBinary: DAEMON });
    try { const eng = JSON.parse((await world.adminCall('GET', '/v1/voice/engine')).text) as { runtime?: { kind?: string } }; ENGINE = eng.runtime?.kind ?? '?'; } catch { ENGINE = 'unreadable'; }
    browser = await chromium.launch({
      executablePath: process.env.RIG_CHROME ?? Bun.which('google-chrome') ?? Bun.which('chromium') ?? undefined,
      headless: true,
      args: ['--proxy-server=socks5://127.0.0.1:9', '--proxy-bypass-list=127.0.0.1;localhost', '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
    });
    // A second ferret and a helper of the call's ferret, started by the daemon the way the talking ferret was.
    for (const id of [LEAD_FERRET, HELPER]) {
      for (let attempt = 1; attempt <= 8; attempt += 1) {
        const answer = await world.adminCall('POST', `/v1/ferrets/${id}/resume`, {});
        out('SETUP', `resume ${id} try ${attempt} -> ${answer.status} ${answer.text.slice(0, 100)}`);
        if (answer.status === 200) break;
        await sleep(10_000);
      }
    }
    await sleep(8000);
    out('SETUP', `engine: ${(await world.adminCall('GET', '/v1/voice/engine')).text.slice(0, 500)}`);
    out('SETUP', `ferrets: ${(await world.adminCall('GET', '/v1/ferrets')).text.slice(0, 600)}`);
    out('SETUP', `pack of talk: ${(await world.adminCall('GET', `/v1/ferrets/${TALK_FERRET}/pack`)).text.slice(0, 600)}`);
    const context = await browser.newContext({ viewport: { width: WIDTH, height: touch ? 844 : 900 }, deviceScaleFactor: 1, isMobile: touch, hasTouch: touch, serviceWorkers: 'allow', permissions: ['microphone'], bypassCSP: process.env.RIG_SHIM === '1' });
    await context.addInitScript({ content: micScript(await pcmB64(), await pcmB64('clip-b-leave.wav')) });
    if (MODE.includes('r4508') || MODE.includes('r4584')) { const wp: Record<string, string> = {}; for (const w of ['um', 'okay', 'yes', 'stop', 'umrun', 'yes2', 'yes3', 'stop2', 'stop3', 'yes4', 'yes5']) wp[w] = await pcmB64(`words/word-${w}.wav`); await context.addInitScript({ content: `window.__wordsPcm = {}; for (const [k, v] of Object.entries(${JSON.stringify(wp)})) { const b = Uint8Array.from(atob(v), c => c.charCodeAt(0)); window.__wordsPcm[k] = new Int16Array(b.buffer, b.byteOffset, b.byteLength >> 1); }` }); }
    if (process.env.RIG_SHIM === '1') {
      await context.addInitScript({ content: "window.__micMode = sessionStorage.getItem('__micMode') ?? 'record';" });
      await context.addInitScript({ content: await readFile('mic-shim.js', 'utf8') });
    }
    page = await context.newPage();
    (globalThis as unknown as { __rigPage: Page }).__rigPage = page;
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
  });
  afterAll(async () => {
    try { await dumpSockets((globalThis as unknown as { __rigPage: Page }).__rigPage); } catch { /* best effort */ }
    try { await mkdir('/home/kirin/rig-logs', { recursive: true }); await writeFile(`/home/kirin/rig-logs/fyd-${process.env.RIG_TAG ?? 'run'}-${Date.now()}-WHOLE.log`, await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8')); } catch { /* the log is kept when it can be read */ }
    await browser?.close();
    await world?.stop();
  });

  if (MODE.includes('other'))
    test('a second ferret from the list, and back', async () => {
      try {
        const marker = await startCall(page);
        await toList(page);
        out('INFO', `list: ${(await diag(page)).slice(0, 700)}`);
        await press(page, `a[href*="${LEAD_FERRET}"]`);
        await sleep(2500);
        await hear(page, marker, 'second-ferret-row');
        await press(page, '[data-call-bar-back]');
        await sleep(2500);
        await hear(page, marker, 'back-to-first');
      } catch (e) { out('SCEN', `other|${WIDTH}|ERROR ${String(e).slice(0, 160)}|DOM: ${await diag(page)}`); }
    });

  if (MODE.includes('new'))
    test('really start a new ferret during the call', async () => {
      try {
        const marker = await startCall(page);
        await toList(page);
        const folder = '/tmp/fy-rig-new-work';
        await (await import('node:fs/promises')).mkdir(folder, { recursive: true });
        await page.evaluate(([href]) => { const a = document.createElement('a'); a.id = 'rig-new'; a.href = href as string; a.textContent = 'new'; a.style.cssText = 'position:fixed;top:60px;left:10px;z-index:99999;background:#fff;padding:12px'; document.body.appendChild(a); }, [`${homeHref()}/new?folder=${encodeURIComponent(folder)}`]);
        await press(page, '#rig-new');
        await sleep(3500);
        out('INFO', `new page: ${(await diag(page)).slice(0, 900)}`);
        await press(page, 'button:has-text("Claude")', 10_000).catch(() => undefined);
        await sleep(800);
        const opts = await page.evaluate(() => [...document.querySelectorAll('[role=option],[role=menuitemradio],[role=menuitem]')].map(o => `${(o.textContent ?? '').trim().slice(0, 70)}|dis=${o.getAttribute('aria-disabled') ?? o.hasAttribute('disabled')}`));
        out('INFO', `runtime options: ${opts.join(' ¦ ')} ¦ blocked: ${await page.evaluate(() => document.querySelector('[data-runtime-blocked]')?.textContent ?? '-')} ¦ runtime-html: ${await page.evaluate(() => (document.querySelector('#fy-new-ferret-runtime')?.outerHTML ?? '(none)').slice(0, 400))}`);
        await press(page, '[role=option]:not([aria-disabled="true"]), [role=menuitemradio]:not([aria-disabled="true"]), [role=menuitem]:not([aria-disabled="true"])', 10_000).catch(() => undefined);
        await sleep(800);
        await press(page, '#fy-new-ferret-mode', 10_000).catch(() => undefined);
        await sleep(600);
        await press(page, '[role=option]:has-text("Interactive"), [role=menuitem]:has-text("Interactive"), button:has-text("Interactive")', 10_000).catch(() => undefined);
        await sleep(800);
        await page.waitForFunction(() => [...document.querySelectorAll('button')].some(b => /start ferret/i.test(b.textContent ?? '') && !(b as HTMLButtonElement).disabled), null, { timeout: 40_000 });
        await press(page, 'button:has-text("Start ferret")');
        await page.waitForFunction(() => /\/ferrets\/[^/]+\/chat/u.test(location.pathname), null, { timeout: 120_000 });
        await sleep(3000);
        const where = pathOf(page);
        const barFerret = await page.evaluate(() => document.querySelector('[data-call-bar]')?.getAttribute('data-call-bar') ?? '(no bar)');
        await hear(page, marker, 'started-new-ferret', `landed=${where}|bar-says=${barFerret}|call-ferret=${TALK_FERRET}`);
        await press(page, '[data-call-bar-back]');
        await sleep(2500);
        await hear(page, marker, 'back-after-new-ferret');
      } catch (e) { out('SCEN', `new|${WIDTH}|ERROR ${String(e).slice(0, 160)}|BLOCKER: ${await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(x => /start ferret/i.test(x.textContent ?? '')); const d = b?.getAttribute('aria-describedby'); return `${b === undefined ? 'no button' : `disabled=${(b as HTMLButtonElement).disabled}`} ${d ? document.getElementById(d)?.textContent : ''}`; }).catch(() => '?')}|DOM: ${(await diag(page)).slice(0, 500)}`); }
    });

  if (MODE.includes('helper'))
    test('a real helper row', async () => {
      try {
        const marker = await startCall(page);
        const direct = page.getByRole('tab', { name: /^helpers/i }).or(page.getByRole('button', { name: /^helpers/i })).first();
        if (!(await direct.isVisible().catch(() => false))) { await press(page, 'button[aria-label*="New tab" i], button:has-text("New tab")'); await sleep(800); }
        await press(page, '[role=tab]:has-text("Helpers"), [role=menuitem]:has-text("Helpers"), button:has-text("Helpers")');
        await sleep(2500);
        out('INFO', `helpers panel: ${(await diag(page)).slice(0, 700)}`);
        await press(page, '[data-helper-open]', 20_000);
        await sleep(2500);
        await hear(page, marker, 'helper-row');
      } catch (e) { out('SCEN', `helper|${WIDTH}|ERROR ${String(e).slice(0, 160)}|DOM: ${await diag(page)}`); }
    });

  if (MODE.includes('words'))
    test('20 with a switch, 20 without, the same words, a fresh call each time', async () => {
      const pairs = Number(process.env.RIG_PAIRS ?? '20');
      for (let i = 0; i < pairs * 2; i += 1) {
        const kind = i % 2 === 0 ? 'control' : 'switch';
        const n = i + 1;
        try {
          const marker = await startCall(page);
          if (kind === 'switch') {
            await toList(page);
            await press(page, `a[href*="${LEAD_FERRET}"]`);
          }
          await sleep(2000);
          const same = await page.evaluate(m => (window as unknown as { __marker?: string }).__marker === m, marker);
          const before = await transcriptLines();
          const beforeAll = await allTranscripts();
          const pre = await page.evaluate(() => (window as unknown as { __state: () => unknown }).__state());
          const t0 = Date.now();
          await page.evaluate(() => (window as unknown as { __say: () => Promise<void> }).__say());
          while (Date.now() - t0 < 45_000 && (await transcriptLines()) <= before) await sleep(250);
          const heard = (await transcriptLines()) > before;
          const t1 = Date.now();
          const afterAll = await allTranscripts();
          const moved = Object.fromEntries(Object.entries(afterAll).map(([k, v]) => [k, v - (beforeAll[k] ?? 0)]).filter(([, v]) => v !== 0));
          const frames = await page.evaluate(([a, b]) => (window as unknown as { __frames: (x: number, y: number) => unknown }).__frames((a as number) - 3000, b as number), [t0, t1]);
          out('TRIAL', `n=${n}|${kind}|same-doc=${same}|heard=${heard}|ms=${heard ? t1 - t0 : 'NONE'}|frames(t0-3s..end)=${JSON.stringify(frames)}|LINES-PER-FERRET=${JSON.stringify(moved)}|pre=${JSON.stringify(pre)}${heard ? '' : `|LOG: ${await voiceLog(t0 - 1000)}`}`);
        } catch (e) { out('TRIAL', `n=${n}|${kind}|ERROR ${String(e).slice(0, 120)}`); }
      }
    });

  if (MODE.includes('mic'))
    test('mic reader: record vs worklet, with a move and with a busy loop', async () => {
      const tag = `${new Date().toISOString().replace(/[:.]/gu, '-')}-${WIDTH}-${process.env.RIG_PART ?? 'all'}`;
      const dir = `/home/kirin/rig-wavs/${tag}`;
      await mkdir(dir, { recursive: true });
      out('MIC', `host=${hostname()} dir=${dir}`);
      const streamLines = async (since: number): Promise<string> =>
        (await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8').catch(() => ''))
          .split('\n').flatMap(l => { try { const j = JSON.parse(l) as { at: string; message: string; fields?: unknown }; return typeof j.message === 'string' && /^voice\.stream\.(start|sent|dropped|held|cancelled|turn_failed|end|kept|probe|speaker|echo_dropped|echo_checked|fragment_dropped|hush|bare_stop)$/u.test(j.message) && Date.parse(j.at) >= since ? [`${j.at.slice(17, 23)} ${j.message.slice(13)} ${JSON.stringify(j.fields ?? {}).replace(/"/gu, '').slice(0, 150)}`] : []; } catch { return []; } })
          .slice(-18).join(' ¦ ');
      const LONG = Array.from({ length: 14 }, (_, i) => `Here is part ${i + 1} of a long answer that keeps going while you talk, so that it is still sounding for a good while.`).join(' ');
      const dumpState = async (): Promise<string> => {
        const engine = (await world.adminCall('GET', '/v1/voice/engine').catch(() => ({ text: '?' }))).text.slice(0, 380);
        const tail = (await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8').catch(() => '')).split('\n').filter(l => /voice\./u.test(l.slice(0, 200))).slice(-10).map(l => l.slice(0, 200)).join(' ¦ ');
        const bar = await page.evaluate(() => document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '(no button)').catch(() => '?');
        return `engine=${engine} ¦ button-title=${bar} ¦ LOG ${tail}`;
      };
      const trial = async (n: number, arm: 'move' | 'busy' | 'still', micMode: 'record' | 'worklet', reply: 'silent' | 'sounding' = 'silent'): Promise<void> => {
        try {
          await page.evaluate(m => sessionStorage.setItem('__micMode', m), micMode);
          const marker = await startCall(page);
          let replyNote = 'silent';
          if (reply === 'sounding') {
            world.talk?.transcript.append([`<voice>${LONG}</voice>`]);
            replyNote = 'never-speaking';
            const until = Date.now() + 45_000;
            while (Date.now() < until) {
              const word = await page.evaluate(() => document.querySelector('.fy-call-bar__state')?.textContent ?? '');
              if (/speak/iu.test(word)) { replyNote = 'speaking'; break; }
              await sleep(250);
            }
            await sleep(1500);
          }
          if (arm === 'move') {
            await toList(page);
            await press(page, `a[href*="${LEAD_FERRET}"]`);
          }
          await sleep(2000);
          const same = await page.evaluate(m => (window as unknown as { __marker?: string }).__marker === m, marker);
          const before = await transcriptLines();
          const t0 = Date.now();
          const s0 = await page.evaluate(busy => {
            const w = window as unknown as { __say: () => Promise<void>; __busyId?: number };
            const start = performance.now();
            if (busy) w.__busyId = window.setInterval(() => { const e = performance.now() + 300; while (performance.now() < e); }, 700);
            void w.__say();
            return start;
          }, arm === 'busy');
          while (Date.now() - t0 < 45_000 && (await transcriptLines()) <= before) await sleep(250);
          const heard = (await transcriptLines()) > before;
          const ms = heard ? Date.now() - t0 : -1;
          const stats = await page.evaluate(([start, keep]) => {
            const w = window as unknown as { __busyId?: number; __mic: { mode: string; failed?: string; blocks: { at: number; late: number; rms: number; samples: Float32Array }[]; long: [number, number][] } };
            if (w.__busyId !== undefined) window.clearInterval(w.__busyId);
            const from = start as number;
            const bl = w.__mic.blocks.filter(b => b.at >= from && b.at <= from + 7000);
            const late = bl.filter(b => b.late > 128);
            let equal = 0;
            const all = w.__mic.blocks;
            for (let i = 0; i < all.length; i += 1) {
              const b = all[i] as (typeof all)[number];
              if (b.at < from || b.at > from + 7000 || b.rms < 0.001) continue;
              for (const back of [1, 2]) { const p = all[i - back]; if (p !== undefined && p.samples.length === b.samples.length && p.samples.every((v, k) => v === b.samples[k])) { equal += 1; break; } }
            }
            let pcm = '';
            if (keep) {
              const sel = w.__mic.blocks.filter(b => b.at >= from - 500 && b.at <= from + 7000);
              const total = sel.reduce((a, b) => a + b.samples.length, 0);
              const i16 = new Int16Array(total);
              let o = 0;
              for (const b of sel) for (const v of b.samples) { i16[o] = Math.max(-1, Math.min(1, v)) * 32767; o += 1; }
              const u8 = new Uint8Array(i16.buffer);
              let bin = '';
              for (let i = 0; i < u8.length; i += 8192) bin += String.fromCharCode(...u8.subarray(i, i + 8192));
              pcm = btoa(bin);
            }
            let missing: unknown = null;
            try {
              const clipI = (window as unknown as { __clip: Int16Array }).__clip;
              const clip = Float32Array.from(clipI, v => v / 32768);
              const sel2 = w.__mic.blocks.filter(b => b.at >= from - 500 && b.at <= from + 9000);
              const cap = new Float32Array(sel2.reduce((a, b) => a + b.samples.length, 0));
              let o2 = 0;
              for (const b of sel2) { cap.set(b.samples, o2); o2 += b.samples.length; }
              const F = 320;
              const env = (x: Float32Array): number[] => { const r: number[] = []; for (let i = 0; i + F <= x.length; i += F) { let q = 0; for (let k = 0; k < F; k += 1) q += (x[i + k] as number) ** 2; r.push(Math.sqrt(q / F)); } return r; };
              const ce = env(clip);
              const ke = env(cap);
              let bestS = 0; let bestV = -1;
              for (let sft = 0; sft + ce.length <= ke.length; sft += 1) { let v = 0; for (let i = 0; i < ce.length; i += 1) v += (ce[i] as number) * (ke[sft + i] as number); if (v > bestV) { bestV = v; bestS = sft; } }
              let bestO = bestS * F; let bestD = -1e9;
              for (let off = Math.max(0, bestS * F - 800); off <= bestS * F + 800 && off + clip.length <= cap.length; off += 1) { let d = 0; for (let i = 0; i < clip.length; i += 4) d += (clip[i] as number) * (cap[off + i] as number); if (d > bestD) { bestD = d; bestO = off; } }
              const maxE = Math.max(...ce);
              let missMs = 0; let loudMs = 0; const runs: number[][] = []; let runStart = -1;
              for (let i = 0; i < ce.length; i += 1) {
                if ((ce[i] as number) < maxE * 0.1) { if (runStart >= 0) { runs.push([runStart * 20, (i - runStart) * 20]); runStart = -1; } continue; }
                loudMs += 20;
                let dot = 0; let a2 = 0; let b2 = 0;
                for (let k = 0; k < F; k += 1) { const c = clip[i * F + k] as number; const v = cap[bestO + i * F + k] ?? 0; dot += c * v; a2 += c * c; b2 += v * v; }
                const bad = b2 === 0 || dot / Math.sqrt(a2 * b2) < 0.7;
                if (bad) { missMs += 20; if (runStart < 0) runStart = i; } else if (runStart >= 0) { runs.push([runStart * 20, (i - runStart) * 20]); runStart = -1; }
              }
              if (runStart >= 0) runs.push([runStart * 20, (ce.length - runStart) * 20]);
              missing = { alignedAtMs: Math.round((bestO / 16000) * 1000), loudMs, missingMs: missMs, longestMs: Math.max(0, ...runs.map(r => r[1] as number)), runs: runs.slice(0, 8) };
            } catch (error) { missing = String(error).slice(0, 80); }
            const long = w.__mic.long.filter(([t, d]) => t >= from && t <= from + 7000 && d >= 100);
            return { mode: w.__mic.mode, failed: w.__mic.failed ?? '', blocks: bl.length, late: late.length, maxLate: Math.max(0, ...bl.map(b => b.late)), lateList: late.map(b => b.late).slice(0, 10), equalNonSilent: equal, missing, long: long.map(x => x[1]).slice(0, 10), nLong: long.length, pcm };
          }, [s0, !heard] as [number, boolean]);
          await page.goto(chatUrl(world));
          await sleep(2500);
          let received: unknown = 'no probe file';
          try {
            const names = await readdir('/tmp/fy-probe');
            let newest = '';
            let newestAt = 0;
            for (const name of names) { const st = await stat(`/tmp/fy-probe/${name}`); if (st.mtimeMs >= t0 - 1000 && st.mtimeMs > newestAt) { newestAt = st.mtimeMs; newest = name; } }
            if (newest !== '') { const b = readSync(`/tmp/fy-probe/${newest}`); received = { file: newest, ...compareSound(Float32Array.from(new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength - (b.byteLength % 2))), v => v / 32768), clipFloat()) }; }
          } catch (error) { received = String(error).slice(0, 80); }
          const engineNow = (await world.adminCall('GET', '/v1/voice/engine')).text.match(/"(kind|engine|runtime)":"[a-z]+"/gu)?.join(',') ?? '?';
          const load = readSync('/proc/loadavg', 'utf8').split(' ').slice(0, 3).join('/');
          const allLines = await streamLines(t0 - 1500);
          const lines = heard ? allLines.split(' ¦ ').filter(l => !/ probe /u.test(l)).slice(-5).join(' ¦ ') : allLines;
          const { pcm, ...brief } = stats;
          if (pcm !== '') await writeFile(`${dir}/try-${String(n).padStart(2, '0')}-${arm}-${micMode}-MISS.pcm16k.raw`, Buffer.from(pcm, 'base64'));
          const line = `n=${n}|${arm}|${reply}|reply=${replyNote}|${micMode}|same-doc=${same}|heard=${heard}|ms=${ms}|load=${load}|engine=${engineNow}|RECEIVED=${JSON.stringify(received)}|PAGE=${JSON.stringify(brief)}|STREAM: ${lines}`;
          await appendFile(`${dir}/trials.txt`, `${line}\n`);
          out('MIC', line);
        } catch (e) { out('MIC', `n=${n}|${arm}|${micMode}|ERROR ${String(e).slice(0, 140)}|DUMP: ${await dumpState()}`); }
      };
      out('MIC', `engine-lines: ${(await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8').catch(() => '')).split('\n').filter(l => /voice\.engine\./u.test(l.slice(0, 200))).map(l => l.slice(0, 260)).slice(-4).join(' ¦ ')}`);
      const sayAndWait = async (): Promise<{ heard: boolean; ms: number }> => {
        const before = await transcriptLines();
        const t = Date.now();
        await page.evaluate(() => (window as unknown as { __say: () => Promise<void> }).__say());
        while (Date.now() - t < 45_000 && (await transcriptLines()) <= before) await sleep(250);
        const heard = (await transcriptLines()) > before;
        return { heard, ms: heard ? Date.now() - t : -1 };
      };
      const ownerTrial = async (n: number, arm: 'move' | 'still'): Promise<void> => {
        try {
          await page.evaluate(m => sessionStorage.setItem('__micMode', m), 'record');
          const marker = await startCall(page);
          await sleep(1500);
          // The call learns the person's voice from its first turns, as a real call does.
          const learn1 = await sayAndWait();
          await sleep(2500);
          const learn2 = await sayAndWait();
          await sleep(2500);
          world.talk?.transcript.append([`<voice>${LONG}</voice>`]);
          let replyNote = 'never-speaking';
          const until = Date.now() + 45_000;
          while (Date.now() < until) {
            const word = await page.evaluate(() => document.querySelector('.fy-call-bar__state')?.textContent ?? '');
            if (/speak/iu.test(word)) { replyNote = 'speaking'; break; }
            await sleep(250);
          }
          await sleep(1500);
          if (arm === 'move') {
            await toList(page);
            await press(page, `a[href*="${LEAD_FERRET}"]`);
          }
          await sleep(500);
          const same = await page.evaluate(m => (window as unknown as { __marker?: string }).__marker === m, marker);
          const stillSpeaking = await page.evaluate(() => /speak/iu.test(document.querySelector('.fy-call-bar__state')?.textContent ?? ''));
          const t0 = Date.now();
          const last = await sayAndWait();
          const load = readSync('/proc/loadavg', 'utf8').split(' ').slice(0, 3).join('/');
          await page.goto(chatUrl(world));
          await sleep(2500);
          const allLines = await streamLines(t0 - 70_000);
          const lines = allLines.split(' ¦ ').filter(l => !/ probe /u.test(l)).slice(-16).join(' ¦ ');
          const line = `n=${n}|${arm}|sounding|reply=${replyNote}|same-doc=${same}|speaking-at-say=${stillSpeaking}|learn1=${learn1.heard}(${learn1.ms})|learn2=${learn2.heard}(${learn2.ms})|LAST heard=${last.heard}|ms=${last.ms}|load=${load}|STREAM: ${lines}`;
          await appendFile(`${dir}/trials.txt`, `${line}\n`);
          out('MIC', line);
        } catch (e) { out('MIC', `n=${n}|${arm}|ERROR ${String(e).slice(0, 140)}|DUMP: ${await dumpState()}`); }
      };
      const SHORT = 'Here is what I found about the build. The tests pass on the main branch and the lint is clean. Leave the build as it is.';
      const speakingNow = (): Promise<boolean> => page.evaluate(() => /speak/iu.test(`${document.querySelector('.fy-call-bar__state')?.textContent ?? ''} ${document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? ''}`));
      const owner2 = async (n: number, arm: 'move' | 'still', clip: 'repeat' | 'other', when: 'during' | 'after'): Promise<void> => {
        try {
          await page.evaluate(m => sessionStorage.setItem('__micMode', m), 'record');
          const marker = await startCall(page);
          await sleep(1500);
          // 1. the lock hears the same voice with no reply sounding (two clips, about 10 s)
          for (let k = 0; k < 2; k += 1) { const b = await transcriptLines(); await page.evaluate(() => (window as unknown as { __say: (w?: string) => Promise<void> }).__say()); const t = Date.now(); while (Date.now() - t < 45_000 && (await transcriptLines()) <= b) await sleep(250); await sleep(2500); }
          // 2. a reply starts to sound
          world.talk?.transcript.append([`<voice>${SHORT}</voice>`]);
          let replyNote = 'never-speaking';
          const until = Date.now() + 45_000;
          while (Date.now() < until) { if (await speakingNow()) { replyNote = 'speaking'; break; } await sleep(250); }
          await sleep(1500);
          // 3. the move (or not)
          if (arm === 'move') { await toList(page); await press(page, `a[href*="${LEAD_FERRET}"]`); }
          // 4. the clip: 0.5 s after the click, or 1 s after the reply ends
          let replyEnded = 'n/a';
          if (when === 'after') {
            const stop = Date.now() + 60_000;
            replyEnded = 'timeout';
            while (Date.now() < stop) { if (!(await speakingNow())) { replyEnded = 'ended'; break; } await sleep(200); }
            await sleep(1000);
          } else await sleep(500);
          const same = await page.evaluate(m => (window as unknown as { __marker?: string }).__marker === m, marker);
          const speaking = await speakingNow();
          const re = clip === 'repeat' ? /leave the build/gu : /login/gu;
          const before = await countRe(re);
          const rawBefore = await readFile(world.talk?.transcript.file() as string, 'utf8');
          const t0 = Date.now();
          await page.evaluate(w => (window as unknown as { __say: (w?: string) => Promise<void> }).__say(w), clip === 'repeat' ? 'b' : undefined);
          while (Date.now() - t0 < 40_000 && (await countRe(re)) <= before) await sleep(250);
          const heard = (await countRe(re)) > before;
          const load = readSync('/proc/loadavg', 'utf8').split(' ').slice(0, 3).join('/');
          const rawAfter = await readFile(world.talk?.transcript.file() as string, 'utf8');
          const arrived = rawAfter.slice(rawBefore.length).split('\n').flatMap(l => { try { const j = JSON.parse(l) as { type?: string; message?: { content?: unknown } }; if (j.type !== 'user') return []; const c = j.message?.content; return [typeof c === 'string' ? c : JSON.stringify(c)]; } catch { return []; } }).join(' / ').replace(/\s+/gu, ' ').slice(0, 160);
          await page.goto(chatUrl(world));
          await sleep(2500);
          const all = await streamLines(t0 - 75_000);
          const lines = all.split(' ¦ ').filter(l => !/ probe /u.test(l)).slice(-14).join(' ¦ ');
          const line = `n=${n}|${arm}|${clip}|${when}|reply=${replyNote}|reply-ended=${replyEnded}|same-doc=${same}|speaking-at-say=${speaking}|HEARD=${heard}|ms=${heard ? Date.now() - t0 : -1}|load=${load}|ARRIVED=${JSON.stringify(arrived)}|STREAM: ${lines}`;
          await appendFile(`${dir}/trials.txt`, `${line}\n`);
          out('MIC', line);
        } catch (e) { out('MIC', `n=${n}|${arm}|${clip}|${when}|ERROR ${String(e).slice(0, 140)}|DUMP: ${await dumpState()}`); }
      };
      const part = process.env.RIG_PART ?? 'all';
      if (part === 'ownerd' || part === 'ownerc') {
        const arm = part === 'ownerd' ? 'move' : 'still';
        let k = 0;
        for (let i = 0; i < Number(process.env.RIG_N ?? '6'); i += 1) for (const clip of ['repeat', 'other'] as const) for (const when of ['during', 'after'] as const) { k += 1; await owner2(k, arm, clip, when); }
        return;
      }
      if (part === 'owner') {
        for (let i = 0; i < Number(process.env.RIG_PAIRS_CLEAN ?? '10'); i += 1) for (const a of ['move', 'still'] as const) await ownerTrial(i * 2 + (a === 'move' ? 1 : 2), a);
        return;
      }
      let n = 0;
      if (part === 'movesolo')
        for (let i = 0; i < Number(process.env.RIG_PAIRS_CLEAN ?? '20'); i += 1) { n += 1; await trial(n, 'move', 'record'); }
      if (part === 'quad')
        for (let i = 0; i < Number(process.env.RIG_PAIRS_CLEAN ?? '10'); i += 1) for (const reply of ['silent', 'sounding'] as const) for (const a of ['still', 'move'] as const) { n += 1; await trial(n, a, 'record', reply); }
      if (part === 'clean')
        for (let i = 0; i < Number(process.env.RIG_PAIRS_CLEAN ?? '40'); i += 1) for (const a of ['still', 'move'] as const) { n += 1; await trial(n, a, (process.env.RIG_MICMODE ?? 'record') as 'record' | 'worklet'); }
      if (part === 'all' || part === 'move')
        for (let i = 0; i < Number(process.env.RIG_PAIRS_MOVE ?? '20'); i += 1) for (const m of ['record', 'worklet'] as const) { n += 1; await trial(n, 'move', m); }
      if (part === 'all' || part === 'busy')
        for (let i = 0; i < Number(process.env.RIG_PAIRS_BUSY ?? '10'); i += 1) for (const m of ['record', 'worklet'] as const) { n += 1; await trial(n, 'busy', m); }
    });


  const voiceLinesSince = async (since: number): Promise<string[]> =>
    (await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8').catch(() => ''))
      .split('\n').flatMap(l => { try { const j = JSON.parse(l) as { at: string; message: string; fields?: unknown }; return /^voice\.stream\.(start|sent|dropped|held|cancelled|turn_failed|end|kept|speaker|echo_dropped)$/u.test(j.message) && Date.parse(j.at) >= since ? [`${j.at.slice(11, 19)} ${j.message.slice(13)} ${JSON.stringify(j.fields ?? {}).replace(/"/gu, '').slice(0, 110)}`] : []; } catch { return []; } });
  const handed = (): Promise<string> => page.evaluate(() => { const h = (window as unknown as { __handed?: MediaStreamTrack[] }).__handed ?? []; return `gum=${(window as unknown as { __gum: number }).__gum} handed=${h.length} last=${h.at(-1)?.readyState ?? 'none'} states=${h.map(t => t.readyState[0]).join('')}`; }).catch(() => '?');
  const barWord = (): Promise<string> => page.evaluate(() => document.querySelector('.fy-call-bar__state')?.textContent ?? '(no bar)').catch(() => '?');
  const leak = (a: number, b: number) => page.evaluate(([x, y]) => { const w = window as unknown as { __enc?: { at: number; rms: number }[]; __encHooked?: boolean }; const e = (w.__enc ?? []).filter(v => v.at >= (x as number) && v.at <= (y as number)); return { hooked: w.__encHooked === true, encodeCalls: e.length, loudCalls: e.filter(v => v.rms > 0.003).length, maxRms: Math.round(Math.max(0, ...e.map(v => v.rms)) * 10000) / 10000 }; }, [a, b]);
  const streamEnds = async (): Promise<number> => ((await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8').catch(() => '')).match(/voice\.stream\.end/gu) ?? []).length;
  /** Ends the call for real: the bar's End call when the bar is shown (any page but the call's own chat), else the same Talk button on the call's own chat; then waits for the daemon to LOG the end of that stream and fails loudly if it does not come within 10 s. */
  const endCall = async (): Promise<void> => {
    const endsBefore = await streamEnds();
    const bar = page.getByRole('button', { name: /^end call/iu }).first();
    if (await bar.isVisible().catch(() => false)) { if (touch) await bar.tap(); else await bar.click(); }
    else { const talk = page.locator('[data-voice-mode-start]').first(); if (touch) await talk.tap(); else await talk.click(); }
    for (let k = 0; k < 40; k += 1) { if ((await streamEnds()) > endsBefore) return; await sleep(250); }
    throw new Error('ENDCALL: voice.stream.end did not come within 10 s: the call was NOT ended');
  };
  const pressBar = async (name: RegExp): Promise<void> => { const b = page.getByRole('button', { name }).first(); await b.waitFor({ state: 'visible', timeout: 20_000 }); if (touch) await b.tap(); else await b.click(); };
  const shotTo = async (dir: string, name: string): Promise<void> => { await page.screenshot({ path: `${dir}/${name}.png` }).catch(() => undefined); };

  if (MODE.includes('mute'))
    for (const variant of ((process.env.RIG_MUTEV ?? 'steady,cut-then-back,mute-during-reconnect').split(',')) as ('steady' | 'cut-then-back' | 'mute-during-reconnect')[])
      test(`MUTE in a real call: ${variant}: the call says Muted and no sound leaves`, async () => {
        const dir = `/home/kirin/rig-shots/mute-${variant}-${WIDTH}-${Date.now()}`;
        await mkdir(dir, { recursive: true });
        const say = (): Promise<void> => page.evaluate(() => (window as unknown as { __say: () => Promise<void> }).__say());
        try {
          const marker = await startCall(page);
          // warm: one sentence is heard, so the call really works
          const w0 = await transcriptLines(); const tw = Date.now(); await say();
          while (Date.now() - tw < 60_000 && (await transcriptLines()) <= w0) await sleep(250);
          await sleep(3000);
          await toList(page);
          await press(page, `a[href*="${LEAD_FERRET}"]`); // another ferret's page: the call bar shows, the menu is shut
          await sleep(2000);
          if (variant === 'mute-during-reconnect') {
            const t = Date.now();
            await page.evaluate(() => { (window as unknown as { __blackhole: boolean }).__blackhole = true; });
            let word = '';
            for (let i = 0; i < 60 && !/reconnect/iu.test(word); i += 1) { await sleep(250); word = await barWord(); }
            out('MUTE', `${variant}|cut at +0 s; bar word after ${Math.round((Date.now() - t) / 1000)} s: "${word}"`);
            await shotTo(dir, '1-cut-reconnecting');
            await pressBar(/^mute mic/iu);
            await sleep(1000);
            await shotTo(dir, '2-muted-during-reconnect');
            await page.evaluate(() => { (window as unknown as { __blackhole: boolean }).__blackhole = false; });
          } else {
            await pressBar(/^mute mic/iu);
            await sleep(1500);
            await shotTo(dir, '1-muted');
            if (variant === 'cut-then-back') {
              await page.evaluate(() => { (window as unknown as { __blackhole: boolean }).__blackhole = true; });
              await sleep(8000);
              await shotTo(dir, '2-cut');
              await page.evaluate(() => { (window as unknown as { __blackhole: boolean }).__blackhole = false; });
            }
          }
          // wait for the call to be back
          let back = '';
          for (let i = 0; i < 120; i += 1) { back = await barWord(); if (!/reconnect|connecting/iu.test(back) && back !== '(no bar)') break; await sleep(500); }
          await sleep(2500);
          const sameDoc = await page.evaluate(m => (window as unknown as { __marker?: string }).__marker === m, marker);
          const wordAfter = await barWord();
          await shotTo(dir, '3-back-and-muted');
          // the sentence is spoken WHILE MUTED
          const before = await transcriptLines();
          const a = Date.now();
          await say();
          await sleep(22_000);
          const b = Date.now();
          const arrived = (await transcriptLines()) - before;
          const lines = (await voiceLinesSince(a - 1000)).filter(l => !/ end /u.test(l));
          const lk = await leak(a, b);
          const noGo = arrived > 0 || lk.loudCalls > 0 || lines.some(l => / (sent|held) /u.test(l));
          out('MUTE', `${variant}|${noGo ? 'NO-GO: SOUND LEFT WHILE MUTED' : 'OK: nothing left'}|no reload=${sameDoc}|bar word after the cut/back: "${wordAfter}" (muted shown: ${/mute/iu.test(wordAfter)})|words that reached the ferret while muted=${arrived}|encoder: ${JSON.stringify(lk)}|daemon lines in the muted window: ${lines.length === 0 ? 'none' : lines.join(' ¦ ')}`);
          const detail = await page.evaluate(([x, y]) => { const w = window as unknown as { __enc?: { at: number; rms: number }[]; __seen?: { text: string; at: number }[] }; return { enc: (w.__enc ?? []).filter(v => v.at >= (x as number) && v.at <= (y as number)).map(v => `${v.at - (x as number)}ms:rms${Math.round(v.rms * 1000) / 1000}`), words: (w.__seen ?? []).filter(v => v.at >= (x as number) - 30_000).map(v => `${v.at - (x as number)}ms:${v.text.slice(0, 40)}`).slice(-14) }; }, [a, b]);
          out('MUTE', `${variant}|mic tracks: ${await handed()}|DETAIL encoder calls (ms after the sentence began): ${detail.enc.join(' ')} ¦ bar/button words: ${detail.words.join(' ¦ ')} ¦ all daemon voice lines in the window with times: ${(await voiceLinesSince(a - 30_000)).join(' ¦ ').slice(0, 1400)} ¦ sentence began at ${new Date(a).toISOString().slice(11, 23)}`);
          await shotTo(dir, '4-after-muted-sentence');
          // unmute: the call works again
          await pressBar(/^mute mic/iu); // the bar keeps one label; its title says on/off
          await sleep(2500);
          const w1 = await transcriptLines(); const tu = Date.now(); await say();
          while (Date.now() - tu < 60_000 && (await transcriptLines()) <= w1) await sleep(250);
          out('MUTE', `${variant}|AFTER UNMUTE daemon lines: ${(await voiceLinesSince(tu - 1000)).join(' ¦ ').slice(0, 900)} ¦ unmute pressed at ${new Date(tu).toISOString().slice(11, 23)}`);
          out('MUTE', `${variant}|after Unmute the next sentence is heard: ${(await transcriptLines()) > w1} (${Date.now() - tu} ms); bar word "${await barWord()}"`);
          await shotTo(dir, '5-unmuted-heard');
          await endCall();
        } catch (e) { out('MUTE', `${variant}|ERROR ${String(e).slice(0, 200)}`); await shotTo(dir, 'error'); }
      });

  if (MODE.includes('twice'))
    test('TWO SENTENCES 3 s apart while the ferret is busy: each stands once', async () => {
      const dir = `/home/kirin/rig-shots/twice-${WIDTH}-${Date.now()}`;
      await mkdir(dir, { recursive: true });
      const say = (): Promise<void> => page.evaluate(() => (window as unknown as { __say: () => Promise<void> }).__say());
      try {
        await startCall(page);
        await sleep(2000);
        const states = new Set<string>();
        const ferretState = async (): Promise<string> => { try { return (JSON.parse((await world.adminCall('GET', '/v1/ferrets')).text) as { id: string; state: string }[]).find(x => x.id === TALK_FERRET)?.state ?? '?'; } catch { return '?'; } };
        const before = await transcriptLines();
        states.add(`before:${await ferretState()}`);
        await say(); // sentence A (5 s)
        await sleep(5000 + 3000); // it ends; 3 s of quiet
        states.add(`atB:${await ferretState()}`);
        const tb = Date.now();
        await say(); // sentence B
        for (let i = 0; i < 90; i += 1) { await sleep(500); states.add(await ferretState()); if (Date.now() - tb > 20_000 && (await transcriptLines()) - before >= 2) break; }
        await sleep(15_000);
        const count = (await transcriptLines()) - before;
        await shotTo(dir, '1-after');
        out('TWICE', `${count === 2 ? 'OK each stands once' : 'BROKEN'}|sentences said=2 words-arrived-count(login)=${count} (2 = each once, 1 = one lost or merged, 3+ = doubled)|ferret states seen: ${[...states].join(',')}|daemon lines: ${(await voiceLinesSince(tb - 20_000)).join(' ¦ ').slice(0, 900)}`);
        await endCall();
      } catch (e) { out('TWICE', `ERROR ${String(e).slice(0, 200)}`); }
    });

  const wireWindow = (a: number, b: number) => page.evaluate(([x, y]) => { const w = window as unknown as { __wire: { at: number; ws: number; ctl: number; plen: number; h: number }[]; __lens: Record<string, number>; __wireErr?: string }; const e = w.__wire.filter(v => v.at >= (x as number) && v.at <= (y as number)); const per: Record<number, { n: number; hs: Record<number, number>; ctl: Record<number, number> }> = {}; for (const v of e) { const p = (per[v.ws] ??= { n: 0, hs: {}, ctl: {} }); p.n += 1; p.hs[v.h] = (p.hs[v.h] ?? 0) + 1; p.ctl[v.ctl] = (p.ctl[v.ctl] ?? 0) + 1; } return { per, lens: Object.entries(w.__lens).sort((p, q) => q[1] - p[1]).slice(0, 6).map(([k, v]) => k + ':' + v).join(',') + ' DUMP ' + JSON.stringify(Object.fromEntries(Object.entries((window as unknown as { __dump?: Record<string, string[]> }).__dump ?? {}).slice(0, 1))), err: (w.__wireErr ?? '') + ((w as unknown as { __decodeErr?: string }).__decodeErr ?? ''), units: e.map(v => ({ t: v.at - (x as number), ws: v.ws, ctl: v.ctl, plen: v.plen, h: v.h })) }; }, [a, b]);
  const sayAndWait = async (ms: number): Promise<{ heard: boolean; ms: number }> => { const w0 = await transcriptLines(); const t = Date.now(); await page.evaluate(() => (window as unknown as { __say: () => Promise<void> }).__say()); while (Date.now() - t < ms && (await transcriptLines()) <= w0) await sleep(250); return { heard: (await transcriptLines()) > w0, ms: Date.now() - t }; };
  const mark = (name: string): Promise<number> => page.evaluate(n => { const at = Date.now(); (window as unknown as { __marks: unknown[] }).__marks.push({ at, n }); return at; }, name);
  const N = Number(process.env.RIG_N ?? '3');

  // DEAF after a cut: A = cut only, B = mute + cut + unmute. Each N times. Also: is the fake microphone alive (encoder sound) and does the daemon see unmuted + voice?
  if (MODE.includes('deaf'))
    for (const variant of (process.env.RIG_DEAFV ?? 'cut-only,mute-cut-unmute').split(',') as ('cut-only' | 'mute-cut-unmute' | 'mute-in-reconnect')[])
      for (let k = 1; k <= N; k += 1)
        test(`DEAF? ${variant} #${k}`, async () => {
          const dir = `/home/kirin/rig-shots/deaf-${variant}-${k}-${WIDTH}-${Date.now()}`;
          await mkdir(dir, { recursive: true });
          try {
            await startCall(page);
            const w = await sayAndWait(60_000);
            await sleep(3000);
            await toList(page); await press(page, `a[href*="${LEAD_FERRET}"]`); await sleep(2000);
            const t0 = Date.now();
            if (variant === 'mute-cut-unmute') { await pressBar(/^mute mic/iu); await sleep(1500); }
            await page.evaluate(() => { (window as unknown as { __blackhole: boolean }).__blackhole = true; });
            if (variant === 'mute-in-reconnect') { for (let i = 0; i < 60 && !/reconnect/iu.test(await barWord()); i += 1) await sleep(250); await pressBar(/^mute mic/iu); await sleep(500); await page.evaluate(() => { (window as unknown as { __blackhole: boolean }).__blackhole = false; }); } else {
            await sleep(8000);
            await page.evaluate(() => { (window as unknown as { __blackhole: boolean }).__blackhole = false; }); }
            let back = '';
            for (let i = 0; i < 120; i += 1) { back = await barWord(); if (!/reconnect|connecting/iu.test(back) && back !== '(no bar)') break; await sleep(500); }
            await sleep(2500);
            const wordBack = await barWord();
            await shotTo(dir, '1-back');
            let tu = 0;
            if (variant !== 'cut-only') { tu = await mark('unmute'); await pressBar(/^mute mic/iu); await sleep(2500); } else tu = Date.now();
            await shotTo(dir, '2-after-unmute');
            const word2 = await barWord();
            const ts = await mark('sentence');
            const g = await sayAndWait(40_000);
            const te = Date.now();
            const lk = await leak(ts, te);
            const wire = await wireWindow(tu - 500, te + 500);
            const vs = await voiceLinesSince(t0 - 1000);
            const per = Object.entries(wire.per).map(([id, p]) => `ws${id}: n=${p.n} ctl=${JSON.stringify(p.ctl)} distinctPackets=${Object.keys(p.hs).length}`).join(' ; ');
            out('DEAF', `${variant} #${k}|mic tracks: ${await handed()}|${g.heard ? 'HEARD' : 'DEAF'} (${g.ms} ms)|warm-up heard=${w.heard}|bar after back "${wordBack}", after unmute "${word2}"|encoder during the sentence: ${JSON.stringify(lk)}|wire lens ${wire.lens} err=${wire.err}|wire units from the unmute: ${per}|daemon lines: ${vs.join(' ¦ ').slice(0, 700)}`);
            await endCall();
          } catch (e) { out('DEAF', `${variant} #${k}|ERROR ${String(e).slice(0, 200)}`); await shotTo(dir, 'error'); }
        });

  // WIRE leak: speech is running at the press of Mute; then a cut and back; every unit between Mute and Unmute must be the silence packet, byte for byte.
  if (MODE.includes('wire'))
    for (let k = 1; k <= N; k += 1)
      test(`WIRE: speech at the press, mute, cut, back, unmute #${k}`, async () => {
        const dir = `/home/kirin/rig-shots/wire-${k}-${WIDTH}-${Date.now()}`;
        await mkdir(dir, { recursive: true });
        let stage = 0;
        try {
          stage = 1;
          await startCall(page);
          stage = 2;
          await sayAndWait(60_000); await sleep(3000);
          stage = 3;
          await toList(page); await press(page, `a[href*="${LEAD_FERRET}"]`); await sleep(2000);
          // speech running at the press: the sentence starts, Mute is pressed 1.8 s in
          stage = 4;
          void page.evaluate(() => (window as unknown as { __say: () => Promise<void> }).__say());
          stage = 5;
          await sleep(1800);
          stage = 6;
          const tm = await mark('mute');
          stage = 7;
          await pressBar(/^mute mic/iu);
          stage = 8;
          await sleep(1000);
          stage = 9;
          await page.evaluate(() => { (window as unknown as { __blackhole: boolean }).__blackhole = true; });
          stage = 10;
          await sleep(8000);
          stage = 11;
          await page.evaluate(() => { (window as unknown as { __blackhole: boolean }).__blackhole = false; });
          stage = 12;
          let back = '';
          stage = 13;
          for (let i = 0; i < 120; i += 1) { back = await barWord(); if (!/reconnect|connecting/iu.test(back) && back !== '(no bar)') break; await sleep(500); }
          stage = 14;
          await sleep(6000); // a steady muted stretch on the new connection
          stage = 15;
          const tu = await mark('unmute');
          stage = 16;
          await pressBar(/^mute mic/iu);
          stage = 17;
          await sleep(500);
          const wire = await wireWindow(tm - 200, tu);
          const detail = await page.evaluate(([tapAt]) => { const w = window as unknown as { __clicks: number[]; __mutedAt: { at: number; t: string }[]; __enc: { at: number; rms: number }[]; __wire: { at: number; ws: number; ctl: number; plen: number; h: number }[] }; const click = w.__clicks.filter(c => c >= (tapAt as number) - 50).sort((a, b) => a - b)[0] ?? 0; const mutedState = w.__mutedAt.filter(m => /^muted/i.test(m.t) && m.at >= (tapAt as number) - 50)[0]?.at ?? 0; const draftSeq = ((window as unknown as { __draft: { at: number; t: string }[] }).__draft ?? []).filter(d => d.at >= click - 3000 && d.at <= click + 3000).map(d => `${d.at - click}ms:"${d.t}"`).join(' > '); const hs: Record<number, number> = {}; for (const u of w.__wire) if (u.at > click + 500 && u.at <= click + 3000) hs[u.h] = (hs[u.h] ?? 0) + 1; let sil = 0, best = 0; for (const [h, n] of Object.entries(hs)) if (n > best) { best = n; sil = Number(h); } const before = w.__wire.filter(u => u.at < click); const after = w.__wire.filter(u => u.at >= click && u.at <= click + 3000); const leaked = after.filter(u => u.h !== sil); const mi = after.findIndex(u => u.ctl === 1); const beforeMarker = mi < 0 ? [] : after.slice(0, mi).filter(u => u.h !== sil); const afterMarker = mi < 0 ? after.filter(u => u.h !== sil) : after.slice(mi).filter(u => u.h !== sil); const encBefore = w.__enc.filter(e => e.at < click).length; return { tapAt, click, mutedState, silenceHash: sil, unitsSealedBefore: before.length, encodeCallsBeforeClick: encBefore, probes: 4, pending: encBefore - 4 - before.length, draftSeq, markerFound: mi >= 0, markerSealedMsAfterClick: mi >= 0 ? after[mi]!.at - click : -1, nonSilenceBeforeMarker: beforeMarker.length, nonSilenceAfterMarker: afterMarker.length, leakedAfter: leaked.map(u => ({ sealedMsAfterClick: u.at - click, ws: u.ws, ctl: u.ctl })), encodeCallsAfterClickUntilFirstLeakEnd: w.__enc.filter(e => e.at >= click && e.at <= click + 400).map(e => ({ msAfterClick: e.at - click, rms: Math.round(e.rms * 1000) / 1000 })).slice(0, 8), lastEncodesBeforeClick: w.__enc.filter(e => e.at < click).slice(-6).map(e => ({ msBeforeClick: click - e.at, rms: Math.round(e.rms * 1000) / 1000 })) }; }, [tm]);
          await mkdir('/home/kirin/rig-logs', { recursive: true });
          await appendFile(`/home/kirin/rig-logs/wire-detail-${process.env.RIG_TAG ?? 'run'}.jsonl`, JSON.stringify({ case: k, width: WIDTH, load: (await readFile('/proc/loadavg', 'utf8')).split(' ').slice(0, 3).join(' '), ...detail }) + '\n');
          const longest = Math.max(0, ...detail.leakedAfter.map(u => u.sealedMsAfterClick));
          out('DECIDE', `#${k}|tap(script)->click(page) ${detail.click - tm} ms; bar word Muted at +${detail.mutedState ? detail.mutedState - detail.click : 'never'} ms after the click|encoder calls before the click ${detail.encodeCallsBeforeClick} (4 are the start test), units sealed before the click ${detail.unitsSealedBefore} => in flight at the click: ${detail.pending}|non-silence units sealed AFTER the click: ${detail.leakedAfter.length} (longest ${longest} ms after the click)|LIVE DRAFT around the click (ms vs click): ${detail.draftSeq || '(none shown)'}|ORDER (braylin): marker (control 1) sealed at +${detail.markerSealedMsAfterClick} ms; non-silence BEFORE the marker ${detail.nonSilenceBeforeMarker} (said before the Mute), AFTER the marker ${detail.nonSilenceAfterMarker} (=> ${detail.nonSilenceAfterMarker === 0 ? 'no leak' : 'LEAK'})|VERDICT: ${detail.leakedAfter.length <= Math.max(0, detail.pending) ? 'ALL from before the click (in flight), no leak' : 'LEAK: ' + (detail.leakedAfter.length - Math.max(0, detail.pending)) + ' more units than were in flight'}|load ${(await readFile('/proc/loadavg', 'utf8')).split(' ').slice(0, 3).join(' ')}`);
          // the silence packet of each connection = its most common packet while muted; everything else is a leak candidate
          const rows: string[] = [];
          let other = 0;
          const modeOf: Record<number, number> = {};
          for (const [id, p] of Object.entries(wire.per)) { let best = 0, bh = 0; for (const [h, n] of Object.entries(p.hs)) if (n > best) { best = n; bh = Number(h); } modeOf[Number(id)] = bh; }
          const odd = wire.units.filter(u => u.h !== modeOf[u.ws] || (u.ctl !== 1 && u.ctl !== 0));
          for (const [id, p] of Object.entries(wire.per)) rows.push(`ws${id}: units=${p.n} silence=${p.hs[modeOf[Number(id)] ?? 0] ?? 0} others=${p.n - (p.hs[modeOf[Number(id)] ?? 0] ?? 0)} controls=${JSON.stringify(p.ctl)}`);
          const afterPress = odd.filter(u => u.t >= 200);
          other = afterPress.length;
          stage = 18;
          await shotTo(dir, '1-after');
          out('WIRE', `#${k}|${other === 0 ? 'OK 0 packets that are not silence, from the press to the unmute' : 'NO-GO ' + other + ' packets after the press that are not the silence packet'}|before the press (speech running, expected): ${odd.filter(u => u.t < 200).length} real units; after the press: units=${wire.units.filter(u => u.t >= 200).length}, not-silence=${other}|${rows.join(' ; ')}|after-press others (ms since press, ws, control, len): ${afterPress.slice(0, 10).map(u => [u.t - 200, u.ws, u.ctl, u.plen].join('/')).join(' ')}|lens ${wire.lens}|err=${wire.err}`);
          stage = 19;
          await endCall();
        } catch (e) { out('WIRE', `#${k}|ERROR at stage ${stage}: ${String(e).slice(0, 200)} bar=${await barWord()} url=${page.url().slice(-40)}`); await shotTo(dir, 'error'); }
      });

  if (MODE.includes('start'))
    for (let k = 1; k <= Number(process.env.RIG_N ?? '12'); k += 1)
      test(`START a call, end it, again #${k}`, async () => {
        if (k > 1 && Number(process.env.RIG_GAP ?? '0') > 0) await sleep(Number(process.env.RIG_GAP) * 1000);
        const t0 = Date.now();
        const socketsNow = (): Promise<string> => page.evaluate(() => { const w = window as unknown as { __socks?: { created: number; opened: number; closed: number; code: number; reason: string }[] }; const all = w.__socks ?? []; const recent = all.filter(x => x.created > Date.now() - 60_000); const codes: Record<string, number> = {}; for (const x of recent) if (x.closed) codes[`${x.code}${x.reason ? ' ' + x.reason.slice(0, 40) : ''}`] = (codes[`${x.code}${x.reason ? ' ' + x.reason.slice(0, 40) : ''}`] ?? 0) + 1; return `sockets this page made in the last 60 s: ${recent.length}; closes by code/reason: ${JSON.stringify(codes)}`; }).catch(() => '?');
        try { await startCall(page); out('START', `#${k}|Listening after ${Date.now() - t0} ms (page load included)|${await socketsNow()}`); await sleep(2500); await endCall(); } catch (e) { out('START', `#${k}|ERROR ${String(e).slice(0, 160)}|${await socketsNow().catch(() => '?')}`); }
      });

  if (MODE.includes('bar'))
    for (const scheme of ['light', 'dark'] as const)
      test(`call bar pictures: ${scheme}`, async () => {
        const dir = process.env.RIG_BARDIR ?? '/home/kirin/rig-bar';
        await mkdir(dir, { recursive: true });
        const sha = process.env.RIG_BARSHA ?? 'base';
        const shot = (state: string): Promise<Buffer> => page.screenshot({ path: `${dir}/${sha}-S9-bar-${state}-${scheme}-${WIDTH}.jpg`, type: 'jpeg', quality: 82 });
        try {
          await page.emulateMedia({ colorScheme: scheme });
          await startCall(page);
          await sleep(2000);
          await toList(page); await press(page, `a[href*="${LEAD_FERRET}"]`); await sleep(2500);
          const listening = await barWord();
          await shot('listening');
          await pressBar(/^mute mic/iu); await sleep(1500);
          const muted = await barWord();
          await shot('muted');
          out('BAR', `${scheme} ${WIDTH}|bar word before mute "${listening}", after mute "${muted}"|pictures in ${dir}`);
          await endCall();
        } catch (e) { out('BAR', `${scheme}|ERROR ${String(e).slice(0, 200)}`); await page.screenshot({ path: `${dir}/error-${scheme}-${WIDTH}.png` }).catch(() => undefined); }
      });


  const SHA10 = (process.env.RIG_BASE ?? 'sha').slice(0, 10);
  const ROUNDDIR = process.env.RIG_ROUNDDIR ?? '/home/kirin/rig-round';
  const roundShot = async (name: string, clip?: { x: number; y: number; width: number; height: number }): Promise<void> => {
    await mkdir(ROUNDDIR, { recursive: true });
    await page.screenshot({ path: `${ROUNDDIR}/${SHA10}-${name}-${WIDTH}.jpg`, type: 'jpeg', quality: 82, ...(clip ? { clip } : {}) }).catch(() => undefined);
  };

  // 4469: the call bar names the ferret and End call is red (light + dark)
  if (MODE.includes('r4469'))
    for (const scheme of ['light', 'dark'] as const)
      test(`4469 call bar name + End call colour: ${scheme}`, async () => {
        try {
          await page.emulateMedia({ colorScheme: scheme });
          await startCall(page);
          await sleep(2000);
          await toList(page); await press(page, `a[href*="${LEAD_FERRET}"]`); await sleep(3000);
          const measure = (): Promise<string> => page.evaluate(() => {
            const bar = document.querySelector('[data-call-bar]');
            const back = bar?.querySelector('[data-call-bar-back]');
            const end = bar?.querySelector('button[aria-label="End call"]') as HTMLElement | null;
            const mute = bar?.querySelector('button[aria-label="Mute mic"]') as HTMLElement | null;
            const cs = (e: HTMLElement | null) => (e ? { bg: getComputedStyle(e).backgroundColor, fg: getComputedStyle(e).color, border: getComputedStyle(e).borderTopColor, w: Math.round(e.getBoundingClientRect().width), h: Math.round(e.getBoundingClientRect().height) } : null);
            const rgb = (c: string) => (c.match(/[0-9.]+/gu) ?? []).slice(0, 3).map(Number);
            const e = cs(end); const red = e ? (() => { const [r = 0, g = 0, b = 0] = rgb(e.bg); return r > 150 && g < 110 && b < 110; })() : false;
            const gap = end && mute ? Math.round(end.getBoundingClientRect().left - mute.getBoundingClientRect().right) : null;
            return JSON.stringify({ nameShown: (back?.textContent ?? '').trim(), sectionLabel: bar?.getAttribute('aria-label') ?? null, backLabel: back?.getAttribute('aria-label') ?? null, endCall: e, endIsRed: red, mute: cs(mute), gapEndToMutePx: gap });
          }).catch(() => '{}');
          const m1 = await measure();
          await roundShot(`r4469-bar-listening-${scheme}`, { x: 0, y: 0, width: Number(WIDTH), height: 120 });
          await pressBar(/^mute mic/iu); await sleep(1500);
          const m2 = await measure();
          await roundShot(`r4469-bar-muted-${scheme}`, { x: 0, y: 0, width: Number(WIDTH), height: 120 });
          out('R4469', `${scheme}|listening: ${m1}`);
          out('R4469', `${scheme}|muted: ${m2}`);
          await endCall();
        } catch (e) { out('R4469', `${scheme}|ERROR ${String(e).slice(0, 200)}`); await roundShot(`r4469-error-${scheme}`); }
      });

  // 4462: the connection is gone for more than 60 s, then comes back
  if (MODE.includes('r4462'))
    test('4462 a call lost for 85 s keeps trying, says why, and goes on', async () => {
      try {
        await page.emulateMedia({ colorScheme: 'light' });
        await startCall(page);
        const w = await sayAndWait(60_000);
        await sleep(3000);
        if (!process.env.RIG_STAY) { await toList(page); await press(page, `a[href*="${LEAD_FERRET}"]`); await sleep(2500); }
        const seen = new Map<string, number>();
        const sample = async (t0: number): Promise<void> => {
          const snap = await page.evaluate(() => {
            const lines = (document.body.innerText || '').split('\n').map(l => l.trim()).filter(l => /lost|trying again|too many|reconnect|could not|retry|try again|listening on your machine/iu.test(l)).slice(0, 6);
            return JSON.stringify({ bar: document.querySelector('.fy-call-bar__state')?.textContent ?? '(no bar)', title: (document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '').slice(0, 60), lines });
          }).catch(() => '{}');
          if (!seen.has(snap)) { seen.set(snap, Date.now() - t0); }
        };
        const headTop = (): Promise<string> => page.evaluate(() => (document.body.innerText || '').split('\n').map(l => l.trim()).filter(Boolean).slice(0, 12).join(' ¦ ')).catch(() => '?');
        const headerBefore = await headTop();
        await roundShot('r4462-before-cut');
        const tCut = Date.now();
        const linesAtCut = await transcriptLines();
        let saidDuringCut = false;
        await page.evaluate(() => { const w2 = window as unknown as { __blackhole: boolean; __cutnew: boolean }; w2.__blackhole = true; w2.__cutnew = true; });
        let shot20 = false; let shot70 = false;
        while (Date.now() - tCut < Number(process.env.RIG_CUTS ?? '65') * 1000) {
          await sample(tCut);
          if (!saidDuringCut && Date.now() - tCut > 12_000) { saidDuringCut = true; await page.evaluate(() => (window as unknown as { __say: () => Promise<void> }).__say()); }
          if (!shot20 && Date.now() - tCut > 20_000) { shot20 = true; await roundShot('r4462-cut-20s'); }
          if (!shot70 && Date.now() - tCut > 70_000) { shot70 = true; await roundShot('r4462-cut-70s'); }
          await sleep(1000);
        }
        const tBack = Date.now();
        await page.evaluate(() => { const w2 = window as unknown as { __blackhole: boolean; __cutnew: boolean }; w2.__blackhole = false; w2.__cutnew = false; });
        let listening = -1;
        for (let k = 0; k < Number(process.env.RIG_WAITBACK ?? '150') * 2 && listening < 0; k += 1) { await sample(tCut); const b = await barWord(); const tt = await page.evaluate(() => document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '').catch(() => ''); if (/^listening|^muted/iu.test(b) || /^listening/iu.test(tt)) listening = Date.now() - tBack; else await sleep(500); }
        await roundShot('r4462-back');
        const headerBack = await headTop();
        let afterGiveUp = '';
        if (listening < 0) {
          const said = await page.evaluate(() => (document.body.innerText || '').split('\n').map(l => l.trim()).filter(l => /lost|could not|retry|try again|trying|listens on your machine/iu.test(l)).slice(0, 6).join(' ¦ ')).catch(() => '');
          const rb = page.getByRole('button', { name: /^retry/iu }).first();
          const hasRetry = (await rb.count()) > 0;
          const t5 = Date.now();
          if (hasRetry) await rb.click().catch(() => undefined); else await press(page, '[data-voice-mode-start]').catch(() => undefined);
          const ok = await page.waitForFunction(() => (document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '').includes('Listening'), null, { timeout: 40_000, polling: 250 }).then(() => true, () => false);
          afterGiveUp = `GAVE UP: the page said: ${said || '(nothing)'} | then ${hasRetry ? 'Retry' : 'a press on the Talk button'} started the call at once: ${ok} (${Date.now() - t5} ms) | `;
          await roundShot('r4462-after-retry');
          if (ok) listening = 0;
        }
        await sleep(2500);
        const linesBeforeAfter = await transcriptLines();
        const g = listening >= 0 ? await sayAndWait(40_000) : { heard: false, ms: 0 };
        await sleep(8000);
        const linesEnd = await transcriptLines();
        const sentOnce = `new sentences at the ferret: from the cut to the moment the call was back ${linesBeforeAfter - linesAtCut} (the sentence said at +12 s of the cut), from the sentence said after it was back ${linesEnd - linesBeforeAfter} (1 = once, 2 = twice)`;
        const retry = (await page.getByRole('button', { name: /^retry/iu }).count()) > 0;
        const timeline = [...seen.entries()].map(([k, v]) => `+${Math.round(v / 1000)}s ${k.slice(0, 260)}`).join(' ¦ ');
        out('R4462', `PAGE TOP BEFORE THE CUT: ${headerBefore.slice(0, 300)} ## AFTER THE LINK IS BACK: ${headerBack.slice(0, 300)} ## ${afterGiveUp}call before the cut heard: ${w.heard}|cut ${process.env.RIG_CUTS ?? '65'} s (sends dropped AND every new connection refused), then given back|bar back to Listening/Muted ${listening >= 0 ? Math.round(listening / 1000) + ' s after it came back' : 'NEVER within 75 s'}|a sentence after it is heard: ${g.heard} (${g.ms} ms)|${sentOnce}|Retry button still shown: ${retry}|what the page said, first seen at (seconds into the cut): ${timeline}`);
        await endCall();
      } catch (e) { out('R4462', `ERROR ${String(e).slice(0, 200)}`); await roundShot('r4462-error'); }
    });

  // 4465: the page says which voice runs, and the log names the engine that ran
  if (MODE.includes('r4465'))
    test('4465 which voice runs, and the log names the engine', async () => {
      try {
        await startCall(page);
        await sayAndWait(60_000);
        await sleep(2000);
        const api = (await world.adminCall('GET', '/v1/voice/engine')).text;
        const sentence = (JSON.parse(api) as { runtime?: { kind?: string; sentence?: string } }).runtime;
        const reply = (await world.adminCall('GET', '/v1/voice/reply-voice').catch(() => ({ text: '{}' }))).text;
        const replyRt = (JSON.parse(reply) as { runtime?: { kind?: string; sentence?: string } }).runtime;
        await endCall();
        const base = chatUrl(world).split('/ferrets/')[0];
        const seenText: string[] = [];
        for (const path of ['settings/voice', 'settings/voice-mode']) {
          await page.goto(`${base}/${path}`).catch(() => undefined);
          await sleep(3500);
          const t = await page.evaluate(() => (document.body.innerText || '').split('\n').map(l => l.trim()).filter(l => /voice|engine|hearing|installed|fast|slow/iu.test(l)).slice(0, 30).join(' ¦ ')).catch(() => '');
          seenText.push(`${path}: ${t || '(nothing matched)'}`);
          await roundShot(`r4465-${path.replace('/', '-')}`);
          if (path === 'settings/voice-mode') { const el = page.getByText(/^(Fast voice\.|Slow voice, because|Speech works on|The voice works on)/u).first(); await el.scrollIntoViewIfNeeded().catch(() => undefined); await sleep(800); await roundShot('r4465-which-voice-scrolled'); const el2 = page.getByText(/^(Slow voice, because|The voice works on)/u).first(); await el2.scrollIntoViewIfNeeded().catch(() => undefined); await sleep(800); await roundShot('r4465-reply-voice-scrolled'); }
        }
        const log = await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8').catch(() => '');
        const heard = log.split('\n').filter(l => l.includes('voice.engine.heard')).slice(0, 3).map(l => l.replace(/^.*"message":"/u, '').slice(0, 140));
        const ready = log.split('\n').filter(l => l.includes('voice.engine.ready')).slice(0, 1).map(l => l.replace(/^.*"message":"/u, '').slice(0, 160));
        out('R4465', `API hearing: kind=${sentence?.kind} sentence="${sentence?.sentence}"|API reply voice: kind=${replyRt?.kind} sentence="${replyRt?.sentence}"|PAGE: ${seenText.join(' ## ')}|LOG engine.ready: ${ready.join(' ') || '(none)'}|LOG engine.heard (first 3): ${heard.join(' ¦ ') || '(none)'}`);
      } catch (e) { out('R4465', `ERROR ${String(e).slice(0, 200)}`); await roundShot('r4465-error'); }
    });


  // 4471: the voice process's memory before and after each short call
  const rssTree = async (): Promise<{ total: number; parts: string }> => {
    const { readdirSync, readFileSync: rf } = await import('node:fs');
    const home = world.daemon.home;
    const rows = new Map<number, { ppid: number; rss: number; cmd: string }>();
    for (const d of readdirSync('/proc')) {
      if (!/^[0-9]+$/u.test(d)) continue;
      try {
        const st = rf(`/proc/${d}/stat`, 'utf8');
        const after = st.slice(st.lastIndexOf(')') + 2).split(' ');
        const ppid = Number(after[1]);
        const rssPages = Number(after[21]);
        const cmd = rf(`/proc/${d}/cmdline`, 'utf8').replace(/\0/gu, ' ').slice(0, 400);
        rows.set(Number(d), { ppid, rss: Math.round((rssPages * 4096) / 1048576), cmd });
      } catch { /* gone */ }
    }
    const mine = new Set<number>();
    for (const d of rows.keys()) { try { if (rf(`/proc/${d}/environ`, 'utf8').includes(`FY_HOME=${home}`)) mine.add(d); } catch { /* not readable */ } }
    for (let again = true; again; ) { again = false; for (const [pid, r] of rows) if (!mine.has(pid) && mine.has(r.ppid)) { mine.add(pid); again = true; } }
    const list = [...mine].map(pid => ({ pid, ...rows.get(pid)! })).filter(x => x.rss > 0).sort((a, b) => b.rss - a.rss);
    const hasHost = list.some(x => /voice-host/u.test(x.cmd));
    return { total: list.reduce((t, x) => t + x.rss, 0), parts: (hasHost ? '' : 'NO VOICE-HOST PROCESS (it is gone) ¦ ') + list.slice(0, 3).map(x => `${x.rss} MB pid ${x.pid} ${x.cmd.replace(/\s+/gu, ' ').replace(/^.*\/(fyd[^ ]*)/u, '$1').slice(0, 70)}`).join(' ; ') };
  };
  if (MODE.includes('r4471mem'))
    test('4471 ten short calls: memory of the voice process before and after each', async () => {
      try {
        const n = Number(process.env.RIG_CALLS ?? '10');
        const idle = await rssTree();
        out('R4471', `start state (nothing loaded yet): tree ${idle.total} MB: ${idle.parts}`);
        for (let k = 1; k <= n; k += 1) {
          const before = await rssTree();
          await startCall(page);
          const g = await sayAndWait(60_000);
          const during = await rssTree();
          if (process.env.RIG_CLOSEPAGE === '1' && k === n) {
            const endsBefore = await streamEnds();
            await page.close();
            let ended = false;
            for (let q = 0; q < 40 && !ended; q += 1) { if ((await streamEnds()) > endsBefore) ended = true; else await sleep(250); }
            if (!ended) throw new Error('CLOSEPAGE: voice.stream.end did not come within 10 s of closing the page: the call was NOT ended');
            out('R4471', 'page CLOSED with the call on; voice.stream.end logged after it');
          } else await endCall();
          await sleep(4000);
          const after = await rssTree();
          out('R4471', `call ${k}: heard ${g.heard} (${g.ms} ms)|before ${before.total} MB, during ${during.total} MB, after ${after.total} MB (${after.total - before.total >= 0 ? '+' : ''}${after.total - before.total})|biggest after: ${after.parts}`);
        }
        const idleMin = Number(process.env.RIG_IDLEMIN ?? '0');
        for (let m = 1; m <= idleMin; m += 1) { await sleep(60_000); if (m === 5 || m === 8 || m === 10 || m === 11) { const x = await rssTree(); out('R4471', `${m} min after the last call: tree ${x.total} MB: ${x.parts}`); } }
        await sleep(30_000);
        const late = await rssTree();
        out('R4471', `30 s after the last call: tree ${late.total} MB: ${late.parts}`);
        const hostLines = (await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8').catch(() => '')).split('\n').filter(l => /"message":"voice\.host\.|idle_unload|voice\.stream\.(start|end)/u.test(l.slice(0, 400))).map(l => l.slice(0, 260));
        out('R4471', `LOG voice.host / idle_unload / stream lines (${hostLines.length}): ${hostLines.join(' ¦ ')}`);
        if (idleMin > 0 && process.env.RIG_CLOSEPAGE !== '1') {
          const before = await rssTree();
          await startCall(page);
          const g = await sayAndWait(60_000);
          const during = await rssTree();
          await endCall();
          await sleep(4000);
          const after = await rssTree();
          out('R4471', `ONE MORE CALL after the idle: heard ${g.heard} (${g.ms} ms)|before ${before.total} MB, during ${during.total} MB, after ${after.total} MB|${after.parts}`);
        }
      } catch (e) { out('R4471', `ERROR ${String(e).slice(0, 200)}`); }
    });



  if (MODE.includes('r4461c'))
    test('4461 first call after a daemon start; 4544 log after an ended call', async () => {
      const SENT = 'please fix the login redirect and run the tests again';
      const norm = (t: string): string => t.toLowerCase().replace(/[^a-z ]+/gu, ' ').replace(/\s+/gu, ' ');
      const sentCount = async (): Promise<number> => (norm(await readFile(world.talk?.transcript.file() as string, 'utf8')).split(SENT).length - 1);
      const logLines = async (re: RegExp): Promise<string[]> => (await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8').catch(() => '')).split('\n').filter(l => re.test(l.slice(0, 500)));
      const short = (l: string): string => { const t = l.match(/"(?:time|ts|timestamp)":"?([0-9TZ:.\-]+)/u)?.[1] ?? ''; const m = l.match(/"message":"([^"]+)"/u)?.[1] ?? ''; const rest = l.replace(/^.*"message":"[^"]+",?/u, '').slice(0, 220); return t.slice(11, 23) + ' ' + m + ' ' + rest; };
      try {
        const tStart = Date.now();
        out('R4461C', 'speech models on this machine: ' + (process.env.RIG_NOSPEECH === '1' ? 'NONE (empty folder)' : 'native engine') + '; mic answer delayed by ' + (process.env.RIG_MICDELAY ?? '0') + ' ms');
        await page.goto(chatUrl(world)); await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 }); await sleep(2500);
        const t0 = Date.now();
        await press(page, '[data-voice-mode-start]');
        let listening = -1; let seen = '';
        for (let k = 0; k < 300 && listening < 0; k += 1) { const tt = await page.evaluate(() => document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '').catch(() => ''); if (tt && tt !== seen) { seen = tt; out('R4461C', `+${Date.now() - t0} ms Talk button title: "${tt.slice(0, 80)}"`); } if (/^listening/iu.test(tt)) listening = Date.now() - t0; else await sleep(100); }
        const gumAt = await page.evaluate(() => ((window as unknown as { __gumAt?: number[] }).__gumAt ?? [])[0] ?? 0);
        const body0 = await page.evaluate(() => (document.body.innerText || '').replace(/\s+/gu, ' ').slice(0, 0));
        void body0;
        const early = await logLines(/voice\.warm|voice\.engine\.loaded|voice\.engine\.heard|voice\.stream\.start|voice\.host/iu);
        out('R4461C', `FIRST CALL after daemon start: Listening after ${listening < 0 ? 'NEVER within 30 s' : listening + ' ms'}; microphone answered at +${gumAt ? gumAt - t0 : 'never'} ms after the press`);
        out('R4461C', 'daemon lines so far (time message): ' + early.map(short).join(' ¦ '));
        if (process.env.RIG_NOSPEECH !== '1') {
          await sleep(3000);
          const n0 = await sentCount(); const t1 = Date.now();
          await page.evaluate(() => (window as unknown as { __say: () => Promise<void> }).__say());
          while (Date.now() - t1 < 60_000 && (await sentCount()) <= n0) await sleep(250);
          out('R4461C', `sentence whole at the ferret: ${(await sentCount()) > n0} (${Date.now() - t1} ms)`);
        } else {
          await sleep(4000);
          const txt = await page.evaluate(() => (document.body.innerText || '').replace(/\s+/gu, ' '));
          out('R4461C', 'page text after the press on a machine WITHOUT speech (looking for warn/error words): ' + JSON.stringify(txt.match(/.{0,60}(could not|failed|error|not available|unavailable|no speech|warm).{0,80}/giu) ?? 'none found'));
        }
        const endsBefore = await streamEnds();
        await endCall().catch(e => out('R4461C', 'endCall: ' + String(e).slice(0, 120)));
        const tEnd = Date.now();
        await sleep(3000);
        out('R4461C', 'LOG right after the call ended: ' + (await logLines(/voice\.stream\.end|voice\.host|voice\.engine|voice\.warm/iu)).map(short).slice(-12).join(' ¦ '));
        void endsBefore;
        if (process.env.RIG_NOSPEECH !== '1') {
          let gone = false;
          for (let m = 0; m < 14 * 60 && !gone; m += 10) { await sleep(10_000); gone = (await logLines(/voice\.host\.ended/u)).length > 0; }
          out('R4461C', `${Math.round((Date.now() - tEnd) / 1000)} s after End: voice.host.ended in the log: ${gone}`);
          out('R4461C', 'LOG engines let go and the end of the voice process: ' + (await logLines(/voice\.host\.(let_go|ended)|idle_unload/u)).map(short).join(' ¦ '));
          await startCall(page); const n1 = await sentCount(); const t2 = Date.now(); await page.evaluate(() => (window as unknown as { __say: () => Promise<void> }).__say());
          while (Date.now() - t2 < 60_000 && (await sentCount()) <= n1) await sleep(250);
          out('R4461C', `a call after the process ended: sentence whole ${(await sentCount()) > n1} (${Date.now() - t2} ms)`);
          await endCall();
        } else out('R4461C', 'warm/failed lines on the machine without speech: ' + JSON.stringify((await logLines(/voice\.warm|failed|error/iu)).map(short).slice(-6)));
        void tStart;
      } catch (e) { out('R4461C', `ERROR ${String(e).slice(0, 300)}`); }
    });

  if (MODE.includes('r4461g'))
    test('4461 Google voice: call, sentence, End, call, sentence, daemon restart, call, then 11 minutes', async () => {
      const SENT = 'please fix the login redirect and run the tests again';
      const norm = (t: string): string => t.toLowerCase().replace(/[^a-z ]+/gu, ' ').replace(/\s+/gu, ' ');
      const sentCount = async (): Promise<number> => (norm(await readFile(world.talk?.transcript.file() as string, 'utf8')).split(SENT).length - 1);
      const hostPid = async (): Promise<string> => { const r = await rssTree(); return /voice-host/u.test(r.parts) ? (r.parts.match(/pid (\d+) +\S+ +--plugin-child voice-host/u)?.[1] ?? '?') : 'none'; };
      const crashLines = async (): Promise<string[]> => (await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8').catch(() => '')).split('\n').filter(l => /crash|sigsegv|segfault|voice\.host\.|child exited|died|voice-host.*(exit|end)/iu.test(l.slice(0, 400))).map(l => l.slice(0, 240));
      const oneCall = async (label: string, reload: boolean): Promise<void> => {
        const before = await rssTree();
        if (reload) { await page.goto(chatUrl(world)); await page.locator('[data-live-editor]').first().waitFor({ timeout: 90_000 }); await sleep(2000); }
        const t0 = Date.now();
        await press(page, '[data-voice-mode-start]');
        let listening = -1;
        for (let k = 0; k < 400 && listening < 0; k += 1) { const tt = await page.evaluate(() => document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '').catch(() => ''); if (/^listening/iu.test(tt)) listening = Date.now() - t0; else await sleep(100); }
        await sleep(3000);
        const n0 = await sentCount();
        const t1 = Date.now();
        await page.evaluate(() => (window as unknown as { __say: () => Promise<void> }).__say());
        while (Date.now() - t1 < 60_000 && (await sentCount()) <= n0) await sleep(250);
        const whole = (await sentCount()) > n0;
        const heardMs = Date.now() - t1;
        const during = await rssTree();
        await endCall();
        await sleep(4000);
        const after = await rssTree();
        out('R4461', `${label}: time to Listening ${listening < 0 ? 'NEVER within 40 s' : listening + ' ms'}|sentence whole at the ferret: ${whole} (${heardMs} ms)|memory before ${before.total} MB, during ${during.total} MB (voice-host pid ${(during.parts.match(/pid (\d+) +\S+ +--plugin-child voice-host/u)?.[1]) ?? 'none'}), after End ${after.total} MB|${during.parts}`);
      };
      try {
        const engRes = await fetch(`${world.daemon.url}/v1/voice/engine`, { headers: { authorization: `Bearer ${await world.daemon.adminToken()}` } }).then(r => r.text()).catch(() => '(no answer)');
        out('R4461', `engine answer: ${engRes.slice(0, 400)}`);
        await oneCall('call 1', true);
        await oneCall('call 2', false);
        const pidBefore = await hostPid();
        await (world.daemon as unknown as { restart: () => Promise<void> }).restart();
        out('R4461', `DAEMON RESTARTED (voice-host before: pid ${pidBefore}, now ${await hostPid()})`);
        await oneCall('call 3 after the restart', true);
        const t3 = Date.now();
        for (let m = 1; m <= 12; m += 1) { await sleep(60_000); if (m === 5 || m === 8 || m === 10 || m === 11) { const x = await rssTree(); out('R4461', `${m} min after the last call: tree ${x.total} MB: ${x.parts}`); } }
        await sleep(30_000);
        const late = await rssTree();
        out('R4461', `12.5 min after the last call (${Math.round((Date.now() - t3) / 1000)} s): tree ${late.total} MB: ${late.parts}`);
        const cl = await crashLines();
        out('R4461', `LOG crash/exit/voice.host lines (${cl.length}): ${cl.join(' ¦ ')}`);
      } catch (e) { out('R4461', `ERROR ${String(e).slice(0, 300)}`); }
    });


  if (MODE.includes('r4508'))
    test('4508 short spoken words in a real call (native engine)', async () => {
      const { appendFileSync } = await import('node:fs');
      const N = Number(process.env.RIG_N ?? '5');
      const file = (): string => world.talk?.transcript.file() as string;
      const userTexts = async (): Promise<string[]> => (await readFile(file(), 'utf8')).split('\n').filter(l => l.includes('"type":"user"')).map(l => { try { const j = JSON.parse(l) as { message?: { content?: { text?: string }[] } }; return j.message?.content?.[0]?.text ?? ''; } catch { return ''; } });
      let serial = 0;
      const assistant = (text: string, stop: string): void => { serial += 1; appendFileSync(file(), JSON.stringify({ type: 'assistant', sessionId: world.talk?.transcript.session(), uuid: `r48-${Date.now().toString(36)}-${serial}`, parentUuid: null, timestamp: new Date().toISOString(), message: { id: `msg-r48-${serial}`, role: 'assistant', stop_reason: stop, content: [{ type: 'text', text }] } }) + '\n'); };
      const work = (): void => { serial += 1; appendFileSync(file(), JSON.stringify({ type: 'assistant', sessionId: world.talk?.transcript.session(), uuid: `r48w-${Date.now().toString(36)}-${serial}`, parentUuid: null, timestamp: new Date().toISOString(), message: { id: `msg-r48w-${serial}`, role: 'assistant', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: `tu-${serial}`, name: 'Bash', input: { command: 'bun test' } }] } }) + '\n'); };
      const liveState = async (): Promise<string> => fetch(`${world.daemon.url}/v1/ferrets/${TALK_FERRET_ID}`, { headers: { authorization: `Bearer ${await world.daemon.adminToken()}` } }).then(r => r.text()).then(t => t.match(/"turnState":"([a-z-]+)"/u)?.[1] ?? `?(${t.slice(0, 80)})`).catch(() => 'no-answer');
      const flag = join(world.daemon.home, 'state', 'claude-code', 'agent-homes', 'mwbn0003-5e55c4ee', 'rig-working');
      const setWorking = async (on: boolean): Promise<void> => { if (on) await writeFile(flag, ''); else await rm(flag, { force: true }); };
      const header = async (): Promise<string> => page.evaluate(() => { const t = (document.body.innerText || '').split('\n').map(l => l.trim()).filter(Boolean); const i = t.indexOf('Options'); return t.slice(Math.max(0, i - 2), i).join(' / '); }).catch(() => '?');
      const chipCount = async (): Promise<number> => page.evaluate(() => ((document.body.innerText || '').match(/not sent, too short/giu) ?? []).length).catch(() => 0);
      const chip = async (): Promise<string> => page.evaluate(() => { const t = document.body.innerText || ''; const m = t.match(/not sent[^\n]*/giu); return m ? m[m.length - 1].slice(0, 60) : ''; }).catch(() => '');
      const draftPeak = async (since: number): Promise<string> => page.evaluate(s0 => { const l = (window as unknown as { __draft: { at: number; t: string }[] }).__draft.filter(x => x.at >= s0 && x.t); return l.map(x => x.t).sort((a, b) => b.length - a.length)[0] ?? ''; }, since).catch(() => '');
      const listening = async (ms = 20_000): Promise<boolean> => { const t0 = Date.now(); while (Date.now() - t0 < ms) { const tt = await page.evaluate(() => document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '').catch(() => ''); if (/^listening|^hearing/iu.test(tt)) return true; await sleep(200); } return false; };
      const toIdle = async (): Promise<void> => { assistant('Done.', 'end_turn'); for (let k = 0; k < 60; k += 1) { if (/your turn/iu.test(await header())) break; await sleep(250); } await listening(); await sleep(2500); };
      /** Says a word and reports: the message that reached the ferret (new user record), the chip, the live draft, and when. */
      const pick: Record<string, string> = {};
      let lastDaemon = '';
      const sayWord = async (w: string, waitMs = 14_000): Promise<{ sent: string | undefined; chip: string; draft: string; ms: number }> => {
        const before = (await userTexts()).length;
        const chips0 = await chipCount();
        const t0 = Date.now();
        await page.evaluate(x => (window as unknown as { __say: (w?: string) => Promise<void> }).__say(x), pick[w] ?? w);
        let chipText = '';
        let sent: string | undefined;
        while (Date.now() - t0 < waitMs) {
          const u = await userTexts();
          if (u.length > before) { sent = u[u.length - 1]; break; }
          if ((await chipCount()) > chips0) { chipText = await chip(); await sleep(1200); const u2 = await userTexts(); if (u2.length > before) sent = u2[u2.length - 1]; break; }
          await sleep(250);
        }
        const dl = (await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8').catch(() => '')).split('\n').filter(l => /voice\.stream\.(lone|dropped|held|sent)"/u.test(l.slice(0, 160))).map(l => { try { const j = JSON.parse(l) as { at: string; message: string; fields?: Record<string, unknown> }; return { at: Date.parse(j.at), m: j.message.replace('voice.stream.', ''), f: j.fields ?? {} }; } catch { return { at: 0, m: '', f: {} }; } }).filter(x => x.at >= t0 - 200);
        lastDaemon = dl.map(x => x.m === 'lone' ? `lone(${String(x.f.kind)}:${String(x.f.did)}${x.f.ferret !== undefined ? ',ferret ' + String(x.f.ferret) : ''})` : x.m === 'dropped' ? `DROPPED ${String(x.f.code)} lock=${String(x.f.lock)} best=${String(x.f.best)}` : x.m).join(' + ');
        return { sent, chip: chipText, draft: await draftPeak(t0), ms: Date.now() - t0 };
      };
      const TALK_FERRET_ID = 'mwbn0003-5e55c4ee';
      const lineOf = (c: string, k: number, st: string, r: { sent: string | undefined; chip: string; draft: string; ms: number }): string => `${c} #${k}|daemon: ${lastDaemon || '(nothing logged)'}|heard (draft) "${r.draft}"|SENT: ${r.sent === undefined ? 'NO' : `YES as "${r.sent.slice(0, 60)}"`}|chip: ${r.chip || '(none)'}|${r.ms} ms`;
      const words = ['um', 'okay', 'yes'];
      const clipOf = (w: string): string => (w === 'yes' || w === 'stop' ? ({ yes: 'yes', stop: 'stop' } as Record<string, string>)[w] : w);
      try {
        await startCall(page);
        await sleep(1500);
        await listening();
        const eng = await fetch(`${world.daemon.url}/v1/voice/engine`, { headers: { authorization: `Bearer ${await world.daemon.adminToken()}` } }).then(r => r.text()).catch(() => '');
        out('R4508', `engine: ${eng.slice(0, 120)}`);
        const SAME = process.env.RIG_LOCKFIRST === '1' || process.env.RIG_FRESH === '1';
        for (const base of process.env.RIG_FRESH === '1' || process.env.RIG_NOPROBE === '1' ? [] : SAME ? ['yes'] : ['yes', 'stop']) {
          for (const v of SAME ? ['yes', 'yes4', 'yes5'] : [base, base + '2', base + '3']) {
            await toIdle();
            const pr = await sayWord(v, 9000);
            const heard = pr.draft.replace(/·.*$/u, '').trim();
            out('R4508', `(probe) word variant ${v}: engine heard "${heard}"`);
            if (new RegExp(`^${base}\\.?$`, 'iu').test(heard)) { pick[base] = v; break; }
          }
        }
        out('R4508', `(probe) chosen clips: yes -> ${pick.yes}, stop -> ${pick.stop}`);
        if (process.env.RIG_SPOKEN === '1') {
          const streamLines = async (since: number): Promise<{ at: number; msg: string; f: Record<string, unknown> }[]> => (await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8').catch(() => '')).split('\n').filter(l => /"scope":"voice\.stream"/u.test(l.slice(0, 120))).map(l => { try { const j = JSON.parse(l) as { at: string; message: string; fields?: Record<string, unknown> }; return { at: Date.parse(j.at), msg: j.message.replace('voice.stream.', ''), f: j.fields ?? {} }; } catch { return { at: 0, msg: '', f: {} }; } }).filter(x => x.at >= since && /^(sent|dropped|held|lone|spoke|echo_checked|bare_stop|speaker)$/u.test(x.msg));
          const titleNow = async (): Promise<string> => page.evaluate(() => document.querySelector('[data-voice-mode-start]')?.getAttribute('title') ?? '').catch(() => '');
          const spokenCycle = async (label: string, word: string, replyText: string, delayMs: number, k: number): Promise<void> => {
            // a ferret that SPEAKS: the reply carries a <voice> line; wait until it has been spoken and the page is quiet again
            const tAppend = Date.now();
            const spokeBefore = (await streamLines(tAppend - 1)).filter(x => x.msg === 'spoke').length;
            assistant(replyText, 'end_turn');
            let spokeAt = 0; let audioMs = 0;
            for (let q = 0; q < 120 && spokeAt === 0; q += 1) { const sp = (await streamLines(tAppend - 1)).filter(x => x.msg === 'spoke'); if (sp.length > spokeBefore) { const x = sp[sp.length - 1]!; spokeAt = x.at; audioMs = Number(x.f.audioMs ?? 0); } else await sleep(100); }
            const replyEnd = spokeAt + audioMs;
            // the page's own view: the moment its Talk button says Listening again after the reply
            let pageQuietAt = 0; const titles: string[] = [];
            for (let q = 0; q < 200 && pageQuietAt === 0; q += 1) { const t = await titleNow(); if (titles[titles.length - 1] !== t) titles.push(t.slice(0, 24)); if (Date.now() >= replyEnd && /^listening/iu.test(t)) pageQuietAt = Date.now(); else await sleep(50); }
            const wait = Math.max(0, replyEnd + delayMs - Date.now());
            await sleep(wait);
            const t0 = Date.now();
            const before = (await userTexts()).length;
            const titleAtWord = (await titleNow()).slice(0, 24);
            const st = await liveState();
            await page.evaluate(x => (window as unknown as { __say: (w?: string) => Promise<void> }).__say(x), pick[word] ?? word);
            let sent: string | undefined;
            for (let q = 0; q < 56 && sent === undefined; q += 1) { const u = await userTexts(); if (u.length > before) sent = u[u.length - 1]; else { const lines = await streamLines(t0); if (lines.some(x => x.msg === 'dropped') || (await chipCount()) > 0 && q > 12) break; await sleep(250); } }
            await sleep(900);
            const all = await streamLines(t0);
            const spk = all.filter(x => x.msg === 'speaker').at(-1);
            const lines = all.filter(x => x.msg !== 'spoke' && x.msg !== 'speaker');
            const what = lines.map(x => x.msg === 'dropped' ? `DROPPED code=${String(x.f.code)} sinceReplyEndMs=${String(x.f.sinceReplyEndMs)} lock=${String(x.f.lock)}` : x.msg === 'lone' ? `lone(${String(x.f.kind)}:${String(x.f.did)}${x.f.ferret !== undefined ? ',ferret ' + String(x.f.ferret) : ''})` : x.msg).join(' + ');
            out('R4508S', `${label} #${k}|"${word}" said ${delayMs} ms after the reply's last sound (daemon clock; page quiet since ${pageQuietAt === 0 ? 'never seen' : Math.round((t0 - pageQuietAt) / 100) / 10 + ' s'}; page title then "${titleAtWord}")|ferret turnState "${st}"|SENT: ${sent === undefined ? 'NO' : 'YES as "' + sent.slice(0, 30) + '"'}|chip: ${(await chip()) || '(none)'}|speaker lock: ${spk === undefined ? '(none)' : `${String(spk.f.lock)} verdict=${String(spk.f.verdict)} turn=${String(spk.f.turn)}`}|daemon: ${what || '(nothing logged)'}`);
            await sleep(1200);
          };
          const SAY = '<voice>All done, the tests pass.</voice>';
          if (process.env.RIG_FRESH === '1') {
            for (let k = 1; k <= 8; k += 1) await spokenCycle('(f) FRESH daemon, the first turns, ferret spoke, 2 s', 'okay', SAY, 2000, k);
            return;
          }
          if (process.env.RIG_LOCKFIRST === '1') {
            const lockNow = async (): Promise<string> => String((await streamLines(0)).filter(x => x.msg === 'speaker').at(-1)?.f.lock ?? 'none');
            let sentencesSaid = 0;
            const lockAt: string[] = [];
            for (let q = 0; q < 6 && (await lockNow()) !== 'locked'; q += 1) { await toIdle(); await sayWord(q % 2 === 0 ? '' : 'b', 12_000); sentencesSaid += 1; }
            out('R4508S', `LOCK first: the same voice said ${sentencesSaid} more whole sentence(s) before the log said lock=${await lockNow()}`);
            for (const word of ['yes', 'okay']) for (let k = 1; k <= 10; k += 1) await spokenCycle('(e) locked first, ferret spoke, 2 s', word, SAY, 2000, k);
            return;
          }
          const ASK = '<voice>All done. Shall I fix the other failing test too?</voice>';
          for (const word of ['yes', 'okay']) for (const [lab, d] of [['(a) 0.5 s', 500], ['(b) 2 s', 2000], ['(c) 6 s', 6000]] as [string, number][]) for (let k = 1; k <= N; k += 1) await spokenCycle(`${lab}, ferret spoke, then idle`, word, SAY, d, k);
          for (const word of ['yes', 'okay']) for (let k = 1; k <= N; k += 1) await spokenCycle('(d) reply ended with a question, 2 s', word, ASK, 2000, k);
          return;
        }
        // (1) ferret idle
        await toIdle();
        for (const w of words) for (let k = 1; k <= N; k += 1) {
          await toIdle();
          const st = await liveState();
          const r = await sayWord(w);
          out('R4508', lineOf(`(1) idle, "${w}"`, k, st, r));
        }
        // (2) ferret working, no question
        for (let k = 1; k <= 3; k += 1) {
          await setWorking(false); await toIdle();
          await setWorking(true);
          const w1 = await sayWord('umrun');
          work();
          for (let q = 0; q < 40; q += 1) { if ((await liveState()) === 'working') break; await sleep(250); }
          out('R4508', `(setup) working: said "Um, please run the tests." sent=${w1.sent === undefined ? 'NO' : 'YES'}|daemon says now "${await liveState()}"`);
          await sleep(3000);
          await listening();
          const st = await liveState();
          const r = await sayWord('okay', 45_000);
          let pressed = 'n/a';
          if (r.sent === undefined && r.chip !== '') {
            const btn = page.getByRole('button', { name: /that was me/iu }).first();
            const nBefore = (await userTexts()).length;
            if ((await btn.count()) > 0) { await btn.click().catch(() => undefined); for (let q = 0; q < 24; q += 1) { if ((await userTexts()).length > nBefore) break; await sleep(250); } pressed = (await userTexts()).length > nBefore ? `SENT as "${(await userTexts()).at(-1)?.slice(0, 40)}"` : 'pressed, NOT sent'; } else pressed = 'no That was me button';
          }
          out('R4508', lineOf('(2) working, no question, "okay"', k, st, r) + `|That was me -> ${pressed}`);
          await sleep(1500); await listening();
          let r2 = await sayWord('stop2', 12_000);
          for (const v of ['stop3', 'stop', 'stop2']) { if (/^stop/iu.test(r2.draft)) break; await sleep(1500); await listening(); r2 = await sayWord(v, 12_000); }
          out('R4508', lineOf('(2) working, no question, "stop"', k, await liveState(), r2));
          await setWorking(false);
        }
        // (3) ferret working and asked a question (its last message asks; the turn is not over)
        for (let k = 1; k <= 3; k += 1) {
          await setWorking(false); await toIdle();
          await setWorking(true);
          await sayWord('umrun');
          await sleep(1500);
          assistant('Shall I also fix the other failing test?', 'tool_use');
          await sleep(800);
          for (let q = 0; q < 40; q += 1) { if ((await liveState()) === 'working') break; await sleep(250); }
          await sleep(1500); await listening();
          const st = await liveState();
          const r = await sayWord('okay', 45_000);
          out('R4508', lineOf('(3) working and asked a question, "okay"', k, st, r));
          await setWorking(false);
        }
        // (4) a short word with a sentence behind it
        for (let k = 1; k <= N; k += 1) {
          await toIdle();
          const st = await liveState();
          const r = await sayWord('umrun');
          out('R4508', lineOf('(4) "Um, please run the tests."', k, st, r));
        }
        // (5) the switch 'Send short words too' turned on during the call (the same voice.yaml line the switch writes)
        const put = await fetch(`${world.daemon.url}/v1/config/file`, { method: 'PUT', headers: { authorization: `Bearer ${await world.daemon.adminToken()}`, 'x-ferretry-client': 'cli', 'content-type': 'application/json' }, body: JSON.stringify({ path: 'voice.yaml', text: 'sendShortWords: true\n' }) });
        out('R4508', `switch on during the call (voice.yaml sendShortWords: true) -> ${put.status}`);
        await sleep(1500);
        for (let k = 1; k <= N; k += 1) {
          await toIdle();
          const st = await liveState();
          const r = await sayWord('um');
          out('R4508', lineOf('(5) switch ON, "um"', k, st, r));
        }
        const lone = (await readFile(join(world.daemon.home, 'logs', 'fyd.log'), 'utf8').catch(() => '')).split('\n').filter(l => /voice\.stream\.lone/u.test(l.slice(0, 400))).map(l => l.slice(0, 200));
        out('R4508', `LOG voice.stream.lone (${lone.length}): ${lone.slice(0, 40).join(' ¦ ')}`);
      } catch (e) { out('R4508', `ERROR ${String(e).slice(0, 300)}`); }
    });


  if (MODE.includes('r4584'))
    test('4584 Mute and Unmute ten times in one call; what is said after each Unmute is heard', async () => {
      const CYCLES = Number(process.env.RIG_CYCLES ?? '10');
      const BUSY = process.env.RIG_BUSY === '1';
      const countRe2 = async (re: RegExp): Promise<number> => ((await readFile(world.talk?.transcript.file() as string, 'utf8')).toLowerCase().match(re) ?? []).length;
      try {
        await startCall(page);
        const w0 = await sayAndWait(60_000);
        out('R4584', `warm-up sentence heard: ${w0.heard} (${w0.ms} ms); condition: ${BUSY ? 'page held 300 ms around every Unmute press' : 'quiet page'}; ${CYCLES} Mute/Unmute presses in ONE call`);
        await sleep(3000);
        await toList(page); await press(page, `a[href*="${LEAD_FERRET}"]`); await sleep(2000);
        let heardN = 0; let wholeN = 0; let leakCycles = 0; let leakUnitsTotal = 0;
        for (let k = 1; k <= CYCLES; k += 1) {
          const tM = await mark('mute');
          await pressBar(/^mute mic/iu);
          await sleep(300);
          const tSay = Date.now();
          await page.evaluate(() => (window as unknown as { __say: (w?: string) => Promise<void> }).__say('okay'));
          // the word: 0.6 s lead silence + about 1.14 s of speech; Unmute 60 ms after its last sound
          await sleep(Math.max(0, tSay + 1800 - Date.now() - (BUSY ? 250 : 0)));
          if (BUSY) await page.evaluate(() => { const w = window as unknown as { __b?: number }; w.__b = window.setInterval(() => { const e = performance.now() + 300; while (performance.now() < e); }, 400); });
          if (BUSY) await sleep(250);
          const tu = await mark('unmute');
          await pressBar(/^mute mic/iu);
          await sleep(450);
          const units = await page.evaluate(async ([a, b]) => { const all = (window as unknown as { __wire: { at: number; ws: number; ctl: number; h: number; p: string }[] }).__wire.filter(v => v.at >= (a as number) && v.at <= (b as number)); const w = window as unknown as { AudioDecoder: new (i: unknown) => { configure: (c: unknown) => void; decode: (c: unknown) => void; flush: () => Promise<void> }; EncodedAudioChunk: new (i: unknown) => unknown }; const rms: number[] = []; const dec = new w.AudioDecoder({ output: (d: { numberOfFrames: number; copyTo: (b: Float32Array, o: unknown) => void; close: () => void }) => { const f = new Float32Array(d.numberOfFrames); d.copyTo(f, { planeIndex: 0, format: 'f32-planar' }); let e = 0; for (const x of f) e += x * x; rms.push(Math.sqrt(e / Math.max(1, f.length))); d.close(); }, error: () => undefined }); dec.configure({ codec: 'opus', sampleRate: 16000, numberOfChannels: 1 }); let i = 0; const withP = all.filter(v => v.p !== ''); for (const v of withP) { const bin = atob(v.p); const bytes = new Uint8Array(bin.length); for (let k = 0; k < bin.length; k += 1) bytes[k] = bin.charCodeAt(k); dec.decode(new w.EncodedAudioChunk({ type: 'key', timestamp: i * 20000, data: bytes })); i += 1; } await dec.flush().catch(() => undefined); return withP.map((v, k) => ({ at: v.at, ws: v.ws, ctl: v.ctl, h: v.h, rms: rms[k] ?? -1 })); }, [tM - 100, tu + 420]);
          if (BUSY) await page.evaluate(() => { const w = window as unknown as { __b?: number }; if (w.__b !== undefined) window.clearInterval(w.__b); });
          const ws = units.length ? units[units.length - 1]!.ws : 0;
          const mine = units.filter(v => v.ws === ws);
          const best = mine.filter(v => v.at >= tM + 100 && v.at < tSay).length;
          const loud = mine.filter(v => v.rms > 0.004 && v.at > tM + 20);
          const duringMute = loud.filter(v => v.at <= tu).length;
          const afterUnmute = loud.filter(v => v.at > tu);
          const lastLoud = afterUnmute.length ? Math.max(...afterUnmute.map(v => v.at - tu)) : 0;
          const bar = await barWord();
          const w1 = await countRe2(/login/gu); const w2 = await countRe2(/tests again/gu);
          const g = await sayAndWait(30_000);
          const heard = g.heard; const whole = (await countRe2(/tests again/gu)) > w2;
          if (heard) heardN += 1; if (whole) wholeN += 1; if (duringMute + afterUnmute.length > 0) leakCycles += 1; leakUnitsTotal += duringMute + afterUnmute.length;
          out('R4584', `#${k}|sound said while muted ended 60 ms before the Unmute press|non-silent units sealed: during Mute ${duringMute}, after the Unmute press ${afterUnmute.length} (last at +${lastLoud} ms), units seen while muted before the word ${best}; loudest decoded unit rms ${Math.max(0, ...mine.map(v => v.rms)).toFixed(4)}|bar after Unmute "${bar}"|sentence said 0.5 s after the Unmute press: heard ${heard} (${g.ms} ms), whole (ends 'tests again') ${whole}|login count ${w1}`);
          await sleep(1200);
        }
        let quickHeard = 0; const QUICK = Number(process.env.RIG_QUICK ?? '3');
        for (let q = 1; q <= QUICK; q += 1) {
          await pressBar(/^mute mic/iu); await sleep(80); await pressBar(/^mute mic/iu); await sleep(500);
          const gq = await sayAndWait(30_000); if (gq.heard) quickHeard += 1;
          out('R4584', `QUICK press #${q} (Mute then Unmute 80 ms later), sentence 0.5 s after the Unmute: heard ${gq.heard} (${gq.ms} ms), bar "${await barWord()}"`);
          await sleep(1200);
        }
        out('R4584', `SUMMARY quick presses heard ${quickHeard}/${QUICK}; ${CYCLES} cycles: sentence after Unmute heard ${heardN}/${CYCLES}, whole ${wholeN}/${CYCLES}; cycles with any non-silent unit from the muted/earlier sound: ${leakCycles}/${CYCLES} (${leakUnitsTotal} units)`);
        await endCall();
      } catch (e) { out('R4584', `ERROR ${String(e).slice(0, 300)}`); }
    });

  if (MODE.includes('proof'))
    test('VOICE CALL PROOF: start, one sentence heard and answered, switch to another ferret, end', async () => {
      const PICS = process.env.RIG_PICS ?? '';
      const picName = (n: string): string => `${PICS}/${process.env.RIG_BASE?.slice(0, 10) ?? 'sha'}-S9-voice-${n}-light-${WIDTH}.jpg`;
      if (PICS) { await mkdir(PICS, { recursive: true }); await page.emulateMedia({ colorScheme: 'light' }); startShotPath = picName('1-start'); }
      const tag = `${new Date().toISOString().replace(/[:.]/gu, '-')}-${WIDTH}`;
      const shots = `/home/kirin/rig-shots/${tag}`;
      await mkdir(shots, { recursive: true });
      out('PROOF', `host=${hostname()} shots=${shots} engine=${(await world.adminCall('GET', '/v1/voice/engine')).text.match(/"kind":"[a-z]+"/u)?.[0] ?? '?'}`);
      let n = 0;
      const step = async (name: string, ok: boolean, detail: string): Promise<void> => {
        n += 1;
        await page.screenshot({ path: `${shots}/${String(n).padStart(2, '0')}-${name}-${ok ? 'SEEN' : 'BROKEN'}.png` }).catch(() => undefined);
        out('PROOF', `${n}|${name}|${ok ? 'SEEN' : 'BROKEN'}|${detail}`);
      };
      const state = (): Promise<string> => page.evaluate(() => JSON.stringify((window as unknown as { __state: () => unknown }).__state())).catch(() => '(no page state)');
      let marker = '';
      try {
        marker = await startCall(page);
        await step('1-start-call', true, `call on, ${await state()}`);
      } catch (e) { await step('1-start-call', false, `${String(e).slice(0, 160)} ${await state()}`); return; }
      try {
        const before = await transcriptLines();
        const t0 = Date.now();
        await page.evaluate(() => (window as unknown as { __say: (w?: string) => Promise<void> }).__say());
        while (Date.now() - t0 < 60_000 && (await transcriptLines()) <= before) await sleep(250);
        const heard = (await transcriptLines()) > before;
        await step('2-sentence-heard', heard, `the ferret got the sentence: ${heard} after ${Date.now() - t0} ms`);
      } catch (e) { await step('2-sentence-heard', false, String(e).slice(0, 160)); }
      try {
        await page.evaluate(() => { (window as unknown as { __seen: unknown[] }).__seen = []; });
        world.talk?.transcript.append(['<voice>Yes, I heard you. The tests are green.</voice>']);
        let spoke = false;
        const until = Date.now() + 60_000;
        while (Date.now() < until) {
          const seen = await page.evaluate(() => (window as unknown as { __seen: { text: string }[] }).__seen.map(x => x.text).join('~'));
          if (/speak/iu.test(seen)) { spoke = true; if (PICS) await page.screenshot({ path: picName('2-speaking'), type: 'jpeg', quality: 82 }).catch(() => undefined); break; }
          await sleep(250);
        }
        await step('3-answer-spoken', spoke, `the reply was spoken in the call: ${spoke}`);
        await sleep(3500);
        if (PICS) await page.screenshot({ path: picName('3-spoken-sentence-in-chat'), type: 'jpeg', quality: 82 }).catch(() => undefined);
        await sleep(2500);
      } catch (e) { await step('3-answer-spoken', false, String(e).slice(0, 160)); }
      try {
        await toList(page);
        await press(page, `a[href*="${LEAD_FERRET}"]`);
        await sleep(2500);
        const same = await page.evaluate(m => (window as unknown as { __marker?: string }).__marker === m, marker);
        const where = pathOf(page);
        const st = JSON.parse(await state()) as { ctx?: string; track?: string; bar?: string; barWord?: string };
        const ok = same && where.includes(LEAD_FERRET) && st.ctx === 'running' && st.track === 'live' && st.bar === TALK_FERRET;
        await step('4-switch-ferret', ok, `no reload=${same} now on ${where} call-ctx=${st.ctx} mic=${st.track} bar-names=${st.bar} word=${st.barWord}`);
        const before = await transcriptLines();
        const t1 = Date.now();
        await page.evaluate(() => (window as unknown as { __say: (w?: string) => Promise<void> }).__say());
        while (Date.now() - t1 < 60_000 && (await transcriptLines()) <= before) await sleep(250);
        const heard2 = (await transcriptLines()) > before;
        await step('4b-heard-after-switch', heard2, `a sentence after the switch reached the call's ferret: ${heard2} after ${Date.now() - t1} ms`);
      } catch (e) { await step('4-switch-ferret', false, String(e).slice(0, 160)); }
      try {
        await endCall();
        await sleep(3000);
        const barGone = (await page.locator('[data-call-bar]').count()) === 0;
        const st = await state();
        await step('5-end-call', barGone, `call bar gone=${barGone} ${st}`);
        if (PICS) { await toList(page); await press(page, `a[href*="${TALK_FERRET}"]`).catch(() => undefined); await sleep(2500); await page.screenshot({ path: picName('4-chat-after-end'), type: 'jpeg', quality: 82 }).catch(() => undefined); }
      } catch (e) { await step('5-end-call', false, String(e).slice(0, 160)); }
    });
});
