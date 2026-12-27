import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import type { ReplyThread, SpeechThread } from '../../daemon/lib/engine/ports.ts';
import { SpeechEngine } from '../../daemon/lib/engine/engine.ts';
import { REPLY_FILES } from '../../daemon/lib/reply/catalog.ts';
import { ReplyVoiceEngine } from '../../daemon/lib/reply/engine.ts';
import { DiskFiles, nativeFor, nativeHost } from './disk-files.ts';
import { stretched } from './reply-stretch.ts';
const LINES = [
  'I found the bug, it was a missing await, and I have fixed it.',
  'The session cookie was written after the redirect, so the page never saw it.',
  'I moved the write before the redirect, and the tests pass now.',
  'Let me check the logs first and then look at the configuration file.',
  'The build failed because one of the imports pointed at a file that no longer exists.',
  'I ran the whole suite twice and both runs came back green.',
  'There are three places that read this value, and only one of them handles an empty string.',
  'Your pull request is open, and the checks are running now.',
  'I could not reproduce that on my side, so I added a test that fails the same way.',
  'The migration is safe to run, because it only adds a column and never rewrites a row.',
  'That file is generated, so I changed the template that makes it instead.',
  'Two of the older tests assumed the clock was fixed, so I gave them a fake one.',
  'The server answered with a four hundred, and the message said the token had expired.',
  'I have looked at every caller, and none of them depends on the old name.',
  'It will take about ten minutes, because the first run has to download the model.',
  'Nothing was deleted; I only moved the folder and left a note where it used to be.',
  'The slow part is the query on the main table, which scans every row on each request.',
  'I would keep the change small and do the larger cleanup in a separate pull request.',
  'Everything is back in place, and the service restarted without any errors.',
  'Would you like me to merge it now, or wait until you have looked at it?',
];
const RATE = 16_000;
const WAYS: [number, number][] = [[1,1],[1.5,1],[2,1],[2.5,1],[3,1],[4,1],[1,1.5],[1,2],[1,3],[1,4],[1.5,2],[2,1.5],[1.5,2.667],[2,2],[1,1]];
const words = (t: string) => t.toLowerCase().replace(/[^a-z0-9' ]/gu, ' ').split(/\s+/u).filter(Boolean);
function wrong(a: string[], b: string[]): number {
  let row = b.map((_, i) => i + 1); row.unshift(0);
  for (let i = 1; i <= a.length; i++) { const next = [i]; for (let j = 1; j <= b.length; j++) next.push(Math.min(row[j]! + 1, next[j-1]! + 1, row[j-1]! + (a[i-1] === b[j-1] ? 0 : 1))); row = next; }
  return row.at(-1)!;
}
test('ways to speak fast', async () => {
  const log = { info: () => undefined, warn: () => undefined };
  let speed = 1;
  const speech = new SpeechEngine({ http: { request: async url => await fetch(url) }, files: new DiskFiles('/home/kirin/wen-voice-m/speech'), native: nativeFor(undefined), clock: { after: () => () => undefined }, machine: () => 'this box', start: () => nativeHost('speech') as SpeechThread, log });
  const reply = new ReplyVoiceEngine({ native: nativeFor(undefined), http: { request: async (url, init) => await fetch(url, init) }, files: new DiskFiles('/home/kirin/wen-voice-m/reply'), clock: { after: () => () => undefined }, machine: () => 'this box', start: () => nativeHost('reply') as ReplyThread, speed: () => speed, log, catalog: REPLY_FILES });
  for (const e of [speech, reply]) { await e.install(); await e.settled(); const v = await e.view(); console.log('READY', JSON.stringify(v).slice(300, 1100)); expect(v.state).toBe('ready'); expect(v.runtime?.kind).toBe('native'); }
  await reply.speak(LINES[0]!); 
  const at1: number[] = [];
  for (const [turn, [model, stretch]] of WAYS.entries()) {
    speed = model; let bad = 0, slowBad = 0, all = 0; const work: number[] = [], ratio: number[] = []; let example = '';
    let made0 = 0, played0 = 0;
    for (const [i, line] of LINES.entries()) {
      const made = await reply.speak(line); const t = performance.now(); const played = stretched(made.samples, stretch); const st = performance.now() - t;
      const seconds = played.length / RATE; if (turn === 0) at1[i] = seconds; ratio.push(at1[i]! / seconds); work.push((made.speakMs + st) / 1000 / seconds); made0 += made.speakMs + st; played0 += seconds;
      const want = words(line); all += want.length;
      const pad = (x: Float32Array) => { const y = new Float32Array(x.length + RATE); y.set(x, RATE / 2); return y; };
      const heard = (await speech.transcribe(pad(played))).text; bad += wrong(want, words(heard)); if (i === 7) example = heard;
      slowBad += wrong(want, words((await speech.transcribe(pad(stretched(played, 1 / (model * stretch))))).text));
    }
    const mid = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)]!;
    console.log('WAY ' + JSON.stringify({ model, stretch, asked: +(model * stretch).toFixed(2), real: +mid(ratio).toFixed(2), wrongPct: +(100 * bad / all).toFixed(1), wrongSlowedPct: +(100 * slowBad / all).toFixed(1), workPerPlayedS: +(made0 / 1000 / played0).toFixed(3), worst: +Math.max(...work).toFixed(3), load: readFileSync('/proc/loadavg', 'utf8').split(' ')[0], example }));
  }
  await reply.unload(); await speech.unload();
}, 1_700_000);
