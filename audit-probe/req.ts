import { readFileSync } from 'node:fs';
const o = JSON.parse(readFileSync('/home/kirin/audit1/out/state2-old.json', 'utf8')).defs as Record<string, any>;
const t = JSON.parse(readFileSync('/home/kirin/audit1/out/state2-tip.json', 'utf8')).defs as Record<string, any>;
for (const [k, d] of Object.entries<any>(t)) if (d.required || d.onDamaged !== 'subsystem') console.log(`${d.required ? 'REQUIRED ' : ''}${typeof d.onDamaged === 'string' ? d.onDamaged : 'narrower'} ${k} ${o[k] ? (o[k].required === d.required ? 'same' : 'CHANGED required ' + o[k].required + '->' + d.required) : 'NEW'}`);
console.log('--- other def-level fields that changed (mode/maxBytes/onDamaged/outsideReader):');
for (const [k, d] of Object.entries<any>(t)) { const b = o[k]; if (!b) continue; for (const f of ['mode', 'maxBytes', 'outsideReader', 'onDamaged', 'required']) if (JSON.stringify(b[f]) !== JSON.stringify(d[f])) console.log(`${k}: ${f} ${JSON.stringify(b[f])} -> ${JSON.stringify(d[f])}`); }
