// bun w-probe.ts <treeRoot> : warden.yaml with / without autoMove.nearLimitPercent through the tree's own evaluateConfig.
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { collect } from './collect.ts';
const root = process.argv[2] as string;
const { evaluateConfig } = (await import(join(root, 'packages/core/kernel/host/config/evaluate.ts'))) as any;
const { found } = await collect(root);
const def = [...found.values()].map(f => f.def).find((d: any) => d.kind === 'config' && d.shape === 'file' && d.file === 'warden.yaml') as any;
console.log('warden.yaml def:', def ? 'found' : 'MISSING');
const digest = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex');
const base = 'enabled: true\nautoMove:\n  enabled: true\n  waitMinutes: 10\n';
const T: Record<string, string> = { none: base, p95: base + '  nearLimitPercent: 95\n', p90: base + '  nearLimitPercent: 90\n', p100: base + '  nearLimitPercent: 100\n', p80: base + '  nearLimitPercent: 80\n', p49: base + '  nearLimitPercent: 49\n', p101: base + '  nearLimitPercent: 101\n', pstr: base + '  nearLimitPercent: "95"\n', pfrac: base + '  nearLimitPercent: 95.5\n' };
const pct = (text: string | undefined) => { if (text === undefined) return '-'; try { const p = def.schema.safeParse(Bun.YAML.parse(text)); if (!p.success) return 'INVALID'; const v = (p.data as any).autoMove?.nearLimitPercent; return v === undefined ? 'not named' : String(v); } catch { return 'unparsable'; } };
const ev = (disk: string, acc: string | undefined) => evaluateConfig({ def, path: 'warden.yaml', disk: { kind: 'text', text: disk }, accepted: acc === undefined ? undefined : { etag: digest(acc), text: acc }, digest, binary: 'fy', place: { name: 'madeup', names: () => ['madeup'] } });
const row = (label: string, disk: string, acc: string | undefined) => {
  const r = ev(disk, acc); const eff = r.inEffect?.text as string | undefined;
  const which = eff === undefined ? 'nothing' : eff === disk ? 'the disk file' : eff === acc ? 'the last accepted copy (disk WAITS)' : 'other';
  const say = [...(r.issues ?? []).map((i: any) => 'issue: ' + (typeof i === 'string' ? i : i.sentence ?? JSON.stringify(i))), ...((r.held?.sentences ?? []) as string[]).map(s => 'held: ' + s)].join(' || ').slice(0, 210);
  console.log(`${label.padEnd(34)} state=${String(r.state).padEnd(8)} in effect: ${which.padEnd(36)} percent there=${pct(eff).padEnd(9)} ${say}`);
};
for (const k of ['none', 'p95', 'p90', 'p100']) row(`same text accepted: ${k}`, T[k]!, T[k]);
for (const k of ['none', 'p95', 'p90', 'p100', 'p80', 'p49', 'p101', 'pstr', 'pfrac']) row(`first look (no copy): ${k}`, T[k]!, undefined);
for (const [a, b] of [['none', 'p95'], ['none', 'p90'], ['none', 'p100'], ['none', 'p80'], ['p95', 'none'], ['p90', 'none'], ['p100', 'none'], ['p90', 'p95'], ['p95', 'p90'], ['p95', 'p100'], ['p100', 'p90'], ['none', 'p49'], ['none', 'p101'], ['none', 'pstr'], ['none', 'pfrac']] as const) row(`hand edit ${a} -> ${b}`, T[b]!, T[a]);
