// bun embedded.ts gen <root> <out>  |  bun embedded.ts check <root> <samplesFile> <out>
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { gen } from './lib-gen.ts';
const PAIRS: [string, string][] = [
  ['packages/core/asks/contract/v2/requests.ts', 'StoredRequestSchema'],
  ['packages/plugins/board/contract/wire.ts', 'CardSchema'],
  ['packages/plugins/board/contract/wire.ts', 'CardEventSchema'],
  ['packages/plugins/board/contract/work-wire.ts', 'WorkSpecSchema'],
  ['packages/plugins/board/contract/refs.ts', 'CardRefSchema'],
  ['packages/plugins/loops/contract/round-run.ts', 'RoundRunConfigSchema'],
  ['packages/plugins/loops/contract/round-run.ts', 'RoundRunRowSchema'],
  ['packages/plugins/loops/contract/round/finding.ts', 'FindingSchema'],
  ['packages/plugins/loops/contract/watch/spec.ts', 'WatchSpecSchema'],
  ['packages/plugins/loops/contract/watch-wire.ts', 'WatchStatsSchema'],
  ['packages/plugins/loops/contract/round/ruling.ts', 'RulingSchema'],
  ['packages/plugins/loops/contract/loop-file.ts', 'LoopFileSchema'],
  ['packages/plugins/loops/contract/wire.ts', 'LoopRowSchema'],
  ['packages/plugins/loops/contract/wire.ts', 'RunRowSchema'],
  ['packages/plugins/loops/daemon/lib/rounds/checkpoint.ts', 'CheckpointSchema'],
  ['packages/core/ferrets/contract/handover.ts', 'SessionHandoverReceiptSchema'],
  ['packages/core/ferrets/contract/ids.ts', 'FerretRecordSchema'],
];
const [mode, root, a, b] = [process.argv[2], process.argv[3] as string, process.argv[4] as string, process.argv[5] as string];
const load = async (f: string, e: string) => { try { const m = await import(join(root, f)); return m[e] as any; } catch (err) { return undefined; } };
if (mode === 'gen') {
  const res: Record<string, any> = {};
  for (const [f, e] of PAIRS) {
    const s = await load(f, e); const key = `${f}#${e}`;
    if (!s?.safeParse) { res[key] = { missing: true }; continue; }
    let js: any; try { js = z.toJSONSchema(s, { unrepresentable: 'any', io: 'input' }); } catch { res[key] = { unrep: true }; continue; }
    const seen = new Set<string>(); const samples: unknown[] = []; let generated = 0;
    for (const m of ['min', 'full'] as const) for (let v = 0; v < 14; v++) { let x: unknown; try { x = gen(js, m, v); } catch { continue; } const t = JSON.stringify(x); if (t === undefined || seen.has(t)) continue; seen.add(t); generated++; if (s.safeParse(x).success) samples.push(x); }
    res[key] = { generated, accepted: samples.length, samples, js };
  }
  writeFileSync(a, JSON.stringify(res)); console.log(Object.entries(res).map(([k, v]: any) => `${k.split('/').pop()}: ${v.missing ? 'MISSING' : v.unrep ? 'UNREP' : v.accepted + '/' + v.generated}`).join('\n'));
} else if (mode === 'check') {
  const old = JSON.parse(readFileSync(a, 'utf8')); const lines: string[] = [];
  for (const [f, e] of PAIRS) {
    const key = `${f}#${e}`; const o = old[key]; const s = await load(f, e);
    if (!o || o.missing) { lines.push(`-- ${key}: absent at OLD`); continue; }
    if (!s?.safeParse) { lines.push(`GONE ${key}: absent in the new tree`); continue; }
    let rej = 0; const why = new Set<string>();
    for (const x of o.samples ?? []) { const r = s.safeParse(x); if (!r.success) { rej++; for (const i of r.error.issues.slice(0, 2)) why.add(`${i.path.join('.')}: ${i.code} ${i.message.slice(0, 80)}`); } }
    lines.push(`${rej ? 'REJECT' : 'ok    '} ${key} samples=${o.accepted} rejected=${rej}${rej ? ' :: ' + [...why].slice(0, 4).join(' | ') : ''}`);
  }
  writeFileSync(b, lines.join('\n') + '\n'); console.log(lines.join('\n'));
}
if (mode === 'jsdiff') {
  const old = JSON.parse(readFileSync(a, 'utf8')); const lines: string[] = [];
  const short = (v: unknown) => { const s = JSON.stringify(v); return s === undefined ? 'undefined' : s.length > 200 ? s.slice(0, 200) + '…' : s; };
  const diff = (k: string, o: any, n: any, path: string): void => {
    if (JSON.stringify(o) === JSON.stringify(n)) return;
    if (Array.isArray(o) && Array.isArray(n)) {
      if (path.endsWith('.enum') || path.endsWith('.required')) { const os = new Set(o.map(String)), ns = new Set(n.map(String)); lines.push(`${k} :: ${path}: ${path.endsWith('.enum') ? 'ENUM' : 'REQUIRED'} added=[${[...ns].filter(x => !os.has(x))}] removed=[${[...os].filter(x => !ns.has(x))}]`); return; }
      if (o.length !== n.length) lines.push(`${k} :: ${path}: list length ${o.length}->${n.length}`);
      for (let i = 0; i < Math.min(o.length, n.length); i++) diff(k, o[i], n[i], `${path}[${i}]`); return;
    }
    if (o && n && typeof o === 'object' && typeof n === 'object' && !Array.isArray(o) && !Array.isArray(n)) {
      for (const key of new Set([...Object.keys(o), ...Object.keys(n)])) { if (!(key in o)) lines.push(`${k} :: ${path}.${key}: ADDED ${short(n[key])}`); else if (!(key in n)) lines.push(`${k} :: ${path}.${key}: REMOVED ${short(o[key])}`); else diff(k, o[key], n[key], `${path}.${key}`); } return;
    }
    lines.push(`${k} :: ${path}: ${short(o)} -> ${short(n)}`);
  };
  for (const [f, e] of PAIRS) {
    const key = `${f}#${e}`; const o = old[key]; const s = await load(f, e);
    if (!o?.js) { lines.push(`-- ${key}: no old schema`); continue; }
    if (!s?.safeParse) { lines.push(`GONE ${key}`); continue; }
    let nj: any; try { nj = z.toJSONSchema(s, { unrepresentable: 'any', io: 'input' }); } catch { lines.push(`${key}: new schema not representable`); continue; }
    const before = lines.length; diff(key.split('/').pop() as string, o.js, nj, 'schema'); if (lines.length === before) lines.push(`same  ${key.split('/').pop()}`);
  }
  console.log(lines.join('\n'));
}
