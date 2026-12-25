import { readFileSync } from 'node:fs';
const o = JSON.parse(readFileSync('/home/kirin/audit1/out/all-old.json', 'utf8')) as Record<string, any>, n = JSON.parse(readFileSync('/home/kirin/audit1/out/all-tip.json', 'utf8')) as Record<string, any>;
const nameOf = (k: string) => k.split('#')[1]; const nn = new Set(Object.keys(n).map(nameOf));
console.log(Object.keys(o).filter(k => !(k in n)).map(k => k.replace('packages/', '') + (nn.has(nameOf(k)) ? ' (same name exported elsewhere)' : ' GONE')).join('\n'));
