// bun u-probe.ts <treeRoot> : (1) loops run.minutes files through the tree's own evaluateConfig; (2) board held-lines.json through the tree's own HeldLines.
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { collect } from './collect.ts';
const root = process.argv[2] as string;
const { evaluateConfig } = (await import(join(root, 'packages/core/kernel/host/config/evaluate.ts'))) as any;
const { found } = await collect(root);
const defs = [...found.values()].map(f => f.def);
const def = defs.find((d: any) => d.kind === 'config' && d.shape === 'collection' && d.collection === 'loop-projects') as any;
console.log('loop-projects def:', def ? 'found' : 'MISSING');
const digest = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex');
const P = 'loop-projects/madeup.yaml';
const T: Record<string, string> = { none: 'run:\n  usd: 3\n', m30: 'run:\n  minutes: 30\n  usd: 3\n', m45: 'run:\n  minutes: 45\n  usd: 3\n', m20: 'run:\n  minutes: 20\n  usd: 3\n' };
const mins = (text: string | undefined) => { if (text === undefined) return '-'; const p = def.schema.safeParse(Bun.YAML.parse(text)); return p.success ? String((p.data as any).run.minutes ?? 'unset(absent)') : 'INVALID'; };
const ev = (disk: string | undefined, acc: string | undefined) => evaluateConfig({ def, path: P, disk: disk === undefined ? { kind: 'absent' } : { kind: 'text', text: disk }, accepted: acc === undefined ? undefined : { etag: digest(acc), text: acc }, digest, binary: 'fy', place: { name: 'madeup', names: () => ['madeup'] } });
const row = (label: string, disk: string | undefined, acc: string | undefined) => {
  const r = ev(disk, acc);
  const eff = r.inEffect?.text as string | undefined;
  const which = eff === undefined ? 'nothing' : eff === disk ? 'the disk file' : eff === acc ? 'the OLD accepted copy (disk change WAITS)' : 'other';
  console.log(`${label.padEnd(44)} state=${String(r.state).padEnd(8)} in effect: ${which.padEnd(40)} run.minutes there=${mins(eff)}  held=${JSON.stringify((r.held ?? r.heldReasons ?? r.loosens ?? '') ).slice(0, 140)}`);
};
for (const k of ['none', 'm30', 'm45']) row(`file ${k}, same text accepted`, T[k], T[k]);
for (const k of ['none', 'm30', 'm45']) row(`file ${k}, no record (first look)`, T[k], undefined);
for (const [a, b] of [['none', 'm30'], ['none', 'm45'], ['m45', 'none'], ['m30', 'none'], ['m30', 'm45'], ['m45', 'm30'], ['none', 'm20']]) row(`hand edit ${a} -> ${b}`, T[b], T[a]);
// 2. held-lines.json
const { MemoryStateFolder } = (await import(join(root, 'packages/core/kernel/testing/index.ts'))) as any;
const manifest = ((await import(join(root, 'packages/plugins/board/manifest.ts'))) as any).default;
const HELD = (manifest.data?.state ?? []).find((s: any) => s.name === 'held-lines');
if (!HELD || !existsSync(join(root, 'packages/plugins/board/daemon/adapters/store/held-lines.ts'))) console.log('held-lines: NOT DECLARED in this tree (T): a held-lines.json is never read');
else {
  const { HeldLines } = (await import(join(root, 'packages/plugins/board/daemon/adapters/store/held-lines.ts'))) as any;
  const said: string[] = []; const diag = { warn: (m: string) => said.push(m) };
  const make = (planted?: string) => { const folder = new MemoryStateFolder(); if (planted !== undefined) folder.plant(HELD, planted); return { folder, h: new HeldLines(folder.port([HELD]), HELD, diag) }; };
  const line = { task: 'F7', version: 2, verb: 'approve', line: 'made up owner words', sendId: 'send-1' };
  const good = JSON.stringify({ format: 1, lines: [line] });
  for (const [label, planted] of [['missing', undefined], ['valid, one line', good], ['empty lines []', '{"format":1,"lines":[]}'], ['half written (cut)', good.slice(0, 40)], ['not json', '{ not json'], ['wrong shape (extra key)', JSON.stringify({ format: 1, lines: [{ ...line, extra: 1 }] })], ['future format 2', JSON.stringify({ format: 2, lines: [] })]] as const) {
    const { h } = make(planted); said.length = 0;
    const lines = await h.lines(); const kept = await h.keep('F8', { ...line, task: 'F8', sendId: 'send-2' }); const after = await h.lines();
    console.log(`held-lines ${label.padEnd(26)} read=${lines.length} line(s); keep(F8)=${String(kept)}; then ${after.length} line(s); said=${JSON.stringify(said).slice(0, 150)}`);
  }
}
