import { readFileSync } from 'node:fs';
const t = JSON.parse(readFileSync('/home/kirin/audit1/out/state2-tip.json', 'utf8')).defs as Record<string, any>;
for (const [k, d] of Object.entries(t)) if (d.kind === 'state' && !d.jsonSchema && (d.store === 'json' || d.store === 'jsonl' || d.store === 'secret')) console.log(`${k.split('|')[1]}/${d.name} ${d.store} :: ${d.where.replace(/^packages\//, '')}`);
