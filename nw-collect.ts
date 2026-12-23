import { readFileSync, writeFileSync } from 'node:fs';
import { summaryOf } from './packages/core/asks/daemon/lib/store/rows.ts';
const seen = new Map<string, Record<string, unknown>>();
for (const line of readFileSync('/tmp/nw-raises.jsonl', 'utf8').split('\n').filter(Boolean)) {
  const r = JSON.parse(line) as Record<string, any>;
  const shape = (t: string) => t.replace(/`[^`]*`/gu, '`x`').replace(/\d+/gu, '0');
  const key = [r.raiser, r.kind, shape(r.title), shape(String(r.why).split('\n')[0] ?? '')].join('|');
  if (!seen.has(key)) seen.set(key, { raiser: r.raiser, type: r.kind, title: r.title, summary: summaryOf(r.why), why: r.why, context: r.context, howToResolve: r.howToResolve, options: r.options, fields: r.fields, urgency: r.urgency, about: r.about, raiseKey: r.raiseKey });
}
const all = [...seen.values()].sort((a, b) => `${a.raiser} ${a.title}`.localeCompare(`${b.raiser} ${b.title}`));
writeFileSync('/tmp/nw-raises.json', JSON.stringify(all, null, 1));
const by: Record<string, number> = {}; for (const r of all) by[String(r.raiser)] = (by[String(r.raiser)] ?? 0) + 1;
console.log(`DUMP ${all.length}`, JSON.stringify(by));
