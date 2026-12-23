/** THROWAWAY: reads run logs (lines `JSONL|{...}`) and prints the tables. usage: bun summarize.ts <log>... */
import { readFileSync } from 'node:fs';

type Row = Record<string, any>;
const rows: Row[] = [];
let dropped = 0;
for (const file of process.argv.slice(2)) {
  const whole = new Map<number, string>();
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const chunk = /^JSONL\|(\d+)\|(\d+)\|(.*)$/u.exec(line);
    if (chunk !== null) whole.set(Number(chunk[1]), (whole.get(Number(chunk[1])) ?? '') + (chunk[3] as string));
    else if (line.startsWith('JSONL|')) whole.set(whole.size + 1e6, line.slice(6));
  }
  for (const text of whole.values()) {
    try {
      rows.push({ ...JSON.parse(text), _file: file });
    } catch {
      dropped += 1;
    }
  }
}
if (dropped > 0) console.log(`WARNING: ${dropped} unreadable (cut) lines dropped`);

const q = (xs: number[], p: number): number | undefined => {
  if (xs.length === 0) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))];
};
const num = (xs: (number | undefined)[]): number[] => xs.filter((x): x is number => typeof x === 'number');
const cell = (xs: (number | undefined)[]): string => {
  const v = num(xs);
  if (v.length === 0) return '–';
  return `${q(v, 0.5)} / ${q(v, 0.9)} (${v.length})`;
};
const fmtS = (v: number | undefined): string => (v === undefined ? '–' : `${(v / 1000).toFixed(1)}`);

const setups = rows.filter(r => r.kind === 'setup');
for (const s of setups)
  console.log(
    `SETUP ${s.tag} cpus=${s.cpus} mask=${s.mask.length} speechThreads=${s.speechThreads} replyThreads=${s.replyThreads} load=${s.loadavg.map((x: number) => x.toFixed(1)).join(',')} ${s.psi}`,
  );
for (const m of rows.filter(r => r.kind === 'maps')) console.log(`MAPS pid=${m.pid} egl=${JSON.stringify(m.egl)} mediapipe=${JSON.stringify(m.mediapipe)} sherpa=${JSON.stringify(m.sherpa)} libs=${m.libs}`);

const trials = rows.filter(r => r.kind === 'trial' && !r.overlap);
const groups = new Map<string, Row[]>();
for (const t of trials) {
  const key = `${t.tag}|${String(t.cpus).padStart(2, '0')}|${t.cold ? 'COLD' : 'warm'}|${t.sentence}`;
  groups.set(key, [...(groups.get(key) ?? []), t]);
}
console.log('\n| tag | CPU | sentence | n ok/total | (1) end noticed | (2) words ready | (3) message | last word→message | (5) speak→first sound short | long | last word→first sound (median / p90) | rig late max | load start→end |');
console.log('|---|---|---|---|---|---|---|---|---|---|---|---|---|');
for (const key of [...groups.keys()].sort()) {
  const g = groups.get(key) as Row[];
  const [tag, cpus, cold, sentence] = key.split('|');
  const ok = g.filter(r => r.ok);
  const short = ok.filter(r => r.replyKind === 'short').map(r => r.s5_speakFrameToFirstSoundMs);
  const long = ok.filter(r => r.replyKind === 'long').map(r => r.s5_speakFrameToFirstSoundMs);
  console.log(
    `| ${tag} | ${Number(cpus)} | ${cold === 'COLD' ? 'FIRST CALL ' : ''}${sentence} s | ${ok.length}/${g.length} | ${cell(g.map(r => r.s1_endNoticed))} | ${cell(g.map(r => r.s2_wordsReady))} | ${cell(g.map(r => r.s3_message))} | ${cell(g.map(r => r.total_lastWordToMessageMs))} | ${cell(short)} | ${cell(long)} | ${cell(ok.map(r => r.lastWordToFirstSoundMs))} | ${Math.max(...g.map(r => r.rigLateMaxMs ?? 0))} ms | ${Math.min(...g.map(r => r.loadStart ?? 0)).toFixed(0)}–${Math.max(...g.map(r => r.loadEnd ?? 0)).toFixed(0)} |`,
  );
}

console.log('\nCPU / threads (hear phase = sentence start → message; reply phase = message → 1.5 s after first sound), warm, medians');
console.log('| tag | CPU | sentence | hear: rig CPU s | hear: host CPU s | hear: busy threads (host) | reply: host CPU s | reply: busy threads (host) | others on my cores (CPU s / trial) | steal s | host RSS MB |');
console.log('|---|---|---|---|---|---|---|---|---|---|---|');
const hostOf = (d: Row | undefined): { cpuS: number; busy: number; rss: number } => {
  let cpuS = 0;
  let busy = 0;
  let rss = 0;
  for (const [k, v] of Object.entries((d?.procs ?? {}) as Record<string, any>))
    if (k.startsWith('host')) {
      cpuS += v.cpuS;
      busy += v.threadsBusy;
      rss += v.rssMb;
    }
  return { cpuS, busy, rss };
};
for (const key of [...groups.keys()].sort()) {
  const g = (groups.get(key) as Row[]).filter(r => r.hear !== undefined);
  if (g.length === 0) continue;
  const [tag, cpus, cold, sentence] = key.split('|');
  const rigCpu = g.map(r => Object.entries((r.hear.procs ?? {}) as Record<string, any>).filter(([k]) => k.startsWith('rig')).reduce((a, [, v]) => a + v.cpuS, 0));
  console.log(
    `| ${tag} | ${Number(cpus)} | ${cold === 'COLD' ? 'FIRST ' : ''}${sentence} s | ${q(rigCpu, 0.5)?.toFixed(2)} | ${q(g.map(r => hostOf(r.hear).cpuS), 0.5)?.toFixed(2)} | ${q(g.map(r => hostOf(r.hear).busy), 0.5)} | ${q(num(g.map(r => (r.reply ? hostOf(r.reply).cpuS : undefined))), 0.5)?.toFixed(2)} | ${q(num(g.map(r => (r.reply ? hostOf(r.reply).busy : undefined))), 0.5)} | ${q(g.map(r => r.whole.othersCpuS), 0.5)} | ${q(g.map(r => r.whole.stealS), 0.5)} | ${q(g.map(r => hostOf(r.whole).rss), 0.5)} |`,
  );
}

