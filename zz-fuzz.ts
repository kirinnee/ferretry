import { classifyAroundMoveRequest } from './packages/core/ferrets/daemon/lib/moves/command-classifier.ts';
import { claudeShell } from './packages/core/ferrets/tests/support/daemon/claude-shell.ts';
import { isJobAttachCommand, startedJob } from './packages/std/src/harness-process.ts';
const isCall = (s: string) => isJobAttachCommand(s, 'fy');
let seed = Number(process.argv[2] ?? 7);
const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)] as T;
interface T { text: string; extra: boolean; runs: string[] }
const sq = (s: string) => `'${s.replaceAll("'", `'"'"'`)}'`;
const sq2 = (s: string) => `'${s.replaceAll("'", `'\\''`)}'`;
const dq = (s: string) => `"${s.replace(/[\\"$`]/g, m => `\\${m}`)}"`;
const WORK = ['make install', './deploy.sh', 'npm run build', 'git push', 'eval "make install"', 'exec make', 'if true; then make; fi', 'while make; do :; done', 'x=$(make)', '. ./go.sh', 'source go.sh', "fy job run --name c -- 'make c'", 'fy job run --name d -- make', "fy job run -- 'make d'", 'bash -c "fy job run --name e -- make"', 'fy board status', 'xargs make'];
const SEPS = ['; ', ' && ', ' || ', ' & ', '\n', ' ;', '&&', '\n\n', '\r\n', ' \\\n && '];
// also: a kept job without a name among the works
const inner = () => pick(['make', "cd /w && make", 'a; b', 'one\ntwo', "echo 'x' && y", 'echo "q; r"', 'a # b', 'x || y', 'a \\ b', '$(date)', 'it\'s', '"open', 'tab\tz', 'é ; ü']);
const call = (): T => { const text = pick([
  () => 'fy job attach b', () => "fy job run --name b -- 'x | y' | fy job run --name p -- z", () => 'fy job run --name b -- x | tail -5', () => 'fy job run --name b -- make', () => `fy job run --name b -- ${sq(inner())}`, () => `fy job run --name b -- ${sq2(inner())}`,
  () => `fy job run --name b -- ${dq(inner())}`, () => `fy job run --name b -- bash -c ${sq(inner())}`])(); return { extra: false, runs: text.startsWith('fy job run') ? (text.includes('--name p ') ? ['b', 'p'] : ['b']) : [], text }; };
const gen = (d: number): T => {
  const r = rnd();
  if (d <= 0 || r < 0.3) return call();
  if (r < 0.5) { const t = gen(d - 1); return { extra: t.extra, runs: t.runs, text: `${pick(['bash -c', 'bash -lc', 'sh -c', 'zsh -c', '/usr/bin/bash -c'])} ${pick([sq, sq2, dq])(t.text)}` }; }
  if (r < 0.62) { const t = gen(d - 1); return { extra: t.extra, runs: t.runs, text: `${pick(['cd /w', 'echo hi', 'ls'])}${pick(['; ', ' && ', '\n'])}${t.text}` }; }
  if (r < 0.7) { const t = gen(d - 1); return { extra: t.extra, runs: t.runs, text: pick([`(${t.text})`, `{ ${t.text}; }`, `${t.text} 2>&1`, `X=1 ${t.text}`]) }; }
  const t = gen(d - 1); const w = pick(WORK);
  return { extra: true, runs: t.runs, text: rnd() < 0.75 ? `${t.text}${pick(SEPS)}${w}` : `${w}${pick(SEPS)}${t.text}` };
};
const outers: [string, (s: string) => string][] = [['claude zsh', s => claudeShell(s)], ['claude bash', s => claudeShell(s, 'bash', '')], ['codex', s => `bash -lc ${s}`]];
const lost = new Map<string, { n: number; text: string }>(); let extras = 0, only = 0; const heldOnly = new Map<string, number>(); const n = 150000;
for (let i = 0; i < n; i++) {
  const t = gen(3); const [name, wrap] = pick(outers);
  let v: string; try { v = classifyAroundMoveRequest(wrap(t.text), 'exact', { isCall, starts: s => startedJob(s, 'fy'), running: t.runs }); } catch (e) { console.log('THROWS', JSON.stringify(t.text), String(e)); break; }
  if (t.extra) { extras++; if (v === 'safe_to_kill') { const k = name; const h = lost.get(k); lost.set(k, { n: (h?.n ?? 0) + 1, text: h === undefined || t.text.length < h.text.length ? t.text : h.text }); } }
  else { only++; if (v !== 'safe_to_kill') heldOnly.set(name, (heldOnly.get(name) ?? 0) + 1); }
}
console.log('with other work', extras, 'taken for kept (WORK LOST):', [...lost.values()].reduce((s, x) => s + x.n, 0)); for (const [k, x] of lost) console.log("  ", k, x.n, "shortest", JSON.stringify(x.text));
console.log('kept alone', only, 'still held', JSON.stringify([...heldOnly]));
