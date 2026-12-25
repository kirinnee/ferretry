import { readFileSync } from 'node:fs';
const t = JSON.parse(readFileSync('/home/kirin/audit1/out/state2-tip.json', 'utf8')).defs as Record<string, any>;
const o = JSON.parse(readFileSync('/home/kirin/audit1/out/state2-old.json', 'utf8')).defs as Record<string, any>;
const rows = Object.entries(t).filter(([, d]) => d.kind === 'state' && !d.jsonSchema).map(([k, d]) => `${k.split('|').slice(1).join('|')} ${d.path} ${d.store} f${d.format}${k in o ? '' : ' NEW'}${o[k] && o[k].format !== d.format ? ' FORMAT-CHANGED' : ''}`);
console.log(rows.length + ' state defs with NO schema on the def (read by the owner plugin\'s own code):');
console.log(rows.join('\n'));
const un = Object.entries(t).filter(([, d]) => typeof d.jsonSchema === 'string').map(([k, d]) => `${k} ${String(d.jsonSchema).slice(0, 60)}`);
console.log('unrepresentable:', un.length); console.log(un.join('\n'));