const ov = rows.filter(r => r.kind === 'trial' && r.overlap);
if (ov.length > 0) {
  console.log('\nOVERLAP (reply voice speaking while the 5 s sentence is heard) vs the same sentence alone');
  for (const cpus of [...new Set(ov.map(r => r.cpus))]) {
    const o = ov.filter(r => r.cpus === cpus);
    const base = trials.filter(r => r.cpus === cpus && r.sentence === 5 && !r.cold);
    console.log(
      `CPU ${cpus}: alone: end-noticed ${cell(base.map(r => r.s1_endNoticed))}, words ready ${cell(base.map(r => r.s2_wordsReady))}, last word→message ${cell(base.map(r => r.total_lastWordToMessageMs))}; with reply voice busy: end-noticed ${cell(o.map(r => r.s1_endNoticed))}, words ready ${cell(o.map(r => r.s2_wordsReady))}, last word→message ${cell(o.map(r => r.total_lastWordToMessageMs))}, first sound of that reply ${cell(o.map(r => r.s5_speakFrameToFirstSoundMs))}`,
    );
  }
}

const cold = trials.filter(r => r.cold);
if (cold.length > 0) {
  console.log('\nFIRST CALL after a start (models load while the call opens)');
  for (const r of cold)
    console.log(
      `CPU ${r.cpus} ${r.tag}: open→Listening ${fmtS(r.openToListeningMs)} s, open→reply voice ready ${fmtS(r.openToReplyReadyMs)} s; end noticed ${fmtS(r.s1_endNoticed)}, words ready ${fmtS(r.s2_wordsReady)}, message ${fmtS(r.s3_message)}, last word→message ${fmtS(r.total_lastWordToMessageMs)}, speak→first sound ${fmtS(r.s5_speakFrameToFirstSoundMs)} s; ok=${r.ok}; events=${JSON.stringify(r.otherEvents)}`,
    );
}
const bad = trials.filter(r => !r.ok);
if (bad.length > 0) console.log(`\nNOT OK: ${bad.map(r => `cpu${r.cpus}/${r.sentence}s#${r.index}:${JSON.stringify(r.otherEvents)}`).join(' ')}`);

const split = trials.filter(r => r.reply1 !== undefined && !r.cold);
if (split.length > 0) {
  console.log('\nREPLY VOICE, first sound split (speak frame in → first sound out), ms, median / p90 (n)');
  console.log('| tag | CPU | reply | first piece words | piece audio ms | (a) wait before 1st call | (b) call overhead (host hop, load) | (c) making the piece (host) | (d) after call → first sound (encode, 200 ms tick) | total | busy reply threads |');
  console.log('|---|---|---|---|---|---|---|---|---|---|---|');
  const gs = new Map<string, Row[]>();
  for (const t of split) gs.set(`${t.tag}|${String(t.cpus).padStart(2, '0')}|${t.replyKind}`, [...(gs.get(`${t.tag}|${String(t.cpus).padStart(2, '0')}|${t.replyKind}`) ?? []), t]);
  for (const key of [...gs.keys()].sort()) {
    const g = gs.get(key) as Row[];
    const [tag, cpus, kind] = key.split('|');
    console.log(
      `| ${tag} | ${Number(cpus)} | ${kind} | ${q(g.map(r => r.reply1.firstPieceWords), 0.5)} | ${q(g.map(r => r.reply1.firstPieceAudioMs), 0.5)} | ${cell(g.map(r => r.reply1.waitBeforeFirstCallMs))} | ${cell(g.map(r => r.reply1.callOverheadMs))} | ${cell(g.map(r => r.reply1.hostSynthMs))} | ${cell(g.map(r => r.reply1.afterCallToFirstSoundMs))} | ${cell(g.map(r => r.s5_speakFrameToFirstSoundMs))} | ${q(num(g.map(r => (r.reply ? hostOf(r.reply).busy : undefined))), 0.5)} |`,
    );
  }
}

for (const e of rows.filter(r => r.kind === 'engines'))
  console.log(
    `ENGINES ${e._file.split('/').pop()} ${e.when}: hearing=${e.speech?.kind}/${e.speech?.threads} threads, reply voice=${e.reply?.kind}/${e.reply?.threads} threads${e.replySelfTest ? ` (self-test ${Math.round(e.replySelfTest.speakMs)} ms for ${Math.round(e.replySelfTest.audioMs)} ms)` : ''}`,
  );
